import { splitVisualizations } from '@ari/ui/visualization-markdown'
import { rowTurnId } from './groupBlocks'
import { splitMermaid } from './mermaid-parts'
import { isQuestionCall } from './toolLabels'
import { liveWorkLabel, stretchSummary, turnSummary, type Failed } from './work-phrases'
import type {
  GroupedRow,
  ToolGroupRow,
  TranscriptBlock,
  TranscriptRow,
  TurnTime,
  TurnTimes,
  ViewRow,
  WorkRow,
} from './types'

/**
 * The clean chat view, derived from the detailed rows.
 *
 * While a turn runs its words stay on the page and each stretch of work
 * between them is one line. Once it settles, everything before the answer
 * (work and the narration around it) folds into one line above the answer.
 * Opening a line puts the detailed rows it stands for back beneath it, so
 * nothing is ever only in the summary.
 */
export interface CleanView {
  rows: ViewRow[]
  /**
   * The stretch the running turn is on, when `liveInRows` is off: the working
   * indicator says it, so the line updates in place instead of adding a row.
   */
  live: WorkRow | null
  /** The turn still running, by its {@link WorkRow.turnKey}; null once it settles. */
  runningKey: string | null
  segments: ReadonlyMap<string, Segment>
}

export interface CleanInput {
  running: boolean
  /** The row the running turn is on. */
  activeRow: TranscriptRow | undefined
  turnTimes?: TurnTimes
  isOpen: (key: string) => boolean
  /** No working indicator is shown, so the live stretch needs a row of its own. */
  liveInRows: boolean
}

interface Segment {
  source: TranscriptRow[]
  settled: boolean
  activeRow: TranscriptRow | undefined
  liveInRows: boolean
  time: TurnTime | undefined
  rows: ViewRow[]
  live: WorkRow | null
  work: WorkRow[]
}

/** Reading a call's name can parse its arguments, so each run is asked once. */
const asking = new WeakMap<ToolGroupRow, boolean>()

function isQuestionRow(row: TranscriptRow): boolean {
  if (row.kind !== 'tool-group') return false
  let asks = asking.get(row)
  if (asks === undefined) asking.set(row, (asks = row.calls.some(isQuestionCall)))
  return asks
}

const questionPieces = new WeakMap<ToolGroupRow, GroupedRow[]>()

/** Takes the questions an agent asked out of the runs around them, as rows of their own. */
export function splitQuestions(rows: TranscriptRow[]): TranscriptRow[] {
  if (!rows.some(isQuestionRow)) return rows
  return rows.flatMap((row) => {
    if (row.kind !== 'tool-group' || !isQuestionRow(row)) return [row]
    const known = questionPieces.get(row)
    if (known !== undefined) return known
    const questions = new Set(row.calls.filter(isQuestionCall).map((call) => call.callId))
    const pieces: GroupedRow[] = []
    let run: TranscriptBlock[] = []
    const flush = (): void => {
      const first = run[0]
      if (first === undefined) return
      const calls = run.filter((block) => block.kind === 'tool-call')
      if (calls.length === 0) pieces.push(...run.filter((block) => block.kind === 'thinking'))
      else
        pieces.push({
          kind: 'tool-group',
          key: `activity:${first.key}`,
          blocks: run,
          calls,
          resultsByCallId: row.resultsByCallId,
        })
      run = []
    }
    for (const block of row.blocks) {
      if (block.kind === 'tool-result' && questions.has(block.callId)) continue
      const asks = block.kind === 'tool-call' && isQuestionCall(block)
      if (asks) flush()
      run.push(block)
      if (asks) flush()
    }
    flush()
    questionPieces.set(row, pieces)
    return pieces
  })
}

/** Work a line can stand for; everything else keeps its place on the page. */
function folds(row: TranscriptRow): row is ToolGroupRow | TranscriptBlock {
  return row.kind === 'thinking' || (row.kind === 'tool-group' && !isQuestionRow(row))
}

const isReply = (row: TranscriptRow | undefined): row is TranscriptBlock =>
  row?.kind === 'markdown' && row.role !== 'user'

const isPrompt = (row: TranscriptRow): boolean =>
  (row.kind === 'markdown' || row.kind === 'image') && row.role === 'user'

/** Words that carry something to look at: a chart, a shared file, a live page, a picture. */
function showsSomething(row: TranscriptBlock): boolean {
  const text = row.text ?? ''
  return (
    /!\[[^\]]*\]\(/.test(text) ||
    splitVisualizations(text).some((part) => part.kind !== 'markdown') ||
    (text.includes('mermaid') && splitMermaid(text).some((part) => part.kind === 'mermaid'))
  )
}

const STRUCTURED = /^(?:#{1,6}\s|```|\||\s*(?:[-*+]|\d+\.)\s)/m
const LONG_ANSWER_CHARS = 400
const SIGN_OFF_CHARS = 260

/**
 * The replies a settled turn leaves open: its last one; the long answer just
 * before a short "Done." that followed one more step; and what led up to a
 * question it asked.
 */
function answers(rows: readonly TranscriptRow[]): Set<TranscriptRow> {
  const kept = new Set<TranscriptRow>()
  const last = rows.findLastIndex(isReply)
  if (last < 0) return kept
  kept.add(rows[last]!)
  const before = rows.findLastIndex((row, index) => index < last && isReply(row))
  const closing = (rows[last] as TranscriptBlock).text ?? ''
  if (
    before >= 0 &&
    ((rows[before] as TranscriptBlock).text ?? '').trim().length >= LONG_ANSWER_CHARS &&
    closing.trim().length <= SIGN_OFF_CHARS &&
    !STRUCTURED.test(closing) &&
    callsOf(rows.slice(before, last)).length <= 1
  )
    kept.add(rows[before]!)
  rows.forEach((row, index) => {
    if (!isQuestionRow(row)) return
    const lead = rows.findLast((other, at) => at < index && other.kind !== 'thinking')
    if (isReply(lead)) kept.add(lead)
  })
  return kept
}

const callsOf = (rows: readonly TranscriptRow[]): TranscriptBlock[] =>
  rows.flatMap((row) => (row.kind === 'tool-group' ? row.calls : []))

/** Which calls in these rows ended in an error. */
function failedIn(rows: readonly TranscriptRow[]): Failed {
  const results = rows.flatMap((row) => (row.kind === 'tool-group' ? [row.resultsByCallId] : []))
  return (id) => id !== undefined && results.some((byId) => byId.get(id)?.isError === true)
}

const blocksOf = (rows: readonly TranscriptRow[]): TranscriptBlock[] =>
  rows.flatMap((row) =>
    row.kind === 'tool-group' ? row.blocks : row.kind === 'thinking' ? [row] : [],
  )

/** Stays the same while a lone thought grows into a run of steps. */
function anchorOf(row: TranscriptRow): string {
  if (row.kind === 'tool-group') return row.blocks[0]?.key ?? row.key
  return row.kind === 'subagent' ? row.call.key : row.key
}

function hasPending(rows: readonly TranscriptRow[]): boolean {
  return rows.some(
    (row) =>
      row.kind === 'tool-group' &&
      row.calls.some((call) => {
        const result = call.callId ? row.resultsByCallId.get(call.callId) : undefined
        return result === undefined || result.isPartial === true
      }),
  )
}

const holds = (rows: readonly TranscriptRow[], row: TranscriptRow | undefined): boolean =>
  row !== undefined && rows.includes(row)

/** What a stretch's line says. It depends on nothing but the rows and whether the turn is on them. */
function describeStretch(
  run: readonly TranscriptRow[],
  current: boolean,
): Pick<WorkRow, 'live' | 'label'> {
  if (!current && !hasPending(run))
    return { live: false, label: stretchSummary(callsOf(run), failedIn(run)) }
  const results = new Map(
    run.flatMap((row) => (row.kind === 'tool-group' ? [...row.resultsByCallId] : [])),
  )
  const answered = (id: string): boolean => results.has(id) && results.get(id)?.isPartial !== true
  return { live: true, label: liveWorkLabel(blocksOf(run), answered) }
}

/**
 * A running turn: its words in place, one line per stretch of work between them.
 *
 * One turn can hold hundreds of stretches, so a stretch the turn has left keeps
 * its line from the `previous` segment until its own rows change. Only the one
 * the turn is on is read again for every token.
 */
function runningSegment(
  source: TranscriptRow[],
  turnKey: string,
  input: CleanInput,
  previous?: Segment,
) {
  const known = new Map(previous?.work.map((row) => [row.key, row]))
  const rows: ViewRow[] = []
  const work: WorkRow[] = []
  let live: WorkRow | null = null
  let run: TranscriptRow[] = []
  const flush = (): void => {
    const first = run[0]
    if (first === undefined) return
    const current = holds(run, input.activeRow)
    const key = `work:${anchorOf(first)}`
    const open = input.isOpen(key)
    const before = known.get(key)
    const unchanged =
      before !== undefined &&
      before.open === open &&
      !current &&
      !holds(run, previous?.activeRow) &&
      sameList(before.rows, run)
    const row: WorkRow = unchanged
      ? before
      : {
          kind: 'work',
          key,
          turnKey,
          turnId: turnIdOf(first),
          rows: run,
          open,
          ...describeStretch(run, current),
        }
    work.push(row)
    if (current && !input.liveInRows) live = row
    else rows.push(row)
    if (row.open) rows.push(...run)
    run = []
  }
  for (const row of source) {
    if (folds(row)) {
      run.push(row)
      continue
    }
    flush()
    rows.push(row)
  }
  flush()
  return { rows, live, work }
}

/** A finished turn: one line for how it got there, then the answer. */
function settledSegment(
  source: TranscriptRow[],
  turnKey: string,
  input: CleanInput,
  time: TurnTime | undefined,
) {
  const kept = answers(source)
  const hidden = source.filter(
    (row) => folds(row) || (isReply(row) && !kept.has(row) && !showsSomething(row)),
  )
  const first = hidden[0]
  if (first === undefined || !hidden.some(folds)) return { rows: source, live: null, work: [] }
  const open = input.isOpen(turnKey)
  const row: WorkRow = {
    kind: 'work',
    key: turnKey,
    turnKey,
    turnId: turnIdOf(first),
    rows: hidden,
    live: false,
    open,
    label: turnSummary(
      callsOf(source),
      time?.endedAt != null && time.startedAt !== null
        ? Math.max(0, time.endedAt - time.startedAt)
        : null,
      time?.stopped === true,
      failedIn(source),
    ),
  }
  const folded = new Set<TranscriptRow>(hidden)
  const rows = source.flatMap((item): ViewRow[] => {
    if (item === first) return open ? [row, item] : [row]
    return open || !folded.has(item) ? [item] : []
  })
  return { rows, live: null, work: [row] }
}

function turnIdOf(row: TranscriptRow): string | null {
  return row.kind === 'delegation' || row.kind === 'provider-switch' ? null : rowTurnId(row)
}

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index])

/**
 * Pass the `previous` view: a turn whose rows did not change keeps its rows
 * and lines as the same objects, and so does every finished stretch of the turn
 * still running. A streamed token costs only the stretch it landed in.
 */
export function cleanRows(
  source: readonly TranscriptRow[],
  input: CleanInput,
  previous?: CleanView,
): CleanView {
  const rows: ViewRow[] = []
  const segments = new Map<string, Segment>()
  const activeTurnId = input.activeRow === undefined ? null : turnIdOf(input.activeRow)
  let live: WorkRow | null = null
  let runningKey: string | null = null
  let run: TranscriptRow[] = []
  let runTurn: string | null | undefined

  const flush = (next?: TranscriptRow): void => {
    const first = run[0]
    if (first === undefined) return
    const turnKey = `turn-work:${anchorOf(first)}`
    const turnId = runTurn ?? null
    const time = turnId === null ? undefined : input.turnTimes?.get(turnId)
    const current =
      input.activeRow !== undefined &&
      ((turnId !== null && turnId === activeTurnId) || run.includes(input.activeRow))
    const settled = !(input.running && current && time?.endedAt == null)
    if (!settled) runningKey = turnKey
    const activeRow = settled ? undefined : input.activeRow
    // A message the agent read mid-turn splits its work; the last part gives the time.
    const shown = next && turnId !== null && turnIdOf(next) === turnId ? undefined : time
    const known = previous?.segments.get(turnKey)
    const segment: Segment =
      known !== undefined &&
      known.settled === settled &&
      known.activeRow === activeRow &&
      known.liveInRows === input.liveInRows &&
      known.time === shown &&
      sameList(known.source, run) &&
      known.work.every((row) => row.open === input.isOpen(row.key))
        ? known
        : {
            source: run,
            settled,
            activeRow,
            liveInRows: input.liveInRows,
            time: shown,
            ...(settled
              ? settledSegment(run, turnKey, input, shown)
              : runningSegment(run, turnKey, input, known)),
          }
    segments.set(turnKey, segment)
    for (const row of segment.rows) rows.push(row)
    live = segment.live ?? live
    run = []
    runTurn = undefined
  }

  for (const row of source) {
    if (isPrompt(row)) {
      flush(row)
      rows.push(row)
      continue
    }
    // Cards placed among a turn's rows carry no turn of their own.
    if (row.kind !== 'delegation' && row.kind !== 'provider-switch') {
      const turnId = turnIdOf(row)
      if (runTurn !== undefined && turnId !== runTurn) flush()
      runTurn = turnId
    }
    run.push(row)
  }
  flush()
  return { rows, live, runningKey, segments }
}
