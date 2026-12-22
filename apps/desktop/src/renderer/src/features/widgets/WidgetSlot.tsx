import { useRef, type CSSProperties } from 'react'
import { usePaintedTheme } from '@ari/ui/theme-provider'
import {
  WIDGET_AUTO_HEIGHT_MAX,
  WIDGET_TITLEBAR_HEIGHT,
  WIDGET_TITLEBAR_WIDTH,
  widgetUrl,
  type CustomWidget,
  type WidgetSlot as Slot,
} from '@ari/contracts/widgets'
import { useFrameBridge } from './use-frame-bridge'
import { useWidgets } from './use-widgets'

function WidgetFrame({ widget, src }: { widget: CustomWidget; src: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const { ready, contentHeight, scheme } = useFrameBridge(frame, WIDGET_AUTO_HEIGHT_MAX)
  const inTitlebar = widget.slot === 'titlebar'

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
