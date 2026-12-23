import type { JournalEvent } from '@ari/contracts/events'
import { acknowledgement, spokenLine } from '@ari/contracts/aria-voice'

/** Work shorter than this needs no "I'm on it": the answer is about to come. */
export const ACKNOWLEDGE_AFTER_MS = 2500

/**
 * Decides what Aria says out loud in a voice turn. Only a current, idle, human
 * voice request may trigger automatic speech.
 *
 * She answers once. While she works she writes short passages between her
 * tools; those stay in the chat. When the work takes a while, the first of
 * them is said as an acknowledgement, so the user knows they were heard, and
 * then she is quiet until the answer. With `progress` on, every passage is
 * said as it ends. A final reply that carries its own spoken line is said as
 * soon as that line has arrived, without waiting for the written detail.
 */
export class VoiceTurn {
  private armed: { sessionId: string; text: string; at: number } | null = null
  private current: {
    sessionId: string
    turnId: string
    messageId?: string
    /** The passage being written. */
    text: string
    /** That passage has already been handed to the voice. */
    spoke: boolean
    /** Something was spoken this turn, so later passages queue behind it. */
    started: boolean
    /** Her acknowledgement, while it is waiting or after it has been said. */
    acknowledged?: ReturnType<typeof setTimeout>
  } | null = null
  constructor(
    /** `follow` queues the passage behind whatever is still being said this turn. */
    private readonly speak: (text: string, follow: boolean) => void,
    private readonly enabled: () => boolean,
    private readonly progress: () => boolean = () => false,
    private readonly now = Date.now,
  ) {}
  arm(sessionId: string, text: string): void {
    this.clear()
    this.armed = { sessionId, text, at: this.now() }
  }
  clear(): void {
    this.armed = null
    this.end()
  }
  private end(): void {
    clearTimeout(this.current?.acknowledged)
    this.current = null
  }
  private say(text: string): void {
    const current = this.current
    if (!current) return
    clearTimeout(current.acknowledged)
    this.speak(text, current.started)
    current.started = true
  }
  /** The passage in progress was not the answer: she goes on working. */
  private worked(): void {
    const current = this.current
    if (!current) return
    const text = current.spoke ? '' : current.text.trim()
    current.text = ''
    current.spoke = false
    if (!text) return
    if (this.progress()) this.say(text)
    else if (!current.acknowledged && !current.started) {
      const line = acknowledgement(text)
      if (!line) return
      current.acknowledged = setTimeout(() => {
        if (this.current === current && this.enabled()) this.say(line)
      }, ACKNOWLEDGE_AFTER_MS)
    }
  }
  observe(event: JournalEvent): void {
    if (!this.enabled()) {
      this.clear()
      return
    }
    if (event.type === 'user.message.added' && this.armed?.sessionId === event.sessionId) {
      const request = this.armed
      this.armed = null
      const text = event.message.parts
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('')
      if (
        this.now() - request.at < 30_000 &&
        text.trim() === request.text.trim() &&
        event.message.turnId &&
        (!event.message.origin || event.message.origin.kind === 'human')
      )
        this.current = {
          sessionId: event.sessionId,
          turnId: event.message.turnId,
          text: '',
          spoke: false,
          started: false,
        }
    }
    const current = this.current
    if (!current || current.sessionId !== event.sessionId) return
    if (event.type === 'assistant.parts.appended') {
      // A new message ends the passage before it.
      if (event.messageId !== current.messageId) {
        if (current.messageId !== undefined) this.worked()
        current.messageId = event.messageId
      }
      for (const part of event.parts) {
        if (part.type === 'text') current.text += part.text
        // Reaching for a tool ends the passage.
        else if (part.type === 'tool-call' || part.type === 'tool-result') this.worked()
      }
      if (!current.spoke && spokenLine(current.text)) {
        current.spoke = true
        this.say(current.text)
      }
    } else if (event.type === 'turn.settled' && event.turnId === current.turnId) {
      // An interrupted turn keeps what was already said and adds nothing.
      if (event.stopReason === 'completed' && !current.spoke && current.text.trim())
        this.say(current.text)
      this.end()
    }
  }
}
