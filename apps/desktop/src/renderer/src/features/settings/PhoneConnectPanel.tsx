import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Copy } from 'lucide-react'
import type { PhoneLinkKind, PhoneLinkRoute, PhoneLinkStep } from '@ari/contracts/rpc'
import { Button } from '@ari/ui/button'
import { Checkbox } from '@ari/ui/checkbox'
import { cx } from '../../lib/recipes'
import { CodeTile } from './CodeTile'
import { SETTINGS_HINT_CLASS } from './SettingsSection'
import type { ConnectMethod, ConnectPhase, PhoneConnect } from './use-phone-connect'

/** Long enough that a press meant for what was here before does not land on Allow. */
const SETTLE_MS = 700
const SLOW_MS = 45_000

interface Props {
  flow: PhoneConnect
  busy: boolean
  /** Phones that would have to connect again if the link changed. */
  phones: number
  current: PhoneLinkKind | null
}

/** One phone's way in: a link, a code to scan, a question, and what to do next. */
export function PhoneConnectPanel({ flow, busy, phones, current }: Props) {
  const { phase } = flow
  const panel = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const asking = flow.pending?.confirmationCode ?? null

  // The button that was pressed is gone, so the keyboard goes to what replaced it.
  const previous = useRef<ConnectPhase>('idle')
  useEffect(() => {
    if (previous.current === phase) return
    previous.current = phase
    panel.current?.scrollIntoView?.({ block: 'nearest' })
    // Someone typing in the settings search keeps their place.
    if (
      !(document.activeElement instanceof HTMLInputElement) ||
      panel.current?.contains(document.activeElement) === true
    )
      heading.current?.focus({ preventScroll: true })
  }, [phase])

  return (
    <section
      ref={panel}
      aria-labelledby="phone-connect-heading"
      className="@container flex flex-wrap items-stretch gap-x-8 gap-y-5 rounded-xl border border-border bg-surface-1 p-5"
    >
      <div
        key={`${phase}:${asking ?? ''}`}
        className="ari-enter-fade flex min-w-64 @[512px]:min-h-56 flex-1 flex-col"
      >
        <h2
          ref={heading}
          id="phone-connect-heading"
          tabIndex={-1}
          aria-live="polite"
          className="text-[17px] font-semibold leading-6 tracking-[-0.01em] text-fg focus-visible:outline-none"
        >
          {headingFor(flow)}
        </h2>
        <Body flow={flow} busy={busy} phones={phones} current={current} />
      </div>
      <Tile flow={flow} />
    </section>
  )
}

/** Another computer asks here too, under a name its user typed. */
const isPhone = (name: string): boolean => /phone|ipad|android|browser/i.test(name)

function headingFor({ phase, connected, pending }: PhoneConnect): string {
  switch (phase) {
    case 'idle':
      return 'Take Ari with you'
    case 'choose':
      return 'How should your phone reach this computer?'
    case 'steps':
      return 'Set up your link'
    case 'making':
      return 'Making your link'
    case 'failed':
      return 'The link did not start'
    case 'code':
      return 'Point your phone’s camera at this'
    case 'expired':
      return 'That code has run out'
    case 'ask':
      return isPhone(pending?.displayName ?? '') ? 'Is this your phone?' : 'Is this yours?'
    case 'finishing':
      return 'Finishing on your phone'
    case 'connected':
      return `${connected?.displayName ?? 'Your phone'} is connected`
  }
}

function Tile({ flow }: { flow: PhoneConnect }) {
  if (flow.phase === 'ask' && flow.pending !== null) {
    const [first = '', second] = flow.pending.confirmationCode.split('-')
    return (
      <CodeTile url={null}>
        <p
          key={flow.pending.confirmationCode}
          aria-label="Code on your phone"
          className="text-center font-mono text-[34px] font-medium leading-[1.25] tracking-[0.08em] text-fg"
        >
          {first}
          {second === undefined ? null : (
            <>
              <span className="sr-only">-</span>
              <br />
              {second}
            </>
          )}
        </p>
      </CodeTile>
    )
  }
  if (flow.phase === 'connected')
    return (
      <CodeTile url={null}>
        <Check size={44} strokeWidth={1.5} className="text-success" aria-hidden="true" />
      </CodeTile>
    )
  return <CodeTile url={flow.phase === 'code' ? (flow.invitation?.url ?? null) : null} />
}

function Body({ flow, busy, phones, current }: Props) {
  switch (flow.phase) {
    case 'idle':
      return (
        <>
          <Lead>
            Read replies, answer questions and start new work from anywhere. Everything keeps
            running here.
          </Lead>
          <Actions>
            <Button variant="primary" onClick={flow.begin} disabled={busy}>
              Connect a phone
            </Button>
          </Actions>
        </>
      )
    case 'choose':
      return <Choices flow={flow} busy={busy} phones={phones} current={current} />
    case 'steps':
      return <Steps flow={flow} busy={busy} />
    case 'making':
      return <Making flow={flow} busy={busy} replaces={phones > 0 && current !== null} />
    case 'failed':
      return (
        <>
          <p role="alert" className="mt-1.5 text-sm leading-6 text-fg-muted">
            {flow.route?.error ?? 'Something went wrong while making it.'}
          </p>
          <Actions>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => flow.start(flow.making ?? 'quick')}
            >
              Try again
            </Button>
            <Button variant="ghost" disabled={busy} onClick={flow.choose}>
              Use another link
            </Button>
          </Actions>
        </>
      )
    case 'code':
      return <Scan flow={flow} busy={busy} />
    case 'expired':
      return (
        <>
          <Lead>Codes work for a few minutes, so an old one is no use to anyone else.</Lead>
          <Actions>
            <Button variant="primary" disabled={busy} onClick={flow.again}>
              Show a new code
            </Button>
            <Button variant="ghost" onClick={flow.cancel}>
              Not now
            </Button>
          </Actions>
        </>
      )
    case 'ask':
      return <Question flow={flow} busy={busy} />
    case 'finishing':
      return (
        <>
          <Lead>Keep Ari open on your phone for a moment.</Lead>
          <Working>Waiting for your phone</Working>
        </>
      )
    case 'connected':
      return <Connected flow={flow} busy={busy} />
  }
}

function Choices({ flow, busy, phones, current }: Props) {
  const ready: { method: ConnectMethod; title: string; hint: string }[] = [
    {
      method: 'tailscale',
      title: 'Your private Tailscale address',
      hint: 'Already set up. The phone needs Tailscale too.',
    },
    { method: 'connect', title: 'Ari Connect', hint: 'Already set up.' },
  ]
  return (
    <>
      <Lead>
        Either way your phone gets a link to this computer over the internet. Nobody gets in unless
        you allow them here.
      </Lead>
      <div className="mt-3 divide-y divide-border border-y border-border">
        <Choice
          title="Keep the same link"
          note="Recommended"
          hint="Connect once and it stays connected. Needs one free sign‑in, on this computer only."
          selected={current === 'stable'}
          disabled={busy}
          onClick={() => flow.start('stable')}
        />
        <Choice
          title="Quick link"
          hint="Ready right away, no sign‑in. It changes when Ari or this computer restarts, and then your phone has to scan again."
          selected={current === 'quick'}
          disabled={busy}
          onClick={() => flow.start('quick')}
        />
        {ready
          .filter(({ method }) => flow.urls[method] !== null)
          .map(({ method, title, hint }) => (
            <Choice
              key={method}
              title={title}
              hint={hint}
              disabled={busy}
              onClick={() => flow.invite(method)}
            />
          ))}
      </div>
      {phones > 0 && current !== null ? (
        <p className={cx(SETTINGS_HINT_CLASS, 'mt-3')}>
          With a different link, phones you already connected have to connect once more.
        </p>
      ) : null}
      <Actions>
        <Button variant="ghost" onClick={flow.cancel} className="-ml-3">
          Not now
        </Button>
      </Actions>
    </>
  )
}

function Choice({
  title,
  note,
  hint,
  selected = false,
  disabled,
  onClick,
}: {
  title: string
  note?: string
  hint: string
  selected?: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="group flex w-full items-center gap-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:opacity-60"
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2 text-sm font-medium text-fg">
          {title}
          {selected || note !== undefined ? (
            <span className="text-xs font-normal text-fg-subtle">{selected ? 'In use' : note}</span>
          ) : null}
        </span>
        <span className={cx(SETTINGS_HINT_CLASS, 'mt-0.5 block')}>{hint}</span>
      </span>
      <ChevronRight
        size={15}
        aria-hidden="true"
        className="shrink-0 text-fg-subtle transition-[color,translate] group-hover:translate-x-0.5 group-hover:text-fg"
      />
    </button>
  )
}

const STEPS: { title: string; done: string; steps: PhoneLinkStep[] }[] = [
  {
    title: 'Get Tailscale on this computer',
    done: 'Tailscale is on this computer',
    steps: ['install', 'open'],
  },
  { title: 'Sign in, free', done: 'Signed in', steps: ['sign-in', 'connect', 'approve-computer'] },
  { title: 'Allow the link', done: 'Link allowed', steps: ['allow'] },
]

const STEP_HELP: Record<PhoneLinkStep, { text: string; button: string | null }> = {
  install: {
    text: 'A free app that gives this computer its own address. Your phone does not need it.',
    button: 'Get Tailscale',
  },
  open: { text: 'It is installed but not running. Open it from your apps.', button: null },
  'sign-in': { text: 'Any Google, Microsoft, GitHub or Apple account works.', button: 'Sign in' },
  connect: { text: 'Tailscale is signed in but turned off.', button: 'Turn it on' },
  'approve-computer': {
    text: 'Whoever runs your Tailscale account has to approve this computer.',
    button: 'Open Tailscale’s page',
  },
  allow: {
    text: 'Tailscale asks once whether this computer may have a public address.',
    button: 'Open the page',
  },
}

/** What the fixed link needs, one step at a time. Ari notices each one by itself. */
function Steps({ flow, busy }: { flow: PhoneConnect; busy: boolean }) {
  const step = flow.route?.step ?? 'install'
  const at = STEPS.findIndex((entry) => entry.steps.includes(step))
  return (
    <>
      <ol className="mt-3 space-y-3">
        {STEPS.map((entry, index) => {
          const help = index === at ? STEP_HELP[step] : null
          return (
            <li
              key={entry.title}
              aria-current={index === at ? 'step' : undefined}
              className="flex gap-2.5"
            >
              <span
                aria-hidden="true"
                className="flex h-5 w-4 shrink-0 items-center justify-center text-[13px] tabular-nums text-fg-subtle"
              >
                {index < at ? <Check size={14} strokeWidth={2} /> : index + 1}
              </span>
              <div className="min-w-0">
                <p
                  className={cx(
                    'text-sm leading-5',
                    index === at ? 'font-medium text-fg' : 'text-fg-subtle',
                  )}
                >
                  {index < at ? entry.done : entry.title}
                </p>
                {help === null ? null : (
                  <>
                    <p className={cx(SETTINGS_HINT_CLASS, 'mt-0.5')}>{help.text}</p>
                    {flow.route?.error == null ? null : (
                      <p role="alert" className="mt-1.5 text-[13px] leading-5 text-danger">
                        {flow.route.error}
                      </p>
                    )}
                    {help.button === null ? null : (
                      <Button
                        variant="primary"
                        size="sm"
                        className="mt-2.5"
                        disabled={busy}
                        onClick={flow.next}
                      >
                        {help.button}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </li>
          )
        })}
      </ol>
      <Actions>
        <Button variant="ghost" onClick={flow.cancel} className="-ml-3">
          Cancel
        </Button>
        <span className={SETTINGS_HINT_CLASS}>This moves on by itself.</span>
      </Actions>
    </>
  )
}

function Making({
  flow,
  busy,
  replaces,
}: {
  flow: PhoneConnect
  busy: boolean
  replaces: boolean
}) {
  const status = flow.route?.status
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    return () => clearTimeout(timer)
  }, [status])
  return (
    <>
      <Lead>
        {flow.making === 'stable'
          ? 'The first time, a new address can take a few minutes to work everywhere. After that it stays.'
          : 'This usually takes under a minute.'}
      </Lead>
      <Working>{making(status)}</Working>
      {slow ? (
        <p className={cx(SETTINGS_HINT_CLASS, 'ari-enter-fade mt-2')}>
          {flow.making === 'quick'
            ? 'This is slower than usual. You can wait, or use a link that stays the same.'
            : 'Still going. You can close settings and come back.'}
        </p>
      ) : null}
      {replaces ? (
        <p className={cx(SETTINGS_HINT_CLASS, 'mt-2')}>
          Your phones keep working until the new link is ready. Then they connect once more.
        </p>
      ) : null}
      <Actions>
        {slow && flow.making === 'quick' ? (
          <Button disabled={busy} onClick={flow.instead}>
            Use another link
          </Button>
        ) : null}
        <Button
          variant="ghost"
          onClick={flow.cancel}
          className={slow && flow.making === 'quick' ? undefined : '-ml-3'}
        >
          Cancel
        </Button>
      </Actions>
    </>
  )
}

function making(status: PhoneLinkRoute['status'] | undefined): string {
  if (status === 'downloading') return 'Getting the program that makes it, this once'
  if (status === 'checking') return 'Checking that it works from outside'
  return 'Asking for an address'
}

function Scan({ flow, busy }: { flow: PhoneConnect; busy: boolean }) {
  const invitation = flow.invitation
  if (invitation === null) return null
  return (
    <>
      <Lead>Then tap the link that appears.</Lead>
      {invitation.code === null ? (
        <p role="status" className={cx(SETTINGS_HINT_CLASS, 'mt-4')}>
          Too many wrong codes were typed, so typing is off. Scanning still works.
        </p>
      ) : invitation.code !== undefined ? (
        <div className="mt-4">
          <p className={SETTINGS_HINT_CLASS}>Or type this in Ari on your phone:</p>
          <p
            aria-label="Code to type"
            className="mt-0.5 font-mono text-lg font-medium tracking-[0.04em] text-fg"
          >
            {invitation.code.slice(0, 4)}-{invitation.code.slice(4)}
          </p>
        </div>
      ) : null}
      <Actions>
        <CopyLink url={invitation.url} />
        <Button variant="ghost" disabled={busy} onClick={flow.cancel}>
          Cancel
        </Button>
        <span className={cx(SETTINGS_HINT_CLASS, 'tabular-nums')}>
          Works until{' '}
          {new Date(invitation.expiresAt).toLocaleTimeString(undefined, {
            hour: 'numeric',
            minute: '2-digit',
          })}
        </span>
      </Actions>
    </>
  )
}

function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      className="-ml-0.5"
      onClick={() =>
        void navigator.clipboard.writeText(url).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }
    >
      {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
      {copied ? 'Copied' : 'Copy link'}
    </Button>
  )
}

/** The one gate: a phone is let in by someone at this computer who saw the same code on it. */
function Question({ flow, busy }: { flow: PhoneConnect; busy: boolean }) {
  const [terminal, setTerminal] = useState(false)
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [])
  if (flow.pending === null) return null
  if (flow.pendingExpired)
    return (
      <>
        <p role="alert" className="mt-1.5 text-sm leading-6 text-fg-muted">
          This request ran out before it was answered.
        </p>
        <Actions>
          <Button variant="primary" disabled={busy} onClick={flow.again}>
            Show a new code
          </Button>
        </Actions>
      </>
    )
  return (
    <>
      <Lead>
        <span className="font-medium text-fg">{flow.pending.displayName}</span> wants to connect.
        Allow it only if it shows this same code.
      </Lead>
      <p className={cx(SETTINGS_HINT_CLASS, 'mt-2')}>
        It can see all your projects and direct your agents. You can remove it any time.
      </p>
      <Checkbox
        className="mt-3 text-[13px] text-fg-muted"
        checked={terminal}
        onChange={(event) => setTerminal(event.target.checked)}
      >
        Also let it run commands in a terminal
      </Checkbox>
      <Actions>
        <Button
          variant="primary"
          disabled={busy || !settled}
          onClick={() => flow.approve(terminal)}
        >
          Allow
        </Button>
        <Button disabled={busy} onClick={flow.deny}>
          Don’t allow
        </Button>
      </Actions>
    </>
  )
}

function Connected({ flow, busy }: { flow: PhoneConnect; busy: boolean }) {
  const name = flow.connected?.displayName ?? ''
  const installed = /\bapp\b/i.test(name)
  const apple = /iphone|ipad/i.test(name)
  const android = /android/i.test(name)
  if (installed || !isPhone(name))
    return (
      <>
        <Lead>
          {installed
            ? 'Open Ari from your home screen whenever you like.'
            : 'It stays connected until you remove it here.'}
        </Lead>
        <Actions>
          <Button variant="primary" onClick={flow.done}>
            Done
          </Button>
        </Actions>
      </>
    )
  return (
    <>
      <Lead>Next, put Ari on its home screen, so it opens like an app and can notify you.</Lead>
      <div className={cx(SETTINGS_HINT_CLASS, 'mt-3 space-y-1.5')}>
        {android ? null : (
          <p>
            {apple ? 'In' : 'iPhone: in'} Safari, tap Share, then Add to Home Screen. Open Ari from
            there and type a new code. iPhone keeps the app apart from Safari.
          </p>
        )}
        {apple ? null : (
          <p>{android ? 'In' : 'Android: in'} Chrome, tap the menu, then Add to Home screen.</p>
        )}
      </div>
      <Actions>
        {apple ? (
          <Button variant="primary" disabled={busy} onClick={flow.again}>
            Show a new code
          </Button>
        ) : null}
        <Button variant={apple ? 'ghost' : 'primary'} onClick={flow.done}>
          Done
        </Button>
        {apple || android ? null : (
          <Button variant="ghost" disabled={busy} onClick={flow.again}>
            Show a new code
          </Button>
        )}
      </Actions>
    </>
  )
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="mt-1.5 text-sm leading-6 text-fg-muted">{children}</p>
}

function Working({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="mt-4 flex items-center gap-2.5 text-sm text-fg">
      <span className="ari-status" data-status="working" aria-hidden="true" />
      {children}
    </p>
  )
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-auto flex flex-wrap items-center gap-2 pt-5">{children}</div>
}
