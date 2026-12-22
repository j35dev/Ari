/** Quotes raw paths containing whitespace or quotes for use in a prompt. */
export function quotePathForPrompt(path: string): string {
  return /[\s"]/.test(path) ? '"' + path.replaceAll('"', '\\"') + '"' : path
}

const HEADING = 'Attached files\n'

export function withFileReferences(text: string, files: readonly { path: string }[]): string {
  if (files.length === 0) return text
  const paths = files.map(({ path }) => quotePathForPrompt(path)).join('\n')
  return [text, HEADING + paths].filter(Boolean).join('\n\n')
}

/** A drive, a share, or a rooted path with a folder in it: `/compact` is a command. */
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/[^/\s]+\/)./

/**
 * Reads the attached files back off the end of a sent message, so it can show
 * them as files. The last paragraph counts only when it is nothing but
 * absolute paths; any other message comes back whole.
 */
export function splitFileReferences(text: string): { body: string; paths: string[] } {
  const whole = { body: text, paths: [] }
  const at = text.lastIndexOf('\n\n')
  const last = at < 0 ? text : text.slice(at + 2)
  const list = last.startsWith(HEADING) ? last.slice(HEADING.length) : last
  // One path per match, quoted when it holds a space; anything left over is prose.
  const token = /\s*(?:"((?:\\"|[^"])+)"|([^\s"]+))(?=\s|$)/g
  const paths = [...list.matchAll(token)].map(
    ([, quoted, bare]) => quoted?.replaceAll('\\"', '"') ?? bare ?? '',
  )
  const rest = list.replace(token, '')
  if (paths.length === 0 || rest.trim() || !paths.every((path) => ABSOLUTE.test(path))) return whole
  return { body: at < 0 ? '' : text.slice(0, at).trimEnd(), paths }
}
