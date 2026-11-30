import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import { ControlFailure } from '@ari/contracts/agent-control'
import { MAX_ATTACHMENT_BYTES } from '@ari/contracts/attachments'
import { isWithinRoot } from '@ari/shared/paths'
import { matchesImage, type StagedFileInput } from './attachments'

const IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
])

function isLocalPath(path: string | null): path is string {
  if (path === null || !isAbsolute(path) || path.includes('\0')) return false
  // Windows device paths, network shares and alternate data streams are outside this scope.
  return (
    process.platform !== 'win32' || (/^[a-z]:[\\/]/i.test(path) && !path.slice(2).includes(':'))
  )
}

export async function loadChatImages(
  paths: readonly string[],
  workspace: string | null,
): Promise<StagedFileInput[]> {
  const roots = [workspace, tmpdir()].filter(isLocalPath)
  const canonicalRoots = (
    await Promise.all(roots.map((root) => realpath(root).catch(() => null)))
  ).filter(isLocalPath)
  // A CLI working directory can already use the canonical spelling, e.g. /private/var on macOS.
  const allowedRoots = [...roots, ...canonicalRoots]
  const outsideScope = () =>
    new ControlFailure(
      'scope_denied',
      'Choose an image in the session workspace or system temp folder.',
    )
  const images: StagedFileInput[] = []
  for (const input of paths) {
    const path = resolve(input)
    if (!isLocalPath(input) || !allowedRoots.some((root) => isWithinRoot(path, root)))
      throw outsideScope()
    const name = basename(path)
    const mimeType = IMAGE_TYPES.get(extname(name).toLowerCase())
    if (mimeType === undefined)
      throw new ControlFailure('invalid_request', `Use a PNG, JPEG, GIF or WebP image: ${name}`)
    const unreadable = () => new ControlFailure('invalid_request', `Could not read image: ${name}`)
    try {
      const canonical = await realpath(path)
      if (!isLocalPath(canonical) || !canonicalRoots.some((root) => isWithinRoot(canonical, root)))
        throw outsideScope()
      if (!(await lstat(canonical)).isFile()) throw unreadable()
      const file = await open(
        canonical,
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      )
      try {
        const info = await file.stat()
        if (!info.isFile() || info.size === 0) throw unreadable()
        if (info.size > MAX_ATTACHMENT_BYTES)
          throw new ControlFailure(
            'output_too_large',
            `Image exceeds the 8 MiB attachment limit: ${name}`,
          )
        const bytes = Buffer.alloc(info.size)
        const { bytesRead } = await file.read(bytes)
        if (bytesRead !== bytes.length || !matchesImage(bytes, mimeType)) throw unreadable()
        images.push({ name, mimeType, dataBase64: bytes.toString('base64') })
      } finally {
        await file.close()
      }
    } catch (error) {
      if (error instanceof ControlFailure) throw error
      throw unreadable()
    }
  }
  return images
}
