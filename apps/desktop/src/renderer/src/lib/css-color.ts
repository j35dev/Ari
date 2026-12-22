/** Reads a theme token, which may be missing before a theme is applied. */
export function readToken(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value.length > 0 ? value : fallback
}

/**
 * Any CSS color as `#rrggbb`, resolved through a 1x1 canvas, for libraries that
 * cannot parse the theme's `oklch()` and `color-mix()` values.
 */
export function cssHex(color: string, fallback: string): string {
  const probe = document.createElement('canvas')
  probe.width = 1
  probe.height = 1
  const context = probe.getContext('2d', { willReadFrequently: true })
  if (context === null) return fallback
  context.fillStyle = fallback
  context.fillStyle = color
  context.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`
}
