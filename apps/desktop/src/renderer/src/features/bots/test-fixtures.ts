import type { Bot, BotRoutine, BotView, TeamView } from '@ari/contracts/bots'

/** A bot record for tests; override what the case is about. */
export function botFixture(patch: Partial<Bot> = {}): Bot {
  return {
    id: 'bot_scout01',
    name: 'Scout',
    role: 'Reviews pull requests',
    look: { shape: 'pebble', style: 'dither', colour: 0 },
    instructions: 'Review pull requests.',
    driverKind: 'claude',
    modelId: null,
    effort: null,
    permissionMode: 'full',
    accountId: null,
    sessionId: 'sess_scout',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

export function viewFixture(patch: Partial<BotView> = {}, bot: Partial<Bot> = {}): BotView {
  return {
    bot: botFixture(bot),
    status: 'idle',
    line: null,
    lineAt: null,
    unread: false,
    nextRunAt: null,
    routineCount: 0,
    working: [],
    ...patch,
  }
}

export function teamFixture(patch: Partial<TeamView> = {}): TeamView {
  return {
    team: {
      id: 'team_launch1',
      name: 'launch',
      botIds: ['bot_scout01', 'bot_forge01'],
      leadBotId: null,
      createdAt: 1,
      updatedAt: 1,
    },
    line: 'Quill: corrected to 38%',
    lineAt: null,
    unread: false,
    workingBotIds: [],
    ...patch,
  }
}

export function routineFixture(patch: Partial<BotRoutine> = {}): BotRoutine {
  return {
    id: 'rt_morning',
    botId: 'bot_scout01',
    name: 'Morning PR sweep',
    prompt: 'Sweep the pull requests.',
    schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] },
    enabled: true,
    quiet: false,
    nextAt: null,
    consecutiveFailures: 0,
    disabledReason: null,
    createdAt: 1,
    ...patch,
  }
}
