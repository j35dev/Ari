import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import type { PhoneLinkKind, PhoneLinkRoute, RemoteState } from '@ari/contracts/rpc'
import { Button } from '@ari/ui/button'
import { Switch } from '@ari/ui/switch'
import { rpc } from '../../lib/rpc'
import { NamedTunnelForm } from './NamedTunnelForm'
import { PhoneConnectPanel } from './PhoneConnectPanel'
import { PhoneDevices } from './PhoneDevices'
import { RemoteConnectSetup } from './RemoteConnectSetup'
import { RemoteTailscaleSetup } from './RemoteTailscaleSetup'
import { SettingsPage } from './SettingsPage'
import { SettingsRow } from './SettingsRow'
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_HINT_CLASS,
  SETTINGS_LABEL_CLASS,
  SettingsSection,
} from './SettingsSection'
import { usePhoneConnect } from './use-phone-connect'
import { useRemoteAccess } from './use-remote-access'
import { useEngineSettings } from './useEngineSettings'

const CLOUDFLARE_GUIDE =
  'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/'
const CONNECTOR_GUIDE =
  'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/'

const LINK_NAMES: Record<PhoneLinkKind, string> = {
  stable: 'The same link every time',
  quick: 'Quick link',
  custom: 'Your own Cloudflare address',
}

/** Using Ari from a phone: connect one, see which are connected, and how they get here. */
export function RemoteSettings() {
  const access = useRemoteAccess()
  const { remote, tailscale, connect, error, run, refresh, setRemote, setTailscale, setConnect } =
    access
  const { settings, update } = useEngineSettings()
  const [ownForm, setOwnForm] = useState(false)
  const busy = access.busy !== null
  const chosen = settings?.remote.link ?? 'none'
  const flow = usePhoneConnect({
    remote,
    tailscale,
    connect,
    remembered: chosen === 'none' ? null : chosen,
    busy,
    run,
    setRemote,
  })

  const enabled = remote?.enabled === true
  const devices = remote?.devices ?? []
  const link = remote?.link ?? null
  const current = link?.current ?? null
  const problem = error ?? remote?.error ?? null
  const active = flow.phase !== 'idle'
  const outdated = devices.filter((device) => device.oldLink === true)
  const save = (label: string, operation: () => Promise<RemoteState>, done?: () => void): void =>
    run(label, async () => {
      setRemote(await operation())
      done?.()
    })
  const openUrl = (url: string): void =>
    run('That page could not be opened', async () => {
      const result = await rpc.invoke('shell.openUrl', { url })
      if (!result.opened) throw new Error('Check your default browser, then try again.')
    })
  const toggleAccess = (on: boolean): void =>
    run(
      on ? 'Phone access could not be turned on' : 'Phone access could not be turned off',
      async () => {
        if (!on) flow.done()
        setRemote(await (on ? rpc.invoke('remote.enable', {}) : rpc.invoke('remote.disable')))
        const [tailscaleState, connectState] = await Promise.all([
          rpc.invoke('remote.tailscale.status'),
          rpc.invoke('remote.connect.status'),
        ])
        setTailscale(tailscaleState)
        setConnect(connectState)
        setRemote(await rpc.invoke('remote.status'))
      },
    )

  return (
    <SettingsPage
      id="settings-remote"
      title="Use Ari on your phone"
      description="Your phone reaches this computer whenever it is awake and Ari is open."
      actions={
        devices.length > 0 && outdated.length === 0 && !active ? (
          <Button variant="primary" disabled={busy || remote === null} onClick={flow.begin}>
            Connect a phone
          </Button>
        ) : undefined
      }
    >
      {problem !== null ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex min-w-0 flex-1 items-start gap-2.5 text-[13px] leading-5 text-danger">
            <span className="ari-status mt-[3px]" data-status="error" aria-hidden="true" />
            <span className="min-w-0">{problem}</span>
          </p>
          <Button variant="ghost" size="sm" onClick={refresh} disabled={busy}>
            Check again
          </Button>
        </div>
      ) : null}

      {remote !== null && (active || devices.length === 0) ? (
        <PhoneConnectPanel
          flow={flow}
          busy={busy}
          phones={devices.length}
          current={current?.kind ?? null}
        />
      ) : null}

      {outdated.length > 0 && !active ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-60 max-w-lg flex-1 items-start gap-2.5">
            <span className="ari-status mt-[3px]" data-status="attention" aria-hidden="true" />
            <div>
              <p className={SETTINGS_LABEL_CLASS}>This computer’s link changed</p>
              <p className={`mt-0.5 ${SETTINGS_HINT_CLASS}`}>
                {outdated.length === 1
                  ? `${outdated[0]?.displayName ?? 'Your phone'} has to scan a new code to come back.`
                  : `${outdated.length} phones have to scan a new code to come back.`}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {/* They have to scan once more either way, so this is the moment to end it. */}
            {current?.kind === 'quick' ? (
              <Button disabled={busy} onClick={() => flow.start('stable')}>
                Keep the same link
              </Button>
            ) : null}
            <Button variant="primary" disabled={busy} onClick={flow.begin}>
              Show a new code
            </Button>
          </div>
        </div>
      ) : null}

      {devices.length > 0 ? (
        <SettingsSection title="Connected devices" headingId="remote-devices-heading">
          <PhoneDevices
            devices={devices}
            disabled={busy}
            save={(deviceId, allowTerminal, done) =>
              save(
                'That access could not be saved',
                () => rpc.invoke('remote.updateDeviceGrants', { deviceId, allowTerminal }),
                done,
              )
            }
            remove={(deviceId, done) =>
              save(
                'That phone could not be removed',
                () => rpc.invoke('remote.revokeDevice', { deviceId }),
                done,
              )
            }
          />
        </SettingsSection>
      ) : null}

      {devices.length > 0 || (enabled && !active) ? (
        <SettingsSection title="This computer" headingId="remote-computer-heading">
          <SettingsRow
            label="Phone access"
            hint={
              enabled
                ? 'Turning this off disconnects every phone. They stay on the list.'
                : 'Off. Your phones cannot reach this computer.'
            }
          >
            <Switch
              checked={enabled}
              onCheckedChange={toggleAccess}
              aria-label="Phone access"
              disabled={remote === null || busy}
            />
          </SettingsRow>
          {enabled && current !== null && flow.making === null ? (
            <LinkRow
              route={current}
              replacing={link?.next != null}
              offered={outdated.length > 0}
              busy={busy}
              keep={() => flow.start('stable')}
              change={flow.choose}
              fix={() => flow.start(current.kind)}
            />
          ) : null}
          {enabled ? (
            <SettingsRow
              label="Keep this computer awake"
              hint="Phones cannot reach it while it sleeps. The screen can still turn off."
            >
              <Switch
                checked={settings?.remote.stayAwake === true}
                onCheckedChange={(stayAwake) =>
                  run('That could not be saved', async () => {
                    await update({ remote: { stayAwake } })
                  })
                }
                aria-label="Keep this computer awake"
                disabled={settings === null || busy}
              />
            </SettingsRow>
          ) : null}
        </SettingsSection>
      ) : null}

      <details className="group/advanced">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-[13px] font-medium text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring [&::-webkit-details-marker]:hidden">
          <ChevronRight
            size={14}
            aria-hidden="true"
            className="transition-transform group-open/advanced:rotate-90"
          />
          Advanced
        </summary>
        <div className={`mt-3 ${SETTINGS_CARD_CLASS}`}>
          {ownForm ? (
            <NamedTunnelForm
              port={link?.port ?? 8790}
              address={link?.custom.address ?? null}
              hasToken={link?.custom.hasToken === true}
              placeholder="https://ari.example.com"
              disabled={busy}
              note={
                <div>
                  <p className={SETTINGS_LABEL_CLASS}>Your own Cloudflare address</p>
                  <p className={`mt-0.5 ${SETTINGS_HINT_CLASS}`}>
                    You need a domain on Cloudflare.{' '}
                    <button
                      type="button"
                      onClick={() => openUrl(CLOUDFLARE_GUIDE)}
                      className="rounded-sm text-fg underline decoration-border-strong underline-offset-2 hover:decoration-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                    >
                      Open Cloudflare’s guide
                    </button>
                  </p>
                </div>
              }
              save={(named) =>
                save(
                  'That address could not be used',
                  () => rpc.invoke('remote.link.custom', named),
                  () => {
                    setOwnForm(false)
                    flow.follow('custom')
                  },
                )
              }
              onCancel={() => setOwnForm(false)}
            />
          ) : (
            <SettingsRow
              label="Your own Cloudflare address"
              hint={
                current?.kind === 'custom'
                  ? `In use, at ${link?.custom.address ?? ''}.`
                  : 'An address that never changes, on a domain you have in Cloudflare.'
              }
            >
              {link?.custom.hasToken === true && current?.kind !== 'custom' ? (
                <Button size="sm" disabled={busy} onClick={() => flow.start('custom')}>
                  Use it
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={link?.custom.hasToken === true ? 'ghost' : 'secondary'}
                disabled={busy}
                onClick={() => setOwnForm(true)}
              >
                {link?.custom.hasToken === true ? 'Change' : 'Set up'}
              </Button>
            </SettingsRow>
          )}

          <More
            label="Private Tailscale"
            hint="For phones and other computers that are signed in to your Tailscale. Nothing is public."
            inUse={flow.urls.tailscale !== null}
          >
            <RemoteTailscaleSetup
              state={tailscale}
              enabled={enabled}
              disabled={busy}
              enable={(options) =>
                run('Tailscale could not be set up', async () => {
                  const state = await rpc.invoke('remote.tailscale.enable', options)
                  setRemote(state.remote)
                  setTailscale(state.tailscale)
                })
              }
              disable={() =>
                run('Tailscale could not be stopped', async () => {
                  setTailscale(await rpc.invoke('remote.tailscale.disable'))
                  setRemote(await rpc.invoke('remote.status'))
                })
              }
              refresh={refresh}
            />
            {!enabled ? (
              <p className={`mt-3 ${SETTINGS_HINT_CLASS}`}>
                Phone access is off.{' '}
                <Button
                  size="sm"
                  disabled={busy || remote === null}
                  onClick={() => toggleAccess(true)}
                >
                  Turn it on
                </Button>
              </p>
            ) : flow.urls.tailscale !== null ? (
              <Button
                className="mt-3"
                variant="primary"
                disabled={busy}
                onClick={() => flow.invite('tailscale')}
              >
                Show a private code
              </Button>
            ) : null}
          </More>

          <More
            label="Ari Connect"
            hint="An account-managed link. You need an invitation."
            inUse={flow.urls.connect !== null}
          >
            {connect === null ? (
              <p role="status" className={SETTINGS_HINT_CLASS}>
                Checking Ari Connect…
              </p>
            ) : (
              <RemoteConnectSetup
                key={connect.origin ?? 'unconfigured'}
                state={connect}
                disabled={busy}
                enabled={enabled}
                configure={(origin) =>
                  run('Ari Connect could not be set up', async () =>
                    setConnect(await rpc.invoke('remote.connect.configure', { origin })),
                  )
                }
                signIn={(computerName) =>
                  run('Sign-in did not start', async () =>
                    setConnect(await rpc.invoke('remote.connect.signIn', { computerName })),
                  )
                }
                signOut={() =>
                  run('Ari Connect could not be disconnected', async () => {
                    setConnect(await rpc.invoke('remote.connect.signOut'))
                    setRemote(await rpc.invoke('remote.status'))
                  })
                }
                refresh={refresh}
                openConnectorGuide={() => openUrl(CONNECTOR_GUIDE)}
                openBrowser={() => {
                  if (connect.browserUrl !== null) openUrl(connect.browserUrl)
                }}
              />
            )}
            {flow.urls.connect !== null ? (
              <Button
                className="mt-3"
                variant="primary"
                disabled={busy}
                onClick={() => flow.invite('connect')}
              >
                Show an Ari Connect code
              </Button>
            ) : null}
          </More>

          <More label="Details" hint="Addresses, and who carries what your phone sends.">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px] text-fg-subtle">
              {(
                [
                  ['Internet link', current?.address ?? 'None'],
                  ['Private address', flow.urls.tailscale ?? 'None'],
                  ['Tailscale name', tailscale?.dnsName ?? 'Not found'],
                  ['On this computer', remote?.origin ?? 'Off'],
                ] as const
              ).map(([term, value]) => (
                <div key={term} className="contents">
                  <dt>{term}</dt>
                  <dd className="break-all font-mono text-[12.5px] leading-5 text-fg-muted">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
            <p className={`mt-3 ${SETTINGS_HINT_CLASS}`}>
              A Tailscale link is encrypted all the way from your phone to this computer. A quick
              link, and your own Cloudflare address, pass through Cloudflare, which could read them.
            </p>
            {current !== null ? (
              <Button
                size="sm"
                className="mt-3"
                disabled={busy}
                onClick={() => {
                  flow.done()
                  save('The link could not be turned off', () => rpc.invoke('remote.link.off'))
                }}
              >
                Turn the internet link off
              </Button>
            ) : null}
          </More>
        </div>
      </details>
    </SettingsPage>
  )
}

/** The link phones use now, and the way to one that does not change. */
function LinkRow({
  route,
  replacing,
  offered,
  busy,
  keep,
  change,
  fix,
}: {
  route: PhoneLinkRoute
  replacing: boolean
  /** The notice above already offers the link that stays. */
  offered: boolean
  busy: boolean
  keep: () => void
  change: () => void
  fix: () => void
}) {
  const stuck = route.status === 'failed' || route.status === 'waiting'
  return (
    <SettingsRow
      label={
        <span className="flex items-center gap-2">
          {LINK_NAMES[route.kind]}
          {route.status === 'online' ? null : (
            <span
              className="ari-status"
              data-status={stuck ? 'attention' : 'working'}
              aria-hidden="true"
            />
          )}
        </span>
      }
      hint={linkHint(route)}
    >
      {stuck ? (
        <Button size="sm" disabled={busy} onClick={fix}>
          {route.status === 'failed' ? 'Try again' : 'Finish setup'}
        </Button>
      ) : null}
      {route.kind === 'quick' && !offered ? (
        <Button size="sm" disabled={busy || replacing} onClick={keep}>
          Keep the same link
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" disabled={busy} onClick={change}>
        Change
      </Button>
    </SettingsRow>
  )
}

function linkHint(route: PhoneLinkRoute): string {
  if (route.status === 'failed') return route.error ?? 'It stopped working.'
  if (route.status === 'waiting')
    return route.step === 'open' || route.step === 'connect'
      ? 'Tailscale is not running, so phones cannot connect.'
      : 'Tailscale needs one more step from you.'
  if (route.status !== 'online') return 'Getting it ready.'
  if (route.kind === 'quick')
    return 'Changes when Ari or this computer restarts. Phones then scan again.'
  return 'Phones stay connected after a restart.'
}

/** A setup most people never need, folded to its name and what it is for. */
function More({
  label,
  hint,
  inUse = false,
  children,
}: {
  label: string
  hint: string
  inUse?: boolean
  children: ReactNode
}) {
  return (
    <details className="group/more">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 max-w-lg flex-1">
          <span className={SETTINGS_LABEL_CLASS}>
            {label}
            {inUse ? <span className="ml-2 text-xs font-normal text-fg-subtle">On</span> : null}
          </span>
          <span className={`mt-0.5 block ${SETTINGS_HINT_CLASS}`}>{hint}</span>
        </span>
        <ChevronRight
          size={14}
          aria-hidden="true"
          className="shrink-0 text-fg-subtle transition-transform group-open/more:rotate-90"
        />
      </summary>
      <div className="px-4 pb-4 pt-1">{children}</div>
    </details>
  )
}
