/**
 * `@Name` mentions in a team's chat. The main process reads them to decide
 * who answers; the chat reads them to colour the names. One reader, so the
 * two can never disagree about what counts as a mention.
 */
export interface MentionBot {
  id: string
  name: string
}

const WORD = '[\\p{L}\\p{N}_]'

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Where `@Name` mentions of the given bots sit in a text, in reading order. */
export function mentionSpans(
  text: string,
  bots: readonly MentionBot[],
): { start: number; end: number; botId: string }[] {
  const spans: { start: number; end: number; botId: string }[] = []
  // Longer names claim their text first, so "@Scout 2" is not read as "@Scout".
  const byLength = [...bots].sort((a, b) => b.name.length - a.name.length)
  for (const bot of byLength) {
    const name = bot.name.trim()
    if (!name) continue
    // Spaces inside a name are optional, like `findBotByName`; an address such
    // as "me@scout.dev" is not a mention, and neither is "@Scouting".
    const pattern = new RegExp(
      `(?<!${WORD}|@)@${name.split(/\s+/).map(escapeRegExp).join('\\s*')}(?!${WORD})`,
      'giu',
    )
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length
      if (spans.some((span) => start < span.end && end > span.start)) continue
      spans.push({ start, end, botId: bot.id })
    }
  }
  return spans.sort((a, b) => a.start - b.start)
}

/** The bots a text addresses, each once, in the order they are first named. */
export function parseMentions(text: string, bots: readonly MentionBot[]): string[] {
  return [...new Set(mentionSpans(text, bots).map((span) => span.botId))]
}
