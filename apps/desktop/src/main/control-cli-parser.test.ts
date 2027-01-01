// @vitest-environment node
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cli = createRequire(import.meta.url)('../../resources/cli/ari.cjs') as {
  parse(argv: string[]): { method: string; params: Record<string, unknown> }
}

it('resolves quoted screenshot paths from the shell cwd and only posts to the calling chat', () => {
  expect(
    cli.parse(['image', 'show', 'screenshots/desktop view.png', 'mobile.webp', '--key', 'shots']),
  ).toMatchObject({
    method: 'image.show',
    params: {
      paths: [resolve('screenshots/desktop view.png'), resolve('mobile.webp')],
      idempotencyKey: 'shots',
    },
  })
  expect(() => cli.parse(['image', 'show'])).toThrow(/up to 4 files/)
  expect(() => cli.parse(['image', 'show', 'shot.png', '--session', 'other'])).toThrow(
    /Unsupported/,
  )
})

it('parses theme library commands and refuses misplaced options', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ari-theme-cli-'))
  try {
    const file = join(dir, 'theme.json')
    await writeFile(file, '\uFEFF' + JSON.stringify({ version: 1, id: 'custom:test' }))
    expect(
      cli.parse(['theme', 'install', '--file', file, '--preview', '--key', 'theme-one']),
    ).toMatchObject({
      method: 'theme.install',
      params: {
        theme: { id: 'custom:test' },
        preview: true,
        idempotencyKey: 'theme-one',
      },
    })
    expect(cli.parse(['theme', 'validate', '--file', file, '--assets', 'art'])).toMatchObject({
      method: 'theme.validate',
      params: { assetsDir: resolve('art') },
    })
    expect(cli.parse(['theme', 'screenshot', '--out', 'shot.png'])).toMatchObject({
      method: 'theme.screenshot',
      params: { out: join(tmpdir(), 'ari-theme-screenshots', 'shot.png') },
    })
    expect(() => cli.parse(['theme', 'screenshot', '--file', file])).toThrow(/Unsupported/)
    expect(cli.parse(['theme', 'schema', '--json'])).toMatchObject({
      method: 'theme.schema',
      params: {},
    })
    expect(cli.parse(['theme', 'preview', 'custom:test', '--key', 'preview-one'])).toMatchObject({
      method: 'theme.preview',
      params: { id: 'custom:test', idempotencyKey: 'preview-one' },
    })
    expect(() => cli.parse(['theme', 'list', '--file', file])).toThrow(/Unsupported/)
    expect(() => cli.parse(['theme', 'install'])).toThrow(/--file/)
    expect(() => cli.parse(['theme', 'remove', 'custom:test', 'extra'])).toThrow(/exactly one/)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('parses widget commands and refuses misplaced options', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ari-widget-cli-'))
  try {
    const file = join(dir, 'widget.json')
    await writeFile(file, JSON.stringify({ id: 'widget:test' }))
    expect(cli.parse(['widget', 'install', '--file', file, '--key', 'widget-one'])).toMatchObject({
      method: 'widget.install',
      params: { widget: { id: 'widget:test' }, idempotencyKey: 'widget-one' },
    })
    expect(cli.parse(['widget', 'validate', '--file', file])).toMatchObject({
      method: 'widget.validate',
      params: { widget: { id: 'widget:test' } },
    })
    expect(cli.parse(['widget', 'list', '--json'])).toMatchObject({
      method: 'widget.list',
      params: {},
    })
    expect(cli.parse(['widget', 'remove', 'widget:test', '--key', 'gone'])).toMatchObject({
      method: 'widget.remove',
      params: { id: 'widget:test', idempotencyKey: 'gone' },
    })
    expect(() => cli.parse(['widget', 'install'])).toThrow(/--file/)
    expect(() => cli.parse(['widget', 'list', '--file', file])).toThrow(/Unsupported/)
    expect(() => cli.parse(['widget', 'remove'])).toThrow(/exactly one/)
    expect(() => cli.parse(['widget', 'preview', 'widget:test'])).toThrow(/Use ari widget/)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('passes explicit root worktree selection through project session spawn', () => {
  expect(
    cli.parse([
      'session',
      'spawn',
      '--project',
      'project',
      '--title',
      'Parallel',
      '--workspace',
      'isolated',
    ]),
  ).toMatchObject({
    method: 'session.spawn',
    params: { projectId: 'project', workspaceMode: 'isolated' },
  })
})

it.each([
  [
    'session',
    'spawn',
    '--title',
    'Search',
    '--project',
    'project',
    '--agent',
    'codex',
    '--model',
    'sol',
    '--effort',
    'auto',
    '--permission',
    'full',
  ],
  [
    'project',
    'ask',
    'project',
    'Implement search',
    '--agent',
    'codex',
    '--model',
    'sol',
    '--effort',
    'xhigh',
    '--permission',
    'ask',
  ],
])('passes launch reasoning and explicit choices through the CLI: %j', (...argv) => {
  const parsed = cli.parse(argv)
  expect(parsed.params.driverKind).toBe('codex')
  expect(parsed.params.modelId).toBe('sol')
  expect(parsed.params.effort).toBe(argv.includes('xhigh') ? 'xhigh' : 'auto')
  if (argv.includes('--permission')) expect(parsed.params.permissionMode).toBe(argv.at(-1))
})

it('reads whole selected turns up to the existing message cap, with explicit tails taking precedence', () => {
  expect(cli.parse(['session', 'read', 'worker', '--turns', '1'])).toMatchObject({
    method: 'session.read',
    params: { targetSessionId: 'worker', tailTurns: 1, tailMessages: 200 },
  })
  expect(cli.parse(['session', 'read', 'worker', '--turns', '1', '--tail', '3']).params).toEqual({
    targetSessionId: 'worker',
    tailTurns: 1,
    tailMessages: 3,
  })
  expect(cli.parse(['session', 'read', 'worker']).params).toEqual({ targetSessionId: 'worker' })
})

it('parses only the compact explicit navigation commands and preserves their keys', () => {
  for (const [args, target] of [
    [['session', 'exact'], { view: 'session', sessionId: 'exact' }],
    [['aria'], { view: 'aria' }],
    [['settings'], { view: 'settings' }],
    [['changes', '--project', 'p'], { view: 'changes', projectId: 'p' }],
    [['changes', '--session', 's'], { view: 'changes', sessionId: 's' }],
  ] as const)
    expect(cli.parse(['app', 'open', ...args, '--key', 'stable'])).toMatchObject({
      method: 'app.open',
      params: { ...target, idempotencyKey: 'stable' },
    })
  for (const args of [
    ['session'],
    ['session', 's', 'extra'],
    ['changes'],
    ['changes', '--project', 'p', '--session', 's'],
    ['settings', '--project', 'p'],
    ['aria', 'old'],
    ['settings', '--model', 'm'],
    ['url', 'https://example.com'],
  ])
    expect(() => cli.parse(['app', 'open', ...args])).toThrow()
})

it('parses project creation with an optional absolute folder and retry key', () => {
  expect(
    cli.parse(['project', 'create', '--name', 'Garden planner', '--key', 'garden']),
  ).toMatchObject({
    method: 'projects.create',
    params: { name: 'Garden planner', idempotencyKey: 'garden' },
  })
  expect(
    cli.parse([
      'project',
      'create',
      '--name',
      'Garden',
      '--path',
      'D:\\Projects\\garden',
      '--key',
      'adopt',
    ]).params,
  ).toEqual({
    name: 'Garden',
    path: 'D:\\Projects\\garden',
    idempotencyKey: 'adopt',
  })
  expect(() => cli.parse(['project', 'create'])).toThrow('needs --name')
  expect(() => cli.parse(['project', 'create', '--name', '  '])).toThrow('needs --name')
  expect(() => cli.parse(['project', 'create', 'folder', '--name', 'Garden'])).toThrow('Use --path')
})

it('passes a follow-up effort override without changing coordination messages', () => {
  expect(
    cli.parse(['session', 'prompt', 'worker', 'Investigate regression', '--effort', 'auto']).params,
  ).toMatchObject({ effort: 'auto', text: 'Investigate regression' })
  expect(cli.parse(['session', 'message', 'worker', 'Use the cache']).params).not.toHaveProperty(
    'effort',
  )
})

it('exposes recipient inbox acknowledgement and sender delivery inspection with exact identities', () => {
  expect(cli.parse(['session', 'inbox', '--include-consumed']).params).toEqual({
    includeConsumed: true,
  })
  expect(cli.parse(['session', 'ack', 'message-a', 'message-b', '--key', 'ack']).params).toEqual({
    messageIds: ['message-a', 'message-b'],
    idempotencyKey: 'ack',
  })
  expect(cli.parse(['session', 'delivery', 'recipient', 'message-a'])).toMatchObject({
    method: 'session.delivery',
    params: { targetSessionId: 'recipient', messageId: 'message-a' },
  })
  expect(cli.parse(['parent', 'message', 'Which file?', '--key', 'question'])).toMatchObject({
    method: 'session.message',
    params: { targetSessionId: 'parent', text: 'Which file?', idempotencyKey: 'question' },
  })
})

it('keeps read-only routine list parameters free of mutation keys', () => {
  expect(cli.parse(['task', 'routine.list']).params).toEqual({ sessionId: 'self' })
})

it('preserves multiline file input for assignment and coordination without shell parsing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ari-cli-text-'))
  try {
    const file = join(dir, 'prompt.txt')
    const text =
      'Implement search.\n\nKeep literal $HOME and `commands` as text.\nUnicode: café → search'
    await writeFile(file, text, 'utf8')
    for (const args of [
      ['session', 'prompt', 'worker'],
      ['session', 'message', 'worker'],
      ['parent', 'message'],
      ['project', 'ask', 'proj_1'],
      ['session', 'spawn', '--title', 'Search', '--agent', 'codex'],
    ]) {
      const parsed = cli.parse([...args, '--prompt-file', file, '--key', 'exact'])
      expect(parsed.params[parsed.method === 'session.spawn' ? 'prompt' : 'text']).toBe(
        await readFile(file, 'utf8'),
      )
    }
    expect(() =>
      cli.parse(['session', 'prompt', 'worker', 'inline', '--prompt-file', file]),
    ).toThrow(/either/)
    const params = join(dir, 'params.json')
    await writeFile(params, JSON.stringify({ title: 'Search', assignment: { goal: text } }))
    expect(cli.parse(['task', 'launch', '--params-file', params]).params.assignment).toEqual({
      goal: text,
    })
    expect(cli.parse(['task', 'inbox']).params).toEqual({ sessionId: 'self' })
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('parses lead switches and resets, refusing ambiguous or incomplete choices', () => {
  expect(
    cli.parse([
      'project',
      'lead',
      'proj_1',
      '--agent',
      'codex',
      '--model',
      'gpt',
      '--effort',
      'high',
      '--key',
      'switch',
    ]),
  ).toMatchObject({
    method: 'projects.lead',
    params: {
      projectId: 'proj_1',
      driverKind: 'codex',
      modelId: 'gpt',
      effort: 'high',
      idempotencyKey: 'switch',
    },
  })
  expect(cli.parse(['project', 'lead', 'proj_1', '--reset', '--key', 'reset'])).toMatchObject({
    method: 'projects.lead',
    params: { projectId: 'proj_1', reset: true, idempotencyKey: 'reset' },
  })
  expect(() => cli.parse(['project', 'lead', '--reset'])).toThrow('project id')
  expect(() => cli.parse(['project', 'lead', 'proj_1'])).toThrow('--agent or --reset')
  expect(() => cli.parse(['project', 'lead', 'proj_1', '--agent', 'codex'])).toThrow('--model')
  expect(() => cli.parse(['project', 'lead', 'proj_1', '--reset', '--agent', 'codex'])).toThrow(
    'either',
  )
  expect(() => cli.parse(['project', 'lead', 'proj_1', '--reset', '--model', 'gpt'])).toThrow(
    'either',
  )
  expect(() =>
    cli.parse(['project', 'lead', 'proj_1', '--agent', 'codex', '--permission', 'full']),
  ).toThrow('permissions')
})

it('parses direct project sessions without an agent and session switching', () => {
  expect(
    cli.parse([
      'session',
      'spawn',
      '--project',
      'proj_1',
      '--title',
      'Research',
      '--key',
      'research',
    ]),
  ).toMatchObject({
    method: 'session.spawn',
    params: { projectId: 'proj_1', title: 'Research', idempotencyKey: 'research' },
  })
  expect(
    cli.parse([
      'session',
      'switch',
      'session_1',
      '--agent',
      'codex',
      '--model',
      'gpt',
      '--effort',
      'high',
      '--key',
      'switch',
    ]),
  ).toMatchObject({
    method: 'session.switch',
    params: {
      targetSessionId: 'session_1',
      driverKind: 'codex',
      modelId: 'gpt',
      effort: 'high',
      idempotencyKey: 'switch',
    },
  })
  expect(() => cli.parse(['session', 'switch', '--agent', 'codex'])).toThrow('session id')
  expect(() => cli.parse(['session', 'switch', 'session_1'])).toThrow('--agent')
  expect(() => cli.parse(['session', 'switch', 'session_1', '--agent', 'codex'])).toThrow('--model')
  expect(() =>
    cli.parse(['session', 'spawn', '--project', 'proj_1', '--read-only', 'true']),
  ).toThrow('Unknown option')
})

it('parses the Aria commands', () => {
  expect(
    cli.parse(['project', 'ask', 'proj_1', 'Fix login', '--title', 'Web lead', '--key', 'fix']),
  ).toMatchObject({
    method: 'projects.ask',
    params: { projectId: 'proj_1', text: 'Fix login', title: 'Web lead', idempotencyKey: 'fix' },
  })
  expect(
    cli.parse([
      'project',
      'default',
      'proj_1',
      '--agent',
      'claude',
      '--model',
      'opus',
      '--effort',
      'high',
      '--permission',
      'allow-edits',
      '--key',
      'default',
    ]),
  ).toMatchObject({
    method: 'projects.setDefault',
    params: {
      projectId: 'proj_1',
      driverKind: 'claude',
      modelId: 'opus',
      effort: 'high',
      permissionMode: 'allow-edits',
      idempotencyKey: 'default',
    },
  })
  expect(() => cli.parse(['project', 'default', 'proj_1'])).toThrow('--agent')
  expect(() => cli.parse(['project', 'default', 'proj_1', '--agent', 'claude'])).toThrow('--model')
  expect(() => cli.parse(['project', 'ask'])).toThrow('project id')
  expect(cli.parse(['projects'])).toMatchObject({ method: 'projects.list', params: {} })
  expect(cli.parse(['sessions', 'login', 'bug', '--active', '--project', 'proj_1'])).toEqual(
    expect.objectContaining({
      method: 'sessions.find',
      params: { scope: 'active', query: 'login bug', projectId: 'proj_1' },
    }),
  )
  expect(cli.parse(['sessions', '--query', 'limiter', '--limit', '5']).params).toEqual({
    scope: 'all',
    query: 'limiter',
    limit: 5,
  })
  expect(() => cli.parse(['sessions', 'a', '--query', 'b'])).toThrow('Use either')
  expect(() => cli.parse(['sessions', '--limit', '0'])).toThrow('--limit')
  expect(
    cli.parse([
      'session',
      'spawn',
      '--project',
      'proj_1',
      '--title',
      'Fix login',
      '--agent',
      'claude',
      '--key',
      'k',
    ]).params,
  ).toEqual({ title: 'Fix login', driverKind: 'claude', idempotencyKey: 'k', projectId: 'proj_1' })
})

it('parses the bot command group', () => {
  expect(cli.parse(['bot', 'list'])).toMatchObject({ method: 'bot.list', params: {} })
  expect(cli.parse(['bot', 'memory', '--json'])).toMatchObject({ method: 'bot.memory.list', params: {} })
  expect(cli.parse(['bot', 'remember', 'The user ships on Fridays.'])).toMatchObject({
    method: 'bot.memory.add',
    params: { text: 'The user ships on Fridays.' },
  })
  expect(cli.parse(['bot', 'remember', 'ships', 'on', 'Fridays']).params).toEqual({ text: 'ships on Fridays' })
  expect(cli.parse(['bot', 'forget', 'f001'])).toMatchObject({ method: 'bot.memory.remove', params: { factId: 'f001' } })
  expect(
    cli.parse(['bot', 'routine', 'add', '--name', 'Hourly', '--every', '2h', '--prompt', 'Check CI']),
  ).toMatchObject({
    method: 'bot.routine.add',
    params: { routine: { name: 'Hourly', prompt: 'Check CI', schedule: { kind: 'every', everyMs: 7_200_000 } } },
  })
  expect(cli.parse(['bot', 'routine', 'add', '--name', 'n', '--every', '30', '--prompt', 'p']).params).toMatchObject({
    routine: { schedule: { kind: 'every', everyMs: 1_800_000 } },
  })
  expect(
    cli.parse(['bot', 'routine', 'add', '--name', 'Morning', '--daily', '9:05', '--days', 'Mon,fri,mon', '--prompt', 'p', '--quiet']).params,
  ).toEqual({
    routine: { name: 'Morning', prompt: 'p', schedule: { kind: 'daily', time: '09:05', days: [1, 5] }, quiet: true },
  })
  expect(cli.parse(['bot', 'routine', 'add', '--name', 'n', '--daily', '18:30', '--prompt', 'p']).params).toMatchObject({
    routine: { schedule: { kind: 'daily', time: '18:30', days: [] } },
  })
  expect(
    cli.parse(['bot', 'routine', 'add', '--name', 'n', '--at', '2027-01-31T09:00:00Z', '--prompt', 'p']).params,
  ).toMatchObject({ routine: { schedule: { kind: 'once', at: Date.parse('2027-01-31T09:00:00Z') } } })
  expect(cli.parse(['bot', 'routine', 'list'])).toMatchObject({ method: 'bot.routine.list' })
  expect(cli.parse(['bot', 'routine', 'pause', 'r001'])).toMatchObject({
    method: 'bot.routine.setEnabled',
    params: { routineId: 'r001', enabled: false },
  })
  expect(cli.parse(['bot', 'routine', 'resume', 'r001']).params).toEqual({ routineId: 'r001', enabled: true })
  expect(cli.parse(['bot', 'routine', 'remove', 'r001'])).toMatchObject({
    method: 'bot.routine.remove',
    params: { routineId: 'r001' },
  })
  for (const bad of [
    ['bot'],
    ['bot', 'remember'],
    ['bot', 'forget'],
    ['bot', 'routine', 'pause'],
    ['bot', 'routine', 'add', '--name', 'n', '--prompt', 'p'],
    ['bot', 'routine', 'add', '--name', 'n', '--every', '2h', '--daily', '09:00', '--prompt', 'p'],
    ['bot', 'routine', 'add', '--name', 'n', '--every', '2m', '--prompt', 'p'],
    ['bot', 'routine', 'add', '--name', 'n', '--daily', '25:00', '--prompt', 'p'],
    ['bot', 'routine', 'add', '--name', 'n', '--daily', '09:00', '--days', 'noday', '--prompt', 'p'],
    ['bot', 'routine', 'add', '--name', 'n', '--every', '2h', '--days', 'mon', '--prompt', 'p'],
    ['bot', 'routine', 'add', '--every', '2h', '--prompt', 'p'],
    ['bot', 'list', '--session', 'other'],
  ])
    expect(() => cli.parse(bad)).toThrow()
  // The older session routines keep their minute-based --every.
  expect(cli.parse(['routine', 'add', '--in', '10', '--every', '30', '--prompt', 'p']).params).toMatchObject({
    everyMs: 1_800_000,
  })
})

it('parses the Aria bot commands, naming a bot with --bot', () => {
  expect(
    cli.parse([
      'bot', 'create', '--name', ' Scout ', '--role', 'Finds news', '--instructions', 'Keep it short.',
      '--agent', 'claude', '--model', 'opus', '--effort', 'high', '--permission', 'allow-edits', '--key', 'scout-1',
    ]),
  ).toMatchObject({
    method: 'bot.create',
    params: {
      name: 'Scout',
      role: 'Finds news',
      instructions: 'Keep it short.',
      driverKind: 'claude',
      modelId: 'opus',
      effort: 'high',
      permissionMode: 'allow-edits',
      idempotencyKey: 'scout-1',
    },
  })
  expect(cli.parse(['bot', 'update', 'bot_abc123', '--role', 'Reads news', '--key', 'u1']).params).toEqual({
    botId: 'bot_abc123',
    role: 'Reads news',
    idempotencyKey: 'u1',
  })
  expect(
    cli.parse(['bot', 'update', 'bot_abc123', '--agent', 'codex', '--model', 'gpt', '--key', 'u2']).params,
  ).toEqual({ botId: 'bot_abc123', driverKind: 'codex', modelId: 'gpt', idempotencyKey: 'u2' })
  expect(cli.parse(['bot', 'ask', 'bot_abc123', 'Find', 'the notes.', '--wait', '--key', 'a1'])).toMatchObject({
    method: 'bot.ask',
    params: { botId: 'bot_abc123', text: 'Find the notes.', idempotencyKey: 'a1' },
    flags: { wait: true },
  })
  expect(cli.parse(['bot', 'delete', 'bot_abc123', '--key', 'd1'])).toMatchObject({
    method: 'bot.delete',
    params: { botId: 'bot_abc123', idempotencyKey: 'd1' },
  })
  expect(cli.parse(['bot', 'remember', '--bot', 'bot_abc123', 'Weekly digests']).params).toEqual({
    botId: 'bot_abc123',
    text: 'Weekly digests',
  })
  expect(cli.parse(['bot', 'memory', '--bot', 'bot_abc123']).params).toEqual({ botId: 'bot_abc123' })
  expect(cli.parse(['bot', 'forget', 'f001', '--bot', 'bot_abc123']).params).toEqual({
    botId: 'bot_abc123',
    factId: 'f001',
  })
  expect(cli.parse(['bot', 'routine', 'pause', 'r001', '--bot', 'bot_abc123']).params).toEqual({
    botId: 'bot_abc123',
    routineId: 'r001',
    enabled: false,
  })
  expect(
    cli.parse(['bot', 'routine', 'add', '--bot', 'bot_abc123', '--name', 'n', '--every', '2h', '--prompt', 'p']).params,
  ).toMatchObject({ botId: 'bot_abc123', routine: { name: 'n' } })
  // Without --bot the commands keep acting on the calling bot.
  expect(cli.parse(['bot', 'routine', 'list']).params).toEqual({})
  for (const bad of [
    ['bot', 'create', '--name', 'Scout', '--agent', 'claude'],
    ['bot', 'create', '--name', 'Scout', '--model', 'opus'],
    ['bot', 'create', '--agent', 'claude', '--model', 'opus'],
    ['bot', 'create', 'Scout', '--name', 'Scout', '--agent', 'claude', '--model', 'opus'],
    ['bot', 'update', 'bot_abc123'],
    ['bot', 'update', 'bot_abc123', '--agent', 'codex'],
    ['bot', 'update', 'bot_abc123', '--model', 'gpt'],
    ['bot', 'update', 'bot_abc123', '--effort', 'high'],
    ['bot', 'ask', 'bot_abc123'],
    ['bot', 'delete'],
    ['bot', 'list', '--bot', 'bot_abc123'],
    ['bot', 'ask', 'bot_abc123', 'hi', '--bot', 'bot_abc123'],
  ])
    expect(() => cli.parse(bad)).toThrow()
})

it('parses the bot team commands', () => {
  const parse = (...args: string[]) => {
    const { method, params } = cli.parse(['bot', 'team', ...args])
    return [method, params]
  }
  expect(parse('list')).toEqual(['bot.team.list', {}])
  expect(parse('show', 'team_abc123', '--tail', '5')).toEqual([
    'bot.team.show',
    { teamId: 'team_abc123', tailMessages: 5 },
  ])
  expect(
    parse('create', '--name', ' Launch ', '--bots', 'bot_a, bot_b', '--lead', 'bot_a', '--key', 'k'),
  ).toEqual([
    'bot.team.create',
    { name: 'Launch', botIds: ['bot_a', 'bot_b'], leadBotId: 'bot_a', idempotencyKey: 'k' },
  ])
  expect(
    parse('update', 'team_abc123', '--add', 'bot_c', '--remove', 'bot_a,bot_b', '--lead', 'none', '--key', 'k'),
  ).toEqual([
    'bot.team.update',
    {
      teamId: 'team_abc123',
      addBotIds: ['bot_c'],
      removeBotIds: ['bot_a', 'bot_b'],
      leadBotId: null,
      idempotencyKey: 'k',
    },
  ])
  expect(parse('ask', 'team_abc123', '@Scout', 'go', '--wait', '--key', 'k')).toEqual([
    'bot.team.ask',
    { teamId: 'team_abc123', text: '@Scout go', idempotencyKey: 'k' },
  ])
  expect(parse('wait', 'team_abc123', '--timeout', '5')).toEqual([
    'bot.team.wait',
    { teamId: 'team_abc123', timeoutMs: 5_000 },
  ])
  expect(parse('stop', 'team_abc123', '--key', 'k')[0]).toBe('bot.team.stop')
  expect(parse('delete', 'team_abc123', '--key', 'k')).toEqual([
    'bot.team.delete',
    { teamId: 'team_abc123', idempotencyKey: 'k' },
  ])
  for (const bad of [
    [],
    ['nuke', 'team_abc123'],
    ['toString'],
    ['list', 'team_abc123'],
    ['show'],
    ['show', 'team_abc123', '--tail', 'x'],
    ['create', '--name', 'Launch'],
    ['create', '--bots', 'bot_a,bot_b'],
    ['create', '--name', 'Launch', '--bots', ','],
    ['update', 'team_abc123'],
    ['update', 'team_abc123', '--agent', 'claude'],
    ['ask', 'team_abc123'],
    ['delete', 'team_abc123', 'team_def456'],
  ])
    expect(() => parse(...bad)).toThrow()
})

it('parses the chief command group', () => {
  expect(cli.parse(['chief', 'list', '--json'])).toMatchObject({ method: 'chief.list', params: {} })
  expect(
    cli.parse([
      'chief',
      'create',
      '--project',
      'proj_1',
      '--name',
      ' Morgan ',
      '--agent',
      'claude',
      '--model',
      'opus',
      '--max-agents',
      '5',
      '--shape',
      'gem',
      '--colour',
      'Red',
      '--agents-agent',
      'codex',
      '--agents-model',
      'gpt',
      '--agents-effort',
      'low',
      '--adopt',
      'sess_9',
      '--key',
      'c1',
    ]),
  ).toMatchObject({
    method: 'chief.create',
    params: {
      projectId: 'proj_1',
      name: 'Morgan',
      driverKind: 'claude',
      modelId: 'opus',
      maxAgents: 5,
      look: { shape: 'gem', colour: 7 },
      agents: { driverKind: 'codex', modelId: 'gpt', effort: 'low' },
      adoptSessionId: 'sess_9',
      idempotencyKey: 'c1',
    },
  })
  expect(
    cli.parse(['chief', 'update', 'chief_abc123', '--agents-same', '--key', 'u1']).params,
  ).toEqual({
    chiefId: 'chief_abc123',
    agents: null,
    idempotencyKey: 'u1',
  })
  expect(
    cli.parse(['chief', 'ask', 'chief_abc123', 'Fix', 'the login page.', '--wait', '--key', 'a1']),
  ).toMatchObject({
    method: 'chief.ask',
    params: { chiefId: 'chief_abc123', text: 'Fix the login page.', idempotencyKey: 'a1' },
    flags: { wait: true },
  })
  expect(cli.parse(['chief', 'remove', 'chief_abc123', '--key', 'r1'])).toMatchObject({
    method: 'chief.remove',
    params: { chiefId: 'chief_abc123', idempotencyKey: 'r1' },
  })
})

it('refuses a chief command that leaves the choice of model to Ari, or is unclear', () => {
  const create = ['chief', 'create', '--project', 'proj_1', '--name', 'Morgan']
  expect(() => cli.parse([...create, '--agent', 'claude'])).toThrow(/Ask the user/)
  expect(() => cli.parse(['chief', 'update', 'chief_abc123', '--model', 'opus'])).toThrow(
    /Ask the user/,
  )
  for (const bad of [
    ['chief'],
    ['chief', 'nuke', 'chief_abc123'],
    ['chief', 'create', '--name', 'Morgan', '--agent', 'claude', '--model', 'opus'],
    [...create, '--agent', 'claude', '--model', 'opus', '--max-agents', 'many'],
    [...create, '--agent', 'claude', '--model', 'opus', '--agents-agent', 'codex'],
    ['chief', 'update', 'chief_abc123'],
    ['chief', 'update', 'chief_abc123', '--colour', 'black'],
    ['chief', 'update', 'chief_abc123', '--project', 'proj_2'],
    [
      'chief',
      'update',
      'chief_abc123',
      '--agents-same',
      '--agents-agent',
      'codex',
      '--agents-model',
      'gpt',
    ],
    ['chief', 'ask', 'chief_abc123'],
    ['chief', 'remove'],
    ['chief', 'remove', 'chief_abc123', 'chief_def456'],
  ])
    expect(() => cli.parse(bad)).toThrow()
})

it('parses a launch on another machine, and refuses --machine anywhere else', () => {
  expect(
    cli.parse(['session', 'spawn', '--title', 'There', '--agent', 'codex', '--machine', 'sandbox']),
  ).toMatchObject({ method: 'session.spawn', params: { machine: 'sandbox' } })
  expect(
    cli.parse(['task', 'launch', '--params', '{"title":"There"}', '--machine', 'my box']),
  ).toMatchObject({ method: 'orchestration.launch', params: { machine: 'my box' } })
  // Without it a launch says nothing about machines, so it stays what it was.
  expect(
    cli.parse(['session', 'spawn', '--title', 'Here', '--agent', 'codex']).params,
  ).not.toHaveProperty('machine')
  for (const wrong of [
    ['session', 'status', 'sess_1', '--machine', 'sandbox'],
    ['session', 'prompt', 'sess_1', 'Go on', '--machine', 'sandbox'],
    ['agents', '--machine', 'sandbox'],
  ])
    expect(() => cli.parse(wrong), wrong.join(' ')).toThrow(/--machine goes with/)
  expect(cli.parse(['machines'])).toMatchObject({ method: 'machines.list', params: {} })
  expect(cli.parse(['machines', 'my box', '--project', 'proj_1'])).toMatchObject({
    method: 'machines.list',
    params: { machine: 'my box', projectId: 'proj_1' },
  })
})
