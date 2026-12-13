import { describe, expect, it } from 'vitest'
import {
  elementChipLabel,
  formatElementContext,
  formatElementContexts,
  isPickedElement,
  type PickedElement,
} from './browser-element'

const button: PickedElement = {
  url: 'http://localhost:5173/',
  selector: 'button.primary',
  tag: 'button',
  text: 'Save changes',
  role: 'button',
  ariaLabel: null,
  html: '<button class="primary">Save changes</button>',
  x: 10,
  y: 20,
  width: 80,
  height: 32,
}

describe('formatElementContext', () => {
  it('names the page, selector, and text so the agent can find the node', () => {
    const block = formatElementContext(button)
    expect(block).toContain('http://localhost:5173/')
    expect(block).toContain('button.primary')
    expect(block).toContain('Save changes')
    expect(formatElementContexts([button])).toContain('<element_context>')
  })

  it('passes the component DOM, ancestor path and styles for frontend work', () => {
    const block = formatElementContext({
      ...button,
      id: 'save',
      classes: ['primary', 'rounded'],
      component: 'SaveButton',
      ancestors: [
        { tag: 'main', selector: 'main' },
        { tag: 'form', selector: 'form.settings' },
      ],
      styles: 'display: flex; gap: 8px',
    })
    expect(block).toContain('- tag: button#save.primary.rounded')
    expect(block).toContain('- component: SaveButton')
    expect(block).toContain('- path: main > form.settings')
    expect(block).toContain('- styles: display: flex; gap: 8px')
    expect(block).toContain('<button class="primary">Save changes</button>')
  })

  it('labels chips from visible text', () => {
    expect(elementChipLabel(button)).toBe('Save changes')
    expect(isPickedElement(button)).toBe(true)
    expect(isPickedElement({ tag: 'div' })).toBe(false)
  })
})
