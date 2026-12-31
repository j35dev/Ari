// Capture-only adapter. No production entry imports this module.
/* eslint-disable @typescript-eslint/require-await -- Local synthetic responses. */
import { useSyncExternalStore } from 'react'
import type { RemoteAllowance } from '@ari/contracts/remote'
import { RemoteError } from '../../src/lib/gateway-client'
import { bots, heraldDetails, heraldMessages } from './bots'
import { mediaMessages, readMedia } from './media'
const params = new URLSearchParams(location.search)
export const view = params.get('view') ?? 'home'
/** Home in its busiest state, unless the view asks for another one. */
const quiet = ['home-plain', 'home-quiet', 'home-one', 'empty'].includes(view)
const review = { commandCalls: 0, outcomeQueries: 0 }
Object.assign(globalThis, { ariMobileReview: review })
const now = Date.parse('2026-11-11T09:00:00Z')
Date.now = () => now
const approval = {
  approvalId: 'review-approval',
  toolName: 'Bash',
  summaryJson: JSON.stringify({
    command: 'pnpm --filter @ari/mobile typecheck',
    description: 'Check the mobile workspace',
  }),
  options: [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
    {
      optionId: 'always',
      name: 'Always allow this command in this workspace',
      kind: 'allow_always',
    },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
  ],
}
const hour = 3600_000
interface Row {
  id: string
  projectId: string
  title: string
  status: string
  updatedAt: number
  live?: boolean
  pinned?: boolean
  archived?: boolean
  parentSessionId?: string
  lastMessagePreview?: string
  createdBy?: { kind: string; sessionId: string }
}
const summaries: Row[] = [
  ...(view.startsWith('media')
    ? [
        {
          id: 'review-media',
          projectId: 'shop',
          title: 'Give the product grid more room',
          status: 'idle',
          updatedAt: now - 400_000,
        },
      ]
    : []),
  {
    id: 'review-approval',
    projectId: 'ari',
    title: 'Review mobile access',
    status: 'waiting-approval',
    createdBy: { kind: 'session', sessionId: 'review-aria' },
    updatedAt: now - 60_000,
  },
  ...(quiet
    ? []
    : [
        {
          id: 'review-question',
          projectId: 'shop',
          title: 'Refund emails go out twice when a card is declined and retried',
          status: 'waiting-approval',
          updatedAt: now - 6 * 60_000,
        },
      ]),
  {
    id: 'review-session',
    projectId: 'ari',
    title: 'Make the phone workspace easier to use',
    status: 'running',
    live: true,
    createdBy: { kind: 'session', sessionId: 'review-aria' },
    updatedAt: now - 20_000,
  },
  ...(quiet
    ? []
    : [
        {
          id: 'work-shop',
          projectId: 'shop',
          title: 'Speed up the product grid',
          status: 'running',
          live: true,
          updatedAt: now - 40_000,
          lastMessagePreview: 'The images are the slow part, so I am sizing them first.',
        },
        {
          id: 'work-chat',
          projectId: 'chat_plan-a-weekend-in-porto',
          title: 'Plan a weekend in Porto',
          status: 'running',
          live: true,
          updatedAt: now - 50_000,
        },
      ]),
  {
    id: 'review-docs',
    projectId: 'docs',
    title: 'Update the setup guide',
    status: 'idle',
    pinned: true,
    updatedAt: now - hour,
  },
  {
    id: 'review-files',
    projectId: 'ari',
    title: 'Check reconnect behavior',
    status: 'idle',
    createdBy: { kind: 'session', sessionId: 'review-aria' },
    updatedAt: now - 2 * hour,
  },
  {
    id: 'review-release',
    projectId: 'ari',
    title: 'Draft the 0.4.2 release notes',
    status: 'error',
    updatedAt: now - 3 * hour,
  },
  ...(
    [
      ['shop', 'Add gift cards', 4],
      ['chat_rename-photos', 'Rename 400 holiday photos by date', 20],
      ['shop', 'Checkout copy in Malay', 23],
      ['notes', 'Fix the map pins on iPad', 27],
      [
        'docs',
        'Write the page about backups in plain words for people who have never made one',
        50,
      ],
      ['chat_tax', 'What can I deduct as a freelancer', 52],
      ['notes', 'Offline drafts', 75],
      ['shop', 'Trim the cold start', 200],
      ['ari', 'Rename tenant to workspace', 260],
    ] as const
  ).map(([projectId, title, hours], index) => ({
    id: `past-${index}`,
    projectId,
    title,
    status: 'idle',
    updatedAt: now - hours * hour,
  })),
  {
    id: 'old',
    projectId: 'ari',
    title: 'Old spike',
    status: 'idle',
    archived: true,
    updatedAt: now - 900 * hour,
  },
  ...(
    [
      ['shop', 'Try the new checkout provider', 30],
      ['chat_poem', 'A poem for the launch party', 60],
      ['ari', 'Compare three ways to store sessions, and pick the one that survives a crash', 300],
      ['notes', 'Clean up the map tiles', 700],
    ] as const
  ).map(([projectId, title, hours], index) => ({
    id: `put-away-${index}`,
    projectId,
    title,
    status: 'idle',
    archived: true,
    updatedAt: now - hours * hour,
  })),
  {
    id: 'put-away-agent',
    projectId: 'shop',
    parentSessionId: 'put-away-0',
    title: 'Read the provider’s docs',
    status: 'idle',
    archived: true,
    updatedAt: now - 31 * hour,
  },
  // A long history, to feel and measure the list with.
  ...(view === 'home-many'
    ? Array.from({ length: 200 }, (_, index) => ({
        id: `many-${index}`,
        projectId: ['ari', 'shop', 'docs', 'notes'][index % 4]!,
        title: `Session number ${index + 1} in a long history`,
        status: 'idle',
        updatedAt: now - (5 + index * 3) * hour,
      }))
    : []),
]
const attention = [
  {
    sessionId: 'review-approval',
    projectId: 'ari',
    title: 'Review mobile access',
    status: 'waiting-approval',
    pendingApprovals: [approval],
    pendingInputs: [],
    error: null,
    updatedAt: now - 60_000,
  },
  ...(quiet
    ? []
    : [
        {
          sessionId: 'review-question',
          projectId: 'shop',
          title: 'Refund emails go out twice when a card is declined and retried',
          status: 'waiting-approval',
          pendingApprovals: [],
          pendingInputs: [
            {
              inputId: 'q1',
              prompt: 'Should I email the 14 people who got two refund notices?',
              choicesJson: JSON.stringify([
                'Yes, send a short apology',
                'No, just stop it happening',
              ]),
            },
          ],
          error: null,
          updatedAt: now - 6 * 60_000,
        },
        {
          sessionId: 'bot-ledger',
          projectId: 'bot_ledger01',
          title: 'Ledger',
          status: 'waiting-approval',
          pendingApprovals: [
            {
              approvalId: 'ledger-send',
              toolName: 'Bash',
              summaryJson: JSON.stringify({
                command:
                  'ari-web send --to billing@acme.example --subject "Invoice 1042 is two weeks late" --body-file reminder.md',
                description: 'Send Acme a friendly reminder about invoice 1042',
              }),
              options: approval.options,
            },
          ],
          pendingInputs: [],
          error: null,
          updatedAt: now - 50 * 60_000,
        },
      ]),
]
const ariaSummary = {
  id: 'review-aria',
  projectId: 'helm',
  title: 'Aria',
  status: view === 'aria' ? 'running' : 'idle',
  live: true,
  updatedAt: now - 90_000,
}
const ariaMessages = [
  {
    id: 'aria-user-1',
    role: 'user',
    createdAt: now - 900_000,
    parts: [
      {
        type: 'text',
        text: 'The phone app drops my place when the connection blips. Can you get that looked at, and check the pairing screen while you are there?',
      },
    ],
  },
  {
    id: 'aria-assistant-1',
    role: 'assistant',
    createdAt: now - 880_000,
    parts: [
      {
        type: 'text',
        text: 'On it. I started three sessions in Ari:\n\n- **Check reconnect behavior** traces what happens to an open session when the link drops.\n- **Make the phone workspace easier to use** is reworking the layout.\n- **Review mobile access** is going through pairing.\n\nThe pairing one wants to run a typecheck and is waiting for your approval.',
      },
    ],
  },
  {
    id: 'aria-user-2',
    role: 'user',
    createdAt: now - 100_000,
    parts: [{ type: 'text', text: 'Any news on the reconnect one?' }],
  },
  {
    id: 'aria-assistant-2',
    role: 'assistant',
    createdAt: now - 95_000,
    parts: [
      {
        type: 'text',
        text: 'It finished. The session was reloading from scratch after every reconnect, so your scroll position went with it. It now resumes from the last event it saw. Nothing else is blocked on you apart from that one approval.',
      },
    ],
  },
]
const diffFile = {
  path: 'apps/mobile/src/features/session/SessionScreen.tsx',
  isNew: false,
  hunks: [
    {
      header: '@@ -212,9 +212,12 @@ export function SessionScreen',
      lines: [
        {
          type: 'context',
          content: '  const stream = useSessionStream(sessionId)',
          oldLineNo: 212,
          newLineNo: 212,
        },
        { type: 'context', content: '', oldLineNo: 213, newLineNo: 213 },
        { type: 'del', content: '  useEffect(() => {', oldLineNo: 214 },
        { type: 'del', content: '    void stream.reload()', oldLineNo: 215 },
        { type: 'del', content: '  }, [app.connection])', oldLineNo: 216 },
        { type: 'add', content: '  // Resume from the last event seen, so a', newLineNo: 214 },
        { type: 'add', content: '  // reconnect keeps the reader in place.', newLineNo: 215 },
        { type: 'add', content: '  useEffect(() => {', newLineNo: 216 },
        { type: 'add', content: "    if (app.connection !== 'connected') return", newLineNo: 217 },
        { type: 'add', content: '    void stream.resume(lastSeq.current)', newLineNo: 218 },
        { type: 'add', content: '  }, [app.connection, stream])', newLineNo: 219 },
        { type: 'context', content: '', oldLineNo: 217, newLineNo: 220 },
        { type: 'context', content: '  return (', oldLineNo: 218, newLineNo: 221 },
      ],
    },
  ],
}
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Account limits in the shapes providers report: near the edge, calm, and resets saved up. */
const allowances: Record<string, RemoteAllowance> = {
  codex: {
    driverKind: 'codex',
    status: 'available',
    windows: [
      { label: '5h', usedPercent: 78, resetsAt: Date.now() + 0.7 * HOUR },
      { label: 'Weekly', usedPercent: 41, resetsAt: Date.now() + 2.1 * DAY },
    ],
    bankedResets: 1,
    resets: [{ expiresAt: Date.now() + 25 * DAY, kind: 'provider' }],
    updatedAt: Date.now(),
  },
  claude: {
    driverKind: 'claude',
    status: 'available',
    windows: [
      { label: '5h', usedPercent: 32, resetsAt: Date.now() + 2.23 * HOUR },
      { label: 'Weekly', usedPercent: 64, resetsAt: Date.now() + 4.26 * DAY },
    ],
    bankedResets: 4,
    resets: [
      { expiresAt: Date.now() + 1.4 * DAY, kind: 'session', next: true, pick: true },
      { expiresAt: Date.now() + 12 * DAY, kind: 'weekly', pick: true },
      { expiresAt: Date.now() + 12 * DAY, kind: 'weekly', pick: true },
      { expiresAt: Date.now() + 20 * DAY, kind: 'fable', pick: true },
    ],
    updatedAt: Date.now(),
  },
}
/** What the agent has not read: on its way, waiting for the turn to end, or never sent. */
const waiting = [
  { text: 'Then check the same screens in light mode', attachments: [] },
  { text: 'Write down what changed in the README', attachments: [] },
]
  .slice(0, 2)
  .map((message, index) => ({
    ...message,
    delivery:
      view === 'unsent'
        ? (['uncertain', 'stopped'] as const)[index]
        : view === 'queued'
          ? ('waiting' as const)
          : ('sending' as const),
  }))
const capabilities = [
  'session.restore',
  'session.destroy',
  'session.emptyArchive',
  'project.list',
  'session.list',
  'session.get',
  'attention.list',
  'session.create',
  'session.prompt',
  'session.queue',
  'session.steer',
  'session.steer.attachments',
  'session.dequeue',
  'session.interrupt',
  'session.stopChildren',
  'session.update',
  'approval.respond',
  'input.respond',
  'changes.files',
  'changes.diff',
  'files.list',
  'files.read',
  'attachments.stage',
  'attachments.read',
  ...(view === 'stream' ? ['events.subscribe'] : []),
  ...(view === 'media-old' ? [] : ['sharedFile.read']),
  'push.key',
  'push.subscribe',
  'push.unsubscribe',
  'usage.allowance',
  'usage.redeem',
  'accounts.list',
  ...(view === 'home-plain' ? [] : ['aria.open', 'aria.newChat']),
  ...(view === 'home-plain'
    ? []
    : [
        'bots.list',
        'bots.get',
        'bots.create',
        'bots.update',
        'bots.delete',
        'bots.seen',
        'bots.resetChat',
        'bots.routine.add',
        'bots.routine.update',
        'bots.routine.remove',
        'bots.routine.run',
        'bots.memory.add',
        'bots.memory.remove',
        'bots.cards.set',
      ]),
  ...(view === 'fork-uncertain' ? ['session.fork'] : []),
  ...(view === 'integration-uncertain' ? ['changes.preview', 'changes.integrate'] : []),
]
let app = {
  origin: 'https://studio.my-tailnet.ts.net:8443',
  booted: true,
  connection:
    view === 'offline' || view === 'unreachable'
      ? 'unreachable'
      : view === 'connecting'
        ? 'connecting'
        : view === 'pair-lost'
          ? 'revoked'
          : view.startsWith('pair')
            ? 'unpaired'
            : 'connected',
  capabilities,
  projects:
    view === 'new-empty'
      ? []
      : [
          { id: 'ari', name: 'Ari' },
          { id: 'shop', name: '🛒 Shop' },
          { id: 'docs', name: 'Documentation' },
          { id: 'notes', name: '🗺️ Field notes' },
        ],
  sessions: ['empty', 'unreachable', 'connecting', 'new-empty'].includes(view)
    ? []
    : view === 'home-quiet'
      ? summaries.filter((entry) => entry.status === 'idle')
      : summaries,
  aria: view === 'aria-empty' ? { ...ariaSummary, status: 'idle' } : ariaSummary,
  bots: view === 'bots-empty' ? [] : bots,
  botsOffered: view !== 'home-plain',
  chiefs: [],
  chiefsOffered: false,
  wake: 0,
  openAria: async () => 'review-aria',
  newAriaChat: async () => 'review-aria',
  catalog: {
    providers: [
      {
        driverKind: 'codex',
        available: true,
        models: [
          { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
          { id: 'gpt-6.1-mini', label: 'GPT-6.1 Mini' },
        ],
        efforts: [
          { id: 'low', label: 'Low', description: 'Quick answers' },
          { id: 'medium', label: 'Medium', description: 'A balance of speed and care' },
          { id: 'high', label: 'High', description: 'Thinks longer before it acts', current: true },
          { id: 'max', label: 'Max', description: 'As long as it takes' },
        ],
        modes: [],
      },
      {
        driverKind: 'claude',
        available: true,
        defaultModelId: 'opus',
        models: [
          { id: 'fable', label: 'Fable 5.2' },
          { id: 'opus', label: 'Opus 5.6' },
          { id: 'sonnet', label: 'Sonnet 5.6' },
          {
            id: 'haiku',
            label: 'Haiku 5.5',
            efforts: [
              { id: 'low', label: 'Low', current: true },
              { id: 'high', label: 'High' },
            ],
          },
        ],
        // Highest first, as one agent sends them.
        efforts: [
          { id: 'max', label: 'Max' },
          { id: 'xhigh', label: 'Extra high' },
          { id: 'high', label: 'High', current: true },
          { id: 'medium', label: 'Medium' },
          { id: 'low', label: 'Low' },
        ],
        modes: [],
      },
      {
        driverKind: 'grok',
        available: false,
        reason: 'Sign in to Grok on your computer.',
        models: [{ id: 'grok', label: 'Grok' }],
      },
      {
        driverKind: 'opencode',
        available: true,
        models: Array.from({ length: 14 }, (_, index) => ({
          id: `local/model-${index + 1}`,
          label: `Local model ${index + 1}`,
        })),
        efforts: [],
        modes: [],
      },
    ],
    defaults: {
      driverKind: 'codex',
      modelId: 'gpt-6.1-sol',
      configuredDriverKind: 'codex',
      permissionMode: 'ask',
    },
  },
  error:
    view === 'error'
      ? 'The computer could not refresh sessions. Your draft is saved on this phone.'
      : null,
  refreshing: false,
  lastSyncedAt: now - 45_000,
  pairingCode: view === 'pair-code' ? '7Q3K-M9XD' : null,
  managedComputerId: null,
  computers: [
    {
      origin: 'https://studio.my-tailnet.ts.net:8443',
      name: 'Studio',
      lastConnectedAt: now - 45_000,
      status: 'connected',
    },
    {
      origin: 'https://travel.my-tailnet.ts.net',
      name: 'Travel laptop',
      lastConnectedAt: now - 86400_000,
      status: 'unreachable',
    },
  ],
  activeComputer: {
    origin: 'https://studio.my-tailnet.ts.net:8443',
    name: 'Studio',
    lastConnectedAt: now - 45_000,
    status: 'connected',
  },
  switchComputer: () => {},
  addComputer: () => {},
  renameComputer: () => {},
  refresh: async () => {},
  noteSent: () => {},
  showingHome: () => {},
  reconnect: async () => {},
  forget: async () => {},
  pair: async () => {},
  rememberOrigin: () => {},
  chooseComputer: () => {},
  changeComputer: () => {},
  session: {
    deviceId: 'fixture-phone',
    usable: !['offline', 'unreachable', 'connecting'].includes(view),
    looseChats: view !== 'home-plain',
    allowTerminal: view === 'terminal-uncertain',
    supports: (op: string) => capabilities.includes(op),
    watch: () => () => {},
    subscribe: (_id: string, { onFrame }: { onFrame: (frame: unknown) => void }) =>
      streamTurn(onFrame),
    query: async (op: string, args: { sessionId?: string; driverKind?: string } = {}) => {
      if (op === 'command.status') {
        review.outcomeQueries++
        if (view === 'sending') return new Promise(() => {})
        throw new RemoteError('not_found', 'No such command', 404)
      }
      if (op === 'usage.allowance') return allowances[args.driverKind ?? ''] ?? null
      if (op === 'accounts.list')
        return {
          driverKind: args.driverKind,
          accounts:
            args.driverKind === 'claude'
              ? [
                  { id: 'default', label: 'Personal', active: true, signedIn: true, plan: 'max' },
                  { id: 'work', label: 'Work', active: false, signedIn: true, plan: 'max' },
                ]
              : [],
        }
      if (op === 'attention.list')
        return {
          items: ['empty', 'home-quiet', 'unreachable', 'new-empty'].includes(view)
            ? []
            : [...attention],
          nextCursor: null,
        }
      if (op === 'attachments.read' || op === 'sharedFile.read') return readMedia(op, args)
      if (op === 'session.get' && args.sessionId === 'review-media')
        return conversation('review-media', now - 372_000, [], mediaMessages(now))
      if (op === 'changes.files')
        return {
          base: 'session-base',
          error: null,
          files: [
            { path: 'apps/mobile/src/features/session/SessionScreen.tsx', hunks: [], isNew: false },
            { path: 'apps/mobile/src/lib/computers.ts', hunks: [], isNew: true },
            {
              path: 'apps/mobile/src/lib/legacy-poll.ts',
              hunks: [],
              isNew: false,
              isDeleted: true,
            },
          ],
        }
      if (op === 'changes.diff') return { file: diffFile, error: null }
      if (op === 'files.list')
        return {
          path: '',
          entries: [
            { path: 'src', name: 'src', kind: 'directory' },
            { path: 'README.md', name: 'README.md', kind: 'file' },
            { path: 'package.json', name: 'package.json', kind: 'file' },
          ],
          error: null,
          nextCursor: null,
        }
      if (op === 'bots.get') return heraldDetails
      if (op === 'session.get' && args.sessionId === 'bot-herald')
        return {
          summary: {
            id: 'bot-herald',
            projectId: 'bot_herald01',
            title: 'Herald',
            status: 'idle',
            updatedAt: now,
          },
          session: {
            id: 'bot-herald',
            projectId: 'bot_herald01',
            title: 'Herald',
            status: 'idle',
            driverKind: 'codex',
            modelId: 'gpt-6.1-sol',
            effort: null,
            permissionMode: 'full',
            createdAt: now - 900_000,
            updatedAt: now,
          },
          seq: 2,
          messages: view === 'bot-empty' ? [] : heraldMessages,
          earlier: 0,
          pendingApprovals: [],
          pendingInputs: [],
          tasks: [],
        }
      if (op === 'session.get' && args.sessionId === 'review-aria')
        return {
          summary: app.aria,
          session: {
            ...app.aria,
            driverKind: 'codex',
            modelId: 'gpt-6.1-sol',
            effort: 'high',
            permissionMode: 'ask',
            createdAt: now - 900_000,
          },
          seq: 4,
          messages: view === 'aria-empty' ? [] : ariaMessages,
          pendingApprovals: [],
          pendingInputs: [],
          tasks: [],
        }
      if (op === 'session.get' && args.sessionId === 'work-chat')
        return conversation('work-chat', now - 372_000, [
          call('WebSearch', { query: 'Porto food market opening hours Saturday' }),
        ])
      if (op === 'session.get' && args.sessionId === 'work-shop')
        return conversation('work-shop', now - 1_325_000, [
          { type: 'text', text: 'The images are the slow part, so I am sizing them first.' },
          call('Edit', { file_path: 'src/components/ProductGrid.tsx' }),
        ])
      if (op === 'session.get' && (view === 'stream' || view === 'busy' || view === 'busy-done'))
        return busyConversation()
      if (op === 'session.get' && (args.sessionId === 'review-files' || view === 'long'))
        return finishedConversation()
      const away = app.sessions.find((row) => row.id === args.sessionId && row.archived === true)
      if (op === 'session.get' && away !== undefined) {
        const base = conversation('review-session', away.updatedAt, [])
        return { ...base, session: { ...base.session, ...away }, summary: away }
      }
      if (op === 'session.get') {
        const summary = summaries.find((s) => s.id === args.sessionId) ?? summaries[1]
        return {
          summary,
          session: {
            ...summary,
            driverKind: 'codex',
            modelId: 'gpt-6.1-sol',
            effort: 'high',
            permissionMode: 'ask',
            createdAt: now - 600_000,
          },
          seq: 2,
          messages: [
            {
              id: 'user-1',
              role: 'user',
              createdAt: now - 120_000,
              parts: [
                {
                  type: 'text',
                  text: 'Keep the composer reachable and show which computer I am using.',
                },
              ],
            },
            {
              id: 'assistant-1',
              role: 'assistant',
              createdAt: now - 115_000,
              parts: [
                {
                  type: 'tool-call',
                  callId: 'call-1',
                  name: 'Read',
                  argsJson: JSON.stringify({ path: 'apps/mobile/src/shell/AppShell.tsx' }),
                },
                {
                  type: 'tool-result',
                  callId: 'call-1',
                  resultJson: JSON.stringify('212 lines'),
                  isError: false,
                },
                {
                  type: 'tool-call',
                  callId: 'call-2',
                  name: 'Bash',
                  argsJson: JSON.stringify({ command: 'pnpm --filter @ari/mobile test' }),
                },
                {
                  type: 'tool-result',
                  callId: 'call-2',
                  resultJson: JSON.stringify('Tests 214 passed'),
                  isError: false,
                },
                {
                  type: 'text',
                  text: 'I’m checking the phone layout and reconnect states. Each computer keeps its own draft and approvals.\n\nYou can review the changed files while the task runs on Studio.',
                },
              ],
            },
          ],
          ...(view === 'workers'
            ? {
                workers: [
                  { id: 'w1', label: 'Check every link in the docs' },
                  { id: 'w2', label: 'Compare the phone and desktop tables' },
                ],
              }
            : {}),
          ...(view.startsWith('queued') ? { queuedMessages: [...waiting] } : {}),
          ...(view === 'unsent' ? { queuedMessages: [], unsentMessages: [...waiting] } : {}),
          pendingApprovals:
            attention.find((item) => item.sessionId === args.sessionId)?.pendingApprovals ?? [],
          pendingInputs:
            attention.find((item) => item.sessionId === args.sessionId)?.pendingInputs ?? [],
          tasks: view === 'stream' || view === 'agents' ? childTasks : [],
        }
      }
      return []
    },
    send: async (command: {
      op: string
      sessionId?: string
      sessionIds?: string[]
      approvalId?: string
      inputId?: string
      index?: number
    }) => {
      review.commandCalls++
      if (command.op === 'session.dequeue') {
        await new Promise((resolve) => setTimeout(resolve, 180))
        waiting.splice(command.index ?? 0, 1)
        return { ok: true }
      }
      // A new chat can be started, to see it take the new-chat screen's place and leave again.
      if (view === 'new' && command.op === 'session.create')
        return { result: { sessionId: 'review-files' } }
      if (view === 'new' && command.op === 'attachments.stage')
        return { attachments: [{ id: `staged-${review.commandCalls}`, name: 'Picture' }] }
      if (view === 'new' && command.op === 'session.prompt') return { accepted: true }
      if (/^session\.(restore|destroy|emptyArchive)$/.test(command.op)) {
        const gone = command.sessionIds ?? [command.sessionId]
        const { sessions } = app
        app = {
          ...app,
          sessions:
            command.op === 'session.restore'
              ? sessions.map((row) =>
                  row.id === command.sessionId ? { ...row, archived: false } : row,
                )
              : sessions.filter(
                  (row) => !gone.includes(row.id) && !gone.includes(row.parentSessionId ?? ''),
                ),
        }
        for (const listener of listeners) listener()
        return { deletedIds: gone }
      }
      if (command.op !== 'approval.respond' && command.op !== 'input.respond')
        throw new Error('This is a preview, so nothing was sent.')
      await new Promise((resolve) => setTimeout(resolve, Number(params.get('lag') ?? 180)))
      if (params.has('refuse'))
        throw new Error('Your computer refused that. The request has expired.')
      const at = attention.findIndex((item) => item.sessionId === command.sessionId)
      if (at >= 0) attention.splice(at, 1)
      app = {
        ...app,
        sessions: app.sessions.map((entry) =>
          entry.id === command.sessionId
            ? { ...entry, status: 'running', live: true, updatedAt: now }
            : entry,
        ),
      }
      for (const listener of listeners) listener()
      return { ok: true }
    },
  },
}
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useApp = () => useSyncExternalStore(subscribe, () => app)
export { app }

function call(name: string, args: object) {
  return { type: 'tool-call', callId: `${name}-live`, name, argsJson: JSON.stringify(args) }
}
function conversation(id: string, since: number, parts: object[], messages?: object[]) {
  const summary = summaries.find((entry) => entry.id === id)
  return {
    summary,
    session: {
      ...summary,
      driverKind: 'codex',
      modelId: 'gpt-6.1-sol',
      effort: 'high',
      permissionMode: 'ask',
      createdAt: since,
    },
    seq: 2,
    messages: messages ?? [
      {
        id: `${id}-u`,
        role: 'user',
        createdAt: since,
        parts: [{ type: 'text', text: 'Go ahead.' }],
      },
      { id: `${id}-a`, role: 'assistant', createdAt: since + 4000, parts },
    ],
    earlier: 0,
    pendingApprovals: [],
    pendingInputs: [],
    tasks: [],
  }
}
/** Two finished turns, long enough to read down through. */
function finishedConversation() {
  const base = conversation('review-files', now - 2 * hour, [])
  const done = (id: string, name: string, args: object) => [
    { type: 'tool-call', callId: id, name, argsJson: JSON.stringify(args) },
    { type: 'tool-result', callId: id, resultJson: '"ok"', isError: false },
  ]
  return {
    ...base,
    messages: [
      {
        id: 'f-u1',
        role: 'user',
        createdAt: now - 2 * hour,
        parts: [{ type: 'text', text: 'The app loses my place when the connection drops. Why?' }],
      },
      {
        id: 'f-a1',
        role: 'assistant',
        createdAt: now - 2 * hour + 60_000,
        parts: [
          ...done('1', 'Read', { path: 'src/lib/use-transcript.ts' }),
          ...done('2', 'Grep', { pattern: 'reload\\(' }),
          ...done('3', 'Read', { path: 'src/features/session/SessionScreen.tsx' }),
          ...done('4', 'Edit', { file_path: 'src/features/session/SessionScreen.tsx' }),
          ...done('5', 'Edit', { file_path: 'src/lib/use-transcript.ts' }),
          ...done('6', 'Write', { file_path: 'src/lib/resume.ts' }),
          {
            type: 'text',
            text: "Every reconnect started the session over: the screen threw away what it had and read the whole conversation again, so your place went with it.\n\n### What I changed\n\n- The screen now remembers the last thing it received.\n- After a drop it asks only for what came later.\n- If too much was missed, it reads the newest page and keeps your place in it.\n\nI tried it by cutting the connection twenty times while reading. The text did not move.\n\n```ts\nif (connection !== 'connected') return\nvoid stream.resume(lastSeq.current)\n```\n\nOne thing to know: a drop longer than an hour still reads the newest page again, because the computer only keeps an hour of history ready to send.",
          },
        ],
      },
      {
        id: 'f-u2',
        role: 'user',
        createdAt: now - 2 * hour + 300_000,
        parts: [{ type: 'text', text: 'Does it also work when I switch apps for a while?' }],
      },
      {
        id: 'f-a2',
        role: 'assistant',
        createdAt: now - 2 * hour + 320_000,
        parts: [
          ...done('7', 'Edit', { file_path: 'src/lib/app-state.tsx' }),
          {
            type: 'text',
            text: 'Yes. Coming back to the app counts as a reconnect, so it picks up where you were. I also made it check at once instead of waiting for the next try.\n\nIf the phone was away for a long time you may see a short pause while it catches up. Your place stays the same.',
          },
        ],
      },
    ],
  }
}

const STREAMED =
  'Every reconnect **started the session over**. The screen threw away what it had and read the whole conversation again, so your place went with it.\n\n### What I changed\n\n- The screen remembers the last thing it received.\n- After a drop it asks only for what came later.\n- If too much was missed, it reads the newest page.\n\n```ts\nif (connection !== "connected") return\nvoid stream.resume(lastSeq.current)\n```\n\nI tried it by cutting the connection twenty times while reading. The text did not move.'
/** The work of a long turn: many small steps with a few words between them. */
function busySteps() {
  let id = 0
  const step = (name: string, args: object, isError = false) => {
    const callId = `busy-${++id}`
    return [
      { type: 'tool-call', callId, name, argsJson: JSON.stringify(args) },
      { type: 'tool-result', callId, resultJson: JSON.stringify('ok'), isError },
    ]
  }
  const say = (text: string) => [{ type: 'text', text }]
  return [
    ...say('I’ll look at how the session reconnects first.'),
    ...['use-transcript.ts', 'session.ts', 'app-state.tsx', 'transcript.ts'].flatMap((name) =>
      step('Read', { file_path: `src/lib/${name}` }),
    ),
    ...step('Grep', { pattern: 'reload\\(', path: 'src' }),
    ...say('The reload runs on every reconnect. Checking who calls it.'),
    ...step('Bash', { command: 'git log --oneline -5' }),
    ...step('Bash', { command: 'pnpm --filter @ari/mobile test' }, true),
    ...say('One test already covers this, and it fails for the right reason.'),
    ...step('Edit', { file_path: 'src/lib/use-transcript.ts' }),
    ...step('Edit', { file_path: 'src/features/session/SessionScreen.tsx' }),
    ...step('Bash', { command: 'pnpm --filter @ari/mobile test' }),
  ]
}
let settled = false
function busyConversation() {
  const base = conversation('review-session', now - 125_000, [])
  const parts: object[] = busySteps()
  if (view === 'busy') parts.push(call('Read', { file_path: 'src/lib/resume.ts' }))
  if (settled)
    for (let step = 0; step < 6; step++)
      parts.push(call('Read', { file_path: `src/lib/file-${step}.ts` }))
  if (view === 'busy-done' || settled) parts.push({ type: 'text', text: STREAMED })
  return {
    ...base,
    ...(settled ? { seq: 1000 } : {}),
    session: { ...base.session, status: view === 'busy-done' || settled ? 'idle' : 'running' },
    messages: [
      {
        id: 'busy-u',
        role: 'user',
        createdAt: now - 125_000,
        parts: [{ type: 'text', text: 'The app loses my place when the connection drops. Why?' }],
      },
      { id: 'busy-a', role: 'assistant', createdAt: now - 120_000, parts },
    ],
  }
}
/** Quick steps, then the answer in uneven bursts, as a real agent sends them. */
function streamTurn(onFrame: (frame: unknown) => void) {
  let seq = 2
  const timers: ReturnType<typeof setTimeout>[] = []
  const send = (at: number, part: object) =>
    timers.push(
      setTimeout(
        () =>
          onFrame({
            type: 'events.frame',
            events: [
              {
                seq: ++seq,
                event: {
                  type: 'assistant.parts.appended',
                  messageId: 'busy-a',
                  parts: [part],
                  at: now,
                },
              },
            ],
          }),
        at,
      ),
    )
  for (let step = 0; step < 6; step++) {
    const callId = `live-${step}`
    const argsJson = JSON.stringify({ file_path: `src/lib/file-${step}.ts` })
    send(300 + step * 150, { type: 'tool-call', callId, name: 'Read', argsJson })
    send(380 + step * 150, { type: 'tool-result', callId, resultJson: '"ok"', isError: false })
  }
  for (let from = 0; from < STREAMED.length; from += 60)
    send(1500 + (from / 60) * 220, { type: 'text', text: STREAMED.slice(from, from + 60) })
  timers.push(
    setTimeout(() => {
      settled = true
      onFrame({ type: 'events.frame', events: [{ seq: ++seq, event: { type: 'turn.settled' } }] })
    }, 4600),
  )
  return () => timers.forEach(clearTimeout)
}

function child(title: string, workState: string, report: string | null = null): object {
  return {
    sessionId: `child-${title}`,
    parentSessionId: 'review-session',
    title,
    role: 'general',
    driverKind: 'claude',
    modelId: null,
    workState,
    blockedOn: null,
    queuedMessages: 0,
    latestTurn: null,
    report,
    reportTruncated: false,
    delivered: true,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
    workspaceKind: 'managed-worktree',
    branch: null,
  }
}
const childTasks = [
  child('Desktop effort slider', 'working'),
  child('Check the archived list', 'working'),
  child('Provider icons', 'result_available', 'The icons are shared by both apps now.'),
]
