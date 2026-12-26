import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * What each folder searched in one detection round holds: its names in lower
 * case, or null for a folder that would not say. Shared by every provider of
 * the round, and dropped with it: a CLI can appear between two rounds.
 */
export type FolderListings = Map<string, Promise<ReadonlySet<string> | null>>

export const emptyListings = (): FolderListings => new Map()

async function namesIn(dir: string): Promise<ReadonlySet<string> | null> {
  try {
    // Joined the way candidates are, so `C:` is the drive's root here as well.
    return new Set((await readdir(join(dir, '.'))).map((name) => name.toLowerCase()))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return new Set()
    // A folder can refuse to be listed and still open the files in it.
    return null
  }
}

/** True when `path` names a regular file — not a directory, socket, or link to one. */
async function isRegularFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * The first of `names` that is a regular file in `dir`, as a full path. The
 * listing only rules names out: it is compared without case, since many
 * volumes ignore it, and `stat` has the last word on whatever is left.
 */
export async function findInFolder(
  dir: string,
  names: readonly string[],
  listings: FolderListings,
): Promise<string | null> {
  let listing = listings.get(dir)
  if (listing === undefined) {
    listing = namesIn(dir)
    listings.set(dir, listing)
  }
  const present = await listing
  for (const name of names) {
    if (present !== null && !present.has(name.toLowerCase())) continue
    const candidate = join(dir, name)
    // isFile, not mere existence: a *directory* named `codex` (a checked-out
    // repo, a scratch folder) is not a CLI, and treating it as one put a
    // fully-populated provider row in front of users who never installed it.
    if (await isRegularFile(candidate)) return candidate
  }
  return null
}
