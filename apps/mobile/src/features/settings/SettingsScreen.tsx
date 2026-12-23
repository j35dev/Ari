import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, LogOut } from 'lucide-react'
import { useTheme } from '@ari/ui/theme-provider'
import { themeList } from '@ari/ui/themes'
import { BottomSheet } from '../../components/ui'
import { ThemePicker } from '../../components/ThemePicker'
import { useApp } from '../../lib/app-state'
import { connectionLabel, relativeTime } from '../../lib/format'
import { connectRequest, IS_CONNECT_BUILD, type ConnectAccount } from '../../lib/connect'
import { archivedChats } from '../../lib/archive'
import { OwnerAccess } from '../connect/OwnerAccess'
import { ComputerSwitcher } from '../computers/ComputerSwitcher'
import { NotificationsRow } from './Notifications'

const UsageSheet = lazy(async () => {
  const module = await import('../usage/UsageSheet')
  return { default: module.UsageSheet }
})

/** What people change comes first; how the connection works waits below, folded. */
export function SettingsScreen({
  onBack,
  onArchived,
}: {
  onBack: () => void
  onArchived: () => void
}): ReactNode {
  const app = useApp()
  const archived = archivedChats(app.sessions).length
  const { mode } = useTheme()
  const [open, setOpen] = useState<'theme' | 'usage' | 'computers' | 'rename' | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [label, setLabel] = useState(app.activeComputer?.name ?? '')
  const installed = window.matchMedia('(display-mode: standalone)').matches
  async function forget(): Promise<void> {
    setBusy(true)
    try {
      await app.forget()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not forget this computer.')
    } finally {
      setBusy(false)
    }
  }
  async function logout(): Promise<void> {
    setBusy(true)
    try {
      const account = await connectRequest<ConnectAccount>('/me')
      await connectRequest('/auth/logout', { body: {}, csrfToken: account.csrfToken })
      app.changeComputer()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not sign out.')
    } finally {
      setBusy(false)
    }
  }
  const features = [
    { op: 'session.prompt', label: 'Start and guide tasks' },
    { op: 'approval.respond', label: 'Answer what needs you' },
    { op: 'aria.open', label: 'Talk to Aria' },
    { op: 'changes.diff', label: 'See what changed' },
    { op: 'files.read', label: 'Look through files' },
    { op: 'terminal.create', label: 'Use the terminal' },
    { op: 'usage.allowance', label: 'See usage' },
  ].filter((item) => app.session?.supports(item.op))
  const connected = app.connection === 'connected'
  const trying = app.connection === 'connecting' || app.connection === 'reconnecting'
  const host = app.activeComputer?.name ?? 'Your computer'
  const theme =
    mode === 'system' ? 'Same as this phone' : themeList.find((entry) => entry.id === mode)?.label
  const reconnect = (): void => {
    void app
      .reconnect()
      .catch((error: unknown) =>
        setFailure(error instanceof Error ? error.message : 'Could not reconnect.'),
      )
  }
  return (
    <div className="h-full overflow-y-auto overscroll-contain px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(0.25rem,env(safe-area-inset-top))]">
      <header className="-ml-2.5 flex h-12 items-center">
        <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
          <ChevronLeft size={24} strokeWidth={1.9} />
        </button>
        <h1 className="text-[16px] font-semibold tracking-[-0.02em]">Settings</h1>
      </header>

      <ul className="list-group mt-3">
        <li>
          <NotificationsRow />
        </li>
        <li>
          <button type="button" className="settings-row" onClick={() => setOpen('theme')}>
            <span className="flex-1">Theme</span>
            <span className="text-fg-subtle">{theme}</span>
            <ChevronRight size={16} aria-hidden className="-ml-1 text-fg-subtle" />
          </button>
        </li>
        {app.session?.supports('usage.allowance') === true && (
          <li>
            <button
              type="button"
              className="settings-row"
              disabled={!connected}
              onClick={() => setOpen('usage')}
            >
              <span className="flex-1">Usage</span>
              <span className="text-fg-subtle">Limits and resets</span>
              <ChevronRight size={16} aria-hidden className="-ml-1 text-fg-subtle" />
            </button>
          </li>
        )}
        <li>
          <button type="button" className="settings-row" onClick={onArchived}>
            <span className="flex-1">Archived chats</span>
            <span className="tabular-nums text-fg-subtle">{archived > 0 ? archived : 'None'}</span>
            <ChevronRight size={16} aria-hidden className="-ml-1 text-fg-subtle" />
          </button>
        </li>
      </ul>

      <h2 className="section-label mt-7 px-4">Computer</h2>
      <ul className="list-group">
        <li className="flex items-center pr-2">
          <button
            type="button"
            className="settings-row min-h-[60px] min-w-0"
            aria-label={`Switch computer: ${host}`}
            aria-haspopup="dialog"
            onClick={() => (IS_CONNECT_BUILD ? app.changeComputer() : setOpen('computers'))}
          >
            <span
              aria-hidden
              className={`size-2 shrink-0 rounded-full ${connected ? 'bg-success' : trying ? 'status-pulse bg-warning' : 'bg-warning'}`}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{host}</span>
              <span className="mt-0.5 block text-[13px] text-fg-subtle">
                {connectionLabel(app.connection)}
                {!connected && app.lastSyncedAt !== null
                  ? `, seen ${relativeTime(app.lastSyncedAt)}`
                  : ''}
              </span>
            </span>
            {connected && <ChevronRight size={16} aria-hidden className="mr-0.5 text-fg-subtle" />}
          </button>
          {!connected && (
            <button
              type="button"
              className="min-h-11 shrink-0 px-2 text-[15px] font-medium disabled:opacity-40"
              disabled={app.refreshing || busy || trying}
              onClick={reconnect}
            >
              Reconnect
            </button>
          )}
        </li>
        {app.origin !== null && (
          <li>
            <button
              type="button"
              className="settings-row"
              onClick={() => {
                setLabel(app.activeComputer?.name ?? '')
                setOpen('rename')
              }}
            >
              <span className="flex-1">Rename</span>
              <ChevronRight size={16} aria-hidden className="text-fg-subtle" />
            </button>
          </li>
        )}
        <li>
          <button
            type="button"
            className="settings-row text-danger"
            onClick={() => setConfirming(true)}
          >
            Forget this computer
          </button>
        </li>
      </ul>

      {!installed && (
        <p className="mt-7 px-4 text-[14px] leading-relaxed text-fg-muted">
          <span className="font-medium text-fg">Put Ari on your home screen.</span>{' '}
          {/iPhone|iPad/.test(navigator.userAgent)
            ? 'In Safari, choose Share, then Add to Home Screen.'
            : 'Open your browser’s menu and choose Install app.'}{' '}
          It opens full screen and can notify you.
        </p>
      )}
      {IS_CONNECT_BUILD && <OwnerAccess />}
      {failure !== null && (
        <p role="alert" className="error-banner">
          {failure}
        </p>
      )}
      <details className="group mt-5">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 px-4 text-[14px] text-fg-subtle">
          About this connection
          <ChevronRight size={14} aria-hidden className="group-open:rotate-90" />
        </summary>
        <div className="px-4 text-[14px] leading-relaxed text-fg-muted">
          <p>This phone can:</p>
          <ul className="mt-1">
            {features.map((item) => (
              <li key={item.op} className="flex items-center gap-2 py-1">
                <Check size={15} aria-hidden className="shrink-0 text-success" />
                {item.label}
              </li>
            ))}
          </ul>
          <p className="mt-3">
            It sees {app.projects.length} {app.projects.length === 1 ? 'project' : 'projects'}. The
            terminal is allowed separately, and you can disconnect this phone from your computer at
            any time.
          </p>
          <button
            type="button"
            className="-ml-1 min-h-11 px-1 font-medium text-fg disabled:opacity-40"
            disabled={app.refreshing || busy || trying}
            onClick={reconnect}
          >
            Connect again
          </button>
          <dl className="mt-2 space-y-1 break-all text-[12px] text-fg-subtle">
            <dt className="font-medium">Link</dt>
            <dd>{app.origin}</dd>
            <dt className="pt-2 font-medium">This phone</dt>
            <dd>{app.session?.deviceId ?? 'Not connected'}</dd>
            <dt className="pt-2 font-medium">Allowed requests</dt>
            <dd className="font-mono text-[11px]">{app.capabilities.join(', ')}</dd>
          </dl>
        </div>
      </details>
      {IS_CONNECT_BUILD && (
        <button
          type="button"
          className="settings-row mt-3 gap-2 text-fg-muted"
          disabled={busy}
          onClick={() => void logout()}
        >
          <LogOut size={16} aria-hidden />
          Sign out of Ari Connect
        </button>
      )}
      {open === 'theme' && (
        <BottomSheet title="Theme" onClose={() => setOpen(null)}>
          <div className="pb-4 pt-1">
            <ThemePicker />
          </div>
        </BottomSheet>
      )}
      {open === 'usage' && (
        <Suspense fallback={null}>
          <UsageSheet onClose={() => setOpen(null)} />
        </Suspense>
      )}
      {open === 'computers' && <ComputerSwitcher onClose={() => setOpen(null)} />}
      {open === 'rename' && (
        <BottomSheet title="Rename this computer" onClose={() => setOpen(null)}>
          <form
            className="flex gap-2 py-2"
            onSubmit={(event) => {
              event.preventDefault()
              try {
                app.renameComputer(app.origin!, label)
                setOpen(null)
              } catch (error) {
                setFailure(
                  error instanceof Error ? error.message : 'Could not rename this computer.',
                )
              }
            }}
          >
            <input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              aria-label="Computer name"
              maxLength={80}
              className="computer-field min-w-0 flex-1"
            />
            <button type="submit" className="answer-button answer-primary" disabled={!label.trim()}>
              Save
            </button>
          </form>
        </BottomSheet>
      )}
      {confirming && (
        <BottomSheet title="Forget this computer?" onClose={() => setConfirming(false)}>
          <p className="py-2 text-[16px] leading-relaxed text-fg-muted">
            This phone will need a new code to connect again. Nothing on your computer is deleted.
          </p>
          <div className="mt-3 flex gap-2.5 pb-1">
            <button
              type="button"
              className="answer-button flex-1"
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              Keep it
            </button>
            <button
              type="button"
              className="answer-button answer-primary flex-1 bg-danger"
              onClick={() => void forget()}
              disabled={busy}
            >
              {busy ? 'Forgetting…' : 'Forget'}
            </button>
          </div>
        </BottomSheet>
      )}
    </div>
  )
}
