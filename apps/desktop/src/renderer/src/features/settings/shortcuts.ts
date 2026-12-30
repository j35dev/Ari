export interface AppShortcut {
  /** Stable logical action id, shared with the future keybindings layer. */
  id: string
  /** Human-readable row label. */
  label: string
  /**
   * Logical chord; `Mod` resolves to Ctrl or Cmd per platform at render time.
   * Chords without `Mod` render literally (Ctrl+Tab is cross-platform).
   */
  chord: string
}

/**
 * The app's global shortcut map — single source for the Keybindings settings
 * table, the cheat-sheet overlay, and the runtime window-level key handler.
 */
export const APP_SHORTCUTS: readonly AppShortcut[] = [
  { id: 'TogglePalette', label: 'Toggle command palette', chord: 'Mod+K' },
  { id: 'NewSession', label: 'New session', chord: 'Mod+N' },
  { id: 'OpenAria', label: 'Open Aria', chord: 'Mod+0' },
  { id: 'ContentSearch', label: 'Search project content', chord: 'Mod+Shift+F' },
  { id: 'Find', label: 'Find in conversation or terminal', chord: 'Mod+F' },
  { id: 'EveryStep', label: 'Show every step and thought', chord: 'Mod+O' },
  { id: 'PreviousPrompt', label: 'Previous prompt in the conversation', chord: 'Mod+↑' },
  { id: 'NextPrompt', label: 'Next prompt in the conversation', chord: 'Mod+↓' },
  { id: 'TogglePanel', label: 'Toggle side panel', chord: 'Mod+Alt+B' },
  { id: 'ToggleTerminal', label: 'Toggle terminal panel', chord: 'Ctrl+`' },
  { id: 'JumpToSession', label: 'Jump to session 1–9', chord: 'Mod+1…9' },
  { id: 'NextSession', label: 'Next session', chord: 'Ctrl+Tab' },
  { id: 'PreviousSession', label: 'Previous session', chord: 'Ctrl+Shift+Tab' },
  { id: 'SplitRight', label: 'Split pane right', chord: 'Mod+\\' },
  { id: 'SplitDown', label: 'Split pane down', chord: 'Mod+Shift+\\' },
  { id: 'FocusPane', label: 'Focus the pane in that direction', chord: 'Mod+Shift+Arrow' },
  { id: 'NewSpace', label: 'New space', chord: 'Mod+Alt+T' },
  { id: 'NextSpace', label: 'Next space', chord: 'Ctrl+PageDown' },
  { id: 'PreviousSpace', label: 'Previous space', chord: 'Ctrl+PageUp' },
  { id: 'JumpToSpace', label: 'Jump to space 1–9', chord: 'Mod+Alt+1…9' },
  { id: 'CloseSpace', label: 'Close space', chord: 'Mod+Alt+W' },
  { id: 'ClosePalette', label: 'Close palette', chord: 'Escape' },
  { id: 'StopTurn', label: 'Stop the running turn', chord: 'Escape' },
]

export function appShortcuts(ariaEnabled = false): readonly AppShortcut[] {
  return APP_SHORTCUTS.filter((shortcut) => ariaEnabled || shortcut.id !== 'OpenAria')
}
