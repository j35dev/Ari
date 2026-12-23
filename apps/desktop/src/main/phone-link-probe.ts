import { Resolver, lookup } from 'node:dns/promises'
import { request } from 'node:https'

/**
 * Whether a public address reaches this computer from the internet, asked the
 * way a phone would ask.
 *
 * This computer's own resolver cannot answer that. With Tailscale it maps the
 * name to a private address that works here and nowhere else, and it remembers
 * that a new name did not exist a moment ago. So the name is looked up at
 * public resolvers and the request goes to the address they give.
 */
export type LinkProbe = (origin: string) => Promise<'up' | 'down' | 'unknown'>

const PUBLIC_RESOLVERS = ['1.1.1.1', '8.8.8.8']
const LOOKUP_MS = 4_000
/** The first request to a new Tailscale name also waits for its certificate. */
const REQUEST_MS = 20_000
const MAX_ANSWER = 64 * 1024

/** Addresses only this computer or its private network can open. */
function isPrivate(address: string): boolean {
  const [a = 0, b = 0] = address.split('.').map(Number)
  return (
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

/** The name's public address, or why there is none to try. */
async function publicAddress(hostname: string): Promise<string> {
  let missing = false
  for (const server of PUBLIC_RESOLVERS) {
    const resolver = new Resolver({ timeout: LOOKUP_MS, tries: 1 })
    resolver.setServers([server])
    try {
      const address = (await resolver.resolve4(hostname)).find((entry) => !isPrivate(entry))
      if (address !== undefined) return address
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code === 'ENOTFOUND' || code === 'ENODATA') missing = true
    }
  }
  if (missing) return 'missing'
  // Some networks answer DNS only from their own server.
  const system = await lookup(hostname, { family: 4 }).catch(() => null)
  return system === null || isPrivate(system.address) ? 'unknown' : system.address
}

export const probeLink: LinkProbe = async (origin) => {
  const url = new URL('/api/identity', origin)
  const address = await publicAddress(url.hostname)
  if (address === 'missing') return 'down'
  if (address === 'unknown') return 'unknown'
  return new Promise((resolve) => {
    const call = request(
      {
        host: address,
        port: url.port === '' ? 443 : Number(url.port),
        servername: url.hostname,
        path: url.pathname,
        headers: { host: url.host, accept: 'application/json' },
        timeout: REQUEST_MS,
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          body += chunk
          if (body.length > MAX_ANSWER) call.destroy()
        })
        response.on('error', () => resolve('down'))
        response.on('end', () => {
          try {
            const answer = JSON.parse(body) as {
              ok?: unknown
              result?: { protocolVersion?: unknown }
            }
            resolve(
              answer.ok === true && answer.result?.protocolVersion !== undefined ? 'up' : 'down',
            )
          } catch {
            resolve('down')
          }
        })
      },
    )
    call.on('timeout', () => call.destroy())
    call.on('error', () => resolve('down'))
    call.on('close', () => resolve('down'))
    call.end()
  })
}
