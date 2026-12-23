import { useState } from 'react'
import type { RemoteDeviceView } from '@ari/contracts/rpc'
import { Button } from '@ari/ui/button'
import { DeviceAccessPicker } from './DeviceAccessPicker'
import { SETTINGS_HINT_CLASS, SETTINGS_LABEL_CLASS } from './SettingsSection'

interface Props {
  devices: readonly RemoteDeviceView[]
  disabled: boolean
  /** Settle once the change is saved, and reject when it was not. */
  save: (deviceId: string, allowTerminal: boolean, done: () => void) => void
  remove: (deviceId: string, done: () => void) => void
}

/** The phones and computers that may connect, and what each may do. */
export function PhoneDevices({ devices, disabled, save, remove }: Props) {
  const [open, setOpen] = useState<{ id: string; view: 'access' | 'remove' } | null>(null)
  const [terminal, setTerminal] = useState(false)
  const close = (): void => setOpen(null)
  return (
    <ul className="divide-y divide-border">
      {devices.map((device) => {
        const name = device.displayName
        const view = open?.id === device.deviceId ? open.view : null
        return (
          <li key={device.deviceId} className="px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1">
                <p className={SETTINGS_LABEL_CLASS}>{name}</p>
                <p className={`mt-0.5 ${SETTINGS_HINT_CLASS}`}>
                  {device.oldLink === true ? (
                    <span className="flex items-center gap-2 text-fg-muted">
                      <span className="ari-status" data-status="attention" aria-hidden="true" />
                      Needs the new link
                    </span>
                  ) : (
                    [
                      device.lastSeenAt === null
                        ? 'Not used yet'
                        : `Last here ${lastHere(device.lastSeenAt)}`,
                      ...(device.allowTerminal === true ? ['can use the terminal'] : []),
                    ].join(', ')
                  )}
                </p>
              </div>
              {view === null ? (
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => {
                      setTerminal(device.allowTerminal === true)
                      setOpen({ id: device.deviceId, view: 'access' })
                    }}
                    aria-label={`Access for ${name}`}
                  >
                    Access
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => setOpen({ id: device.deviceId, view: 'remove' })}
                    aria-label={`Remove ${name}`}
                  >
                    Remove
                  </Button>
                </div>
              ) : null}
            </div>
            {view === 'access' ? (
              <div className="ari-enter-fade mt-3 space-y-3">
                <DeviceAccessPicker
                  allowTerminal={terminal}
                  disabled={disabled}
                  onChange={setTerminal}
                />
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={disabled}
                    onClick={() => save(device.deviceId, terminal, close)}
                    aria-label={`Save access for ${name}`}
                  >
                    Save
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={close}
                    aria-label={`Cancel access for ${name}`}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : view === 'remove' ? (
              <div className="ari-enter-fade mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <p className={SETTINGS_HINT_CLASS}>
                  It is signed out at once, and needs a new code to come back.
                </p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={disabled}
                    onClick={() => remove(device.deviceId, close)}
                    aria-label={`Remove ${name} now`}
                  >
                    Remove
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={close}
                    aria-label={`Keep ${name}`}
                  >
                    Keep
                  </Button>
                </div>
              </div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

function lastHere(at: number): string {
  const then = new Date(at)
  return then.toDateString() === new Date().toDateString()
    ? `today at ${then.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
    : then.toLocaleDateString(undefined, { dateStyle: 'medium' })
}
