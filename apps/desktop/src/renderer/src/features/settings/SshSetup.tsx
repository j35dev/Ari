import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@ari/ui/button'
import { Spinner } from '@ari/ui/spinner'
import { Switch } from '@ari/ui/switch'
import type {
  SshCheck,
  SshSetupFailure,
  SshSetupProgress,
  SshSetupStep,
} from '@ari/contracts/machines'
import { rpc } from '../../lib/rpc'
import { cx } from '../../lib/recipes'
import { messageOf } from '../machines/remote-client'
import { CopyButton } from '../transcript/CopyButton'
import { NoticeRow } from './NoticeRow'
import { SettingsRow } from './SettingsRow'
import { SETTINGS_HINT_CLASS } from './SettingsSection'

const FAILED: Record<SshSetupStep, string> = {
  connect: 'Could not connect',
  check: 'This computer cannot be set up yet',
  release: 'Nothing to install',
  download: 'The download failed',
  verify: 'The download was refused',
  unpack: 'Ari could not be unpacked',
  stop: 'Ari was not replaced',
  start: 'Ari could not start',
  pair: 'Pairing failed',
}

const DOING: Record<SshSetupStep, string> = {
  connect: 'Connecting',
  check: 'Checking',
  release: 'Looking up the release',
  download: 'Downloading Ari',
  verify: 'Comparing the checksum',
  unpack: 'Unpacking Ari',
  stop: 'Stopping the old Ari',
  start: 'Starting Ari',
  pair: 'Pairing',
}

const LIST = new Intl.ListFormat('en')
const plural = (count: number): string => `${count} ${count === 1 ? 'session' : 'sessions'}`

/** What is there, in one line. */
function stateOf({ installed, running, sessions }: SshCheck): string {
  if (installed === null) return 'Ari is not installed'
  const ari = installed.version === null ? 'Ari' : `Ari ${installed.version}`
  if (!running) return `${ari} is installed but not running`
  return `${ari} is running${sessions > 0 ? ` · ${plural(sessions)} at work` : ''}`
}

/** A command to run elsewhere, exactly as shown. */
function Command({ children }: { children: string }) {
  return (
    <div className="mt-2 flex items-start gap-1 rounded-md border border-border bg-surface-1 py-1 pl-2.5 pr-1">
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-words py-1 font-mono text-xs text-fg">
        {children}
      </code>
      <CopyButton text={children} />
    </div>
  )
}

/**
 * Sets up one computer over SSH: says what is there, and after one click
 * installs or starts Ari and pairs. Only the check runs before that click.
 */
export function SshSetup({
  address,
  update = false,
  onDone,
  onClose,
}: {
  address: string
  /** A computer that is already paired, whose Ari is too old. */
  update?: boolean
  onDone: () => Promise<unknown>
  onClose: () => void
}) {
  const [check, setCheck] = useState<SshCheck | null>(null)
  const [failure, setFailure] = useState<SshSetupFailure | null>(null)
  const [busy, setBusy] = useState<'check' | 'setup' | null>('check')
  const [progress, setProgress] = useState<SshSetupProgress | null>(null)
  const [allowTerminal, setAllowTerminal] = useState(false)
  const [withoutSandbox, setWithoutSandbox] = useState(false)
  const alive = useRef(true)
  /** The check whose answer still counts. */
  const looking = useRef<symbol | null>(null)

  const look = useCallback(async () => {
    const me = Symbol()
    looking.current = me
    setBusy('check')
    setProgress(null)
    setFailure(null)
    setCheck(null)
    try {
      const result = await rpc.invoke('machines.sshCheck', { address })
      if (looking.current !== me) return
      if (result.ok) setCheck(result.check)
      else setFailure(result.failure)
    } catch (error) {
      if (looking.current === me) setFailure(unnamed('check', error))
    } finally {
      if (looking.current === me) {
        looking.current = null
        setBusy(null)
      }
    }
  }, [address])

  useEffect(() => {
    alive.current = true
    void look()
    return () => {
      alive.current = false
      // Nobody waits for the answer any more, so a computer that sleeps is left alone.
      if (looking.current !== null) {
        looking.current = null
        void rpc.invoke('machines.sshCancel', { address }).catch(() => undefined)
      }
    }
  }, [address, look])

  useEffect(() => {
    if (busy === null) return
    const timer = setInterval(() => {
      void rpc.invoke('machines.sshProgress', { address }).then(
        (value) => {
          if (alive.current) setProgress(value)
        },
        () => undefined,
      )
    }, 500)
    return () => clearInterval(timer)
  }, [address, busy])

  async function setUp(install: boolean): Promise<void> {
    if (check === null) return
    setBusy('setup')
    setProgress(null)
    setFailure(null)
    try {
      const result = await rpc.invoke('machines.sshSetup', {
        address: check.address,
        allowTerminal,
        install,
        stopSessions: install && check.sessions > 0,
        withoutSandbox,
      })
      if (result.ok) await onDone()
      else if (alive.current) {
        setFailure(result.failure)
        // Only found out by starting it: the choice to go on without is offered now.
        if (result.failure.sandbox && check.sandbox === 'ok')
          setCheck({ ...check, sandbox: 'blocked' })
      }
    } catch (error) {
      if (alive.current) setFailure(unnamed('start', error))
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  async function cancelSetup(): Promise<void> {
    const cancelled = await rpc.invoke('machines.sshCancel', { address }).catch(() => false)
    if (cancelled) onClose()
  }

  const name = address.trim().replace(/^ssh:\/\//i, '')
  if (busy === 'setup' || (busy === 'check' && failure === null))
    return (
      <div className="flex min-h-[52px] items-center gap-3 px-4 py-2 text-[13px] text-fg">
        <Spinner size="sm" className="shrink-0 text-fg-subtle" />
        <p aria-live="polite" className="min-w-0 flex-1">
          {progress?.waking
            ? `Waking up ${name}`
            : busy === 'check'
              ? `Checking ${name}`
              : `${DOING[progress?.step ?? 'connect']}${progress?.percent == null ? '' : ` · ${progress.percent}%`}`}
        </p>
        {/* Once the setup itself runs there, it is not cut off half way. */}
        {(busy === 'check' || progress?.waking) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={busy === 'check' ? onClose : () => void cancelSetup()}
          >
            Cancel
          </Button>
        )}
      </div>
    )

  const install = check?.install ?? null
  const mayInstall = install !== null && install.command === null
  // After any failure but the sandbox one, the computer has to be looked at again first.
  const ready = check !== null && check.needs === null && (failure === null || failure.sandbox)
  const primary = !ready
    ? null
    : mayInstall && (update || !check.usable)
      ? 'install'
      : check.usable && !update
        ? 'connect'
        : null
  const replaces = check?.installed != null
  const installLabel = !replaces
    ? `Install Ari ${install?.version} and connect`
    : check.sessions > 0
      ? `Stop ${plural(check.sessions)} and update`
      : 'Update Ari there'

  return (
    <>
      {check !== null && <SettingsRow label={name} hint={`${check.system} · ${stateOf(check)}`} />}
      {check?.needs != null && (
        <div className="px-4 py-3">
          <p className="text-[13px] text-fg">
            Ari needs {LIST.format(check.needs.names)} there, which only root can add.
          </p>
          <p className={SETTINGS_HINT_CLASS}>
            {check.needs.command === null
              ? 'Install them with that system’s package manager, then check again.'
              : 'Run this there once, then check again.'}
          </p>
          {check.needs.command !== null && <Command>{check.needs.command}</Command>}
        </div>
      )}
      {install?.command != null && (
        <div className="px-4 py-3">
          <p className="text-[13px] text-fg">
            To update to Ari {install.version}, run this there, then check again.
          </p>
          <p className={SETTINGS_HINT_CLASS}>
            That Ari is a system package, so it is not replaced from here.
            {check !== null && check.sessions > 0
              ? ` Wait until the ${plural(check.sessions)} there are done.`
              : ''}
          </p>
          <Command>{install.command}</Command>
        </div>
      )}
      {check !== null && check.needs === null && check.sandbox !== 'ok' && (
        <SettingsRow
          label="Run without the browser sandbox"
          hint={
            check.sandbox === 'root'
              ? 'The sandbox does not work for root. Signing in as an ordinary user is safer.'
              : 'This container does not allow the sandbox. Web pages that agents open there are then less isolated from that computer.'
          }
        >
          <Switch
            aria-label="Run without the browser sandbox"
            checked={withoutSandbox}
            onCheckedChange={setWithoutSandbox}
          />
        </SettingsRow>
      )}
      {primary !== null && !update && (
        <SettingsRow
          label="Allow terminals"
          hint="Lets this computer open a shell there. Projects and agents work without it."
        >
          <Switch
            aria-label="Allow terminals"
            checked={allowTerminal}
            onCheckedChange={setAllowTerminal}
          />
        </SettingsRow>
      )}
      {failure !== null && (
        <NoticeRow tone="error">
          <div role="alert">
            <p className="font-medium">{FAILED[failure.step]}</p>
            <p className={cx('mt-0.5', SETTINGS_HINT_CLASS)}>{failure.message}</p>
          </div>
          {failure.command !== null && <Command>{failure.command}</Command>}
        </NoticeRow>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3">
        <p className={cx('min-w-0 flex-1', SETTINGS_HINT_CLASS)}>
          {mayInstall && primary === 'install'
            ? check?.installed?.by === 'system'
              ? `Updates the Ari package and restarts its service, with sudo. ${megabytes(install.bytes)} to download.`
              : `For this user only, in ~/.local/share/ari-host. ${megabytes(install.bytes)} to download, 900 MB free space needed.`
            : ''}
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {primary === 'connect' && mayInstall && (
            <Button size="sm" onClick={() => void setUp(true)}>
              {installLabel}
            </Button>
          )}
          {primary === null ? (
            <Button size="sm" variant="primary" onClick={() => void look()}>
              Check again
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={check?.sandbox !== 'ok' && !withoutSandbox}
              onClick={() => void setUp(primary === 'install')}
            >
              {primary === 'install'
                ? installLabel
                : check?.running
                  ? 'Connect'
                  : 'Start Ari and connect'}
            </Button>
          )}
        </div>
      </div>
    </>
  )
}

const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`

const unnamed = (step: SshSetupStep, error: unknown): SshSetupFailure => ({
  step,
  message: messageOf(error),
  command: null,
  sandbox: false,
})
