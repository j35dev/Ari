/**
 * A quote reply travels as plain markdown: the quoted reply as a blockquote,
 * a blank line, then the user's own message. That keeps it readable to every
 * agent, while the composer and the user's bubble show it as a reply card.
 */

/** Joins a blockquote and the message written under it. */
export function withReplyQuote(quote: string, message: string): string {
  return `${quote}\n\n${message}`
}

/** Strips the `> ` marks off a blockquote, leaving the quoted text. */
export function unquote(quoted: string): string {
  return quoted
    .split('\n')
    .map((line) => line.replace(/^> ?/, ''))
    .join('\n')
}

/**
 * Splits a message that opens with a blockquote and a blank line into the
 * quoted text and the message under it. Null for anything else, including a
 * quote with nothing written beneath.
 */
export function splitReplyQuote(text: string): { quote: string; body: string } | null {
  const match = /^((?:>[^\n]*\n)*>[^\n]*)\n\n([\s\S]*\S[\s\S]*)$/.exec(text)
  if (!match) return null
  return { quote: unquote(match[1]!), body: match[2]! }
}
