import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endLaunch, launchDrawn, LAUNCH_LEAVE_MS } from './launch'

const screen = () => document.getElementById('ari-launch')

describe('endLaunch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'PerformanceObserver',
      class {
        constructor(private readonly report: (list: unknown, self: unknown) => void) {}
        observe(): void {
          this.report(null, this)
        }
        disconnect(): void {}
      },
    )
    document.body.innerHTML =
      '<div id="root"></div><div id="ari-launch"><svg class="ari-launch-word"></svg></div>'
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    delete document.documentElement.dataset['ariLaunching']
  })

  it('holds the app back until the mark has drawn itself', async () => {
    let finish = (): void => undefined
    const finished = new Promise<void>((resolve) => (finish = resolve))
    const word = document.querySelector('.ari-launch-word') as SVGElement
    word.getAnimations = () => [{ finished }] as unknown as Animation[]
    const drawn = vi.fn()
    void launchDrawn().then(drawn)
    await vi.advanceTimersByTimeAsync(500)
    expect(screen()?.dataset['play']).toBe('')
    expect(drawn).not.toHaveBeenCalled()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(drawn).toHaveBeenCalledTimes(1)
  })

  it('does not wait forever for a window that never paints', async () => {
    const word = document.querySelector('.ari-launch-word') as SVGElement
    word.getAnimations = () => [{ finished: new Promise(() => {}) }] as unknown as Animation[]
    const drawn = vi.fn()
    void launchDrawn().then(drawn)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(drawn).toHaveBeenCalledTimes(1)
  })

  it('removes the screen once it has left', () => {
    endLaunch()
    vi.advanceTimersByTime(100)
    expect(screen()?.dataset['leaving']).toBe('fade')
    vi.advanceTimersByTime(LAUNCH_LEAVE_MS)
    expect(screen()).toBeNull()
  })

  it('waits for the app to stop changing', async () => {
    endLaunch()
    await vi.advanceTimersByTimeAsync(70)
    document.getElementById('root')?.append(document.createElement('p'))
    await vi.advanceTimersByTimeAsync(70)
    expect(screen()?.dataset['leaving']).toBeUndefined()
    await vi.advanceTimersByTimeAsync(40)
    expect(screen()?.dataset['leaving']).toBe('fade')
  })

  it('waits for a placeholder to be replaced, but not forever', async () => {
    const app = document.getElementById('root')
    app!.innerHTML = '<div class="ari-pulse"></div>'
    endLaunch()
    await vi.advanceTimersByTimeAsync(600)
    expect(screen()?.dataset['leaving']).toBeUndefined()
    app!.innerHTML = '<p>history</p>'
    await vi.advanceTimersByTimeAsync(110)
    expect(screen()?.dataset['leaving']).toBe('fade')
  })

  it('leaves anyway when the app never goes quiet', async () => {
    endLaunch()
    for (let i = 0; i < 30; i++) {
      document.getElementById('root')?.append(document.createElement('p'))
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(screen()?.dataset['leaving']).toBe('fade')
  })

  it('sends the word to the sidebar and hides the sidebar one until it lands', () => {
    const home = document.createElement('span')
    home.dataset['ariPart'] = 'brand'
    document.getElementById('root')?.append(home)
    const word = document.querySelector('.ari-launch-word') as SVGElement
    const box = (left: number, top: number, height: number) => ({ left, top, height }) as DOMRect
    home.getClientRects = () => [box(20, 10, 15)] as unknown as DOMRectList
    home.getBoundingClientRect = () => box(20, 10, 15)
    word.getBoundingClientRect = () => box(420, 310, 30)
    const animate = vi.fn()
    word.animate = animate
    vi.stubGlobal('matchMedia', () => ({ matches: false }))

    endLaunch()
    vi.advanceTimersByTime(200)
    expect(screen()?.dataset['leaving']).toBe('travel')
    expect(document.documentElement.dataset['ariLaunching']).toBe('')
    expect(animate.mock.calls[0]?.[0]).toEqual([
      { transform: 'none' },
      { transform: 'translate(-400px, -300px) scale(0.5)' },
    ])
    vi.advanceTimersByTime(LAUNCH_LEAVE_MS)
    expect(document.documentElement.dataset['ariLaunching']).toBeUndefined()
  })

  it('stops when cancelled, and does nothing without a launch screen', () => {
    const cancel = endLaunch()
    cancel()
    vi.advanceTimersByTime(20_000)
    expect(screen()).not.toBeNull()
    screen()?.remove()
    expect(() => endLaunch()()).not.toThrow()
  })
})
