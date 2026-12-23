import { useState, type FormEvent, type ReactNode } from 'react'
import { cx, primaryButton, quietButton } from '../../lib/recipes'
import { SETTINGS_FIELD_CLASS, SETTINGS_HINT_CLASS, SETTINGS_LABEL_CLASS } from './SettingsSection'

interface Props {
  /** The port on this computer the tunnel has to point at. */
  port: number
  address: string | null
  hasToken: boolean
  placeholder: string
  disabled?: boolean
  /** What to know first, above the fields. */
  note?: ReactNode
  save: (named: { address: string; token?: string }) => void | Promise<void>
  onCancel: () => void
}

/** The user's own Cloudflare tunnel: a token and the address it serves. */
export function NamedTunnelForm({
  port,
  address: saved,
  hasToken,
  placeholder,
  disabled = false,
  note,
  save,
  onCancel,
}: Props) {
  const [token, setToken] = useState('')
  const [address, setAddress] = useState(saved ?? '')
  function submit(event: FormEvent): void {
    event.preventDefault()
    void save({ address: address.trim(), ...(token.trim() ? { token: token.trim() } : {}) })
  }
  return (
    <form className="flex flex-col gap-3 px-4 py-3.5" noValidate onSubmit={submit}>
      {note}
      <p className={SETTINGS_HINT_CLASS}>
        In Cloudflare Zero Trust, create a tunnel and give it a public hostname that points at{' '}
        <code className="font-mono text-[12px]">http://localhost:{String(port)}</code>. Then paste
        its token and that hostname here.
      </p>
      <label className="flex flex-col gap-1.5">
        <span className={SETTINGS_LABEL_CLASS}>Tunnel token</span>
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={hasToken ? 'Saved. Paste a new one to replace it.' : 'eyJ…'}
          className={cx(SETTINGS_FIELD_CLASS, 'w-full font-mono')}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={SETTINGS_LABEL_CLASS}>Public address</span>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder={placeholder}
          className={cx(SETTINGS_FIELD_CLASS, 'w-full font-mono')}
        />
      </label>
      <div className="flex items-center gap-2">
        <button type="submit" disabled={disabled} className={primaryButton}>
          Use this tunnel
        </button>
        <button type="button" onClick={onCancel} className={quietButton}>
          Cancel
        </button>
      </div>
    </form>
  )
}
