import { useState, type ReactNode, type Ref } from 'react'
import { motion } from 'motion/react'
import { ChevronRight } from 'lucide-react'
import { ProviderLogo } from '../composer/provider-logo'
import { ONBOARDING_LEAD_CLASS, ONBOARDING_TITLE_CLASS } from './OnboardingFrame'
import { listItem } from './onboarding-motion'

export function StepTitle({
  children,
  lead,
  ref,
}: {
  children: ReactNode
  lead?: ReactNode
  ref?: Ref<HTMLHeadingElement> | undefined
}) {
  return (
    <>
      <h2 ref={ref} tabIndex={-1} className={ONBOARDING_TITLE_CLASS}>
        {children}
      </h2>
      {lead != null && <p className={ONBOARDING_LEAD_CLASS}>{lead}</p>}
    </>
  )
}

/** The step's one action, as wide as the column. Enter presses it. */
export function PrimaryAction({
  ref,
  children,
  onClick,
  disabled = false,
}: {
  ref?: Ref<HTMLButtonElement> | undefined
  children: ReactNode
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      ref={ref}
      type="button"
      data-onboarding-primary=""
      disabled={disabled}
      onClick={onClick}
      className="ari-press inline-flex h-10 w-full items-center justify-center rounded-lg bg-fg px-4 text-[14px] font-medium text-bg hover:bg-fg/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  )
}

export function QuietAction({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md px-2 py-1 text-[13px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
    >
      {children}
    </button>
  )
}

/** One answer: a logo, a name and one line that says where it stands. */
export function ChoiceRow({
  label,
  hint,
  logo,
  selected,
  ready = false,
  tag,
  onSelect,
}: {
  label: string
  hint: string
  /** A provider kind, or a glyph of its own. */
  logo: string | ReactNode
  selected: boolean
  ready?: boolean
  /** What it costs, where that is the question. */
  tag?: string
  onSelect: () => void
}) {
  return (
    <motion.button
      variants={listItem}
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      onClick={onSelect}
      className={`ari-onboarding-row ${selected ? 'is-selected' : ''}`}
    >
      <span className="ari-onboarding-tile" aria-hidden="true">
        {typeof logo === 'string' ? <ProviderLogo kind={logo} /> : logo}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium text-fg">{label}</span>
        <span className="mt-px flex items-center gap-1.5 text-[12.5px] leading-[18px] text-fg-subtle">
          {ready && <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />}
          <span className="min-w-0 truncate">{hint}</span>
        </span>
      </span>
      {tag !== undefined && <span className="shrink-0 text-[12.5px] text-fg-muted">{tag}</span>}
      <span className="ari-onboarding-radio" aria-hidden="true" />
    </motion.button>
  )
}

/** A quieter answer that leads to another question. */
export function LinkRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <motion.button
      variants={listItem}
      type="button"
      onClick={onClick}
      className="ari-onboarding-row text-[13.5px] text-fg-muted hover:text-fg"
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" className="text-fg-subtle" />
    </motion.button>
  )
}

/** Raw text for whoever wants it: an installer's own output. */
export function Details({ children }: { children: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="w-full">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[13px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
      >
        <ChevronRight
          size={12}
          strokeWidth={1.8}
          aria-hidden="true"
          className={`transition-transform ${open ? 'rotate-90' : ''}`}
        />
        Details
      </button>
      {open && (
        <pre className="ari-scroll mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-1 px-3 py-2.5 text-left font-mono text-[11.5px] leading-[1.55] text-fg-muted">
          {children}
        </pre>
      )}
    </div>
  )
}
