import { useContext, useMemo, type ReactNode } from 'react'
import { ChevronRight, FileText } from 'lucide-react'
import { fileDisplayTitle, fileKindLabel, fileKindOf } from '@ari/ui/file-kinds'
import { parseSharedFiles, type SharedFileRef } from '@ari/ui/visualization-markdown'
import { useApp } from '../../lib/app-state'
import { baseName } from '../../lib/shared-file'
import { ChatFilesContext, OpenFileContext } from './chat-files'
import { SharedPicture } from './ChatPicture'

/** Files an agent shared: pictures as pictures, everything else a tap from its own page. */
export function SharedFiles({ source }: { source: string }): ReactNode {
  const list = useMemo(() => parseSharedFiles(source), [source])
  const files = useContext(ChatFilesContext)
  const open = useContext(OpenFileContext)
  const { session } = useApp()
  const offered = files !== null && open !== null && session?.supports('sharedFile.read') === true
  return (
    <div className="shared-files">
      {list.map((file, index) =>
        offered && fileKindOf(file.path).kind === 'image' ? (
          <SharedPicture
            key={index}
            files={files}
            path={file.path}
            {...(file.title === undefined ? {} : { title: file.title })}
          />
        ) : (
          <FileRow
            key={index}
            file={file}
            {...(offered
              ? {
                  onOpen: () =>
                    open({
                      sessionId: files.sessionId,
                      path: file.path,
                      ...(file.title === undefined ? {} : { title: file.title }),
                    }),
                }
              : {})}
          />
        ),
      )}
    </div>
  )
}

function FileRow({ file, onOpen }: { file: SharedFileRef; onOpen?: () => void }): ReactNode {
  const name = baseName(file.path)
  const { kind, extension } = fileKindOf(name)
  const what = [fileKindLabel(kind), extension.toUpperCase()].filter(Boolean).join(', ')
  const inside = (
    <>
      <span className="shared-file-icon">
        <FileText size={18} aria-hidden />
      </span>
      <span className="shared-file-text">
        <span
          className={`shared-file-title ${file.title === undefined ? 'first-letter:uppercase' : ''}`}
        >
          {file.title ?? fileDisplayTitle(name)}
        </span>
        <span className="shared-file-caption">
          {onOpen === undefined ? 'Open it on your computer' : what}
        </span>
      </span>
      {onOpen !== undefined && (
        <ChevronRight size={17} aria-hidden className="shrink-0 text-fg-subtle" />
      )}
    </>
  )
  return onOpen === undefined ? (
    <div className="shared-file" title={file.path}>
      {inside}
    </div>
  ) : (
    <button type="button" className="shared-file w-full text-left" onClick={onOpen}>
      {inside}
    </button>
  )
}
