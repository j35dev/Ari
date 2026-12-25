import { useEffect } from 'react'
import { rpc } from '../../lib/rpc'

/**
 * Tells Ari that this window came up. Ari takes a custom frontend back out when
 * it never hears this, so keep it mounted beside <App /> in every frontend.
 */
export function FrontendReady() {
  useEffect(() => {
    void rpc.invoke('frontend.ready', {}).catch(() => undefined)
  }, [])
  return null
}

/** The whole window crashed. Said at once, so Ari need not wait for a page that will not come. */
export function reportWindowCrash(error: Error): void {
  void rpc
    .invoke('frontend.ready', { problem: (error.stack ?? error.message).slice(0, 2000) })
    .catch(() => undefined)
}
