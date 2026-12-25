import { unified } from 'unified'
import remarkParse from 'remark-parse'
import { fileDisplayTitle } from '../files/file-kinds'

const parser = unified().use(remarkParse)
export type VisualReplyPart =
  | { kind: 'markdown'; text: string }
  | { kind: 'visualization'; source: string; complete: boolean }
  | { kind: 'file'; source: string; complete: boolean }

const FENCE_LANGS = { 'ari-viz': 'visualization', 'ari-file': 'file' } as const

/** Only actual top-level fences opt in. Examples in quotes, lists and code stay code. */
export function splitVisualizations(text: string): VisualReplyPart[] {
  // Keep the ordinary, high-frequency transcript path allocation-free.
  if (!/(?:^|\n) {0,3}(?:`{3,}|~{3,})ari-(?:viz|file)(?:\s|$)/.test(text))
    return [{ kind: 'markdown', text }]
  const tree = parser.parse(text)
  const parts: VisualReplyPart[] = []
  let offset = 0
  for (const node of tree.children) {
    if (node.type !== 'code' || (node.lang !== 'ari-viz' && node.lang !== 'ari-file')) continue
    const rawStart = node.position?.start.offset
    const end = node.position?.end.offset
    if (rawStart === undefined || end === undefined) continue
    const start = rawStart - ((node.position?.start.column ?? 1) - 1)
    const raw = text.slice(start, end)
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
    if (opener === undefined) continue
    const last = raw.trimEnd().split('\n').at(-1)?.replace(/\r$/, '') ?? ''
    const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(last)?.[1]
    const complete =
      closer !== undefined &&
      closer[0] === opener[0] &&
      closer.length >= opener.length &&
      raw.includes('\n')
    if (start > offset) parts.push({ kind: 'markdown', text: text.slice(offset, start) })
    parts.push({ kind: FENCE_LANGS[node.lang], source: node.value, complete })
    offset = end
  }
  if (parts.length === 0) return [{ kind: 'markdown', text }]
  if (offset < text.length) parts.push({ kind: 'markdown', text: text.slice(offset) })
  // Definitions resolve throughout a Markdown document, including across a visual.
  const definitions = tree.children
    .filter((node) => node.type === 'definition')
    .map((node) => text.slice(node.position?.start.offset, node.position?.end.offset))
    .join('\n')
  if (definitions)
    for (const part of parts) if (part.kind === 'markdown') part.text += `\n\n${definitions}`
  return parts
}

/** One file an `ari-file` block shares. */
export interface SharedFileRef {
  path: string
  /** Shown instead of the file name when given. */
  title?: string
  /** An HTML file that runs inside the reply instead of being listed. */
  live?: true
}

const MAX_SHARED_FILES = 12
const MAX_FIELD_CHARS = 4096

function field(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() && value.length <= MAX_FIELD_CHARS
    ? value.trim()
    : undefined
}

function refOf(value: unknown): SharedFileRef | null {
  if (typeof value === 'string') {
    const path = field(value)
    return path ? { path } : null
  }
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const path = field(record['path'])
  if (!path) return null
  const title = field(record['title'])
  return {
    path,
    ...(title ? { title } : {}),
    ...(record['live'] === true ? { live: true as const } : {}),
  }
}

/** The screens a mockup can be shown on. */
export const mockupDevices = ['phone', 'tablet', 'desktop'] as const
export type MockupDevice = (typeof mockupDevices)[number]

/** Designs of the user's own product, each one HTML page, shown on a device's screen. */
export interface MockupSet {
  title?: string
  /** The devices the designs are made for, the one to start on first. */
  devices: MockupDevice[]
  mockups: { name: string; path: string }[]
}

/**
 * The mockups an `ari-file` block shares: `{"title"?, "device"?, "mockups"}`, where
 * `device` is one device or a list, and `mockups` is a list of `{"name", "path"}`
 * or one object of paths by name.
 */
export function parseMockups(source: string): MockupSet | null {
  const trimmed = source.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    return mockupsOf(JSON.parse(trimmed))
  } catch {
    return null
  }
}

function mockupsOf(value: unknown): MockupSet | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const given = record['mockups']
  if (typeof given !== 'object' || given === null) return null
  const entries: unknown[] = Array.isArray(given)
    ? given
    : Object.entries(given as Record<string, unknown>).map(([name, path]) => ({ name, path }))
  const mockups = entries
    .map((entry) => {
      const ref = refOf(entry)
      if (!ref) return null
      const name = typeof entry === 'object' ? field((entry as { name?: unknown }).name) : undefined
      return { name: name ?? ref.title ?? fileDisplayTitle(ref.path), path: ref.path }
    })
    .filter((entry) => entry !== null)
    .slice(0, MAX_SHARED_FILES)
  if (mockups.length === 0) return null
  const asked: unknown[] = [record['device']].flat()
  const devices = mockupDevices
    .filter((device) => asked.includes(device))
    .sort((a, b) => asked.indexOf(a) - asked.indexOf(b))
  const title = field(record['title'])
  return { ...(title ? { title } : {}), devices: devices.length ? devices : ['phone'], mockups }
}

/** One entry of a block as files; a set of mockups is each of its pages. */
function refsOf(value: unknown): (SharedFileRef | null)[] {
  const set = mockupsOf(value)
  if (!set) return [refOf(value)]
  return set.mockups.map(({ name, path }) => ({
    path,
    title: set.title ? `${set.title}: ${name}` : name,
  }))
}

/**
 * The files an `ari-file` block names: a JSON object (`{"path", "title"?, "live"?}`),
 * a JSON array of those or of paths, or one path per line. Mockups count as files
 * too, so whatever cannot draw a device still lists each page.
 */
export function parseSharedFiles(source: string): SharedFileRef[] {
  const trimmed = source.trim()
  if (!trimmed) return []
  let values: unknown[]
  if (/^[[{]/.test(trimmed)) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      values = Array.isArray(parsed) ? parsed : [parsed]
    } catch {
      return []
    }
  } else {
    values = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^(["'`])(.*)\1$/, '$2'))
      .filter(Boolean)
  }
  return values
    .flatMap(refsOf)
    .filter((ref): ref is SharedFileRef => ref !== null)
    .slice(0, MAX_SHARED_FILES)
}
