import { leftOpen, type Outcome } from './command-outcome'

interface Chunk {
  data: string
  resolve: () => void
  reject: (error: unknown) => void
}
interface Pending {
  data: string
  key: string
  chunks: Chunk[]
}

const LIMIT = 16384

/**
 * Keeps what is typed in order. When an answer is lost it finds out by itself
 * whether the input ran, and holds everything behind it until that is known:
 * input is never sent twice, and never sent after a step that did not happen.
 */
export class TerminalWriter {
  readonly #send: (data: string, key: string) => Promise<void>
  readonly #onBlocked: () => void
  readonly #find: (key: string, signal: AbortSignal) => Promise<Outcome>
  readonly #closing = new AbortController()
  readonly #queue: Chunk[] = []
  #pending: Pending | null = null
  #timer: ReturnType<typeof setTimeout> | null = null
  #running = false
  #blocked = false
  constructor(
    send: (data: string, key: string) => Promise<void>,
    onBlocked: () => void,
    find: (key: string, signal: AbortSignal) => Promise<Outcome>,
  ) {
    this.#send = send
    this.#onBlocked = onBlocked
    this.#find = find
  }

  write(data: string): Promise<void> {
    if (this.#closed) return Promise.reject(new Error('This terminal is closed.'))
    if (this.#blocked)
      return Promise.reject(new Error('Look at the terminal first, then choose Go on.'))
    if (
      data.length +
        this.#queue.reduce(
          (size, chunk) => size + chunk.data.length,
          this.#pending?.data.length ?? 0,
        ) >
      65536
    )
      return Promise.reject(new Error('That is too much text to send at once.'))
    const promises: Promise<void>[] = []
    for (let offset = 0; offset < data.length; offset += LIMIT)
      promises.push(
        new Promise<void>((resolve, reject) => {
          this.#queue.push({ data: data.slice(offset, offset + LIMIT), resolve, reject })
        }),
      )
    if (this.#timer === null && !this.#running)
      this.#timer = setTimeout(() => {
        this.#timer = null
        void this.#flush()
      }, 80)
    return Promise.all(promises).then(() => undefined)
  }

  /** The user has looked at the terminal and wants to type on. Nothing is sent again. */
  goOn(): void {
    this.#blocked = false
  }

  dispose(): void {
    this.#closing.abort()
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#drop(new Error('The terminal closed before this was sent.'))
  }

  get #closed(): boolean {
    return this.#closing.signal.aborted
  }

  /** Lets go of the input that failed and of all that was typed to follow it. */
  #drop(error: unknown): void {
    for (const chunk of [...(this.#pending?.chunks ?? []), ...this.#queue]) chunk.reject(error)
    this.#queue.length = 0
    this.#pending = null
  }

  async #flush(): Promise<void> {
    if (this.#running || this.#closed || this.#blocked) return
    this.#running = true
    try {
      while (!this.#closed && this.#queue.length > 0) {
        const chunks: Chunk[] = []
        let data = ''
        while (this.#queue[0] !== undefined && data.length + this.#queue[0].data.length <= LIMIT) {
          const chunk = this.#queue.shift()
          if (chunk === undefined) break
          chunks.push(chunk)
          data += chunk.data
        }
        const pending = { data, chunks, key: crypto.randomUUID() }
        this.#pending = pending
        const lost = await this.#deliver(pending)
        if (this.#closed) return
        if (lost !== null) {
          this.#blocked = lost.unknown
          this.#drop(lost.error)
          if (lost.unknown) this.#onBlocked()
          return
        }
        for (const chunk of chunks) chunk.resolve()
        this.#pending = null
      }
    } finally {
      this.#running = false
    }
  }

  /** Null once the input has reached the terminal. */
  async #deliver({ data, key }: Pending): Promise<{ error: unknown; unknown: boolean } | null> {
    try {
      await this.#send(data, key)
      return null
    } catch (error) {
      if (!leftOpen(error)) return { error, unknown: false }
      try {
        const outcome = await this.#find(key, this.#closing.signal)
        return outcome.is === 'done' ? null : { error, unknown: outcome.is === 'unknown' }
      } catch {
        // Only closing the terminal ends the search early.
        return { error, unknown: true }
      }
    }
  }
}
