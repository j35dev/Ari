import { describe, expect, it } from 'vitest'
import type { RemoteAttention, RemoteSessionSummary } from '@ari/contracts/remote'
import { ariaDesk, ariaLine, ariaStatus, ariaThread, startedByAria } from './aria'

type Item = RemoteAttention['items'][number]

function session(
  id: string,
  fields: Partial<RemoteSessionSummary> = {},
): RemoteSessionSummary {
  return {
    id,
    projectId: 'proj',
    title: id,
    status: 'idle',
    updatedAt: 1,
    messageCount: 0,
    ...fields,
  }
}
const byAria = { createdBy: { kind: 'session' as const, sessionId: 'aria-chat' } }

function waiting(sessionId: string, kind: 'approval' | 'input'): Item {
  return {
    sessionId,
    projectId: 'proj',
    title: sessionId,
    status: 'waiting-approval',
    updatedAt: 1,
    seq: 1,
    pendingApprovals:
      kind === 'approval'
        ? [{ approvalId: 'a', toolName: 'Bash', summaryJson: '{}', options: [] }]
        : [],
    pendingInputs: kind === 'input' ? [{ inputId: 'i', prompt: 'Which?', choicesJson: null }] : [],
    error: null,
  }
}

describe('Aria on the phone', () => {
  it('names only top-level sessions another session started as hers', () => {
    expect(startedByAria(session('a', byAria))).toBe(true)
    expect(startedByAria(session('b'))).toBe(false)
    expect(startedByAria(session('c', { ...byAria, parentSessionId: 'a' }))).toBe(false)
  })

  it('finds her newest live chat and ignores an archived one', () => {
    const chats = [
      session('old', { projectId: 'helm', updatedAt: 1 }),
      session('new', { projectId: 'helm', updatedAt: 5 }),
      session('gone', { projectId: 'helm', updatedAt: 9, archived: true }),
      session('work', { updatedAt: 99 }),
    ]
    expect(ariaThread(chats)?.id).toBe('new')
    expect(ariaThread([session('work')])).toBeNull()
  })

  it('puts what she leads on a desk, the sessions waiting on the user first', () => {
    const sessions = [
      session('lead', { ...byAria, updatedAt: 5 }),
      session('worker', { parentSessionId: 'lead', status: 'running', updatedAt: 6 }),
      session('blocked', { ...byAria, updatedAt: 4 }),
      session('broke', { ...byAria, status: 'error', updatedAt: 3 }),
      session('mine', { updatedAt: 9 }),
      session('archived', { ...byAria, archived: true }),
    ]
    const desk = ariaDesk(sessions, [waiting('blocked', 'approval')])
    expect(desk.needsYou.map((item) => item.session.id)).toEqual(['blocked'])
    expect(desk.needsYou[0]?.detail).toBe('Waiting for your approval')
    expect(desk.working.map((item) => item.session.id)).toEqual(['worker'])
    expect(desk.recent.map((item) => [item.session.id, item.state])).toEqual([
      ['lead', 'idle'],
      ['broke', 'failed'],
    ])
  })

  it('does not call a dead turn work in progress', () => {
    const desk = ariaDesk([session('stuck', { ...byAria, status: 'running', live: false })], [])
    expect(desk.working).toEqual([])
    expect(desk.recent.map((item) => item.session.id)).toEqual(['stuck'])
  })

  it('summarises her state for the home row', () => {
    const chat = session('aria-chat', { projectId: 'helm' })
    const led = [session('lead', { ...byAria, status: 'running' })]
    expect(ariaStatus(chat, led, [])).toEqual({ state: 'working', attention: 0, working: 1 })
    expect(ariaLine(ariaStatus(chat, led, []))).toBe('1 session running')
    const asking = ariaStatus(chat, led, [waiting('aria-chat', 'input'), waiting('lead', 'approval')])
    expect(asking).toMatchObject({ state: 'attention', attention: 2 })
    expect(ariaLine(asking)).toBe('2 things need you')
    expect(ariaStatus({ ...chat, status: 'running' }, [], []).state).toBe('thinking')
    expect(ariaLine(ariaStatus(null, [], []))).toBe('Ask about anything across your projects')
  })
})
