import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

export interface SnapshotFrame {
  /** BGRA, top-down rows; the alpha byte is unset and the page treats it as opaque. */
  pixels: Uint8Array
  width: number
  height: number
}

/**
 * The selector's only bridge: main pushes the frozen desktop frame as raw BGRA
 * bytes. No renderer-to-main calls exist, so the snip surface stays inert.
 */
contextBridge.exposeInMainWorld('ariSnapshot', {
  onFrame: (callback: (frame: SnapshotFrame) => void): (() => void) => {
    const receive = (_event: IpcRendererEvent, frame: SnapshotFrame): void => callback(frame)
    ipcRenderer.on('ari:snapshots.frame', receive)
    return () => ipcRenderer.removeListener('ari:snapshots.frame', receive)
  },
})
