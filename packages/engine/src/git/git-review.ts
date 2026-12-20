import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type {
  GitComparison,
  GitReviewManifest,
  GitSummary,
  SourceControlError,
  SourceControlStatus,
} from '@ari/contracts/rpc'
import { err, ok, type Result } from '@ari/shared/result'
import { GitService } from './git-service'
import { RepositoryGit } from './repository-git'
import { parseRepositoryStatus } from './git-status'
import { parseReviewFiles } from './git-review-files'

export interface ReviewEndpoints {
  base?: string
  head?: string
}

interface LineCounts {
  additions: number
  deletions: number
}

/** Totals of `git diff --numstat -z --no-renames`; binary rows ("-") count nothing. */
function sumNumstat(raw: string): LineCounts {
  const totals = { additions: 0, deletions: 0 }
  for (const row of raw.split('\0')) {
    const [added, deleted] = row.split('\t')
    const a = Number(added)
    const d = Number(deleted)
    if (Number.isInteger(a) && Number.isInteger(d)) {
      totals.additions += a
      totals.deletions += d
    }
  }
  return totals
}

/** Past these, a new file is left out of the count rather than read. */
const UNTRACKED_COUNT_LIMIT = 200
const UNTRACKED_BYTES_LIMIT = 1024 * 1024

/**
 * Git's diff leaves new files out, yet an agent's new file is most of what
 * it changed. Their lines count as added: text files only, within a bounded
 * read, so a large drop of generated files cannot stall the summary.
 */
async function addUntrackedLines(
  totals: LineCounts,
  cwd: string,
  paths: readonly string[],
): Promise<LineCounts> {
  const counts = await Promise.all(
    paths.slice(0, UNTRACKED_COUNT_LIMIT).map(async (path) => {
      try {
        const file = resolve(cwd, path)
        if ((await stat(file)).size > UNTRACKED_BYTES_LIMIT) return 0
        const text = await readFile(file)
        if (text.includes(0)) return 0
        let lines = 0
        for (const byte of text) if (byte === 10) lines++
        return text.length > 0 && text[text.length - 1] !== 10 ? lines + 1 : lines
      } catch {
        return 0
      }
    }),
  )
  return { ...totals, additions: totals.additions + counts.reduce((sum, n) => sum + n, 0) }
}

/** Snapshot-backed review queries; reading changes never mutates HEAD or the user's index. */
export class GitReviewService {
  readonly git: RepositoryGit
  readonly #snapshots = new Map<string, GitReviewManifest>()
  #prefix = ''
  constructor(
    readonly cwd: string,
    readonly checkpoints = new GitService({ timeoutMs: 60_000 }),
  ) {
    this.git = new RepositoryGit(cwd)
  }

  /** Cheap scope-filtered status for persistent chrome; never hashes snapshots or reads history. */
  async summary(signal?: AbortSignal): Promise<Result<GitSummary, SourceControlError>> {
    const [raw, remotes, tracked] = await Promise.all([
      this.git.run(
        ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--', '.'],
        { signal },
      ),
      this.git.run(['remote'], { signal }),
      // No HEAD yet (a fresh repository) fails this; the counts are then left out.
      this.git.run(['diff', 'HEAD', '--numstat', '-z', '--no-renames', '--', '.'], { signal }),
    ])
    if (!raw.ok) return raw
    const status = parseRepositoryStatus(raw.value)
    const lines = tracked.ok
      ? addUntrackedLines(
          sumNumstat(tracked.value),
          this.cwd,
          status.files.filter((file) => file.kind === 'untracked').map((file) => file.path),
        )
      : null
    return ok({
      branch: status.branch,
      changedFiles: status.files.length,
      ...(lines === null ? {} : await lines),
      upstream: status.upstream,
      ahead: status.ahead,
      behind: status.behind,
      hasRemote: remotes.ok && remotes.value.trim().length > 0,
      operation: status.operation,
    })
  }

  async status(signal?: AbortSignal): Promise<Result<SourceControlStatus, SourceControlError>> {
    const raw = await this.git.run(
      [
        '-c',
        'status.relativePaths=false',
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--untracked-files=all',
      ],
      { signal },
    )
    if (!raw.ok) return raw
    const prefix = await this.git.run(['rev-parse', '--show-prefix'], { signal })
    if (!prefix.ok) return prefix
    const base = prefix.value.trim()
    this.#prefix = base
    const result = parseRepositoryStatus(raw.value)
    result.files = result.files
      .filter((file) => file.path.startsWith(base))
      .map((file) => ({
        ...file,
        path: file.path.slice(base.length),
        ...(file.oldPath?.startsWith(base)
          ? { oldPath: file.oldPath.slice(base.length) }
          : { oldPath: undefined }),
      }))
    const remotes = await this.git.run(
      ['config', '--null', '--get-regexp', '^remote\\..*\\.url$'],
      { signal, allowExitOne: true },
    )
    if (!remotes.ok) return remotes
    result.remotes = remotes.value.split('\0').flatMap((record) => {
      const split = record.indexOf('\n')
      const name = /^remote\.(.+)\.url$/.exec(record.slice(0, split))?.[1]
      if (!name || split < 0) return []
      const rawUrl = record.slice(split + 1)
      let url = rawUrl.replace(/(https?:\/\/)[^/@\s]+@/g, '$1').split(/[?#]/)[0] ?? ''
      try {
        const parsed = new URL(url)
        parsed.username = ''
        parsed.password = ''
        url = parsed.toString()
      } catch {
        /* SCP-style and local remotes are not URLs. */
      }
      return [{ name, url }]
    })
    const paths = await this.git.run(
      [
        'rev-parse',
        '--git-path',
        'MERGE_HEAD',
        '--git-path',
        'rebase-merge',
        '--git-path',
        'rebase-apply',
        '--git-path',
        'CHERRY_PICK_HEAD',
        '--git-path',
        'REVERT_HEAD',
      ],
      { signal },
    )
    if (!paths.ok) return paths
    const operations = ['merge', 'rebase', 'rebase', 'cherry-pick', 'revert'] as const
    for (const [at, path] of paths.value.trim().split('\n').entries()) {
      if (await stat(resolve(this.cwd, path)).catch(() => null)) {
        result.operation = operations[at] ?? null
        break
      }
    }
    return ok(result)
  }

  async refs(signal?: AbortSignal): Promise<Result<string[], SourceControlError>> {
    const result = await this.git.run(
      ['for-each-ref', '--count=200', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'],
      { signal },
    )
    return result.ok ? ok(result.value.trim().split('\n').filter(Boolean)) : result
  }

  async manifest(
    comparison: GitComparison,
    endpoints: ReviewEndpoints = {},
    signal?: AbortSignal,
  ): Promise<Result<GitReviewManifest, SourceControlError>> {
    const status = await this.status(signal)
    if (!status.ok) return status
    const empty = await this.git.run(['hash-object', '-t', 'tree', '--stdin'], {
      signal,
      input: '',
    })
    if (!empty.ok) return empty
    const indexTree = await this.checkpoints.indexTree(this.cwd, signal)
    const index = indexTree.ok
      ? indexTree
      : err<SourceControlError>({
          code: signal?.aborted ? 'unavailable' : 'failed',
          message: indexTree.error.message,
        })
    let base = endpoints.base ?? status.value.headOid ?? empty.value.trim()
    let head = endpoints.head
    let baseLabel = 'HEAD'
    let headLabel = 'Working tree'
    let live = true
    if (comparison.kind === 'unstaged') {
      if (!index.ok) return index
      base = index.value.trim()
      baseLabel = 'Index'
    } else if (comparison.kind === 'staged') {
      if (!index.ok) return index
      head = index.value.trim()
      headLabel = 'Index'
    } else if (comparison.kind === 'session' || comparison.kind === 'turn') {
      if (!endpoints.base || (comparison.kind === 'turn' && !endpoints.head))
        return err({
          code: 'unavailable',
          message: 'A stable checkpoint is not available for this selection.',
        })
      baseLabel = comparison.kind === 'session' ? 'Session start' : 'Before turn'
      headLabel = comparison.kind === 'session' ? 'Session changes' : 'After turn'
      live = !endpoints.head
    } else if (comparison.kind === 'commit') {
      const commit = await this.git.run(
        ['rev-list', '--parents', '-n', '1', comparison.ref, '--'],
        { signal },
      )
      if (!commit.ok) return commit
      const [oid, parent] = commit.value.trim().split(' ')
      if (!oid) return err({ code: 'unavailable', message: 'The selected commit is unavailable.' })
      base = parent ?? empty.value.trim()
      head = oid
      baseLabel = parent ? `Parent ${parent.slice(0, 7)}` : 'Empty tree'
      headLabel = comparison.ref
      live = false
    } else if (comparison.kind === 'branch' && status.value.headOid) {
      const refs = await this.refs(signal)
      if (!refs.ok) return refs
      const target =
        comparison.base ??
        ['origin/main', 'origin/master', 'main', 'master'].find((ref) =>
          refs.value.includes(ref),
        ) ??
        'HEAD'
      const merged = await this.git.run(['merge-base', target, 'HEAD'], { signal })
      if (!merged.ok) return merged
      base = merged.value.trim()
      baseLabel = `Merge base · ${target}`
      headLabel = status.value.branch ?? 'HEAD'
    }
    const mutable = ['working-tree', 'staged', 'unstaged'].includes(comparison.kind)
    let worktree: string | undefined
    if (!head || mutable) {
      const tree = await this.checkpoints.worktreeTree(this.cwd, signal)
      if (!tree.ok)
        return err({
          code: signal?.aborted
            ? 'unavailable'
            : tree.error.code === 'output_overflow'
              ? 'too-large'
              : 'failed',
          message: signal?.aborted ? 'Git request cancelled.' : tree.error.message,
        })
      worktree = tree.value
      head ??= worktree
    }
    const oldTree = await this.git.run(
      ['rev-parse', '--verify', '--end-of-options', `${base}^{tree}`],
      { signal },
    )
    if (!oldTree.ok) return oldTree
    const newTree = await this.git.run(
      ['rev-parse', '--verify', '--end-of-options', `${head}^{tree}`],
      { signal },
    )
    if (!newTree.ok) return newTree
    const args = [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--relative',
      this.#prefix ? '--no-renames' : '--find-renames',
    ]
    const names = await this.git.run(
      [...args, '--name-status', '-z', oldTree.value.trim(), newTree.value.trim(), '--'],
      { signal },
    )
    if (!names.ok) return names
    const counts = await this.git.run(
      [...args, '--numstat', '-z', oldTree.value.trim(), newTree.value.trim(), '--'],
      { signal },
    )
    if (!counts.ok) return counts
    const raw = await this.git.run(
      [...args, '--raw', '--no-abbrev', '-z', oldTree.value.trim(), newTree.value.trim(), '--'],
      { signal },
    )
    if (!raw.ok) return raw
    // Raw tree diffs carry object IDs and modes, including binary files and deletions.
    // NUL records preserve literal paths; no blob reads are needed to fingerprint content.
    const identities = new Map<string, string>()
    const records = raw.value.split('\0')
    for (let at = 0; at < records.length; at++) {
      const header = records[at]
      if (!header?.startsWith(':')) continue
      const renamed = / [RC]\d+$/.test(header)
      const oldPath = renamed ? records[++at] : undefined
      const path = records[++at]
      if (path) identities.set(path, JSON.stringify([header, oldPath, path]))
    }
    const allFiles = parseReviewFiles(names.value, counts.value, status.value.files).map((file) => {
      const identity = identities.get(file.path)
      return {
        ...file,
        ...(identity
          ? {
              contentId: createHash('sha256')
                .update(JSON.stringify([identity, file.kind, file.binary]))
                .digest('hex'),
            }
          : {}),
      }
    })
    const id = createHash('sha256')
      .update(
        JSON.stringify([
          this.cwd,
          comparison,
          oldTree.value,
          newTree.value,
          live ? [status.value.headOid, index.ok ? index.value : null] : null,
          mutable
            ? [
                worktree,
                status.value.branch,
                status.value.upstream,
                status.value.remotes,
                status.value.operation,
              ]
            : null,
        ]),
      )
      .digest('hex')
    const manifest: GitReviewManifest = {
      id,
      reviewScopeId: createHash('sha256')
        .update(
          JSON.stringify([
            resolve(this.cwd),
            comparison,
            oldTree.value.trim(),
            status.value.branch,
            baseLabel,
            live ? null : newTree.value.trim(),
          ]),
        )
        .digest('hex'),
      comparison,
      baseOid: oldTree.value.trim(),
      headOid: newTree.value.trim(),
      baseLabel,
      headLabel,
      branch: status.value.branch,
      live,
      files: allFiles.slice(0, 5000),
      truncated: allFiles.length > 5000,
      checkedAt: Date.now(),
    }
    this.#snapshots.delete(id)
    this.#snapshots.set(id, manifest)
    if (this.#snapshots.size > 24) this.#snapshots.delete(this.#snapshots.keys().next().value!)
    return ok(manifest)
  }

  getSnapshot(id: string): GitReviewManifest | undefined {
    return this.#snapshots.get(id)
  }

  async diff(
    id: string,
    path: string,
    context = 3,
    signal?: AbortSignal,
  ): Promise<Result<string, SourceControlError>> {
    const snapshot = this.#snapshots.get(id)
    const file = snapshot?.files.find((file) => file.path === path)
    if (!snapshot || !file)
      return err({
        code: 'stale',
        message: 'This comparison expired. Refresh changes to review it again.',
      })
    return this.git.run(
      [
        '--literal-pathspecs',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--relative',
        `-U${Math.min(1000, Math.max(0, context))}`,
        snapshot.baseOid,
        snapshot.headOid,
        '--',
        path,
        ...(file.oldPath ? [file.oldPath] : []),
      ],
      { maxBytes: 1024 * 1024, signal },
    )
  }
}
