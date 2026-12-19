import type { Server } from 'node:http'
import { join } from 'node:path'
import { createCoworkServer, type CoworkServer } from './server'
import { resolveSignup } from './signup'

/** The port a team server asks for first. */
export const COWORK_DEFAULT_PORT = 7420

/** Ports to try in order: the one wanted, the next few, then any the system gives. */
export function coworkPorts(preferred: number | null | undefined): number[] {
  const first = preferred && preferred > 0 && preferred < 65536 ? preferred : COWORK_DEFAULT_PORT
  const ports = [first]
  for (let port = COWORK_DEFAULT_PORT; port < COWORK_DEFAULT_PORT + 10; port++)
    if (!ports.includes(port)) ports.push(port)
  ports.push(0)
  return ports
}

function listenOn(http: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const failed = (error: Error) => {
      http.off('listening', listening)
      reject(error)
    }
    const listening = () => {
      http.off('error', failed)
      const address = http.address()
      resolve(typeof address === 'object' && address ? address.port : port)
    }
    http.once('error', failed)
    http.once('listening', listening)
    http.listen(port, host)
  })
}

/** Listens on the first port that is free; anything other than "taken" is a real failure. */
export async function listenFirstFree(http: Server, host: string, ports: number[]): Promise<number> {
  let last: unknown = null
  for (const port of ports) {
    try {
      return await listenOn(http, port, host)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error
      last = error
    }
  }
  throw last instanceof Error ? last : new Error('No port was free.')
}

export interface HostedCoworkServer {
  readonly server: CoworkServer
  readonly port: number
  readonly serverId: string
  /** Creating a team here needs it; the host's own Ari passes it for its owner. */
  readonly signupToken: string
  close(): Promise<void>
}

/**
 * A team server run by Ari on someone's own computer. It always needs a signup
 * token, so people who can reach it can join with an invite but cannot create
 * teams of their own on it.
 */
export async function startHostedCoworkServer(options: {
  dataDir: string
  ports: number[]
  host?: string
}): Promise<HostedCoworkServer> {
  const signup = resolveSignup(options.dataDir, {})
  const signupToken = signup.token ?? ''
  const server = createCoworkServer({
    database: join(options.dataDir, 'cowork.sqlite'),
    signupToken,
    // Visitors through a tunnel arrive from this computer; the tunnel says who they are.
    trustProxy: 'loopback',
  })
  try {
    const port = await listenFirstFree(server.http, options.host ?? '0.0.0.0', options.ports)
    return {
      server,
      port,
      serverId: server.store.serverId(),
      signupToken,
      close: () => server.close(),
    }
  } catch (error) {
    server.store.close()
    throw error
  }
}
