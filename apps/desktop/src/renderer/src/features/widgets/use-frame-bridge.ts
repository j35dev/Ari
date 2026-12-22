import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { usePaintedTheme, useThemeColors } from '@ari/ui/theme-provider'
import { useToast } from '@ari/ui/toast'
import { widgetColorRoles } from '@ari/contracts/widgets'
import { rpc } from '../../lib/rpc'

/**
 * Ari's own typeface as a data URL. A sandboxed page can load nothing, so the
 * one font its text needs to match the app is handed to it.
 */
let frameFont: Promise<{ family: string; src: string }> | null = null
function loadFrameFont(): Promise<{ family: string; src: string }> {
  frameFont ??= import('@ari/ui/frame-font').then((module) => module.frameFont)
  return frameFont
}

/**
 * The one conversation Ari has with a sandboxed page it hosts, a widget or a
 * live page in a reply: the theme goes in; readiness, the content's height and
 * links to open come out. A link opens only after the user confirms it.
 */
export function useFrameBridge(
  frame: RefObject<HTMLIFrameElement | null>,
  maxHeight: number,
): { ready: boolean; contentHeight: number; scheme: 'light' | 'dark' } {
  const colors = useThemeColors()
  const { scheme } = usePaintedTheme()
  const { toast, dismiss } = useToast()
  const pendingLink = useRef<number | null>(null)
  const lastLinkAt = useRef(-Infinity)
  const [ready, setReady] = useState(false)
  const [contentHeight, setContentHeight] = useState(0)

  const sendTheme = useCallback(() => {
    const body = getComputedStyle(document.body)
    const vars: Record<string, string> = {
      '--ari-font': body.fontFamily,
      '--ari-font-mono': body.getPropertyValue('--font-mono') || 'ui-monospace, monospace',
    }
    for (const role of widgetColorRoles) vars[`--ari-${role}`] = colors[role]
    // The page's origin is opaque, so it cannot be named; colors are not private.
    const post = (font?: { family: string; src: string }): void =>
      frame.current?.contentWindow?.postMessage({ type: 'ari:theme', scheme, vars, font }, '*')
    post()
    void loadFrameFont().then((font) => {
      if (vars['--ari-font']?.includes(font.family)) post(font)
    })
  }, [frame, colors, scheme])

  useEffect(() => {
    if (ready) sendTheme()
  }, [ready, sendTheme])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return
      const data = event.data as { type?: unknown; height?: unknown; url?: unknown } | null
      if (data?.type === 'ari:ready') setReady(true)
      else if (
        data?.type === 'ari:size' &&
        typeof data.height === 'number' &&
        Number.isFinite(data.height)
      ) {
        setContentHeight(Math.max(0, Math.min(maxHeight, Math.ceil(data.height))))
      } else if (
        data?.type === 'ari:open' &&
        typeof data.url === 'string' &&
        data.url.length <= 2048 &&
        document.activeElement === frame.current &&
        navigator.userActivation?.isActive
      ) {
        const url = URL.parse(data.url)
        if (url?.protocol !== 'https:' || url.username || url.password) return
        // A frame can post its own messages. Only Ari's action can open the URL.
        const now = performance.now()
        if (now - lastLinkAt.current < 5_000) return
        lastLinkAt.current = now
        if (pendingLink.current !== null) dismiss(pendingLink.current)
        pendingLink.current = toast({
          title: `Open ${url.host} in your browser?`,
          durationMs: 8_000,
          action: {
            label: 'Open link',
            onClick: () => {
              void rpc.invoke('shell.openUrl', { url: url.href }).catch(() => undefined)
            },
          },
        })
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      if (pendingLink.current !== null) dismiss(pendingLink.current)
    }
  }, [frame, maxHeight, dismiss, toast])

  return { ready, contentHeight, scheme }
}
