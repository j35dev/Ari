/**
 * Whether setup currently covers the window. The gate writes it; surfaces that
 * would otherwise talk over setup (update toasts) read it and hold back.
 *
 * It starts true: until the gate has decided whether setup shows, a first run
 * is still possible, and anything announced in that window would land on it.
 */
let shown = true
/** True once setup has actually been on screen this launch, not just possible. */
let displayed = false
const listeners = new Set<(shown: boolean) => void>()

export function noteSetupDisplayed(): void {
  displayed = true
}

export function wasSetupDisplayed(): boolean {
  return displayed
}

export function isOnboardingShown(): boolean {
  return shown
}

export function setOnboardingShown(next: boolean): void {
  if (next === shown) return
  shown = next
  for (const listener of [...listeners]) listener(next)
}

let opener: (() => void) | null = null

/** The gate offers its way back into setup while it is mounted. */
export function setSetupOpener(next: (() => void) | null): void {
  opener = next
}

/** Runs setup again from anywhere that finds nothing is set up. */
export function openSetup(): void {
  opener?.()
}

/** Calls `listener` on every change; returns the unsubscribe. */
export function onOnboardingShownChange(listener: (shown: boolean) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
