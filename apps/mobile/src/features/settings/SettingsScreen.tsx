import { useState, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, LogOut, RefreshCw } from 'lucide-react'
import { BottomSheet } from '../../components/ui'
import { ThemePicker } from '../../components/ThemePicker'
import { useApp } from '../../lib/app-state'
import { connectionLabel, relativeTime } from '../../lib/format'
import { connectRequest, IS_CONNECT_BUILD, type ConnectAccount } from '../../lib/connect'
import { OwnerAccess } from '../connect/OwnerAccess'
import { ComputerButton } from '../computers/ComputerSwitcher'
import { NotificationsCard } from './Notifications'

/** Connection, appearance, and access are presented in everyday language. */
export function SettingsScreen({ onBack }: { onBack: () => void }): ReactNode {
  const app = useApp()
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
    { op: 'approval.respond', label: 'Answer approvals and questions' },
    { op: 'aria.open', label: 'Talk to Aria' },
    { op: 'changes.diff', label: 'Review code changes' },
    { op: 'files.read', label: 'Browse workspace files' },
    { op: 'terminal.create', label: 'Use an approved terminal' },
    { op: 'usage.allowance', label: 'See provider usage' },
  ].filter((item) => app.session?.supports(item.op))
  const connected = app.connection === 'connected'
  return (
    <div className="h-full overflow-y-auto px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))]">
      <header className="-ml-2 flex items-center gap-1">
        <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
          <ChevronLeft size={24} />
        </button>
        <h1 className="text-[17px] font-semibold tracking-tight">Settings</h1>
      </header>

      <h2 className="section-label mt-5 px-1">Computer</h2>
      <div className="mb-2">
        <ComputerButton />
      </div>
      <ul className="list-group">
        <li className="settings-row">
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${connected ? 'bg-success' : 'bg-warning'}`}
          />
          <span className="min-w-0 flex-1">
            <span className="block">{connectionLabel(app.connection)}</span>
            <span className="mt-0.5 block text-xs text-fg-subtle">
              {app.lastSyncedAt === null
                ? 'Waiting for the first sync'
                : `Last synced ${relativeTime(app.lastSyncedAt)}`}
            </span>
          </span>
          <button
            type="button"
            className="flex min-h-11 shrink-0 items-center gap-1.5 text-[13px] text-fg-muted disabled:opacity-40"
            disabled={app.refreshing || busy}
            onClick={() => {
              void app
                .reconnect()
                .catch((error: unknown) =>
                  setFailure(error instanceof Error ? error.message : 'Could not reconnect.'),
                )
            }}
          >
            <RefreshCw size={14} aria-hidden />
            Reconnect
          </button>
        </li>
        <li className="settings-row">
          <span className="flex-1">Reached over</span>
          <span className="text-[13px] text-fg-muted">
            {IS_CONNECT_BUILD ? 'Ari Connect' : 'Your private network'}
          </span>
        </li>
        {app.origin !== null && (
          <li>
            <details>
              <summary className="settings-row cursor-pointer list-none">
                <span className="flex-1">Rename this computer</span>
                <ChevronRight size={16} aria-hidden className="text-fg-subtle" />
              </summary>
              <form
                className="flex gap-2 px-4 pb-4"
                onSubmit={(event) => {
                  event.preventDefault()
                  try {
                    app.renameComputer(app.origin!, label)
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
                <button type="submit" className="secondary-button" disabled={!label.trim()}>
                  Save
                </button>
              </form>
            </details>
          </li>
        )}
        {IS_CONNECT_BUILD && (
          <li>
            <button type="button" className="settings-row" onClick={app.changeComputer}>
              <span className="flex-1">Switch computer</span>
              <ChevronRight size={16} aria-hidden className="text-fg-subtle" />
            </button>
          </li>
        )}
      </ul>

      <div className="mt-6">
        <NotificationsCard />
      </div>

      <h2 className="section-label mt-6 px-1">Appearance</h2>
      <details className="rounded-2xl bg-surface-1">
        <summary className="settings-row cursor-pointer list-none">
          <span className="flex-1">Theme</span>
          <ChevronRight size={16} aria-hidden className="text-fg-subtle" />
        </summary>
        <div className="px-4 pb-4">
          <ThemePicker />
        </div>
      </details>

      <h2 className="section-label mt-6 px-1">What this phone can do</h2>
      <ul className="list-group">
        {features.map((item) => (
          <li key={item.op} className="settings-row min-h-11 py-2.5 text-sm">
            <Check size={15} aria-hidden className="shrink-0 text-success" />
            {item.label}
          </li>
        ))}
      </ul>
      <p className="mt-2 px-1 text-xs leading-relaxed text-fg-subtle">
        {app.projects.length} {app.projects.length === 1 ? 'project is' : 'projects are'} shared
        with this phone. Terminal access needs its own permission, and you can revoke this phone
        from the computer at any time.
      </p>

      {!installed && (
        <>
          <h2 className="section-label mt-6 px-1">Home screen</h2>
          <div className="rounded-2xl bg-surface-1 px-4 py-3.5">
            <p className="text-[15px]">Add Ari to your home screen</p>
            <p className="mt-1 text-[13px] leading-relaxed text-fg-muted">
              {/iPhone|iPad/.test(navigator.userAgent)
                ? 'In Safari, open Share, then Add to Home Screen.'
                : 'Open your browser menu and choose Install app or Add to Home Screen.'}{' '}
              Ari then opens full screen and can notify you.
            </p>
          </div>
        </>
      )}
      {IS_CONNECT_BUILD && <OwnerAccess />}
      {failure !== null && (
        <p role="alert" className="error-banner">
          {failure}
        </p>
      )}
      <details className="mt-6">
        <summary className="min-h-11 cursor-pointer px-1 py-3 text-xs text-fg-subtle">
          Connection diagnostics
        </summary>
        <dl className="space-y-2 break-all rounded-2xl bg-surface-1 p-4 text-[11px] text-fg-muted">
          <dt>Gateway</dt>
          <dd>{app.origin}</dd>
          <dt>Device ID</dt>
          <dd>{app.session?.deviceId ?? 'Not paired'}</dd>
          <dt>Available operations</dt>
          <dd className="font-mono">{app.capabilities.join(', ')}</dd>
        </dl>
      </details>
      <ul className="list-group mt-4">
        <li>
          <button
            type="button"
            className="settings-row justify-center text-danger"
            onClick={() => setConfirming(true)}
          >
            Forget this computer
          </button>
        </li>
        {IS_CONNECT_BUILD && (
          <li>
            <button
              type="button"
              className="settings-row justify-center gap-2 text-fg-muted"
              disabled={busy}
              onClick={() => void logout()}
            >
              <LogOut size={15} aria-hidden />
              Sign out of Ari Connect
            </button>
          </li>
        )}
      </ul>
      {confirming && (
        <BottomSheet title="Forget this computer?" onClose={() => setConfirming(false)}>
          <p className="py-3 text-sm leading-relaxed text-fg-muted">
            This removes this computer's device key from your phone. You'll need a fresh pairing
            code to connect again. Other computers keep their own keys.
          </p>
          <div className="mt-3 flex gap-3">
            <button
              type="button"
              className="secondary-button flex-1"
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              Keep it
            </button>
            <button
              type="button"
              className="primary-button flex-1 bg-danger"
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
