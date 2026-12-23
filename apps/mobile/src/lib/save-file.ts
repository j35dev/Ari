/** Whether this phone can hand a file to another app from here. */
export function canShareFile(file: File): boolean {
  try {
    return navigator.canShare?.({ files: [file] }) === true
  } catch {
    return false
  }
}

/**
 * Hands a file to the phone's own share sheet, which also saves it, or saves it
 * as a download where there is none. The download carries no type a browser
 * would open: a page or a drawing must never run as a part of this app.
 */
export async function giveFile(file: File): Promise<void> {
  if (canShareFile(file)) {
    try {
      await navigator.share({ files: [file] })
      return
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      console.warn('Ari could not share this file; saving it instead', error)
    }
  }
  const url = URL.createObjectURL(new Blob([file], { type: 'application/octet-stream' }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
