/** Quotes raw paths containing whitespace or quotes for use in a prompt. */
export function quotePathForPrompt(path: string): string {
  return /[\s"]/.test(path) ? '"' + path.replaceAll('"', '\\"') + '"' : path
}

export function withFileReferences(text: string, files: readonly { path: string }[]): string {
  if (files.length === 0) return text
  const paths = files.map(({ path }) => quotePathForPrompt(path)).join('\n')
  return [text, 'Attached files\n' + paths].filter(Boolean).join('\n\n')
}
