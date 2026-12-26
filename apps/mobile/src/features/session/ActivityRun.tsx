import { memo, useMemo, useState, type ReactNode } from 'react'
import {
  ChevronRight,
  CircleAlert,
  FileText,
  Lightbulb,
  ListChecks,
  PencilLine,
  Search,
  Terminal,
  type LucideIcon,
} from 'lucide-react'
import { FoldMark } from '@ari/ui/fold-mark'
import { Elapsed } from '../../components/Elapsed'
import { activitySteps, activitySummary, failedSteps, type ActivityStep } from '../../lib/activity'
import { useCalm } from '../../lib/steady'
import type { ConversationPart } from '../../lib/conversation-parts'

const icons: Record<ActivityStep['kind'], LucideIcon> = {
  read: FileText,
  edit: PencilLine,
  run: Terminal,
  search: Search,
  todo: ListChecks,
  thought: Lightbulb,
}
/** A step stays named at least this long, however fast the next one comes. */
const READABLE_MS = 700

/**
 * A run of reasoning and tool calls as one line. While the agent is on it, the
 * line says what it is doing now and changes in place; afterwards it says what
 * the run came to. Every step is behind it, one tap away.
 */
export const ActivityRun = memo(function ActivityRun({
  parts,
  live,
  since,
}: {
  parts: readonly ConversationPart[]
  live: boolean
  /** When the turn began; shown while the run is live. */
  since?: number
}): ReactNode {
  const [open, setOpen] = useState(false)
  const steps = useMemo(() => activitySteps(parts, live), [parts, live])
  const [only] = steps
  if (only === undefined) return null
  if (!live && steps.length === 1)
    return (
      <ul className="my-1 first:-mt-2.5">
        <Step step={only} live={false} />
      </ul>
    )
  const toggle = (): void => setOpen((shown) => !shown)
  return (
    <div className="my-1 first:-mt-2.5">
      {live ? (
        <LiveLine steps={steps} open={open} since={since} onPress={toggle} />
      ) : (
        <FoldLine steps={steps} open={open} onPress={toggle} />
      )}
      {open && (
        <ul className="step-in pl-1">
          {steps.map((step) => (
            <Step key={step.key} step={step} live={live} />
          ))}
        </ul>
      )}
    </div>
  )
})

/** What finished work came to, and the way into it. */
export function FoldLine({
  steps,
  open,
  onPress,
}: {
  steps: readonly ActivityStep[]
  open: boolean
  onPress: () => void
}): ReactNode {
  const failed = failedSteps(steps)
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={[activitySummary(steps), failed].filter((part) => part !== null).join(', ')}
      className="flex min-h-10 w-full items-center gap-1.5 text-left text-[14px] text-fg-subtle"
      onClick={onPress}
    >
      <span className="min-w-0 truncate">{activitySummary(steps)}</span>
      {failed !== null && <span className="shrink-0">· {failed}</span>}
      <ChevronRight
        size={14}
        aria-hidden
        className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
      />
    </button>
  )
}

function LiveLine({
  steps,
  open,
  since,
  onPress,
}: {
  steps: readonly ActivityStep[]
  open: boolean
  since: number | undefined
  onPress: () => void
}): ReactNode {
  const newest = steps.at(-1)!
  const now = steps.findLast((step) => step.pending) ?? newest
  const step = useCalm(now, now.key, READABLE_MS)
  const label = step.kind === 'thought' ? 'Thinking' : step.label
  return (
    <>
      <span role="status" aria-label="Working" className="sr-only" />
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${label} ${step.target}`.trim()}
        className="flex min-h-10 w-full items-center gap-2.5 text-left text-[14px]"
        onClick={onPress}
      >
        <FoldMark width={20} className="shrink-0" />
        <span key={step.key} className="step-swap flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="shimmer shrink-0">{label}</span>
          <span
            className={`min-w-0 truncate text-fg-subtle ${step.kind === 'thought' ? '' : 'font-mono text-xs'}`}
          >
            {step.target}
          </span>
        </span>
        {since !== undefined && <Elapsed since={since} className="shrink-0 text-fg-subtle" />}
        <ChevronRight
          size={14}
          aria-hidden
          className={`-ml-1 shrink-0 text-fg-subtle transition-transform ${open ? 'rotate-90' : ''}`}
        />
      </button>
    </>
  )
}

function Step({ step, live }: { step: ActivityStep; live: boolean }): ReactNode {
  const [open, setOpen] = useState(false)
  const Icon = step.failed ? CircleAlert : icons[step.kind]
  const running = live && step.pending
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${step.label} ${step.target}`.trim() + (step.failed ? ', failed' : '')}
        className={`flex min-h-10 w-full items-center gap-2 text-left text-[14px] ${step.failed ? 'text-danger' : 'text-fg-muted'}`}
        onClick={() => setOpen((shown) => !shown)}
      >
        <Icon size={14} className="shrink-0" />
        <span className={`shrink-0 ${running ? 'shimmer' : ''}`}>{step.label}</span>
        <span
          className={`min-w-0 truncate ${step.kind === 'thought' ? '' : 'font-mono text-xs'} ${step.failed ? '' : 'text-fg-subtle'}`}
        >
          {step.target}
        </span>
      </button>
      {open && (
        <div className="mb-2 ml-[22px] space-y-2">
          {step.kind !== 'thought' && step.input !== null && (
            <pre className="step-detail max-h-40">{step.input}</pre>
          )}
          {step.output !== null ? (
            <pre className={`step-detail max-h-72 ${step.kind === 'thought' ? 'font-ui' : ''}`}>
              {step.output}
            </pre>
          ) : (
            <p className="text-xs text-fg-subtle">{running ? 'Still running…' : 'No result.'}</p>
          )}
        </div>
      )}
    </li>
  )
}
