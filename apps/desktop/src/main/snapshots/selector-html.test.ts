import { expect, it, vi } from 'vitest'
import { SNAPSHOT_SELECTOR_HTML } from './selector-html'

interface RecordedCall {
  method: string
  args: unknown[]
}

interface SelectionResult {
  dataUrl: string
  selection: { x: number; y: number; width: number; height: number }
}

type SelectorPage = Window & {
  resetSnapshotSelector(): void
  awaitSnapshotSelection(): Promise<SelectionResult | null>
}

/**
 * Runs the selector page's own script in the test DOM with a stubbed canvas,
 * so the drag, annotate and crop math is exercised without Electron or real
 * pixels. Each `getContext` call yields a fresh recorder; the last one after
 * saving is the output canvas. The frame arrives over the preload bridge as
 * raw BGRA bytes, exactly like production.
 */
async function open(
  options: { frame?: boolean } = {},
): Promise<{ page: SelectorPage; contexts: RecordedCall[][] }> {
  const parsed = new DOMParser().parseFromString(SNAPSHOT_SELECTOR_HTML, 'text/html')
  // innerHTML never executes the page's script; it is evaluated below instead.
  document.body.innerHTML = parsed.body.innerHTML
  const contexts: RecordedCall[][] = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => {
    const calls: RecordedCall[] = []
    contexts.push(calls)
    return new Proxy(
      {},
      {
        get: (_target, property) => {
          if (typeof property !== 'string') return undefined
          return (...args: unknown[]) => calls.push({ method: property, args })
        },
        set: (_target, property, value: unknown) => {
          calls.push({ method: `set:${String(property)}`, args: [value] })
          return true
        },
      },
    )
  }) as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
    this: HTMLCanvasElement,
    type?: string,
  ) {
    return `data:${type ?? 'image/png'};base64,${String(this.width)}x${String(this.height)}`
  })
  // The canvases cover the window, like the real page's 100% sizing.
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
        width: window.innerWidth,
        height: window.innerHeight,
        toJSON: () => undefined,
      }) as DOMRect,
  )
  class FakeImageData {
    constructor(
      readonly data: Uint8ClampedArray,
      readonly width: number,
      readonly height: number,
    ) {}
  }
  vi.stubGlobal('ImageData', FakeImageData)
  type Frame = { pixels: Uint8Array; width: number; height: number }
  const bridge: { deliver: ((frame: Frame) => void) | null } = { deliver: null }
  ;(window as unknown as { ariSnapshot: unknown }).ariSnapshot = {
    onFrame: (callback: (frame: Frame) => void): (() => void) => {
      bridge.deliver = callback
      return () => undefined
    },
  }
  window.eval(parsed.querySelector('script')?.textContent ?? '')
  const page = window as unknown as SelectorPage
  if (options.frame !== false) {
    bridge.deliver?.({
      pixels: new Uint8Array(2000 * 1000 * 4),
      width: 2000,
      height: 1000,
    })
  }
  return { page, contexts }
}

function drag(from: { x: number; y: number }, to: { x: number; y: number }): void {
  const send = (type: string, x: number, y: number): void => {
    document.body.dispatchEvent(
      new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }),
    )
  }
  send('mousedown', from.x, from.y)
  send('mousemove', to.x, to.y)
  send('mouseup', to.x, to.y)
}

it('crops the selected region at the frame scale and bakes in annotations', async () => {
  const { page, contexts } = await open()
  const pending = page.awaitSnapshotSelection()
  drag({ x: 100, y: 50 }, { x: 300, y: 200 })
  const rectTool = [...document.querySelectorAll('button')].find(
    (button) => button.title === 'Rectangle',
  )
  rectTool?.click()
  drag({ x: 150, y: 100 }, { x: 250, y: 170 })
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  const result = await pending
  expect(result?.selection).toEqual({ x: 100, y: 50, width: 200, height: 150 })
  // jsdom's 1024x768 viewport maps onto a 2000x1000 frame: the 200x150 CSS
  // region is ~391x195 native pixels.
  expect(result?.dataUrl).toBe('data:image/png;base64,391x195')
  const output = contexts.at(-1) ?? []
  expect(output.some((call) => call.method === 'strokeRect')).toBe(true)
})

it('resolves null when the user presses Escape', async () => {
  const { page } = await open()
  const pending = page.awaitSnapshotSelection()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await expect(pending).resolves.toBeNull()
})

it('ignores a click-drag too small to be a region', async () => {
  const { page } = await open()
  const pending = page.awaitSnapshotSelection()
  drag({ x: 10, y: 10 }, { x: 14, y: 13 })
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await expect(pending).resolves.toBeNull()
  expect(document.getElementById('toolbar')?.style.display).not.toBe('flex')
})

it('ignores selection input until the frozen frame has arrived', async () => {
  const { page } = await open({ frame: false })
  const pending = page.awaitSnapshotSelection()
  drag({ x: 100, y: 50 }, { x: 300, y: 200 })
  expect(document.getElementById('toolbar')?.style.display).not.toBe('flex')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await expect(pending).resolves.toBeNull()
})

it('resets to the scrim state for the next capture', async () => {
  const { page } = await open()
  page.resetSnapshotSelector()
  expect(document.getElementById('hint')?.textContent).toBe('Preparing snapshot…')
  expect(document.getElementById('toolbar')?.style.display).toBe('none')
})
