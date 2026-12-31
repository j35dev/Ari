import { writtenReply } from '@ari/contracts/aria-voice'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type WheelEvent,
} from 'react'
import { ArrowDown, ArrowUp, Check, Copy, Maximize2, Pencil } from 'lucide-react'
import { Skeleton } from '@ari/ui/skeleton'
import { cx, iconButton, pictureEdge } from '../../lib/recipes'
import { onTurnStepRequested, useEveryStep } from './transcript-requests'
import { ScaledImage } from '../../lib/ScaledImage'
import { fileKindOf } from '@ari/ui/file-kinds'
import { splitFileReferences } from '../../../../shared/prompt-files'
import { FileKindIcon, fileTint } from '../shared-files/file-visuals'
import { pinnedAfterScroll, readerScrolledUp } from './transcript-pin'
import { splitBlocks } from './splitBlocks'
import { groupBlocks, rowTurnId } from './groupBlocks'
import { MarkdownBlock } from './MarkdownBlock'
import { MessageFooter } from './MessageFooter'
import { ThinkingBlock } from './ThinkingBlock'
import { ErrorNote } from './ErrorNote'
import { NoticeNote } from './NoticeNote'
import { CommandChip } from './CommandChip'
import { parseSlashCommand } from '@ari/contracts/slash-commands'
import { splitReplyQuote } from './reply-quote'
import { ActivityBurst } from './ActivityBurst'
import { cleanRows, splitQuestions, type CleanView } from './clean-rows'
import { useSteadyLabel, WorkChevron, WorkLine } from './WorkLine'
import { TurnDiffCard } from './TurnDiffCard'
import type { TurnDiffValue } from './types'
import { DelegationCard } from './DelegationCard'
import { SubagentRow } from './SubagentRow'
import { insertDelegationRows } from './delegation-rows'
import { insertProviderSwitchRows } from './provider-switch-rows'
import { ProviderSwitchDivider } from './ProviderSwitchDivider'
import { useLazyRows } from './use-lazy-rows'
import { attachmentDataUrl } from './attachment-urls'
import { useSessionClient } from '../session/session-client'
import { GalleryProvider, useOpenImage } from '../media-viewer/gallery'
import { attachmentKey } from '../media-viewer/media-viewer-store'
import { TranscriptFind } from '../find/TranscriptFind'
import { WorkingPhaseContext, type WorkingPhase } from '../moment/working-phase'
import type {
  DelegatedChild,
  GroupedRow,
  TranscriptBlock,
  TranscriptImage,
  TranscriptRow,
  ProviderSwitch,
  TurnTimes,
  ViewRow,
  WorkRow,
} from './types'
import type { Message } from '@ari/contracts/message'

/** Rough characters per rendered line at the transcript's 48rem measure. */
const CHARS_PER_LINE = 90
const LINE_HEIGHT_PX = 22

/**
 * Fallback height for `contain-intrinsic-size` before a row has been painted.
 * `auto` remembers the last real size so off-screen rows do not collapse when
 * `content-visibility: auto` skips them.
 */
function estimateRowSize(row: ViewRow): number {
  const known = estimates.get(row)
  if (known !== undefined) return known
  const size = estimateUncached(row)
  estimates.set(row, size)
  return size
}

/** Rows keep their identity across flushes, so each is estimated once. */
const estimates = new WeakMap<ViewRow, number>()
const quotes = new WeakMap<Message, string>()

function quoteTextFor(message: Message | undefined): string | undefined {
  if (!message) return undefined
  let quote = quotes.get(message)
  if (quote === undefined) {
    quote = writtenReply(
      message.parts
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n'),
    )
    quotes.set(message, quote)
  }
  return quote
}

function estimateUncached(row: ViewRow): number {
  if (row.kind === 'work') return 40
  if (row.kind === 'tool-group') return 30
  if (row.kind === 'turn-diff') return 40
  if (row.kind === 'delegation') return 30 * row.children.length
  if (row.kind === 'provider-switch') return 32
  if (row.kind === 'subagent') return 44
  if (row.kind === 'tool-call' || row.kind === 'tool-result') return 48
  if (row.kind === 'image') return 96
  const text = row.text ?? ''
  if (text.length === 0) return 32
  let lines = 0
  for (const paragraph of text.split('\n')) {
    lines += Math.max(1, Math.ceil(paragraph.length / CHARS_PER_LINE))
  }
  return row.kind === 'thinking' ? 36 : lines * LINE_HEIGHT_PX + 16
}

/**
 * A wake Ari wrote for the parent agent. It stays in the journal so the model
 * can read it, and stays out of the conversation.
 */
function isAgentWake(message: Message): boolean {
  const kind = message.origin?.kind
  return kind === 'completion' || kind === 'question' || kind === 'coordination'
}

const NO_LINES: ReadonlyMap<string, boolean> = new Map()

/** How long after opening a conversation its growth is layout, not new text. */
const SETTLE_MS = 800
/** Share of the remaining distance the tail-follow closes each frame. */
const GLIDE_FRACTION = 0.24

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

function scrollToBottom(el: HTMLElement, behavior: ScrollBehavior): void {
  const top = Math.max(0, el.scrollHeight - el.clientHeight)
  if (typeof el.scrollTo === 'function') el.scrollTo({ top, left: 0, behavior })
  else el.scrollTop = top
}

/** Placeholder row widths for the initial-load skeleton (M13.3: no spinners >300ms). */
const LOADING_ROW_WIDTHS = ['92%', '78%', '85%', '64%'] as const

/**
 * Transcript in one native-scrolling document. Rows stay in flow — windowing
 * them as absolutely positioned segments made long sessions hitch and eat
 * wheel gestures every time a block mounted at a new height. A long history
 * mounts progressively instead (see `useLazyRows`): rows far from the
 * viewport hold their estimated height until the reader nears them, and
 * the browser's scroll anchoring absorbs the difference.
 */
export function TranscriptView({
  sessionId,
  messages,
  loading = false,
  loadingEarlier = false,
  turnDiffs,
  onEditUserMessage,
  onRegenerate,
  onQuoteAssistant,
  regenerateDisabled = false,
  running = false,
  chatStyle = 'conversation',
  chatSteps = 'detailed',
  turnTimes,
  header,
  onDiffComment,
  onRetryTurnDiff,
  onUndoTurn,
  working,
  pending,
  activity,
  delegations,
  providerSwitches,
  modelLabel,
  sessionTitle,
  onOpenSession,
  onTurnInView,
  hidden = false,
  readAloud = false,
  subagentCalls,
}: {
  sessionId: string
  messages: Message[]
  readAloud?: boolean
  /** Calls the session's task roster knows started a native sub-agent; each is its own row. */
  subagentCalls?: ReadonlySet<string>
  /**
   * Called with a turn's id once its last row comes near the viewport, so
   * per-turn work (the diff card query) runs for turns the reader can see
   * rather than for every turn in history. May repeat for the same turn.
   */
  onTurnInView?: (turnId: string) => void
  activity?: React.ReactNode
  /** Children this session delegated to; each renders as a task card where it was spawned. */
  delegations?: readonly DelegatedChild[]
  providerSwitches?: readonly ProviderSwitch[]
  modelLabel?: (kind: ProviderSwitch['driverKind'], id: string) => string | undefined
  /** Current title of another session, for attributing messages it sent. */
  sessionTitle?: (id: string) => string | undefined
  onOpenSession?: (id: string) => void
  loading?: boolean
  /** Older messages than these are being read; they arrive above, all at once. */
  loadingEarlier?: boolean
  /** Settled turns' diffs or an explicit unavailable reason. Empty diffs stay hidden. */
  turnDiffs?: Readonly<Record<string, TurnDiffValue>>
  /** Called with a user bubble's text when its edit action fires (M19.4). */
  onEditUserMessage?: (text: string) => void
  /** Regenerate the last turn by resending the last user prompt (M19.4). */
  onRegenerate?: () => void
  /** Insert a blockquote of an assistant reply into the composer. */
  onQuoteAssistant?: (quoted: string) => void
  /** Disables the regenerate control — true while a turn runs. */
  regenerateDisabled?: boolean
  /**
   * True while a turn is streaming. The turn works its way down the transcript,
   * so the last row is the one it is on, and it is the only row that renders
   * live — see `ActivityBurst`. Defaults to settled.
   */
  running?: boolean
  chatStyle?: 'conversation' | 'terminal'
  /**
   * `clean` folds work into one line (see `cleanRows`); `detailed` lists every
   * step. The terminal style always lists them.
   */
  chatSteps?: 'clean' | 'detailed'
  /** When each turn ran, for how long a finished turn's line says it worked. */
  turnTimes?: TurnTimes
  /** Surface pinned above the transcript (plan panel); scrolls away with it. */
  header?: React.ReactNode
  /** Review-note loop (M21.1): inline diff comments flow to the composer. */
  onDiffComment?: (comment: { path: string; line: number | null; text: string }) => void
  /** Asks the session to read one turn's diff again after an unavailable result. */
  onRetryTurnDiff?: (turnId: string) => void
  /** Restores the workspace to before a turn; resolves false when it failed. */
  onUndoTurn?: (turnId: string) => Promise<boolean>
  /** Live working indicator, rendered where the next assistant reply will land. */
  working?: React.ReactNode
  /** What the person sent and the agent has not read yet, under the live reply. */
  pending?: React.ReactNode
  /**
   * Kept mounted off screen. Rows that land meanwhile are not announced: the
   * entrance would wait for the view to show and then play for all of them.
   */
  hidden?: boolean
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const lastScrollTopRef = useRef<number | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const atBottomRef = useRef(true)
  // Where the reader left off when scrolled up; null while pinned to the tail.
  // Hiding a scroller resets its offset, so this is what showing it restores.
  const readingAtRef = useRef<{ sessionId: string; top: number } | null>(null)

  // Each pass is handed the last one's output, so rows a flush left alone keep
  // their identity and the memoized row view skips them. Delegation cards are
  // placed among the grouped rows afterwards and leave those rows untouched.
  const blocksRef = useRef<TranscriptBlock[]>([])
  const groupedRef = useRef<GroupedRow[]>([])
  const client = useSessionClient()
  const transcriptBlocks = useCallback(() => blocksRef.current, [])
  const clean = chatSteps === 'clean' && chatStyle !== 'terminal'
  const detailedRows = useMemo<TranscriptRow[]>(() => {
    const visible = messages.some(isAgentWake)
      ? messages.filter((message) => !isAgentWake(message))
      : messages
    blocksRef.current = splitBlocks(visible, blocksRef.current)
    groupedRef.current = groupBlocks(
      blocksRef.current,
      turnDiffs,
      groupedRef.current,
      subagentCalls,
    )
    const placed = insertProviderSwitchRows(
      insertDelegationRows(groupedRef.current, delegations ?? [], loadingEarlier),
      providerSwitches ?? [],
      loadingEarlier,
    )
    return clean ? splitQuestions(placed) : placed
  }, [
    messages,
    turnDiffs,
    delegations,
    providerSwitches,
    loadingEarlier,
    subagentCalls,
    chatStyle,
    clean,
  ])
  // A task card sits below the burst that spawned it, so while a turn waits on
  // its children the burst is no longer the last row. It is still the row the
  // turn is on, and the one that reads as live.
  const activeIndex = useMemo(() => {
    for (let i = detailedRows.length - 1; i >= 0; i--)
      if (detailedRows[i]?.kind !== 'delegation' && detailedRows[i]?.kind !== 'provider-switch')
        return i
    return -1
  }, [detailedRows])
  const activeRow = detailedRows[activeIndex]
  const activeTurnId =
    activeRow && activeRow.kind !== 'delegation' && activeRow.kind !== 'provider-switch'
      ? rowTurnId(activeRow)
      : null
  // Which of the clean view's lines the reader opened. Switching every step
  // over starts afresh, so every line follows.
  const everyStep = useEveryStep()
  const [opened, setOpened] = useState<{ every: boolean; lines: ReadonlyMap<string, boolean> }>({
    every: everyStep,
    lines: new Map(),
  })
  const openLines = opened.every === everyStep ? opened.lines : NO_LINES
  const setLines = useCallback(
    (entries: ReadonlyArray<readonly [string, boolean]>): void =>
      setOpened((previous) => ({
        every: everyStep,
        lines: new Map([...(previous.every === everyStep ? previous.lines : NO_LINES), ...entries]),
      })),
    [everyStep],
  )
  const cleanRef = useRef<CleanView | undefined>(undefined)
  const hasWorking = Boolean(working)
  const view = useMemo<CleanView | undefined>(() => {
    cleanRef.current = clean
      ? cleanRows(
          detailedRows,
          {
            running,
            activeRow,
            ...(turnTimes ? { turnTimes } : {}),
            isOpen: (key) => openLines.get(key) ?? everyStep,
            liveInRows: !hasWorking,
          },
          cleanRef.current,
        )
      : undefined
    return cleanRef.current
  }, [clean, detailedRows, running, activeRow, turnTimes, openLines, everyStep, hasWorking])
  const rows: ViewRow[] = view?.rows ?? detailedRows
  const liveWork = view?.live ?? null
  const toggleWork = useCallback(
    (row: WorkRow): void => {
      // Steps opened while the turn runs stay open when it settles.
      setLines([
        [row.key, !row.open],
        [row.turnKey, !row.open],
      ])
      if (row.open || row.live) return
      // Following the tail would carry the opened line off the top. Let go of
      // it, unless everything still fits.
      atBottomRef.current = false
      setAtBottom(false)
      requestAnimationFrame(() => {
        const scroller = scrollRef.current
        if (!scroller) return
        if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1) return
        atBottomRef.current = true
        setAtBottom(true)
      })
    },
    [setLines],
  )
  // A turn that finishes while the reader is up in it keeps its rows: folding
  // them would take the page out from under them.
  const runningKey = view?.runningKey ?? null
  const [lastRunningKey, setLastRunningKey] = useState(runningKey)
  if (lastRunningKey !== runningKey) {
    setLastRunningKey(runningKey)
    if (lastRunningKey !== null && !atBottom) setLines([[lastRunningKey, true]])
  }
  const liveLabel = useSteadyLabel(liveWork?.label ?? null)
  // What the working indicator says: nothing of the reply yet reads as
  // thinking; a live thought says so itself.
  const workingPhase = useMemo<WorkingPhase>(() => {
    if (liveLabel !== null) return liveLabel
    if (!activeRow || activeRow.kind === 'delegation' || activeRow.kind === 'provider-switch')
      return 'Working'
    if (activeRow.kind === 'thinking') return chatStyle === 'terminal' ? 'Thinking' : null
    if (activeRow.kind === 'markdown') return activeRow.role === 'user' ? 'Thinking' : 'Writing'
    return 'Working'
  }, [activeRow, chatStyle, liveLabel])
  // The last row of each turn, keyed by row key: where its diff card attaches.
  const turnEnds = useMemo(() => {
    const ends = new Map<string, string>()
    let lastKey: string | null = null
    let lastTurn: string | null = null
    for (const row of rows) {
      if (row.kind === 'delegation' || row.kind === 'provider-switch') continue
      const turn = row.kind === 'work' ? row.turnId : rowTurnId(row)
      if (lastKey !== null && lastTurn !== null && turn !== lastTurn) ends.set(lastKey, lastTurn)
      lastKey = row.key
      lastTurn = turn
    }
    if (lastKey !== null && lastTurn !== null) ends.set(lastKey, lastTurn)
    return ends
  }, [rows])
  const turnEndsSignature = useMemo(() => [...turnEnds.values()].join(' '), [turnEnds])
  const onTurnInViewRef = useRef(onTurnInView)
  onTurnInViewRef.current = onTurnInView
  const watchesTurns = onTurnInView !== undefined
  const seenRowsRef = useRef(new Set<string>())
  const freshRowsRef = useRef(new Set<string>())
  // Rows that first appeared while this view watched, so their prose may be
  // revealed from the start. Unlike `freshRows`, never cleared.
  const bornLiveRef = useRef(new Set<string>())
  const historyLoadedRef = useRef(false)
  const [, settleEntrance] = useReducer((count: number) => count + 1, 0)

  // Regenerate (M19.4) attaches to the newest assistant message only, so the
  // control reads as "redo this answer", not mid-history rewriting.
  const lastAssistantMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m && m.role === 'assistant') return m.id
    }
    return null
  }, [messages])

  // Only mounted, settled footers need the full message text for quoting.
  const canQuote = onQuoteAssistant !== undefined
  const assistantMessages = useMemo(() => {
    if (!canQuote) return null
    const byId = new Map<string, Message>()
    for (const message of messages) {
      if (message.role === 'assistant') byId.set(message.id, message)
    }
    return byId
  }, [canQuote, messages])

  const lazyRows = useLazyRows(scrollRef, rows, sessionId, (index) => {
    const row = rows[index]
    return row === undefined ? 0 : estimateRowSize(row)
  })

  // Only a turn seen running here may announce that it finished.
  const ranHereRef = useRef(false)
  if (running) ranHereRef.current = true

  const settlingUntilRef = useRef(0)
  /** The first row when it was last looked at. */
  const topRowRef = useRef<Element | null>(null)
  /** Height of the older rows that arrived above the first one since the last look. */
  const addedAbove = useCallback((): number => {
    const first = innerRef.current?.firstElementChild ?? null
    const previous = topRowRef.current
    if (!first || first === previous) return 0
    if (!previous?.isConnected) {
      topRowRef.current = first
      return 0
    }
    // Hidden, there is no layout to measure: look again once it shows.
    if (!scrollRef.current?.clientHeight) return 0
    topRowRef.current = first
    return previous.getBoundingClientRect().top - first.getBoundingClientRect().top
  }, [])
  /** The shortest tail offset since the last scroll sample; see `readerScrolledUp`. */
  const lowestTailRef = useRef(Infinity)
  /**
   * Lands a scroller that has just come into view: back where the reader left
   * off when they had scrolled up, otherwise on the tail. A `display:none`
   * pane restores at scrollTop 0, which would show the jump pill on a long
   * transcript and lose their place.
   */
  const land = useCallback(
    (scroller: HTMLElement): void => {
      lastScrollTopRef.current = null
      const readingAt = readingAtRef.current
      const added = addedAbove()
      if (readingAt?.sessionId === sessionId) {
        readingAt.top += added
        scroller.scrollTop = readingAt.top
        atBottomRef.current = false
        setAtBottom(false)
        return
      }
      atBottomRef.current = true
      setAtBottom(true)
      settlingUntilRef.current = performance.now() + SETTLE_MS
      scrollToBottom(scroller, 'auto')
    },
    [sessionId, addedAbove],
  )

  // First mount, a session switch, history arriving, and every time a kept-alive
  // view is shown again: its effects re-run then, after the hidden stretch
  // reset the scroller.
  const empty = rows.length === 0
  const landedSessionRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (landedSessionRef.current !== sessionId) ranHereRef.current = false
    landedSessionRef.current = sessionId
    const scroller = scrollRef.current
    if (scroller) land(scroller)
  }, [sessionId, land, empty])

  // Split-view zoom (and any other `display:none`) collapses the scroller
  // to height 0 and resets scrollTop. When it comes back, land it again.
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || typeof ResizeObserver === 'undefined') return
    let lastHeight = scroller.clientHeight
    const observer = new ResizeObserver(() => {
      const height = scroller.clientHeight
      const appeared = lastHeight === 0 && height > 0
      lastHeight = height
      if (height === 0) {
        lastScrollTopRef.current = null
        return
      }
      if (appeared) land(scroller)
    })
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [land])

  // Lands on the tail at once: for re-pinning and for views just shown.
  const snapTail = useCallback((): void => {
    const scroller = scrollRef.current
    if (!scroller || !atBottomRef.current) return
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    if (Math.abs(scroller.scrollTop - max) <= 1) return
    scrollToBottom(scroller, 'auto')
  }, [])

  // Older messages landing above leave the reader where they are. The browser's
  // own scroll anchoring does not hold a page that is at its very top.
  useLayoutEffect(() => {
    const added = addedAbove()
    const scroller = scrollRef.current
    if (!scroller || added === 0) return
    if (atBottomRef.current) {
      // As when a chat opens: rows above take their real height as they mount.
      settlingUntilRef.current = performance.now() + SETTLE_MS
      snapTail()
      return
    }
    const top = (readingAtRef.current?.top ?? scroller.scrollTop) + added
    scroller.scrollTop = top
    lastScrollTopRef.current = scroller.scrollTop
    readingAtRef.current = { sessionId, top }
  }, [rows, sessionId, addedAbove, snapTail])

  // Follows streamed growth with one easing loop of our own rather than a
  // browser smooth scroll: those restarted on every flush, kept the
  // compositor busy and fired a storm of scroll events. Each frame closes a
  // fraction of the gap, so a wrapped line slides up instead of jumping and
  // the loop stops the moment the reader scrolls away. A gap taller than the
  // viewport is not animated.
  const glideRef = useRef<number | null>(null)
  const followTail = useCallback((): void => {
    if (glideRef.current !== null) return
    const step = (): void => {
      glideRef.current = null
      const scroller = scrollRef.current
      if (!scroller || !atBottomRef.current) return
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      const gap = max - scroller.scrollTop
      if (gap <= 1) return
      if (gap > scroller.clientHeight || prefersReducedMotion()) {
        scroller.scrollTop = max
        return
      }
      scroller.scrollTop += Math.max(1, Math.ceil(gap * GLIDE_FRACTION))
      glideRef.current = requestAnimationFrame(step)
    }
    glideRef.current = requestAnimationFrame(step)
  }, [])
  useEffect(
    () => () => {
      if (glideRef.current !== null) cancelAnimationFrame(glideRef.current)
    },
    [],
  )

  // Follow the tail while pinned. Observe the column so streamed rows,
  // Shiki and code-fence growth stick after layout has already run, instead
  // of forcing one from a layout effect on every flush. The observer lives
  // for the life of the view: rebuilding it on every streaming flush
  // re-observed the whole column several times a second.
  useLayoutEffect(() => {
    const inner = innerRef.current
    if (!inner || typeof ResizeObserver === 'undefined') return
    // A conversation just opened is still finding its height as rows mount and
    // code is coloured. That is not new text: keep the end in place.
    const observer = new ResizeObserver(() => {
      const scroller = scrollRef.current
      if (scroller)
        lowestTailRef.current = Math.min(
          lowestTailRef.current,
          scroller.scrollHeight - scroller.clientHeight,
        )
      if (performance.now() < settlingUntilRef.current) snapTail()
      else followTail()
    })
    observer.observe(inner)
    return () => observer.disconnect()
  }, [followTail, snapTail])

  useEffect(() => {
    const inner = innerRef.current
    if (!inner || !watchesTurns || turnEndsSignature.length === 0) return
    const nodes = inner.querySelectorAll<HTMLElement>('[data-turn-end]')
    const report = (node: Element): void => {
      const turnId = node instanceof HTMLElement ? node.dataset.turnEnd : undefined
      if (turnId) onTurnInViewRef.current?.(turnId)
    }
    if (typeof IntersectionObserver === 'undefined') {
      nodes.forEach(report)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          observer.unobserve(entry.target)
          report(entry.target)
        }
      },
      { root: scrollRef.current, rootMargin: '600px 0px' },
    )
    nodes.forEach((node) => observer.observe(node))
    return () => observer.disconnect()
  }, [watchesTurns, turnEndsSignature])

  // The working indicator sits outside the observed column, and re-pinning
  // has to land on the tail at once rather than at the next resize.
  useLayoutEffect(snapTail, [snapTail, atBottom, hasWorking, pending])

  const stopFollowing = useCallback((): void => {
    atBottomRef.current = false
    setAtBottom(false)
  }, [])

  /** Puts the prompt before or after the one being read at the top of the view. */
  const stepTurn = useCallback(
    (direction: -1 | 1): void => {
      const scroller = scrollRef.current
      const inner = innerRef.current
      if (!scroller || !inner) return
      const offset = (node: Element): number =>
        node.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      const prompts = [...inner.querySelectorAll<HTMLElement>("[data-prompt='first']")]
      const target =
        direction < 0
          ? prompts.findLast((node) => offset(node) < -4)
          : prompts.find((node) => offset(node) > 4)
      if (!target) {
        // Past the last prompt there is only the end of its reply.
        if (direction > 0) {
          atBottomRef.current = true
          readingAtRef.current = null
          setAtBottom(true)
          scrollToBottom(scroller, 'auto')
        }
        return
      }
      stopFollowing()
      // Rows on the way are only estimated until they mount, so the first jump
      // can land short; a few frames later the page has its real heights.
      let frames = 0
      const align = (): void => {
        const gap = offset(target)
        if (Math.abs(gap) > 1) scroller.scrollTop += gap
        readingAtRef.current = { sessionId, top: scroller.scrollTop }
        if (++frames < 6) requestAnimationFrame(align)
      }
      align()
    },
    [sessionId, stopFollowing],
  )
  useEffect(() => {
    if (hidden) return
    return onTurnStepRequested(sessionId, stepTurn)
  }, [hidden, sessionId, stepTurn])

  const handleWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (event.deltaY >= 0 || !atBottomRef.current) return
    atBottomRef.current = false
    setAtBottom(false)
  }

  const handleScroll = (): void => {
    const el = scrollRef.current
    if (!el) return
    // Hidden panes (`display:none`) report no box; forget the last offset so
    // the next sample is not mistaken for a user scroll-up to the top.
    if (el.clientHeight === 0) {
      lastScrollTopRef.current = null
      return
    }
    const previous = lastScrollTopRef.current
    lastScrollTopRef.current = el.scrollTop
    const scrolledDown = previous !== null && el.scrollTop > previous
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const tail = el.scrollHeight - el.clientHeight
    const scrolledUp =
      previous !== null &&
      readerScrolledUp(el.scrollTop, previous, Math.min(lowestTailRef.current, tail))
    lowestTailRef.current = tail
    const pinned = pinnedAfterScroll({
      wasPinned: atBottomRef.current,
      distanceFromBottom: distance,
      scrolledDown,
      scrolledUp,
    })
    atBottomRef.current = pinned
    readingAtRef.current = pinned ? null : { sessionId, top: el.scrollTop }
    setAtBottom(pinned)
  }

  // Rows that arrive after the transcript has loaded announce themselves; the
  // history a session opens with does not, or a long transcript would animate
  // every row at once. Sticky, so a re-render mid-entrance (streaming
  // re-renders constantly) does not drop the class and cut the motion short.
  const seenRows = seenRowsRef.current
  const freshRows = freshRowsRef.current
  const bornLive = bornLiveRef.current
  const shownKeys = clean ? new Set(rows.map((row) => row.key)) : null
  const firstSeen = detailedRows.findIndex((row) => seenRows.has(row.key))
  for (const [index, row] of detailedRows.entries()) {
    // A row folded away when it arrived has nothing to announce when opened,
    // and one above the first is history that took longer to read.
    const shown = index > firstSeen && (shownKeys === null || shownKeys.has(row.key))
    if (shown && historyLoadedRef.current && !hidden && !seenRows.has(row.key)) {
      freshRows.add(row.key)
      bornLive.add(row.key)
    }
    seenRows.add(row.key)
  }
  if (!loading) historyLoadedRef.current = true

  /** Find lands on a message, opening the line it is folded behind. */
  const mountRow = (key: string): void => {
    const line = rows.find(
      (row) => row.kind === 'work' && !row.open && row.rows.some((inner) => inner.key === key),
    )
    if (line) setLines([[line.key, true]])
    lazyRows.mount(key)
  }

  return (
    <GalleryProvider blocks={transcriptBlocks} client={client}>
      <div
        className="ari-reading-lane relative flex h-full min-h-0 flex-col"
        data-chat-style={chatStyle}
      >
        <h2 className="sr-only">Messages</h2>
        <TranscriptFind
          sessionId={sessionId}
          rows={rows}
          hidden={hidden}
          scrollRef={scrollRef}
          columnRef={innerRef}
          mountRow={mountRow}
          onJump={stopFollowing}
        />
        {header}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          onWheel={handleWheel}
          role="log"
          aria-label="Conversation transcript"
          // Not a live region: a screen reader would re-announce every streamed
          // flush. The working status below announces instead.
          aria-live="off"
          className={cx(
            'ari-scroll ari-transcript-scroll min-h-0 flex-1 overflow-y-auto pb-8 pt-6 [scrollbar-gutter:stable_both-edges]',
            // Too few rows to fill the view sit at its end, where they will be
            // once the older ones are above them.
            loadingEarlier && 'flex flex-col *:shrink-0',
          )}
          data-session={sessionId}
        >
          {/* In the padding above the first row, so it moves nothing when it goes. */}
          {loadingEarlier ? (
            <p
              role="status"
              className="ari-chat-column -mt-5 h-5 text-center text-[13px] leading-5 text-fg-subtle"
            >
              Loading earlier messages…
            </p>
          ) : null}
          <div ref={innerRef} className={cx('ari-chat-column', loadingEarlier && 'mt-auto')}>
            {rows.map((row, index) => {
              const mounted = lazyRows.isMounted(row.key)
              const active =
                mounted &&
                running &&
                (row === activeRow ||
                  (row.kind === 'tool-group' &&
                    rowTurnId(row) !== null &&
                    rowTurnId(row) === activeTurnId &&
                    row.calls.some(
                      (call) =>
                        !call.callId ||
                        !row.resultsByCallId.get(call.callId) ||
                        row.resultsByCallId.get(call.callId)?.isPartial === true,
                    )))
              return (
                <TranscriptRowFrame
                  key={row.key}
                  prompt={promptPart(row, rows[index - 1])}
                  rowKey={row.key}
                  index={index}
                  turnEnd={turnEnds.get(row.key)}
                  estimate={mounted ? undefined : estimateRowSize(row)}
                  observe={lazyRows.observe}
                  entrance={freshRows.has(row.key) ? freshRows : undefined}
                  onSettleEntrance={settleEntrance}
                >
                  {mounted ? (
                    <TranscriptRowView
                      row={row}
                      modelLabel={
                        row.kind === 'provider-switch' && row.switch.modelId !== null
                          ? modelLabel?.(row.switch.driverKind, row.switch.modelId)
                          : undefined
                      }
                      sessionId={sessionId}
                      index={index}
                      sessionTitle={sessionTitle}
                      onOpenSession={onOpenSession}
                      onEditUserMessage={onEditUserMessage}
                      // Only the newest answer's footer row regenerates; handing the
                      // callback to every row would re-render all of them whenever
                      // it changes, which is every flush.
                      onRegenerate={
                        row.kind === 'markdown' &&
                        row.isLastOfMessage === true &&
                        row.messageId === lastAssistantMessageId
                          ? onRegenerate
                          : undefined
                      }
                      onQuote={onQuoteAssistant}
                      quoteText={
                        !active && row.kind === 'markdown' && row.isLastOfMessage && row.messageId
                          ? quoteTextFor(assistantMessages?.get(row.messageId))
                          : undefined
                      }
                      readAloud={readAloud}
                      regenerateDisabled={regenerateDisabled}
                      active={active}
                      reveal={bornLive.has(row.key)}
                      terminal={chatStyle === 'terminal'}
                      onDiffComment={onDiffComment}
                      onRetryTurnDiff={onRetryTurnDiff}
                      onUndoTurn={onUndoTurn}
                      undoDisabled={running}
                      onToggleWork={toggleWork}
                    />
                  ) : null}
                </TranscriptRowFrame>
              )
            })}
          </div>

          {activity}
          {loading && rows.length === 0 ? (
            <div className="ari-chat-column flex flex-col gap-4" aria-hidden="true">
              {LOADING_ROW_WIDTHS.map((width) => (
                <Skeleton key={width} h={14} style={{ width }} />
              ))}
            </div>
          ) : null}

          <span className="sr-only" role="status">
            {running ? 'Agent is replying' : ranHereRef.current ? 'Reply finished' : ''}
          </span>

          {working ? (
            <div className="ari-chat-column relative flex h-10 items-center gap-1.5">
              <div className="min-w-0" aria-live="polite">
                <WorkingPhaseContext.Provider value={workingPhase}>
                  {working}
                </WorkingPhaseContext.Provider>
              </div>
              {liveWork ? (
                <button
                  type="button"
                  onClick={() => toggleWork(liveWork)}
                  aria-expanded={liveWork.open}
                  aria-label={`${liveLabel ?? liveWork.label}, ${liveWork.open ? 'hide' : 'show'} steps`}
                  // The whole line is the target, not only its chevron.
                  className="shrink-0 rounded-md p-1 text-fg-subtle transition-colors after:absolute after:inset-0 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  <WorkChevron open={liveWork.open} />
                </button>
              ) : null}
            </div>
          ) : null}

          {pending}

          {!loading && rows.length === 0 && !working && !pending ? (
            <div className="flex h-full items-center justify-center text-sm text-fg-subtle">
              No messages yet — say hello.
            </div>
          ) : null}
        </div>

        {!atBottom && rows.length > 0 ? (
          <div className="absolute bottom-5 left-1/2 z-pane-chrome flex h-8 -translate-x-1/2 items-center overflow-hidden rounded-full border border-border-strong bg-surface-1 text-[13px] font-medium text-fg-muted shadow-2">
            <button
              type="button"
              onClick={() => stepTurn(-1)}
              aria-label="Previous prompt"
              title="Previous prompt (Ctrl+↑)"
              className="grid h-full w-9 place-items-center border-e border-border transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring"
            >
              <ArrowUp size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => {
                const el = scrollRef.current
                atBottomRef.current = true
                readingAtRef.current = null
                setAtBottom(true)
                if (el) scrollToBottom(el, 'smooth')
              }}
              aria-label="Jump to latest"
              className="inline-flex h-full items-center gap-1.5 whitespace-nowrap px-3 transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring"
            >
              <ArrowDown size={14} aria-hidden="true" />
              <span className="ari-jump-latest-label">Jump to latest</span>
            </button>
          </div>
        ) : null}
      </div>
    </GalleryProvider>
  )
}

/** Your side of the conversation: the row that starts a turn. */
function isPromptRow(row: ViewRow): boolean {
  return (row.kind === 'markdown' || row.kind === 'image') && row.role === 'user'
}

/** An image and its text are one prompt: only its first row counts as the start. */
function promptPart(row: ViewRow, previous: ViewRow | undefined): 'first' | 'more' | undefined {
  if (!isPromptRow(row)) return undefined
  return previous?.kind === 'image' && isPromptRow(previous) ? 'more' : 'first'
}

/** Keeps the same target for the turn observer as a placeholder becomes a row. */
const TranscriptRowFrame = memo(function TranscriptRowFrame({
  rowKey,
  index,
  turnEnd,
  estimate,
  observe,
  entrance,
  onSettleEntrance,
  prompt,
  children,
}: {
  rowKey: string
  index: number
  turnEnd?: string
  estimate?: number
  observe: (element: HTMLElement | null) => (() => void) | undefined
  entrance?: Set<string>
  onSettleEntrance: () => void
  /** Set on what the user sent; see `promptPart`. */
  prompt?: 'first' | 'more'
  children: React.ReactNode
}) {
  const placeholder = estimate !== undefined
  return (
    <div
      ref={placeholder ? observe : undefined}
      data-index={placeholder ? index : undefined}
      data-lazy-row={placeholder ? rowKey : undefined}
      data-turn-end={turnEnd}
      data-prompt={prompt}
      aria-hidden={placeholder || undefined}
      style={placeholder ? { height: estimate } : undefined}
      className={entrance ? 'ari-enter-rise' : undefined}
      onAnimationEnd={
        entrance
          ? (event) => {
              if (event.target === event.currentTarget && entrance.delete(rowKey))
                onSettleEntrance()
            }
          : undefined
      }
    >
      {children}
    </div>
  )
})

/**
 * Memoized: rows keep their identity across flushes (see `splitBlocks`), so a
 * streaming turn re-renders the row it is on and nothing above it.
 */
const TranscriptRowView = memo(function TranscriptRowView({
  row,
  modelLabel,
  sessionId,
  index,
  onEditUserMessage,
  onRegenerate,
  onQuote,
  quoteText,
  readAloud,
  regenerateDisabled,
  active,
  reveal,
  terminal,
  onDiffComment,
  onRetryTurnDiff,
  onUndoTurn,
  undoDisabled,
  onToggleWork,
  sessionTitle,
  onOpenSession,
}: {
  row: ViewRow
  modelLabel?: string
  sessionId: string
  sessionTitle?: (id: string) => string | undefined
  onOpenSession?: (id: string) => void
  index: number
  /** The row arrived while this view watched; its prose may reveal from the start. */
  reveal: boolean
  onUndoTurn?: (turnId: string) => Promise<boolean>
  undoDisabled: boolean
  onToggleWork: (row: WorkRow) => void
  onEditUserMessage?: (text: string) => void
  /** Present only on the newest answer's footer row. */
  onRegenerate?: () => void
  /** Present on every assistant footer that has reply text. */
  onQuote?: (quoted: string) => void
  quoteText?: string
  readAloud?: boolean
  regenerateDisabled: boolean
  /** True when a running turn is on this row; only ever the last one. */
  active: boolean
  terminal: boolean
  onDiffComment?: (comment: { path: string; line: number | null; text: string }) => void
  onRetryTurnDiff?: (turnId: string) => void
}) {
  const body = renderRowBody({
    row,
    modelLabel,
    sessionId,
    active,
    reveal,
    terminal,
    onEditUserMessage,
    onRegenerate,
    onQuote,
    quoteText,
    readAloud,
    regenerateDisabled,
    onDiffComment,
    onRetryTurnDiff,
    onUndoTurn,
    undoDisabled,
    onToggleWork,
    sessionTitle,
    onOpenSession,
  })
  return (
    <div
      data-index={index}
      style={{
        contentVisibility: 'auto',
        containIntrinsicSize: `auto ${estimateRowSize(row)}px`,
      }}
    >
      {body}
    </div>
  )
})

/** The row kinds' own render. */
function renderRowBody({
  row,
  modelLabel,
  sessionId,
  active,
  reveal,
  terminal,
  onEditUserMessage,
  onRegenerate,
  onQuote,
  quoteText,
  readAloud,
  regenerateDisabled,
  onDiffComment,
  onRetryTurnDiff,
  onUndoTurn,
  undoDisabled,
  onToggleWork,
  sessionTitle,
  onOpenSession,
}: {
  row: ViewRow
  modelLabel?: string
  sessionId: string
  active: boolean
  reveal: boolean
  terminal: boolean
  onUndoTurn?: (turnId: string) => Promise<boolean>
  undoDisabled: boolean
  onToggleWork: (row: WorkRow) => void
  onEditUserMessage?: (text: string) => void
  onRegenerate?: () => void
  onQuote?: (quoted: string) => void
  quoteText?: string
  readAloud?: boolean
  regenerateDisabled: boolean
  onDiffComment?: (comment: { path: string; line: number | null; text: string }) => void
  onRetryTurnDiff?: (turnId: string) => void
  sessionTitle?: (id: string) => string | undefined
  onOpenSession?: (id: string) => void
}) {
  return (
    <>
      {row.kind === 'work' ? (
        <WorkLine row={row} onToggle={onToggleWork} />
      ) : row.kind === 'provider-switch' ? (
        <ProviderSwitchDivider change={row.switch} modelLabel={modelLabel} />
      ) : row.kind === 'tool-group' ? (
        <ActivityBurst row={row} active={active} terminal={terminal} />
      ) : row.kind === 'turn-diff' ? (
        <TurnDiffCard
          turnId={row.turnId}
          diffText={row.diffText}
          summary={row.summary}
          sessionId={row.sessionId}
          error={row.error}
          onRetry={onRetryTurnDiff ? () => onRetryTurnDiff(row.turnId) : undefined}
          onComment={onDiffComment}
          onUndo={onUndoTurn ? () => onUndoTurn(row.turnId) : undefined}
          undoDisabled={undoDisabled}
        />
      ) : row.kind === 'delegation' ? (
        <DelegationCard row={row} sessionId={sessionId} onOpenSession={onOpenSession} />
      ) : row.kind === 'subagent' ? (
        <SubagentRow row={row} />
      ) : row.kind === 'image' ? (
        <ImageRow images={row.images ?? []} right={row.role === 'user'} />
      ) : row.kind === 'markdown' ? (
        row.role === 'user' ? (
          <div>
            {row.origin?.kind === 'session' ? (
              <SenderLabel
                sessionId={row.origin.sessionId}
                title={sessionTitle?.(row.origin.sessionId)}
                onOpenSession={onOpenSession}
              />
            ) : null}
            <UserBubble
              text={row.text ?? ''}
              onEdit={row.origin?.kind === 'session' ? undefined : onEditUserMessage}
              labelled={row.origin?.kind === 'session'}
            />
          </div>
        ) : (
          // `group/turn`: hovering a reply reveals its footer actions. The
          // terminal style's output carries its own block margin.
          <div className={terminal ? 'group/turn' : 'group/turn mb-3 mt-2'}>
            {terminal ? (
              <div className="ari-terminal-output" data-streaming={active || undefined}>
                {row.text ?? ''}
              </div>
            ) : (
              <MarkdownBlock
                text={writtenReply(row.text ?? '')}
                streaming={active}
                reveal={reveal}
              />
            )}
            {/* The footer waits for the reply to finish: under a paragraph that
                is still growing it would ride down the page with every line. */}
            {row.isLastOfMessage && row.messageId && !active ? (
              <MessageFooter
                message={{
                  id: row.messageId,
                  sessionId,
                  turnId: null,
                  role: 'assistant',
                  parts: [{ type: 'text', text: row.text ?? '' }],
                  createdAt: row.messageCreatedAt ?? Date.now(),
                }}
                onRegenerate={onRegenerate}
                onQuote={onQuote}
                quoteText={quoteText}
                readAloud={readAloud}
                actionDisabled={regenerateDisabled}
              />
            ) : null}
          </div>
        )
      ) : row.kind === 'error-note' ? (
        <ErrorNote text={row.text ?? ''} />
      ) : row.kind === 'notice' ? (
        <NoticeNote text={row.text ?? ''} />
      ) : row.kind === 'thinking' ? (
        <ThinkingBlock text={row.text ?? ''} expanded={terminal} live={active} />
      ) : null}
    </>
  )
}

/**
 * Staged-image thumbnails for a message's image row, stacked above its text
 * bubble. Bytes load lazily from the main process (`attachments.read`,
 * cached per id); a missing file renders its filename, never a broken image.
 */
export function ImageRow({ images, right }: { images: TranscriptImage[]; right: boolean }) {
  const client = useSessionClient()
  const openImage = useOpenImage()
  const [urls, setUrls] = useState<Record<string, string | null>>({})

  useEffect(() => {
    let cancelled = false
    void Promise.all(
      images.map(async (image) => {
        const url = await attachmentDataUrl(image.attachmentId, client)
        if (!cancelled) setUrls((prev) => ({ ...prev, [image.attachmentId]: url }))
      }),
    )
    return () => {
      cancelled = true
    }
  }, [images, client, client.authorizationEpoch])

  if (images.length === 0) return null
  return (
    <div className={`flex ${right ? 'mb-1 mt-7 justify-end' : 'my-2 justify-start'}`}>
      <div
        role="list"
        aria-label={right ? 'Attached images' : 'Generated images'}
        className={`flex max-w-[85%] flex-wrap gap-2 ${right ? 'justify-end' : ''}`}
      >
        {images.map((image) => {
          const url = urls[image.attachmentId]
          // One picture is worth looking at; several are a row of thumbnails.
          const row = right && images.length > 1
          const frame = row
            ? 'size-24 rounded-xl'
            : right
              ? 'max-h-56 max-w-[22rem] rounded-xl'
              : 'max-h-[28rem] max-w-full rounded-xl'
          return (
            <div
              key={image.attachmentId}
              role="listitem"
              title={image.name}
              data-gallery-frame
              className={`group relative overflow-hidden bg-surface-0 ${pictureEdge} ${frame}`}
            >
              {url === undefined ? (
                <div className="h-full w-full" aria-label={`Loading ${image.name}`} />
              ) : url === null ? (
                <div className="flex h-full w-full items-center justify-center break-all px-1.5 text-center text-xs text-fg-subtle">
                  {image.name}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    openImage({
                      key: attachmentKey(image.attachmentId),
                      name: image.name,
                      source: { kind: 'attachment', attachmentId: image.attachmentId, client },
                    })
                  }
                  aria-label={`Open ${image.name}`}
                  className={`relative block cursor-zoom-in overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring ${frame}`}
                >
                  <ScaledImage
                    src={url}
                    name={image.name}
                    alt={image.name}
                    data-gallery={attachmentKey(image.attachmentId)}
                    className={
                      row
                        ? 'size-full object-cover'
                        : right
                          ? 'max-h-56 max-w-full object-contain'
                          : 'max-h-[28rem] max-w-full object-contain'
                    }
                  />
                  {right ? null : (
                    <span className="absolute right-2 top-2 grid size-7 place-items-center rounded-md bg-black/45 text-white opacity-0 backdrop-blur-sm transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
                      <Maximize2 size={14} aria-hidden="true" />
                    </span>
                  )}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Names the session a message came from, so it is not read as something typed here. */
function SenderLabel({
  sessionId,
  title,
  onOpenSession,
}: {
  sessionId: string
  title: string | undefined
  onOpenSession?: (id: string) => void
}) {
  const className = 'text-xs text-fg-subtle'
  return (
    <p className="mt-7 text-right">
      {title !== undefined && onOpenSession ? (
        <button
          type="button"
          onClick={() => onOpenSession(sessionId)}
          className={`${className} rounded-sm transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring`}
        >
          From session {title}
        </button>
      ) : (
        <span className={className}>From {title ? `session ${title}` : 'another session'}</span>
      )}
    </p>
  )
}

/** The files that went with a message, as the composer showed them. */
function SentFiles({ paths, spaced }: { paths: string[]; spaced: boolean }) {
  return (
    <span
      role="list"
      aria-label="Attached files"
      className={`flex flex-wrap gap-2 ${spaced ? 'mt-2.5' : ''}`}
    >
      {paths.map((path) => {
        const info = fileKindOf(path)
        return (
          <span
            key={path}
            role="listitem"
            title={path}
            className="flex h-11 min-w-0 max-w-64 items-center gap-2.5 rounded-lg bg-fg/[0.045] pl-1.5 pr-3.5"
          >
            <span
              className={`grid size-8 shrink-0 place-items-center rounded-md ${fileTint(info.kind)}`}
            >
              <FileKindIcon kind={info.kind} size={16} />
            </span>
            <span className="min-w-0 truncate text-[13px] font-medium text-fg">
              {path.split(/[\\/]/).filter(Boolean).at(-1) ?? path}
            </span>
          </span>
        )
      })}
    </span>
  )
}

/**
 * What you asked: a bubble on the right, so it is told apart from the reply at
 * a glance. Copy and edit show on hover beside it. Edit hands the text back via
 * `onEdit`, which fills the composer for an edit-and-resend flow.
 */
export function UserBubble({
  text,
  onEdit,
  labelled = false,
}: {
  text: string
  onEdit?: (text: string) => void
  /** True when a sender label sits directly above, which then carries the gap. */
  labelled?: boolean
}) {
  const [copied, setCopied] = useState(false)
  // A slash command reads as a command, not as a chat message.
  const command = useMemo(() => parseSlashCommand(text), [text])
  // A quote reply shows its quote as a card over the message it answers.
  const sent = useMemo(() => splitFileReferences(text), [text])
  const reply = useMemo(() => splitReplyQuote(sent.body), [sent])
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } catch {
      // clipboard unavailable — affordance stays silent
    }
  }
  const action = `${iconButton} mb-1 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100`
  return (
    <div
      className={`ari-user-message group mb-4 flex items-end justify-end gap-0.5 ${labelled ? 'mt-1.5' : 'mt-7'}`}
    >
      {onEdit ? (
        <button
          type="button"
          onClick={() => onEdit(text)}
          aria-label="Edit message"
          title="Edit and resend"
          className={action}
        >
          <Pencil size={14} />
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? 'Copied' : 'Copy message'}
        className={action}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
      {command ? (
        <CommandChip command={command} />
      ) : (
        <div className="ari-user-bubble ari-chat-copy ml-1 min-w-0 max-w-[76%] whitespace-pre-wrap break-words rounded-[18px] bg-surface-2 px-4 py-2.5 text-fg">
          {reply ? (
            <>
              <blockquote className="mb-1.5 mt-0.5 line-clamp-3 border-s-2 border-accent ps-3 text-[0.9em] text-fg-muted">
                {reply.quote}
              </blockquote>
              {reply.body}
            </>
          ) : (
            sent.body
          )}
          {sent.paths.length > 0 ? (
            <SentFiles paths={sent.paths} spaced={sent.body !== ''} />
          ) : null}
        </div>
      )}
    </div>
  )
}
