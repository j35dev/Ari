import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BotView,
  MarketplaceEntry,
  MarketplaceItem,
  McpServer,
  SecretField,
} from '@ari/contracts/bots'
import { rpc } from '../../../lib/rpc'

export function errorText(reason: unknown, fallback = 'That did not work. Try again.'): string {
  return reason instanceof Error && reason.message ? reason.message : fallback
}

export type ServerState = 'connected' | 'needs-setup' | 'off'

/** True while a required secret has no stored value. */
export function missingSecrets(server: Pick<McpServer, 'secrets' | 'secretsSet'>): SecretField[] {
  return server.secrets.filter(
    (field) => field.optional !== true && !server.secretsSet.includes(field.key),
  )
}

/** What a server's row says: waiting on a key beats off, since that is what to fix first. */
export function serverState(server: McpServer): ServerState {
  if (missingSecrets(server).length > 0) return 'needs-setup'
  return server.enabled ? 'connected' : 'off'
}

export const SERVER_STATE_LABEL: Record<ServerState, string> = {
  connected: 'Connected',
  'needs-setup': 'Needs setup',
  off: 'Off',
}

export const CATEGORY_LABEL: Record<MarketplaceEntry['category'], string> = {
  life: 'Life',
  social: 'Social',
  meetings: 'Meetings',
  productivity: 'Productivity',
  comms: 'Comms',
  writing: 'Writing',
  web: 'Web',
  work: 'Work',
  code: 'Code',
  data: 'Data',
  design: 'Design',
  ops: 'Ops',
}

export const SIGN_IN_LABEL: Record<NonNullable<MarketplaceEntry['signIn']>, string> = {
  none: 'No sign-in needed.',
  secret: 'Needs a key or token, stored encrypted on this machine.',
  oauth: 'Signs in through your browser the first time a bot uses it.',
  browser: 'Signs in inside the bot’s own browser — no API keys needed.',
}

/** Whether this machine has done anything with an entry. */
export function isInstalled(item: MarketplaceItem): boolean {
  if (item.entry.kind === 'connector') return item.serverId !== null
  if (item.entry.kind === 'blueprint') return false
  return item.botIds === null || item.botIds.length > 0
}

/** Which bots something applies to: every bot, or the ones picked. */
export type BotScope = { all: true } | { all: false; ids: string[] }

export function scopeOf(botIds: string[] | null): BotScope {
  return botIds === null ? { all: true } : { all: false, ids: botIds }
}

export function scopeIds(scope: BotScope): string[] | null {
  return scope.all ? null : scope.ids
}

export interface MarketplaceData {
  items: MarketplaceItem[]
  servers: McpServer[]
  bots: BotView[]
}

/**
 * Everything the marketplace shows, read together when it opens and again
 * after each change. A failed read keeps what was last shown and reports why.
 */
export function useMarketplaceData(active: boolean): {
  data: MarketplaceData | null
  error: string | null
  reload: () => Promise<void>
} {
  const [data, setData] = useState<MarketplaceData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const request = useRef(0)

  const reload = useCallback(async (): Promise<void> => {
    const mine = ++request.current
    const [items, servers, bots] = await Promise.allSettled([
      rpc.invoke('marketplace.list'),
      rpc.invoke('mcp.servers.list'),
      rpc.invoke('bots.list'),
    ])
    if (mine !== request.current) return
    if (items.status === 'rejected') {
      setError(errorText(items.reason, 'The marketplace is unavailable.'))
      return
    }
    setError(null)
    setData({
      items: items.value,
      servers: servers.status === 'fulfilled' ? servers.value : [],
      // The picker can still offer "All bots" when the roster cannot be read.
      bots: bots.status === 'fulfilled' ? bots.value : [],
    })
  }, [])

  useEffect(() => {
    if (!active) return
    void reload()
    return () => {
      request.current++
    }
  }, [active, reload])

  return { data, error, reload }
}

/** A starting point for a skill the user writes by hand. */
export const SKILL_TEMPLATE = `---
name: my-skill
description: Use when ...
---

# My skill

What to do, step by step.
`

/** `KEY=value` or `Name: value` lines into a record; lines without a separator are ignored. */
export function parsePairs(text: string, separator: '=' | ':'): Record<string, string> {
  const pairs: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const at = line.indexOf(separator)
    if (at <= 0) continue
    const key = line.slice(0, at).trim()
    if (key) pairs[key] = line.slice(at + 1).trim()
  }
  return pairs
}
