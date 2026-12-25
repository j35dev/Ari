import { z } from 'zod'

/** Places in the window a widget can sit. */
export const widgetSlots = ['sidebar-top', 'sidebar-bottom', 'titlebar'] as const
export type WidgetSlot = (typeof widgetSlots)[number]

export const customWidgetIdSchema = z.string().regex(/^widget:[a-z0-9][a-z0-9-]{0,47}$/)
export const WIDGET_HTML_MAX = 60_000
/** Scheme each widget's page is served from: `ari-widget://<slug>/`. */
export const WIDGET_SCHEME = 'ari-widget'
export const widgetSlug = (id: string) => id.slice('widget:'.length)

/** Changes whenever the widget does, so an edited widget loads as a new page. */
export function widgetRevision(widget: unknown): string {
  let hash = 0
  for (const char of JSON.stringify(widget)) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return (hash >>> 0).toString(36)
}
/**
 * Where a widget's page is served. The user's own: `ari-widget://<slug>/`. One that
 * belongs to a theme: `ari-widget://theme/<theme slug>/<slug>`. A slug holds no
 * slash, so the two never meet.
 */
export function widgetUrl(widget: { id: string }, themeId?: string): string {
  const where = themeId
    ? `theme/${themeId.slice('custom:'.length)}/${widgetSlug(widget.id)}`
    : `${widgetSlug(widget.id)}/`
  return `${WIDGET_SCHEME}://${where}?r=${widgetRevision(widget)}`
}

/** A host name a widget may fetch from and load images from, over HTTPS only. */
export const widgetHostSchema = z
  .string()
  .max(253)
  .regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/,
    'Use a bare host name such as api.github.com: no scheme, path, port or wildcard.',
  )

/**
 * A small page Ari shows inside its own window. It runs in a sandboxed frame with
 * no access to Ari, the user's files or sessions, and reaches only `network` hosts.
 */
export const customWidgetSchema = z
  .object({
    version: z.literal(1),
    id: customWidgetIdSchema,
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().max(240).default(''),
    slot: z.enum(widgetSlots),
    /** Body markup with its own <style> and <script> tags. */
    html: z.string().min(1).max(WIDGET_HTML_MAX),
    /** Hosts the widget may call with fetch() and load images from. */
    network: z.array(widgetHostSchema).max(8).default([]),
    /** Fixed height in px. Left out, a sidebar widget grows to fit its content. */
    height: z.number().int().min(16).max(480).optional(),
    /** Width in px in the titlebar. Sidebar widgets always fill the sidebar. */
    width: z.number().int().min(24).max(360).optional(),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((widget, ctx) => {
    if (new Set(widget.network).size !== widget.network.length)
      ctx.addIssue({ code: 'custom', path: ['network'], message: 'List each host once.' })
    if (widget.width !== undefined && widget.slot !== 'titlebar')
      ctx.addIssue({
        code: 'custom',
        path: ['width'],
        message: 'Only titlebar widgets take a width.',
      })
    if (widget.height !== undefined && widget.slot === 'titlebar')
      ctx.addIssue({
        code: 'custom',
        path: ['height'],
        message: 'Titlebar widgets are always 28 px tall.',
      })
  })
export type CustomWidget = z.infer<typeof customWidgetSchema>

export const customWidgetLibrarySchema = z
  .array(customWidgetSchema)
  .max(24)
  .refine(
    (widgets) => new Set(widgets.map((widget) => widget.id)).size === widgets.length,
    'Widget IDs must be unique.',
  )
  .refine(
    (widgets) => JSON.stringify(widgets).length <= 512_000,
    'Your widgets must fit within 500 KiB together. Remove one you no longer use.',
  )

export interface WidgetLibraryEvent {
  widgets: CustomWidget[]
}
export const widgetLibraryEventSchema = z.object({ widgets: customWidgetLibrarySchema }).strict()

/** Height of the titlebar slot and the default titlebar width, in px. */
export const WIDGET_TITLEBAR_HEIGHT = 28
export const WIDGET_TITLEBAR_WIDTH = 140
/** Tallest a sidebar widget without a fixed height may grow. */
export const WIDGET_AUTO_HEIGHT_MAX = 480

/** Theme colors handed to every widget as `--ari-<role>` CSS variables. */
export const widgetColorRoles = [
  'bg',
  'surface-1',
  'surface-2',
  'surface-3',
  'border',
  'border-strong',
  'fg',
  'fg-muted',
  'fg-subtle',
  'fg-on-accent',
  'accent',
  'accent-subtle',
  'success',
  'warning',
  'danger',
  'info',
] as const

/** The policy a widget's page is served with. Nothing loads except its own hosts. */
export function widgetContentSecurityPolicy(network: readonly string[]): string {
  const hosts = network.map((host) => `https://${host}`).join(' ')
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    `img-src data:${hosts ? ` ${hosts}` : ''}`,
    `connect-src ${hosts || "'none'"}`,
    'font-src data:',
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ')
}

// Runs inside the frame before the widget's own markup.
const BOOTSTRAP = `(() => {
  const root = document.documentElement
  const fonts = new Set()
  const post = (message) => parent.postMessage(message, '*')
  window.ari = { open: (url) => post({ type: 'ari:open', url: String(url) }) }
  addEventListener('message', (event) => {
    const data = event.data
    if (event.source !== parent || !data || data.type !== 'ari:theme') return
    for (const [name, value] of Object.entries(data.vars || {}))
      if (/^--ari-[a-z0-9-]+$/.test(name)) root.style.setProperty(name, String(value))
    root.style.colorScheme = data.scheme === 'light' ? 'light' : 'dark'
    if (data.font && !fonts.has(data.font.family)) {
      fonts.add(data.font.family)
      document.fonts.add(
        new FontFace(data.font.family, 'url(' + data.font.src + ')', { weight: '400 700' }),
      )
    }
    dispatchEvent(new CustomEvent('ari:theme', { detail: data }))
  })
  addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!link) return
    event.preventDefault()
    window.ari.open(link.href)
  })
  addEventListener('DOMContentLoaded', () => {
    const report = () =>
      post({ type: 'ari:size', height: Math.ceil(document.body.getBoundingClientRect().height) })
    new ResizeObserver(report).observe(document.body)
    report()
    post({ type: 'ari:ready' })
  })
})()`

const BASE_CSS = `html { background: transparent; }
body { margin: 0; overflow: hidden; background: transparent; color: var(--ari-fg, #eaeaea);
  font: 13px/1.45 var(--ari-font, system-ui, sans-serif); -webkit-font-smoothing: antialiased; }
* { box-sizing: border-box; }
a { color: var(--ari-accent, inherit); text-decoration: none; cursor: pointer; }
button { font: inherit; color: inherit; }`

/** The full page served for a widget. */
export function widgetDocument(widget: Pick<CustomWidget, 'html' | 'name'>): string {
  const title = widget.name.replace(/[<>&]/g, '')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${BASE_CSS}</style><script>${BOOTSTRAP}</script></head><body>${widget.html}</body></html>`
}

/** Tallest a live page may stand in a reply; past this it scrolls inside its frame. */
export const LIVE_PAGE_HEIGHT_MAX = 720

/**
 * A live page starts by itself when a reply is shown, unlike a shared page the
 * user opens, so it gets no network at all: whatever it draws is in its file.
 */
export const LIVE_PAGE_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts"

/** An agent's HTML file as it runs inside a reply: themed, and as tall as its content. */
export function livePageDocument(html: string): string {
  const page = html.replace(/^\uFEFF?\s*<!doctype[^>]*>/i, '')
  return `<!doctype html><meta charset="utf-8"><style>${BASE_CSS} html { overflow: auto; }</style><script>${BOOTSTRAP}</script>${page}`
}

/** Mockups often carry their pictures inside them, so they may weigh more than a live page. */
export const MOCKUP_BYTES_MAX = 8 * 1024 * 1024

// Runs before the page's own markup. The page stays on its own screen: a link
// that leads elsewhere does nothing.
const MOCKUP_BOOTSTRAP = `addEventListener('click', (event) => {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (link && !link.getAttribute('href').startsWith('#')) event.preventDefault()
})`

/**
 * An agent's HTML file as a mockup on a device's screen, served under
 * `LIVE_PAGE_POLICY`. It is the user's design, so none of Ari's theme goes in.
 * Handheld screens draw no scroll bar, which would also narrow the page.
 */
export function mockupDocument(html: string): string {
  const page = html.replace(/^\uFEFF?\s*<!doctype[^>]*>/i, '')
  return `<!doctype html><meta charset="utf-8"><style>@media (max-width: 1023px) { * { scrollbar-width: none; } }</style><script>${MOCKUP_BOOTSTRAP}</script>${page}`
}

export const weatherWidgetExample: CustomWidget = customWidgetSchema.parse({
  version: 1,
  id: 'widget:weather',
  name: 'Weather',
  description: 'Current conditions for Kuala Lumpur from Open-Meteo.',
  slot: 'sidebar-bottom',
  network: ['api.open-meteo.com'],
  html: [
    '<style>',
    '  .row { display: flex; align-items: baseline; gap: 8px; padding: 8px 14px; }',
    '  .temp { font-size: 20px; font-weight: 600; }',
    '  .muted { color: var(--ari-fg-subtle); font-size: 12px; }',
    '</style>',
    '<div class="row"><span class="temp" id="temp">--</span><span class="muted" id="note">Kuala Lumpur</span></div>',
    '<script>',
    '  async function load() {',
    '    try {',
    '      const res = await fetch("https://api.open-meteo.com/v1/forecast?latitude=3.14&longitude=101.69&current=temperature_2m,wind_speed_10m")',
    '      const { current } = await res.json()',
    '      document.getElementById("temp").textContent = Math.round(current.temperature_2m) + "°C"',
    '      document.getElementById("note").textContent = "Kuala Lumpur · wind " + Math.round(current.wind_speed_10m) + " km/h"',
    '    } catch {',
    '      document.getElementById("note").textContent = "Weather is unavailable"',
    '    }',
    '  }',
    '  load()',
    '  setInterval(load, 15 * 60 * 1000)',
    '</script>',
  ].join('\n'),
})

/** What an agent needs to build a widget well. `ari widget schema` returns it. */
export const widgetAuthoringGuide = [
  'A widget is a small self-contained page Ari shows inside its own window: a weather line, a GitHub activity list, a clock, a build status light. One JSON file holds it.',
  '',
  'Workflow:',
  '1. `ari widget schema --json` for the schema, the slots and a working example.',
  '2. Write widget.json. `html` is the body markup with its own <style> and <script> tags, all inline.',
  '3. `ari widget validate --file widget.json --json`, then `ari widget install --file widget.json --json`. It appears at once; installing again with the same ID replaces it.',
  '4. `ari theme screenshot --json` saves a PNG of the Ari window. Open it, check the widget really shows data, and fix what looks wrong.',
  '5. Tell the user where it is and that Settings → Appearance → Your widgets can turn it off or remove it.',
  '',
  'Slots:',
  '- `sidebar-top`: above the project list. Full sidebar width (about 250 px, resizable).',
  '- `sidebar-bottom`: above the settings buttons at the foot of the sidebar. The usual place for an activity list or weather.',
  '- `titlebar`: one 28 px high line beside the window controls. Set `width` (default 140). Keep it to a few words or one small figure.',
  'A sidebar widget grows to fit its content, up to 480 px. Set `height` only for a fixed size; scroll inside your own element when a list is long.',
  '',
  'Sandbox: the page runs in an isolated frame. It cannot read Ari, sessions, files, cookies or localStorage, open windows, or load anything from the network except the hosts in `network`, over HTTPS: fetch() and <img> only. No external scripts, stylesheets or fonts; write everything inline. APIs must allow cross-origin requests from any origin (api.github.com and api.open-meteo.com do). There is no storage: put settings such as a user name or a city in the HTML itself.',
  'Never put a secret (API key, token) in a widget unless the user gave it to you for this purpose and understands it is stored in Ari settings. Prefer APIs that need no key.',
  '',
  'Look: the widget sits directly on the sidebar or titlebar with a transparent background. Use the theme variables so it matches any theme, and follows theme changes live: --ari-fg, --ari-fg-muted, --ari-fg-subtle, --ari-accent, --ari-accent-subtle, --ari-fg-on-accent, --ari-bg, --ari-surface-1, --ari-surface-2, --ari-surface-3, --ari-border, --ari-border-strong, --ari-success, --ari-warning, --ari-danger, --ari-info, --ari-font, --ari-font-mono. Text is 13 px by default; use 12 px for secondary lines.',
  'Keep it quiet: no card, border or background of its own, 14 px side padding to line up with the sidebar rows, one accent at most. It should read as part of Ari, not as an embedded page.',
  "Activating an HTTPS link offers to open it in the user's browser. A widget can also call `ari.open(url)` during a user interaction to offer that link.",
  'Always handle failure: show a short plain message when a request fails or returns nothing, and refresh on a sensible timer (a few minutes), never faster than once a minute.',
  '',
  'To restyle or hide parts Ari already has, use a theme instead: `ari theme schema --json`. A widget that only makes sense with one theme belongs in the `widgets` list of that theme, in this same format; it then shows only while the theme is on.',
].join('\n')

/** Recognized only at the beginning of a user prompt. Keep original transcript text. */
export function widgetAuthoringPrompt(text: string): string {
  const match = /^\/ari\s+widget(?:\s+([\s\S]+))?$/i.exec(text.trim())
  if (!match) return text
  const brief = match[1]?.trim() || 'Add a useful widget to Ari.'
  return (
    `Add a custom widget to the Ari window for this request: ${brief}\n\n` +
    'Use the Ari widget API, not edits to this project or Ari source code. Run `ari widget schema --json` first: ' +
    'it returns the JSON schema, the slots, a complete example and a guide. Follow that guide. ' +
    'Write the widget file in a temp folder, validate it with `ari widget validate --file <path> --json`, ' +
    'install it with `ari widget install --file <path> --json`, then check it with `ari theme screenshot --json` and fix what looks wrong. ' +
    'Use a unique widget:<slug> ID, or keep the ID when the user asks to change an existing widget. ' +
    'If the request needs something only the user knows (a GitHub user name, a city), ask before building. ' +
    'Tell the user where the widget is and that Settings → Appearance → Your widgets can turn it off or remove it.'
  )
}
