import { useEffect, type ReactNode } from 'react'
import { Moon, Sun } from 'lucide-react'
import { useOverlayRef } from '@ari/ui/overlay-registry'
import { useTheme } from '@ari/ui/theme-provider'
import { cx, iconButton } from '../../lib/recipes'
import { Titlebar } from '../../shell/Titlebar'
import { FoldMark, type FoldPace } from '../moment/FoldMark'

/** Setup titles: the step heading in the wizard, the state heading in the gate. */
export const ONBOARDING_TITLE_CLASS =
  'text-balance text-[28px] font-[560] leading-[34px] tracking-[-0.022em] text-fg outline-none'

/** The one line under a step title. */
export const ONBOARDING_LEAD_CLASS = 'mt-2 text-balance text-[14px] leading-[21px] text-fg-muted'

/** The look, one press away on every step rather than a step of its own. */
function LookSwitch() {
  const { resolvedScheme, setMode } = useTheme()
  // The provider swaps palettes in a view transition; here it cross-fades
  // (onboarding.css) instead of revealing from the click.
  useEffect(() => {
    const root = document.documentElement
    root.dataset['ariOnboardingTheme'] = ''
    return () => {
      delete root.dataset['ariOnboardingTheme']
    }
  }, [])
  const dark = resolvedScheme === 'dark'
  const label = dark ? 'Use the light look' : 'Use the dark look'
  const Icon = dark ? Sun : Moon
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => setMode(dark ? 'porcelain' : 'obsidian')}
      className={cx(iconButton, 'absolute bottom-4 left-4')}
    >
      <Icon size={16} strokeWidth={1.7} aria-hidden="true" />
    </button>
  )
}

/**
 * Full-window setup: Ari's mark over one narrow column, with nothing around
 * it. The mark holds its place from the first frame to the last and says how
 * things stand: it folds while Ari works and rests when it is the user's turn.
 */
export function OnboardingFrame({
  children,
  mark = 'still',
  footer,
}: {
  children: ReactNode
  /** `still` holds the finished mark; a pace draws it. */
  mark?: FoldPace | 'still'
  footer?: ReactNode
}) {
  const overlayRef = useOverlayRef()
  return (
    <div ref={overlayRef} className="relative flex h-full flex-col bg-bg">
      <Titlebar minimal />
      <main aria-label="Ari setup" className="relative min-h-0 flex-1">
        <div className="ari-scroll h-full overflow-y-auto px-6">
          <div className="ari-onboarding-stage mx-auto flex min-h-full w-full max-w-[420px] flex-col items-center pb-16 pt-[clamp(8px,calc(22vh-110px),128px)] text-center">
            <FoldMark
              key={mark === 'once' ? 'once' : 'at-work'}
              width={56}
              pace={mark === 'still' ? 'steady' : mark}
              still={mark === 'still'}
              className="mb-7 shrink-0"
            />
            {children}
            {footer}
          </div>
        </div>
        <LookSwitch />
      </main>
    </div>
  )
}
