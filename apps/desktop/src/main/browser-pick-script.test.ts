import { expect, it, vi } from 'vitest'
import { PICKER_SOURCE } from './browser-pick-script'

interface PickedPayload {
  url: string
  selector: string
  tag: string
  text: string
  role: string | null
  ariaLabel: string | null
  html: string
  x: number
  y: number
  width: number
  height: number
  id: string
  classes: string[]
  component: string | null
  ancestors: { tag: string; selector: string }[]
  styles: string
}

it('resolves the element under the pointer with its component context', async () => {
  document.body.innerHTML =
    '<main class="page"><div class="card" role="group" aria-label="Card"><button id="save" class="primary">Save</button></div></main>'
  const button = document.querySelector('button')!
  document.elementFromPoint = () => button
  if (typeof CSS === 'undefined' || typeof CSS.escape !== 'function') {
    vi.stubGlobal('CSS', {
      escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (character) => `\\${character}`),
    })
  }
  const picked = window.eval(PICKER_SOURCE) as Promise<PickedPayload>
  document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 4, clientY: 4 }))
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 4, clientY: 4 }))
  const payload = await picked
  expect(payload.tag).toBe('button')
  expect(payload.id).toBe('save')
  expect(payload.classes).toEqual(['primary'])
  expect(payload.html).toContain('Save')
  expect(payload.ancestors.map((ancestor) => ancestor.tag)).toEqual(['main', 'div'])
  expect(payload.styles).toContain('display:')
})

it('walks out to a parent component with ArrowUp and back with ArrowDown', async () => {
  document.body.innerHTML =
    '<main><section class="panel"><div class="row"><span>Value</span></div></section></main>'
  const span = document.querySelector('span')!
  document.elementFromPoint = () => span
  if (typeof CSS === 'undefined' || typeof CSS.escape !== 'function') {
    vi.stubGlobal('CSS', {
      escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (character) => `\\${character}`),
    })
  }
  const picked = window.eval(PICKER_SOURCE) as Promise<PickedPayload>
  document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 4, clientY: 4 }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 4, clientY: 4 }))
  const payload = await picked
  // span -> div.row -> section.panel -> back one step: div.row
  expect(payload.tag).toBe('div')
  expect(payload.classes).toEqual(['row'])
})

it('resolves null on Escape', async () => {
  document.body.innerHTML = '<div><p>text</p></div>'
  const picked = window.eval(PICKER_SOURCE) as Promise<PickedPayload | null>
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await expect(picked).resolves.toBeNull()
})
