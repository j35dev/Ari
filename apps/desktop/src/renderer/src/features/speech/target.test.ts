import { afterEach, expect, it, vi } from 'vitest'
import { registerOverlay } from '@ari/ui/overlay-registry'
import {
  captureTextTarget,
  detachTextTarget,
  followEdit,
  installDictationTarget,
  keyBelongsToDictation,
} from './target'

afterEach(() => document.body.replaceChildren())
function input(): HTMLTextAreaElement {
  const field = document.createElement('textarea')
  document.body.append(field)
  field.value = 'before OLD after'
  field.focus()
  field.setSelectionRange(7, 10)
  return field
}
it('inserts at the captured selection without replacing surrounding text or sending', async () => {
  const field = input()
  await captureTextTarget(field).insert('new')
  expect(field.value).toBe('before new after')
  expect(field.selectionStart).toBe(10)
})
it.each(['disabled', 'readonly', 'session', 'removed', 'cancel'])(
  'rejects a stale %s target',
  async (change) => {
    const field = input()
    const target = captureTextTarget(field)
    if (change === 'disabled') field.disabled = true
    if (change === 'readonly') field.readOnly = true
    if (change === 'session') field.dataset.dictationSession = 'another'
    if (change === 'removed') field.remove()
    if (change === 'cancel') target.cancel()
    const before = field.value
    await expect(target.insert('new')).rejects.toThrow('target changed')
    expect(field.value).toBe(before)
  },
)
it('keeps its target when the whole window loses focus', async () => {
  const field = input()
  let lost = false
  const target = captureTextTarget(field, () => {
    lost = true
  })
  // A window blur leaves the field the active element.
  field.dispatchEvent(new FocusEvent('blur'))
  window.dispatchEvent(new FocusEvent('blur'))
  expect(lost).toBe(false)
  await target.insert('new')
  expect(field.value).toBe('before new after')
})
it('lands in its own field while another one has the focus, and leaves the focus there', async () => {
  const field = input()
  const target = captureTextTarget(field)
  const other = input()
  other.value = 'elsewhere'
  other.focus()
  await target.insert('new')
  expect(field.value).toBe('before new after')
  expect(other.value).toBe('elsewhere')
  expect(document.activeElement).toBe(other)
})
it('follows edits to the draft and keeps the caret where the person put it', async () => {
  const field = input()
  const target = captureTextTarget(field)
  for (const edited of ['well before OLD after', 'well before OLD after!']) {
    field.value = edited
    field.dispatchEvent(new Event('input'))
  }
  field.setSelectionRange(22, 22)
  expect(target.range!()).toEqual({ start: 12, end: 15 })
  await target.insert('newer')
  expect(field.value).toBe('well before newer after!')
  expect(field.selectionStart).toBe(24)
})
it.each([
  ['typing at the place', 'one two', 'one more two', 4, 9],
  ['typing at the end', 'one', 'one two', 3, 7],
  ['an edit before it', 'one two', 'two', 4, 0],
  ['an edit after it', 'one two', 'one twenty', 3, 3],
  ['a cleared draft', 'one two', '', 5, 0],
])('keeps its place through %s', (_name, before, after, at, expected) => {
  expect(followEdit(before, after, { start: at, end: at }).start).toBe(expected)
})
it('does not speak over what was typed in place of the selection', () => {
  const range = { start: 4, end: 7 }
  expect(followEdit('one OLD two', 'one new two', range)).toEqual({ start: 7, end: 7 })
  expect(followEdit('one OLD two', 'one OL two', range)).toEqual({ start: 4, end: 6 })
})
it('leaves Enter and Esc to the field, control or menu they were pressed in', () => {
  const field = input()
  const target = captureTextTarget(field)
  const other = input()
  const row = document.body.appendChild(document.createElement('button'))
  const text = document.body.appendChild(document.createElement('p'))
  const ours = (key: string, at: EventTarget): boolean => {
    let result = false
    const listen = (event: Event): void => {
      result = keyBelongsToDictation(event as KeyboardEvent, target, null)
    }
    window.addEventListener('keydown', listen, { capture: true, once: true })
    at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    return result
  }
  for (const key of ['Enter', 'Escape']) {
    expect(ours(key, field)).toBe(true)
    expect(ours(key, document.body)).toBe(true)
    expect(ours(key, text)).toBe(true)
    expect(ours(key, other)).toBe(false)
  }
  // Enter presses the button; Esc would only pass through it and stop the turn.
  expect(ours('Enter', row)).toBe(false)
  expect(ours('Escape', row)).toBe(true)
  const menu = document.body.appendChild(document.createElement('div'))
  menu.setAttribute('role', 'menu')
  const close = registerOverlay(menu)
  expect(ours('Escape', document.body)).toBe(false)
  close()
  expect(ours('Escape', document.body)).toBe(true)
})
it('rejects a detached composer even if its textarea is still mounted and focused', async () => {
  const field = input()
  const target = captureTextTarget(field)
  detachTextTarget(field)
  await expect(target.insert('old speech')).rejects.toThrow('target changed')
  expect(field.value).toBe('before OLD after')
  await captureTextTarget(field).insert('fresh speech')
  expect(field.value).toBe('before fresh speech after')
})
it('treats whitespace and cancellation as no insertion', async () => {
  const field = input()
  await captureTextTarget(field).insert('   ')
  expect(field.value).toBe('before OLD after')
})
it('rejects passwords, disabled inputs and non-text controls', () => {
  const field = document.createElement('input')
  document.body.append(field)
  field.type = 'password'
  expect(() => captureTextTarget(field)).toThrow('unavailable')
  expect(() => captureTextTarget(document.body)).toThrow('Focus a text field')
})
it('rejects a field that became a password input after capture', async () => {
  const field = document.createElement('input')
  document.body.append(field)
  field.value = 'draft'
  field.focus()
  field.setSelectionRange(1, 1)
  const target = captureTextTarget(field)
  field.type = 'password'
  await expect(target.insert('dictated')).rejects.toThrow('target changed')
  expect(field.value).toBe('draft')
})

it('appends repeated utterances with one space and moves the caret past the inserted text', async () => {
  const field = input()
  field.value = 'First sentence.'
  field.setSelectionRange(field.value.length, field.value.length)
  await captureTextTarget(field).insert('Second sentence.')
  await captureTextTarget(field).insert('Third sentence.')
  expect(field.value).toBe('First sentence. Second sentence. Third sentence.')
  expect(field.selectionStart).toBe(field.value.length)
})

it('keeps neighboring draft text when replacing an inline selection with multiline speech', async () => {
  const field = input()
  field.value = 'prefixOLDsuffix'
  field.setSelectionRange(6, 9)
  const text = 'Please check:\n1. Logs.\n2. Tests.'
  await captureTextTarget(field).insert(text)
  expect(field.value).toBe('prefix ' + text + ' suffix')
  expect(field.selectionStart).toBe(6 + text.length + 2)
})

it('inserts a standalone paragraph command, then continues repeated speech on the new paragraph', async () => {
  const field = input()
  field.value = 'First sentence.'
  field.setSelectionRange(field.value.length, field.value.length)
  await captureTextTarget(field).insert('\n\n')
  await captureTextTarget(field).insert('Second sentence.')
  expect(field.value).toBe('First sentence.\n\nSecond sentence.')
})

it('uses up the Esc that cancels a shortcut dictation, held down or not, and no other', () => {
  installDictationTarget()
  const field = input()
  const seen = vi.fn()
  field.addEventListener('keydown', seen)
  const press = (repeat = false): boolean =>
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, repeat }),
    )
  window.ariDictation!.capture('one')
  expect(press()).toBe(false)
  expect(press(true)).toBe(false)
  expect(seen).not.toHaveBeenCalled()
  expect(press()).toBe(true)
  expect(seen).toHaveBeenCalledOnce()
})
