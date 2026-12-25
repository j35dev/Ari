import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  LoaderCircle,
  MessageCircle,
  Mic,
} from 'lucide-react'
import type { PermissionMode } from '@ari/contracts/common'
import { DEFAULT_PERMISSION_MODE } from '@ari/contracts/common'
import { LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import { projectLabel } from '@ari/contracts/project'
import { FoldMark } from '@ari/ui/fold-mark'
import { modelChipLabel } from '../../components/ModelPicker'
import { SessionControls } from '../../components/SessionControls'
import { AttachButton, AttachedPictures } from '../../components/Attach'
import { GrowingField } from '../../components/GrowingField'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import { sessionIdOf } from '../../lib/command-result'
import { readDraft, writeDraft } from '../../lib/draft'
import { leftOpen, outcomeOf } from '../../lib/command-outcome'
import { outboxFor, returnToDraft } from '../../lib/outbox'
import type { MobileSession } from '../../lib/session'
import { heldPictures, holdPictures } from '../../lib/new-pictures'
import { fitPicture, MOST_PICTURES, stagePicture } from '../../lib/stage-picture'
import { tapFeedback } from '../../lib/attention-signals'
import { useDictation } from '../../lib/use-dictation'
import { readCreation, writeCreation, type NewSessionRequest } from '../../lib/new-session'

/** Kept beside the `$new` draft: the project it was written for, or none. */
const DRAFT_PROJECT = '$new-project'

/**
 * A conversation that does not exist yet. Sending creates the session once,
 * looking for it when the answer is lost, then sends the first message.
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
  // The project worked in last, until one is chosen; the list may still be on its way.
  const latest = app.sessions
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .find((entry) => app.projects.some((candidate) => candidate.id === entry.projectId))?.projectId
  const [text, setText] = useState(restored?.draft ?? readDraft(app.origin, '$new', deviceId))
  const [pictures, setPictures] = useState(() => heldPictures(app.origin, deviceId, '$new'))
  const hasWords = text.trim() !== '' || pictures.length > 0
  const [chosen, setProject] = useState(restored?.projectId ?? projectId ?? '')
  /** Where an unsent draft was going to start, for as long as that is still offered. */
  const [kept] = useState(() => (hasWords ? readDraft(app.origin, DRAFT_PROJECT, deviceId) : ''))
  const keptOffered =
    kept === LOOSE_PROJECT_ID ? loose : app.projects.some((entry) => entry.id === kept)
  const picked = chosen !== '' ? chosen : keptOffered ? kept : ''
  const project =
    picked !== '' ? picked : (latest ?? app.projects[0]?.id ?? (loose ? LOOSE_PROJECT_ID : ''))
  const [provider, setProvider] = useState(restored?.driverKind ?? '')
  const [model, setModel] = useState(restored?.modelId ?? '')
  const [effort, setEffort] = useState<string | null>(restored?.effort ?? null)
  const [speed, setSpeed] = useState<string | null>(restored?.speed ?? null)
  const [mode, setMode] = useState<PermissionMode | null>(restored?.permissionMode ?? null)
  const [fitting, setFitting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  /** A chat whose start nobody has confirmed yet. */
  const pending = useRef<NewSessionRequest | null>(restored)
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
    writeDraft(app.origin, DRAFT_PROJECT, hasWords ? chosen || kept : '', deviceId)
  }, [app.origin, deviceId, hasWords, chosen, kept])
  useEffect(() => {
    holdPictures(app.origin, deviceId, '$new', pictures)
  }, [app.origin, deviceId, pictures])
  /** The chat they go to does not exist yet, so they wait on the phone until it does. */
  async function attach(files: readonly File[]): Promise<void> {
    setFitting(true)
    setFailure(null)
    try {
      for (const file of files) {
        const picture = await fitPicture(file)
        if (!alive.current) return
        setPictures((held) => [...held, picture].slice(0, MOST_PICTURES))
      }
    } catch (error) {
      if (alive.current)
        setFailure(error instanceof Error ? error.message : 'Could not read this image.')
    } finally {
      if (alive.current) setFitting(false)
    }
  }

  async function start(): Promise<void> {
    const { session } = app
    if (busy || fitting || session === null || !project || !hasWords) return
    const command = {
      key: crypto.randomUUID(),
      projectId: project,
      driverKind: provider,
      modelId: model,
      effort,
      ...(speed === null ? {} : { speed }),
      permissionMode: mode,
      draft: text.trim(),
      ...(pictures.length === 0 ? {} : { pictures: pictures.length }),
    }
    if (!writeCreation(app.origin, deviceId, command)) {
      setFailure(
        'This phone is out of space, so the chat was not started. Free some, then send again.',
      )
      return
    }
    dictation.finish()
    setBusy(true)
    setFailure(null)
    pending.current = command
    try {
      const result = await session.send(
        {
          op: 'session.create',
          projectId: command.projectId,
          ...(command.driverKind === '' ? {} : { driverKind: command.driverKind }),
          ...(command.modelId === '' ? {} : { modelId: command.modelId }),
          ...(command.permissionMode === null ? {} : { permissionMode: command.permissionMode }),
          ...(command.effort === null ? {} : { effort: command.effort }),
          ...(command.speed ? { speed: command.speed } : {}),
        },
        command.key,
      )
      const id = sessionIdOf(result)
      if (id === null) await find(session, command, null)
      else await opened(session, id, command)
    } catch (error) {
      if (leftOpen(error)) await find(session, command, error)
      else turnedAway(error)
    }
  }

  /** The answer was lost: looks for the chat, and starts nothing twice. */
  async function find(
    session: MobileSession,
    command: NewSessionRequest,
    error: unknown,
  ): Promise<void> {
    if (alive.current) setBusy(true)
    const outcome = await outcomeOf(session, command.key, {
      valid: (result) => sessionIdOf(result) !== null,
    })
    const id = outcome.is === 'done' ? sessionIdOf(outcome.result) : null
    if (id !== null) {
      await opened(session, id, command)
      return
    }
    if (outcome.is === 'refused') {
      turnedAway(error)
      return
    }
    if (!alive.current) return
    setBusy(false)
    setFailure('Couldn’t confirm this chat was started. Look on Home before you send it again.')
  }

  function turnedAway(error: unknown): void {
    pending.current = null
    writeCreation(app.origin, deviceId, null)
    if (!alive.current) return
    setBusy(false)
    setFailure(error instanceof Error ? error.message : 'Your computer did not start this chat.')
  }

  /** Finishes what was started even if this screen has been left: a chat needs its first words. */
  async function opened(
    session: MobileSession,
    id: string,
    command: NewSessionRequest,
  ): Promise<void> {
    pending.current = null
    // Left and come back to, two screens may find the same chat; the first one sends.
    const first = readCreation(app.origin, deviceId)?.key === command.key
    if (!first) {
      if (alive.current) onOpen(id)
      return
    }
    writeCreation(app.origin, deviceId, null)
    if (readDraft(app.origin, '$new', deviceId).trim() === command.draft) {
      writeDraft(app.origin, '$new', '', deviceId)
      writeDraft(app.origin, DRAFT_PROJECT, '', deviceId)
    }
    const files = heldPictures(app.origin, deviceId, '$new')
    holdPictures(app.origin, deviceId, '$new', [])
    const attachmentIds: string[] = []
    let whole = files.length === (command.pictures ?? 0)
    try {
      if (whole)
        for (const file of files)
          for (const { id: staged } of await stagePicture(session, id, file))
            attachmentIds.push(staged)
    } catch (error) {
      console.warn('Started a chat; its pictures did not arrive', error)
      whole = false
    }
    if (!whole) {
      // Words about a picture say little without it: both wait in the chat's composer.
      returnToDraft(app.origin, deviceId, id, command.draft)
      holdPictures(app.origin, deviceId, id, files)
    } else if (command.draft !== '' || attachmentIds.length > 0) {
      const outbox = outboxFor(app.origin, deviceId, id)
      // Whatever happens to the first message, the chat exists, so it opens holding it.
      const sent = await outbox.send(
        session,
        { text: command.draft, mode: 'send', attachmentIds },
        { messages: [], queued: [] },
      )
      if (sent.is === 'refused' || sent.is === 'unkept') {
        returnToDraft(app.origin, deviceId, id, command.draft)
        holdPictures(app.origin, deviceId, id, files)
      }
    }
    await app
      .refresh()
      .catch((error: unknown) => console.warn('Started a chat; refreshing the list failed', error))
    if (alive.current) onOpen(id)
  }

  // One left behind by a reload is looked for by itself, and again once the
  // computer is back, for as long as its words have not been changed.
  const resume = useEffectEvent((): void => {
    const { session } = app
    const command = pending.current
    if (busy || session === null || command === null || text.trim() !== command.draft) return
    setFailure(null)
    void find(session, command, null)
  })
  useEffect(() => {
    if (app.connection === 'connected') resume()
  }, [app.connection, app.session, app.wake])

  const locked = busy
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
        <h1 className="text-balance text-[28px] font-semibold leading-[1.15] tracking-[-0.045em] [word-spacing:0.07em]">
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
          <AttachedPictures
            items={pictures.map((file, index) => ({ key: String(index), name: file.name, file }))}
            disabled={locked}
            onRemove={(key) =>
              setPictures((held) => held.filter((_, index) => String(index) !== key))
            }
          />
          <GrowingField
            ref={area}
            value={text}
            onChange={(event) => setText(event.target.value)}
            autoFocus
            disabled={locked}
            placeholder={dictation.listening ? 'Listening…' : 'Say what you want done'}
            aria-label="Describe a task"
            className="max-h-[200px] min-h-[68px]"
          />
          <div className="flex items-center gap-1 px-2 pb-2">
            {app.session?.supports('attachments.stage') === true && (
              <AttachButton
                busy={fitting}
                disabled={locked || pictures.length >= MOST_PICTURES}
                onFiles={(files) => void attach(files.slice(0, MOST_PICTURES - pictures.length))}
              />
            )}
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
                speed={speed}
                permissionMode={
                  mode ?? app.catalog?.defaults?.permissionMode ?? DEFAULT_PERMISSION_MODE
                }
                disabled={locked}
                onModel={(nextProvider, nextModel) => {
                  // Levels belong to a provider and model, so a saved one may not carry over.
                  if (nextProvider !== provider || nextModel !== model) {
                    setEffort(null)
                    setSpeed(null)
                  }
                  setProvider(nextProvider)
                  setModel(nextModel)
                }}
                onEffort={setEffort}
                onSpeed={setSpeed}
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
              className="composer-button composer-send"
              aria-label={busy ? 'Starting this chat' : 'Send'}
              disabled={busy || app.connection !== 'connected' || fitting || !hasWords}
            >
              {busy ? (
                <LoaderCircle size={18} className="animate-spin" />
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
                emoji={<MessageCircle size={18} strokeWidth={1.8} />}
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
  emoji: ReactNode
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
