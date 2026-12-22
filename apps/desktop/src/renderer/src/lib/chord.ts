function isApplePlatform(): boolean {
  return /mac|iphone|ipad|ipod/i.test(navigator.platform)
}

/** Splits a logical chord into display keys, resolving `Mod` for the current platform. */
export function resolveChord(chord: string): string[] {
  const modLabel = isApplePlatform() ? 'Cmd' : 'Ctrl'
  return chord.split('+').map((key) => (key === 'Mod' ? modLabel : key))
}

/** The same chord as one label: `Ctrl+S`. */
export function chordLabel(chord: string): string {
  return resolveChord(chord).join('+')
}
