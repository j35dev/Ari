import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Switch } from '@ari/ui/switch'
import { coworkInviteLink, type CoworkHostView } from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, quietButton } from '../../lib/recipes'
import { coworkOp, errorText, useCowork } from '../cowork/cowork-store'
import { useCoworkHost } from '../cowork/use-cowork-host'
import { SettingsPage } from './SettingsPage'
import { SettingsRow } from './SettingsRow'
import { NamedTunnelForm } from './NamedTunnelForm'
import { SettingsSection } from './SettingsSection'

function hostHint(host: CoworkHostView | null): string {
  if (!host?.enabled)
    return 'Teammates connect to this computer while Ari is open. Only you can create teams on it.'
  if (host.status === 'running')
    return `Running on port ${String(host.port ?? '')}. It starts with Ari and stops when Ari quits.`
  if (host.status === 'failed') return host.error ?? 'The team server stopped.'
  return 'Starting…'
}

function internetHint(host: CoworkHostView): string {
  const internet = host.internet
  if (internet.mode === 'off')
    return 'Ari downloads Cloudflare’s tunnel and gives this server an https address anyone can reach. Invites still decide who gets in.'
  if (internet.status === 'downloading') return 'Downloading Cloudflare’s tunnel…'
  if (internet.status === 'failed') return internet.error ?? 'The tunnel stopped.'
  if (internet.status !== 'online') return 'Connecting to Cloudflare…'
  return internet.mode === 'quick'
    ? 'This address changes each time Ari starts. Your teams follow it; teammates choose Change server address in the team menu.'
    : 'Your own Cloudflare tunnel, at an address that does not change.'
}

/** An address with a copy button, in the mono face people paste from. */
function CopyText({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex min-w-0 items-center gap-2">
      <code className="min-w-0 truncate font-mono text-[12px] text-fg-muted">{value}</code>
      <button
        type="button"
        aria-label={`Copy ${label}`}
        title="Copy"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }}
        className={cx(quietButton, 'h-7 w-7 shrink-0 px-0')}
      >
        {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
      </button>
    </div>
  )
}

/** Teams on the server this computer hosts, with a fresh invite a click away. */
function HostedTeams({ share }: { share: string }) {
  const { connections } = useCowork()
  const hosted = connections?.filter((connection) => connection.server === share) ?? []
  const [copied, setCopied] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (hosted.length === 0) return null
  return (
    <SettingsSection
      title="Teams on this computer"
      description="An invite link works for a week. Make a new one whenever you need it."
    >
      {hosted.map((connection) => (
        <SettingsRow key={connection.teamId} label={connection.teamName}>
          <button
            type="button"
            disabled={connection.status !== 'online'}
            onClick={() => {
              setError(null)
              coworkOp(connection.teamId, { op: 'invite.create' })
                .then((invite) =>
                  navigator.clipboard.writeText(coworkInviteLink(connection.server, invite.code)),
                )
                .then(() => {
                  setCopied(connection.teamId)
                  setTimeout(() => setCopied(null), 1500)
                })
                .catch((reason: unknown) => setError(errorText(reason)))
            }}
            className={outlineButton}
          >
            {copied === connection.teamId ? (
              <Check size={13} aria-hidden />
            ) : (
              <Copy size={13} aria-hidden />
            )}
            {copied === connection.teamId ? 'Copied' : 'Copy invite link'}
          </button>
        </SettingsRow>
      ))}
      {error ? <p className="px-4 py-3 text-[12.5px] text-danger">{error}</p> : null}
    </SettingsSection>
  )
}

/** Settings → Team: hosting a team server on this computer, and how people reach it. */
export function TeamSettings() {
  const host = useCoworkHost()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [namedForm, setNamedForm] = useState(false)

  async function run(work: () => Promise<unknown>): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      await work()
      return true
    } catch (reason) {
      setError(errorText(reason))
      return false
    } finally {
      setBusy(false)
    }
  }

  const running = host?.status === 'running'
  const internet = host?.internet

  return (
    <SettingsPage
      id="settings-team"
      title="Team"
      description="Host a team server on this computer, so teammates can join without anything else to run."
    >
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <SettingsSection title="Hosting">
        <SettingsRow label="Host a team server on this computer" hint={hostHint(host)}>
          <Switch
            aria-label="Host a team server on this computer"
            checked={host?.enabled ?? false}
            disabled={!host || busy}
            onCheckedChange={(enabled) =>
              void run(() => rpc.invoke('cowork.host.set', { enabled }))
            }
          />
        </SettingsRow>
        {host?.enabled && running ? (
          <SettingsRow
            label="On your network"
            hint={
              host.lan.length > 0
                ? 'People on the same network can use this. Your computer may ask to let Ari accept connections.'
                : 'This computer is not on a network right now.'
            }
          >
            <div className="flex min-w-0 flex-col items-end gap-0.5">
              {host.lan.map((address) => (
                <CopyText key={address} label={`network address ${address}`} value={address} />
              ))}
            </div>
          </SettingsRow>
        ) : null}
      </SettingsSection>

      {host?.enabled && internet ? (
        <SettingsSection title="Over the internet">
          <SettingsRow label="Reachable over the internet" hint={internetHint(host)}>
            <Switch
              aria-label="Reachable over the internet"
              checked={internet.mode !== 'off'}
              disabled={busy}
              onCheckedChange={(on) =>
                void run(() =>
                  rpc.invoke('cowork.host.set', {
                    internet: on ? (internet.hasToken ? 'named' : 'quick') : 'off',
                  }),
                )
              }
            />
          </SettingsRow>
          {internet.mode !== 'off' && internet.address ? (
            <SettingsRow label="Internet address">
              <CopyText label="internet address" value={internet.address} />
            </SettingsRow>
          ) : null}
          {namedForm ? (
            <NamedTunnelForm
              port={host.port ?? 7420}
              address={internet.namedAddress ?? null}
              hasToken={internet.hasToken}
              placeholder="https://team.example.com"
              save={async (named) => {
                const saved = await run(() =>
                  rpc.invoke('cowork.host.set', { internet: 'named', named }),
                )
                if (saved) setNamedForm(false)
              }}
              onCancel={() => setNamedForm(false)}
            />
          ) : (
            <SettingsRow
              label="Your own Cloudflare tunnel"
              hint={
                internet.mode === 'named'
                  ? `In use, at ${internet.namedAddress ?? ''}.`
                  : 'For an address that never changes, on a domain you have in Cloudflare.'
              }
            >
              {internet.mode === 'named' ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(() => rpc.invoke('cowork.host.set', { internet: 'quick' }))
                  }
                  className={quietButton}
                >
                  Use a quick address
                </button>
              ) : null}
              <button type="button" onClick={() => setNamedForm(true)} className={outlineButton}>
                {internet.hasToken ? 'Change' : 'Set up'}
              </button>
            </SettingsRow>
          )}
        </SettingsSection>
      ) : null}

      {host?.enabled && host.share ? <HostedTeams share={host.share} /> : null}
    </SettingsPage>
  )
}
