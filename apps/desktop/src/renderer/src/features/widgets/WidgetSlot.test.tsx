import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { weatherWidgetExample } from '@ari/contracts/widgets'
import { WidgetSlot } from './WidgetSlot'

const { dismiss, invoke, toast } = vi.hoisted(() => ({
  dismiss: vi.fn(),
  invoke: vi.fn(async () => undefined),
  toast: vi.fn((_options: { action: { onClick: () => void } }) => 1),
}))

vi.mock('@ari/ui/theme-provider', () => ({
  usePaintedTheme: () => ({ scheme: 'dark' }),
  useThemeColors: () => ({}),
}))
vi.mock('@ari/ui/toast', () => ({ useToast: () => ({ dismiss, toast }) }))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))
vi.mock('./use-widgets', () => ({ useWidgets: () => [weatherWidgetExample] }))

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(navigator, 'userActivation')
})

it('requires an Ari action before a widget link opens the browser', () => {
  const activation = { isActive: false }
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: activation })
  render(<WidgetSlot slot="sidebar-bottom" />)
  const frame = screen.getByTitle(weatherWidgetExample.name) as HTMLIFrameElement
  const send = (data: object, source: MessageEventSource | null = frame.contentWindow) =>
    act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })))

  send({ type: 'ari:ready' })
  const link = { type: 'ari:open', url: 'https://www.open-meteo.com/' }
  frame.focus()
  send(link)
  expect(toast).not.toHaveBeenCalled()

  activation.isActive = true
  send(link, window)
  send({ ...link, url: 'http://www.open-meteo.com/' })
  expect(toast).not.toHaveBeenCalled()

  send(link)
  expect(toast).toHaveBeenCalledOnce()
  expect(invoke).not.toHaveBeenCalled()
  toast.mock.calls[0]![0].action.onClick()
  expect(invoke).toHaveBeenCalledWith('shell.openUrl', { url: link.url })
})
