import { useCallback, useEffect, useRef, useState } from 'react'
import { Cloud, ExternalLink, Globe } from 'lucide-react'
import type { BotComputerState } from '@ari/contracts/bot-computer'
import { Switch } from '@ari/ui/switch'
import { card, cx, primaryButton, quietButton } from '../../../lib/recipes'
import { rpc } from '../../../lib/rpc'
import { SETTINGS_FIELD_CLASS } from '../../settings/SettingsSection'
import { computerError } from './use-bot-computer'

const CAPTION = 'mb-2 flex items-center text-[13px] font-medium text-fg-subtle'
const ROW = 'flex min-h-11 items-center gap-3 px-4 py-2'
const ICON = 'shrink-0 text-fg-subtle'
const E2B_KEYS = 'https://e2b.dev'

/**
 * The computer section of a bot's profile: its own browser, and the switch for
 * a cloud desktop on the user's own E2B account, with the key field inline
 * when there is no key yet. The key is sent once and never read back.
 */
export function ComputerSettings({ botId }: { botId: string }): React.JSX.Element {
  const [state, setState] = useState<BotComputerState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [key, setKey] = useState('')
  const [editingKey, setEditingKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const request = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const mine = ++request.current
    try {
      const next = await rpc.invoke('bots.computer.get', { botId })
      if (mine !== request.current) return
      setState(next)
      setError(null)
    } catch (reason) {
      if (mine === request.current) setError(computerError(reason))
    }
  }, [botId])

  useEffect(() => {
    setState(null)
    void load()
    return () => {
      request.current++
    }
  }, [load])

  const act = async (work: () => Promise<unknown>): Promise<void> => {
    setError(null)
    try {
      await work()
    } catch (reason) {
      setError(computerError(reason))
    }
    await load()
  }

  const saveKey = async (): Promise<void> => {
    const value = key.trim()
    if (value === '') return
    setSaving(true)
    await act(() => rpc.invoke('computers.settings.setKey', { provider: 'e2b', key: value }))
    setSaving(false)
    setKey('')
    setEditingKey(false)
  }

  const keySet = state?.provider.keySet ?? false
  const cloud = state?.config.cloud ?? false
  const showKeyField = state !== null && (!keySet || editingKey)

  return (
    <section aria-label="Computer">
      <h2 className={CAPTION}>Computer</h2>
      <div className={cx(card, 'divide-y divide-border')}>
        <div className={ROW}>
          <Globe size={14} strokeWidth={1.7} aria-hidden className={ICON} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-fg">Own browser</p>
            <p className="truncate text-[13px] text-fg-subtle">
              A browser just for this bot, with its own sign-ins.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              void act(() => rpc.invoke('bots.computer.takeOver', { botId, source: 'local' }))
            }
            className={cx(quietButton, 'h-[26px] px-2')}
          >
            Open
          </button>
        </div>

        <div className={ROW}>
          <Cloud size={14} strokeWidth={1.7} aria-hidden className={ICON} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-fg">Cloud computer</p>
            <p className="text-[13px] text-fg-subtle">
              A Linux desktop on your own E2B account. It pauses when idle and keeps the bot&apos;s
              files.
            </p>
          </div>
          <Switch
            aria-label="Cloud computer"
            checked={cloud}
            disabled={state === null}
            onCheckedChange={(next) =>
              void act(() => rpc.invoke('bots.computer.setCloud', { botId, cloud: next }))
            }
          />
        </div>

        {cloud && showKeyField ? (
          <form
            aria-label="Connect E2B"
            className="flex flex-col gap-2 px-4 py-3"
            onSubmit={(event) => {
              event.preventDefault()
              void saveKey()
            }}
          >
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium text-fg">Connect E2B</p>
              <a
                href={E2B_KEYS}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[13px] text-fg-subtle hover:text-fg"
              >
                Get a key
                <ExternalLink size={12} strokeWidth={1.8} aria-hidden />
              </a>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="password"
                aria-label="E2B API key"
                autoComplete="off"
                spellCheck={false}
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder={keySet ? 'Saved. Type to replace it.' : 'e2b_…'}
                className={cx(SETTINGS_FIELD_CLASS, 'min-w-0 flex-1')}
              />
              <button
                type="submit"
                disabled={saving || key.trim() === ''}
                className={primaryButton}
              >
                Save
              </button>
              {editingKey ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingKey(false)
                    setKey('')
                  }}
                  className={quietButton}
                >
                  Cancel
                </button>
              ) : null}
            </div>
            <p className="text-[12.5px] leading-5 text-fg-subtle">
              Stored encrypted on this computer. Usage is billed to your E2B account.
            </p>
          </form>
        ) : cloud && keySet ? (
          <div className={cx(ROW, 'min-h-9 py-1.5')}>
            <p className="min-w-0 flex-1 text-[13px] text-fg-subtle">E2B connected</p>
            <button
              type="button"
              onClick={() => setEditingKey(true)}
              className={cx(quietButton, 'h-[26px] px-2')}
            >
              Change key
            </button>
            <button
              type="button"
              onClick={() =>
                void act(() =>
                  rpc.invoke('computers.settings.setKey', { provider: 'e2b', key: '' }),
                )
              }
              className={cx(quietButton, 'h-[26px] px-2')}
            >
              Disconnect
            </button>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="px-4 py-2.5 text-[12.5px] leading-5 text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  )
}
