import { describe, expect, it } from 'vitest'
import { commandSchema } from './commands'
import { journalEventSchema } from './events'
import { rpcParams, SEARCH_CONTENT_MAX_RESULTS } from './rpc'
import { settingsSchema, settingsUpdateSchema } from './settings'


describe('contracts', () => {
  it('accepts a reset redemption for a known provider and grant', () => {
    expect(rpcParams['providers.consumeResetCredit'].parse({ kind: 'codex' })).toEqual({
      kind: 'codex',
    })
    expect(
      rpcParams['providers.consumeResetCredit'].parse({ kind: 'claude', creditId: 'grant_a' }),
    ).toEqual({ kind: 'claude', creditId: 'grant_a' })
    expect(() =>
      rpcParams['providers.consumeResetCredit'].parse({ kind: 'codex', creditId: 'Bad Id' }),
    ).toThrow()
  })

  it('validates commands and defaults attachments', () => {
    const cmd = commandSchema.parse({
      type: 'turn.start',
      sessionId: 'sess_1',
      text: 'do it',
    })
    if (cmd.type === 'turn.start') expect(cmd.attachments).toEqual([])
    expect(() => commandSchema.parse({ type: 'turn.start', sessionId: 's', text: '' })).toThrow()
    expect(() => commandSchema.parse({ type: 'turn.start', sessionId: 's', text: '  ' })).toThrow()
  })

  it('accepts image-only turns and validates attachment refs', () => {
    const ref = { id: 'att_1', name: 'shot.png', mimeType: 'image/png', size: 12 }
    const cmd = commandSchema.parse({
      type: 'turn.start',
      sessionId: 's',
      text: '',
      attachments: [ref],
    })
    if (cmd.type !== 'turn.start') throw new Error('wrong command')
    expect(cmd.attachments).toEqual([ref])
    expect(() =>
      commandSchema.parse({
        type: 'turn.start',
        sessionId: 's',
        text: 'hi',
        attachments: [{ ...ref, mimeType: 'text/plain' }],
      }),
    ).toThrow()
    expect(() =>
      commandSchema.parse({
        type: 'turn.start',
        sessionId: 's',
        text: 'hi',
        attachments: [
          ref,
          { ...ref, id: 'a2' },
          { ...ref, id: 'a3' },
          { ...ref, id: 'a4' },
          { ...ref, id: 'a5' },
        ],
      }),
    ).toThrow()
    const queued = commandSchema.parse({ type: 'message.enqueue', sessionId: 's', text: 'later' })
    if (queued.type !== 'message.enqueue') throw new Error('wrong command')
    expect(queued.attachments).toEqual([])
  })

  it('defaults attachments on pre-image journal events', () => {
    const base = { seq: 1, at: 1, sessionId: 'sess_1' }
    const enqueued = journalEventSchema.parse({ ...base, type: 'message.enqueued', text: 'hi' })
    if (enqueued.type !== 'message.enqueued') throw new Error('wrong event')
    expect(enqueued.attachments).toEqual([])
    const dequeued = journalEventSchema.parse({ ...base, type: 'message.dequeued', text: 'hi' })
    if (dequeued.type !== 'message.dequeued') throw new Error('wrong event')
    expect(dequeued.attachments).toEqual([])
  })

  it('validates journal events with seq/at/session base', () => {
    const event = journalEventSchema.parse({
      type: 'turn.settled',
      seq: 3,
      at: Date.now(),
      sessionId: 'sess_1',
      turnId: 'turn_1',
      stopReason: 'completed',
    })
    expect(event.type).toBe('turn.settled')
    expect(() =>
      journalEventSchema.parse({
        type: 'turn.settled',
        seq: -1,
        at: 1,
        sessionId: 's',
        turnId: 't',
        stopReason: 'completed',
      }),
    ).toThrow()
  })

  it('keeps a delegation patch to the keys it was sent', () => {
    // Defaults filled in here would be merged over the stored values, so
    // flipping one switch would reset every other delegation setting.
    expect(settingsUpdateSchema.parse({ delegation: { cascadeStop: false } })).toEqual({
      delegation: { cascadeStop: false },
    })
    expect(settingsUpdateSchema.safeParse({ delegation: { maxDepth: 0 } }).success).toBe(false)
  })

  it('accepts empty and partial settings update patches, rejects bad fields', () => {
    expect(settingsUpdateSchema.parse({})).toEqual({})
    expect(settingsUpdateSchema.parse({ appearance: { themeId: 'nocturne' } })).toEqual({
      appearance: { themeId: 'nocturne' },
    })
    // Patches carry no legacy migration; only settingsSchema rewrites 'comet-glass'.
    expect(settingsUpdateSchema.safeParse({ appearance: { themeId: 'comet-glass' } }).success).toBe(
      false,
    )
    expect(
      settingsUpdateSchema.parse({
        window: { x: 0, y: 0, width: 100, height: 100, maximized: true },
      }).window?.maximized,
    ).toBe(true)
    expect(
      settingsUpdateSchema.safeParse({ permissions: { allowlist: 'git status' } }).success,
    ).toBe(false)
    expect(settingsUpdateSchema.safeParse({ window: { x: 'a' } }).success).toBe(false)
  })

  it.each([undefined, {}, { defaultDriverKind: 'codex' }])(
    'defaults missing session permissions to full access for %j',
    (sessions) => {
      expect(settingsSchema.parse({ version: 1, sessions }).sessions.defaultPermissionMode).toBe(
        'full',
      )
    },
  )

  it.each(['ask', 'allow-edits', 'full'])(
    'preserves a saved permission preference of %s',
    (defaultPermissionMode) => {
      expect(
        settingsSchema.parse({ version: 1, sessions: { defaultPermissionMode } }).sessions
          .defaultPermissionMode,
      ).toBe(defaultPermissionMode)
    },
  )

  it('defaults the settle sound to on when settings predate the section', () => {
    const parsed = settingsSchema.parse({ version: 1 })
    expect(parsed.notifications.settleSound).toBe(true)
    expect(settingsUpdateSchema.parse({ notifications: { settleSound: false } })).toEqual({
      notifications: { settleSound: false },
    })
    expect(settingsUpdateSchema.safeParse({ notifications: { settleSound: 'no' } }).success).toBe(
      false,
    )
  })

  it('drops the retired glass preference from stored settings and patches', () => {
    const parsed = settingsSchema.parse({ version: 1, appearance: { glass: true } })
    expect(parsed.appearance).not.toHaveProperty('glass')
    expect(settingsUpdateSchema.parse({ appearance: { glass: false } })).toEqual({
      appearance: {},
    })
  })

  it('requires a pairing approval to name the confirmation code that was shown', () => {
    const params = {
      invitationId: 'inv_1',
      confirmationCode: '7F3K-2Q9D',
      projectIds: ['proj_1'],
    }
    expect(rpcParams['remote.approve'].parse(params)).toEqual({ ...params, allowTerminal: false })
    // An approval that does not say which device it was for could land on any.
    expect(() =>
      rpcParams['remote.approve'].parse({ invitationId: 'inv_1', projectIds: ['proj_1'] }),
    ).toThrow()
    expect(() => rpcParams['remote.approve'].parse({ ...params, confirmationCode: '' })).toThrow()
  })

  it('validates a paired device grant edit', () => {
    const params = { deviceId: 'dev_1', projectIds: ['proj_1'], allowTerminal: true }
    expect(rpcParams['remote.updateDeviceGrants'].parse(params)).toEqual(params)
    expect(() =>
      rpcParams['remote.updateDeviceGrants'].parse({ ...params, deviceId: '' }),
    ).toThrow()
    expect(() =>
      rpcParams['remote.updateDeviceGrants'].parse({
        deviceId: 'dev_1',
        projectIds: ['proj_1'],
      }),
    ).toThrow()
  })

  it('validates fs.writeTextFile scope params and rejects malformed payloads', () => {
    const params = { projectId: 'proj_1', path: 'src/main.ts', content: 'export {}\n' }
    expect(rpcParams['fs.writeTextFile'].parse(params)).toEqual(params)
    expect(
      rpcParams['fs.writeTextFile'].parse({ sessionId: 'sess_1', path: '.', content: 'hi' }),
    ).toEqual({ sessionId: 'sess_1', path: '.', content: 'hi' })
    expect(() =>
      rpcParams['fs.writeTextFile'].parse({ projectId: 'proj_1', path: '', content: 'hi' }),
    ).toThrow()
    // Absolute paths are never capabilities: scope-relative only.
    expect(() => rpcParams['fs.writeTextFile'].parse({ path: '/a.txt', content: 'hi' })).toThrow()
    // Exactly one scope: neither zero nor both.
    expect(() =>
      rpcParams['fs.writeTextFile'].parse({
        projectId: 'proj_1',
        sessionId: 'sess_1',
        path: 'a.txt',
        content: 'hi',
      }),
    ).toThrow()
    expect(() => rpcParams['fs.writeTextFile'].parse({ path: '/a.txt', content: 7 })).toThrow()
  })

  it('validates git.turnDiff params and rejects unsafe checkpoint components', () => {
    const params = { sessionId: 'sess_1', turnId: 'turn_2' }
    expect(rpcParams['git.turnDiff'].parse(params)).toEqual(params)
    expect(() => rpcParams['git.turnDiff'].parse({ ...params, sessionId: '../escape' })).toThrow()
    expect(() => rpcParams['git.turnDiff'].parse({ ...params, turnId: 'tu..rn' })).toThrow()
    expect(() => rpcParams['git.turnDiff'].parse({ ...params, turnId: '-lead' })).toThrow()
    expect(() => rpcParams['git.turnDiff'].parse({ ...params, sessionId: 'turn.lock' })).toThrow()
    expect(() => rpcParams['git.turnDiff'].parse({ sessionId: 's', turnId: '' })).toThrow()
  })

  it('validates lazy turn diff files with pinned trees and repository-relative paths', () => {
    const params = {
      sessionId: 'sess_1',
      baseOid: 'a'.repeat(40),
      headOid: 'b'.repeat(40),
      path: '[file] with spaces.txt',
    }
    expect(rpcParams['git.turnDiffFile'].parse(params)).toEqual(params)
    for (const path of ['../escape', '/absolute', 'C:\\outside', '.git/config']) {
      expect(() => rpcParams['git.turnDiffFile'].parse({ ...params, path })).toThrow()
      expect(() => rpcParams['git.turnDiffFile'].parse({ ...params, oldPath: path })).toThrow()
    }
    expect(() => rpcParams['git.turnDiffFile'].parse({ ...params, headOid: '--all' })).toThrow()
  })

  it('validates git scopes and rejects absolute working directories', () => {
    expect(rpcParams['git.status'].parse({ projectId: 'proj_1' })).toEqual({ projectId: 'proj_1' })
    expect(rpcParams['git.status'].parse({ sessionId: 'sess_1' })).toEqual({ sessionId: 'sess_1' })
    // No working directory crosses IPC: scopes only.
    expect(() => rpcParams['git.status'].parse({ path: '/repo' })).toThrow()
    expect(() => rpcParams['git.status'].parse({ projectId: 'p', sessionId: 's' })).toThrow()
    expect(() => rpcParams['git.status'].parse({})).toThrow()
  })

  it('validates search.content params and rejects path-based roots', () => {
    expect(rpcParams['search.content'].parse({ projectId: 'proj_1', query: 'needle' })).toEqual({
      projectId: 'proj_1',
      query: 'needle',
    })
    expect(
      rpcParams['search.content'].parse({ sessionId: 'sess_1', query: 'n', maxResults: 5 }),
    ).toEqual({
      sessionId: 'sess_1',
      query: 'n',
      maxResults: 5,
    })
    // No working directory crosses IPC: scopes only.
    expect(() => rpcParams['search.content'].parse({ path: '/proj', query: 'needle' })).toThrow()
    expect(() => rpcParams['search.content'].parse({ projectId: 'proj_1', query: '' })).toThrow()
    expect(() => rpcParams['search.content'].parse({ query: 'no-root' })).toThrow()
    expect(() =>
      rpcParams['search.content'].parse({
        projectId: 'proj_1',
        query: 'n',
        maxResults: SEARCH_CONTENT_MAX_RESULTS + 1,
      }),
    ).toThrow()
  })
})

describe('approval decisions', () => {
  it('defaults offered options to empty for events journalled before they were recorded', () => {
    const parsed = journalEventSchema.parse({
      type: 'approval.requested',
      seq: 1,
      at: 1_000,
      sessionId: 'sess_1',
      approvalId: 'ap_1',
      toolName: 'shell',
      summaryJson: '{}',
    })
    if (parsed.type !== 'approval.requested') throw new Error('unreachable')
    expect(parsed.options).toEqual([])
  })

  it('accepts an approval response that names an exact option', () => {
    const cmd = commandSchema.parse({
      type: 'approval.respond',
      sessionId: 'sess_1',
      approvalId: 'ap_1',
      optionId: 'allow_prefix',
    })
    if (cmd.type !== 'approval.respond') throw new Error('unreachable')
    expect(cmd.optionId).toBe('allow_prefix')
  })
})
