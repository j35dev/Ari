import { useSyncExternalStore } from 'react'
import { widgetLibraryEventSchema, type CustomWidget } from '@ari/contracts/widgets'
import { rpc } from '../../lib/rpc'

// One copy for every slot and the settings list; loaded when the first of them mounts.
let widgets: CustomWidget[] = []
let started = false
const listeners = new Set<() => void>()

/** Takes a library reply or stream event; anything else is ignored. */
export function adoptWidgets(payload: unknown): void {
  const event = widgetLibraryEventSchema.safeParse(payload)
  if (!event.success) return
  widgets = event.data.widgets
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!started) {
    started = true
    // Without the desktop bridge (a browser preview, a component test) there are none.
    void Promise.resolve()
      .then(() => {
        rpc.subscribe('widgets.changed', {}, adoptWidgets)
        return rpc.invoke('widget.list', {})
      })
      .then(adoptWidgets, () => undefined)
  }
  return () => listeners.delete(listener)
}

/** The user's widgets, kept current as agents install and remove them. */
export function useWidgets(): CustomWidget[] {
  return useSyncExternalStore(subscribe, () => widgets)
}
