/** This close to the end is the end. */
const END_PX = 8
/** Rounding moves a scroller this much by itself. */
const ROUNDING_PX = 2
/** No scroll for this long after a finger lifts: the page has come to rest. */
const REST_MS = 150

/** The message at the top of the view and what is at the top within it, by distance from the chat's top. */
interface Place {
  marks: { element: Element; top: number }[]
  height: number
}

/**
 * Where a chat is scrolled. It either follows the newest words, or stays on
 * what the user is reading whatever loads or grows around it.
 *
 * While a finger is on the chat, and until the page rests afterwards, this
 * never scrolls: that fights the finger, and on iOS it stops the page dead.
 * What grew above by then is taken back with a margin, and turned into scroll
 * position once at rest. The browser's own anchoring stays off (`overflow-anchor`
 * on the view): not every Safari has it, and two of them would correct twice.
 */
export class ChatScroll {
  /** Whether new words are being followed, rather than something further up read. */
  #following = true
  #view: HTMLElement | null = null
  #content: HTMLElement | null = null
  readonly #fingers = new Set<number>()
  #rest: ReturnType<typeof setTimeout> | null = null
  #place: Place | null = null
  /** Height added above the view that the margin is hiding. */
  #held = 0
  /** As of the last look, to tell a user's move from the page's own. */
  #top = 0
  #tail = Infinity

  constructor(
    private readonly on: {
      /** The page moved under a finger, or by itself. */
      scrolled: (view: HTMLElement) => void
      /** This moved the page. */
      placed: (view: HTMLElement) => void
      following: (following: boolean) => void
    },
  ) {}

  /** Nobody is reading further up, or about to. */
  get following(): boolean {
    return this.#following && !this.#inHand
  }

  /** Someone has hold of the page, or it is still moving from when they did. */
  get #inHand(): boolean {
    return this.#fingers.size > 0 || this.#rest !== null
  }

  attach(view: HTMLElement): () => void {
    this.#view = view
    this.#top = view.scrollTop
    this.#tail = Infinity
    const passive = { passive: true }
    view.addEventListener('scroll', this.#onScroll, passive)
    view.addEventListener('touchstart', this.#onTouchStart, passive)
    view.addEventListener('wheel', this.#untilRest, passive)
    view.addEventListener('keydown', this.#untilRest)
    return () => {
      view.removeEventListener('scroll', this.#onScroll)
      view.removeEventListener('touchstart', this.#onTouchStart)
      view.removeEventListener('wheel', this.#untilRest)
      view.removeEventListener('keydown', this.#untilRest)
      this.#fingers.clear()
      this.#stopWaiting()
      this.#view = null
    }
  }

  watch(content: HTMLElement): () => void {
    this.#content = content
    this.#held = 0
    this.#place = null
    this.changed()
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.changed())
    observer?.observe(content)
    if (this.#view !== null) observer?.observe(this.#view)
    return () => {
      observer?.disconnect()
      this.#content = null
    }
  }

  /** The chat or the room for it changed size: a streamed reply, a picture, the keyboard. */
  changed(): void {
    const view = this.#view
    if (view === null) return
    this.#tail = Math.min(this.#tail, tailOf(view))
    // A finger can be there before the chat is. It holds nothing yet, so the chat still opens at its end.
    const opening = this.#following && !this.#place?.marks.length
    if (this.following || opening) {
      this.#place = null
      this.#scrollTo(view, view.scrollHeight)
    }
    if (!this.following) this.#keepPlace(view)
  }

  /** Back to the newest words, at the user's request. */
  toLatest(): void {
    const view = this.#view
    if (view === null) return
    this.#release(view)
    this.#follow(true)
    // The way down is a move of its own, which words arriving meanwhile must not cut short.
    this.#untilRest()
    view.scrollTo({ top: view.scrollHeight, behavior: 'smooth' })
  }

  #onTouchStart = (event: TouchEvent): void => {
    const down = new Set(Array.from(event.touches, (touch) => touch.identifier))
    for (const finger of this.#fingers) if (!down.has(finger)) this.#fingers.delete(finger)
    for (const touch of event.changedTouches) this.#fingers.add(touch.identifier)
    // A touch ends at the element it began on. A reply being written may redraw
    // that away, and then nothing around it hears.
    event.target?.addEventListener('touchend', this.#onTouchEnd)
    event.target?.addEventListener('touchcancel', this.#onTouchEnd)
    if (this.#view !== null) this.#keepPlace(this.#view)
  }

  #onTouchEnd = (event: Event): void => {
    const { changedTouches, targetTouches } = event as TouchEvent
    for (const touch of changedTouches) this.#fingers.delete(touch.identifier)
    if (targetTouches.length === 0) {
      event.currentTarget?.removeEventListener('touchend', this.#onTouchEnd)
      event.currentTarget?.removeEventListener('touchcancel', this.#onTouchEnd)
    }
    if (this.#view !== null) this.#untilRest()
  }

  #onScroll = (): void => {
    const view = this.#view
    if (view === null) return
    if (this.#look(view)) this.#untilRest()
    this.on.scrolled(view)
  }

  /** Reads where the page is now; true when it went there by something other than this. */
  #look(view: HTMLElement): boolean {
    const top = view.scrollTop
    const tail = tailOf(view)
    // This runs a frame late: judge by where the end was, not by where new words put it since.
    // A page that got shorter also moves up, but never above its own end.
    const end = Math.min(this.#tail, tail)
    const before = this.#top
    this.#top = top
    this.#tail = tail
    if (top === before) return false
    if (top < before && top < end - ROUNDING_PX) this.#follow(false)
    else if (top > before && top >= end - END_PX) this.#follow(true)
    this.#keepPlace(view)
    return !this.#following || top < end - ROUNDING_PX
  }

  #untilRest = (): void => {
    if (this.#rest === null && this.#view !== null) this.#keepPlace(this.#view)
    this.#stopWaiting()
    this.#rest = setTimeout(this.#settle, REST_MS)
  }

  #stopWaiting(): void {
    if (this.#rest !== null) clearTimeout(this.#rest)
    this.#rest = null
  }

  #settle = (): void => {
    this.#rest = null
    const view = this.#view
    if (view === null || this.#fingers.size > 0) return
    // On a busy phone the page can still be moving, with the news of it on its way.
    if (view.scrollTop !== this.#top) {
      this.#look(view)
      this.#untilRest()
      return
    }
    this.#release(view)
    // At the end already, where no finger can scroll any further down to say so.
    if (view.scrollTop >= tailOf(view) - ROUNDING_PX) this.#follow(true)
    this.changed()
  }

  /** Turns the margin into scroll position; nothing moves on screen. */
  #release(view: HTMLElement): void {
    this.#stopWaiting()
    if (this.#held === 0) return
    const top = view.scrollTop + this.#held
    this.#hold(0)
    this.#scrollTo(view, top)
  }

  #hold(height: number): void {
    this.#held = height
    if (this.#content !== null) this.#content.style.marginTop = height === 0 ? '' : `${-height}px`
  }

  /** Takes back what grew above since the place was noted, then notes it anew. */
  #keepPlace(view: HTMLElement): void {
    const content = this.#content
    if (content === null) return
    const moved = this.#place === null ? 0 : movedBy(this.#place, content)
    if (Math.abs(moved) >= 0.5) {
      if (this.#inHand) this.#hold(this.#held + moved)
      else this.#scrollTo(view, view.scrollTop + moved)
    }
    this.#place = placeIn(content, view.getBoundingClientRect().top)
  }

  #scrollTo(view: HTMLElement, top: number): void {
    view.scrollTop = top
    this.#top = view.scrollTop
    this.#tail = tailOf(view)
    this.on.placed(view)
  }

  #follow(following: boolean): void {
    if (this.#following === following) return
    this.#following = following
    this.on.following(following)
  }
}

const tailOf = (view: HTMLElement): number => view.scrollHeight - view.clientHeight

/** Not its final size yet. */
const LOADING = '.chat-picture-wait, .ari-viz-pending'

function placeIn(content: HTMLElement, edge: number): Place {
  const box = content.getBoundingClientRect()
  // Not the buttons above the messages, which stay at the top when an older page arrives below them.
  const messages = content.querySelector('ol')
  const marks: Place['marks'] = []
  if (messages !== null && !mark(messages, edge, marks, true)) mark(messages, edge, marks, false)
  for (const each of marks) each.top -= box.top
  return { marks, height: box.height }
}

/**
 * Goes in from the message at the top of the view to the first thing in it wholly below the edge.
 * A picture that is cut by the edge and still loading grows at its foot, so it is what
 * follows it that must stay, unless nothing does.
 */
function mark(within: Element, edge: number, marks: Place['marks'], pastLoading: boolean): boolean {
  const message = marks.length === 0
  for (const child of within.children) {
    // The time over a message goes once an older one arrives before it; the message itself stays.
    if (child.tagName === 'TIME') continue
    const { top, bottom, height } = child.getBoundingClientRect()
    if (height === 0 || bottom <= edge) continue
    const cut = top < edge
    if (pastLoading && cut && child.matches(LOADING)) continue
    marks.push({ element: child, top })
    // A button is one thing; what moves inside it is only its icon.
    const found =
      (message || cut) && child.tagName !== 'BUTTON' && mark(child, edge, marks, pastLoading)
    if (found || !pastLoading || !cut || child.querySelector(LOADING) === null) return true
    marks.pop()
  }
  return false
}

function movedBy({ marks, height }: Place, content: HTMLElement): number {
  if (marks.length === 0) return 0
  const now = content.getBoundingClientRect()
  for (const { element, top } of marks.toReversed()) {
    if (!content.contains(element)) continue
    const box = element.getBoundingClientRect()
    if (box.height > 0) return box.top - now.top - top
  }
  // An older page joined the message at the top and redrew it: the rest is still below.
  return now.height - height
}
