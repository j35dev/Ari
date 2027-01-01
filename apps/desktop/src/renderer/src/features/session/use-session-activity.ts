import { useCallback, useEffect, useRef, useState } from 'react'
import type { RunningSession, SessionEventFrame } from '@ari/contracts/rpc'
import { rpc } from '../../lib/rpc'
import { createSessionClient, parseSessionViewKey } from './session-client'
import { reduceSessionAttention } from './session-attention'
import {
  ACTIVE_SETTLE_LINGER_MS,
  reduceSessionActivity,
  type ActivityEvent,
  type SessionActivity,
} from './session-activity'

type EarlyFrame = Pick<SessionEventFrame, 'sessionId' | 'event' | 'betweenTurns'>

/** A session that already ran, as the live events that would have led there. */
function framesOf(session: RunningSession): EarlyFrame[] {
  const events: (ActivityEvent & { approvalId?: string; inputId?: string })[] = [
    ...session.queued.map((id) => ({ type: 'message.enqueued', id })),
    ...(session.turn ? [{ type: 'turn.started', at: session.turn.startedAt ?? Date.now() }] : []),
    ...session.subagents.map(({ taskId, startedAt: at }) => ({
      type: 'background.task.updated',
      kind: 'subagent',
      status: 'running',
      taskId,
      at,
    })),
    ...session.inputs.map((inputId) => ({ type: 'input.requested', inputId })),
    ...session.approvals.map((approvalId) => ({ type: 'approval.requested', approvalId })),
  ]
  const { sessionId } = session
  return [
    ...events.map((event) => ({ sessionId, event })),
    ...(session.betweenTurns ? [{ sessionId, betweenTurns: true }] : []),
  ]
}

/**
 * Live overlay of which sidebar sessions are working, paused on the user,
 * or just settled. Follows the global `session.events` feed (no journal
 * replay — a reload never resurrects a dead turn), from what `session.running`
 * says went on already when the window opened.
 *
 * Settled badges stick: a session the user cannot see keeps its done/error mark
 * until they visit it (`acknowledge`) or start a new turn there. Every session
 * *on screen* counts as seen — with split panes that is up to six of them — so
 * each visible settle fades after `ACTIVE_SETTLE_LINGER_MS`, because its user
 * watched the lock-in play. The store is one small entry per live session, plus
 * a fade timer for each on-screen settle.
 */
export function useSessionActivity(
  visibleSessionIds: readonly string[],
  scopedSessionKeys: readonly string[] = [],
): {
  activityOf: (sessionId: string) => SessionActivity | undefined
  attentionCountOf: (sessionId: string) => number
  acknowledge: (sessionId: string) => void
  forget: (sessionId: string) => void
} {
  const [byId, setById] = useState<ReadonlyMap<string, SessionActivity>>(() => new Map())
  const byIdRef = useRef(byId)
  const [attention, setAttention] = useState<ReadonlyMap<string, ReadonlySet<string>>>(
    () => new Map(),
  )
  const attentionRef = useRef(attention)
  attentionRef.current = attention
  byIdRef.current = byId
  /** Keep the turn's own phase separate from the work that outlives it. */
  const ownActivityRef = useRef(new Map<string, SessionActivity>())
  const nativeAgentsRef = useRef(
    new Map<string, { running: Map<string, number>; failed: boolean }>(),
  )
  /** Sessions whose agent works on its own between turns, and since when. */
  const betweenTurnsRef = useRef(new Map<string, number>())
  const visibleRef = useRef<ReadonlySet<string>>(new Set())
  visibleRef.current = new Set(visibleSessionIds)
  /** Live frames since the window asked what already ran; null once it knows. A deleted chat holds none. */
  const earlyRef = useRef<Map<string, EarlyFrame[] | 'deleted'> | null>(null)
  /** One fade timer per visible session, so two panes settling together both play out. */
  const fadeTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())

  const clearFade = useCallback((sessionId: string): void => {
    const timer = fadeTimersRef.current.get(sessionId)
    if (timer === undefined) return
    clearTimeout(timer)
    fadeTimersRef.current.delete(sessionId)
  }, [])

  const remove = useCallback(
    (sessionId: string, keepAgents = false): void => {
      clearFade(sessionId)
      if (attentionRef.current.has(sessionId)) {
        const next = new Map(attentionRef.current)
        next.delete(sessionId)
        attentionRef.current = next
        setAttention(next)
      }
      ownActivityRef.current.delete(sessionId)
      // A seen badge goes, but subagents still running are still tracked.
      if (!keepAgents) {
        nativeAgentsRef.current.delete(sessionId)
        betweenTurnsRef.current.delete(sessionId)
      }
      if (!byIdRef.current.has(sessionId)) return
      const next = new Map(byIdRef.current)
      next.delete(sessionId)
      byIdRef.current = next
      setById(next)
    },
    [clearFade],
  )

  /** Visiting a session clears its settled badge; live phases are untouched. */
  const acknowledge = useCallback(
    (sessionId: string): void => {
      const current = byIdRef.current.get(sessionId)
      if (current?.phase !== 'done' && current?.phase !== 'error') return
      if (current.queued) {
        clearFade(sessionId)
        const next = new Map(byIdRef.current)
        const queued: SessionActivity = {
          phase: 'queued',
          startedAt: null,
          queued: current.queued,
        }
        next.set(sessionId, queued)
        ownActivityRef.current.set(sessionId, queued)
        byIdRef.current = next
        setById(next)
        return
      }
      remove(sessionId, true)
    },
    [clearFade, remove],
  )

  /** Dropping a session (delete) clears whatever mark it held. */
  const forget = useCallback(
    (sessionId: string): void => {
      earlyRef.current?.set(sessionId, 'deleted')
      remove(sessionId)
    },
    [remove],
  )

  const consumeRef = useRef<(payload: unknown) => void>(() => undefined)
  useEffect(() => {
    const onFrame = (payload: unknown) => {
      const frame = payload as Partial<SessionEventFrame> | null
      if (frame?.replay === true || frame?.replayDone === true) return
      const sessionId = frame?.sessionId
      if (sessionId === undefined) return
      const now = Date.now()
      if (typeof frame?.betweenTurns === 'boolean') {
        const between = betweenTurnsRef.current
        if (between.has(sessionId) === frame.betweenTurns) return
        if (frame.betweenTurns) between.set(sessionId, now)
        else {
          between.delete(sessionId)
          const own = ownActivityRef.current.get(sessionId)
          // It reported back: news, unless a turn or a question still holds the row.
          if (own?.phase !== 'working' && own?.phase !== 'paused' && own?.phase !== 'queued')
            ownActivityRef.current.set(sessionId, {
              phase: 'done',
              startedAt: null,
              settledAt: now,
            })
        }
        show(sessionId)
        return
      }
      const event = frame?.event as ActivityEvent | undefined
      if (event?.type === undefined) return

      const pending = attentionRef.current.get(sessionId) ?? new Set<string>()
      const requests = reduceSessionAttention(pending, event)
      if (requests !== pending) {
        const next = new Map(attentionRef.current)
        if (requests.size > 0) next.set(sessionId, requests)
        else next.delete(sessionId)
        attentionRef.current = next
        setAttention(next)
      }

      const prevOwn = ownActivityRef.current.get(sessionId)
      let nextOwn = reduceSessionActivity(prevOwn, event, now)
      let agents = nativeAgentsRef.current.get(sessionId)
      let nativeChanged = false
      if (event.type === 'background.task.updated' && event.kind === 'subagent' && event.taskId) {
        if (event.status === 'running') {
          agents ??= { running: new Map(), failed: false }
          nativeAgentsRef.current.set(sessionId, agents)
          if (!agents.running.has(event.taskId)) {
            agents.running.set(event.taskId, event.at ?? now)
            nativeChanged = true
          }
        } else if (
          ['completed', 'failed', 'stopped'].includes(event.status ?? '') &&
          agents?.running.delete(event.taskId)
        ) {
          nativeChanged = true
          agents.failed ||= event.status === 'failed'
          if (agents.running.size === 0) {
            if (
              nextOwn?.phase !== 'working' &&
              nextOwn?.phase !== 'paused' &&
              event.status !== 'stopped'
            ) {
              nextOwn = {
                phase: agents.failed ? 'error' : 'done',
                startedAt: null,
                settledAt: event.at ?? now,
              }
            }
            nativeAgentsRef.current.delete(sessionId)
          }
        }
      }
      if (requests.size > 0 && nextOwn?.phase !== 'paused') {
        nextOwn = {
          phase: 'paused',
          startedAt: nextOwn?.startedAt ?? null,
          pauseReason: [...requests].some((key) => key.startsWith('approval:'))
            ? 'approval'
            : 'input',
        }
      }
      if (nextOwn === prevOwn && !nativeChanged) return
      if (nextOwn) ownActivityRef.current.set(sessionId, nextOwn)
      else ownActivityRef.current.delete(sessionId)
      show(sessionId)
    }
    /**
     * Puts a session's state on its row. A reply can end while its sub-agents,
     * or the agent itself, work on: the row then still says working, and their
     * finish marks it, so results that land unseen are not missed. Shells do
     * not count: a dev server left running is not work in progress.
     */
    const show = (sessionId: string): void => {
      const own = ownActivityRef.current.get(sessionId)
      const since = [
        ...(nativeAgentsRef.current.get(sessionId)?.running.values() ?? []),
        ...(betweenTurnsRef.current.has(sessionId)
          ? [betweenTurnsRef.current.get(sessionId)!]
          : []),
      ]
      const nextActivity: SessionActivity | undefined =
        since.length === 0 || own?.phase === 'working' || own?.phase === 'paused'
          ? own
          : {
              phase: 'working',
              startedAt: Math.min(...since),
              ...(own?.queued ? { queued: own.queued } : {}),
            }

      const next = new Map(byIdRef.current)
      if (nextActivity === undefined) next.delete(sessionId)
      else next.set(sessionId, nextActivity)
      byIdRef.current = next
      setById(next)

      if (nextActivity?.phase === 'done' || nextActivity?.phase === 'error') {
        // Seen settle: play the lock-in, then fade. Unseen settle: stick
        // until the user visits the session or starts a new turn there.
        if (visibleRef.current.has(sessionId)) {
          clearFade(sessionId)
          fadeTimersRef.current.set(
            sessionId,
            setTimeout(() => {
              fadeTimersRef.current.delete(sessionId)
              acknowledge(sessionId)
            }, ACTIVE_SETTLE_LINGER_MS),
          )
        }
      } else {
        // A new turn superseded the fading settle — stop the fade.
        clearFade(sessionId)
      }
    }
    consumeRef.current = onFrame
    const early = new Map<string, EarlyFrame[] | 'deleted'>()
    earlyRef.current = early
    const unsubscribe = rpc.subscribe('session.events', {}, (payload) => {
      onFrame(payload)
      const frame = payload as EarlyFrame
      if (earlyRef.current !== early) return
      const frames = early.get(frame.sessionId)
      if (frames === undefined) early.set(frame.sessionId, [frame])
      else if (frames !== 'deleted') frames.push(frame)
    })
    // Asked after subscribing, so nothing falls between the two. What came live
    // meanwhile is newer than the answer and goes on top of it.
    void Promise.resolve(rpc.invoke('session.running'))
      .catch(() => [])
      .then((sessions) => {
        if (earlyRef.current !== early) return
        earlyRef.current = null
        for (const session of sessions ?? []) {
          const frames = early.get(session.sessionId) ?? []
          if (frames === 'deleted') continue
          remove(session.sessionId)
          for (const frame of framesOf(session)) onFrame(frame)
          for (const frame of frames)
            if (((frame.event as { seq?: number } | undefined)?.seq ?? Infinity) > session.lastSeq)
              onFrame(frame)
        }
      })

    return () => {
      earlyRef.current = null
      unsubscribe()
      for (const timer of fadeTimersRef.current.values()) clearTimeout(timer)
      fadeTimersRef.current.clear()
    }
  }, [acknowledge, clearFade, remove])

  const remoteKeys = scopedSessionKeys
    .filter((key) => parseSessionViewKey(key)?.kind === 'remote')
    .sort()
    .join('\n')
  useEffect(() => {
    const stops = remoteKeys
      .split('\n')
      .filter(Boolean)
      .map((key) => {
        const scope = parseSessionViewKey(key)
        if (scope?.kind !== 'remote') return () => undefined
        const client = createSessionClient(scope)
        // Only what happens from now on counts here, so the computer need not send the past.
        const params = { sessionId: scope.sessionId, replay: false }
        return client.subscribe('session.events', params, (payload) => {
          const frame = payload as SessionEventFrame
          consumeRef.current({ ...frame, sessionId: key })
        })
      })
    return () => {
      for (const stop of stops) stop()
    }
  }, [remoteKeys])

  // Changes identity only when some session's activity does, so memoized
  // consumers (the transcript's delegation cards) skip unrelated renders.
  const activityOf = useCallback((sessionId: string) => byId.get(sessionId), [byId])
  const attentionCountOf = useCallback(
    (sessionId: string) => attention.get(sessionId)?.size ?? 0,
    [attention],
  )

  return {
    activityOf,
    attentionCountOf,
    acknowledge,
    forget,
  }
}
