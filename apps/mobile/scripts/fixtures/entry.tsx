import { createRoot } from 'react-dom/client'
import '@ari/ui/fonts'
import { ThemeProvider } from '@ari/ui/theme-provider'
import { AppShell } from '../../src/shell/AppShell'
import { Arrival } from '../../src/features/pair/Arrival'
import { PairScreen } from '../../src/features/pair/PairScreen'
import { ForkSheet } from '../../src/features/session/ForkSheet'
import { ReviewIntegration } from '../../src/features/session/ReviewIntegration'
import { Terminal } from '../../src/features/session/Terminal'
import { ForkRequestStore } from '../../src/features/session/fork-request'
import { writePending } from '../../src/lib/draft'
import { writeCreation } from '../../src/lib/new-session'
import { writeIntegration } from '../../src/lib/integration-review'
import { writeTerminalState } from '../../src/lib/terminal-state'
import { view, app } from './app-state'
import '../../src/styles/index.css'

const theme =
  new URLSearchParams(location.search).get('theme') === 'light' ? 'porcelain' : 'obsidian'
localStorage.setItem('ari.theme', JSON.stringify({ mode: theme }))
document.documentElement.dataset.ariTheme = theme
sessionStorage.setItem(
  `ari.draft:${app.origin}:fixture-phone:review-session`,
  'Keep the draft on Studio while I switch computers.',
)
// Two chats that finished while the phone was away.
localStorage.setItem(
  `ari.finished:${app.origin}`,
  JSON.stringify({ running: [], fresh: ['review-files', 'past-1'] }),
)
const noAction = () => {}
if (view === 'sending' || view === 'unconfirmed')
  writePending(app.origin, 'fixture-phone', 'review-files', [
    {
      key: 'original-prompt',
      text: 'Then run the mobile checks once more, please.',
      mode: 'send',
      attachmentIds: [],
      after: 'f-a2',
    },
  ])
if (view === 'new-uncertain')
  writeCreation(app.origin, 'fixture-phone', {
    key: 'original-create',
    projectId: 'ari',
    driverKind: 'codex',
    modelId: '',
    effort: null,
    permissionMode: null,
    draft: 'Create this task once on Studio.',
  })
if (view === 'fork-uncertain')
  new ForkRequestStore(app.origin, 'fixture-phone', 'review-session').write({
    key: 'original-fork',
    title: 'Check phone recovery',
    driverKind: 'codex',
  })
if (view === 'integration-uncertain')
  writeIntegration(app.origin, 'fixture-phone', 'review-session', {
    key: 'original-integration',
    preview: {
      sessionId: 'review-session',
      parentSessionId: 'parent-session',
      snapshotCommit: 'a'.repeat(40),
      expectedParentSnapshot: 'b'.repeat(40),
      files: [
        {
          path: 'apps/mobile/src/lib/command-outcome.ts',
          status: 'modified',
          additions: 28,
          deletions: 0,
          binary: false,
        },
      ],
    },
  })
if (view === 'terminal-uncertain')
  writeTerminalState(app.origin, 'fixture-phone', 'review-session', {
    terminalId: null,
    creationKey: 'original-terminal',
    closed: false,
  })
// Everything the app routes to is shot inside the real shell, bar and layers included.
const routes: Record<string, string> = {
  session: '?session=review-session',
  busy: '?session=review-session',
  'busy-done': '?session=review-session',
  stream: '?session=review-session',
  agents: '?session=review-session',
  queued: '?session=review-session',
  'queued-two': '?session=review-session',
  unsent: '?session=review-session',
  sending: '?session=review-files',
  unconfirmed: '?session=review-files',
  offline: '?session=review-session',
  workers: '?session=review-docs',
  approval: '?session=review-approval',
  question: '?session=review-question',
  long: '?session=review-files',
  media: '?session=review-media',
  'media-old': '?session=review-media',
  aria: '?view=aria',
  'aria-empty': '?view=aria',
  bots: '?view=bots',
  'bots-empty': '?view=bots',
  bot: '?view=bots&bot=bot_herald01',
  'bot-empty': '?view=bots&bot=bot_herald01',
  settings: '?view=settings',
  search: '?view=search',
  new: '?view=new',
  'new-uncertain': '?view=new',
  'new-empty': '?view=new',
}
const content =
  view === 'fork-uncertain' ? (
    <ForkSheet
      parent={{
        id: 'review-session',
        projectId: 'ari',
        title: 'Mobile recovery',
        driverKind: 'codex',
        modelId: null,
        permissionMode: 'ask',
        status: 'idle',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }}
      onClose={noAction}
      onForked={noAction}
    />
  ) : view === 'integration-uncertain' ? (
    <div className="p-4">
      <ReviewIntegration sessionId="review-session" onChanged={async () => {}} />
    </div>
  ) : view === 'terminal-uncertain' ? (
    <div className="h-full p-4">
      <Terminal sessionId="review-session" active />
    </div>
  ) : view === 'pair' || view === 'pair-lost' ? (
    <PairScreen invitationId={null} onInvitation={noAction} />
  ) : view === 'pair-code' ? (
    <PairScreen invitationId="inv_preview" onInvitation={noAction} />
  ) : view === 'arrival' ? (
    <>
      <AppShell />
      <Arrival computer="Studio" onDone={noAction} />
    </>
  ) : (
    <AppShell />
  )
history.replaceState(null, '', `${location.pathname}${routes[view] ?? ''}`)
createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <div className="mobile-shell">{content}</div>
  </ThemeProvider>,
)
