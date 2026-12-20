import { useSyncExternalStore } from 'react'
import type { ProfileView } from '@ari/contracts/profile'
import { rpc } from '../../lib/rpc'

interface ProfileState {
  /** Null until main answers. */
  view: ProfileView | null
  /** The profile dialog, opened from the sidebar or a team. */
  editing: boolean
}

let state: ProfileState = { view: null, editing: false }
const listeners = new Set<() => void>()
let unsubscribe: (() => void) | null = null

function set(patch: Partial<ProfileState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

function start(): void {
  if (unsubscribe) return
  unsubscribe = rpc.subscribe('profile.updates', {}, (payload) =>
    set({ view: payload as ProfileView }),
  )
  void rpc
    .invoke('profile.get')
    .then((view) => set({ view }))
    .catch(() => undefined)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  start()
  return () => {
    listeners.delete(listener)
  }
}

export function useProfile(): ProfileState {
  return useSyncExternalStore(subscribe, () => state)
}

/** The profile as last heard, outside React. */
export function currentProfile(): ProfileView | null {
  start()
  return state.view
}

export function editProfile(editing = true): void {
  set({ editing })
}

/** Takes the latest answer from main, for after a save. */
export function setProfile(view: ProfileView): void {
  set({ view })
}

export function resetProfileStore(): void {
  unsubscribe?.()
  unsubscribe = null
  state = { view: null, editing: false }
}

/** A colour for someone with no picture, the same for the same name. */
export function nameColour(name: string): number {
  let hash = 0
  for (const char of name.trim().toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return Math.abs(hash) % 8
}

/** Shrinks a chosen picture to a small square, cropped from its middle, as base64. */
export async function squarePicture(file: Blob, max = 60 * 1024): Promise<string> {
  const bitmap = await createImageBitmap(file)
  try {
    for (const size of [256, 192, 128]) {
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      const context = canvas.getContext('2d')
      if (!context) throw new Error('This picture could not be read.')
      const side = Math.min(bitmap.width, bitmap.height)
      context.drawImage(
        bitmap,
        (bitmap.width - side) / 2,
        (bitmap.height - side) / 2,
        side,
        side,
        0,
        0,
        size,
        size,
      )
      for (const quality of [0.9, 0.8, 0.65]) {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/webp', quality),
        )
        if (blob && blob.size <= max) {
          const bytes = new Uint8Array(await blob.arrayBuffer())
          let binary = ''
          for (const byte of bytes) binary += String.fromCharCode(byte)
          return btoa(binary)
        }
      }
    }
  } finally {
    bitmap.close()
  }
  throw new Error('That picture could not be made small enough.')
}
