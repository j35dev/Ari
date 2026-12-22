/**
 * Ends the launch screen that index.html draws (see launch.css).
 *
 * The app mounts underneath it. Once that has stopped changing, the page
 * behind the mark clears and "Ari." travels to its place in the sidebar, so
 * the launch turns into the app instead of fading over it. Without a sidebar
 * to land in (setup, or a collapsed one) the word leaves with the mark.
 */

/** Longest wait for the drawing, first paint included. */
const DRAWN_MAX_MS = 2_500
/** How long the hand-over plays. */
export const LAUNCH_LEAVE_MS = 480
/** Ceiling on waiting for the engine, so a wedged one cannot trap the user. */
export const LAUNCH_MAX_MS = 12_000

/** The app counts as settled after this long without a change. */
const QUIET_MS = 100
/** A placeholder holds still too, but what it stands for has not arrived. */
const LOADING = '.ari-pulse'
/** A streaming session never goes quiet; stop waiting for it. */
const QUIET_MAX_MS = 1_100

const TRAVEL = 'cubic-bezier(0.62, 0, 0.16, 1)'

/**
 * Resolves once the mark has drawn itself. Mounting the app blocks the main
 * thread and the graphics process, and would freeze the drawing halfway; done
 * after it, the pause falls while the mark stands still. A window that starts
 * in the tray may never paint, hence the timer.
 */
export function launchDrawn(): Promise<unknown> {
  const screen = document.getElementById('ari-launch')
  const drawing = screen?.querySelector('.ari-launch-word')?.getAnimations?.()[0]
  if (!screen || !drawing) return Promise.resolve()
  // The window is revealed on its first paint; the drawing waits for that too,
  // or its beginning would play where nobody can see it.
  const play = (): void => {
    screen.dataset['play'] = ''
  }
  new PerformanceObserver((_entries, observer) => {
    observer.disconnect()
    play()
  }).observe({ type: 'paint', buffered: true })
  return Promise.race([
    drawing.finished.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, DRAWN_MAX_MS)).then(play),
  ])
}

/** Sends the word to the sidebar's wordmark. False when there is none to land on. */
function travel(screen: HTMLElement): boolean {
  const word = screen.querySelector('.ari-launch-word')
  const home = document.querySelector('[data-ari-part="brand"]')
  if (!word?.animate || !home || home.getClientRects().length === 0) return false
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  const from = word.getBoundingClientRect()
  const to = home.getBoundingClientRect()
  if (from.height === 0 || to.height === 0) return false
  word.animate(
    [
      { transform: 'none' },
      {
        transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.height / from.height})`,
      },
    ],
    { duration: LAUNCH_LEAVE_MS - 40, easing: TRAVEL, fill: 'forwards' },
  )
  return true
}

/** Hands the window to the app. Call it once the app is mounted; returns a cancel. */
export function endLaunch(): () => void {
  const screen = document.getElementById('ari-launch')
  if (!screen) return () => {}
  const root = document.documentElement
  let timer: ReturnType<typeof setTimeout>
  let leaving = false

  const finish = (): void => {
    delete root.dataset['ariLaunching']
    screen.remove()
  }
  const leave = (): void => {
    leaving = true
    observer.disconnect()
    clearTimeout(ceiling)
    root.dataset['ariLaunching'] = ''
    screen.dataset['leaving'] = travel(screen) ? 'travel' : 'fade'
    if (screen.dataset['leaving'] === 'fade') delete root.dataset['ariLaunching']
    timer = setTimeout(finish, LAUNCH_LEAVE_MS)
  }
  const app = document.getElementById('root')
  const settle = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => (app?.querySelector(LOADING) ? settle() : leave()), QUIET_MS)
  }
  const observer = new MutationObserver(settle)
  if (app) observer.observe(app, { childList: true, subtree: true })
  const ceiling = setTimeout(() => {
    clearTimeout(timer)
    leave()
  }, QUIET_MAX_MS)
  settle()

  return () => {
    observer.disconnect()
    clearTimeout(ceiling)
    clearTimeout(timer)
    if (leaving) finish()
  }
}
