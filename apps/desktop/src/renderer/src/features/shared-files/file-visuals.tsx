import {
  AppWindow,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileMusic,
  FileSpreadsheet,
  FileText,
  FileVideoCamera,
  Presentation,
  type LucideIcon,
} from 'lucide-react'
import { fileKindLabel, type FileKind, type FileKindInfo } from '@ari/ui/file-kinds'

const ICONS: Record<FileKind, LucideIcon> = {
  pdf: FileText,
  document: FileText,
  markdown: FileText,
  text: FileText,
  spreadsheet: FileSpreadsheet,
  presentation: Presentation,
  code: FileCode,
  html: AppWindow,
  image: FileImage,
  audio: FileMusic,
  video: FileVideoCamera,
  archive: FileArchive,
  file: File,
}

/** A quiet tint per family, from the theme's own roles. */
const TINTS: Record<FileKind, string> = {
  pdf: 'bg-danger/12 text-danger',
  document: 'bg-info/12 text-info',
  markdown: 'bg-info/12 text-info',
  text: 'bg-fg/6 text-fg-muted',
  spreadsheet: 'bg-success/12 text-success',
  presentation: 'bg-warning/12 text-warning',
  code: 'bg-fg/6 text-fg-muted',
  html: 'bg-accent/12 text-accent',
  image: 'bg-accent/12 text-accent',
  audio: 'bg-accent/12 text-accent',
  video: 'bg-accent/12 text-accent',
  archive: 'bg-fg/6 text-fg-muted',
  file: 'bg-fg/6 text-fg-muted',
}

export function FileKindIcon({ kind, size = 18 }: { kind: FileKind; size?: number }) {
  const Icon = ICONS[kind]
  return <Icon size={size} strokeWidth={1.7} aria-hidden />
}

export function fileTint(kind: FileKind): string {
  return TINTS[kind]
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  const units = ['KB', 'MB', 'GB']
  let value = size / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** "Document · DOCX", as under a card's title. */
export function fileCaption(info: FileKindInfo): string {
  const label = fileKindLabel(info.kind)
  return info.extension ? `${label} · ${info.extension.toUpperCase()}` : label
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const whole = Math.floor(seconds)
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = String(whole % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}
