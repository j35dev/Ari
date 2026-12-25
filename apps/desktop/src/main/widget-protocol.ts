import { protocol, type WebContents } from 'electron'
import {
  WIDGET_SCHEME,
  widgetContentSecurityPolicy,
  widgetDocument,
  widgetRevision,
  type CustomWidget,
} from '@ari/contracts/widgets'
import type { Settings } from '@ari/contracts/settings'
import { SHARED_FILE_SCHEME } from './shared-file-protocol'

/** Registered with the theme asset scheme: Electron takes the whole list in one call. */
export const widgetSchemePrivileges = {
  scheme: WIDGET_SCHEME,
  // Secure, so a widget's HTTPS requests are not mixed content.
  privileges: { standard: true, secure: true },
}

/**
 * The widget a page address names: one of the user's own, or one inside a custom
 * theme. A kept theme and its newer library revision can differ, so the address
 * carries the revision the window is showing.
 */
export function findWidget(
  url: string,
  appearance: Settings['appearance'],
): CustomWidget | undefined {
  const { host, pathname, searchParams } = new URL(url)
  if (pathname === '/') return appearance.widgets?.find((widget) => widget.id === `widget:${host}`)
  const [, themeSlug, slug, extra] = pathname.split('/')
  if (host !== 'theme' || !themeSlug || !slug || extra !== undefined) return undefined
  const found = [appearance.activeCustomTheme, ...(appearance.customThemes ?? [])]
    .filter((theme) => theme?.id === `custom:${themeSlug}`)
    .flatMap((theme) => theme?.widgets ?? [])
    .filter((widget) => widget.id === `widget:${slug}`)
  return found.find((widget) => widgetRevision(widget) === searchParams.get('r')) ?? found[0]
}

/** The response for a widget page request. */
export function widgetResponse(url: string, appearance: Settings['appearance']) {
  const widget = findWidget(url, appearance)
  if (!widget?.enabled) return new Response(null, { status: 404 })
  return new Response(widgetDocument(widget), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': widgetContentSecurityPolicy(widget.network),
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

/** Serves each enabled widget page. */
export function handleWidgets(appearance: () => Settings['appearance']): void {
  protocol.handle(WIDGET_SCHEME, (request) => widgetResponse(request.url, appearance()))
}

/** A live page or a mockup: served without network access, unlike the same file opened as a page. */
function isSealedPage(url: string): boolean {
  if (!url.startsWith(`${SHARED_FILE_SCHEME}://`)) return false
  const { searchParams } = new URL(url)
  return searchParams.has('live') || searchParams.has('mockup')
}

/**
 * A frame inside the app window may only ever show a widget page or a file shared in chat. Refused at the
 * request, so a widget that points its own frame elsewhere sends nothing.
 */
export function guardWidgetFrames(contents: WebContents): void {
  contents.on('will-frame-navigate', (event) => {
    // Dropping the marker from its own address would get a page the network back.
    const from = event.initiator?.url
    if (!event.isMainFrame && from && isSealedPage(from) && !isSealedPage(event.url))
      event.preventDefault()
  })
  contents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        details.resourceType === 'subFrame' &&
        !details.url.startsWith(`${WIDGET_SCHEME}://`) &&
        !details.url.startsWith(`${SHARED_FILE_SCHEME}://`),
    })
  })
}
