import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { FoldMark } from '@ari/ui/fold-mark'
import { AriMark } from '../../components/AriMark'
import { Unreachable } from '../../components/Unreachable'
import { useApp } from '../../lib/app-state'
import { IS_CONNECT_BUILD } from '../../lib/connect'
import { RemoteError } from '../../lib/gateway-client'
import { PHONE_PAGE } from '../../lib/phone-page'
import { readPairingEntry } from '../../lib/pairing-entry'
import { ComputerButton } from '../computers/ComputerSwitcher'

/** The states in which this phone has no access, so asking for it is the only thing to do. */
export const WITHOUT_ACCESS: readonly string[] = ['unpaired', 'revoked', 'unknown-device']
/** Refusals only a new code can get past. */
const SPENT = ['pairing_denied', 'invitation_expired', 'invitation_used', 'not_found']

const isInstalled = (): boolean =>
  window.matchMedia?.('(display-mode: standalone)').matches === true ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

/** What the computer calls this phone until the user says otherwise. */
function deviceName(installed: boolean): string {
  if (/iPhone|iPad/.test(navigator.userAgent)) return installed ? 'My iPhone app' : 'My iPhone'
  return navigator.userAgent.includes('Android') ? 'My Android' : 'My browser'
}

/**
 * Letting this phone in. A code from the computer asks at once, and the
 * computer decides: it shows the same code and its Allow button. Nothing here
 * can grant access.
 */
export function PairScreen({
  invitationId,
  onInvitation,
}: {
  invitationId: string | null
  /** Moves on with a code that was typed, or, with null, back to typing one. */
  onInvitation: (invitationId: string | null) => void
}): ReactNode {
  const app = useApp()
  return (
    <div className="mobile-shell overflow-y-auto px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
      <header className="flex min-h-11 shrink-0 items-center justify-between gap-4">
        <AriMark size={30} />
        {(app.computers?.length ?? 0) > 1 && <ComputerButton compact />}
      </header>
      {invitationId === null ? (
        <TypeCode onInvitation={onInvitation} />
      ) : (
        <Asking invitationId={invitationId} onInvitation={onInvitation} />
      )}
      {IS_CONNECT_BUILD && (
        <button
          type="button"
          className="mt-4 min-h-11 shrink-0 self-start text-[14px] text-fg-muted"
          onClick={app.changeComputer}
        >
          Choose another computer
        </button>
      )}
    </div>
  )
}

const Heading = ({ children }: { children: ReactNode }): ReactNode => (
  <h1 className="text-[34px] font-semibold leading-[1.08] tracking-[-0.05em] [word-spacing:0.07em] [text-wrap:balance]">
    {children}
  </h1>
)

/** The code was read: say yes on the computer, and check that both screens agree. */
function Asking({
  invitationId,
  onInvitation,
}: {
  invitationId: string
  onInvitation: (invitationId: string | null) => void
}): ReactNode {
  const app = useApp()
  const { pair, session, connection } = app
  const installed = isInstalled()
  const [failure, setFailure] = useState<{ text: string; spent: boolean } | null>(null)
  const asked = useRef(false)
  const ask = useCallback(async (): Promise<void> => {
    setFailure(null)
    try {
      await pair(invitationId, deviceName(installed))
    } catch (error) {
      setFailure({
        text: pairingFailure(error),
        spent: error instanceof RemoteError && SPENT.includes(error.code),
      })
    }
  }, [pair, invitationId, installed])
  // Asked once, and only without access: a phone that is merely reconnecting has nothing to ask for.
  const ready = session !== null && WITHOUT_ACCESS.includes(connection)
  useEffect(() => {
    if (!ready || asked.current) return
    asked.current = true
    void ask()
  }, [ready, ask])
  const out = connection === 'unreachable' || connection === 'version-mismatch'
  const iosBrowser = /iPhone|iPad/.test(navigator.userAgent) && !installed

  if (failure !== null || out)
    return (
      <div className="flex flex-1 flex-col justify-center py-8">
        <Heading>{out ? 'Can’t reach your computer' : 'Not connected yet'}</Heading>
        {failure === null ? (
          <Unreachable className="mt-3" />
        ) : (
          <>
            <p role="alert" className="mt-3 text-[16px] leading-relaxed text-fg-muted">
              {failure.text}
            </p>
            {!failure.spent && (
              <button
                type="button"
                className="answer-button answer-primary mt-6 self-start px-6"
                onClick={() => void ask()}
              >
                Try again
              </button>
            )}
          </>
        )}
        <button
          type="button"
          className={
            failure?.spent === true
              ? 'answer-button answer-primary mt-6 self-start px-6'
              : 'mt-2 min-h-11 self-start text-[15px] text-fg-muted'
          }
          onClick={() => onInvitation(null)}
        >
          Type a code
        </button>
      </div>
    )
  const code = app.pairingCode
  return (
    <div className="flex flex-1 flex-col items-center justify-center py-8 text-center">
      {code === null ? (
        <>
          <FoldMark width={64} />
          <p role="status" className="mt-6 text-[16px] text-fg-muted">
            Reaching your computer
          </p>
        </>
      ) : (
        <>
          <Heading>Tap Allow on your computer</Heading>
          <p
            aria-label={`Code ${code}`}
            className="pair-code my-9 flex font-mono text-[46px] font-medium leading-none tracking-tight"
          >
            {[...code].map((mark, index) => (
              <span key={index} style={{ animationDelay: `${index * 45}ms` }}>
                {mark === ' ' ? '\u00a0' : mark}
              </span>
            ))}
          </p>
          <p role="status" className="text-[16px] text-fg-muted">
            Only if it shows this same code.
          </p>
          {iosBrowser && (
            <p className="mt-10 max-w-[19rem] text-[14px] leading-relaxed text-fg-subtle">
              This connects Safari only. For an app with notifications, choose Share, then Add to
              Home Screen, open Ari from there and type a new code.
            </p>
          )}
        </>
      )}
    </div>
  )
}

/** No code yet: where to find it, and a place to type it. */
function TypeCode({ onInvitation }: { onInvitation: (invitationId: string) => void }): ReactNode {
  const app = useApp()
  const installed = isInstalled()
  const [entry, setEntry] = useState('')
  const [address, setAddress] = useState('')
  const [resolving, setResolving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const revoked = app.connection === 'revoked'
  const recovering = revoked || app.connection === 'unknown-device'
  function openAddress(): void {
    try {
      // Each private gateway serves its own PWA; navigation avoids a cross-origin credential handoff.
      app.addComputer(address)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Check the link and try again.')
    }
  }
  async function submit(): Promise<void> {
    if (resolving) return
    setFailure(null)
    const read = readPairingEntry(entry, location.origin)
    if (read.kind === 'error') {
      setFailure(read.message)
      return
    }
    if (read.kind === 'invitation') {
      setEntry('')
      onInvitation(read.invitationId)
      return
    }
    if (app.session === null) {
      setFailure('Choose a computer first.')
      return
    }
    setResolving(true)
    try {
      onInvitation(await app.session.resolvePairingCode(read.code))
    } catch (error) {
      setFailure(
        error instanceof RemoteError && error.code === 'not_found'
          ? 'That code is not right, or it has run out. Check it, or show a new one on your computer.'
          : pairingFailure(error),
      )
    } finally {
      setResolving(false)
    }
  }
  return (
    <>
      <div className="flex flex-1 flex-col justify-center py-8">
        <Heading>
          {revoked
            ? 'This phone was disconnected'
            : recovering
              ? 'Connect this phone again'
              : 'Connect to your computer'}
        </Heading>
        {recovering && (
          <p className="mt-3 text-[16px] leading-relaxed text-fg-muted">
            {revoked
              ? 'Its access was turned off on your computer.'
              : 'Your computer no longer knows this phone.'}
          </p>
        )}
        <p className="mt-3 text-[16px] leading-relaxed text-fg-muted">
          On your computer, open Ari, then <span className="font-medium text-fg">{PHONE_PAGE}</span>
          .{' '}
          {installed
            ? 'Type the code shown there.'
            : 'Scan the code with this phone’s camera, or type it here.'}
        </p>
        <form
          className="dock-card mt-7 flex items-center gap-2 p-1.5 pl-5"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <input
            value={entry}
            onChange={(event) => setEntry(spaced(event.target.value))}
            placeholder="XXXX-XXXX"
            aria-label="Code"
            autoCapitalize="characters"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            disabled={resolving}
            className="h-12 min-w-0 flex-1 bg-transparent font-mono text-[20px] uppercase tracking-[0.08em] outline-none placeholder:text-fg-subtle"
          />
          <button
            type="submit"
            className="answer-button answer-primary rounded-[16px] px-5"
            disabled={!entry.trim() || resolving}
          >
            {resolving ? 'Checking' : 'Connect'}
          </button>
        </form>
        {(failure ?? app.error) !== null && (
          <p role="alert" className="mt-4 text-[15px] leading-relaxed text-danger">
            {failure ?? app.error}
          </p>
        )}
      </div>
      {!IS_CONNECT_BUILD && !installed && (
        <details>
          <summary className="flex min-h-11 cursor-pointer list-none items-center text-[14px] text-fg-subtle">
            Already have your computer’s link?
          </summary>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              openAddress()
            }}
            className="flex gap-2 pb-2 pt-1"
          >
            <input
              type="url"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="https://"
              aria-label="Your computer’s link"
              autoCapitalize="none"
              autoCorrect="off"
              className="computer-field min-w-0 flex-1"
            />
            <button type="submit" className="secondary-button min-h-12">
              Open
            </button>
          </form>
        </details>
      )}
    </>
  )
}

/** Puts the dash in a typed code; a pasted link is left as it is. */
function spaced(value: string): string {
  const bare = value.replace(/[\s-]/g, '')
  if (!/^[0-9a-z]{5,8}$/i.test(bare)) return value
  return `${bare.slice(0, 4)}-${bare.slice(4)}`
}

/** Why the computer did not let this phone in, and what to do about it. */
function pairingFailure(error: unknown): string {
  if (!(error instanceof RemoteError))
    return error instanceof Error
      ? error.message
      : 'That did not finish. Show a new code on your computer and try again.'
  switch (error.code) {
    case 'pairing_denied':
      return 'Your computer did not allow this phone. To try again, show a new code there.'
    case 'invitation_expired':
    case 'not_found':
      return 'That code has run out. Show a new one on your computer.'
    case 'invitation_used':
      return 'That code was already used. Show a new one on your computer.'
    case 'unreachable':
      return 'Can’t reach your computer. It may be asleep, or its link may have changed. Wake it and try again, or scan a new code.'
    default:
      return error.message
  }
}
