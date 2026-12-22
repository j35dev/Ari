import type { CSSProperties } from 'react'
import type { VisualizationSpec } from '@ari/contracts/visualization'

type FileSpec = Extract<VisualizationSpec, { type: 'files' }>
type FileItem = FileSpec['files'][number]

export interface TreeRow {
  name: string
  depth: number
  /** Absent on a folder. */
  file?: FileItem
}

interface Folder {
  folders: Map<string, Folder>
  files: { name: string; file: FileItem }[]
}

const emptyFolder = (): Folder => ({ folders: new Map(), files: [] })

/**
 * Paths as the rows of a tree. Folders that only lead to one other folder
 * share its row (`src/features/session`), so depth shows structure, not length.
 */
export function treeRows(files: readonly FileItem[]): TreeRow[] {
  const root = emptyFolder()
  for (const file of files) {
    const parts = file.path.split(/[\\/]+/).filter(Boolean)
    const name = parts.pop() ?? file.path
    let folder = root
    for (const part of parts) {
      let next = folder.folders.get(part)
      if (!next) folder.folders.set(part, (next = emptyFolder()))
      folder = next
    }
    folder.files.push({ name, file })
  }
  const rows: TreeRow[] = []
  const walk = (folder: Folder, depth: number): void => {
    for (const [first, start] of folder.folders) {
      let name = first
      let inner = start
      while (inner.files.length === 0 && inner.folders.size === 1) {
        const [only, next] = [...inner.folders][0]!
        name += `/${only}`
        inner = next
      }
      rows.push({ name, depth })
      walk(inner, depth + 1)
    }
    for (const { name, file } of folder.files) rows.push({ name, depth, file })
  }
  walk(root, 0)
  return rows
}

const CHANGE_LETTER = { added: 'A', modified: 'M', removed: 'D', renamed: 'R' } as const

/** Where things are, or what changed: files in their folders, each with one short note. */
export function FileTree({ spec }: { spec: FileSpec }) {
  return (
    <ul className="ari-viz-files">
      {treeRows(spec.files).map((row, i) => (
        <li
          key={i}
          data-folder={row.file ? undefined : ''}
          data-change={row.file?.change}
          style={{ '--viz-depth': row.depth } as CSSProperties}
        >
          <span className="ari-viz-file-name" title={row.file?.path ?? row.name}>
            {row.name}
            {row.file ? null : '/'}
          </span>
          {row.file?.note ? <span className="ari-viz-file-note">{row.file.note}</span> : null}
          {row.file?.change ? (
            <span className="ari-viz-file-change" title={row.file.change}>
              {CHANGE_LETTER[row.file.change]}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
