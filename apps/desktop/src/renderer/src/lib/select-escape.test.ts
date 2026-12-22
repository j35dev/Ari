import { afterEach, expect, it, vi } from 'vitest'
import { installSelectEscape } from './select-escape'

afterEach(() => vi.restoreAllMocks())

it('keeps Escape from the page only while a dropdown is open', () => {
  let open = true
  vi.stubGlobal('CSS', { supports: () => true })
  const query = document.querySelector.bind(document)
  vi.spyOn(document, 'querySelector').mockImplementation((selector: string) =>
    selector === 'select:open' ? (open ? document.body : null) : query(selector),
  )
  const remove = installSelectEscape()
  const page = vi.fn()
  document.addEventListener('keydown', page)
  const press = (key: string): void => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  }
  press('Escape')
  expect(page).not.toHaveBeenCalled()
  press('ArrowDown')
  expect(page).toHaveBeenCalledTimes(1)
  open = false
  press('Escape')
  expect(page).toHaveBeenCalledTimes(2)
  remove()
  document.removeEventListener('keydown', page)
  vi.unstubAllGlobals()
})
