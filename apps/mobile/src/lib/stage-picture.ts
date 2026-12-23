import type { AttachmentRef } from '@ari/contracts/attachments'
import { keepPicked } from './chat-pictures'
import { fitImage, toBase64 } from './image-fit'
import type { MobileSession } from './session'

/** As many pictures as one message takes. */
export const MOST_PICTURES = 4

/** A phone photo is several megabytes; it is redrawn to fit what the desktop takes. */
export async function fitPicture(file: File): Promise<File> {
  const image = await fitImage(file)
  return new File([new Uint8Array(image.bytes)], image.name, { type: image.mimeType })
}

/** Puts a fitted picture on the computer, ready to go with a message in this chat. */
export async function stagePicture(
  session: Pick<MobileSession, 'send'>,
  sessionId: string,
  picture: File,
): Promise<AttachmentRef[]> {
  const outcome = (await session.send({
    op: 'attachments.stage',
    sessionId,
    files: [
      {
        name: picture.name,
        mimeType: picture.type as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp',
        dataBase64: toBase64(new Uint8Array(await picture.arrayBuffer())),
      },
    ],
  })) as { result?: { attachments?: AttachmentRef[] }; attachments?: AttachmentRef[] } | null
  const staged = outcome?.result?.attachments ?? outcome?.attachments
  if (staged === undefined) throw new Error('The computer did not confirm this attachment.')
  for (const item of staged) keepPicked(item.id, picture)
  return staged
}
