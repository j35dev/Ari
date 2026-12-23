import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@ari/contracts/session'
import type { DriverKind } from '@ari/contracts/common'
import { providerName } from '../../components/ModelPicker'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import { sessionIdOf } from '../../lib/command-result'
import { leftOpen, outcomeOf } from '../../lib/command-outcome'
import type { MobileSession } from '../../lib/session'
import { routeUrl } from '../../lib/routes'
import { ForkRequestStore, type ForkRequest } from './fork-request'

/** The computer may wait this long for the agent, or for someone to allow the fork. */
const APPROVAL_PATIENCE_MS = 5 * 60_000

/** Starts a second chat from this one. A lost answer is looked for, never sent twice. */
export function ForkSheet({
  parent,
  onClose,
  onForked,
}: {
  parent: Session
  onClose: () => void
  onForked: (id: string) => void
}): ReactNode {
  const app = useApp()
  const store = useMemo(
    () => new ForkRequestStore(app.origin, app.session?.deviceId ?? null, parent.id),
    [app.origin, app.session?.deviceId, parent.id],
  )
  const [pending, setPending] = useState<ForkRequest | null>(() => store.read())
  const [title, setTitle] = useState(
    () => pending?.title ?? `Fork: ${parent.title || 'Untitled chat'}`.slice(0, 120),
  )
  const [provider, setProvider] = useState<DriverKind>(
    () => pending?.driverKind ?? parent.driverKind,
  )
  const [model, setModel] = useState(
    () => pending?.modelId ?? (provider === parent.driverKind ? (parent.modelId ?? '') : ''),
  )
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const alive = useRef(true)
  const inFlight = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const connected =
    app.connection === 'connected' &&
    app.session?.supports('session.fork') === true &&
    app.session.deviceId !== null
  const locked = busy || pending !== null
  const models = app.catalog?.providers.find((entry) => entry.driverKind === provider)?.models ?? []
  async function fork(): Promise<void> {
    const session = app.session
    if (
      inFlight.current ||
      session === null ||
      !connected ||
      !title.trim() ||
      title.trim().length > 120
    )
      return
    const request: ForkRequest = {
      key: crypto.randomUUID(),
      title: title.trim(),
      driverKind: provider,
      ...(model === '' ? {} : { modelId: model }),
    }
    try {
      store.write(request)
    } catch (error) {
      setFailure(reasonOf(error))
      return
    }
    inFlight.current = true
    setPending(request)
    setBusy(true)
    setFailure(null)
    const { key, ...fields } = request
    try {
      const result = await session.send(
        { op: 'session.fork', sessionId: parent.id, ...fields },
        key,
      )
      const id = sessionIdOf(result)
      if (id === null) await find(session, request, null)
      else await opened(id)
    } catch (error) {
      if (leftOpen(error)) await find(session, request, error)
      else turnedAway(error)
    }
  }

  /** The answer was lost: looks for the fork, and never makes a second one by itself. */
  async function find(session: MobileSession, request: ForkRequest, error: unknown): Promise<void> {
    inFlight.current = true
    if (alive.current) setBusy(true)
    const outcome = await outcomeOf(session, request.key, {
      valid: (result) => sessionIdOf(result) !== null,
      runningPatience: APPROVAL_PATIENCE_MS,
    })
    const id = outcome.is === 'done' ? sessionIdOf(outcome.result) : null
    if (id !== null) await opened(id)
    else if (outcome.is === 'refused') turnedAway(error)
    else {
      inFlight.current = false
      if (!alive.current) return
      setBusy(false)
      setFailure('Couldn’t confirm this fork was made. If it was, it is on Home.')
    }
  }

  function turnedAway(error: unknown): void {
    inFlight.current = false
    store.clear()
    if (!alive.current) return
    setPending(null)
    setBusy(false)
    setFailure(reasonOf(error))
  }

  async function opened(id: string): Promise<void> {
    store.clear()
    await app
      .refresh()
      .catch((error: unknown) => console.warn('Forked; refreshing the list failed', error))
    inFlight.current = false
    if (alive.current) onForked(id)
  }

  /** The user has looked and wants another try: a new fork, not the old command again. */
  function startOver(): void {
    store.clear()
    setPending(null)
    setFailure(null)
  }

  // One left behind by a closed sheet or a reload is looked for by itself.
  const resume = useEffectEvent((): void => {
    if (inFlight.current || pending === null || app.session === null || !connected) return
    setFailure(null)
    void find(app.session, pending, null)
  })
  useEffect(() => {
    if (connected) resume()
  }, [connected, app.session, app.wake])

  return (
    <BottomSheet title="Fork chat" onClose={onClose}>
      <form
        className="min-w-0 space-y-4 py-3"
        onSubmit={(event) => {
          event.preventDefault()
          void fork()
        }}
      >
        <p className="text-sm leading-relaxed text-fg-muted">
          A new chat that knows what was said here and works in its own copy of the project.
        </p>
        <label className="block text-xs text-fg-muted">
          Fork name
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={120}
            disabled={locked}
            className="mt-2 min-h-12 w-full rounded-xl border border-border bg-surface-1 px-3 text-fg"
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block min-w-0 text-xs text-fg-muted">
            Agent
            <select
              value={provider}
              onChange={(event) => {
                const next = event.target.value as DriverKind
                setProvider(next)
                setModel(next === parent.driverKind ? (parent.modelId ?? '') : '')
              }}
              disabled={locked}
              className="mt-2 min-h-12 w-full min-w-0 rounded-xl border border-border bg-surface-1 px-3 text-fg"
            >
              {!app.catalog?.providers.some((entry) => entry.driverKind === provider) && (
                <option value={provider}>{providerName(provider)}</option>
              )}
              {app.catalog?.providers.map((entry) => (
                <option
                  key={entry.driverKind}
                  value={entry.driverKind}
                  disabled={entry.available === false}
                >
                  {providerName(entry.driverKind)}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-0 text-xs text-fg-muted">
            Model
            <select
              value={model}
              onChange={(event) => setModel(event.target.value)}
              disabled={locked || models.length === 0}
              className="mt-2 min-h-12 w-full min-w-0 rounded-xl border border-border bg-surface-1 px-3 text-fg"
            >
              <option value="">
                {provider === parent.driverKind && parent.modelId !== null
                  ? 'Same as this chat'
                  : 'Default'}
              </option>
              {model !== '' && !models.some((entry) => entry.id === model) && (
                <option value={model}>{model}</option>
              )}
              {models.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {busy && (
          <div role="status" className="text-[13px] leading-relaxed text-fg-muted">
            <p>
              Your computer may ask you to allow this first, for up to five minutes. You can close
              this and come back.
            </p>
            <a
              className="inline-flex min-h-11 items-center font-medium text-fg"
              href={routeUrl({ destination: 'home', sessionId: null }, location.href)}
            >
              See what needs you
            </a>
          </div>
        )}
        {!connected && (
          <p role="status" className="text-[13px] text-fg-muted">
            {app.connection === 'connected'
              ? 'Update Ari on your computer to fork chats from here.'
              : 'Your computer can’t be reached right now.'}
          </p>
        )}
        {failure !== null && (
          <p role="alert" className="error-banner">
            {failure}
          </p>
        )}
        {pending !== null && !busy ? (
          <button
            type="button"
            className="secondary-button w-full"
            disabled={!connected}
            onClick={startOver}
          >
            Fork again
          </button>
        ) : (
          <button
            type="submit"
            className="primary-button w-full"
            disabled={busy || !connected || !title.trim() || title.trim().length > 120}
          >
            {busy ? 'Making the fork…' : 'Create fork'}
          </button>
        )}
      </form>
    </BottomSheet>
  )
}
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Your computer did not make this fork.'
}
