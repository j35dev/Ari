import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WALLPAPER_BLUR_PX, WALLPAPER_SATURATE } from './wallpaper-bake'

/**
 * wallpaper.css is the whole feature — jsdom cannot evaluate `backdrop-filter`
 * or `color-mix`, so these assertions guard its structure instead: one chrome
 * plate, image-only Haze layers, provider-resolved asset URLs, and no raw colors.
 */
const css = readFileSync(resolve(process.cwd(), 'src/wallpaper.css'), 'utf8')

describe('wallpaper.css', () => {
  it('paints the baked blur once one lands, and blurs live only until then', () => {
    expect(css).toMatch(
      /\[data-ari-wallpaper\]\[data-ari-wallpaper-baked\] body::before \{[^}]*background-image: var\(--ari-wallpaper-baked\)/,
    )
    // The live filter is scoped to the pending state, never the baked one.
    const live =
      /([^{}]+)\{[^}]*backdrop-filter: blur\(var\(--ari-wallpaper-blur, 28px\)\) saturate\(1\.35\)/.exec(
        css,
      )
    expect(live?.[1]).toContain(':not([data-ari-wallpaper-baked])')
    expect(css.match(/^\s*backdrop-filter: blur/gm)).toHaveLength(1)
    // The fallback must be the filter the bake reproduces.
    expect(css).toContain(
      `blur(var(--ari-wallpaper-blur, ${WALLPAPER_BLUR_PX}px)) saturate(${WALLPAPER_SATURATE})`,
    )
  })

  it('takes the scene URL from the provider, never a relative asset path', () => {
    expect(css).toMatch(/body::before \{[^}]*background-image: var\(--ari-wallpaper-image\)/)
    // A `url('./assets/...')` literal here survives the production build
    // unrebased and unhashed — it only ever resolved in dev. This is the
    // regression guard for that: the bundle must not carry asset paths from
    // this file at all.
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/url\(\s*['"]?\.\//)
  })

  it('drops blur under reduced transparency instead of hiding the scene', () => {
    expect(css).toContain('@media (prefers-reduced-transparency: reduce)')
    const media = css.slice(css.indexOf('@media (prefers-reduced-transparency: reduce)'))
    expect(media).toContain('backdrop-filter: none')
    expect(media).toContain('--ari-wallpaper-pane')
    expect(media).toMatch(/\.ari-reading-lane::before \{\s*content: none;/)
  })

  it('derives every color from theme tokens (no raw literals outside tokens.css)', () => {
    const declarations = css.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(declarations).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(declarations).not.toMatch(/\boklch\(/)
    expect(declarations).not.toMatch(/\brgba?\(/)
  })
})
