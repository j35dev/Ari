/** Pictures picked for a chat, kept while the app is open: too large to be written down with the words. */
const held = new Map<string, readonly File[]>()

const keyOf = (origin: string | null, deviceId: string | null, chat: string): string =>
  JSON.stringify([origin, deviceId, chat])

/** `chat` is a session's id, or `$new` for one that does not exist yet. */
export function heldPictures(
  origin: string | null,
  deviceId: string | null,
  chat: string,
): readonly File[] {
  return held.get(keyOf(origin, deviceId, chat)) ?? []
}

export function holdPictures(
  origin: string | null,
  deviceId: string | null,
  chat: string,
  files: readonly File[],
): void {
  const key = keyOf(origin, deviceId, chat)
  if (files.length === 0) held.delete(key)
  else held.set(key, files)
}
