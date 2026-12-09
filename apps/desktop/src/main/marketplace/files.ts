import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * Replaces `path` atomically (temp file plus rename), so a crash mid-write
 * never leaves a torn file. Windows antivirus and indexers can hold the target
 * briefly, so the rename retries before falling back to a plain write.
 */
export async function writeAtomic(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${randomUUID()}.tmp`
  await writeFile(tmp, data, 'utf8')
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rename(tmp, path)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)))
    }
  }
  await writeFile(path, data, 'utf8')
  await rm(tmp, { force: true }).catch(() => undefined)
}

/** Parsed JSON, or null when the file is missing or not JSON. */
export async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return null
  }
}

/** Runs tasks one after another, so two writers never interleave on one file. */
export class Serial {
  #tail: Promise<unknown> = Promise.resolve()

  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#tail.catch(() => undefined).then(task)
    this.#tail = next
    return next
  }
}
