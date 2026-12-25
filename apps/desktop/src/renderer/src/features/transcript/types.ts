import type { Message } from '@ari/contracts/message'
import type { JournalEvent } from '@ari/contracts/events'
import type { GitTurnDiffSummary } from '@ari/contracts/rpc'

/** The visual row kinds the transcript renders. */
export type TranscriptBlockKind =
  'markdown' | 'thinking' | 'tool-call' | 'tool-result' | 'error-note' | 'notice' | 'image'

/** One staged image inside an `image` row (all of a message's images share it). */
export interface TranscriptImage {
  attachmentId: string
  name: string
  mimeType: string
  size: number
}

/** Rows the virtualizer renders: plain blocks, collapsed tool runs, turn diffs, delegated work. */
export type TranscriptRow = GroupedRow | DelegationRow | ProviderSwitchRow

/**
 * One line standing for work in the clean chat view: a stretch of steps while
 * the turn runs, or everything a finished turn did before its answer.
 */
export interface WorkRow {
  kind: 'work'
  key: string
  /** The key its turn's line has once the turn settles. */
  turnKey: string
  turnId: string | null
  /** The detailed rows it stands for; open, they follow it. */
  rows: TranscriptRow[]
  live: boolean
  open: boolean
  label: string
}

/** What the transcript puts on the page: the detailed rows, or the clean view of them. */
export type ViewRow = TranscriptRow | WorkRow

export interface TurnTime {
  /** Null when the journal in hand does not reach back to its start. */
  startedAt: number | null
  /** Null while it runs. */
  endedAt: number | null
  /** The user stopped it. */
  stopped?: boolean
}

/** When each turn ran, by turn id. */
export type TurnTimes = ReadonlyMap<string, TurnTime>

export type ProviderSwitch = Extract<JournalEvent, { type: 'session.provider.switched' }>

export interface ProviderSwitchRow {
  kind: 'provider-switch'
  key: string
  switch: ProviderSwitch
}

/** What grouping a message list yields, before delegated work is placed among it. */
export type GroupedRow = TranscriptBlock | ToolGroupRow | TurnDiffRow | SubagentCallRow

/**
 * The call that started a native sub-agent (Claude Code's Agent/Task tool), as
 * one row of its own: the sub-agent's work lives in its own view, and its
 * result is this row's to show rather than a tool result in a run.
 */
export interface SubagentCallRow {
  kind: 'subagent'
  /** `subagent:` plus the call block's key. */
  key: string
  call: TranscriptBlock
  result?: TranscriptBlock
}

export type DelegatedChildState =
  | 'working'
  | 'needs-you'
  | 'needs-lead'
  | 'queued'
  | 'starting'
  | 'stopping'
  | 'unknown'
  | 'waiting'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'idle'
  | 'removed'

/** One child session a turn delegated to, as its task card shows it. */
export interface DelegatedChild {
  sessionId: string
  title: string
  role: string | null
  driverKind: string
  modelId: string | null
  state: DelegatedChildState
  /** Epoch ms the running turn started; null unless working. */
  startedAt: number | null
  /** The child's final message, once it has one. */
  report: string | null
  /** Epoch ms the child was spawned, when the spawn event is known. */
  spawnedAt?: number | null
  /** Epoch ms its latest turn settled; null while it has not finished one. */
  settledAt?: number | null
  /** Where in the transcript the spawn happened. */
  anchor: { messageId: string | null; partIndex: number }
}

/** The children spawned at one point in a turn, shown as one group of task cards. */
export interface DelegationRow {
  kind: 'delegation'
  /** Stable key derived from the group's first child. */
  key: string
  children: DelegatedChild[]
}

/**
 * One virtualizable transcript row, derived 1:1 from a `MessagePart`. The key
 * is stable across streaming updates (`msgId#partIndex`) so the virtualizer
 * and React reconciliation stay anchored while parts append.
 */
export interface TranscriptBlock {
  key: string
  kind: TranscriptBlockKind
  /** Owning message role; drives user-bubble vs assistant styling. */
  role?: Message['role']
  /** Markdown / thinking body. */
  text?: string
  callId?: string
  name?: string
  argsJson?: string
  resultJson?: string
  isError?: boolean
  isPartial?: boolean
  /** Staged images for `image` rows (one row per run of image parts). */
  images?: TranscriptImage[]
  /** Owning message id (assistant text rows) — drives the copy footer. */
  messageId?: string
  /** Owning message creation time (assistant text rows). */
  messageCreatedAt?: number
  /** True on the final text part of its message; the footer renders there. */
  isLastOfMessage?: boolean
  /** Owning turn id — lets diff cards attach after a turn's final row. */
  turnId?: string | null
  /** Who sent a user message when it was not typed here: another session, or Ari. */
  origin?: Message['origin']
}

/**
 * A run of consecutive work blocks — tool calls, their results, and the
 * reasoning interleaved between them — collapsed into one activity row.
 */
export interface ToolGroupRow {
  kind: 'tool-group'
  /** Stable key derived from the run's first block. */
  key: string
  /** Every member block in wire order; drives the expanded step list. */
  blocks: TranscriptBlock[]
  calls: TranscriptBlock[]
  resultsByCallId: Map<string, TranscriptBlock>
}

/** A complete patch, a large turn's file summary, or an explicit failure. */
export type TurnDiffValue =
  string | { error: string } | { summary: GitTurnDiffSummary; sessionId: string }

/** A settled turn's git changes rendered as one collapsed diff card. */
export interface TurnDiffRow {
  kind: 'turn-diff'
  /** Stable key derived from the turn id (`turn-diff:<turnId>`). */
  key: string
  turnId: string
  /** Raw unified diff; empty when the card carries a summary or an error. */
  diffText: string
  summary?: GitTurnDiffSummary
  sessionId?: string
  /** Why the comparison could not be read. Absent when `diffText` is the diff. */
  error?: string
}
