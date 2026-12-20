import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  customThemeSchema,
  wallpaperFocus,
  type CustomTheme,
  type ThemeLibraryEvent,
} from '@ari/contracts/themes'
import { customThemeAssetUrl, paintCustomTheme, resolveCustomTheme } from './custom-themes'
import { Shielded } from './shielded'
import { defaultThemeId, isThemeId, systemTheme, themes } from './themes'
import type { Theme } from './themes'
import { canBakeWallpaper, installWallpaperBake } from './wallpaper-bake'
import { isWallpaperSetting, wallpapers } from './wallpapers'
import type { WallpaperSetting } from './wallpapers'

/**
 * Theme engine. Owns the active theme, the `system` follow mode, and the
 * wallpaper selection, and reflects them onto `<html>` as `data-ari-theme`,
 * `data-ari-scheme`, and `data-ari-wallpaper` so no component needs to know
 * which theme is active.
 *
 * Persistence is injected (`persistence` prop) because @ari/ui must not depend
 * on the desktop RPC client; the renderer passes an engine-settings adapter.
 * localStorage is kept as a synchronous pre-hydration cache so the first paint
 * already carries the right palette instead of flashing the default.
 */

/** User selection: an explicit theme or `system` (follow the OS scheme). */
export type ThemeMode = string

export interface ThemePreferences {
  mode: ThemeMode
  /** Bundled background scene shown behind the themed UI, or 'none'. */
  wallpaper: WallpaperSetting
  customThemes?: CustomTheme[]
  activeCustomTheme?: CustomTheme | null
}

/** Adapter onto durable storage (the engine settings store in the app). */
export interface ThemePersistence {
  load: () => Promise<Partial<ThemePreferences & { themeId: string }> | null>
  save: (prefs: ThemePreferences & { themeId: string }) => Promise<void>
  paint?: (themeId: string, customTheme?: CustomTheme) => Promise<void>
  subscribe?: (listener: (event: ThemeLibraryEvent) => void) => () => void
}

export interface ThemeContextValue {
  /** Id of the theme actually painted (resolved through `system`). */
  themeId: string
  /** Full palette of the painted theme. */
  theme: Theme
  /** Pins an explicit theme. */
  setTheme: (id: string) => void
  mode: ThemeMode
  setMode: (mode: ThemeMode) => void
  resolvedScheme: 'light' | 'dark'
  /** Active wallpaper selection ('none' = plain theme background). */
  wallpaper: WallpaperSetting
  setWallpaper: (wallpaper: WallpaperSetting) => void
  customThemes: CustomTheme[]
  activeCustomTheme: CustomTheme | null | undefined
  /** The custom theme on screen right now, a preview included; null for a built-in one. */
  paintedCustomTheme: CustomTheme | null
  adoptLibrary: (event: ThemeLibraryEvent) => void
  previewTheme: (id: string) => void
  resetTheme: () => void
}

const STORAGE_KEY = 'ari.theme'

const ThemeContext = createContext<ThemeContextValue | null>(null)

function readableTheme(value: unknown): CustomTheme | undefined {
  try {
    const parsed = customThemeSchema.parse(value)
    resolveCustomTheme(parsed)
    return parsed
  } catch {
    return undefined
  }
}
function readableLibrary(value: unknown): CustomTheme[] {
  return Array.isArray(value)
    ? value.slice(0, 50).flatMap((entry) => {
        const theme = readableTheme(entry)
        return theme ? [theme] : []
      })
    : []
}

function matches(query: string): boolean {
  try {
    return window.matchMedia(query).matches
  } catch {
    return false
  }
}

function readCache(): ThemePreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        const {
          mode,
          wallpaper,
          customThemes: rawThemes,
          activeCustomTheme: rawActive,
        } = parsed as {
          mode?: unknown
          wallpaper?: unknown
          customThemes?: unknown
          activeCustomTheme?: unknown
        }
        const customThemes = readableLibrary(rawThemes)
        const activeCustomTheme = readableTheme(rawActive)
        return {
          mode:
            mode === 'system' || isThemeId(mode) || customThemes.some((theme) => theme.id === mode)
              ? (mode as string)
              : 'system',
          wallpaper: isWallpaperSetting(wallpaper) ? wallpaper : 'none',
          customThemes,
          activeCustomTheme,
        }
      }
    }
  } catch {
    // storage unavailable or corrupt — defaults apply
  }
  return { mode: 'system', wallpaper: 'none' }
}

function writeCache(prefs: ThemePreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // non-fatal: preferences simply won't survive a reload
  }
}

interface ThemeWallpaper {
  src: string
  blur: number
  tint: number
  /** Focal point in percent of the image. */
  focus: { x: number; y: number }
}

/** The active custom theme's own wallpaper, which replaces the bundled selection. */
function themeWallpaper(custom: CustomTheme | null | undefined): ThemeWallpaper | null {
  const wallpaper = custom?.wallpaper
  const src = wallpaper && custom ? customThemeAssetUrl(custom, wallpaper.asset) : undefined
  return wallpaper && src
    ? { src, blur: wallpaper.blur, tint: wallpaper.tint, focus: wallpaperFocus(wallpaper.position) }
    : null
}

const THEME_WALLPAPER_PROPS = [
  '--ari-wallpaper-blur',
  '--ari-wallpaper-tint',
  '--ari-wallpaper-position',
]

/**
 * Reflects the wallpaper selection onto `<html>` for wallpaper.css: the
 * attribute gates every wallpaper rule (absent for 'none', so the plain theme
 * is restored exactly), and `--ari-wallpaper-image` carries the scene's URL.
 *
 * The URL comes from the registry's bundled import rather than a `url()`
 * literal in the CSS: that file is `@import`ed, so its relative asset paths
 * survive the production build unrebased and unhashed, which broke the
 * packaged app while working in dev (see wallpaper.css).
 */
function applyWallpaperAttr(
  root: HTMLElement,
  wallpaper: WallpaperSetting,
  themed: ThemeWallpaper | null = null,
): void {
  for (const prop of THEME_WALLPAPER_PROPS) root.style.removeProperty(prop)
  delete root.dataset['ariWallpaperSharp']
  if (themed) {
    root.dataset['ariWallpaper'] = 'theme'
    root.style.setProperty('--ari-wallpaper-image', `url("${themed.src}")`)
    root.style.setProperty('--ari-wallpaper-blur', `${themed.blur}px`)
    root.style.setProperty('--ari-wallpaper-tint', `${themed.tint}%`)
    root.style.setProperty('--ari-wallpaper-position', `${themed.focus.x}% ${themed.focus.y}%`)
    if (themed.blur === 0) root.dataset['ariWallpaperSharp'] = ''
    return
  }
  if (wallpaper === 'none') {
    delete root.dataset['ariWallpaper']
    root.style.removeProperty('--ari-wallpaper-image')
    return
  }
  root.dataset['ariWallpaper'] = wallpaper
  const src = wallpapers.find((w) => w.id === wallpaper)?.src
  if (src === undefined) root.style.removeProperty('--ari-wallpaper-image')
  else root.style.setProperty('--ari-wallpaper-image', `url("${src}")`)
}

/**
 * Paints the cached theme onto `<html>` before React mounts, so a light-theme
 * user never sees a frame of the default dark palette. Call once from the
 * renderer entry point; the provider re-applies (and corrects) after hydration.
 * Deliberately not an inline `<script>` in index.html: the packaged CSP is
 * `default-src 'self'` and inline script would require loosening it.
 */
export function applyCachedTheme(): void {
  const prefs = readCache()
  const custom =
    prefs.activeCustomTheme?.id === prefs.mode
      ? prefs.activeCustomTheme
      : prefs.customThemes?.find((entry) => entry.id === prefs.mode)
  const theme = custom
    ? resolveCustomTheme(custom)
    : prefs.mode === 'system'
      ? systemTheme(matches('(prefers-color-scheme: dark)'))
      : themes[isThemeId(prefs.mode) ? prefs.mode : defaultThemeId]
  const root = document.documentElement
  root.dataset['ariTheme'] = custom?.base ?? theme.id
  root.dataset['ariScheme'] = theme.scheme
  delete root.dataset['ariGlass']
  applyWallpaperAttr(root, prefs.wallpaper, themeWallpaper(custom))
  paintCustomTheme(custom)
}

/** Where the last click landed, so a theme change can open outward from it. */
let lastClick: { x: number; y: number; at: number } | null = null

function trackClick(event: MouseEvent): void {
  // A keyboard-activated click reports (0, 0); use the control's own centre.
  if (event.detail === 0 && event.target instanceof Element) {
    const box = event.target.getBoundingClientRect()
    lastClick = { x: box.left + box.width / 2, y: box.top + box.height / 2, at: performance.now() }
    return
  }
  lastClick = { x: event.clientX, y: event.clientY, at: performance.now() }
}

/** How long after a click a theme change still counts as its consequence. */
const REVEAL_WINDOW_MS = 800

/**
 * Applies a theme change inside a view transition where the engine has one,
 * so the palette is revealed outward from the click that chose it rather than
 * every colour snapping at once (see motion.css). A change nobody clicked for
 * — the OS switching scheme — cross-fades instead. Falls back to a plain
 * synchronous apply without the API or under reduced motion.
 */
function revealTheme(root: HTMLElement, apply: () => void): void {
  const start = (
    document as { startViewTransition?: (update: () => void) => { finished: Promise<void> } }
  ).startViewTransition
  const still = 'ariReducedMotion' in root.dataset || matches('(prefers-reduced-motion: reduce)')
  if (typeof start !== 'function' || still) {
    apply()
    return
  }
  const click = lastClick
  if (click !== null && performance.now() - click.at < REVEAL_WINDOW_MS) {
    root.style.setProperty('--ari-reveal-x', `${click.x}px`)
    root.style.setProperty('--ari-reveal-y', `${click.y}px`)
    root.dataset['ariThemeReveal'] = ''
  }
  const settle = (): void => {
    delete root.dataset['ariThemeReveal']
    root.style.removeProperty('--ari-reveal-x')
    root.style.removeProperty('--ari-reveal-y')
  }
  start.call(document, apply).finished.then(settle, settle)
}

/** Subscribes to a media query, returning its current match state. */
function useMediaQuery(query: string): boolean {
  const [matched, setMatched] = useState(() => matches(query))
  useEffect(() => {
    let list: MediaQueryList
    try {
      list = window.matchMedia(query)
    } catch {
      return
    }
    const onChange = (event: MediaQueryListEvent): void => setMatched(event.matches)
    setMatched(list.matches)
    list.addEventListener('change', onChange)
    return () => list.removeEventListener('change', onChange)
  }, [query])
  return matched
}

/**
 * The bar wears a bundled palette (the active one, or the one a custom theme is
 * built on), so it looks like Ari's own toasts but no theme data can make it
 * unreadable. Literal values only: page variables are theme-controlled.
 */
function recoveryCss(c: Theme['colors']): string {
  return `aside{all:initial;position:fixed;inset:48px 16px auto auto;margin:0;z-index:2147483647;box-sizing:border-box;width:320px;max-width:calc(100vw - 32px);padding:12px;border:1px solid ${c['border-strong']};border-radius:12px;background:${c['surface-1']};color:${c.fg};font:13px/20px "Geist Variable",Geist,system-ui,sans-serif;box-shadow:${c['shadow-3']};display:flex;align-items:flex-start;gap:10px}
.dot{flex:none;width:6px;height:6px;margin-top:7px;border-radius:50%;background:${c.accent}}
.dot.warn{background:${c.warning}}
.body{flex:1;min-width:0}
.title{display:block;font-weight:500}
.detail{display:block;margin-top:2px;font-size:12px;line-height:18px;color:${c['fg-muted']}}
.actions{display:flex;gap:6px;margin-top:10px}
button{all:initial;box-sizing:border-box;padding:4px 10px;border-radius:8px;font:500 12px/18px "Geist Variable",Geist,system-ui,sans-serif;color:${c.fg};background:${c['surface-2']};cursor:pointer}
button:hover{background:${c['surface-3']}}
button.primary{background:${c.accent};color:${c['fg-on-accent']}}
button.primary:hover{background:${c['accent-hover']}}
button.close{flex:none;padding:2px;width:24px;height:24px;display:flex;align-items:center;justify-content:center;background:none;color:${c['fg-subtle']}}
button.close:hover{background:${c['surface-2']};color:${c.fg}}
button:focus-visible{outline:2px solid ${c['accent-ring']};outline-offset:1px}`
}

/** The top layer paints above everything the page draws, including a theme's overlays. */
function showOnTop(element: HTMLElement | null): void {
  if (!element || typeof element.showPopover !== 'function') return
  try {
    if (!element.matches(':popover-open')) element.showPopover()
  } catch {
    // Without popover support the bar stays fixed at the top of the page.
  }
}

export function ThemeProvider({
  children,
  persistence,
}: {
  children: ReactNode
  persistence?: ThemePersistence
}) {
  const [prefs, setPrefs] = useState<ThemePreferences>(readCache)
  const [preview, setPreview] = useState<CustomTheme | null>(null)
  const [seconds, setSeconds] = useState(30)
  const [saveError, setSaveError] = useState(false)
  const saveGeneration = useRef(0)
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)')
  // Gates the save effect: writing the localStorage cache back before the
  // durable copy has been read would clobber it with a stale value.
  const [hydrated, setHydrated] = useState(!persistence)

  // Adopt the durable copy once; the cache only exists to avoid a flash.
  useEffect(() => {
    if (!persistence) return
    let cancelled = false
    persistence.load().then(
      (stored) => {
        if (cancelled) return
        if (stored) {
          const customThemes = readableLibrary(stored.customThemes)
          setPrefs((current) => ({
            mode:
              stored.mode === 'system' ||
              isThemeId(stored.mode) ||
              customThemes.some((theme) => theme.id === stored.mode)
                ? stored.mode!
                : 'system',
            wallpaper: isWallpaperSetting(stored.wallpaper) ? stored.wallpaper : current.wallpaper,
            customThemes,
            activeCustomTheme:
              readableTheme(stored.activeCustomTheme) ??
              customThemes.find((entry) => entry.id === stored.mode),
          }))
        }
        setHydrated(true)
      },
      () => {
        // Unreadable durable store: keep the cached preferences and allow
        // later user changes to persist rather than freezing the UI.
        if (!cancelled) setHydrated(true)
      },
    )
    return () => {
      cancelled = true
    }
  }, [persistence])

  const custom =
    preview ??
    (prefs.activeCustomTheme?.id === prefs.mode
      ? prefs.activeCustomTheme
      : prefs.customThemes?.find((entry) => entry.id === prefs.mode))
  const theme = useMemo(
    () =>
      custom
        ? resolveCustomTheme(custom)
        : prefs.mode === 'system'
          ? systemTheme(prefersDark)
          : themes[isThemeId(prefs.mode) ? prefs.mode : defaultThemeId],
    [custom, prefs.mode, prefersDark],
  )
  const confirmedThemeId =
    prefs.mode === 'system'
      ? systemTheme(prefersDark).id
      : isThemeId(prefs.mode) || prefs.customThemes?.some((entry) => entry.id === prefs.mode)
        ? prefs.mode
        : defaultThemeId

  const adoptLibrary = useCallback((event: ThemeLibraryEvent) => {
    const customThemes = readableLibrary(event.themes)
    setPrefs((current) => ({
      ...current,
      customThemes,
      ...(event.reset ||
      (current.mode.startsWith('custom:') &&
        !customThemes.some((entry) => entry.id === current.mode))
        ? { mode: defaultThemeId, activeCustomTheme: null }
        : {}),
    }))
    setPreview((current) =>
      event.reset
        ? null
        : event.previewId
          ? (customThemes.find((entry) => entry.id === event.previewId) ?? null)
          : current && customThemes.some((entry) => entry.id === current.id)
            ? current
            : null,
    )
  }, [])
  useEffect(() => persistence?.subscribe?.(adoptLibrary), [persistence, adoptLibrary])
  useEffect(() => {
    if (!preview) return
    setSeconds(30)
    const deadline = Date.now() + 30_000
    const clock = window.setInterval(
      () => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))),
      1000,
    )
    const revert = window.setTimeout(() => setPreview(null), 30_000)
    return () => {
      window.clearInterval(clock)
      window.clearTimeout(revert)
    }
  }, [preview])

  useEffect(() => {
    document.addEventListener('click', trackClick, true)
    return () => document.removeEventListener('click', trackClick, true)
  }, [])

  const painted = useRef(false)
  const themedWallpaper = themeWallpaper(custom)
  useEffect(() => {
    const themed = themeWallpaper(custom)
    const root = document.documentElement
    const apply = (): void => {
      root.dataset['ariTheme'] = custom?.base ?? theme.id
      root.dataset['ariScheme'] = theme.scheme
      delete root.dataset['ariGlass']
      applyWallpaperAttr(root, prefs.wallpaper, themed)
      paintCustomTheme(custom)
    }
    // The first run only confirms what applyCachedTheme already painted, and a
    // wallpaper change is not a theme change: neither is worth a transition.
    if (!painted.current || root.dataset['ariTheme'] === theme.id) apply()
    else revealTheme(root, apply)
    painted.current = true
  }, [theme, custom, prefs.wallpaper])
  const bakeSrc = themedWallpaper?.src ?? wallpapers.find((w) => w.id === prefs.wallpaper)?.src
  const bakeBlur = themedWallpaper?.blur
  const bakeFocusX = themedWallpaper?.focus.x
  const bakeFocusY = themedWallpaper?.focus.y
  useEffect(() => {
    void persistence?.paint?.(theme.id, custom).catch(() => undefined)
  }, [persistence, theme, custom])

  // Swap the live backdrop blur for a baked one (see wallpaper-bake.ts).
  useEffect(() => {
    if (bakeSrc === undefined || bakeBlur === 0 || !canBakeWallpaper()) return
    const focus =
      bakeFocusX === undefined || bakeFocusY === undefined
        ? undefined
        : { x: bakeFocusX / 100, y: bakeFocusY / 100 }
    return installWallpaperBake(document.documentElement, bakeSrc, {}, bakeBlur, focus)
  }, [bakeSrc, bakeBlur, bakeFocusX, bakeFocusY])

  useEffect(() => {
    writeCache(prefs)
    if (!persistence || !hydrated) return
    const generation = ++saveGeneration.current
    void persistence
      .save({
        mode: prefs.mode,
        wallpaper: prefs.wallpaper,
        themeId: confirmedThemeId,
        ...(prefs.activeCustomTheme !== undefined
          ? { activeCustomTheme: prefs.activeCustomTheme }
          : {}),
      })
      .then(
        () => {
          if (saveGeneration.current === generation) setSaveError(false)
        },
        () => {
          if (saveGeneration.current === generation) setSaveError(true)
        },
      )
  }, [persistence, prefs, confirmedThemeId, hydrated])

  const setMode = useCallback((mode: ThemeMode) => {
    setPreview(null)
    setPrefs((current) => {
      const next = current.customThemes?.find((entry) => entry.id === mode)
      return mode === 'system' || isThemeId(mode) || next
        ? {
            ...current,
            mode,
            activeCustomTheme: next ?? (current.activeCustomTheme ? null : undefined),
          }
        : current
    })
  }, [])
  const setTheme = useCallback((id: string) => setMode(id), [setMode])
  const previewTheme = useCallback(
    (id: string) => {
      setPreview(prefs.customThemes?.find((entry) => entry.id === id) ?? null)
    },
    [prefs.customThemes],
  )
  const resetTheme = useCallback(() => {
    setPreview(null)
    setPrefs((current) => ({
      ...current,
      mode: defaultThemeId,
      activeCustomTheme: null,
      wallpaper: 'none',
    }))
  }, [])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.altKey &&
        event.shiftKey &&
        event.code === 'KeyT'
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
        resetTheme()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [resetTheme])
  const setWallpaper = useCallback((wallpaper: WallpaperSetting) => {
    setPrefs((current) => ({ ...current, wallpaper }))
  }, [])

  const value = useMemo<ThemeContextValue>(
    () => ({
      themeId: theme.id,
      theme,
      setTheme,
      mode: prefs.mode,
      setMode,
      resolvedScheme: theme.scheme,
      wallpaper: prefs.wallpaper,
      setWallpaper,
      customThemes: prefs.customThemes ?? [],
      activeCustomTheme: prefs.activeCustomTheme,
      paintedCustomTheme: custom ?? null,
      adoptLibrary,
      previewTheme,
      resetTheme,
    }),
    [
      theme,
      setTheme,
      prefs.mode,
      setMode,
      prefs.wallpaper,
      setWallpaper,
      prefs.customThemes,
      prefs.activeCustomTheme,
      custom,
      adoptLibrary,
      previewTheme,
      resetTheme,
    ],
  )

  return (
    <ThemeContext.Provider value={value}>
      {children}
      {/* Only while a preview runs or a save failed. A kept theme is undone with
          the shortcut, Settings → Appearance or `ari theme reset`. Shielded and in
          the top layer, so theme CSS can neither restyle the bar nor paint over it. */}
      {(preview || saveError) &&
        createPortal(
          <Shielded
            css={recoveryCss(
              themes[custom?.base ?? (isThemeId(theme.id) ? theme.id : defaultThemeId)].colors,
            )}
          >
            <aside
              ref={showOnTop}
              popover="manual"
              data-ari-theme-recovery=""
              aria-label="Theme recovery"
            >
              {preview ? (
                <>
                  <span className="dot" />
                  <div className="body" role="status">
                    <span className="title">Previewing {preview.name}</span>
                    <span className="detail">
                      Goes back to your theme in {seconds}s unless you keep it.
                    </span>
                    <div className="actions">
                      <button
                        className="primary"
                        onClick={() => {
                          setPrefs((current) => ({
                            ...current,
                            mode: preview.id,
                            activeCustomTheme: preview,
                          }))
                          setPreview(null)
                        }}
                      >
                        Keep theme
                      </button>
                      <button onClick={() => setPreview(null)}>Revert</button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <span className="dot warn" />
                  <div className="body" role="status">
                    <span className="title">Your theme choice was not saved</span>
                    <span className="detail">
                      It stays on for now, but Ari may open with another theme next time.
                    </span>
                    <div className="actions">
                      <button title="Ctrl/⌘+Alt+Shift+T" onClick={resetTheme}>
                        Reset theme
                      </button>
                    </div>
                  </div>
                  <button
                    className="close"
                    aria-label="Dismiss"
                    onClick={() => setSaveError(false)}
                  >
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path
                        d="M3 3l6 6M9 3l-6 6"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                </>
              )}
            </aside>
          </Shielded>,
          document.body,
        )}
    </ThemeContext.Provider>
  )
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider')
  return ctx
}

/** The custom theme on screen and its scheme; a built-in dark theme outside a provider. */
export function usePaintedTheme(): { custom: CustomTheme | null; scheme: 'light' | 'dark' } {
  const ctx = useContext(ThemeContext)
  return { custom: ctx?.paintedCustomTheme ?? null, scheme: ctx?.theme.scheme ?? 'dark' }
}

/**
 * The active palette as theme data, not as the page's CSS variables, which theme CSS
 * can override. The default theme's outside a provider.
 */
export function useThemeColors(): Theme['colors'] {
  return useContext(ThemeContext)?.theme.colors ?? themes[defaultThemeId].colors
}
