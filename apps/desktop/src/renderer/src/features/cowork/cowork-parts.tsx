import { useEffect, useState, type CSSProperties } from 'react'
import { Bot } from 'lucide-react'
import type { CoworkMember, CoworkPresence, CoworkSnapshot } from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { PersonAvatar, initial } from '../profile/PersonAvatar'
import { coworkState } from './cowork-store'
import { kindFromGroup } from '../composer/agent-mark'
import { ProviderLogo } from '../composer/provider-logo'

export { PERSON_COLOURS as MEMBER_COLOURS } from '../profile/PersonAvatar'
export { initial }

export const FIELD =
  'h-8 w-full rounded-md border border-border bg-surface-1 px-2.5 text-[13px] text-fg transition-colors placeholder:text-fg-subtle hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:opacity-50'
export const LABEL = 'text-[12.5px] font-medium text-fg-muted'

/** Teammates' pictures by hash; a hash names one picture, whichever team it came from. */
const pictures = new Map<string, string | null>()
const loading = new Map<string, Promise<void>>()
const waiting = new Set<() => void>()

function loadPicture(teamId: string, memberId: string, sha256: string): void {
  if (pictures.has(sha256) || loading.has(sha256)) return
  loading.set(
    sha256,
    rpc
      .invoke('cowork.member.picture', { teamId, memberId, sha256 })
      .then((picture) => {
        pictures.set(
          sha256,
          picture ? `data:${picture.mimeType};base64,${picture.dataBase64}` : null,
        )
      })
      .catch(() => {
        pictures.set(sha256, null)
      })
      .finally(() => {
        loading.delete(sha256)
        for (const wake of waiting) wake()
      }),
  )
}

/** A member's picture, fetched once and checked by main; null while loading or when they have none. */
export function useMemberPicture(
  member: Partial<Pick<CoworkMember, 'id' | 'picture'>>,
  teamId?: string,
): string | null {
  const team = teamId ?? coworkState().activeTeamId
  const sha = member.picture ?? null
  const [, rerender] = useState(0)
  useEffect(() => {
    if (!sha || !team || !member.id || pictures.has(sha)) return
    const wake = () => rerender((n) => n + 1)
    waiting.add(wake)
    loadPicture(team, member.id, sha)
    return () => {
      waiting.delete(wake)
    }
  }, [sha, team, member.id])
  return sha ? (pictures.get(sha) ?? null) : null
}

export function MemberAvatar({
  member,
  teamId,
  size = 22,
  online,
  className,
  style,
}: {
  member: Pick<CoworkMember, 'name' | 'color'> & Partial<Pick<CoworkMember, 'id' | 'picture'>>
  /** The team the member is in; the open team when left out. */
  teamId?: string
  size?: number
  /** Draws a presence dot; omitted when presence does not matter here. */
  online?: boolean
  className?: string
  style?: CSSProperties
}) {
  const picture = useMemberPicture(member, teamId)
  return (
    <PersonAvatar
      name={member.name}
      colour={member.color}
      picture={picture}
      size={size}
      {...(online !== undefined ? { online } : {})}
      {...(className ? { className } : {})}
      {...(style ? { style } : {})}
    />
  )
}

/** An agent: the mark, with its owner’s face on the corner. */
export function AgentMark({
  owner,
  agent,
  size = 28,
}: {
  owner: CoworkMember | undefined
  /** The provider's name, once an agent has spoken or started; a plain robot until then. */
  agent?: string | undefined
  size?: number
}) {
  const glyph = Math.round(size * 0.52)
  return (
    <span
      aria-hidden
      className="relative inline-grid shrink-0 place-items-center rounded-lg border border-border-strong bg-surface-1 text-fg-muted"
      style={{ width: size, height: size }}
    >
      {agent ? (
        <ProviderLogo kind={kindFromGroup(agent)} size={glyph} />
      ) : (
        <Bot size={glyph} strokeWidth={1.6} />
      )}
      {owner ? (
        <span className="absolute -bottom-[3px] -right-[3px] flex">
          <MemberAvatar
            member={owner}
            size={Math.round(size * 0.46)}
            className="ring-[1.5px] ring-bg"
          />
        </span>
      ) : null}
    </span>
  )
}

/** Overlapping avatars, newest presence first; `+n` past the limit. */
export function AvatarStack({
  members,
  size = 18,
  limit = 4,
}: {
  members: readonly CoworkMember[]
  size?: number
  limit?: number
}) {
  const shown = members.slice(0, limit)
  const rest = members.length - shown.length
  return (
    <span className="flex items-center">
      {shown.map((member, index) => (
        <MemberAvatar
          key={member.id}
          member={member}
          size={size}
          className="ring-2 ring-bg"
          // Earlier faces sit on top and only an edge is tucked under, so every initial reads.
          style={{
            zIndex: shown.length - index,
            marginLeft: index > 0 ? -Math.round(size / 7) : 0,
          }}
        />
      ))}
      {rest > 0 ? <span className="ml-1 text-[11.5px] text-fg-subtle">+{rest}</span> : null}
    </span>
  )
}

/** The team's square mark: its first letter on the accent. */
export function TeamTile({ name, size = 20 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-grid shrink-0 place-items-center rounded-md bg-accent font-bold text-fg-on-accent"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.52) }}
    >
      {initial(name)}
    </span>
  )
}

export function memberById(snapshot: CoworkSnapshot, memberId: string): CoworkMember | undefined {
  return snapshot.members.find((member) => member.id === memberId)
}

export function onlineIds(presence: readonly CoworkPresence[]): Set<string> {
  return new Set(presence.map((entry) => entry.memberId))
}

/** Short relative time: `now`, `5m`, `3h`, `2d`, then a date. */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return 'now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${String(minutes)}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${String(hours)}h`
  const days = Math.round(hours / 24)
  if (days < 7) return `${String(days)}d`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function clock(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** `Maya`, `Maya and Jay`, `Maya, Jay and Dev`. */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`
}
