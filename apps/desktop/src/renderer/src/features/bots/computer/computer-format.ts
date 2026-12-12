import {
  BOT_COMPUTER_IDLE_PAUSE_MS,
  type BotComputerState,
  type ComputerSource,
} from '@ari/contracts/bot-computer'

export type ComputerLight = 'on' | 'starting' | 'paused' | 'off' | 'error'

export const SOURCE_LABEL: Record<ComputerSource, string> = {
  local: 'Own browser',
  cloud: 'Cloud desktop',
}

/** A page address without the noise: host and path, no scheme or `www.`. */
export function shortUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return url
    const path = parsed.pathname === '/' ? '' : parsed.pathname
    return `${parsed.host.replace(/^www\./, '')}${path}`
  } catch {
    return url
  }
}

export function lightOf(state: BotComputerState, source: ComputerSource): ComputerLight {
  if (source === 'local')
    return state.local.open && state.local.url !== 'about:blank' ? 'on' : 'off'
  switch (state.cloud.status) {
    case 'running':
      return 'on'
    case 'starting':
      return 'starting'
    case 'paused':
      return 'paused'
    case 'error':
      return 'error'
    default:
      return 'off'
  }
}

/** One line under the preview, e.g. "Cloud desktop · running · pauses in 9 min". */
export function statusLine(state: BotComputerState, source: ComputerSource, now: number): string {
  const label = SOURCE_LABEL[source]
  if (source === 'local') {
    const url = state.local.url
    if (!state.local.open || url === null || url === 'about:blank') return `${label} · nothing open`
    return `${label} · ${shortUrl(url)}`
  }
  const { cloud } = state
  switch (cloud.status) {
    case 'running': {
      if (cloud.lastUsedAt === null) return `${label} · running`
      const minutes = Math.max(
        1,
        Math.ceil((cloud.lastUsedAt + BOT_COMPUTER_IDLE_PAUSE_MS - now) / 60_000),
      )
      return `${label} · running · pauses in ${String(minutes)} min`
    }
    case 'starting':
      return `${label} · starting…`
    case 'paused':
      return `${label} · paused`
    case 'error':
      return `${label} · ${cloud.error ?? 'something went wrong'}`
    default:
      return `${label} · off`
  }
}
