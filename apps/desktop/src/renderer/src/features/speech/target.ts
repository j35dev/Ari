import { openOverlays } from '@ari/ui/overlay-registry'
import type { DictationTarget } from '../../../../shared/dictation'
import { dictationInsertion, hasDictationText } from '../../../../shared/dictation-format'

type TextInput = HTMLTextAreaElement | HTMLInputElement
const INPUT_TYPES = new Set(['text', 'search', 'url', 'tel'])
const TARGET_DETACHED = 'ari:dictation-target-detached'

function canInsert(input: TextInput): boolean {
  return (
    input.isConnected &&
    !input.matches(':disabled') &&
    !input.readOnly &&
    !input.closest('[hidden]') &&
    (input.checkVisibility?.({ visibilityProperty: true }) ?? true)
  )
}

/** A cached composer can hide and show again without replacing its textarea. */
export function detachTextTarget(input: HTMLTextAreaElement): void {
  input.dispatchEvent(new Event(TARGET_DETACHED))
}

/**
 * Where a remembered place is after the text around it was edited: it moves
 * with the words it stood between, and text typed right there, or in its stead,
 * comes before it.
 */
export function followEdit(
  before: string,
  after: string,
  range: { start: number; end: number },
): { start: number; end: number } {
  if (before === after) return range
  const most = Math.min(before.length, after.length)
  let tail = 0
  // The end is matched first, so typing at the place itself pushes it along.
  while (
    tail < most - Math.min(range.start, most) &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++
  let head = 0
  while (head < most - tail && before[head] === after[head]) head++
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail])
    tail++
  const editEnd = before.length - tail
  const move = (at: number): number =>
    at >= editEnd ? at + after.length - before.length : at <= head ? at : after.length - tail
  // Selected words that were replaced meanwhile are not the ones to speak over.
  if (range.end > range.start && head <= range.start && editEnd >= range.end) {
    const at = after.length - tail
    return { start: at, end: at }
  }
  const start = move(range.start)
  return { start, end: Math.max(start, move(range.end)) }
}

/**
 * The field a recording belongs to and the place in it, never the next focused
 * field. Focus may go anywhere meanwhile, and the draft may be edited: the
 * place follows. Only the field going away ends it.
 */
export function captureTextTarget(element: Element | null, onLost?: () => void): DictationTarget {
  if (!(element instanceof HTMLTextAreaElement) && !(element instanceof HTMLInputElement))
    throw new Error('Focus a text field before dictating.')
  const input: TextInput = element
  if (input instanceof HTMLInputElement && !INPUT_TYPES.has(input.type))
    throw new Error('Dictation is unavailable in this field.')
  if (!canInsert(input) || input.closest('[inert]'))
    throw new Error('This text field is unavailable.')
  const { selectionStart, selectionEnd } = input
  const session = input.dataset.dictationSession
  if (selectionStart === null || selectionEnd === null)
    throw new Error('This field does not support text selection.')
  let value = input.value
  let range = { start: selectionStart, end: selectionEnd }
  let valid = true
  // A draft can also change without an input event, so this runs before each use.
  const follow = (): void => {
    range = followEdit(value, input.value, range)
    value = input.value
  }
  const lost = (): void => {
    valid = false
    onLost?.()
  }
  input.addEventListener('input', follow)
  input.addEventListener(TARGET_DETACHED, lost)
  const cancel = (): void => {
    valid = false
    input.removeEventListener('input', follow)
    input.removeEventListener(TARGET_DETACHED, lost)
  }
  return {
    cancel,
    element: input,
    range() {
      follow()
      return range
    },
    // Not followed: by now the field may show the draft of another chat.
    place: () => ({ draft: value, ...range }),
    insert(text, current = () => true) {
      if (!hasDictationText(text)) {
        cancel()
        return Promise.resolve()
      }
      const available =
        valid &&
        current() &&
        canInsert(input) &&
        (!(input instanceof HTMLInputElement) || INPUT_TYPES.has(input.type)) &&
        input.dataset.dictationSession === session
      cancel()
      if (!available)
        return Promise.reject(
          new Error('The dictation target changed. Dictate again in the intended field.'),
        )
      follow()
      const { start, end } = range
      const before = value.slice(0, start)
      const after = value.slice(end)
      const inserted = dictationInsertion(before, text, after)
      const next = before + inserted + after
      const landed = start + inserted.length
      // A caret someone has put elsewhere in the draft since then stays with its words.
      const caret = { start: input.selectionStart ?? landed, end: input.selectionEnd ?? landed }
      const moved = document.activeElement === input && (caret.start !== start || caret.end !== end)
      const place = (at: number): number =>
        at <= start ? at : at >= end ? at + next.length - value.length : landed
      // The native setter lets React's controlled onChange observe this input event.
      const prototype =
        input instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, next)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      // This moves the caret inside the field and leaves focus where it is.
      input.setSelectionRange(
        moved ? place(caret.start) : landed,
        moved ? place(caret.end) : landed,
      )
      return Promise.resolve()
    },
  }
}

/** Menus, dialogs and pickers: an Esc or Enter while one is open is meant for it. */
const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
const FIELD = 'input, select, textarea, [contenteditable=""], [contenteditable="true"]'
const CONTROL = `${FIELD}, a[href], button, summary, [role="button"], [role="switch"], [role="checkbox"], [role="tab"], [role="option"], [role="menuitem"], [role="treeitem"]`

/**
 * Whether Enter or Esc is meant for the running dictation. It is, unless the
 * person has moved on to another field or a menu, which then gets the key.
 * Enter also presses a focused button. Esc does nothing to one, and a click
 * leaves the focus on it, so there Esc still discards the dictation: handing it
 * on would stop the agent's turn instead.
 */
export function keyBelongsToDictation(
  event: KeyboardEvent,
  target: DictationTarget | undefined,
  button: Element | null,
): boolean {
  const at = event.target
  // A list the draft itself brought up, for a command, a file or a bot.
  if (target?.element?.closest('.ari-composer-shell, .bot-chat-composer')?.querySelector(LAYER))
    return false
  // Losing words to an Esc that was meant to close a menu cannot be undone.
  if (
    event.key === 'Escape' &&
    openOverlays().some((layer) => layer.matches(LAYER) || layer.querySelector(LAYER))
  )
    return false
  if (!(at instanceof Element) || at === target?.element || button?.contains(at)) return true
  return at.closest(LAYER) === null && at.closest(event.key === 'Escape' ? FIELD : CONTROL) === null
}

/**
 * Uses up a key press entirely. A key that is held down repeats, and those
 * repeats would reach the composer after the dictation is over: Esc would stop
 * the agent's turn and Enter would send the draft.
 */
export function heldKey(): {
  take(event: KeyboardEvent): void
  /** Swallows a repeat of the key that was taken; true when it was one. */
  repeats(event: KeyboardEvent): boolean
} {
  let taken: string | null = null
  const use = (event: KeyboardEvent): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  return {
    take(event) {
      taken = event.key
      use(event)
    },
    repeats(event) {
      if (event.repeat && event.key === taken) {
        use(event)
        return true
      }
      taken = null
      return false
    },
  }
}

declare global {
  interface Window {
    ariDictation?: {
      capture(id: string): void
      insert(id: string, text: string): Promise<void>
      cancel(id: string): void
    }
  }
}

export function installDictationTarget(): void {
  const targets = new Map<string, DictationTarget>()
  const clear = (): void => {
    for (const target of targets.values()) target.cancel()
    targets.clear()
  }
  // Cancel locally too, in case the native Escape notification and insert IPC cross.
  // That Esc is used up here: it must not go on to stop a running turn.
  const cancelled = heldKey()
  window.addEventListener(
    'keydown',
    (event) => {
      if (cancelled.repeats(event)) return
      if (event.key !== 'Escape' || !targets.size) return
      cancelled.take(event)
      clear()
    },
    true,
  )
  window.ariDictation = {
    capture(id) {
      clear()
      targets.set(id, captureTextTarget(document.activeElement))
    },
    async insert(id, text) {
      const target = targets.get(id)
      targets.delete(id)
      if (!target) throw new Error('The dictation target is no longer available.')
      await target.insert(text)
    },
    cancel(id) {
      targets.get(id)?.cancel()
      targets.delete(id)
    },
  }
}
