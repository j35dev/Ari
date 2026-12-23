import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { DriverKind } from '@ari/contracts/common'
import type { DiscoveredProject } from '@ari/contracts/project'
import type { Settings } from '@ari/contracts/settings'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'
import { useEngineSettings } from '../settings/useEngineSettings'
import { MAIN_AGENTS, productName, usable, usableAgents, type CliAgent } from './agent-catalog'
import { OnboardingFrame } from './OnboardingFrame'
import { SetupKey } from './SetupKey'
import { LAUNCH_HOLD_MS, SetupLaunch } from './SetupLaunch'
import { QuietAction } from './SetupParts'
import { SetupOthers, SetupQuestion, SetupStart, type StartPick } from './SetupChoice'
import { SetupProgress } from './SetupProgress'
import {
  createOnboardingCompletion,
  type OnboardingChoice,
  type OnboardingFailure,
  type OnboardingOutcome,
} from './onboarding-completion'
import { stepVariants, useCalm } from './onboarding-motion'
import { OLLAMA, connectCompany, localModels } from './setup-key'
import { useAgentSetup } from './use-agent-setup'

const log = createLogger('onboarding:wizard')

/**
 * `question` is the only step most people see. `others` and `start` answer it
 * further, `progress` and `key` make the answer work, and `launch` opens Ari.
 */
export type OnboardingStep = 'question' | 'others' | 'start' | 'key' | 'progress' | 'launch'

const DEPTH: Record<OnboardingStep, number> = {
  question: 0,
  others: 1,
  start: 1,
  key: 2,
  progress: 3,
  launch: 4,
}

/** Offered folders: the ones used last, enough to recognise and few enough to say yes to. */
const FOLDER_LIMIT = 3

/** Keys typed here belong to the control, not to the wizard's Enter/Esc. */
function ownsKey(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.closest('.xterm')) return true
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true
  // Enter on an answer goes on with it, so a choice made by keyboard takes one press.
  if (target.getAttribute('role') === 'radio') return false
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement)
    return key === 'Enter'
  return key === 'Enter' && (target instanceof HTMLButtonElement || target.closest('a') !== null)
}

export interface OnboardingFinish {
  /** Zoom the stage into the workspace; false lands there plainly. */
  animate: boolean
}

/**
 * First launch to first message: one question, answered in advance from what
 * is on this computer, and one button that does whatever the answer needs.
 * Skip works from every step, and nothing is saved before the end.
 */
export function OnboardingWizard({
  settings,
  returning,
  createFirstSession = !returning,
  onFinished,
  onLeave,
}: {
  settings: Settings
  returning: boolean
  /** A resumed setup may already have created its first session before a failed save. */
  createFirstSession?: boolean
  onFinished: (outcome: OnboardingOutcome, finish: OnboardingFinish) => void
  onLeave: () => void
}) {
  const { update } = useEngineSettings()
  const calm = useCalm()
  const setup = useAgentSetup()
  const [finish] = useState(() => createOnboardingCompletion(update))
  const [step, setStep] = useState<OnboardingStep>('question')
  const [direction, setDirection] = useState(1)
  const [chosen, setChosen] = useState<CliAgent | null>(null)
  const [startPick, setStartPick] = useState<StartPick>('codex')
  const [downloads, setDownloads] = useState(false)
  /** Where "Choose something else" leads back to. */
  const [origin, setOrigin] = useState<OnboardingStep>('question')
  const [folders, setFolders] = useState<DiscoveredProject[]>([])
  const [addFolders, setAddFolders] = useState(false)
  const [ollama, setOllama] = useState(0)
  const [connecting, setConnecting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<OnboardingFailure | null>(null)
  const [launchTitle, setLaunchTitle] = useState('You’re ready')
  const attempted = useRef<OnboardingChoice | null>(null)
  const controller = useRef<AbortController | null>(null)
  const primary = useRef<HTMLButtonElement | null>(null)
  const handoff = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    void rpc
      .invoke('project.discover')
      .then((found) => {
        // Repositories only: agent history also remembers scratch and temp folders.
        if (alive.current)
          setFolders(found.projects.filter((p) => p.branch !== null).slice(0, FOLDER_LIMIT))
      })
      .catch((error: unknown) => log.warn('folder discovery failed', error))
    return () => {
      alive.current = false
      controller.current?.abort()
      if (handoff.current) clearTimeout(handoff.current)
    }
  }, [])

  const go = useCallback((next: OnboardingStep) => {
    setStep((prev) => {
      setDirection(DEPTH[next] >= DEPTH[prev] ? 1 : -1)
      return next
    })
  }, [])

  // The best answer this computer suggests: something ready, then something
  // installed, then an app whose account would work.
  const { detections, isReady, task } = setup
  const suggested = useMemo((): CliAgent | null => {
    const found = usableAgents(detections).map((row) => row.kind as CliAgent)
    const ready = found.filter((kind) => isReady(kind))
    const saved = settings.sessions.defaultDriverKind as CliAgent
    return (
      (ready.includes(saved) ? saved : undefined) ??
      ready[0] ??
      found.find((kind) => MAIN_AGENTS.includes(kind)) ??
      MAIN_AGENTS.find(
        (kind) => detections?.find((row) => row.kind === kind)?.desktopApp !== undefined,
      ) ??
      null
    )
  }, [detections, isReady, settings.sessions.defaultDriverKind])
  const pick = chosen ?? suggested

  const complete = useCallback(
    async (choice: OnboardingChoice, animate: boolean): Promise<void> => {
      if (controller.current && !controller.current.signal.aborted) return
      const operation = new AbortController()
      controller.current = operation
      attempted.current = choice
      setSaving(true)
      setFailure(null)
      const startedAt = Date.now()
      const result = await finish(choice, operation.signal)
      if (operation.signal.aborted) return
      controller.current = null
      setSaving(false)
      if (!result.ok) {
        go('launch')
        setFailure(result.error)
        return
      }
      const outcome = result.value
      if (!animate || calm) {
        onFinished(outcome, { animate: false })
        return
      }
      // Saving is already done; the hold only lets the mark land.
      handoff.current = setTimeout(
        () => onFinished(outcome, { animate: true }),
        Math.max(0, LAUNCH_HOLD_MS - (Date.now() - startedAt)),
      )
    },
    [calm, finish, go, onFinished],
  )

  const launch = useCallback(
    (driverKind: DriverKind): void => {
      setLaunchTitle(
        driverKind === 'ari-core' ? 'You’re ready' : `${productName(driverKind, true)} is ready`,
      )
      go('launch')
      void complete(
        {
          projects: addFolders ? folders : [],
          driverKind,
          permissionMode: settings.sessions.defaultPermissionMode,
          createSession: createFirstSession,
        },
        true,
      )
    },
    [
      addFolders,
      complete,
      createFirstSession,
      folders,
      go,
      settings.sessions.defaultPermissionMode,
    ],
  )

  // An agent that has become ready needs nothing more from anyone.
  const readyKind = step === 'progress' && task?.step === 'ready' ? task.kind : null
  const launchRef = useRef(launch)
  launchRef.current = launch
  useEffect(() => {
    if (readyKind !== null) launchRef.current(readyKind)
  }, [readyKind])

  const begin = (kind: CliAgent, from: OnboardingStep): void => {
    if (isReady(kind)) {
      launch(kind)
      return
    }
    setOrigin(from)
    setDownloads(!usable(detections?.find((row) => row.kind === kind)))
    go('progress')
    void setup.run(kind)
  }

  const openStart = (): void => {
    go('start')
    void localModels().then((count) => {
      if (!alive.current || count === 0) return
      setOllama(count)
      // Already on this computer and free: nothing is quicker.
      setStartPick((prev) => (prev === 'codex' ? 'local' : prev))
    })
  }

  const start = async (): Promise<void> => {
    if (startPick === 'key') return go('key')
    if (startPick !== 'local') return begin(startPick, 'start')
    setConnecting(true)
    setStartError(null)
    const problem = await connectCompany(OLLAMA, null).catch((error: unknown) => {
      log.warn('local models could not be connected', error)
      return 'Ari couldn’t save this. Try again.'
    })
    if (!alive.current) return
    setConnecting(false)
    if (problem === null) launch('ari-core')
    else setStartError(problem)
  }

  const skip = (): void => {
    setup.stop()
    if (returning || attempted.current !== null) {
      onLeave()
      return
    }
    void complete(
      {
        projects: [],
        driverKind: null,
        permissionMode: settings.sessions.defaultPermissionMode,
        createSession: false,
      },
      false,
    )
  }

  const back = useCallback((): void => {
    if (step === 'progress') {
      setup.stop()
      go(origin)
    } else if (step === 'key') go('start')
    else if (step === 'others' || step === 'start') go('question')
  }, [go, origin, setup, step])

  // Enter continues and Esc goes back, unless the focused control wants the key.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return
      if (event.key !== 'Enter' && event.key !== 'Escape') return
      if (ownsKey(event.target, event.key)) return
      if (event.key === 'Escape') {
        if (step === 'question' || step === 'launch') return
        event.preventDefault()
        back()
        return
      }
      const button = primary.current
      if (button?.isConnected && !button.disabled) {
        event.preventDefault()
        button.click()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [back, step])

  // Each step's heading takes focus as it arrives, so screen readers announce it.
  const headingRef = useCallback((node: HTMLHeadingElement | null) => {
    node?.focus({ preventScroll: true })
  }, [])
  const primaryRef = useCallback((node: HTMLButtonElement | null) => {
    if (node) primary.current = node
  }, [])

  const progress = step === 'progress' && task !== null && task.step !== 'ready' ? task : null
  // Within progress, a stop that needs the user arrives as a step of its own.
  const viewKey =
    step === 'progress' ? `progress-${progress?.step === 'failed' ? 'failed' : progress?.step === 'needs-tool' ? 'tool' : 'run'}` : step
  const working =
    progress !== null && (progress.step === 'checking' || progress.step === 'installing')
  return (
    <OnboardingFrame
      mark={
        // Amber says "waiting for you", so a question that is simply open stays drawn.
        working || connecting
          ? 'steady'
          : step === 'progress' || failure !== null
            ? 'still'
            : 'once'
      }
      footer={
        step === 'launch' ? null : (
          <div className="mt-1 flex items-center justify-center gap-1">
            {/* A stop within progress has its own way to something else. */}
            {step !== 'question' && (step !== 'progress' || working || progress?.step === 'signing-in') && (
              <QuietAction onClick={back}>{step === 'progress' ? 'Cancel' : 'Back'}</QuietAction>
            )}
            <QuietAction onClick={skip}>
              {returning ? 'Back to Ari' : 'Skip for now'}
            </QuietAction>
          </div>
        )
      }
    >
      <AnimatePresence initial={false} mode="popLayout" custom={direction}>
        <motion.div
          key={viewKey}
          custom={direction}
          variants={stepVariants}
          initial="enter"
          animate="center"
          exit="exit"
          className="flex w-full flex-col items-center"
        >
          {step === 'question' && (
            <SetupQuestion
              setup={setup}
              pick={pick}
              onPick={setChosen}
              onGo={() => {
                if (pick !== null) begin(pick, 'question')
              }}
              onOthers={() => go('others')}
              onNone={openStart}
              folders={folders.map((folder) => folder.name)}
              addFolders={addFolders}
              onAddFolders={setAddFolders}
              headingRef={headingRef}
              primaryRef={primaryRef}
            />
          )}
          {step === 'others' && (
            <SetupOthers
              setup={setup}
              pick={pick}
              onPick={setChosen}
              onGo={() => {
                if (pick !== null) begin(pick, 'others')
              }}
              headingRef={headingRef}
              primaryRef={primaryRef}
            />
          )}
          {step === 'start' && (
            <SetupStart
              pick={startPick}
              onPick={(next) => {
                setStartPick(next)
                setStartError(null)
              }}
              onGo={() => void start()}
              localModels={ollama}
              busy={connecting}
              error={startError}
              headingRef={headingRef}
              primaryRef={primaryRef}
            />
          )}
          {step === 'key' && (
            <SetupKey
              onConnected={() => launch('ari-core')}
              headingRef={headingRef}
              primaryRef={primaryRef}
            />
          )}
          {progress !== null && (
            <SetupProgress
              task={progress}
              downloads={downloads}
              setup={setup}
              onOther={back}
              onUseAnyway={() => launch(progress.kind)}
              headingRef={headingRef}
              primaryRef={primaryRef}
            />
          )}
          {step === 'launch' && (
            <SetupLaunch
              title={launchTitle}
              saving={saving}
              failure={failure}
              onRetry={() => {
                if (attempted.current) void complete(attempted.current, true)
              }}
              onWithoutFolders={() => {
                const last = attempted.current
                if (!last) return
                void complete(
                  {
                    ...last,
                    projects: last.projects.filter((p) => !failure?.failedPaths.includes(p.path)),
                  },
                  true,
                )
              }}
              onLeave={onLeave}
              headingRef={headingRef}
              primaryRef={primaryRef}
            />
          )}
        </motion.div>
      </AnimatePresence>
    </OnboardingFrame>
  )
}
