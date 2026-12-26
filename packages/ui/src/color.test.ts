import { describe, expect, it } from 'vitest'
import { contrastRatio, oklchToHex, parseOklch } from './color'
import { themes } from './themes'

describe('parseOklch', () => {
  it('reads lightness, chroma, hue and optional alpha', () => {
    expect(parseOklch('oklch(0.673 0.182 276.94)')).toEqual({
      l: 0.673,
      c: 0.182,
      h: 276.94,
      alpha: 1,
    })
    expect(parseOklch('oklch(1 0 0 / 8%)')?.alpha).toBeCloseTo(0.08, 5)
    expect(parseOklch('oklch(0.5 0.1 200 / 0.4)')?.alpha).toBeCloseTo(0.4, 5)
  })

  it('rejects non-oklch input', () => {
    expect(parseOklch('#ffffff')).toBeNull()
    expect(parseOklch('rgb(0 0 0)')).toBeNull()
    expect(() => contrastRatio('#fff', 'oklch(0.09 0 0)')).toThrow(/unparseable/)
  })
})

describe('relativeLuminance', () => {
  it('yields 21:1 for black on white', () => {
    expect(contrastRatio('oklch(1 0 0)', 'oklch(0 0 0)')).toBeCloseTo(21, 1)
  })
})

describe('oklchToHex', () => {
  it('converts achromatic and chromatic literals to sRGB hex', () => {
    expect(oklchToHex('oklch(1 0 0)')).toBe('#ffffff')
    expect(oklchToHex('oklch(0 0 0)')).toBe('#000000')
    expect(oklchToHex('oklch(0.09 0 0)')).toMatch(/^#0[0-9a-f]{5}$/)
    expect(oklchToHex('nope')).toBeNull()
  })

  it('drops alpha so window backdrops stay opaque', () => {
    expect(oklchToHex('oklch(0.5 0 0 / 20%)')).toBe(oklchToHex('oklch(0.5 0 0)'))
  })
})

describe('measured palette contrast', () => {
  // Exact ratios for one chromatic palette catch errors in the oklab conversion.
  it('verdant holds its measured ratios', () => {
    const theme = themes.verdant
    expect(contrastRatio(theme.colors.fg, theme.colors.bg)).toBeCloseTo(16.75, 1)
    expect(contrastRatio(theme.colors['fg-muted'], theme.colors.bg)).toBeCloseTo(9.38, 1)
    expect(contrastRatio(theme.colors.accent, theme.colors['surface-1'])).toBeCloseTo(11.07, 1)
  })
})
