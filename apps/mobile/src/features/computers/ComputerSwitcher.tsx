import { useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronRight, Laptop, Plus } from 'lucide-react'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import { computerName } from '../../lib/computers'
import { IS_CONNECT_BUILD } from '../../lib/connect'
import { connectionLabel, relativeTime } from '../../lib/format'
import { PHONE_PAGE } from '../../lib/phone-page'

/** The active computer is visible where sessions are chosen, not only in settings. */
export function ComputerButton({ compact = false }: { compact?: boolean }): ReactNode {
  const app = useApp()
  const [open, setOpen] = useState(false)
  const name =
    app.activeComputer?.name ?? (app.origin === null ? 'Choose computer' : computerName(app.origin))
  // In a header the computer is one quiet pill: its state, its name, a way to change it.
  if (compact)
    return (
      <>
        <button
          type="button"
          className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-[14px] text-fg-muted"
          aria-label={`Switch computer: ${name}`}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${app.connection === 'connected' ? 'bg-success' : 'bg-warning'}`}
          />
          <span className="min-w-0 max-w-40 truncate">{name}</span>
          <ChevronDown size={13} aria-hidden className="shrink-0 text-fg-subtle" />
        </button>
        {open && <ComputerSwitcher onClose={() => setOpen(false)} />}
      </>
    )
  return (
    <>
      <button
        type="button"
        className="computer-button"
        aria-label={`Switch computer: ${name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Laptop size={17} aria-hidden className="shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 truncate text-left">{name}</span>
        <span
          aria-hidden
          className={`size-2 shrink-0 rounded-full ${app.connection === 'connected' ? 'bg-success' : 'bg-warning'}`}
        />
        <ChevronDown size={13} aria-hidden className="shrink-0 text-fg-subtle" />
      </button>
      {open && <ComputerSwitcher onClose={() => setOpen(false)} />}
    </>
  )
}

/** A private switch navigates to the destination PWA; phone keys never leave their origin. */
export function ComputerSwitcher({ onClose }: { onClose: () => void }): ReactNode {
  const app = useApp()
  const [adding, setAdding] = useState(false)
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  function select(origin: string): void {
    try {
      app.switchComputer(origin)
      onClose()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not open this computer.')
    }
  }
  return (
    <BottomSheet title="Computers" onClose={onClose}>
      <ul>
        {(app.computers ?? []).map((computer) => {
          const selected = computer.origin === app.origin
          return (
            <li key={computer.origin}>
              <button
                type="button"
                className="flex min-h-[64px] w-full items-center gap-3 py-2 text-left"
                aria-label={`Open computer: ${computer.name}`}
                onClick={() => select(computer.origin)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[16px] font-medium">{computer.name}</span>
                  <span className="mt-0.5 block text-[13px] text-fg-muted">
                    {selected
                      ? connectionLabel(app.connection)
                      : computer.lastConnectedAt === null
                        ? 'Open to connect'
                        : `Last seen ${relativeTime(computer.lastConnectedAt)}`}
                  </span>
                  <span className="block truncate text-[12px] text-fg-subtle">
                    {new URL(computer.origin).host}
                  </span>
                </span>
                {selected ? (
                  <Check
                    size={18}
                    className="shrink-0 text-accent"
                    aria-label="Selected computer"
                  />
                ) : (
                  <ChevronRight size={16} className="shrink-0 text-fg-subtle" />
                )}
              </button>
            </li>
          )
        })}
      </ul>
      {IS_CONNECT_BUILD ? (
        <button type="button" className="answer-button mt-3 w-full" onClick={app.changeComputer}>
          Choose from Ari Connect
        </button>
      ) : adding ? (
        <form
          className="mt-4 space-y-3 border-t border-border pt-4"
          onSubmit={(event) => {
            event.preventDefault()
            try {
              app.addComputer(address, name)
              onClose()
            } catch (error) {
              setFailure(error instanceof Error ? error.message : 'Check the link and try again.')
            }
          }}
        >
          <label className="block text-[13px] text-fg-muted" htmlFor="computer-address">
            Its link, from {PHONE_PAGE} on that computer
          </label>
          <input
            id="computer-address"
            type="url"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            placeholder="https://"
            required
            className="computer-field"
          />
          <label className="block text-[13px] text-fg-muted" htmlFor="computer-label">
            Name (optional)
          </label>
          <input
            id="computer-label"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
            placeholder="Studio"
            className="computer-field"
          />
          <button type="submit" className="answer-button answer-primary w-full">
            Open computer
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="answer-button mt-3 mb-1 w-full gap-2"
          onClick={() => setAdding(true)}
        >
          <Plus size={16} />
          Add computer
        </button>
      )}
      {failure !== null && (
        <p role="alert" className="error-banner">
          {failure}
        </p>
      )}
    </BottomSheet>
  )
}
