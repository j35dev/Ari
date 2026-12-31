import { useCallback, useEffect, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import type { AttachmentRef, QueuedMessage } from '@ari/contracts/attachments'
import type { JournalEvent } from '@ari/contracts/events'
import type { Message } from '@ari/contracts/message'
import type { SessionEventFrame } from '@ari/contracts/rpc'
import { rpc } from '../../../lib/rpc'
import type { ApprovalAnswer } from '../../approvals/ApprovalCard'
import { historyJournal } from '../../session/history-journal'
import { stageImages } from '../../composer/stage-images'
import {
  transcriptStore,
  useTranscriptMessages,
  type TranscriptStore,
} from '../../session/transcript-store'
import type { ChatSpawn, ChatTurn } from './chat-items'

type Controls = ReturnType<ReturnType<typeof historyJournal>['controls']>['model']
export type PendingApproval = Controls['pendingApprovals'][number]
export type PendingQuestion = Controls['pendingInputs'][number]

export interface BotSession {
  messages: Message[]
  /** The journal has been read once; before that the thread is still loading. */
  ready: boolean
  running: boolean
  turns: ReadonlyMap<string, ChatTurn>
  spawns: readonly ChatSpawn[]
  /** The newest messages are here and older ones are on their way. */
  earlierPending: boolean
  /** Messages the user sent that the bot has not read yet. */
  pending: readonly QueuedMessage[]
  approvals: PendingApproval[]
  question: PendingQuestion | null
  /** The last thing that went wrong: an unreadable chat or a rejected action. */
  error: string | null
  /** Sends a message, staging any images first. Resolves false when it was not sent. */
  send: (text: string, images?: File[]) => Promise<boolean>
  /** Sends a message again that the bot never read. */
  sendPending: (message: QueuedMessage) => void
  /** Takes back a message the bot has not read; false when it already has. */
  removePending: (message: QueuedMessage) => Promise<boolean>
  stop: () => void
  respondApproval: (approvalId: string, answer: ApprovalAnswer) => void
  answer: (value: string) => void
  /** Starts the provider's conversation over from Ari's own history. */
  startFresh: () => void
  /** It was started over, and nothing has been sent since. */
  startedFresh: boolean
}

interface Live {
  startedFresh: boolean
  running: boolean
  turns: Map<string, ChatTurn>
  spawns: ChatSpawn[]
  earlierPending: boolean
  pending: QueuedMessage[]
  approvals: PendingApproval[]
  question: PendingQuestion | null
}

const EMPTY: Live = {
  startedFresh: false,
  running: false,
  turns: new Map(),
  spawns: [],
  earlierPending: false,
  pending: [],
  approvals: [],
  question: null,
}

/**
 * What a chat showed when it was last left, kept as long as its transcript is.
 * Only history: whether something runs or waits is always read again.
 */
const lastShown = new WeakMap<TranscriptStore, Live>()

function failure(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback
}

/**
 * A bot's chat is an ordinary session. This reads its journal the way the
 * session view does (a replay, then live events, deduplicated by sequence) but
 * keeps only what a conversation needs: the messages, whether a turn is
 * running, how long each turn took, the sessions the bot started, and what it
 * is waiting on.
 */
export function useBotSession(sessionId: string): BotSession {
  const store = useMemo(() => transcriptStore(sessionId), [sessionId])
  const messages = useTranscriptMessages(store)
  const [live, setLive] = useState<Live>(() => lastShown.get(store) ?? EMPTY)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const history = historyJournal(store)
    history.begin()
    setLive(lastShown.get(store) ?? EMPTY)
    setReady(false)
    setError(null)

    const applied = new Set<number>()
    const buffered: JournalEvent[] = []
    const turns = new Map<string, ChatTurn>()
    const spawns: ChatSpawn[] = []
    let replayDone = false
    let snapshotSeq = 0
    let earlierPending = false
    let running = false
    let startedFresh = false
    let frame: number | null = null

    const sync = (): void => {
      const { model } = history.controls()
      setLive({
        startedFresh,
        running,
        turns: new Map(turns),
        spawns: [...spawns],
        earlierPending,
        // Only what the user typed: a routine or another session waiting is not theirs.
        pending: [...(model.unsentMessages ?? []), ...model.queuedMessages].filter(
          (message) => message.origin === undefined || message.origin.kind === 'human',
        ),
        approvals: running ? model.pendingApprovals : [],
        question: running ? (model.pendingInputs.at(-1) ?? null) : null,
      })
    }

    /** Returns true when the event changes more than the message list. */
    const ingest = (raw: JournalEvent, anchor?: string | null): boolean => {
      if (!raw || raw.sessionId !== sessionId) return false
      if (typeof raw.seq === 'number') {
        if (applied.has(raw.seq)) return false
        applied.add(raw.seq)
      }
      const event = history.add(raw)
      switch (event.type) {
        case 'assistant.parts.appended':
          return false
        case 'turn.started':
          turns.set(event.turnId, { startedAt: event.at, endedAt: null, startedLive: replayDone })
          if (replayDone) running = true
          startedFresh = false
          break
        case 'session.provider.switched':
          startedFresh = event.reason === 'restarted'
          break
        case 'turn.settled': {
          const turn = turns.get(event.turnId)
          turns.set(event.turnId, {
            startedAt: turn?.startedAt ?? event.at,
            endedAt: event.at,
            startedLive: turn?.startedLive ?? false,
            ...(event.stopReason === 'error' ? { error: event.errorMessage ?? 'Stopped' } : {}),
            ...(event.stopReason === 'interrupted' ? { interrupted: true } : {}),
          })
          if (replayDone) running = false
          break
        }
        case 'child.session.spawned':
          if (!spawns.some((spawn) => spawn.sessionId === event.childSessionId))
            spawns.push({
              sessionId: event.childSessionId,
              title: event.title,
              at: event.at,
              afterMessageId:
                anchor === undefined
                  ? (history.lastPart?.messageId ?? null)
                  : anchor === null
                    ? null
                    : ((JSON.parse(anchor) as { messageId?: string }).messageId ?? null),
            })
          break
      }
      return true
    }

    const publish = (): void => {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      history.publish()
    }

    const wanted = { sessionId, newestFirst: true }
    const unsubscribe = rpc.subscribe('session.events', wanted, (payload) => {
      if (cancelled) return
      const packet = payload as SessionEventFrame
      if (packet.sessionId !== sessionId) return
      if (packet.replayDone === true) {
        if (replayDone) return
        replayDone = true
        for (const event of buffered.splice(0).sort((a, b) => a.seq - b.seq)) ingest(event)
        history.finish(packet.replayOutcome !== 'incomplete')
        // Journaled turn starts are history; only the runtime says one is live.
        running =
          packet.liveTurnId !== undefined
            ? packet.liveTurnId !== null
            : history.controls().model.activeTurnId !== null
        if (packet.replayOutcome === 'incomplete') setError('Some of this chat could not be read.')
        // One pass: the messages and their turns would otherwise draw the chat twice.
        flushSync(() => {
          publish()
          sync()
          setReady(true)
        })
        return
      }
      if (packet.snapshot) {
        snapshotSeq = packet.snapshot.seq
        const shown = history.seed(
          snapshotSeq,
          packet.snapshot.messages.map((json) => JSON.parse(json) as Message),
          packet.earlierFollows,
        )
        earlierPending = packet.earlierFollows === true && !shown
        for (const row of packet.snapshot.controls)
          ingest(JSON.parse(row.json) as JournalEvent, row.anchor)
        // The end of the replay is right behind it, and shows it.
        return
      }
      if (packet.earlierSaved) {
        earlierPending = false
        history.prepend([
          {
            seq: snapshotSeq,
            messages: packet.earlierSaved.map((json) => JSON.parse(json) as Message),
          },
        ])
        flushSync(() => {
          publish()
          sync()
        })
        return
      }
      if (packet.replay === true) {
        for (const event of (packet.events ?? []) as JournalEvent[]) ingest(event)
        publish()
        return
      }
      const event = packet.event as JournalEvent | undefined
      if (!event || event.sessionId !== sessionId) return
      if (!replayDone) {
        buffered.push(event)
        return
      }
      const control = ingest(event)
      if (event.type === 'assistant.parts.appended') {
        // Streamed text paints at most once a frame.
        frame ??= requestAnimationFrame(() => {
          frame = null
          history.publish()
        })
      } else publish()
      if (control) sync()
    })

    return () => {
      cancelled = true
      if (replayDone)
        lastShown.set(store, {
          ...EMPTY,
          turns: new Map([...turns].map(([id, turn]) => [id, { ...turn, startedLive: false }])),
          spawns: [...spawns],
          earlierPending,
        })
      if (frame !== null) cancelAnimationFrame(frame)
      unsubscribe()
    }
  }, [sessionId, store])

  const dispatch = useCallback(async (command: unknown, fallback: string): Promise<boolean> => {
    try {
      const result = await rpc.invoke('command.dispatch', { command })
      if (!result.accepted) {
        setError(result.reason ?? fallback)
        return false
      }
      setError(null)
      return true
    } catch (reason) {
      setError(failure(reason, fallback))
      return false
    }
  }, [])

  const send = useCallback(
    async (text: string, images: File[] = []): Promise<boolean> => {
      let attachments: AttachmentRef[] = []
      if (images.length > 0) {
        try {
          attachments = await stageImages(images)
        } catch (reason) {
          setError(failure(reason, 'Could not attach the images.'))
          return false
        }
      }
      return dispatch(
        { type: 'message.enqueue', sessionId, text, attachments },
        'Could not send the message.',
      )
    },
    [dispatch, sessionId],
  )

  const pendingAction = useCallback(
    (type: 'message.steer' | 'message.dequeue', { id, text, attachments }: QueuedMessage) =>
      dispatch(
        { type, sessionId, ...(id ? { messageId: id } : {}), text, attachments },
        type === 'message.steer' ? 'Could not send the message.' : 'Could not take it back.',
      ),
    [dispatch, sessionId],
  )
  const sendPending = useCallback(
    (message: QueuedMessage) => void pendingAction('message.steer', message),
    [pendingAction],
  )
  const removePending = useCallback(
    (message: QueuedMessage) => pendingAction('message.dequeue', message),
    [pendingAction],
  )

  const stop = useCallback(() => {
    void dispatch({ type: 'turn.interrupt', sessionId }, 'Could not stop the bot.')
  }, [dispatch, sessionId])

  const startFresh = useCallback(() => {
    void dispatch(
      { type: 'session.provider.restart', sessionId },
      'Could not start a fresh conversation.',
    )
  }, [dispatch, sessionId])

  const respondApproval = useCallback(
    (approvalId: string, answer: ApprovalAnswer) => {
      void dispatch(
        { type: 'approval.respond', sessionId, approvalId, ...answer },
        'Could not send the approval.',
      )
    },
    [dispatch, sessionId],
  )

  const question = live.question
  const answer = useCallback(
    (value: string) => {
      if (question === null) return
      // The card leaves at once; a rejected answer brings it back.
      setLive((current) => ({ ...current, question: null }))
      void dispatch(
        { type: 'input.respond', sessionId, inputId: question.inputId, value },
        'Could not send the answer.',
      ).then((accepted) => {
        if (!accepted)
          setLive((current) => ({ ...current, question: current.question ?? question }))
      })
    },
    [dispatch, question, sessionId],
  )

  return {
    messages,
    ready,
    running: live.running,
    turns: live.turns,
    spawns: live.spawns,
    earlierPending: live.earlierPending,
    pending: live.pending,
    approvals: live.approvals,
    question,
    error,
    send,
    sendPending,
    removePending,
    stop,
    respondApproval,
    answer,
    startFresh,
    startedFresh: live.startedFresh,
  }
}
