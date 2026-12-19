import { useEffect, useState } from 'react'
import type { CoworkHostView, CoworkUpdate } from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'

/** The team server this computer hosts, kept current while something shows it. */
export function useCoworkHost(): CoworkHostView | null {
  const [host, setHost] = useState<CoworkHostView | null>(null)
  useEffect(() => {
    let alive = true
    const unsubscribe = rpc.subscribe('cowork.updates', {}, (payload) => {
      const update = payload as CoworkUpdate
      if (alive && update.kind === 'host') setHost(update.host)
    })
    rpc
      .invoke('cowork.host.get')
      .then((view) => {
        if (alive) setHost(view)
      })
      .catch(() => undefined)
    return () => {
      alive = false
      unsubscribe()
    }
  }, [])
  return host
}
