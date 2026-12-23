import type { ReactNode, Ref } from 'react'
import { motion } from 'motion/react'
import { HardDrive, KeyRound } from 'lucide-react'
import {
  MAIN_AGENTS,
  OTHER_AGENTS,
  agentAccount,
  agentMaker,
  agentName,
  productName,
  usable,
  usableAgents,
  type CliAgent,
} from './agent-catalog'
import { ChoiceRow, LinkRow, PrimaryAction, StepTitle } from './SetupParts'
import { DrawnCheck, staggerList, useCalm } from './onboarding-motion'
import type { AgentSetup } from './use-agent-setup'

/** What a way to start is: an agent, a key, or the models already on this computer. */
export type StartPick = CliAgent | 'key' | 'local'

/** Where an agent stands, in one line under its name. */
export function standing(kind: CliAgent, setup: AgentSetup): string {
  const detection = setup.detections?.find((row) => row.kind === kind)
  if (setup.isReady(kind)) {
    const email = setup.accounts[kind]?.email
    return email ? `Ready. Signed in as ${email}` : 'Ready to use'
  }
  if (setup.isChecking(kind)) return 'Found. Checking your sign-in…'
  if (usable(detection)) return 'Found on this computer. You only need to sign in.'
  if (detection?.desktopApp)
    return `You have the ${detection.desktopApp} app. Use the same account.`
  return agentAccount(kind)
}

/** What the button does, said before it does it. */
export function promise(kind: CliAgent, setup: AgentSetup): string | null {
  if (setup.isReady(kind) || setup.isChecking(kind)) return null
  if (usable(setup.detections?.find((row) => row.kind === kind)))
    return 'Your browser opens to sign in. Ari never sees your password.'
  const maker = agentMaker(kind)
  return `Ari downloads ${agentName(kind)}${maker ? ` from ${maker}` : ''}, then helps you sign in.`
}

export function actionLabel(kind: CliAgent, setup: AgentSetup): string {
  if (setup.isReady(kind)) return 'Start'
  if (setup.isChecking(kind)) return 'Continue'
  const name = productName(kind, true)
  return usable(setup.detections?.find((row) => row.kind === kind))
    ? `Sign in to ${name}`
    : `Set up ${name}`
}

function Choices({ label, children }: { label: string; children: ReactNode }) {
  const calm = useCalm()
  return (
    <motion.div
      role="radiogroup"
      aria-label={label}
      className="mt-7 flex w-full flex-col gap-1.5 text-left"
      variants={staggerList(0.045)}
      initial={calm ? false : 'hidden'}
      animate="shown"
    >
      {children}
    </motion.div>
  )
}

function Action({
  children,
  note,
  extra,
  ...action
}: {
  children: ReactNode
  note: string | null
  extra?: ReactNode
  onClick: () => void
  disabled?: boolean
  ref: Ref<HTMLButtonElement>
}) {
  return (
    <div className="mt-6 w-full">
      {extra}
      <PrimaryAction {...action}>{children}</PrimaryAction>
      {/* The line keeps its height, so choosing never moves the button. */}
      <p className="mt-2.5 min-h-[18px] text-[12.5px] leading-[18px] text-fg-subtle">{note}</p>
    </div>
  )
}

/** Two names, or one and how many more. */
export function folderNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(' and ')
  return `${names[0]} and ${names.length - 1} more`
}

/**
 * The only question setup has to ask, already answered from what is on this
 * computer. Someone whose agent is ready presses one button and is typing.
 */
export function SetupQuestion({
  setup,
  pick,
  onPick,
  onGo,
  onOthers,
  onNone,
  folders,
  addFolders,
  onAddFolders,
  headingRef,
  primaryRef,
}: {
  setup: AgentSetup
  pick: CliAgent | null
  onPick: (kind: CliAgent) => void
  onGo: () => void
  onOthers: () => void
  onNone: () => void
  /** Folders already used with Claude or Codex, by name. */
  folders: readonly string[]
  addFolders: boolean
  onAddFolders: (add: boolean) => void
  headingRef: Ref<HTMLHeadingElement>
  primaryRef: Ref<HTMLButtonElement>
}) {
  const looking = setup.detections === null
  // Another agent joins the two only when it is the better answer.
  const mainReady = MAIN_AGENTS.some((kind) => setup.isReady(kind))
  const extra = usableAgents(setup.detections)
    .map((row) => row.kind as CliAgent)
    .filter(
      (kind) =>
        !MAIN_AGENTS.includes(kind) && (kind === pick || (!mainReady && setup.isReady(kind))),
    )
    .slice(0, 2)
  return (
    <>
      <StepTitle
        ref={headingRef}
        lead="Ari works with the AI account you already have, on this computer."
      >
        What do you already use?
      </StepTitle>
      <Choices label="What do you already use?">
        {[...MAIN_AGENTS, ...extra].map((kind) => (
          <ChoiceRow
            key={kind}
            label={productName(kind)}
            hint={looking ? 'Looking on this computer…' : standing(kind, setup)}
            logo={kind}
            ready={setup.isReady(kind)}
            selected={pick === kind}
            onSelect={() => onPick(kind)}
          />
        ))}
        <div className="mt-1 flex flex-col">
          <LinkRow label="Something else" onClick={onOthers} />
          <LinkRow label="None of these" onClick={onNone} />
        </div>
      </Choices>
      <Action
        ref={primaryRef}
        disabled={pick === null}
        onClick={onGo}
        note={
          pick !== null
            ? promise(pick, setup)
            : setup.scanFailed
              ? 'Ari couldn’t look for agents here. Choose one and it will try again.'
              : null
        }
        extra={
          folders.length > 0 && (
            <button
              type="button"
              role="checkbox"
              aria-checked={addFolders}
              onClick={() => onAddFolders(!addFolders)}
              className={`mb-4 flex w-full items-center gap-2.5 rounded-lg px-3 py-1 text-left text-[13px] text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring ${addFolders ? 'is-selected' : ''}`}
            >
              <span className="ari-onboarding-check" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">
                Also add your folder{folders.length === 1 ? '' : 's'} {folderNames(folders)}
              </span>
            </button>
          )
        }
      >
        {pick === null ? 'Continue' : actionLabel(pick, setup)}
      </Action>
    </>
  )
}

/** The agents beyond the two most people come with. */
export function SetupOthers({
  setup,
  pick,
  onPick,
  onGo,
  headingRef,
  primaryRef,
}: {
  setup: AgentSetup
  pick: CliAgent | null
  onPick: (kind: CliAgent) => void
  onGo: () => void
  headingRef: Ref<HTMLHeadingElement>
  primaryRef: Ref<HTMLButtonElement>
}) {
  const found = usableAgents(setup.detections).map((row) => row.kind as CliAgent)
  const kinds = [...new Set([...found, ...OTHER_AGENTS])].filter(
    (kind) => !MAIN_AGENTS.includes(kind),
  )
  const chosen = pick !== null && kinds.includes(pick) ? pick : null
  return (
    <>
      <StepTitle ref={headingRef}>Which one do you use?</StepTitle>
      <Choices label="Which one do you use?">
        {kinds.map((kind) => (
          <ChoiceRow
            key={kind}
            label={agentName(kind)}
            hint={standing(kind, setup)}
            logo={kind}
            ready={setup.isReady(kind)}
            selected={chosen === kind}
            onSelect={() => onPick(kind)}
          />
        ))}
      </Choices>
      <Action
        ref={primaryRef}
        disabled={chosen === null}
        onClick={onGo}
        note={chosen === null ? null : promise(chosen, setup)}
      >
        {chosen === null ? 'Continue' : actionLabel(chosen, setup)}
      </Action>
    </>
  )
}

/** For someone who comes with nothing: every way in, with what it costs. */
export function SetupStart({
  pick,
  onPick,
  onGo,
  localModels,
  busy,
  error,
  headingRef,
  primaryRef,
}: {
  pick: StartPick
  onPick: (pick: StartPick) => void
  onGo: () => void
  /** Models Ollama serves on this computer; 0 hides the row. */
  localModels: number
  busy: boolean
  error: string | null
  headingRef: Ref<HTMLHeadingElement>
  primaryRef: Ref<HTMLButtonElement>
}) {
  const label =
    pick === 'key'
      ? 'Continue'
      : pick === 'local'
        ? busy
          ? 'Connecting…'
          : 'Start'
        : `Set up ${productName(pick, true)}`
  const note =
    pick === 'codex'
      ? 'Ari downloads Codex from OpenAI. Your browser opens, and you can make the account there.'
      : pick === 'claude'
        ? 'Ari downloads Claude Code from Anthropic. Your browser opens to sign in.'
        : null
  return (
    <>
      <StepTitle ref={headingRef} lead="Ari is free. The AI behind it comes from one of these.">
        Pick a way to start
      </StepTitle>
      <Choices label="Pick a way to start">
        {localModels > 0 && (
          <ChoiceRow
            label="AI on this computer"
            hint={`Ollama is running with ${localModels} model${localModels === 1 ? '' : 's'}.`}
            logo={<HardDrive strokeWidth={1.6} />}
            tag="Free"
            selected={pick === 'local'}
            onSelect={() => onPick('local')}
          />
        )}
        <ChoiceRow
          label="A free ChatGPT account"
          hint="Good for trying it out. The free use is limited."
          logo="codex"
          tag="Free"
          selected={pick === 'codex'}
          onSelect={() => onPick('codex')}
        />
        <ChoiceRow
          label="A Claude plan"
          hint="The free Claude plan doesn’t work here."
          logo="claude"
          tag="Paid"
          selected={pick === 'claude'}
          onSelect={() => onPick('claude')}
        />
        <ChoiceRow
          label="An API key I have"
          hint="Anthropic, OpenAI, Google and others."
          logo={<KeyRound strokeWidth={1.6} />}
          tag="Pay per use"
          selected={pick === 'key'}
          onSelect={() => onPick('key')}
        />
      </Choices>
      <Action ref={primaryRef} disabled={busy} onClick={onGo} note={error ?? note}>
        {label}
      </Action>
    </>
  )
}

/** A line of the running setup: waiting, under way, or done. */
export function SetupLine({
  state,
  children,
}: {
  state: 'waiting' | 'now' | 'done'
  children: ReactNode
}) {
  return (
    <div
      className={`flex items-center gap-2.5 text-[14px] leading-5 transition-colors ${state === 'waiting' ? 'text-fg-subtle' : 'text-fg'}`}
    >
      <span className="grid size-4 shrink-0 place-items-center" aria-hidden="true">
        {state === 'done' ? (
          <DrawnCheck size={16} />
        ) : (
          <span
            className={`size-1.5 rounded-full ${state === 'now' ? 'ari-onboarding-pulse bg-fg' : 'bg-fg-subtle/50'}`}
          />
        )}
      </span>
      {children}
      {state === 'done' && <span className="sr-only">Done</span>}
    </div>
  )
}
