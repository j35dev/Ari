/** The slice of Electron's `powerSaveBlocker` this uses, so tests can stand one in. */
export interface SleepBlocker {
  start(type: 'prevent-app-suspension'): number
  stop(id: number): unknown
}

/** Bridges the gap between back-to-back turns, so a queued prompt still gets to run. */
const RELEASE_GRACE_MS = 60_000

/**
 * Keeps the computer from sleeping while agents work, and for a short grace
 * after the last one stops. The display may still turn off.
 */
export class KeepAwake {
  readonly #blocker: SleepBlocker
  readonly #graceMs: number
  #enabled = false
  #running = 0
  #always = false
  #held: number | null = null
  #release: ReturnType<typeof setTimeout> | null = null

  constructor(blocker: SleepBlocker, graceMs = RELEASE_GRACE_MS) {
    this.#blocker = blocker
    this.#graceMs = graceMs
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled
    // Turning the setting off lets go at once, unless a phone still needs the computer.
    if (!enabled && !this.#always) this.#drop()
    else this.#sync()
  }

  /** Holds whether or not agents run: a phone can only reach a computer that is awake. */
  setAlways(always: boolean): void {
    this.#always = always
    this.#sync()
  }

  setRunningCount(count: number): void {
    this.#running = count
    this.#sync()
  }

  stop(): void {
    this.#enabled = false
    this.#always = false
    this.#drop()
  }

  #sync(): void {
    if (this.#always || (this.#enabled && this.#running > 0)) {
      this.#cancelRelease()
      this.#held ??= this.#blocker.start('prevent-app-suspension')
      return
    }
    if (this.#held === null || this.#release !== null) return
    this.#release = setTimeout(() => this.#drop(), this.#graceMs)
    this.#release.unref()
  }

  #cancelRelease(): void {
    if (this.#release !== null) clearTimeout(this.#release)
    this.#release = null
  }

  #drop(): void {
    this.#cancelRelease()
    if (this.#held !== null) this.#blocker.stop(this.#held)
    this.#held = null
  }
}
