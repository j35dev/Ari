import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Search } from 'lucide-react'
import { Input } from '@ari/ui/input'
import { Kbd } from '@ari/ui/kbd'
import { row } from '../../lib/recipes'

export interface SettingsIndexEntry {
  /** Element id of the wrapping section this entry scrolls to. */
  section: string
  /** Human-readable setting label shown as the result row. */
  label: string
  /** Extra match terms beyond the label and section name. */
  keywords: string
}

/**
 * Static search index over every settings surface (M12.9). Section ids are
 * emitted by each page's `SettingsPage` wrapper (`settings-appearance`, …).
 * Shell-owned sections (Providers, Endpoints) resolve once their wrappers
 * carry matching ids; until then clicks fall through harmlessly.
 */
export const SETTINGS_SEARCH_INDEX = [
  {
    section: 'settings-integrations',
    label: 'Slack · @Aria',
    keywords: 'slack aria integrations bot socket mode channel project mentions tokens connection',
  },
  {
    section: 'settings-snapshots',
    label: 'SnapShots',
    keywords: 'screenshot capture window global shortcut attachment animation sound image',
  },
  {
    section: 'settings-experimental',
    label: 'Experimental Aria',
    keywords: 'aria coordinator experimental enable disable projects chat',
  },
  {
    section: 'settings-speech',
    label: 'Speech to text',
    keywords:
      'speech microphone dictate dictation general external handy whisper parakeet model download shortcut hold talk audio ducking lower volume music playback',
  },
  {
    section: 'settings-appearance',
    label: 'Theme',
    keywords:
      'theme accent light dark preview appearance custom library neon import export agent design',
  },
  {
    section: 'settings-appearance',
    label: 'Wallpaper',
    keywords: 'background scene anime city moon galaxy backdrop image appearance',
  },
  {
    section: 'settings-appearance',
    label: 'Reduce motion',
    keywords: 'animation accessibility movement transitions',
  },
  {
    section: 'settings-appearance',
    label: 'Interface font',
    keywords:
      'typography typeface geist inter jakarta dm instrument newsreader mono system serif jetbrains fira manrope source appearance',
  },
  {
    section: 'settings-appearance',
    label: 'Code and terminal font',
    keywords: 'monospace jetbrains fira cascadia code shell terminal diff font',
  },
  {
    section: 'settings-appearance',
    label: 'Text size',
    keywords: 'font size small compact comfortable larger accessibility chat messages composer',
  },
  {
    section: 'settings-appearance',
    label: 'Chat width',
    keywords: 'compact focused balanced comfortable wide full width spacing margins layout',
  },
  {
    section: 'settings-appearance',
    label: 'Chat style',
    keywords: 'terminal cli streaming conversation commands edits results',
  },
  {
    section: 'settings-providers',
    label: 'Detected providers',
    keywords:
      'claude codex opencode grok pi hermes qoder muse code meta antigravity agy google optional detect rescan health install auth badge',
  },
  {
    section: 'settings-providers',
    label: 'Turn providers on or off',
    keywords:
      'enable disable toggle hide agent model picker optional claude codex opencode grok pi hermes qoder muse code meta antigravity agy google',
  },
  {
    section: 'settings-providers',
    label: 'Provider binary path',
    keywords:
      'executable location custom cli install path browse which claude.exe npm shim connection',
  },
  {
    section: 'settings-agents',
    label: 'Agent configuration files',
    keywords:
      'pi settings.json claude.md agents.md config.toml opencode.json system prompt append extensions packages models thinking configure edit',
  },
  {
    section: 'settings-agents',
    label: 'Agent skills and MCP servers',
    keywords: 'skills skill.md mcp servers tools plugins env command args extensions trust',
  },
  {
    section: 'settings-agents',
    label: 'Import pi sessions',
    keywords: 'import bring in existing history transcript resume pi jsonl past sessions migrate',
  },
  {
    section: 'settings-permissions',
    label: 'Default permission mode',
    keywords: 'ask allow edits full access approve confirm agent tools',
  },
  {
    section: 'settings-permissions',
    label: 'Always-allow commands',
    keywords: 'allowlist run without confirmation exact command',
  },
  {
    section: 'settings-notifications',
    label: 'Discord status',
    keywords: 'discord rich presence playing activity profile status friends',
  },
  {
    section: 'settings-advanced',
    label: 'Keep the computer awake',
    keywords: 'sleep power suspend battery idle standby agent working',
  },
  {
    section: 'settings-machines',
    label: 'Machines',
    keywords:
      'computer computers remote host tailnet tailscale pairing code discover reconnect offline terminal workstation',
  },
  {
    section: 'settings-team',
    label: 'Host a team server',
    keywords:
      'team teammates host server share invite cloudflare tunnel internet network lan address port',
  },
  {
    section: 'settings-remote',
    label: 'Use Ari on your phone',
    keywords:
      'mobile access phone iphone android remote gateway pair qr code scan pairing device revoke invitation link quick connect internet awake',
  },
  {
    section: 'settings-remote',
    label: 'Tailscale and Cloudflare for your phone',
    keywords:
      'tailnet serve https private network phone reachable funnel tunnel domain address same link',
  },
  {
    section: 'settings-endpoints',
    label: 'Model endpoints',
    keywords: 'openai anthropic ollama api key base url custom connection test chat completions',
  },
  {
    section: 'settings-notifications',
    label: 'Sounds',
    keywords:
      'audio chime bell ding alert sound effect finish settle turn complete agent done notification',
  },
  {
    section: 'settings-keybindings',
    label: 'Keyboard shortcuts',
    keywords: 'keybindings keys chords remap mod ctrl cmd cheat sheet map',
  },
  {
    section: 'settings-advanced',
    label: 'Version and updates',
    keywords: 'about app version build number check update upgrade release changelog',
  },
  {
    section: 'settings-advanced',
    label: 'Export diagnostics',
    keywords: 'bug report debug json version user agent',
  },
  {
    section: 'settings-advanced',
    label: 'Settings bundle',
    keywords: 'import export backup migrate json device transfer',
  },
  {
    section: 'settings-advanced',
    label: 'Journal location',
    keywords: 'journal storage sessions folder backup data directory jsonl history',
  },
  {
    section: 'settings-advanced',
    label: 'Clear cached drafts',
    keywords: 'drafts cache delete danger zone reset composer unsent',
  },
] as const satisfies readonly SettingsIndexEntry[]

/** Case-insensitive substring match across label, section name, and keywords. */
export function filterSettingsIndex(query: string): readonly SettingsIndexEntry[] {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return SETTINGS_SEARCH_INDEX
  return SETTINGS_SEARCH_INDEX.filter((entry) =>
    `${entry.label} ${entry.section} ${entry.keywords}`.toLowerCase().includes(needle),
  )
}

const GROUP_LABELS: Record<string, string> = {
  remote: 'Mobile access',
  'source-control': 'Source control',
}

function groupLabel(section: string): string {
  const name = section.replace(/^settings-/, '')
  return GROUP_LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1)
}

/** True when a keypress is going into a text field and must not be taken over. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

/**
 * Settings search (M12.9): filters the static index and jumps to the matching
 * section on click via smooth `scrollIntoView`. A polite live region reports
 * the result count so keyboard and screen-reader users get filter feedback.
 */
export function SettingsSearch({
  onJump,
}: {
  /** Optional: switch the settings overlay to the matching section before scrolling. */
  onJump?: (section: string) => void
} = {}) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const results = useMemo(() => filterSettingsIndex(query), [query])

  // `/` focuses search, unless the user is already typing somewhere.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.defaultPrevented || isTyping(event.target)) return
      event.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Escape') return
    if (query.length > 0) setQuery('')
    else event.currentTarget.blur()
  }

  const handleQueryChange = (event: ChangeEvent<HTMLInputElement>): void => {
    setQuery(event.target.value)
  }

  const jumpToSection = (section: string): void => {
    onJump?.(section)
    const target = document.getElementById(section)
    if (target) {
      target.scrollIntoView({ behavior: 'smooth' })
      return
    }
    requestAnimationFrame(() => {
      document.getElementById(section)?.scrollIntoView({ behavior: 'smooth' })
    })
  }

  const searching = query.trim().length > 0

  return (
    <div className="space-y-1.5">
      <Input
        ref={inputRef}
        type="search"
        aria-label="Search settings"
        aria-keyshortcuts="/"
        placeholder="Search"
        value={query}
        onChange={handleQueryChange}
        onKeyDown={handleKeyDown}
        className="h-8"
        leading={<Search size={14} strokeWidth={1.7} aria-hidden />}
        trailing={searching ? undefined : <Kbd aria-hidden>/</Kbd>}
      />
      {searching ? (
        <ul className="flex flex-col gap-0.5">
          {results.map((entry) => (
            <li key={`${entry.section}:${entry.label}`}>
              <button
                type="button"
                onClick={() => jumpToSection(entry.section)}
                className={`${row} justify-between`}
              >
                <span className="min-w-0 truncate">{entry.label}</span>
                <span className="shrink-0 text-xs text-fg-subtle">{groupLabel(entry.section)}</span>
              </button>
            </li>
          ))}
          {results.length === 0 ? (
            <li className="flex h-8 items-center px-2.5 text-[13px] text-fg-subtle">
              No matching settings
            </li>
          ) : null}
        </ul>
      ) : null}
      <p role="status" className="sr-only">
        {searching ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : ''}
      </p>
    </div>
  )
}
