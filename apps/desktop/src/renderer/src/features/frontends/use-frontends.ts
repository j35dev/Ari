import { useEffect, useSyncExternalStore } from 'react'
import { frontendLibraryEventSchema, type FrontendLibraryEvent } from '@ari/contracts/frontends'
import { useToast } from '@ari/ui/toast'
import { rpc } from '../../lib/rpc'

let library: FrontendLibraryEvent | null = null
let started = false
const listeners = new Set<() => void>()

/** Takes a library reply or stream event; anything else is ignored. */
export function adoptFrontends(payload: unknown): void {
  const event = frontendLibraryEventSchema.safeParse(payload)
  if (!event.success) return
  library = event.data
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!started) {
    started = true
    // Without the desktop bridge (a browser preview, a component test) there are none.
    void Promise.resolve()
      .then(() => {
        rpc.subscribe('frontends.changed', {}, adoptFrontends)
        return rpc.invoke('frontend.list', {})
      })
      .then(adoptFrontends, () => undefined)
  }
  return () => listeners.delete(listener)
}

/** Custom frontends on this computer; null until known. */
export function useFrontends(): FrontendLibraryEvent | null {
  return useSyncExternalStore(subscribe, () => library)
}

const TOLD_KEY = 'ari.frontend-notice'

/** Says once why a custom frontend is gone, or that Ari has moved on from under it. */
export function useFrontendNotices(): void {
  const { toast } = useToast()
  const state = useFrontends()
  useEffect(() => {
    if (!state) return
    const active = state.frontends.find((entry) => entry.id === state.active)
    const broken = state.active === null ? state.frontends.find((entry) => entry.problem) : null
    const outdated = active?.ariVersion && active.ariVersion !== state.ariVersion ? active : null
    const subject = broken ?? outdated
    if (!subject) return
    // Remembered across launches, so it is said once per build and Ari version.
    const key = `${subject.build}:${state.ariVersion}:${broken ? 'broken' : 'outdated'}`
    if (localStorage.getItem(TOLD_KEY) === key) return
    localStorage.setItem(TOLD_KEY, key)
    if (broken)
      toast({
        tone: 'warning',
        title: `“${broken.name}” did not start`,
        description: `Ari is using its own window. Ask an agent: /ari customize fix the ${broken.id} frontend`,
      })
    else
      toast({
        tone: 'info',
        title: `“${subject.name}” was made for Ari ${subject.ariVersion ?? ''}`,
        description: `You have ${state.ariVersion}. Ask an agent: /ari customize update the ${subject.id} frontend`,
      })
  }, [state, toast])
}
