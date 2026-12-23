/**
 * Ari's brand icons: builds the folded "A" mark from its geometry, writes the
 * SVG masters, and renders every raster the desktop and the phone app ship.
 *
 *   node scripts/gen-icon.mjs
 *
 * A maintainer step (outputs are committed), never part of the build.
 *
 * The mark lives in a 100 x 63 box. Both legs rise at 59 degrees and are 30.5
 * units wide along the baseline, meeting in a short flat cap. The fold is the
 * right leg tucking under the cap along the seam from the cap's right corner
 * down to the inner notch; it is drawn as a faint tint clipped to the
 * silhouette, so every outer corner stays round. Below 40px the tint is
 * invisible, so those sizes use the flat mark, a little larger.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const brandDir = join(root, 'brand')
const buildDir = join(root, 'apps', 'desktop', 'build')
const linuxDir = join(buildDir, 'icons')
const mobileDir = join(root, 'apps', 'mobile', 'public')

// ---- Geometry -------------------------------------------------------------
const W = 100
const H = 63
const ANGLE = (59 * Math.PI) / 180
const S = 1 / Math.tan(ANGLE) // horizontal run per unit of height
const LEG = 30.5
const cap = [H * S, W - H * S]
const notch = [W / 2, H - (W / 2 - LEG) / S]
const P = {
  footLeftOut: [0, H],
  capLeft: [cap[0], 0],
  capRight: [cap[1], 0],
  footRightOut: [W, H],
  footRightIn: [W - LEG, H],
  notch,
  footLeftIn: [LEG, H],
}
// Soft outer corners, a tight notch.
const RADIUS = {
  footLeftOut: 4.4,
  capLeft: 6.5,
  capRight: 6.5,
  footRightOut: 4.4,
  footRightIn: 4.2,
  notch: 1.6,
  footLeftIn: 4.2,
}

const f = (n) => Number(n.toFixed(3))
function roundedPath(names) {
  const corners = names.map((name, i) => {
    const prev = P[names[(i - 1 + names.length) % names.length]]
    const cur = P[name]
    const next = P[names[(i + 1) % names.length]]
    const toward = (a, b, d) => {
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const length = Math.hypot(dx, dy)
      const t = Math.min(d, length / 2) / length
      return [a[0] + dx * t, a[1] + dy * t]
    }
    return { a: toward(cur, prev, RADIUS[name]), c: cur, b: toward(cur, next, RADIUS[name]) }
  })
  let d = `M${f(corners[0].b[0])} ${f(corners[0].b[1])}`
  for (let i = 1; i <= corners.length; i++) {
    const { a, c, b } = corners[i % corners.length]
    d += ` L${f(a[0])} ${f(a[1])} Q${f(c[0])} ${f(c[1])} ${f(b[0])} ${f(b[1])}`
  }
  return `${d} Z`
}
const SILHOUETTE = roundedPath([
  'footLeftOut',
  'capLeft',
  'capRight',
  'footRightOut',
  'footRightIn',
  'notch',
  'footLeftIn',
])
// The tucked leg, as a region that only matters inside the silhouette.
const FOLD = `M${f(cap[1] + 30)} -30 L${f(cap[1])} 0 L${f(notch[0])} ${f(notch[1])} L${f(W - LEG + 2)} ${H + 30} L${W + 40} ${H + 30} Z`

// ---- Colours (sampled from the brand board's light tile) ------------------
const TILE_TOP = '#D9DDF6'
const TILE_BOTTOM = '#F0ECF5'
const INK = '#33355A'
/** The tucked leg catches a little more light than the front face. */
const FOLD_TINT = 'fill="#FFFFFF" fill-opacity="0.07"'

function markGroup(size, x, y, flat) {
  const k = size / W
  const t = `transform="translate(${f(x)} ${f(y)}) scale(${k.toFixed(5)})"`
  if (flat) return `<path ${t} d="${SILHOUETTE}" fill="${INK}"/>`
  return [
    `<defs><clipPath id="ari-mark"><path d="${SILHOUETTE}"/></clipPath></defs>`,
    `<g ${t}><path d="${SILHOUETTE}" fill="${INK}"/>`,
    `<path d="${FOLD}" ${FOLD_TINT} clip-path="url(#ari-mark)"/></g>`,
  ].join('\n')
}

function iconSvg({ size = 1024, flat = false, markRatio = 0.65, maskable = false, bleed = 0.52 }) {
  const m = size * (maskable ? bleed : markRatio)
  const x = (size - m) / 2
  // The optical centre of an "A" sits a hair below the box centre.
  const y = (size - (m * H) / W) / 2 + size * 0.008
  const r = f(size * 0.225)
  const tile = maskable
    ? `<rect width="${size}" height="${size}" fill="url(#ari-tile)"/>`
    : [
        `<rect width="${size}" height="${size}" rx="${r}" fill="url(#ari-tile)"/>`,
        `<rect width="${size}" height="${size}" rx="${r}" fill="none" stroke="#000" stroke-opacity="0.06" stroke-width="${f(size / 256)}"/>`,
      ].join('\n')
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Ari">`,
    `<defs><linearGradient id="ari-tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${TILE_TOP}"/><stop offset="1" stop-color="${TILE_BOTTOM}"/></linearGradient></defs>`,
    tile,
    markGroup(m, x, y, flat),
    '</svg>',
  ].join('\n')
}

/**
 * Android's themed icons take the alpha channel only and tint it themselves,
 * so this is the bare mark inside the maskable safe zone on nothing.
 */
function monochromeSvg(size = 512) {
  const m = size * 0.52
  const k = m / W
  const x = (size - m) / 2
  const y = (size - (m * H) / W) / 2 + size * 0.008
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Ari">`,
    `<path transform="translate(${f(x)} ${f(y)}) scale(${k.toFixed(5)})" d="${SILHOUETTE}" fill="#FFFFFF"/>`,
    '</svg>',
  ].join('\n')
}

const markSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Ari">\n<path d="${SILHOUETTE}" fill="currentColor"/>\n</svg>`

const note = (text) =>
  `<!-- ${text} Generated by scripts/gen-icon.mjs; edit the geometry there. -->\n`
const masters = {
  'icon.svg':
    note('Ari app icon: the folded "A" on the light tile. Master for 40px and up.') + iconSvg({}),
  'icon-small.svg':
    note('Ari app icon for 16-32px: the flat mark, a little larger.') +
    iconSvg({ flat: true, markRatio: 0.7 }),
  'icon-maskable.svg':
    note('Ari maskable icon: full-bleed tile, mark inside the safe zone.') +
    iconSvg({ maskable: true }),
  'mark.svg': note('The bare Ari mark; currentColor fill.') + markSvg,
  'mark-paths.json': JSON.stringify(
    { viewBox: [W, H], silhouette: SILHOUETTE, fold: FOLD },
    null,
    2,
  ),
}

// ---- Rasters ---------------------------------------------------------------
const render = (svg, size) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()

/** An .ico of PNG entries, which Windows Vista and later read directly. */
function ico(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  const dir = Buffer.alloc(16 * entries.length)
  let offset = 6 + dir.length
  entries.forEach(({ size, png }, i) => {
    const at = i * 16
    dir.writeUInt8(size >= 256 ? 0 : size, at)
    dir.writeUInt8(size >= 256 ? 0 : size, at + 1)
    dir.writeUInt16LE(1, at + 4)
    dir.writeUInt16LE(32, at + 6)
    dir.writeUInt32LE(png.length, at + 8)
    dir.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)])
}

mkdirSync(brandDir, { recursive: true })
mkdirSync(linuxDir, { recursive: true })
for (const [name, body] of Object.entries(masters)) writeFileSync(join(brandDir, name), `${body}\n`)

// The same geometry for the apps' own UI (launch screen, phone), so in-app
// marks never drift from the icon.
const uiBrand = join(root, 'packages', 'ui', 'src', 'brand')
mkdirSync(uiBrand, { recursive: true })
writeFileSync(
  join(uiBrand, 'ari-mark.ts'),
  [
    '// Generated by scripts/gen-icon.mjs from the mark geometry; do not edit by hand.',
    '',
    '/** The mark box, in mark units. */',
    `export const ARI_MARK_VIEWBOX = { width: ${W}, height: ${H} } as const`,
    '/** Leg angle from the baseline, in degrees. */',
    'export const ARI_MARK_ANGLE = 59',
    '/** The whole silhouette, rounded corners included. */',
    `export const ARI_MARK_PATH = '${SILHOUETTE}'`,
    '/** The tucked right leg; only meaningful clipped to the silhouette. */',
    `export const ARI_MARK_FOLD_PATH = '${FOLD}'`,
    "/** The x of the cap's right corner, where the fold seam starts. */",
    `export const ARI_MARK_CAP_RIGHT = ${f(cap[1])}`,
    '',
  ].join('\n'),
)

const icon = masters['icon.svg']
const small = masters['icon-small.svg']
const maskable = masters['icon-maskable.svg']
const outputs = [
  [join(buildDir, 'icon.png'), render(icon, 1024)],
  [
    join(buildDir, 'icon.ico'),
    ico(
      [16, 20, 24, 32, 40, 48, 64, 128, 256].map((size) => ({
        size,
        png: render(size <= 32 ? small : icon, size),
      })),
    ),
  ],
  // Linux desktops look icons up by size and stop at 512, so the 1024 one is never found.
  ...[16, 24, 32, 48, 64, 128, 256, 512].map((size) => [
    join(linuxDir, `${size}x${size}.png`),
    render(size <= 32 ? small : icon, size),
  ]),
  [join(mobileDir, 'icon-512.png'), render(icon, 512)],
  [join(mobileDir, 'icon-192.png'), render(icon, 192)],
  [join(mobileDir, 'icon-maskable.png'), render(maskable, 512)],
  [join(mobileDir, 'icon-maskable-192.png'), render(maskable, 192)],
  [join(mobileDir, 'icon-monochrome.png'), render(monochromeSvg(), 512)],
  // iOS paints black behind transparency and rounds the icon itself. It also
  // crops nothing, so the mark is drawn at the size the desktop icon shows it
  // rather than inside Android's much smaller mask-safe zone.
  [join(mobileDir, 'apple-touch-icon.png'), render(iconSvg({ maskable: true, bleed: 0.62 }), 180)],
  // The tab icon: the flat mark, which stays legible at 16 and 32 pixels.
  [join(mobileDir, 'favicon-32.png'), render(small, 32)],
]
writeFileSync(join(mobileDir, 'icon.svg'), `${masters['icon.svg']}\n`)
writeFileSync(join(mobileDir, 'icon-maskable.svg'), `${masters['icon-maskable.svg']}\n`)
for (const [path, bytes] of outputs) {
  writeFileSync(path, bytes)
  process.stdout.write(`${path.slice(root.length + 1)}: ${bytes.length} bytes\n`)
}
