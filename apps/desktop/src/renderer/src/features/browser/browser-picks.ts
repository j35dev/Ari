import type { PickedElement } from '@ari/contracts/rpc'
import { formatElementContexts, elementChipLabel } from './element-context'
import {
  readSessionDraftIntent,
  updateSessionDraftIntent,
  subscribeDraftIntent,
  type DraftImage,
} from '../composer/draft-recovery-store'

export interface BrowserPick {
  id: string
  element: PickedElement
  image: File | null
  imageIntent?: DraftImage
}

/**
 * A pick belongs to one chat's draft. Split view shows several chats at
 * once, so there is no app-wide pick list: the caller names the session the
 * element was picked for and only that composer shows and sends the chip.
 */
export function subscribeBrowserPicks(listener: () => void): () => void {
  return subscribeDraftIntent(listener)
}

export function browserPicksState(sessionId: string): readonly BrowserPick[] {
  return readSessionDraftIntent(sessionId).picks
}

export function addBrowserPick(
  element: PickedElement,
  image: File | null,
  sessionId: string,
): BrowserPick {
  const pick: BrowserPick = { id: crypto.randomUUID(), element, image }
  updateSessionDraftIntent(sessionId, (state) => ({
    ...state,
    picks: [...state.picks, pick],
  }))
  return pick
}

export function removeBrowserPick(id: string, sessionId: string): void {
  updateSessionDraftIntent(sessionId, (state) => ({
    ...state,
    picks: state.picks.filter((pick) => pick.id !== id),
  }))
}

export function takeBrowserPicks(sessionId: string): BrowserPick[] {
  const taken = [...browserPicksState(sessionId)]
  updateSessionDraftIntent(sessionId, (state) => ({ ...state, picks: [] }))
  return taken
}

export function restoreBrowserPicks(next: readonly BrowserPick[], sessionId: string): void {
  updateSessionDraftIntent(sessionId, (state) => ({ ...state, picks: next }))
}

export function promptForPicks(items: readonly BrowserPick[]): string {
  return formatElementContexts(items.map((pick) => pick.element))
}

export function chipLabelFor(pick: BrowserPick): string {
  return elementChipLabel(pick.element)
}

export function fileFromPngBase64(base64: string, name: string): File {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new File([bytes], name, { type: 'image/png' })
}
