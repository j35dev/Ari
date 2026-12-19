import type { CoworkMember, CoworkRun } from '@ari/contracts/cowork'

/** Something a message can call on with `@`. */
export interface MentionTarget {
  id: string
  /** What is written into the message, after the `@`. */
  token: string
  label: string
  hint: string
  member: CoworkMember | null
  kind: 'person' | CoworkRun['kind']
}

export const LEAD_TOKEN = 'Aria'

/** Everyone and every agent a message can call on, the writer's own agents first. */
export function mentionTargets(members: readonly CoworkMember[], me: string): MentionTarget[] {
  const mine = members.find((member) => member.id === me) ?? null
  const agentOf = (member: CoworkMember): MentionTarget => ({
    id: `agent:${member.id}`,
    token: `${member.name}’s agent`,
    label: member.id === me ? 'Your agent' : `${member.name}’s agent`,
    hint: member.id === me ? 'Works on this computer' : `${member.name} allows it first`,
    member,
    kind: 'agent',
  })
  const others = members.filter((member) => member.id !== me)
  return [
    ...(mine ? [agentOf(mine)] : []),
    {
      id: 'lead',
      token: LEAD_TOKEN,
      label: 'Aria',
      hint: 'Leads: plans and splits work',
      member: null,
      kind: 'lead',
    },
    ...others.map((member): MentionTarget => ({
      id: `person:${member.id}`,
      token: member.name,
      label: member.name,
      hint: 'Notifies them',
      member,
      kind: 'person',
    })),
    ...others.map(agentOf),
  ]
}

const WORD = /[\p{L}\p{N}_]/u

/**
 * Who a message calls on, read from its text: what is written is what happens,
 * however it was typed. The longest name wins, so `@Ana Maria` is not `@Ana`.
 * `picked` settles names two people share.
 */
export function readMentions(
  text: string,
  members: readonly CoworkMember[],
  me: string,
  picked: ReadonlyMap<string, string> = new Map(),
): { mentions: string[]; ask: { ownerId: string; kind: CoworkRun['kind'] }[] } {
  const targets = mentionTargets(members, me).sort((a, b) => b.token.length - a.token.length)
  const normal = text.replace(/'/g, '’').toLowerCase()
  const found = new Map<string, MentionTarget>()
  for (let at = normal.indexOf('@'); at !== -1; at = normal.indexOf('@', at + 1)) {
    // `maya@acme.com` is an address, not a mention.
    if (at > 0 && WORD.test(normal[at - 1] ?? '')) continue
    const rest = normal.slice(at + 1)
    const matches = targets.filter((target) => {
      const token = target.token.replace(/'/g, '’').toLowerCase()
      return rest.startsWith(token) && !WORD.test(rest[token.length] ?? ' ')
    })
    const longest = matches.filter((target) => target.token.length === matches[0]?.token.length)
    const target =
      longest.find((entry) => picked.get(entry.token) === entry.id) ?? longest[0] ?? null
    if (target) found.set(target.id, target)
  }
  const mentions: string[] = []
  const ask: { ownerId: string; kind: CoworkRun['kind'] }[] = []
  for (const target of found.values()) {
    if (target.kind === 'lead') ask.push({ ownerId: me, kind: 'lead' })
    else if (target.member && target.kind === 'agent')
      ask.push({ ownerId: target.member.id, kind: 'agent' })
    else if (target.member) mentions.push(target.member.id)
  }
  return { mentions, ask }
}

/** The `@word` being typed at the caret, or null when there is none. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const start = text.lastIndexOf('@', caret - 1)
  if (start === -1 || (start > 0 && !/[\s(]/.test(text[start - 1] ?? ''))) return null
  const query = text.slice(start + 1, caret)
  return /\n/.test(query) || query.length > 60 || /\s\s/.test(query) ? null : { start, query }
}

export function matchTargets(targets: readonly MentionTarget[], query: string): MentionTarget[] {
  const wanted = query.trim().toLowerCase()
  if (!wanted) return [...targets]
  return targets.filter((target) =>
    [target.label, target.token].some((name) =>
      name
        .toLowerCase()
        .split(/\s+/)
        .some((_, index, words) => words.slice(index).join(' ').startsWith(wanted)),
    ),
  )
}
