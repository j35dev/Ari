import { isAbsolute } from 'node:path'

export interface HostLaunch {
  port: number
  profile: string
}

/** Written by `ari host serve`; an ordinary launch carries none of these. */
export const HOST_PORT_SWITCH = '--ari-host-port='
export const HOST_PROFILE_SWITCH = '--ari-host-profile='

/** The host launch this process was asked for, or null for the desktop app. */
export function parseHostLaunch(
  argv: readonly string[],
  platform: NodeJS.Platform = process.platform,
): HostLaunch | null {
  const value = (name: string): string | undefined =>
    argv.find((item) => item.startsWith(name))?.slice(name.length)
  const port = value(HOST_PORT_SWITCH)
  const profile = value(HOST_PROFILE_SWITCH)
  if (port === undefined && profile === undefined) return null
  if (platform !== 'linux') throw new Error('Ari hosts without a screen on Linux only.')
  if (port === undefined || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65_535)
    throw new Error('The host port is invalid.')
  if (profile === undefined || !isAbsolute(profile))
    throw new Error('The host profile must be an absolute folder.')
  return { port: Number(port), profile }
}
