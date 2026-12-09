import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { usePaintedTheme, useThemeColors } from '@ari/ui/theme-provider'
import {
  WIDGET_AUTO_HEIGHT_MAX,
  WIDGET_TITLEBAR_HEIGHT,
  WIDGET_TITLEBAR_WIDTH,
  widgetColorRoles,
  widgetUrl,
  type CustomWidget,
  type WidgetSlot as Slot,
} from '@ari/contracts/widgets'
import { rpc } from '../../lib/rpc'
import { useWidgets } from './use-widgets'

function WidgetFrame({ widget, src }: { widget: CustomWidget; src: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const colors = useThemeColors()
  const { scheme } = usePaintedTheme()
  const [ready, setReady] = useState(false)
  const [contentHeight, setContentHeight] = useState(0)
  const inTitlebar = widget.slot === 'titlebar'

  const sendTheme = useCallback(() => {
    const body = getComputedStyle(document.body)
    const vars: Record<string, string> = {
      '--ari-font': body.fontFamily,
      '--ari-font-mono': body.getPropertyValue('--font-mono') || 'ui-monospace, monospace',
    }
    for (const role of widgetColorRoles) vars[`--ari-${role}`] = colors[role]
    // The page's origin is opaque, so it cannot be named; colors are not private.
    frame.current?.contentWindow?.postMessage({ type: 'ari:theme', scheme, vars }, '*')
  }, [colors, scheme])

  useEffect(() => {
    if (ready) sendTheme()
  }, [ready, sendTheme])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return
      const data = event.data as { type?: unknown; height?: unknown; url?: unknown } | null
      if (data?.type === 'ari:ready') setReady(true)
      else if (data?.type === 'ari:size' && typeof data.height === 'number')
        setContentHeight(Math.max(0, Math.min(WIDGET_AUTO_HEIGHT_MAX, Math.ceil(data.height))))
      else if (data?.type === 'ari:open' && typeof data.url === 'string') {
        if (/^https:\/\//i.test(data.url) && data.url.length <= 2048)
          void rpc.invoke('shell.openUrl', { url: data.url }).catch(() => undefined)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  return (
    <iframe
      ref={frame}
      title={widget.name}
      data-widget-id={widget.id}
      sandbox="allow-scripts"
      src={src}
      className="block shrink-0 border-0 bg-transparent"
      style={{
        width: inTitlebar ? (widget.width ?? WIDGET_TITLEBAR_WIDTH) : '100%',
        height: inTitlebar ? WIDGET_TITLEBAR_HEIGHT : (widget.height ?? contentHeight),
        // A frame whose scheme differs from its page gets an opaque backdrop.
        colorScheme: scheme,
        visibility: ready ? 'visible' : 'hidden',
      }}
    />
  )
}

/**
 * The widgets for one place in the window: the ones the theme on screen brings,
 * then the user's own. Nothing when there are none.
 */
export function WidgetSlot({
  slot,
  className,
  style,
}: {
  slot: Slot
  className?: string
  style?: CSSProperties
}) {
  const theme = usePaintedTheme().custom
  const own = useWidgets()
  const widgets = [
    ...(theme?.widgets ?? []).map((widget) => ({ widget, src: widgetUrl(widget, theme?.id) })),
    ...own.map((widget) => ({ widget, src: widgetUrl(widget) })),
  ].filter(({ widget }) => widget.slot === slot && widget.enabled)
  if (widgets.length === 0) return null
  return (
    <div data-ari-part="widget-slot" data-slot={slot} className={className} style={style}>
      {widgets.map(({ widget, src }) => (
        <WidgetFrame key={src} widget={widget} src={src} />
      ))}
    </div>
  )
}
