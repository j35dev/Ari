import type { SecretBox } from '@ari/ari-core/endpoints'

/** A user's own Cloudflare tunnel, as it is written down. */
export interface SavedNamedTunnel {
  address: string
  token: string | null
  /** Whether the token is encrypted with the system's key store. */
  sealed: boolean
}

/** Keeps a new token sealed where the system can; without one, the saved token stays. */
export function saveNamedTunnel(
  address: string,
  token: string | undefined,
  saved: SavedNamedTunnel | null,
  box: SecretBox | null,
): SavedNamedTunnel {
  const next = token?.trim()
  return next
    ? { address, token: box ? box.encrypt(next) : next, sealed: box !== null }
    : { address, token: saved?.token ?? null, sealed: saved?.sealed ?? false }
}

export function namedTunnelToken(
  saved: SavedNamedTunnel | null,
  box: () => SecretBox | null,
): string | null {
  if (!saved?.token) return null
  return saved.sealed ? (box()?.decrypt(saved.token) ?? null) : saved.token
}
