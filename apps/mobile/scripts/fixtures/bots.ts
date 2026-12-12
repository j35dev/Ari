// Capture-only bots: a roster, one bot's panel, and a chat that hands over cards.
const now = Date.parse('2026-11-11T09:00:00Z')

const look = (shape: string, style: string, colour: number) => ({ shape, style, colour })

export const bots = [
  {
    id: 'bot_herald01',
    name: 'Herald',
    role: 'Drafts X posts about what shipped in Ari',
    look: look('round', 'flat', 2),
    driverKind: 'codex',
    modelId: 'gpt-6.1-sol',
    effort: null,
    permissionMode: 'full',
    sessionId: 'bot-herald',
    status: 'idle',
    line: 'Three posts ready for today’s release.',
    lineAt: now - 20 * 60_000,
    unread: true,
    nextRunAt: now + 3 * 3_600_000,
    routineCount: 2,
    working: 0,
  },
  {
    id: 'bot_scout001',
    name: 'Scout',
    role: 'Watches competitors and summarises what changed',
    look: look('pebble', 'dither', 5),
    driverKind: 'codex',
    modelId: 'gpt-6.1-sol',
    effort: null,
    permissionMode: 'full',
    sessionId: 'bot-scout',
    status: 'working',
    line: 'Reading three changelogs',
    lineAt: now - 2 * 60_000,
    unread: false,
    nextRunAt: null,
    routineCount: 1,
    working: 0,
  },
  {
    id: 'bot_ledger01',
    name: 'Ledger',
    role: 'Keeps my invoices and follow-ups on track',
    look: look('round', 'soft', 8),
    driverKind: 'codex',
    modelId: 'gpt-6.1-sol',
    effort: null,
    permissionMode: 'ask',
    sessionId: 'bot-ledger',
    status: 'needs-you',
    line: 'Wants to send the reminder to Acme',
    lineAt: now - 50 * 60_000,
    unread: false,
    nextRunAt: null,
    routineCount: 0,
    working: 0,
  },
]

export const heraldDetails = {
  bot: bots[0],
  instructions: 'Write for X. Short, concrete, no hashtags. Link the release notes.',
  routines: [
    {
      id: 'r1',
      botId: 'bot_herald01',
      name: 'Morning drafts',
      prompt: 'Draft three posts about yesterday’s merged work.',
      schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] },
      enabled: true,
      quiet: false,
      nextAt: now + 3 * 3_600_000,
      consecutiveFailures: 0,
      disabledReason: null,
      createdAt: now - 9 * 86_400_000,
    },
    {
      id: 'r2',
      botId: 'bot_herald01',
      name: 'Release watch',
      prompt: 'If a new version was tagged, draft its announcement.',
      schedule: { kind: 'every', everyMs: 2 * 3_600_000 },
      enabled: false,
      quiet: true,
      nextAt: null,
      consecutiveFailures: 0,
      disabledReason: null,
      createdAt: now - 4 * 86_400_000,
    },
  ],
  facts: [
    { id: 'f1', text: 'Never use hashtags.', at: now - 6 * 86_400_000, by: 'user' },
    {
      id: 'f2',
      text: 'The user prefers posts under 200 characters.',
      at: now - 2 * 86_400_000,
      by: 'bot',
    },
  ],
  runs: [
    {
      id: 'u1',
      botId: 'bot_herald01',
      routineId: 'r1',
      name: 'Morning drafts',
      startedAt: now - 24 * 3_600_000,
      endedAt: now - 24 * 3_600_000 + 94_000,
      outcome: 'completed',
      detail: null,
      turnId: null,
    },
  ],
  cards: [],
}

const fence = (card: object): string => `\`\`\`ari-card\n${JSON.stringify(card)}\n\`\`\``

export const heraldMessages = [
  {
    id: 'bu1',
    role: 'user',
    createdAt: now - 25 * 60_000,
    parts: [{ type: 'text', text: 'Draft posts for today’s release, and give me a launch checklist.' }],
  },
  {
    id: 'ba1',
    role: 'assistant',
    createdAt: now - 20 * 60_000,
    parts: [
      {
        type: 'text',
        text: [
          'Two posts for the release, both under 200 characters.',
          fence({
            type: 'post',
            platform: 'x',
            label: 'Lead',
            text: 'Ari 0.4.1 is out. Your bots now live on your phone too: chat with them, check their Inbox, and run their routines from anywhere.',
            sources: [{ url: 'https://github.com/j35dev/Ari/releases' }],
          }),
          fence({
            type: 'post',
            platform: 'x',
            label: 'Follow-up',
            text: 'Small thing I love in 0.4.1: tick a bot’s checklist on your phone and it is ticked on your desktop.',
          }),
          'And the steps for today:',
          fence({
            type: 'checklist',
            title: 'Release day',
            items: ['Record the 30-second demo', 'Post the lead', 'Reply to early comments'],
          }),
        ].join('\n\n'),
      },
    ],
  },
]
