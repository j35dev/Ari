// Capture-only adapter. No production entry imports this module.
/* eslint-disable @typescript-eslint/require-await -- Local synthetic responses. */
import { RemoteError } from '../../src/lib/gateway-client'
import { bots, heraldDetails, heraldMessages } from './bots'
const params = new URLSearchParams(location.search)
export const view = params.get('view') ?? 'home'
const review = { commandCalls: 0, receiptQueries: 0 }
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
const summaries = [
  {
    id: 'review-approval',
    projectId: 'ari',
    title: 'Review mobile access',
    status: 'waiting-approval',
    createdBy: { kind: 'session', sessionId: 'review-aria' },
    updatedAt: now - 60_000,
  },
  {
    id: 'review-session',
    projectId: 'ari',
    title: 'Make the phone workspace easier to use',
    status: 'running',
    createdBy: { kind: 'session', sessionId: 'review-aria' },
    updatedAt: now - 120_000,
  },
  {
    id: 'review-docs',
    projectId: 'docs',
    title: 'Update the setup guide',
    status: 'idle',
    pinned: true,
    updatedAt: now - 3600_000,
  },
  {
    id: 'review-files',
    projectId: 'ari',
    title: 'Check reconnect behavior',
    status: 'idle',
    createdBy: { kind: 'session', sessionId: 'review-aria' },
    updatedAt: now - 7200_000,
  },
  {
    id: 'review-release',
    projectId: 'ari',
    title: 'Draft the 0.4.2 release notes',
    status: 'error',
    updatedAt: now - 5400_000,
  },
]
const ariaSummary = {
  id: 'review-aria',
  projectId: 'helm',
  title: 'Aria',
  status: view === 'aria' ? 'running' : 'idle',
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
        { type: 'context', content: '  const stream = useSessionStream(sessionId)', oldLineNo: 212, newLineNo: 212 },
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
const capabilities = [
  'project.list',
  'session.list',
  'session.get',
  'attention.list',
  'session.create',
  'session.prompt',
  'session.queue',
  'session.steer',
  'session.interrupt',
  'session.update',
  'approval.respond',
  'input.respond',
  'changes.files',
  'changes.diff',
  'files.list',
  'files.read',
  'attachments.stage',
  'push.key',
  'push.subscribe',
  'push.unsubscribe',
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
export const app = {
  origin: 'https://studio.my-tailnet.ts.net:8443',
  booted: true,
  connection: view === 'offline' ? 'unreachable' : 'connected',
  capabilities,
  projects:
    view === 'new-empty'
      ? []
      : [
          { id: 'ari', name: 'Ari' },
          { id: 'docs', name: 'Documentation' },
        ],
  sessions: view === 'empty' ? [] : summaries,
  aria: view === 'aria-empty' ? { ...ariaSummary, status: 'idle' } : ariaSummary,
  bots: view === 'bots-empty' ? [] : bots,
  botsOffered: view !== 'home-plain',
  wake: 0,
  openAria: async () => 'review-aria',
  newAriaChat: async () => 'review-aria',
  catalog: {
    providers: [
      {
        driverKind: 'codex',
        available: true,
        models: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }],
        efforts: [{ id: 'high', label: 'High', current: true }],
        modes: [],
      },
    ],
  },
  error:
    view === 'error'
      ? 'The computer could not refresh sessions. Your draft is saved on this phone.'
      : null,
  refreshing: false,
  lastSyncedAt: now - 45_000,
  pairingCode: null,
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
  reconnect: async () => {},
  forget: async () => {},
  pair: async () => {},
  rememberOrigin: () => {},
  chooseComputer: () => {},
  changeComputer: () => {},
  session: {
    deviceId: 'fixture-phone',
    usable: view !== 'offline',
    allowTerminal: view === 'terminal-uncertain',
    supports: (op: string) => capabilities.includes(op),
    watch: () => () => {},
    query: async (op: string, args: { sessionId?: string } = {}) => {
      if (op === 'command.status') {
        review.receiptQueries++
        throw new RemoteError('not_found', 'Synthetic host receipt missing', 404)
      }
      if (op === 'attention.list')
        return {
          items:
            view === 'empty'
              ? []
              : [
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
                ],
          nextCursor: null,
        }
      if (op === 'changes.files')
        return {
          base: 'session-base',
          error: null,
          files: [
            { path: 'apps/mobile/src/features/session/SessionScreen.tsx', hunks: [], isNew: false },
            { path: 'apps/mobile/src/lib/computers.ts', hunks: [], isNew: true },
            { path: 'apps/mobile/src/lib/legacy-poll.ts', hunks: [], isNew: false, isDeleted: true },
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
          summary: { id: 'bot-herald', projectId: 'bot_herald01', title: 'Herald', status: 'idle', updatedAt: now },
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
          pendingApprovals: args.sessionId === 'review-approval' ? [approval] : [],
          pendingInputs: [],
          tasks: [],
        }
      }
      return []
    },
    send: async () => {
      review.commandCalls++
      throw new Error('Read-only local review fixture')
    },
  },
}
export const useApp = () => app
