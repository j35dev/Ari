import { Checkbox } from '@ari/ui/checkbox'
import { SETTINGS_HINT_CLASS } from './SettingsSection'

interface Props {
  allowTerminal: boolean
  disabled: boolean
  onChange: (allowTerminal: boolean) => void
}

/** All projects are included; a host-user terminal needs its own explicit grant. */
export function DeviceAccessPicker({ allowTerminal, disabled, onChange }: Props) {
  return (
    <fieldset disabled={disabled} className="space-y-2.5">
      <legend className="sr-only">Device access</legend>
      <p className={SETTINGS_HINT_CLASS}>
        It sees all your projects, including ones you add later, and can direct agents and answer
        their questions with the permissions set here.
      </p>
      <div>
        <Checkbox
          className="text-sm text-fg"
          checked={allowTerminal}
          onChange={(event) => onChange(event.target.checked)}
        >
          Allow terminal access
        </Checkbox>
        <p className={`mt-0.5 pl-6 ${SETTINGS_HINT_CLASS}`}>
          A terminal can do anything you can do on this computer, outside your projects too. Turning
          it off closes any that are open.
        </p>
      </div>
    </fieldset>
  )
}
