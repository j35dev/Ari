import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileDropTargetAt, noteFileDropUse, registerFileDropTarget } from './file-drop'

function pane(): { root: HTMLElement; composer: HTMLElement; transcript: HTMLElement } {
  const root = document.createElement('section')
  const transcript = document.createElement('p')
  const composer = document.createElement('div')
  root.append(transcript, composer)
  document.body.append(root)
  return { root, composer, transcript }
}

function dropOn(element: Element, files: File[]): Event {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files } })
  element.dispatchEvent(event)
  return event
}

describe('window file drops', () => {
  const cleanups: (() => void)[] = []
  beforeEach(() => {
    // jsdom lays nothing out; every element counts as on screen here.
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      new DOMRect(0, 0, 10, 10),
    ] as unknown as DOMRectList)
  })
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
    document.body.replaceChildren()
    vi.restoreAllMocks()
  })

  function target(element: HTMLElement) {
    const receive = vi.fn()
    const registered = { element: () => element, receive }
    cleanups.push(registerFileDropTarget(registered))
    return { registered, receive }
  }

  it('sends a drop to the composer in the same pane', () => {
    const left = pane()
    const right = pane()
    const a = target(left.composer)
    const b = target(right.composer)
    noteFileDropUse(b.registered)

    const file = new File(['x'], 'a.txt')
    const event = dropOn(left.transcript, [file])

    expect(event.defaultPrevented).toBe(true)
    expect(a.receive).toHaveBeenCalledWith([file])
    expect(b.receive).not.toHaveBeenCalled()
  })

  it('prefers the composer used last when the drop is equally near', () => {
    const left = pane()
    const right = pane()
    const a = target(left.composer)
    const b = target(right.composer)
    noteFileDropUse(a.registered)
    expect(fileDropTargetAt(document.body)).toBe(a.registered)
    noteFileDropUse(b.registered)
    expect(fileDropTargetAt(document.body)).toBe(b.registered)
  })

  it('leaves a drop another drop zone already handled', () => {
    const { composer, transcript } = pane()
    const { receive } = target(composer)
    transcript.addEventListener('drop', (event) => event.preventDefault())

    dropOn(transcript, [new File(['x'], 'a.txt')])

    expect(receive).not.toHaveBeenCalled()
  })

  it('skips composers that are not on screen', () => {
    const { composer, transcript } = pane()
    const { receive } = target(composer)
    vi.mocked(Element.prototype.getClientRects).mockReturnValue([] as unknown as DOMRectList)

    const event = dropOn(transcript, [new File(['x'], 'a.txt')])

    expect(event.defaultPrevented).toBe(false)
    expect(receive).not.toHaveBeenCalled()
  })
})
