import { isIP } from 'node:net'
import { normalizeCoworkServer, parseCoworkInviteLink } from '@ari/contracts/cowork'

function ipv4(host: string): number[] | null {
  if (isIP(host) !== 4) return null
  return host.split('.').map(Number)
}

/** Addresses that stay on this computer or the local network, where plain http is acceptable. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  const v4 = ipv4(host)
  if (v4) {
    const [a = -1, b = -1] = v4
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      // Carrier-grade NAT, where Tailscale and similar VPNs hand out addresses.
      (a === 100 && b >= 64 && b <= 127)
    )
  }
  if (isIP(host) !== 6) return false
  if (host === '::1') return true
  // Unique local (fc00::/7) and link-local (fe80::/10).
  return /^f[cd][0-9a-f]{0,2}:/.test(host) || /^fe[89ab][0-9a-f]?:/.test(host)
}

/**
 * A team server address Ari is willing to send a member's pass to: https
 * anywhere, plain http only on this computer or the local network.
 */
export function secureCoworkServer(input: string): string {
  let server: string
  try {
    server = normalizeCoworkServer(input)
  } catch {
    throw new Error('That is not a team server address. It starts with https://')
  }
  const url = new URL(server)
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) {
    throw new Error(
      'Ari only uses http:// on your own network. Over the internet, a team server needs an https:// address.',
    )
  }
  return server
}

/** A team server address, or an invite link to one, as the address it names. */
export function coworkServerOf(input: string): string {
  return secureCoworkServer(parseCoworkInviteLink(input)?.server ?? input)
}
