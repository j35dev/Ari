import {
  BOT_MEMORY_FACT_MAX,
  BOT_MEMORY_MAX_FACTS,
  botFactSchema,
  type BotFact,
} from '@ari/contracts/bots'
import { JsonListFile, shortId } from './bots'

/** One line, trimmed and bounded: a fact is a sentence, not a document. */
export function normalizeFact(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, BOT_MEMORY_FACT_MAX).trim()
}

/**
 * The durable facts one bot carries into every chat, in `memory.json`, oldest
 * first. The bot (through `ari bot remember`) and the user both edit the list.
 */
export class BotMemory {
  readonly #file: JsonListFile<BotFact>
  readonly #now: () => number

  constructor(path: string, now: () => number = Date.now) {
    this.#file = new JsonListFile(path, botFactSchema)
    this.#now = now
  }

  list(): Promise<BotFact[]> {
    return this.#file.read()
  }

  /**
   * Adds a fact. Saying the same thing twice keeps one copy, and a full memory
   * refuses rather than silently dropping an older fact the bot relies on.
   */
  async add(
    text: string,
    by: BotFact['by'],
  ): Promise<{ facts: BotFact[]; fact: BotFact; added: boolean }> {
    const value = normalizeFact(text)
    if (!value) throw new Error('A fact needs some text.')
    return this.#file.mutate<{ facts: BotFact[]; fact: BotFact; added: boolean }>((facts) => {
      const same = facts.find((fact) => fact.text.toLowerCase() === value.toLowerCase())
      if (same) return { items: facts, result: { facts, fact: same, added: false } }
      if (facts.length >= BOT_MEMORY_MAX_FACTS)
        throw new Error(
          `Memory is full (${String(BOT_MEMORY_MAX_FACTS)} facts). Forget one before adding another.`,
        )
      const fact = botFactSchema.parse({ id: shortId(4), text: value, at: this.#now(), by })
      const items = [...facts, fact]
      return { items, result: { facts: items, fact, added: true } }
    })
  }

  remove(factId: string): Promise<{ facts: BotFact[]; removed: boolean }> {
    return this.#file.mutate((facts) => {
      const items = facts.filter((fact) => fact.id !== factId)
      return { items, result: { facts: items, removed: items.length !== facts.length } }
    })
  }
}
