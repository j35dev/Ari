import { useId } from 'react'
import type { KeyboardEvent } from 'react'
import type { CustomTheme } from '@ari/contracts/themes'
import { Shielded } from './shielded'
import type { Theme } from './themes'

/** How long a preview runs before it reverts on its own. */
export const PREVIEW_SECONDS = 30

const SAFE_COLOR = /^[#\w().,%\s/-]+$/
/** Obsidian's palette, for a role that is missing or not a plain color value. */
const FALLBACK = {
  bg: 'oklch(0.145 0.004 270)',
  fg: 'oklch(0.96 0.003 270)',
  accent: 'oklch(0.8 0.13 45)',
  'fg-on-accent': 'oklch(0.17 0.01 40)',
  warning: 'oklch(0.83 0.15 82)',
} as const

/**
 * The notice's styles, with the painted palette written in as values (see ApprovalCard).
 * It reads only the roles a custom theme must keep legible (opaque `bg`/`fg` and
 * `accent`/`fg-on-accent` at 4.5:1), so a previewed palette can match the notice to the
 * app without being able to hide its text. Everything else is mixed from those. No
 * `var(--…)` and no named font family: theme CSS can override either.
 */
export function recoveryCss(colors: Theme['colors'], scheme: 'light' | 'dark'): string {
  const c = (role: keyof typeof FALLBACK) => {
    const value = colors[role]
    return value && SAFE_COLOR.test(value) ? value : FALLBACK[role]
  }
  const fg = c('fg')
  const mix = (percent: number, base = c('bg')) => `color-mix(in oklab,${fg} ${percent}%,${base})`
  const wash = (percent: number) => mix(percent, 'transparent')
  const card = scheme === 'dark' ? mix(5) : c('bg')
  const shadow =
    scheme === 'dark'
      ? '0 16px 40px -12px rgb(0 0 0/.6),0 2px 6px rgb(0 0 0/.3)'
      : '0 16px 40px -14px rgb(15 23 42/.24),0 2px 6px rgb(15 23 42/.08)'
  return `*{box-sizing:border-box}p{margin:0}svg{display:block}
aside{all:initial;position:fixed;inset:48px 16px auto auto;margin:0;z-index:2147483647;box-sizing:border-box;display:block;width:344px;max-width:calc(100vw - 32px);overflow:hidden;padding:12px 12px 14px;border:1px solid ${mix(15)};border-radius:12px;background:${card};color:${fg};font:13px/1.45 system-ui,sans-serif;text-align:left;box-shadow:${shadow};animation:enter 160ms cubic-bezier(.2,0,0,1)}
.head{display:flex;align-items:flex-start;gap:10px}
.icon{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:8px;background:${wash(8)};color:${c('accent')}}
.failed .icon{color:${c('warning')}}
.text{flex:1 1 auto;min-width:0;padding-top:4px}
.title{font-weight:600;overflow-wrap:anywhere}
.detail{margin-top:2px;font-size:12px;color:${mix(70)}}
.seconds{font-variant-numeric:tabular-nums}
.error{margin:10px 0 0 38px;padding:7px 10px;border-radius:8px;background:${wash(7)};font-size:12px}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:12px 0 0 38px}
button{all:unset;box-sizing:border-box;display:inline-flex;height:28px;align-items:center;justify-content:center;border-radius:7px;padding:0 11px;font:500 12.5px/1 system-ui,sans-serif;white-space:nowrap;cursor:pointer;transition:background-color 120ms,color 120ms}
button:focus-visible{outline:2px solid ${c('accent')};outline-offset:2px}
.primary{background:${c('accent')};color:${c('fg-on-accent')}}
.primary:hover{background:color-mix(in oklab,${c('accent')} 86%,${c('fg-on-accent')})}
.secondary{border:1px solid ${mix(18)}}
.secondary:hover,.reset:hover,.close:hover{background:${wash(8)};color:${fg}}
.reset{margin-left:auto;padding:0 8px;color:${mix(70)}}
.close{flex:none;width:26px;height:26px;margin:1px -2px 0 0;padding:0;color:${mix(62)}}
.timer{position:absolute;inset:auto 0 0;height:2px;background:${wash(8)}}
.timer span{display:block;height:100%;background:${c('accent')};transform-origin:left;transition:transform 1s linear}
.still{animation:none}.still .timer{display:none}.still button{transition:none}
@keyframes enter{from{opacity:0;transform:translateY(-6px)}}
@media (prefers-reduced-motion:reduce){aside{animation:none}.timer{display:none}button{transition:none}}`
}

function Glyph({ d }: { d: string }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  )
}
const PALETTE =
  'M12 22a10 10 0 1 1 10-10c0 2.2-1.8 3-3.5 3H16a2 2 0 0 0-1.6 3.2A2 2 0 0 1 12 22ZM7.5 10.5h.01M10.5 6.5h.01M15.5 7.5h.01'
const WARNING =
  'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z'
const CROSS = 'M18 6 6 18M6 6l12 12'

function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
}

export interface ThemeRecoveryNoticeProps {
  /** The theme being tried on, if any. */
  preview: CustomTheme | null
  seconds: number
  /** A theme choice failed to save and the user has not dismissed the notice. */
  saveFailed: boolean
  /** The painted palette, so the notice matches the app in any theme. */
  colors: Theme['colors']
  scheme: 'light' | 'dark'
  onKeep: () => void
  onRevert: () => void
  onReset: () => void
  /** Closes the notice: reverts a preview and acknowledges a failed save. */
  onDismiss: () => void
}

/**
 * The card shown while a theme preview runs or after a theme choice failed to save.
 * Shielded and in the top layer, so theme CSS can neither restyle it nor paint over it.
 */
export function ThemeRecoveryNotice({
  preview,
  seconds,
  saveFailed,
  colors,
  scheme,
  onKeep,
  onRevert,
  onReset,
  onDismiss,
}: ThemeRecoveryNoticeProps) {
  const titleId = useId()
  const shortcut = isMac() ? '⌘⌥⇧T' : 'Ctrl+Alt+Shift+T'
  const still =
    typeof document !== 'undefined' && 'ariReducedMotion' in document.documentElement.dataset
  const failure = 'Could not save the theme choice.'
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onDismiss()
  }
  return (
    <Shielded css={recoveryCss(colors, scheme)}>
      <aside
        ref={showOnTop}
        popover="manual"
        data-ari-theme-recovery=""
        aria-labelledby={titleId}
        className={[preview ? 'preview' : 'failed', still ? 'still' : ''].join(' ').trim()}
        onKeyDown={onKeyDown}
      >
        <div className="head">
          <span className="icon">
            <Glyph d={preview ? PALETTE : WARNING} />
          </span>
          <div className="text">
            {preview ? (
              <>
                <p id={titleId} className="title" role="status">
                  Previewing {preview.name}
                </p>
                <p className="detail">
                  Reverts in{' '}
                  <span className="seconds" role="timer" aria-live="off">
                    {seconds}s
                  </span>{' '}
                  unless you keep it.
                </p>
              </>
            ) : (
              <div role="alert">
                <p id={titleId} className="title">
                  {failure}
                </p>
                <p className="detail">
                  It applies for now, but may not be kept after Ari restarts.
                </p>
              </div>
            )}
          </div>
          <button
            type="button"
            className="close"
            aria-label={preview ? 'Close and revert preview' : 'Dismiss'}
            title={preview ? 'Close and revert (Esc)' : 'Dismiss (Esc)'}
            onClick={onDismiss}
          >
            <Glyph d={CROSS} />
          </button>
        </div>
        {preview && saveFailed ? (
          <p className="error" role="alert">
            {failure}
          </p>
        ) : null}
        <div className="actions">
          {preview ? (
            <>
              <button type="button" className="primary" onClick={onKeep}>
                Keep theme
              </button>
              <button type="button" className="secondary" onClick={onRevert}>
                Revert
              </button>
            </>
          ) : null}
          <button
            type="button"
            className={preview ? 'reset' : 'secondary'}
            title={`Switch back to the default theme (${shortcut})`}
            aria-keyshortcuts="Control+Alt+Shift+T Meta+Alt+Shift+T"
            onClick={onReset}
          >
            Reset theme
          </button>
        </div>
        {preview ? (
          <div className="timer" aria-hidden="true">
            <span style={{ transform: `scaleX(${Math.max(0, seconds - 1) / PREVIEW_SECONDS})` }} />
          </div>
        ) : null}
      </aside>
    </Shielded>
  )
}

/** The top layer paints above everything the page draws, including a theme's overlays. */
function showOnTop(element: HTMLElement | null): void {
  if (!element || typeof element.showPopover !== 'function') return
  try {
    if (!element.matches(':popover-open')) element.showPopover()
  } catch {
    // Without popover support the card stays fixed at the top right of the page.
  }
}
