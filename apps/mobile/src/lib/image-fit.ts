/** What the desktop accepts from a phone: one raster image of at most this size. */
export const MAX_UPLOAD_BYTES = 1024 * 1024
export const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

export interface FittedImage {
  name: string
  mimeType: (typeof UPLOAD_TYPES)[number]
  bytes: Uint8Array
}

/** Longest edge, then JPEG quality: each step is tried until one fits. */
const EDGES = [2048, 1600, 1280, 1024, 800, 640]
const QUALITIES = [0.85, 0.72, 0.6]

/** The size a picture is drawn at so its longest edge is `edge`; never enlarged. */
export function scaledSize(
  width: number,
  height: number,
  edge: number,
): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** `IMG_0042.HEIC` becomes `IMG_0042.jpg`: the name must match what the bytes now are. */
export function jpegName(name: string): string {
  const stem = name.replace(/\.[^./\\]+$/, '').trim()
  return `${stem || 'photo'}.jpg`
}

function isUploadType(type: string): type is FittedImage['mimeType'] {
  return (UPLOAD_TYPES as readonly string[]).includes(type)
}

/**
 * A picture the desktop will accept. A phone photo is several megabytes and
 * the limit is one, so anything too large, or in a format the desktop does not
 * take, is redrawn smaller as a JPEG; a picture that already fits is sent
 * untouched, which keeps a screenshot's text sharp.
 */
export async function fitImage(file: File, maxBytes = MAX_UPLOAD_BYTES): Promise<FittedImage> {
  if (file.size <= maxBytes && isUploadType(file.type))
    return { name: file.name, mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }
  if (!file.type.startsWith('image/') && file.type !== '')
    throw new Error('Choose a photo or an image file.')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('This phone could not read that image. Try a screenshot or a JPEG.')
  }
  try {
    for (const edge of EDGES) {
      const { width, height } = scaledSize(bitmap.width, bitmap.height, edge)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (context === null) break
      // JPEG has no transparency; white is what a see-through screenshot expects behind it.
      context.fillStyle = '#fff'
      context.fillRect(0, 0, width, height)
      context.drawImage(bitmap, 0, 0, width, height)
      for (const quality of QUALITIES) {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', quality),
        )
        if (blob !== null && blob.size <= maxBytes)
          return {
            name: jpegName(file.name),
            mimeType: 'image/jpeg',
            bytes: new Uint8Array(await blob.arrayBuffer()),
          }
      }
    }
  } finally {
    bitmap.close()
  }
  throw new Error('That image could not be made small enough to send.')
}

/** Base64 without building one enormous argument list. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let at = 0; at < bytes.length; at += chunk)
    binary += String.fromCharCode(...bytes.subarray(at, at + chunk))
  return btoa(binary)
}
