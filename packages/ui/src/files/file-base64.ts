const MARK = ';base64,'

/**
 * A file's bytes as base64, encoded by the browser. Building the string in a
 * loop on the main thread froze the window for about 80 ms per megabyte.
 * Rejects when the file is gone or cannot be read.
 */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      // Always text after `readAsDataURL`.
      const url = reader.result as string
      // Past the type, which is the file's own and could hold the mark too.
      const at = url.indexOf(MARK, file.type.length)
      // An empty file may come back as a bare `data:`.
      resolve(at < 0 ? '' : url.slice(at + MARK.length))
    }
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
    reader.readAsDataURL(file)
  })
}
