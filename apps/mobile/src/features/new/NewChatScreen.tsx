import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Check, ChevronDown, ChevronLeft, LoaderCircle, Mic } from 'lucide-react'
import type { PermissionMode } from '@ari/contracts/common'
import { DEFAULT_PERMISSION_MODE } from '@ari/contracts/common'
import { LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import { projectLabel } from '@ari/contracts/project'
import { FoldMark } from '@ari/ui/fold-mark'
import { modelChipLabel } from '../../components/ModelPicker'
import { SessionControls } from '../../components/SessionControls'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import { sessionIdOf } from '../../lib/command-result'
import { readDraft, writeDraft, writePending, type PendingSubmission } from '../../lib/draft'
import { RemoteError } from '../../lib/gateway-client'
import { checkCommandReceipt } from '../../lib/command-receipt'
import { tapFeedback } from '../../lib/attention-signals'
import { useDictation } from '../../lib/use-dictation'
import { readCreation, writeCreation, type NewSessionRequest } from '../../lib/new-session'

/** Failures after which the desktop may still have acted, so the same receipt is kept. */
const uncertain = (error: unknown): boolean =>
  !(error instanceof RemoteError) ||
  ['unreachable', 'internal_error', 'conflict'].includes(error.code)

/**
 * A conversation that does not exist yet. Sending creates the session once,
 * keeping its receipt through a lost answer, then sends the first message.
 */
export function NewChatScreen({
  projectId,
  onBack,
  onOpen,
}: {
  projectId?: string
  onBack: () => void
  onOpen: (sessionId: string) => void
}): ReactNode {
  const app = useApp()
  const deviceId = app.session?.deviceId ?? null
  const [restored] = useState(() => readCreation(app.origin, deviceId))
  const loose = app.session?.looseChats === true
  const [chosen, setProject] = useState(restored?.projectId ?? projectId ?? '')
  // The project worked in last, until one is chosen; the list may still be on its way.
  const latest = app.sessions
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .find((entry) => app.projects.some((candidate) => candidate.id === entry.projectId))?.projectId
  const project =
    chosen !== '' ? chosen : (latest ?? app.projects[0]?.id ?? (loose ? LOOSE_PROJECT_ID : ''))
  const [provider, setProvider] = useState(restored?.driverKind ?? '')
  const [model, setModel] = useState(restored?.modelId ?? '')
  const [effort, setEffort] = useState<string | null>(restored?.effort ?? null)
  const [mode, setMode] = useState<PermissionMode | null>(restored?.permissionMode ?? null)
  const [text, setText] = useState(restored?.draft ?? readDraft(app.origin, '$new', deviceId))
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [failure, setFailure] = useState<string | null>(
    restored === null
      ? null
      : 'The last new chat was not confirmed by your computer. Check its receipt to find the original session.',
  )
  const [pending, setPending] = useState<NewSessionRequest | null>(restored)
  const [picking, setPicking] = useState(false)
  const dictation = useDictation({ text, onText: setText, onError: setFailure })
  const area = useRef<HTMLTextAreaElement>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    writeDraft(app.origin, '$new', text, deviceId)
  }, [app.origin, deviceId, text])
  useEffect(() => {
    if (area.current !== null) {
      area.current.style.height = 'auto'
      area.current.style.height = `${Math.min(200, area.current.scrollHeight)}px`
    }
  }, [text])

  async function start(): Promise<void> {
    const session = app.session
    if (busy || session === null || !project || (pending === null && !text.trim())) return
    const command = pending ?? {
      key: crypto.randomUUID(),
      projectId: project,
      driverKind: provider,
      modelId: model,
      effort,
      permissionMode: mode,
      draft: text.trim(),
    }
    if (!writeCreation(app.origin, deviceId, command)) {
      setFailure(
        'This browser cannot keep the receipt for a new chat. Free some browser storage, then send again.',
      )
      return
    }
    dictation.finish()
    setPending(command)
    setBusy(true)
    setChecking(pending !== null)
    setFailure(null)
    let id: string | null
    try {
      id = sessionIdOf(
        pending !== null
          ? await checkCommandReceipt(session, command.key)
          : await session.send(
              {
                op: 'session.create',
                projectId: command.projectId,
                ...(command.driverKind === '' ? {} : { driverKind: command.driverKind }),
                ...(command.modelId === '' ? {} : { modelId: command.modelId }),
                ...(command.permissionMode === null
                  ? {}
                  : { permissionMode: command.permissionMode }),
                ...(command.effort === null ? {} : { effort: command.effort }),
              },
              command.key,
            ),
      )
      if (!alive.current) return
      if (id === null)
        throw new Error('Your computer did not return a session. Check its original receipt.')
    } catch (error) {
      if (!alive.current) return
      setFailure(error instanceof Error ? error.message : 'Could not start this chat.')
      if (!uncertain(error)) {
        setPending(null)
        writeCreation(app.origin, deviceId, null)
      }
      setBusy(false)
      setChecking(false)
      return
    }
    writeCreation(app.origin, deviceId, null)
    writeDraft(app.origin, '$new', '', deviceId)
    await sendFirst(id, command.draft)
    if (!alive.current) return
    await app
      .refresh()
      .catch((error: unknown) => console.warn('Started a chat; refreshing the list failed', error))
    if (alive.current) onOpen(id)
  }

  /** Whatever happens to the first message, the session exists, so it opens holding the message. */
  async function sendFirst(sessionId: string, message: string): Promise<void> {
    if (message === '' || app.session === null) return
    const receipt: PendingSubmission = {
      key: crypto.randomUUID(),
      text: message,
      mode: 'send',
      attachmentIds: [],
    }
    if (!writePending(app.origin, deviceId, sessionId, receipt)) {
      writeDraft(app.origin, sessionId, message, deviceId)
      return
    }
    try {
      await app.session.send({ op: 'session.prompt', sessionId, text: message }, receipt.key)
      if (!alive.current) return
      writePending(app.origin, deviceId, sessionId, null)
    } catch (error) {
      if (!alive.current) return
      if (uncertain(error)) return
      writePending(app.origin, deviceId, sessionId, null)
      writeDraft(app.origin, sessionId, message, deviceId)
    }
  }

  const locked = busy || pending !== null
  const open = app.projects.find((entry) => entry.id === project)
  const place = open === undefined ? null : projectLabel(open.name)
  const choices = app.projects.length + (loose ? 1 : 0)
  const driver = provider || app.catalog?.defaults?.driverKind || ''
  if (project === '')
    return (
      <div className="mobile-shell">
        <Header onBack={onBack} />
        <div className="rise-late px-4 pt-4">
          <h1 className="text-[28px] font-semibold leading-[1.12] tracking-[-0.045em] [word-spacing:0.07em]">
            Add a project first
          </h1>
          <p className="mt-2 max-w-[20rem] text-[16px] leading-relaxed text-fg-muted">
            On your computer, open Ari and choose a folder to work in. It shows up here by itself.
          </p>
        </div>
      </div>
    )
  return (
    <div className="mobile-shell">
      <Header onBack={onBack} />
      <div className="rise-late flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 pb-4 text-center">
        <span className="new-mark mb-5">
          <FoldMark width={44} pace="once" />
        </span>
        <h1 className="text-[28px] font-semibold leading-[1.15] tracking-[-0.045em] [word-spacing:0.07em]">
          {place === null ? 'What’s on your mind?' : 'What should we build in'}
        </h1>
        {/* With no project to choose there is nothing to say about one. */}
        {(place !== null || choices > 1) && (
          <button
            type="button"
            aria-label={`Project: ${place?.label ?? 'No project'}`}
            disabled={locked || choices < 2}
            onClick={() => setPicking(true)}
            className={`flex min-h-11 max-w-full items-center gap-2 px-2 ${
              place === null
                ? 'mt-1 text-[16px] text-fg-muted'
                : 'text-[28px] font-semibold leading-[1.15] tracking-[-0.045em] [word-spacing:0.07em] text-fg-muted'
            }`}
          >
            {place !== null && place.emoji !== null && (
              <span aria-hidden className="text-[24px]">
                {place.emoji}
              </span>
            )}
            <span className="min-w-0 truncate">
              {place === null ? 'No project' : `${place.label}?`}
            </span>
            {choices > 1 && (
              <ChevronDown
                size={place === null ? 16 : 22}
                strokeWidth={2.2}
                aria-hidden
                className="shrink-0 text-fg-subtle"
              />
            )}
          </button>
        )}
      </div>
      {failure !== null && (
        <p role="alert" className="error-banner mx-4 mt-0">
          {failure}
        </p>
      )}
      <form
        className="mobile-composer relative z-10 shrink-0 px-3 pt-1"
        onSubmit={(event) => {
          event.preventDefault()
          tapFeedback()
          void start()
        }}
      >
        <div className="dock-card dock-grow shadow-[var(--ari-shadow-2)]">
          <textarea
            ref={area}
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={2}
            autoFocus
            disabled={locked}
            placeholder={dictation.listening ? 'Listening…' : 'Say what you want done'}
            aria-label="Describe a task"
            className="block max-h-[200px] min-h-[68px] w-full resize-none bg-transparent px-4 pb-1 pt-3 text-[16px] leading-6 outline-none placeholder:text-fg-subtle"
          />
          <div className="flex items-center gap-1 px-2 pb-2">
            <div className="flex min-w-0 flex-1">
              <SessionControls
                driverKind={driver}
                picked={provider}
                modelId={model}
                modelLabel={modelChipLabel(
                  app.catalog,
                  driver,
                  model || (provider === '' ? (app.catalog?.defaults?.modelId ?? '') : ''),
                )}
                effort={effort}
                permissionMode={
                  mode ?? app.catalog?.defaults?.permissionMode ?? DEFAULT_PERMISSION_MODE
                }
                disabled={locked}
                onModel={(nextProvider, nextModel) => {
                  // Levels belong to a provider and model, so a saved one may not carry over.
                  if (nextProvider !== provider || nextModel !== model) setEffort(null)
                  setProvider(nextProvider)
                  setModel(nextModel)
                }}
                onEffort={setEffort}
                onMode={setMode}
              />
            </div>
            {dictation.supported && (
              <button
                type="button"
                className={`composer-button ${dictation.listening ? 'text-accent' : 'text-fg-muted'}`}
                aria-label={dictation.listening ? 'Stop dictating' : 'Dictate'}
                aria-pressed={dictation.listening}
                disabled={locked}
                onClick={dictation.toggle}
              >
                <Mic
                  size={19}
                  strokeWidth={1.9}
                  className={dictation.listening ? 'status-pulse' : ''}
                />
              </button>
            )}
            <button
              type="submit"
              className={
                pending !== null && !busy
                  ? 'inline-flex h-10 shrink-0 items-center justify-center rounded-full bg-accent px-3.5 text-[13px] font-medium text-fg-on-accent disabled:opacity-50'
                  : 'composer-button composer-send'
              }
              aria-label={
                checking && busy
                  ? 'Checking receipt'
                  : pending !== null
                    ? 'Check request receipt'
                    : 'Send'
              }
              disabled={
                busy || app.connection !== 'connected' || (pending === null && !text.trim())
              }
            >
              {busy ? (
                <LoaderCircle size={18} className="animate-spin" />
              ) : pending !== null ? (
                'Check receipt'
              ) : (
                <ArrowUp size={20} strokeWidth={2.3} />
              )}
            </button>
          </div>
        </div>
      </form>
      {picking && (
        <BottomSheet title="Project" onClose={() => setPicking(false)}>
          <ul className="pb-2">
            {app.projects.map((entry) => {
              const { emoji, label } = projectLabel(entry.name)
              return (
                <ProjectChoice
                  key={entry.id}
                  emoji={emoji}
                  label={label}
                  chosen={entry.id === project}
                  onPress={() => {
                    setProject(entry.id)
                    setPicking(false)
                  }}
                />
              )
            })}
            {loose && (
              <ProjectChoice
                emoji={null}
                label="No project"
                detail="Just a chat, in a folder of its own"
                chosen={project === LOOSE_PROJECT_ID}
                onPress={() => {
                  setProject(LOOSE_PROJECT_ID)
                  setPicking(false)
                }}
              />
            )}
          </ul>
        </BottomSheet>
      )}
    </div>
  )
}

function Header({ onBack }: { onBack: () => void }): ReactNode {
  return (
    <header className="flex shrink-0 items-center px-1.5 pt-[max(0.25rem,env(safe-area-inset-top))]">
      <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
        <ChevronLeft size={24} strokeWidth={1.9} />
      </button>
    </header>
  )
}

function ProjectChoice({
  emoji,
  label,
  detail,
  chosen,
  onPress,
}: {
  emoji: string | null
  label: string
  detail?: string
  chosen: boolean
  onPress: () => void
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        aria-pressed={chosen}
        className="flex min-h-[52px] w-full items-center gap-3 py-1.5 text-left"
        onClick={onPress}
      >
        <span aria-hidden className="flex w-6 shrink-0 justify-center text-[18px] text-fg-subtle">
          {emoji ?? <span className="size-2 rounded-full bg-current opacity-60" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[16px]">{label}</span>
          {detail !== undefined && (
            <span className="block truncate text-[13px] text-fg-subtle">{detail}</span>
          )}
        </span>
        {chosen && <Check size={18} aria-hidden className="shrink-0 text-accent" />}
      </button>
    </li>
  )
}
