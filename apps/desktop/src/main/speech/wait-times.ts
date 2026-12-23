import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const KEEP = 9
/** One dictation says little: the first after a start also loads the model. */
const ENOUGH = 3

/** How long people waited for their text with each model on this computer. */
export class WaitTimes {
  readonly #path: string
  #times: Promise<Record<string, number[]>> | null = null

  constructor(path: string) {
    this.#path = path
  }

  #read(): Promise<Record<string, number[]>> {
    this.#times ??= readFile(this.#path, 'utf8').then(
      (raw) => {
        const times: Record<string, number[]> = {}
        try {
          for (const [id, list] of Object.entries(JSON.parse(raw) as Record<string, unknown>))
            if (Array.isArray(list))
              times[id] = list.filter((ms) => Number.isFinite(ms)) as number[]
        } catch {
          // Only a hint in Settings: a damaged file starts over.
        }
        return times
      },
      () => ({}),
    )
    return this.#times
  }

  async add(id: string, ms: number): Promise<void> {
    const times = await this.#read()
    times[id] = [...(times[id] ?? []), ms].slice(-KEEP)
    await mkdir(dirname(this.#path), { recursive: true })
      .then(() => writeFile(this.#path, JSON.stringify(times)))
      .catch(() => undefined)
  }

  /** The middle one of the last waits; null until there are a few. */
  async median(id: string): Promise<number | null> {
    const list = (await this.#read())[id] ?? []
    if (list.length < ENOUGH) return null
    return [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!
  }
}
