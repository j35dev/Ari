import type { AttachmentRef } from '@ari/contracts/attachments'
import { fileToBase64 } from '@ari/ui/file-base64'
import { rpc } from '../../lib/rpc'

/**
 * Stages composer image files in the main process and returns the refs the
 * turn commands carry. Throws with the staging failure reason; callers toast
 * and keep the message unsent rather than silently dropping the images.
 */
export async function stageImages(files: File[]): Promise<AttachmentRef[]> {
  const encoded = await Promise.all(
    files.map(async (file) => ({
      name: file.name.trim().slice(0, 128) || 'image',
      mimeType: file.type,
      dataBase64: await fileToBase64(file),
    })),
  )
  const result = await rpc.invoke('attachments.stage', { files: encoded })
  return result.attachments
}
