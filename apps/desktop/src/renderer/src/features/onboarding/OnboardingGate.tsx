import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Settings } from '@ari/contracts/settings'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'
import { saveLastPick } from '../composer/last-pick'
import { visibleProjects, visibleSessions } from '../aria/visibility'
import { OnboardingFrame } from './OnboardingFrame'
import { OnboardingWizard, type OnboardingFinish } from './OnboardingWizard'
import { PrimaryAction, QuietAction, StepTitle } from './SetupParts'
import type { OnboardingOutcome } from './onboarding-completion'
import { noteSetupDisplayed, setOnboardingShown, setSetupOpener } from './onboarding-presence'
import './onboarding.css'

const log = createLogger('onboarding:gate')
const LOAD_TIMEOUT_MS = 15_000
/** How long the stage takes to zoom away into the workspace (matches onboarding.css). */
export const ONBOARDING_EXIT_MS = 420
/** The longest the finished stage waits for the workspace to land before zooming anyway. */
export const ONBOARDING_LAND_TIMEOUT_MS = 10_000

type SetupState = {
  status: 'setup'
  settings: Settings
  returning: boolean
  createFirstSession: boolean
}
type GateState = { status: 'loading' | 'error' | 'closed' } | SetupState
export interface OnboardingWorkspaceProps {
  onOpenSetup: () => void
  setupCovered: boolean
  onboardingOutcome: OnboardingOutcome | null
  /** The workspace has opened what setup chose; the finished stage may zoom away. */
  onLanded: () => void
}

/** Waits for authoritative boot data and keeps an established workspace mounted during re-entry. */
export function OnboardingGate({
  children,
}: {
  children: (props: OnboardingWorkspaceProps) => ReactNode
}) {
  const [state, setState] = useState<GateState>({ status: 'loading' })
  const [mounted, setMounted] = useState(false)
  const [outcome, setOutcome] = useState<OnboardingOutcome | null>(null)
  /**
   * The finished setup, kept on top until the workspace has landed under it
   * (`zooming` false), then while it zooms away into it.
   */
  const [exiting, setExiting] = useState<{ setup: SetupState; zooming: boolean } | null>(null)
  /** Counts setup runs, so running it again starts a fresh wizard. */
  const [run, setRun] = useState(0)
  const stateRef = useRef(state)
  stateRef.current = state
  const generation = useRef(0)
  const previousFocus = useRef<HTMLElement | null>(null)
  const load = useCallback(async (returning = false) => {
    const mine = ++generation.current
    setState({ status: 'loading' })
    const timer = setTimeout(() => {
      if (mine !== generation.current) return
      generation.current++
      log.warn('workspace check timed out')
      setState({ status: 'error' })
    }, LOAD_TIMEOUT_MS)
    try {
      const [settings, projects, sessions] = await Promise.all([
        rpc.invoke('settings.get'),
        rpc.invoke('project.list'),
        rpc.invoke('session.list'),
      ])
      if (mine !== generation.current) return
      if (returning)
        setState({ status: 'setup', settings, returning: true, createFirstSession: false })
      else if (
        settings.onboarding?.completedAt != null ||
        (settings.onboarding === undefined &&
          (visibleProjects(projects).length > 0 || visibleSessions(sessions).length > 0))
      ) {
        setMounted(true)
        setState({ status: 'closed' })
        if (settings.onboarding?.completedAt == null) {
          void rpc
            .invoke('settings.update', { onboarding: { completedAt: Date.now() } })
            .catch((error: unknown) =>
              log.warn('existing workspace migration could not be saved', error),
            )
        }
      } else {
        // A partial import must not masquerade as a legacy installation after a restart.
        const prepared =
          settings.onboarding === undefined
            ? await rpc.invoke('settings.update', { onboarding: { completedAt: null } })
            : settings
        if (mine === generation.current)
          setState({
            status: 'setup',
            settings: prepared,
            returning: false,
            createFirstSession: visibleSessions(sessions).length === 0,
          })
      }
    } catch (error) {
      log.warn('workspace check failed', error)
      if (mine === generation.current) setState({ status: 'error' })
    } finally {
      clearTimeout(timer)
    }
  }, [])
  useEffect(() => {
    void load()
    return () => {
      generation.current++
    }
  }, [load])
  const leave = useCallback(
    (
      result: OnboardingOutcome = { sessionId: null, projectId: null, driverKind: null },
      finish: OnboardingFinish = { animate: false },
    ) => {
      generation.current++
      if (result.driverKind !== null)
        saveLastPick({ driverKind: result.driverKind, modelId: null, effort: null })
      const current = stateRef.current
      if (finish.animate && current.status === 'setup')
        setExiting({ setup: current, zooming: false })
      setOutcome(result)
      setMounted(true)
      setState({ status: 'closed' })
    },
    [],
  )
  const landed = useCallback(() => {
    setExiting((prev) => (prev && !prev.zooming ? { ...prev, zooming: true } : prev))
  }, [])
  // The zoom is decoration over a workspace that is already live underneath;
  // a workspace that never reports landing still gets it after a ceiling.
  useEffect(() => {
    if (exiting === null) return
    const timer = exiting.zooming
      ? setTimeout(() => setExiting(null), ONBOARDING_EXIT_MS)
      : setTimeout(landed, ONBOARDING_LAND_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [exiting, landed])
  useEffect(() => {
    if (
      state.status === 'closed' &&
      outcome?.sessionId == null &&
      outcome?.projectId == null &&
      previousFocus.current?.isConnected
    )
      previousFocus.current.focus({ preventScroll: true })
  }, [state.status, outcome])
  const open = useCallback(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    // A new run replaces a finished stage that may still be zooming away.
    setExiting(null)
    setRun((prev) => prev + 1)
    void load(true)
  }, [load])
  useEffect(() => {
    setSetupOpener(open)
    return () => setSetupOpener(null)
  }, [open])
  const covered = state.status !== 'closed'
  useEffect(() => {
    setOnboardingShown(covered)
  }, [covered])
  useEffect(() => () => setOnboardingShown(false), [])
  useEffect(() => {
    if (state.status === 'setup') noteSetupDisplayed()
  }, [state.status])
  const setup = state.status === 'setup' ? state : (exiting?.setup ?? null)
  const leaving = state.status !== 'setup' && exiting !== null
  return (
    <>
      {mounted && (
        <div className={covered ? 'hidden' : 'h-full'} hidden={covered} inert={covered}>
          {children({
            onOpenSetup: open,
            setupCovered: covered,
            onboardingOutcome: outcome,
            onLanded: landed,
          })}
        </div>
      )}
      {setup ? (
        // One wrapper either way, so the wizard keeps its state as it zooms away.
        <div
          className={
            leaving ? `ari-onboarding-exit${exiting?.zooming ? '' : ' is-holding'}` : 'h-full'
          }
          aria-hidden={leaving || undefined}
          inert={leaving}
        >
          <OnboardingWizard
            key={run}
            settings={setup.settings}
            returning={setup.returning}
            createFirstSession={setup.createFirstSession}
            onFinished={leave}
            onLeave={() => leave()}
          />
        </div>
      ) : (
        covered && (
          <OnboardingFrame
            mark={state.status === 'error' ? 'still' : 'steady'}
            footer={
              <div className="mt-2">
                <QuietAction onClick={() => leave()}>
                  {mounted ? 'Back to Ari' : 'Open Ari for now'}
                </QuietAction>
              </div>
            }
          >
            <StepTitle
              lead={
                <span role={state.status === 'error' ? 'alert' : 'status'}>
                  {state.status === 'error'
                    ? 'Ari couldn’t read its saved settings.'
                    : 'Checking your saved settings.'}
                </span>
              }
            >
              {state.status === 'error' ? 'That didn’t work' : 'One moment'}
            </StepTitle>
            {state.status === 'error' && (
              <div className="mt-7 w-full">
                <PrimaryAction onClick={() => void load(mounted)}>Try again</PrimaryAction>
              </div>
            )}
          </OnboardingFrame>
        )
      )}
    </>
  )
}
