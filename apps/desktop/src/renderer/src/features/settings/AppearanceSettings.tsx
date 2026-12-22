import type { ReactNode } from 'react'
import { Check, Monitor } from 'lucide-react'
import { createLogger } from '@ari/shared/logger'
import { Switch } from '@ari/ui/switch'
import { useTheme } from '@ari/ui/theme-provider'
import { themeList } from '@ari/ui/themes'
import type { Theme } from '@ari/ui/themes'
import { wallpapers } from '@ari/ui/wallpapers'
import { defaultSettings, type Settings } from '@ari/contracts/settings'
import { codeFonts, interfaceFonts } from '../../lib/appearance'
import type { Wallpaper } from '@ari/ui/wallpapers'
import { SettingsPage } from './SettingsPage'
import { SettingsRow } from './SettingsRow'
import {
  SETTINGS_FIELD_CLASS,
  SETTINGS_HINT_CLASS,
  SETTINGS_LABEL_CLASS,
  SettingsSection,
} from './SettingsSection'
import { useEngineSettings } from './useEngineSettings'
import { ThemeLibrary } from './ThemeLibrary'
import { WidgetLibrary } from './WidgetLibrary'

const log = createLogger('settings:appearance')

/**
 * A theme as the app would wear it, drawn small: the sidebar and its rows, a
 * turn on its run line, and the composer. Straight from the registry palette.
 */
function ThemePreview({ theme }: { theme: Theme }) {
  const { colors } = theme
  const bar = (color: string, width: string, opacity = 1) => (
    <span className="block h-[3px] rounded-full" style={{ background: color, width, opacity }} />
  )
  return (
    <span
      aria-hidden="true"
      className="flex aspect-[16/10] w-full overflow-hidden rounded-[5px]"
      style={{ background: colors.bg, boxShadow: `inset 0 0 0 1px ${colors.border}` }}
    >
      <span
        className="flex w-[28%] flex-col gap-[5px] px-[6px] pt-[9px]"
        style={{ background: colors['surface-0'], borderRight: `1px solid ${colors.border}` }}
      >
        {bar(colors.fg, '80%', 0.8)}
        {bar(colors['fg-subtle'], '100%', 0.6)}
        {bar(colors['fg-subtle'], '70%', 0.6)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col px-[10px] pb-[7px] pt-[9px]">
        <span className="flex items-center gap-[5px]">
          <span
            className="size-[6px] shrink-0 rounded-full"
            style={{ boxShadow: `inset 0 0 0 1.5px ${colors.accent}` }}
          />
          {bar(colors.fg, '55%', 0.9)}
        </span>
        <span
          className="ml-[2.5px] mt-[4px] flex flex-1 flex-col gap-[5px] pl-[8px]"
          style={{ borderLeft: `1px solid ${colors.border}` }}
        >
          {bar(colors['fg-subtle'], '90%', 0.7)}
          {bar(colors['fg-subtle'], '62%', 0.7)}
        </span>
        <span
          className="mt-[6px] flex h-[14px] items-center justify-end rounded-[4px] px-[4px]"
          style={{ background: colors['surface-1'], boxShadow: `inset 0 0 0 1px ${colors.border}` }}
        >
          <span className="size-[6px] rounded-full" style={{ background: colors.accent }} />
        </span>
      </span>
    </span>
  )
}

/** Grids of swatches: as many 140px columns as the card has room for. */
const SWATCH_GRID_CLASS = 'grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2.5'

/**
 * Selectable swatch: a preview above its name. The chosen one is ringed in the
 * accent and ticked.
 */
function SwatchTile({
  label,
  description,
  selected,
  preview,
  onSelect,
}: {
  label: string
  description: string
  selected: boolean
  preview: ReactNode
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      title={description}
      onClick={onSelect}
      className={`flex w-full min-w-0 flex-col gap-2 rounded-lg border p-1.5 pb-2 text-left text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring ${
        selected
          ? 'border-accent text-fg shadow-[0_0_0_1px_var(--ari-accent)]'
          : 'border-transparent text-fg-muted hover:bg-fg/[0.045] hover:text-fg'
      }`}
    >
      {preview}
      <span className="flex min-w-0 items-center gap-1.5 px-1">
        <span className={`min-w-0 flex-1 truncate ${selected ? 'font-medium' : ''}`}>{label}</span>
        {selected ? (
          <span className="grid size-4 shrink-0 place-items-center rounded-full bg-accent text-fg-on-accent">
            <Check size={11} strokeWidth={2.5} aria-hidden />
          </span>
        ) : null}
      </span>
    </button>
  )
}

function ThemeGroup({
  title,
  themes,
  selectedMode,
  onSelect,
}: {
  title: string
  themes: readonly Theme[]
  selectedMode: string
  onSelect: (id: string) => void
}) {
  return (
    <section aria-label={title} className="px-2 pb-4 pt-3.5">
      <h3 className="mb-1.5 px-2 text-[13px] text-fg-subtle">{title}</h3>
      <div role="radiogroup" aria-label={title} className={SWATCH_GRID_CLASS}>
        {themes.map((theme) => (
          <SwatchTile
            key={theme.id}
            label={theme.label}
            description={theme.description}
            selected={selectedMode === theme.id}
            preview={<ThemePreview theme={theme} />}
            onSelect={() => onSelect(theme.id)}
          />
        ))}
      </div>
    </section>
  )
}

/** 16:9 preview of a bundled scene; 'none' renders the plain theme backdrop. */
function WallpaperThumb({ wallpaper, theme }: { wallpaper: Wallpaper | null; theme: Theme }) {
  if (wallpaper) {
    return (
      <img
        src={wallpaper.src}
        alt=""
        aria-hidden="true"
        className="block aspect-video w-full rounded-sm object-cover"
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      className="block aspect-video w-full rounded-sm"
      style={{
        background: theme.colors.bg,
        boxShadow: `inset 0 0 0 1px ${theme.colors.border}`,
      }}
    />
  )
}

/**
 * Appearance settings: theme picker (Light/Dark groups plus "Follow system"),
 * wallpaper picker, and reduced motion. Theme and wallpaper state live in the
 * ThemeProvider, which persists through the engine settings store; reduced
 * motion is written here directly.
 */
export function AppearanceSettings() {
  const { settings, update } = useEngineSettings()
  const { mode, setMode, theme, wallpaper, setWallpaper } = useTheme()
  const reducedMotion = settings?.appearance.reducedMotion ?? false
  const saveAppearance = (patch: Partial<Settings['appearance']>) => {
    void update({ appearance: patch }).catch((error: unknown) => {
      log.warn('failed to persist appearance', { error })
    })
  }
  const selectClass = `${SETTINGS_FIELD_CLASS} w-52`

  const handleReducedMotionChange = (checked: boolean) => {
    void update({ appearance: { reducedMotion: checked } }).catch((error: unknown) => {
      log.warn('failed to persist reduced motion', { error })
    })
  }

  const dark = themeList.filter((t) => t.scheme === 'dark')
  const light = themeList.filter((t) => t.scheme === 'light')
  const followingSystem = mode === 'system'

  return (
    <SettingsPage title="Appearance" description="Palette, wallpaper, type, and motion.">
      <SettingsSection
        title="Theme"
        description="Pick a palette, or follow the system light/dark preference."
        action={<span className="text-[13px] text-fg-subtle">{theme.label}</span>}
      >
        <div role="radiogroup" aria-label="Follow system">
          <button
            type="button"
            role="radio"
            aria-checked={followingSystem}
            onClick={() => setMode('system')}
            className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            <Monitor
              size={16}
              strokeWidth={1.7}
              className="shrink-0 text-fg-subtle"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className={`block ${SETTINGS_LABEL_CLASS}`}>Follow system</span>
              <span className={`mt-0.5 block ${SETTINGS_HINT_CLASS}`}>
                Matches your OS light and dark preference automatically.
              </span>
            </span>
            <span
              aria-hidden="true"
              className={`flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                followingSystem ? 'border-accent bg-accent' : 'border-border-strong'
              }`}
            >
              {followingSystem ? <span className="size-1.5 rounded-full bg-bg" /> : null}
            </span>
          </button>
        </div>
        <ThemeGroup title="Dark" themes={dark} selectedMode={mode} onSelect={setMode} />
        <ThemeGroup title="Light" themes={light} selectedMode={mode} onSelect={setMode} />
      </SettingsSection>
      <ThemeLibrary />
      <WidgetLibrary />

      <SettingsSection
        title="Wallpaper"
        description="A scene behind every palette, softly scrimmed so text stays readable."
      >
        <div role="radiogroup" aria-label="Wallpaper" className={`${SWATCH_GRID_CLASS} p-3.5`}>
          <SwatchTile
            label="None"
            description="Solid theme background."
            selected={wallpaper === 'none'}
            preview={<WallpaperThumb wallpaper={null} theme={theme} />}
            onSelect={() => setWallpaper('none')}
          />
          {wallpapers.map((entry) => (
            <SwatchTile
              key={entry.id}
              label={entry.label}
              description={entry.description}
              selected={wallpaper === entry.id}
              preview={<WallpaperThumb wallpaper={entry} theme={theme} />}
              onSelect={() => setWallpaper(entry.id)}
            />
          ))}
        </div>
      </SettingsSection>

      <SettingsSection
        title="Typography"
        description="Fonts, size, width, and how the conversation reads."
      >
        <SettingsRow
          label="Interface font"
          hint="Choose the typeface for the app and conversation. Bundled fonts also work offline."
        >
          <select
            aria-label="Interface font"
            value={settings?.appearance.fontFamily ?? 'theme'}
            className={selectClass}
            onChange={(event) =>
              saveAppearance({
                fontFamily: event.target.value as Settings['appearance']['fontFamily'],
              })
            }
          >
            {interfaceFonts.map((font) => (
              <option key={font.id} value={font.id}>
                {font.label}
              </option>
            ))}
          </select>
        </SettingsRow>
        <SettingsRow
          label="Code and terminal font"
          hint="Set the monospace face for code, diffs, terminal chat, and shell panes."
        >
          <select
            aria-label="Code and terminal font"
            value={settings?.appearance.codeFont ?? 'geist-mono'}
            className={selectClass}
            onChange={(event) =>
              saveAppearance({ codeFont: event.target.value as Settings['appearance']['codeFont'] })
            }
          >
            {codeFonts.map((font) => (
              <option key={font.id} value={font.id}>
                {font.label}
              </option>
            ))}
          </select>
        </SettingsRow>
        <SettingsRow
          label="Text size"
          hint="Adjust chat messages and the composer. Sidebar and app controls keep their original size."
        >
          <select
            aria-label="Text size"
            value={Math.min(
              18,
              settings?.appearance.fontSize ?? defaultSettings.appearance.fontSize,
            )}
            className={selectClass}
            onChange={(event) =>
              saveAppearance({
                fontSize: Number(event.target.value) as Settings['appearance']['fontSize'],
              })
            }
          >
            <option value={14}>Small</option>
            <option value={15}>Compact</option>
            <option value={16}>Default</option>
            <option value={17}>Comfortable</option>
            <option value={18}>Larger</option>
          </select>
        </SettingsRow>
        <SettingsRow
          label="Chat width"
          hint="Comfortable keeps Ari's original centered width. Choose a wider layout to use more of your workspace."
        >
          <select
            aria-label="Chat width"
            value={settings?.appearance.chatWidth ?? 'comfortable'}
            className={selectClass}
            onChange={(event) =>
              saveAppearance({
                chatWidth: event.target.value as Settings['appearance']['chatWidth'],
              })
            }
          >
            <option value="focused">Focused · 640 px</option>
            <option value="comfortable">Comfortable · 768 px (default)</option>
            <option value="balanced">Balanced · 960 px</option>
            <option value="wide">Wide · 1200 px</option>
            <option value="full">Full width</option>
          </select>
        </SettingsRow>
        <SettingsRow
          label="Chat style"
          hint="Conversation formats replies. Terminal shows plain streamed text and keeps commands, edits, and results expanded."
        >
          <select
            aria-label="Chat style"
            value={settings?.appearance.chatStyle ?? 'conversation'}
            className={selectClass}
            onChange={(event) =>
              saveAppearance({
                chatStyle: event.target.value as Settings['appearance']['chatStyle'],
              })
            }
          >
            <option value="conversation">Conversation</option>
            <option value="terminal">Terminal</option>
          </select>
        </SettingsRow>
        <div className="ari-appearance-preview px-4 py-3.5" aria-label="Typography preview">
          <p className="mb-2 text-[13px] text-fg-subtle">Preview</p>
          <p className="ari-chat-copy text-fg">A little more room to think.</p>
          <p className="mt-2 text-sm leading-relaxed text-fg-muted">
            Explore your project, follow the work, and shape what comes next.
          </p>
          <code className="mt-3 block font-mono text-[12.5px] text-fg-muted">
            {'> ari / workspace'}
          </code>
        </div>
      </SettingsSection>

      <SettingsSection title="Motion">
        <SettingsRow label="Reduce motion" hint="Minimize animations throughout the app.">
          <Switch
            checked={reducedMotion}
            onCheckedChange={handleReducedMotionChange}
            aria-label="Reduce motion"
          />
        </SettingsRow>
      </SettingsSection>
    </SettingsPage>
  )
}
