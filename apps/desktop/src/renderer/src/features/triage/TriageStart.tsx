import { useEffect, useRef, useState } from 'react'
import { Switch } from '@ari/ui/switch'
import type { ProjectAgent } from '@ari/contracts/project'
import type { TriageCase, TriageContext } from '@ari/contracts/triage'
import { rpc } from '../../lib/rpc'
import { cx, textButton } from '../../lib/recipes'
import { Composer } from '../composer/Composer'
import { clearSessionDraftText } from '../composer/use-drafts'
import { ComposerDock } from '../session/ComposerDock'
import { PermissionModeChip, SessionModelPicker } from '../session/SessionView'
import { triageError } from './triage-case'

const DRAFT_ID = 'ari-triage'
const MAX_CHARS = 16_000

/**
 * Where a triage starts: the same page as any new session, asking one thing.
 * Sending opens an ordinary session in which the user's own agent looks into it.
 */
export function TriageStart({
  description,
  defaults,
  isKnownSession,
  onOpenSession,
}: {
  /** What went wrong, when the user came from an error or already typed it. */
  description: string
  defaults: ProjectAgent
  isKnownSession: (sessionId: string) => boolean
  onOpenSession: (sessionId: string) => void
}) {
  const canvasRef = useRef<HTMLDivElement>(null)
  const [agent, setAgent] = useState<ProjectAgent>({
    driverKind: defaults.driverKind,
    modelId: defaults.modelId,
    effort: defaults.effort,
    permissionMode: defaults.permissionMode,
  })
  const [includeLogs, setIncludeLogs] = useState(true)
  const [context, setContext] = useState<TriageContext | null>(null)
  const [showContext, setShowContext] = useState(false)
  const [cases, setCases] = useState<TriageCase[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [seed] = useState(() =>
    description === '' ? undefined : { text: description, nonce: Date.now() },
  )
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    rpc
      .invoke('triage.list')
      .then((items) => {
        if (alive.current) setCases(items)
      })
      .catch(() => undefined)
    rpc
      .invoke('triage.context')
      .then((next) => {
        if (alive.current) setContext(next)
      })
      .catch(() => undefined)
    return () => {
      alive.current = false
    }
  }, [])

  const start = async (text: string): Promise<void> => {
    setPending(true)
    setError(null)
    try {
      const { case: item } = await rpc.invoke('triage.prepare', { description: text })
      const next = await rpc.invoke('triage.start', {
        id: item.id,
        mode: 'investigate',
        agent,
        includeLogs,
      })
      clearSessionDraftText(DRAFT_ID)
      // Gone elsewhere meanwhile: the session is in the sidebar, not in their face.
      if (alive.current && next.case.investigationSessionId)
        onOpenSession(next.case.investigationSessionId)
    } catch (cause) {
      if (alive.current) setError(triageError(cause))
    } finally {
      if (alive.current) setPending(false)
    }
  }

  const recents = cases
    .map((item) => ({
      id: item.fixSessionId ?? item.investigationSessionId ?? '',
      title: item.description.split('\n')[0] ?? '',
      updatedAt: item.updatedAt,
    }))
    .filter((item) => item.id !== '' && isKnownSession(item.id))
    .slice(0, 3)

  return (
    <div
      className="ari-session-canvas relative isolate flex h-full min-h-0 flex-1 flex-col"
      ref={canvasRef}
    >
      <div className="min-h-0 flex-1" />
      <ComposerDock
        centered
        heading="What went wrong in Ari?"
        canvasRef={canvasRef}
        reducedMotion={false}
        onStart={() => undefined}
        recents={pending ? [] : recents}
        onOpenRecent={onOpenSession}
        desk={
          <div className="pb-4 text-[13px] text-fg-subtle">
            <div className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1">
              <Switch
                checked={includeLogs}
                disabled={pending}
                onCheckedChange={setIncludeLogs}
                aria-label="Share recent error messages with your agent"
              />
              <span>Share recent error messages with your agent</span>
              <button
                type="button"
                aria-expanded={showContext}
                disabled={context === null}
                onClick={() => setShowContext((shown) => !shown)}
                className={cx(textButton, 'text-fg-subtle')}
              >
                {showContext ? 'Hide' : 'See what is shared'}
              </button>
            </div>
            {showContext && context ? (
              <div className="ari-scroll mt-2 max-h-44 overflow-y-auto rounded-xl border border-border bg-surface-1 px-3.5 py-3 text-xs leading-5 text-fg-muted">
                <p>
                  Ari {context.appVersion} on {context.platform} {context.osRelease} ({context.arch}
                  ), and which agents are installed. Never your projects, prompts or passwords.
                </p>
                {includeLogs ? (
                  <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[11.5px] text-fg-subtle">
                    {context.logs || 'No recent errors were recorded.'}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </div>
        }
      >
        {pending ? (
          <p role="status" className="mb-3 px-1 text-[13px] text-fg-subtle">
            Getting Ari’s source ready for your agent. The first time can take a minute…
          </p>
        ) : error ? (
          <p role="alert" className="mb-3 px-1 text-[13px] text-danger">
            {error}
          </p>
        ) : null}
        <Composer
          sessionId={DRAFT_ID}
          draftOnly
          centered
          disabled={pending}
          sendPending={pending}
          seed={seed}
          placeholder="Say what happened. Your agent looks into it and writes the report…"
          onSend={(text, files) => {
            if (files.length > 0)
              setError('Add pictures in the chat once it is open. They stay here until then.')
            else if (text.length > MAX_CHARS)
              setError('Keep this under 16,000 characters. You can add more in the chat.')
            else void start(text)
            // The text stays until the session is open, so a failure loses nothing.
            return false
          }}
          leading={
            <div className="ari-picker-group">
              <SessionModelPicker
                driverKind={agent.driverKind}
                modelId={agent.modelId}
                disabled={pending}
                onChange={(pick) =>
                  setAgent((previous) => ({
                    ...previous,
                    ...pick,
                    effort: pick.driverKind === previous.driverKind ? previous.effort : null,
                  }))
                }
                effort={agent.effort}
                onEffortChange={(effort) => setAgent((previous) => ({ ...previous, effort }))}
                disabledReason={null}
              />
              <PermissionModeChip
                driverKind={agent.driverKind}
                mode={agent.permissionMode}
                onChange={(permissionMode) =>
                  setAgent((previous) => ({ ...previous, permissionMode }))
                }
              />
            </div>
          }
        />
      </ComposerDock>
    </div>
  )
}
