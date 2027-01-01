import { realpath } from 'node:fs/promises'
import { ControlFailure } from '@ari/contracts/agent-control'
import { GitReviewService, readGitHistory } from '@ari/engine/git'
import type { GitScope, SourceControlError, RpcResults } from '@ari/contracts/rpc'
import type { SessionReadModel } from '@ari/engine/projection'
import { err, ok, type Result } from '@ari/shared/result'
import { createLogger } from '@ari/shared/logger'
import { listChangeRequests, runHostCommand, type HostCommand } from './change-requests'
import { checkoutChangeRequest, fetchRequestHead, type FetchRequestHead } from './request-checkout'
import type { ParsedParams, RpcRegistry } from './rpc-registry'
import type { HostingService } from './hosting-service'

const log = createLogger('desktop:source-control')
interface SourceControlDeps {
  root(scope: GitScope): Promise<string>
  session(id: string): Promise<SessionReadModel>
  /** Test seam. Production uses the installed gh and glab CLIs. */
  hostCommand?: HostCommand
  /** Directory that receives request worktrees. Checkout is refused without one. */
  requestRoot?: string
  /** Test seam. Production fetches the request head with git. */
  fetchRequestHead?: FetchRequestHead
  hosting?: HostingService
}

/**
 * How long a running summary read accepts further callers. Nothing reports a
 * plain file edit made outside Ari, so a slow read must not answer someone who
 * asked well after it began.
 */
const SHARE_MS = 1_000
interface SharedSummary {
  readonly startedAt: number
  readonly controller: AbortController
  readonly result: Promise<RpcResults['scm.summary']>
  callers: number
}

/** Owns capability-scoped snapshots and cancellation for desktop review queries. */
export class SourceControlHost {
  readonly #entries = new Map<string, GitReviewService>()
  readonly #requests = new Map<string, AbortController>()
  readonly #summaries = new Map<GitReviewService, SharedSummary>()
  #closed = false
  constructor(
    readonly registry: RpcRegistry,
    readonly deps: SourceControlDeps,
  ) {}

  /** The real path of a scope's folder: one spelling whatever links, slashes or letter case led to it. */
  async folder(scope: GitScope): Promise<string> {
    return realpath(await this.deps.root(scope))
  }

  async #entry(scope: GitScope): Promise<GitReviewService> {
    const root = await this.folder(scope)
    if (this.#closed) throw new Error('Source control is closed')
    const key = process.platform === 'win32' ? root.toLowerCase() : root
    let saved = this.#entries.get(key)
    if (!saved) {
      if (this.#entries.size >= 32) this.#entries.delete(this.#entries.keys().next().value!)
      saved = new GitReviewService(root)
      this.#entries.set(key, saved)
    }
    return saved
  }

  async #read<T>(
    scope: GitScope,
    id: string | undefined,
    run: (review: GitReviewService, signal: AbortSignal) => Promise<Result<T, SourceControlError>>,
  ): Promise<Result<T, SourceControlError>> {
    const controller = new AbortController()
    if (id) {
      this.#requests.get(id)?.abort()
      this.#requests.set(id, controller)
    }
    try {
      const entry = await this.#entry(scope)
      if (controller.signal.aborted)
        return err({ code: 'unavailable', message: 'Request cancelled.' })
      return await run(entry, controller.signal)
    } catch (error) {
      log.warn('Source-control request failed', { error: String(error) })
      return err({
        code: 'unavailable',
        message:
          error instanceof ControlFailure
            ? error.message
            : 'This workspace is unavailable. Reopen it and retry.',
      })
    } finally {
      if (id && this.#requests.get(id) === controller) this.#requests.delete(id)
    }
  }

  /** Runs a main-process operation against the same scoped snapshot cache as review reads. */
  withReview<T>(
    scope: GitScope,
    run: (review: GitReviewService) => Promise<Result<T, SourceControlError>>,
  ): Promise<Result<T, SourceControlError>> {
    return this.#read(scope, undefined, run)
  }

  register(): void {
    const r = this.registry
    r.register('scm.cancel', ({ requestId }) => {
      const request = this.#requests.get(requestId)
      request?.abort()
      return { cancelled: !!request }
    })
    r.register('scm.summary', (scope) => this.summary(scope))
    r.register('scm.status', (scope) => this.status(scope))
    r.register('scm.review', (params) => this.review(params))
    r.register('scm.diff', (params) => this.diff(params))
    this.#registerActions()
  }

  summary(scope: ParsedParams<'scm.summary'>): Promise<RpcResults['scm.summary']> {
    return this.#read(scope, scope.requestId, (review, signal) => this.#share(review, signal))
  }

  /** Something changed: whoever asks from now on gets a new read, not one already running. */
  endSharing(): void {
    this.#summaries.clear()
  }

  /** The titlebar and every pane on a folder ask together; they get one read between them. */
  #share(review: GitReviewService, signal: AbortSignal): Promise<RpcResults['scm.summary']> {
    let running = this.#summaries.get(review)
    if (!running || performance.now() - running.startedAt >= SHARE_MS) {
      const controller = new AbortController()
      running = {
        startedAt: performance.now(),
        controller,
        result: this.#readSummary(review, controller.signal),
        callers: 0,
      }
      this.#summaries.set(review, running)
    }
    const read = running
    const end = (): void => {
      if (this.#summaries.get(review) === read) this.#summaries.delete(review)
    }
    read.callers++
    return new Promise((resolve, reject) => {
      read.result.finally(end).then(resolve, reject)
      signal.addEventListener('abort', () => {
        resolve(err({ code: 'unavailable', message: 'Request cancelled.' }))
        // Git stops only once nobody waits for it.
        if (--read.callers > 0) return
        end()
        read.controller.abort()
      })
    })
  }

  async #readSummary(
    review: GitReviewService,
    signal: AbortSignal,
  ): Promise<RpcResults['scm.summary']> {
    const summary = await review.summary(signal)
    if (!summary.ok || !this.deps.hosting) return summary
    const configured = await review.git.run(['config', '--get-regexp', '^remote\\..*\\.url$'], {
      signal,
    })
    const remotes = configured.ok
      ? configured.value
          .trim()
          .split('\n')
          .flatMap((line) => {
            const match = /^remote\.(.+)\.url\s+(.+)$/.exec(line)
            return match?.[1] && match[2] ? [{ name: match[1], url: match[2] }] : []
          })
      : []
    const host = this.deps.hosting.host(remotes)
    return ok({
      ...summary.value,
      canCreateRequest: !!host,
      requestKind: host?.provider === 'gitlab' ? 'merge' : 'pull',
    })
  }

  #registerActions(): void {
    const r = this.registry
    r.register('scm.requests', (scope) =>
      this.#read(scope, scope.requestId, async (review, signal) => {
        const status = await review.status(signal)
        if (!status.ok) return status
        if (this.deps.hosting) return this.deps.hosting.list(status.value.remotes, signal)
        return listChangeRequests(review.git.cwd, status.value.remotes, {
          run: this.deps.hostCommand ?? runHostCommand,
          signal,
        })
      }),
    )
    r.register('scm.request', (scope) =>
      this.#read(scope, scope.requestId, async (review, signal) => {
        const status = await review.status(signal)
        if (!status.ok) return status
        const host = this.deps.hosting?.host(status.value.remotes)
        if (!host || !this.deps.hosting)
          return err({
            code: 'unsupported',
            message: 'Connect this hosting instance in Source control settings.',
          })
        return this.deps.hosting.detail(host, scope.number, signal)
      }),
    )
    r.register('scm.requestDiff', (scope) =>
      this.#read(scope, scope.requestId, async (review, signal) => {
        const status = await review.status(signal)
        if (!status.ok) return status
        const host = this.deps.hosting?.host(status.value.remotes)
        if (!host || !this.deps.hosting)
          return err({
            code: 'unsupported',
            message: 'Connect this hosting instance in Source control settings.',
          })
        return this.deps.hosting.diff(host, scope.number, review, signal)
      }),
    )
    r.register('scm.requestAction', (scope) =>
      this.#read(scope, undefined, async (review, signal) => {
        const status = await review.status(signal)
        if (!status.ok) return status
        const host = this.deps.hosting?.host(status.value.remotes)
        if (!host || !this.deps.hosting)
          return err({
            code: 'unsupported',
            message: 'Connect this hosting instance in Source control settings.',
          })
        return this.deps.hosting.act(host, scope.number, scope.action, signal)
      }),
    )
    r.register('scm.checkout', (scope) => {
      const rootDir = this.deps.requestRoot
      if (!rootDir) {
        return err({ code: 'unavailable', message: 'Request checkout is not configured.' })
      }
      return this.#read(scope, scope.requestId, async (review, signal) => {
        const status = await review.status(signal)
        if (!status.ok) return status
        return checkoutChangeRequest(
          review.git,
          status.value.remotes,
          scope.number,
          {
            rootDir,
            fetchHead: this.deps.fetchRequestHead ?? fetchRequestHead(review.git),
          },
          signal,
          this.deps.hosting,
        )
      })
    })
  }

  status(scope: ParsedParams<'scm.status'>): Promise<RpcResults['scm.status']> {
    return this.#read(scope, scope.requestId, async (review, signal) => {
      const [status, refs] = await Promise.all([review.status(signal), review.refs(signal)])
      if (!status.ok) return status
      if (!refs.ok) return refs
      const history = await readGitHistory(review.git, status.value, signal)
      if (!history.ok) return history
      const model = scope.sessionId ? await this.deps.session(scope.sessionId) : null
      return ok({
        status: status.value,
        workspace: { kind: model?.session?.workspace?.kind ?? 'project', path: review.git.cwd },
        refs: refs.value,
        ...history.value,
        turns: [],
      })
    })
  }

  review(params: ParsedParams<'scm.review'>): Promise<RpcResults['scm.review']> {
    return this.#read(params, params.requestId, async (review, signal) => {
      const model = params.sessionId ? await this.deps.session(params.sessionId) : null
      const comparison = params.comparison
      if (comparison.kind === 'turn')
        return err({
          code: 'unavailable',
          message: 'Per-turn checkpoint history has been removed.',
        })
      const workspace = model?.session?.workspace
      if (comparison.kind === 'session' && workspace?.kind !== 'managed-worktree')
        return err({
          code: 'unavailable',
          message:
            'Shared workspaces no longer capture a session baseline. Review the working tree instead.',
        })
      const base =
        comparison.kind === 'session'
          ? workspace?.kind === 'managed-worktree'
            ? workspace.baseCommit
            : undefined
          : undefined
      return review.manifest(comparison, { base }, signal)
    })
  }

  diff(params: ParsedParams<'scm.diff'>): Promise<RpcResults['scm.diff']> {
    return this.#read(params, params.requestId, (review, signal) =>
      review.diff(params.snapshotId, params.path, params.context, signal),
    )
  }

  /** Stops pending reads when the desktop window closes. */
  close(): void {
    this.#closed = true
    for (const request of this.#requests.values()) request.abort()
    this.#entries.clear()
  }
}
