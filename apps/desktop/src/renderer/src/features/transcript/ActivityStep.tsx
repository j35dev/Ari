import { useMemo, useState } from 'react'
import {
  FilePen,
  FileText,
  ListChecks,
  MessageCircleQuestion,
  Search,
  Terminal,
  type LucideIcon,
} from 'lucide-react'
import { ToolCallDetails } from './ToolCallDetails'
import { ToolResultBody } from './ToolResultBody'
import { editDiffStat } from './edit-diff'
import { resultHint } from './result-hint'
import { describeToolCall, isQuestionCall, namelessStepLabel, type ToolKind } from './toolLabels'
import type { TranscriptBlock } from './types'

/** Glyph per bucket, leading each step of a burst's timeline. */
export const KIND_ICON: Record<ToolKind, LucideIcon> = {
  run: Terminal,
  edit: FilePen,
  read: FileText,
  search: Search,
  todo: ListChecks,
}

/**
 * Arguments and result of one call — the well a step row, or a burst holding a
 * single call, opens to.
 */
export function StepBody({
  call,
  result,
  expanded = false,
}: {
  call: TranscriptBlock
  result: TranscriptBlock | undefined
  expanded?: boolean
}) {
  if (call.argsJson === undefined && result?.resultJson === undefined) return null
  return (
    <div className="ari-tool-body ari-burst-steps mb-2.5 mt-1.5 overflow-hidden rounded-xl border border-border bg-surface-1 text-[length:var(--ari-well-text,12.5px)] leading-relaxed text-fg-muted shadow-1">
      {call.argsJson ? <ToolCallDetails call={call} /> : null}
      {result?.resultJson ? (
        <ToolResultBody resultJson={result.resultJson} expanded={expanded} />
      ) : null}
    </div>
  )
}

/**
 * One tool call as one line of a burst's timeline: glyph, verb, target, and at
 * the far right what came back — an edit's diffstat, or the result parsed down
 * to one honest readout (`exit 1`, `84 lines`, `12 matches`). A call with no
 * showable argument reads as its humanized tool name rather than pairing a
 * verb with a raw id. A failed call carries the red status dot, a pending one
 * the working ring.
 */
export function ActivityStep({
  call,
  result,
  expanded = false,
  active,
}: {
  call: TranscriptBlock
  result: TranscriptBlock | undefined
  expanded?: boolean
  active?: boolean
}) {
  const [openOverride, setOpenOverride] = useState<boolean | null>(null)
  const open = openOverride ?? expanded
  const pending = (result === undefined || result.isPartial === true) && active !== false
  const step = useMemo(() => {
    const { kind, verb, target } = describeToolCall(call, pending)
    const nameOnly = target.length === 0
    return {
      kind,
      verb,
      target,
      nameOnly,
      label: nameOnly ? namelessStepLabel(call, pending) : `${verb} ${target}`,
      stat: kind === 'edit' && !nameOnly ? editDiffStat(call.argsJson) : null,
      hint: result?.isPartial
        ? active === false
          ? 'Output incomplete'
          : 'Streaming output'
        : resultHint(kind, result?.resultJson, result?.isError === true),
    }
  }, [call, result, pending, active])
  const { verb, target, nameOnly, label, stat, hint } = step
  const asks = isQuestionCall(call)
  const Icon = asks ? MessageCircleQuestion : KIND_ICON[step.kind]
  const failed = result?.isError === true

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpenOverride((previous) => !(previous ?? expanded))}
        aria-expanded={open}
        aria-label={failed ? `${label}, error` : label}
        className="group relative -mx-2 flex h-7 w-[calc(100%+1rem)] min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] text-fg-muted transition-colors hover:bg-fg/[0.045] hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring"
      >
        <Icon
          size={13.5}
          className="ari-step-glyph shrink-0 text-fg-subtle"
          data-live={pending || undefined}
          data-failed={failed || undefined}
          aria-hidden="true"
        />
        {nameOnly ? (
          <span
            className={`min-w-0 truncate font-medium first-letter:uppercase ${pending ? 'ari-shimmer' : ''}`}
          >
            {label}
          </span>
        ) : (
          <>
            <span className={`shrink-0 font-medium ${pending ? 'ari-shimmer' : ''}`}>{verb}</span>
            <span
              className={`min-w-0 truncate text-fg-subtle/85 transition-colors group-hover:text-fg-muted ${asks ? '' : 'font-mono text-[12px]'}`}
            >
              {target}
            </span>
          </>
        )}
        <span className="ml-auto flex min-w-0 max-w-[45%] shrink-0 items-center gap-2 pl-2 font-mono text-xs text-fg-subtle">
          {stat !== null && (stat.added > 0 || stat.removed > 0) ? (
            <span className="flex shrink-0 gap-1.5 tabular-nums">
              <span className="text-success">+{stat.added}</span>
              <span className="text-danger">−{stat.removed}</span>
            </span>
          ) : null}
          {hint !== null ? <span className="min-w-0 truncate">{hint}</span> : null}
          {failed ? <span className="ari-status" data-status="error" aria-hidden="true" /> : null}
          {pending ? (
            <span className="ari-status" data-status="working" aria-hidden="true" />
          ) : null}
        </span>
      </button>
      {open ? <StepBody call={call} result={result} expanded={expanded} /> : null}
    </div>
  )
}
