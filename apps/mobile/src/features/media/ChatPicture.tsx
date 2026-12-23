import { useMemo, type ReactNode } from 'react'
import { attachedPicture, sharedPicture, type Picture } from '../../lib/chat-pictures'
import { fileSize } from '../../lib/shared-file'
import { usePicture, type ChatFiles } from './chat-files'

export function AttachedPicture({
  files,
  id,
  name,
}: {
  files: ChatFiles
  id: string
  name: string
}): ReactNode {
  return (
    <ChatPicture files={files} picture={useMemo(() => attachedPicture(id, name), [id, name])} />
  )
}

export function SharedPicture({
  files,
  path,
  title,
}: {
  files: ChatFiles
  path: string
  title?: string
}): ReactNode {
  return (
    <ChatPicture files={files} picture={useMemo(() => sharedPicture(path, title), [path, title])} />
  )
}

/** A picture where it was sent, one tap from filling the screen. */
function ChatPicture({ files, picture }: { files: ChatFiles; picture: Picture }): ReactNode {
  const { state, offered, load } = usePicture(files, picture)
  if (state.is === 'ready')
    return (
      <button
        type="button"
        aria-label={`Open ${picture.name}`}
        className="chat-picture"
        onClick={() => files.openPicture(picture)}
      >
        <img
          src={state.url}
          alt={picture.name}
          width={state.width}
          height={state.height}
          data-picture={picture.key}
        />
      </button>
    )
  if (!offered)
    return (
      <p className="py-1 text-[14px] text-fg-muted">
        {picture.name}
        <span className="block text-[13px] text-fg-subtle">Open it on your computer</span>
      </p>
    )
  if (state.is === 'failed' || state.is === 'large')
    return (
      <button type="button" className="shared-file my-2 w-full text-left" onClick={load}>
        <span className="shared-file-text">
          <span className="shared-file-title">{picture.name}</span>
          <span className="shared-file-reason">
            {state.is === 'large'
              ? `Tap to load, ${fileSize(state.size)}`
              : `${state.reason} Tap to try again.`}
          </span>
        </span>
      </button>
    )
  return (
    <div role="status" aria-label={`Loading ${picture.name}`} className="chat-picture-wait">
      {state.is === 'loading' && state.share !== null && state.share < 1 && (
        <span
          className="chat-picture-share"
          style={{ transform: `scaleX(${Math.max(0.04, state.share)})` }}
        />
      )}
    </div>
  )
}
