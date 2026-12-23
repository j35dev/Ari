import { useEffect, useState, type Ref } from 'react'
import { motion } from 'motion/react'
import { Button } from '@ari/ui/button'
import { Input } from '@ari/ui/input'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'
import { TerminalPane } from '../terminal/TerminalPane'
import { canSayAccount } from './agent-account'
import { agentName, productName, type CliAgent } from './agent-catalog'
import { SetupLine } from './SetupChoice'
import { Details, PrimaryAction, QuietAction, StepTitle } from './SetupParts'
import { fill, useCalm } from './onboarding-motion'
import type { AgentSetup, AgentTask } from './use-agent-setup'

const log = createLogger('onboarding:progress')

/** How full the bar reads in each phase; it glides between them. */
const PHASE_FILL = {
  queued: 0.05,
  waiting: 0.05,
  preparing: 0.12,
  downloading: 0.5,
  installing: 0.6,
  verifying: 0.92,
} as const

/** After this long the wait gets a word of explanation. */
const SLOW_AFTER_MS = 25_000

function InstallBar({ kind, task }: { kind: CliAgent; task: AgentTask & { step: 'installing' } }) {
  const calm = useCalm()
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])
  const phase = task.install?.phase ?? 'queued'
  return (
    <div className="mt-2 w-full pl-[26px]">
      {/* The installers report no amounts, so the bar has no number to give. */}
      <div
        role="progressbar"
        aria-label={`Installing ${agentName(kind)}`}
        aria-valuetext={phase === 'verifying' ? 'Checking that it works' : 'Downloading'}
        className="relative h-[3px] overflow-hidden rounded-full bg-fg/10"
      >
        <motion.span
          className="ari-onboarding-progress absolute inset-y-0 left-0 rounded-full bg-fg"
          initial={calm ? false : { width: '0%' }}
          animate={{ width: `${PHASE_FILL[phase] * 100}%` }}
          transition={calm ? { duration: 0 } : { ...fill, duration: phase === 'installing' ? 12 : 0.8 }}
        />
      </div>
      <p role="status" className="mt-2 min-h-[18px] text-left text-[12.5px] leading-[18px] text-fg-subtle">
        {phase === 'verifying'
          ? 'Checking that it works…'
          : slow
            ? 'Still going. A slow connection can take a few minutes.'
            : ''}
      </p>
    </div>
  )
}

/**
 * The provider's own sign-in program. For Claude and ChatGPT it only has to
 * run: it opens the browser and waits, so it stays out of sight until someone
 * asks for it. Others ask their questions in it.
 */
function SignInProgram({
  terminal,
  open,
  onEnd,
}: {
  terminal: { id: string; cwd: string }
  open: boolean
  onEnd: () => void
}) {
  return (
    <div
      className={
        open
          ? 'mt-4 h-44 w-full overflow-hidden rounded-lg border border-border text-left'
          : 'pointer-events-none absolute left-0 top-0 h-44 w-full opacity-0'
      }
      aria-hidden={!open}
      inert={!open}
    >
      <TerminalPane
        key={terminal.id}
        terminalId={terminal.id}
        cwd={terminal.cwd}
        attachOnly
        active={open}
        onExit={onEnd}
      />
    </div>
  )
}

function CodeField({ terminalId, onSent }: { terminalId: string; onSent: () => void }) {
  const [code, setCode] = useState('')
  const send = (): void => {
    const value = code.trim()
    if (value === '') return
    void rpc
      .invoke('terminal.write', { id: terminalId, data: `${value}\r` })
      .then(onSent)
      .catch((error: unknown) => log.warn('sign-in code was not delivered', error))
  }
  return (
    <form
      className="mt-4 flex w-full items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      <Input
        aria-label="Code from the browser"
        placeholder="Paste the code from the browser"
        autoComplete="off"
        spellCheck={false}
        autoFocus
        value={code}
        onChange={(event) => setCode(event.target.value)}
        className="flex-1"
      />
      <Button type="submit" disabled={code.trim() === ''}>
        Send
      </Button>
    </form>
  )
}

function SigningIn({
  kind,
  task,
  setup,
  primaryRef,
}: {
  kind: CliAgent
  task: AgentTask & { step: 'signing-in' }
  setup: AgentSetup
  primaryRef: Ref<HTMLButtonElement>
}) {
  const asks = !canSayAccount(kind)
  const [details, setDetails] = useState(asks)
  const [code, setCode] = useState(false)
  return (
    <>
      <div className="relative w-full">
        <SignInProgram
          terminal={task.terminal}
          open={details}
          onEnd={() => void setup.confirmSignIn()}
        />
      </div>
      {code && <CodeField terminalId={task.terminal.id} onSent={() => setCode(false)} />}
      <div className="mt-6 w-full">
        {asks ? (
          <PrimaryAction
            ref={primaryRef}
            disabled={task.confirming}
            onClick={() => void setup.confirmSignIn()}
          >
            {task.confirming ? 'Checking…' : 'I’m signed in'}
          </PrimaryAction>
        ) : (
          <Button
            ref={primaryRef}
            className="h-10! w-full rounded-lg! text-[14px]!"
            disabled={task.confirming}
            onClick={() => void setup.run(kind)}
          >
            Open the page again
          </Button>
        )}
      </div>
      {!asks && (
        <div className="mt-2 flex flex-wrap justify-center gap-1">
          {kind === 'claude' && !code && (
            <QuietAction onClick={() => setCode(true)}>The page gave me a code</QuietAction>
          )}
          <QuietAction onClick={() => setDetails((prev) => !prev)}>
            {details ? 'Hide details' : 'Show details'}
          </QuietAction>
        </div>
      )}
    </>
  )
}

/**
 * One agent on its way to ready. It moves by itself: the only things to press
 * are for when something did not happen.
 */
export function SetupProgress({
  task,
  downloads,
  setup,
  onOther,
  onUseAnyway,
  headingRef,
  primaryRef,
}: {
  task: AgentTask
  /** This run had to download the agent first. */
  downloads: boolean
  setup: AgentSetup
  onOther: () => void
  onUseAnyway: () => void
  headingRef: Ref<HTMLHeadingElement>
  primaryRef: Ref<HTMLButtonElement>
}) {
  const { kind } = task
  const name = productName(kind, true)
  if (task.step === 'failed')
    return (
      <>
        <StepTitle ref={headingRef} lead={<span role="alert">{task.reason}</span>}>
          {task.during === 'install' ? `${name} isn’t set up yet` : 'Sign-in didn’t finish'}
        </StepTitle>
        <div className="mt-7 flex w-full flex-col items-center gap-2">
          <PrimaryAction ref={primaryRef} onClick={() => void setup.run(kind)}>
            Try again
          </PrimaryAction>
          <Button className="h-10! w-full rounded-lg! text-[14px]!" onClick={onOther}>
            Choose something else
          </Button>
          {task.usable && <QuietAction onClick={onUseAnyway}>Use {name} anyway</QuietAction>}
          {task.details.trim() !== '' && <Details>{task.details.trim()}</Details>}
        </div>
      </>
    )
  if (task.step === 'needs-tool')
    return (
      <>
        <StepTitle
          ref={headingRef}
          lead={`${agentName(kind)} runs on ${task.tool.label}, which is free and isn’t on this computer yet. Install it, then come back here.`}
        >
          {name} needs one more thing
        </StepTitle>
        <div className="mt-7 flex w-full flex-col items-center gap-2">
          <PrimaryAction
            ref={primaryRef}
            onClick={() =>
              void rpc
                .invoke('shell.openUrl', { url: task.tool.url })
                .catch((error: unknown) => log.warn('could not open the download page', error))
            }
          >
            Get {task.tool.label}
          </PrimaryAction>
          <Button
            className="h-10! w-full rounded-lg! text-[14px]!"
            onClick={() => void setup.run(kind)}
          >
            I’ve installed it
          </Button>
          <QuietAction onClick={onOther}>Choose something else</QuietAction>
        </div>
      </>
    )
  const signingIn = task.step === 'signing-in'
  const asks = !canSayAccount(kind)
  return (
    <>
      <StepTitle
        ref={headingRef}
        lead={
          !signingIn
            ? 'You can leave this open. The next step comes up by itself.'
            : task.confirming
              ? 'Checking your sign-in…'
              : asks
                ? `${name} asks its questions below. Answer them, and your browser may open.`
                : 'Finish in the browser window that just opened. Ari moves on by itself.'
        }
      >
        {signingIn ? `Sign in to ${name}` : `Getting ${name} ready`}
      </StepTitle>
      <ol aria-label="Setup steps" className={`mt-7 flex w-full flex-col gap-3 text-left ${signingIn ? '' : 'mb-5'}`}>
        {downloads && (
          <li>
            <SetupLine state={task.step === 'installing' ? 'now' : 'done'}>
              Download {agentName(kind)}
            </SetupLine>
            {task.step === 'installing' && <InstallBar kind={kind} task={task} />}
          </li>
        )}
        <li>
          <SetupLine
            state={task.step === 'ready' ? 'done' : task.step === 'installing' ? 'waiting' : 'now'}
          >
            {signingIn
              ? asks
                ? 'Waiting for you to sign in'
                : 'Waiting for you in the browser'
              : task.step === 'checking'
                ? 'Checking your sign-in'
                : 'Sign in with your browser'}
          </SetupLine>
        </li>
      </ol>
      {signingIn && <SigningIn kind={kind} task={task} setup={setup} primaryRef={primaryRef} />}
    </>
  )
}
