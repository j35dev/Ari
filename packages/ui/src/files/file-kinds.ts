/**
 * What a file an agent shares in chat is, decided by its extension: how its
 * card is labelled and which viewer the preview panel uses.
 */
export type FileKind =
  | 'pdf'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'markdown'
  | 'text'
  | 'code'
  | 'html'
  | 'image'
  | 'audio'
  | 'video'
  | 'archive'
  | 'file'

interface KindEntry {
  kind: FileKind
  mime: string
}

const entries: Record<string, KindEntry> = {}
function add(kind: FileKind, mime: string, ...extensions: string[]): void {
  for (const ext of extensions) entries[ext] = { kind, mime }
}

add('pdf', 'application/pdf', 'pdf')
add(
  'document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'docx',
  'docm',
  'dotx',
)
add('document', 'application/msword', 'doc')
add('document', 'application/rtf', 'rtf')
add('document', 'application/vnd.oasis.opendocument.text', 'odt')
add('document', 'application/epub+zip', 'epub')
add(
  'spreadsheet',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'xlsx',
  'xlsm',
)
add('spreadsheet', 'application/vnd.ms-excel', 'xls')
add('spreadsheet', 'application/vnd.oasis.opendocument.spreadsheet', 'ods')
add('spreadsheet', 'text/csv', 'csv')
add('spreadsheet', 'text/tab-separated-values', 'tsv')
add(
  'presentation',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'pptx',
)
add('presentation', 'application/vnd.ms-powerpoint', 'ppt')
add('presentation', 'application/vnd.oasis.opendocument.presentation', 'odp')
add('presentation', 'application/x-iwork-keynote-sffkey', 'key')
add('markdown', 'text/markdown', 'md', 'markdown', 'mdx')
add('text', 'text/plain', 'txt', 'log', 'text')
add('html', 'text/html', 'html', 'htm')
add('image', 'image/png', 'png')
add('image', 'image/jpeg', 'jpg', 'jpeg')
add('image', 'image/gif', 'gif')
add('image', 'image/webp', 'webp')
add('image', 'image/avif', 'avif')
add('image', 'image/bmp', 'bmp')
add('image', 'image/svg+xml', 'svg')
add('image', 'image/x-icon', 'ico')
add('audio', 'audio/mpeg', 'mp3')
add('audio', 'audio/wav', 'wav')
add('audio', 'audio/ogg', 'ogg', 'oga')
add('audio', 'audio/opus', 'opus')
add('audio', 'audio/flac', 'flac')
add('audio', 'audio/mp4', 'm4a')
add('audio', 'audio/aac', 'aac')
add('audio', 'audio/aiff', 'aif', 'aiff')
add('audio', 'audio/midi', 'mid', 'midi')
add('video', 'video/mp4', 'mp4', 'm4v')
add('video', 'video/webm', 'webm')
add('video', 'video/quicktime', 'mov')
add('video', 'video/x-matroska', 'mkv')
add('video', 'video/ogg', 'ogv')
add('archive', 'application/zip', 'zip')
add('archive', 'application/gzip', 'gz', 'tgz')
add('archive', 'application/x-tar', 'tar')
add('archive', 'application/x-7z-compressed', '7z')
add('archive', 'application/vnd.rar', 'rar')
add(
  'code',
  'text/plain',
  'json',
  'jsonc',
  'yaml',
  'yml',
  'toml',
  'xml',
  'ini',
  'env',
  'sql',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'php',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'css',
  'scss',
  'less',
  'vue',
  'svelte',
  'lua',
  'r',
  'dart',
  'ipynb',
  'gradle',
  'dockerfile',
)

const LABELS: Record<FileKind, string> = {
  pdf: 'Document',
  document: 'Document',
  spreadsheet: 'Spreadsheet',
  presentation: 'Presentation',
  markdown: 'Document',
  text: 'Text',
  code: 'Code',
  html: 'Web page',
  image: 'Image',
  audio: 'Audio',
  video: 'Video',
  archive: 'Archive',
  file: 'File',
}

export interface FileKindInfo {
  kind: FileKind
  mime: string
  /** Lowercase extension without the dot; empty when the name has none. */
  extension: string
}

export function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? name
  if (/^dockerfile$/i.test(base)) return 'dockerfile'
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase()
}

export function fileKindOf(name: string): FileKindInfo {
  const extension = extensionOf(name)
  const entry = entries[extension]
  return entry
    ? { ...entry, extension }
    : { kind: 'file', mime: 'application/octet-stream', extension }
}

/** "Document", "Audio", ... as shown under a file card's title. */
export function fileKindLabel(kind: FileKind): string {
  return LABELS[kind]
}

/** The name a person would say: no extension, separators read as spaces. */
export function fileDisplayTitle(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? name
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const spaced = stem
    .replace(/[_]+/g, ' ')
    .replace(/(?<=\S)-(?=\S)/g, ' ')
    .replace(/\s+/g, ' ')
  return spaced.trim() || base
}
