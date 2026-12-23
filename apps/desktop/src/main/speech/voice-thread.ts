import { parentPort, workerData } from 'node:worker_threads'

/**
 * One helper thread of the Phonon voice. Its package is written for browser
 * workers, so this gives it the few browser globals it uses and loads it.
 */
type Listener = (event: { data: unknown }) => void

const listeners = new Map<Listener, (data: unknown) => void>()
Object.assign(globalThis, {
  self: globalThis,
  postMessage: (message: unknown) => parentPort?.postMessage(message),
  addEventListener: (_type: string, listener: Listener) => {
    const receive = (data: unknown) => listener({ data })
    listeners.set(listener, receive)
    parentPort?.on('message', receive)
  },
  removeEventListener: (_type: string, listener: Listener) => {
    const receive = listeners.get(listener)
    if (receive) parentPort?.off('message', receive)
    listeners.delete(listener)
  },
})
await import((workerData as { url: string }).url)
