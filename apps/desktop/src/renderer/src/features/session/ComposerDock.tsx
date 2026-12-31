import { memo, useEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode, RefObject } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { AriaMark } from '@ari/ui/aria-mark'
import { transitions } from '@ari/ui/motion'
import { formatRelativeTime } from '../../shell/relative-time'
import { FoldMark } from '../moment/FoldMark'

/** The centred composer sits this far above the middle, as a share of the
    stage: what is under it is longer than what is over it. */
const RISE = 0.04

/** First prompts for a codebase; the last one leaves its subject to the user. */
const starters = [
  {
    label: 'Explain this codebase',
    prompt: 'Explain this codebase: what it does, how it is organised, and where to start reading.',
  },
  {
    label: 'Find something to fix',
    prompt: 'Find one real bug or rough edge in this project worth fixing, and explain why.',
  },
  { label: 'Write tests for …', prompt: 'Write tests for ' },
]

/** First prompts where nothing exists yet to explain or fix: no project, or an empty one. */
const blankStarters = [
  {
    label: 'Make a small web page',
    prompt: 'Make a small web page I can open in my browser. Ask me what it should be about first.',
  },
  {
    label: 'Help me plan something',
    prompt: 'Help me plan something. Ask me a few short questions first, then write the plan down.',
  },
  { label: 'Explain …', prompt: 'Explain, in plain words: ' },
]

/** First prompts for Aria: she works across projects, not inside one. */
const ariaStarters = [
  {
    label: 'What needs me?',
    prompt: 'What needs me right now, across all my projects? Most urgent first.',
  },
  {
    label: 'Catch me up',
    prompt: 'Catch me up: what changed in each of my projects since yesterday?',
  },
  { label: 'Start work in …', prompt: 'Start a session in ' },
]

/** A canvas this short has no room for the heading (see session-canvas.css), so nothing is lifted. */
const SHORT_CANVAS = 420

/**
 * Moves the existing editor between the welcome canvas and its conversation
 * dock. Memoized: its `layout` animation measures the dock on every render,
 * so it renders only when its own props change.
 *
 * Centred, the dock carries the one thing the empty stage says, under a mark:
 * Ari's fold and a heading for a session, Aria and how things stand for hers.
 */
export const ComposerDock = memo(function ComposerDock({
  centered,
  canvasRef,
  reducedMotion,
  onStart,
  instead,
  heading = 'What should we build?',
  recents = [],
  onOpenRecent,
  blank = false,
  aria = false,
  ariaState = 'idle',
  desk,
  mark,
  children,
}: {
  centered: boolean
  canvasRef: RefObject<HTMLDivElement | null>
  reducedMotion: boolean
  onStart: (prompt: string) => void
  /** Stands where the composer would while a message has nowhere to go. */
  instead?: ReactNode
  /** What the empty stage says above the composer. */
  heading?: ReactNode
  /** Sessions to pick up again. With none, first prompts stand in their place. */
  recents?: readonly { id: string; title: string; updatedAt: number }[]
  onOpenRecent?: (sessionId: string) => void
  /** There is no work here yet, so the first prompts are not about any. */
  blank?: boolean
  /** This is Aria's chat: her mark leads the heading. */
  aria?: boolean
  ariaState?: ComponentProps<typeof AriaMark>['state']
  /** The sessions on Aria's desk; her first prompts stand in when there are none. */
  desk?: ReactNode
  /** Leads the heading instead of Ari's fold, for a chat that is someone's. */
  mark?: ReactNode
  children: ReactNode
}) {
  const dockRef = useRef<HTMLDivElement>(null)
  const [lift, setLift] = useState(0)
  const [measured, setMeasured] = useState(false)
  const prefersReducedMotion = useReducedMotion()
  const instant = reducedMotion || prefersReducedMotion === true
  const resumable = recents.length > 0 && onOpenRecent !== undefined

  useEffect(() => {
    const canvas = canvasRef.current
    const dock = dockRef.current
    if (!canvas || !dock) return
    const measure = (): void => {
      // Layout dimensions ignore the animated transform, so retargeting never feeds back.
      const height = canvas.clientHeight
      const next =
        height <= SHORT_CANVAS
          ? 0
          : Math.max(0, (height - dock.offsetHeight) / 2 - 12 + height * RISE)
      setLift(next)
      // What the command and file menus have above the composer.
      const above = height - dock.offsetHeight - (centered ? next : 0)
      dock.style.setProperty('--ari-composer-above', `${Math.max(0, above)}px`)
      setMeasured(true)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    observer.observe(dock)
    return () => {
      observer.disconnect()
    }
  }, [canvasRef, centered])

  return (
    <motion.div
      ref={dockRef}
      className="ari-composer-dock ari-chat-column relative z-pane-chrome shrink-0"
      data-centered={centered || undefined}
      initial={false}
      layout="position"
      // Only the welcome ↔ conversation handoff moves the dock. Without this,
      // every re-render of the session view starts an app-wide layout pass
      // that re-measures every motion layout node, the sidebar's
      // drag-reorderable groups included.
      layoutDependency={centered}
      animate={{ y: centered ? -lift : 0 }}
      transition={instant || !measured ? { duration: 0 } : transitions.composerDock}
    >
      <motion.div
        className="ari-session-intro pointer-events-none absolute inset-x-0 bottom-full flex flex-col items-center pb-6 text-center"
        data-ari-part="empty-state"
        aria-hidden={!centered}
        initial={false}
        animate={{ opacity: centered ? 1 : 0, y: centered ? 0 : -8 }}
        transition={instant ? { duration: 0 } : transitions.fadeUp}
      >
        {/* The title bar says where this is, so the mark itself stays unannounced. */}
        <span aria-hidden="true" className="mb-4 flex">
          {mark ??
            (aria ? <AriaMark size={56} state={ariaState} /> : <FoldMark width={38} pace="once" />)}
        </span>
        <h2 className="ari-session-heading text-fg">{heading}</h2>
      </motion.div>
      {instead ?? children}
      <motion.div
        className={`ari-session-starters absolute inset-x-0 top-full ${
          resumable || desk ? 'pt-4' : 'flex flex-wrap justify-center gap-2 pt-4'
        }`}
        aria-hidden={!centered}
        inert={!centered}
        initial={false}
        animate={{ opacity: centered ? 1 : 0, y: centered ? 0 : 6 }}
        transition={instant ? { duration: 0 } : transitions.fadeUp}
      >
        {desk}
        {resumable ? (
          <section aria-label="Pick up where you left off" className="-mx-2">
            <h3 className="px-2 pb-1 text-[12.5px] font-medium text-fg-subtle">
              Pick up where you left off
            </h3>
            {recents.map((session) => (
              <button
                key={session.id}
                type="button"
                onClick={() => onOpenRecent?.(session.id)}
                className="flex h-9 w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left text-[13.5px] text-fg-muted transition-colors hover:bg-fg/[0.045] hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
              >
                <span className="min-w-0 flex-1 truncate">{session.title}</span>
                <span className="shrink-0 text-xs tabular-nums text-fg-subtle">
                  {formatRelativeTime(session.updatedAt)}
                </span>
              </button>
            ))}
          </section>
        ) : null}
        {resumable || desk || instead
          ? null
          : (aria ? ariaStarters : blank ? blankStarters : starters).map((starter) => (
              <button
                key={starter.label}
                type="button"
                onClick={() => onStart(starter.prompt)}
                className="inline-flex h-8 items-center whitespace-nowrap rounded-full border border-border px-3.5 text-[13px] text-fg-muted transition-colors hover:border-border-strong hover:bg-fg/[0.045] hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
              >
                {starter.label}
              </button>
            ))}
      </motion.div>
    </motion.div>
  )
})
