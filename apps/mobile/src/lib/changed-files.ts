import type { Message } from '@ari/contracts/message'
import { pathTail } from '@ari/ui/tool-labels'
import { describedCall } from './activity'

/** Read once per message object; a streamed update brings a new one. */
const read = new WeakMap<Message, readonly string[]>()

/** The files a message's edits went through on, in the order they were first touched. */
export function changedFiles(message: Message): readonly string[] {
  const known = read.get(message)
  if (known !== undefined) return known
  const refused = new Set(
    message.parts.flatMap((part) =>
      part.type === 'tool-result' && part.isError ? [part.callId] : [],
    ),
  )
  const files = new Set<string>()
  for (const part of message.parts) {
    if (part.type !== 'tool-call' || refused.has(part.callId)) continue
    const { kind, target } = describedCall(part)
    if (kind === 'edit' && target !== '') files.add(target)
  }
  const list = [...files]
  read.set(message, list)
  return list
}

/** "SessionScreen.tsx and 2 more", or null when nothing was changed. */
export function changedLine(files: readonly string[]): string | null {
  const [first] = files
  if (first === undefined) return null
  return files.length === 1 ? pathTail(first) : `${pathTail(first)} and ${files.length - 1} more`
}
