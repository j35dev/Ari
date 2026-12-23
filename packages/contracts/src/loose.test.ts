import { describe, expect, it } from 'vitest'
import { isChatProjectId, isLooseSession, LOOSE_PROJECT_ID } from './loose'

describe('loose chats', () => {
  it('recognises a chat folder id', () => {
    expect(isChatProjectId('chat_2026-12-23-k3x9')).toBe(true)
    expect(isLooseSession({ projectId: 'chat_2026-12-23-k3x9' })).toBe(true)
  })

  it('never takes an id that could leave the chats folder', () => {
    for (const id of [
      'chat_..',
      'chat_a/b',
      'chat_a\\b',
      'chat_',
      'chat_-a',
      'CHAT_a',
      `chat_${'a'.repeat(80)}`,
    ])
      expect(isChatProjectId(id)).toBe(false)
  })

  it('does not treat the start-a-chat id, projects or bots as a chat', () => {
    for (const id of [LOOSE_PROJECT_ID, 'proj_1', 'bot_abcdef', 'helm', null, undefined])
      expect(isChatProjectId(id)).toBe(false)
  })
})
