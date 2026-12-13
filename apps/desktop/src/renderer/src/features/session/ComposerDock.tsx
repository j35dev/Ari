import { memo, useEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode, RefObject } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { AriaMark } from '@ari/ui/aria-mark'
import { transitions } from '@ari/ui/motion'
import { SCENE_GONE_BY } from '../scene/dither'

/** The centred dock sits this far below the middle, as a share of the stage:
    the scene takes the top of the stage and the dock the calm page under it. */
const DOCK_DROP = 0.08
/** Clear page between the last of the scene's art and the heading, in px. */
const SCENE_CLEARANCE = 20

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

/**
 * Moves the existing editor between the welcome canvas and its conversation
 * dock. Memoized: its `layout` animation measures the dock on every render,
 * so it renders only when its own props change.
 *
 * Centred, the dock carries the one thing the empty stage says: the heading
 * for a session, or Aria's mark and name for her chat.
 */
export const ComposerDock = memo(function ComposerDock({
  centered,
  canvasRef,
  reducedMotion,
  onStart,
  aria = false,
  ariaState = 'idle',
  children,
}: {
  centered: boolean
  canvasRef: RefObject<HTMLDivElement | null>
  reducedMotion: boolean
  onStart: (prompt: string) => void
  /** This is Aria's chat: her mark and name stand in for the heading. */
  aria?: boolean
  ariaState?: ComponentProps<typeof AriaMark>['state']
  children: ReactNode
}) {
  const dockRef = useRef<HTMLDivElement>(null)
  const introRef = useRef<HTMLDivElement>(null)
  const [lift, setLift] = useState(0)
  const [measured, setMeasured] = useState(false)
  const prefersReducedMotion = useReducedMotion()
  const instant = reducedMotion || prefersReducedMotion === true

  useEffect(() => {
    const canvas = canvasRef.current
    const dock = dockRef.current
    if (!canvas || !dock) return
    const measure = (): void => {
      // Layout dimensions ignore the animated transform, so retargeting never feeds back.
      const height = canvas.clientHeight
      const next = Math.max(0, (height - dock.offsetHeight) / 2 - 12 - height * DOCK_DROP)
      setLift(next)
      setMeasured(true)
      // The scene's art ends above the heading, so no text sits on the dissolve.
      const intro = introRef.current?.offsetHeight ?? 0
      const floor = Math.max(0, dock.offsetTop - next - intro - SCENE_CLEARANCE)
      canvas.style.setProperty('--ari-scene-height', `${Math.round(floor / SCENE_GONE_BY)}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    observer.observe(dock)
    return () => {
      observer.disconnect()
      canvas.style.removeProperty('--ari-scene-height')
    }
  }, [canvasRef])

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
        ref={introRef}
        className={`ari-session-intro pointer-events-none absolute inset-x-0 bottom-full text-left ${aria ? 'pb-3' : 'pb-2.5'}`}
        data-ari-part="empty-state"
        aria-hidden={!centered}
        initial={false}
        animate={{ opacity: centered ? 1 : 0, y: centered ? 0 : -8 }}
        transition={instant ? { duration: 0 } : transitions.fadeUp}
      >
        {aria ? (
          <div className="flex items-end gap-4">
            {/* Her name is right beside it, so the mark itself stays unannounced. */}
            <span aria-hidden="true" className="flex shrink-0">
              <AriaMark size={64} state={ariaState} />
            </span>
            <h2 className="ari-pixel text-[40px] leading-[0.95] text-fg">Aria</h2>
          </div>
        ) : (
          <h2 className="ari-session-heading text-fg">Make room for your next idea.</h2>
        )}
      </motion.div>
      {children}
      <motion.div
        className="ari-session-starters absolute inset-x-0 top-full flex flex-wrap justify-start gap-2 pt-3"
        aria-hidden={!centered}
        inert={!centered}
        initial={false}
        animate={{ opacity: centered ? 1 : 0, y: centered ? 0 : 6 }}
        transition={instant ? { duration: 0 } : transitions.fadeUp}
      >
        {starters.map((starter) => (
          <button
            key={starter.label}
            type="button"
            onClick={() => onStart(starter.prompt)}
            className="inline-flex h-8 items-center whitespace-nowrap rounded-full border border-border bg-surface-1/85 px-3.5 text-[13px] text-fg-muted shadow-1 transition-colors hover:border-border-strong hover:bg-surface-1 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            {starter.label}
          </button>
        ))}
      </motion.div>
    </motion.div>
  )
})
