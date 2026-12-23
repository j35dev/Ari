import { useCallback, useEffect, useRef, useState } from 'react'
import { providerEnabledByDefault } from '@ari/contracts/settings'
import type { ProvidersUpdateFrame, RpcResults } from '@ari/contracts/rpc'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'
import { useProviderInstalls, type InstallState } from '../providers/use-provider-installs'
import { askAccount, canSayAccount, signedIn, type AgentAccount } from './agent-account'
import { agentName, productName, usable, type CliAgent, type Detection } from './agent-catalog'
import { installProblem } from './setup-problems'

const log = createLogger('onboarding:agents')

/** The longest a new try waits for a stopped install to let go. */
const STOP_TIMEOUT_MS = 10_000

export type InstallPlan = NonNullable<RpcResults['providers.plan']>

/** The one agent being set up, and where it stands. */
export type AgentTask = { kind: CliAgent } & (
  | { step: 'checking' }
  | { step: 'installing'; install: InstallState | null }
  /** This computer lacks something the install needs. */
  | { step: 'needs-tool'; tool: NonNullable<InstallPlan['prerequisite']> }
  | { step: 'signing-in'; terminal: { id: string; cwd: string }; confirming: boolean }
  | {
      step: 'failed'
      during: 'install' | 'sign-in'
      reason: string
      details: string
      /** Nothing says it will not work: the user may go on and see. */
      usable: boolean
    }
  | { step: 'ready' }
)

type Outcome = NonNullable<InstallState['outcome']>

/**
 * Detection, install and sign-in as one action: {@link run} takes an agent
 * from wherever it is to ready, and stops only for something the user must do.
 * Nothing is downloaded or signed in to before it is called.
 */
export function useAgentSetup() {
  const [detections, setDetections] = useState<Detection[] | null>(null)
  const [accounts, setAccounts] = useState<Partial<Record<string, AgentAccount | null>>>({})
  const [scanFailed, setScanFailed] = useState(false)
  const [task, setTask] = useState<AgentTask | null>(null)
  const alive = useRef(true)
  const generation = useRef(0)
  /** Each run or stop takes a new turn; work from an earlier one is dropped. */
  const turn = useRef(0)
  const taskRef = useRef(task)
  const detectionsRef = useRef(detections)
  detectionsRef.current = detections
  const settled = useRef(new Map<CliAgent, (result: { outcome: Outcome; details: string }) => void>())
  const stopping = useRef<Promise<unknown>>(Promise.resolve())

  const move = useCallback((next: AgentTask | null) => {
    const before = taskRef.current
    // Leaving a sign-in, by any road, ends the program that was running it.
    if (
      before?.step === 'signing-in' &&
      !(next?.step === 'signing-in' && next.terminal.id === before.terminal.id)
    )
      void rpc
        .invoke('terminal.kill', { id: before.terminal.id })
        .catch((error: unknown) => log.warn('sign-in cleanup failed', error))
    taskRef.current = next
    if (alive.current) setTask(next)
  }, [])

  const receive = useCallback((rows: Detection[]) => {
    generation.current++
    setDetections(rows)
  }, [])
  const { installs, start, cancel } = useProviderInstalls(receive)

  // Files alone answer this, at once: setup never needs a version.
  const scan = useCallback(async (): Promise<Detection[] | null> => {
    const mine = ++generation.current
    setScanFailed(false)
    try {
      const rows = await rpc.invoke('providers.detect', { brief: true })
      if (alive.current && mine === generation.current) setDetections(rows)
      detectionsRef.current = rows
      return rows
    } catch (error) {
      log.warn('agent detection failed', error)
      if (alive.current && mine === generation.current) {
        setScanFailed(true)
        // An empty round, so the question can still be answered by hand.
        setDetections((prev) => prev ?? [])
      }
      return null
    }
  }, [])

  const ask = useCallback(async (kind: CliAgent, fresh: boolean): Promise<AgentAccount | null> => {
    const account = await askAccount(kind, fresh)
    if (alive.current) setAccounts((prev) => ({ ...prev, [kind]: account }))
    return account
  }, [])

  useEffect(() => {
    alive.current = true
    void scan().then((rows) => {
      for (const row of rows ?? [])
        if (usable(row) && canSayAccount(row.kind)) void ask(row.kind as CliAgent, false)
    })
    return () => {
      alive.current = false
      generation.current++
      turn.current++
      move(null)
    }
  }, [ask, move, scan])

  const isReady = useCallback(
    (kind: string): boolean =>
      (task?.kind === kind && task.step === 'ready') ||
      signedIn(
        detections?.find((row) => row.kind === kind),
        accounts[kind],
      ),
    [accounts, detections, task],
  )

  /** Still finding out whether an installed agent is signed in. */
  const isChecking = useCallback(
    (kind: string): boolean =>
      canSayAccount(kind) &&
      accounts[kind] === undefined &&
      usable(detections?.find((row) => row.kind === kind)),
    [accounts, detections],
  )

  /** Asks the agent itself. Undefined when it cannot tell either way. */
  const verify = useCallback(
    async (kind: CliAgent): Promise<boolean | undefined> => {
      if (canSayAccount(kind)) {
        const account = await ask(kind, true)
        if (account !== null) return account.signedIn
      }
      const row = (await scan())?.find((entry) => entry.kind === kind)
      if (signedIn(row, undefined)) return true
      if (canSayAccount(kind)) return undefined
      try {
        const probe = await rpc.invoke('providers.authProbe', { kind })
        return probe.status === 'unknown' ? undefined : probe.status === 'ready'
      } catch (error) {
        log.warn('sign-in check failed', { kind, error })
        return undefined
      }
    },
    [ask, scan],
  )

  const signIn = useCallback(
    async (kind: CliAgent, mine: number): Promise<void> => {
      const current = () => alive.current && mine === turn.current
      const fail = (reason: string, details = '', usable = false): void =>
        move({ kind, step: 'failed', during: 'sign-in', reason, details, usable })
      const known = await verify(kind)
      if (!current()) return
      if (known === true) return move({ kind, step: 'ready' })
      try {
        let methodId: string | undefined
        if (!canSayAccount(kind)) {
          methodId = (await rpc.invoke('providers.login', { kind })).logins[0]?.methodId
          if (!current()) return
          if (methodId === undefined)
            return fail(
              `Ari can’t check the sign-in for ${agentName(kind)}. It may already work.`,
              '',
              true,
            )
        }
        const opened = await rpc.invoke(
          'providers.setupTerminal',
          methodId === undefined ? { kind } : { kind, methodId },
        )
        if (!opened.ok) {
          if (current()) fail('The sign-in page didn’t open.', opened.error)
          return
        }
        if (!current()) {
          await rpc.invoke('terminal.kill', { id: opened.id })
          return
        }
        move({
          kind,
          step: 'signing-in',
          terminal: { id: opened.id, cwd: opened.cwd },
          confirming: false,
        })
      } catch (error) {
        log.warn('agent sign-in failed', { kind, error })
        if (current()) fail('The sign-in page didn’t open.', String(error))
      }
    },
    [move, verify],
  )

  /** The sign-in ended, or the user says it did: only the agent's own word makes it ready. */
  const confirmSignIn = useCallback(async (): Promise<void> => {
    const now = taskRef.current
    if (now?.step !== 'signing-in' || now.confirming) return
    const { kind, terminal } = now
    const mine = turn.current
    move({ kind, step: 'signing-in', terminal, confirming: true })
    const ok = await verify(kind)
    if (!alive.current || mine !== turn.current) return
    if (ok === true) {
      // The rest of Ari still has the answer from before the sign-in.
      void rpc
        .invoke('providers.rescan')
        .catch((error: unknown) => log.warn('agents were not looked for again', error))
      move({ kind, step: 'ready' })
    } else
      move({
        kind,
        step: 'failed',
        during: 'sign-in',
        reason:
          ok === false
            ? `You’re not signed in to ${productName(kind, true)} yet.`
            : 'Ari couldn’t check the sign-in.',
        details: '',
        usable: ok === undefined,
      })
  }, [move, verify])

  // The host watches Claude and Codex while they sign in and says when it worked.
  useEffect(
    () =>
      rpc.subscribe('providers.updates', {}, (payload) => {
        const frame = payload as ProvidersUpdateFrame
        if (frame.type === 'accounts' && frame.active && frame.kind === taskRef.current?.kind)
          void confirmSignIn()
      }),
    [confirmSignIn],
  )

  useEffect(() => {
    for (const [kind, resolve] of [...settled.current]) {
      const install = installs[kind]
      if (install?.outcome == null) continue
      settled.current.delete(kind)
      resolve({ outcome: install.outcome, details: install.details ?? '' })
    }
  }, [installs])

  const run = useCallback(
    async (kind: CliAgent): Promise<void> => {
      const mine = ++turn.current
      const current = () => alive.current && mine === turn.current
      move({ kind, step: 'checking' })
      await stopping.current
      const fail = (reason: string, details = ''): void =>
        move({ kind, step: 'failed', during: 'install', reason, details, usable: false })
      try {
        const rows = detectionsRef.current ?? (await scan())
        if (!current()) return
        const found = rows?.find((row) => row.kind === kind)
        if (!usable(found)) {
          // Off-by-default agents detect as absent until switched on, so an
          // install would never verify. Setting one up is what turns it on.
          if (found?.enabled === false || !providerEnabledByDefault(kind))
            await rpc.invoke('settings.update', { providers: { [kind]: { enabled: true } } })
          const plan = await rpc.invoke('providers.plan', { kind })
          if (!current()) return
          if (plan === null) return fail(`Ari can’t install ${agentName(kind)} on this computer.`)
          if (plan.prerequisite) return move({ kind, step: 'needs-tool', tool: plan.prerequisite })
          move({ kind, step: 'installing', install: null })
          const done = new Promise<{ outcome: Outcome; details: string }>((resolve) =>
            settled.current.set(kind, resolve),
          )
          await start(kind, 'install')
          const { outcome, details } = await done
          if (!current()) return
          if (!outcome.ok) return fail(installProblem(outcome.reason, details), details)
          move({ kind, step: 'checking' })
          await scan()
          if (!current()) return
        }
        await signIn(kind, mine)
      } catch (error) {
        settled.current.delete(kind)
        log.warn('agent setup failed', { kind, error })
        if (current()) fail('The download didn’t start.', String(error))
      }
    },
    [move, scan, signIn, start],
  )

  /** Leaves the agent as it is now: an install stops, an open sign-in closes. */
  const stop = useCallback((): void => {
    turn.current++
    const now = taskRef.current
    if (now?.step === 'installing') {
      // The queue takes the same agent again only once this install has settled.
      stopping.current = Promise.race([
        new Promise((resolve) => settled.current.set(now.kind, resolve)),
        new Promise((resolve) => setTimeout(resolve, STOP_TIMEOUT_MS)),
      ])
      void cancel(now.kind).catch((error: unknown) =>
        log.warn('install cancel failed', { kind: now.kind, error }),
      )
    }
    move(null)
  }, [cancel, move])

  return {
    detections,
    /** Who Claude and Codex say they run as; undefined until they have answered. */
    accounts,
    scanFailed,
    scan,
    isReady,
    isChecking,
    task:
      task?.step === 'installing' ? { ...task, install: installs[task.kind] ?? null } : task,
    run,
    stop,
    confirmSignIn,
  }
}

export type AgentSetup = ReturnType<typeof useAgentSetup>
