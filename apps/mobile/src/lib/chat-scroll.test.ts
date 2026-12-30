// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatScroll } from './chat-scroll'

/** The room above and below the messages, and the height of the view on them. */
const PAD = 56
const VIEW = 600

/** jsdom lays nothing out: rows are stacked by their `data-h`, and the page scrolls like a browser's. */
function page(heights: number[]) {
  const view = document.createElement('div')
  const content = document.createElement('div')
  const list = document.createElement('ol')
  view.append(content)
  content.append(list)
  document.body.append(view)
  const row = (height: number): HTMLElement => {
    const element = document.createElement('li')
    element.dataset['h'] = String(height)
    return element
  }
  list.append(...heights.map(row))
  const margin = (): number => Number.parseFloat(content.style.marginTop || '0')
  const tall = (node: Element): number =>
    node instanceof HTMLElement && node.dataset['h'] !== undefined
      ? Number(node.dataset['h'])
      : Array.from(node.children, tall).reduce((sum, height) => sum + height, 0)
  let room = VIEW
  let at = 0
  const end = (): number => Math.max(0, PAD + margin() + tall(content) + PAD - room)
  const topOf = (node: Element): number => {
    if (node === content) return PAD + margin() - view.scrollTop
    let top = topOf(node.parentElement!)
    for (const before of node.parentElement!.children) {
      if (before === node) break
      top += tall(before)
    }
    return top
  }
  Object.defineProperties(view, {
    clientHeight: { get: () => room },
    scrollHeight: { get: () => end() + room },
    scrollTop: {
      get: () => (at = Math.min(at, end())),
      set: (top: number) => (at = Math.max(0, Math.min(top, end()))),
    },
  })
  const box = (node: Element) => () => new DOMRect(0, topOf(node), 300, tall(node))
  const measure = (): void => {
    for (const node of [content, ...content.querySelectorAll('*')])
      node.getBoundingClientRect = box(node)
  }
  view.getBoundingClientRect = () => new DOMRect(0, 0, 300, room)
  const glide = vi.fn()
  view.scrollTo = glide
  measure()

  const following = vi.fn()
  const chat = new ChatScroll({ scrolled: vi.fn(), placed: vi.fn(), following })
  chat.attach(view)
  chat.watch(content)
  return {
    view,
    content,
    list,
    chat,
    following,
    glide,
    row,
    /** Where a row is on the screen. */
    seen: (element: Element) => element.getBoundingClientRect().top,
    end,
    /** Something changed the page's layout. */
    change: (how: () => void) => {
      how()
      measure()
      chat.changed()
    },
    resize: (height: number) => {
      room = height
      chat.changed()
    },
    /** The browser moves the page, and says so. */
    move: (top: number) => {
      view.scrollTop = top
      view.dispatchEvent(new Event('scroll'))
    },
  }
}
const touch = (type: string, target: EventTarget, id = 1): void => {
  const event = new Event(type, { bubbles: true })
  const list = [{ identifier: id }]
  const up = type !== 'touchstart'
  Object.assign(event, { changedTouches: list, touches: up ? [] : list })
  Object.assign(event, { targetTouches: up ? [] : list })
  target.dispatchEvent(event)
}
const rest = (): void => void vi.advanceTimersByTime(200)

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('following the newest words', () => {
  it('opens at the end and stays there while a reply grows and the keyboard comes and goes', () => {
    const { view, list, change, resize, end } = page([500, 500, 500])
    expect(view.scrollTop).toBe(end())
    change(() => (list.lastElementChild as HTMLElement).setAttribute('data-h', '900'))
    expect(view.scrollTop).toBe(end())
    resize(300)
    expect(view.scrollTop).toBe(end())
    resize(VIEW)
    expect(view.scrollTop).toBe(end())
  })

  it('never moves the page under a finger, however little it has moved', () => {
    const { view, list, change, move, end } = page([500, 500, 500])
    const live = list.lastElementChild as HTMLElement
    touch('touchstart', live)
    const start = view.scrollTop
    change(() => (live.dataset['h'] = '600'))
    expect(view.scrollTop).toBe(start)
    for (let step = 1; step <= 10; step++) {
      move(start - step * 4)
      change(() => (live.dataset['h'] = String(600 + step * 40)))
      expect(view.scrollTop).toBe(start - step * 4)
    }
    touch('touchend', live)
    // It flies on after the finger lifts.
    move(start - 60)
    change(() => (live.dataset['h'] = '1100'))
    expect(view.scrollTop).toBe(start - 60)
    rest()
    change(() => (live.dataset['h'] = '1200'))
    expect(view.scrollTop).toBe(start - 60)
    expect(end()).toBeGreaterThan(start)
  })

  it('opens at the end for a finger that was there before the chat, then leaves it be', () => {
    const { view, list, change, move, row, end } = page([])
    touch('touchstart', view)
    change(() => list.append(row(900), row(900)))
    const opened = view.scrollTop
    expect(opened).toBe(end())
    expect(opened).toBeGreaterThan(0)
    change(() => list.append(row(300)))
    expect(view.scrollTop).toBe(opened)
    move(opened - 40)
    change(() => list.append(row(300)))
    touch('touchend', view)
    rest()
    expect(view.scrollTop).toBe(opened - 40)
  })

  it('takes up following again when a finger lifts without having scrolled up', () => {
    const { view, list, change, chat, end } = page([500, 500, 500])
    const live = list.lastElementChild as HTMLElement
    touch('touchstart', live)
    change(() => (live.dataset['h'] = '700'))
    expect(chat.following).toBe(false)
    touch('touchend', live)
    rest()
    expect(chat.following).toBe(true)
    expect(view.scrollTop).toBe(end())
  })

  it('hears the finger lift when the words under it were redrawn meanwhile', () => {
    const { view, list, change, row, end } = page([500, 500, 500])
    const old = list.lastElementChild!
    touch('touchstart', old)
    change(() => old.replaceWith(row(800)))
    touch('touchend', old)
    rest()
    expect(view.scrollTop).toBe(end())
  })

  it('lets go for a move up that no finger made, but not for a page that got shorter', () => {
    const { view, list, change, move, following, end } = page([500, 500, 500])
    const live = list.lastElementChild as HTMLElement
    // The tail folds, and the browser pulls the page up with it.
    live.dataset['h'] = '300'
    move(view.scrollTop)
    expect(following).not.toHaveBeenCalled()
    change(() => (live.dataset['h'] = '700'))
    expect(view.scrollTop).toBe(end())
    move(end() - 200)
    expect(following).toHaveBeenLastCalledWith(false)
  })

  it('resumes only at the end, not merely near it', () => {
    const { view, list, change, move, end, following } = page([500, 500, 500])
    const live = list.lastElementChild as HTMLElement
    move(end() - 400)
    rest()
    move(end() - 60)
    rest()
    const near = view.scrollTop
    change(() => (live.dataset['h'] = '600'))
    expect(view.scrollTop).toBe(near)
    expect(following).toHaveBeenLastCalledWith(false)
    move(end())
    rest()
    expect(following).toHaveBeenLastCalledWith(true)
    change(() => (live.dataset['h'] = '900'))
    expect(view.scrollTop).toBe(end())
  })

  it('goes back to the end when asked, uninterrupted by words arriving on the way', () => {
    const { view, list, change, move, end, chat, following, glide } = page([500, 500, 500])
    move(100)
    rest()
    chat.toLatest()
    expect(following).toHaveBeenLastCalledWith(true)
    expect(glide).toHaveBeenCalledWith({ top: view.scrollHeight, behavior: 'smooth' })
    move(300)
    change(() => ((list.lastElementChild as HTMLElement).dataset['h'] = '800'))
    expect(view.scrollTop).toBe(300)
    rest()
    expect(view.scrollTop).toBe(end())
  })
})

describe('reading further up', () => {
  it('keeps the words in place when something above them grows, shrinks or is added', () => {
    const { list, change, move, row, seen } = page([500, 500, 500, 500])
    const [first, , third] = list.children as unknown as HTMLElement[]
    move(900)
    rest()
    const before = seen(third!)
    change(() => (first!.dataset['h'] = '740'))
    expect(seen(third!)).toBe(before)
    change(() => (first!.dataset['h'] = '420'))
    expect(seen(third!)).toBe(before)
    change(() => list.prepend(row(300), row(300)))
    expect(seen(third!)).toBe(before)
  })

  it('keeps them in place inside one long reply, where a row above them grows', () => {
    const { list, change, move, row, seen } = page([400])
    const reply = document.createElement('li')
    const [steps, words, more] = [row(200), row(900), row(900)]
    change(() => {
      reply.append(steps, words, more)
      list.append(reply)
    })
    move(900)
    rest()
    const before = seen(words)
    change(() => (steps.dataset['h'] = '320'))
    expect(seen(words)).toBe(before)
  })

  it('takes growth above back without scrolling while a finger is down', () => {
    const { view, content, list, change, move, seen } = page([500, 500, 500, 500])
    const [first, , third] = list.children as unknown as HTMLElement[]
    move(900)
    rest()
    touch('touchstart', third!)
    move(880)
    const before = seen(third!)
    change(() => (first!.dataset['h'] = '740'))
    expect(seen(third!)).toBe(before)
    expect(view.scrollTop).toBe(880)
    touch('touchend', third!)
    move(860)
    expect(seen(third!)).toBe(before + 20)
    rest()
    expect(seen(third!)).toBe(before + 20)
    expect(content.style.marginTop).toBe('')
    expect(view.scrollTop).toBe(860 + 240)
  })

  it('notices growth above even when a scroll is reported before it', () => {
    const { list, change, move, seen } = page([500, 500, 500, 500])
    const [first, , third] = list.children as unknown as HTMLElement[]
    move(900)
    rest()
    touch('touchstart', third!)
    move(880)
    const before = seen(third!)
    first!.dataset['h'] = '740'
    move(860)
    change(() => undefined)
    expect(seen(third!)).toBe(before + 20)
  })

  it('keeps the words under a picture that finishes loading while the edge of the view cuts it', () => {
    const { list, change, move, row, seen } = page([400])
    const reply = document.createElement('li')
    const [picture, words] = [row(180), row(900)]
    picture.className = 'chat-picture-wait'
    change(() => {
      reply.append(picture, words)
      list.append(reply, row(900))
    })
    move(556)
    rest()
    expect(seen(picture)).toBeLessThan(0)
    const before = seen(words)
    change(() => (picture.dataset['h'] = '352'))
    expect(seen(words)).toBe(before)
  })

  it('stays on the first message, not the button above it, when an older page arrives', () => {
    const { content, list, change, move, row, seen } = page([500, 500, 500])
    const button = row(40)
    change(() => content.prepend(button))
    const first = list.firstElementChild!
    move(0)
    rest()
    const before = seen(first)
    change(() => list.prepend(row(300), row(300)))
    expect(seen(first)).toBe(before)
  })

  it('keeps a message in place when the time over it goes', () => {
    const { list, change, move, row, seen } = page([])
    const message = document.createElement('li')
    const time = document.createElement('time')
    time.dataset['h'] = '28'
    const words = row(900)
    change(() => {
      message.append(time, words)
      list.append(message, row(900))
    })
    move(0)
    rest()
    const before = seen(words)
    change(() => {
      time.remove()
      list.prepend(row(300))
    })
    expect(seen(words)).toBe(before)
  })

  it('keeps its distance from the end when an older page redraws the message at the top', () => {
    const { list, change, move, row, seen } = page([500, 500, 500])
    move(100)
    rest()
    const next = list.children[1]!
    const before = seen(next)
    change(() => list.firstElementChild!.replaceWith(row(300), row(900)))
    expect(seen(next)).toBe(before)
  })
})
