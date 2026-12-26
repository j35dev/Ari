import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithoutStdio,
} from 'node:child_process'
import { statSync } from 'node:fs'
import { connect, type ClientHttp2Session } from 'node:http2'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { Duplex } from 'node:stream'
import { RemoteError } from '@ari/remote-client'
import {
  parseSshAddress,
  REMOTE_BRIDGE,
  REMOTE_PAIR,
  sshArguments,
  type SshAddress,
} from './ssh-address'

/** Printed by `ari host bridge` once everything after it is the tunnel. */
const BRIDGE_READY = 'ari-bridge 1'
const START_TIMEOUT_MS = 45_000
const STREAM_TIMEOUT_MS = 15_000
const MAX_OUTPUT_BYTES = 64 * 1024
const MAX_STDERR_BYTES = 8 * 1024
const WINDOW_BYTES = 4 * 1024 * 1024

/**
 * The system OpenSSH client, by absolute path: Windows would otherwise try the
 * current folder first.
 */
export function findSsh(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile: (path: string) => boolean = (path) => {
    try {
      return statSync(path).isFile()
    } catch {
      return false
    }
  },
): string | null {
  const name = platform === 'win32' ? 'ssh.exe' : 'ssh'
  const system = env['SystemRoot'] ?? env['SYSTEMROOT']
  const folders = [
    ...(platform === 'win32'
      ? system
        ? [join(system, 'System32', 'OpenSSH')]
        : []
      : ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']),
    ...(env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((folder) => isAbsolute(folder)),
  ]
  return folders.map((folder) => join(folder, name)).find(isFile) ?? null
}

const unreachable = (message: string): RemoteError => new RemoteError('unreachable', message)

/**
 * Names what went wrong. SSH's own words stay here: they can hold user names,
 * paths and whatever a ProxyCommand prints, so they are neither shown nor logged.
 */
export function sshFailure(
  address: SshAddress,
  exit: { code: number | null; stdout: string; stderr: string },
): RemoteError {
  const target = address.origin.slice('ssh://'.length)
  // A login shell can print before the command, so the answer is a line, not the whole output.
  for (const line of exit.stdout.split('\n').reverse()) {
    let code: unknown
    try {
      code = (JSON.parse(line) as { error?: { code?: unknown } } | null)?.error?.code
    } catch {
      continue
    }
    if (code === 'host_not_running')
      return unreachable(
        `Ari is installed on ${target}, but its host is not running. Start the host there, then try again.`,
      )
    if (code === 'gateway_unavailable')
      return unreachable(`The Ari host on ${target} is not ready yet. Try again in a moment.`)
    if (code === 'invalid_request')
      return unreachable(`Ari on ${target} is too old for SSH. Update it there, then try again.`)
    if (code !== undefined) return unreachable(`The Ari host on ${target} refused the request.`)
  }
  if (exit.code === 255) {
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(exit.stderr))
      return unreachable(
        `The SSH host key of ${target} has changed, so SSH refused to connect. Check why before you accept the new key.`,
      )
    if (/Host key verification failed/i.test(exit.stderr))
      return unreachable(
        `SSH does not know the host key of ${target} yet. Connect once with “ssh ${target}” in a terminal to check and accept it.`,
      )
    if (/Permission denied|Too many authentication failures/i.test(exit.stderr))
      return unreachable(
        `SSH was refused by ${target}. Check that “ssh ${target}” signs in without asking for a password.`,
      )
    return unreachable(
      `SSH could not connect to ${target}. Check that “ssh ${target}” works in a terminal.`,
    )
  }
  if (exit.code === 126 || exit.code === 127 || /Cannot find module/i.test(exit.stderr))
    return unreachable(`Ari is not installed on ${target}. Install the Ari .deb there first.`)
  return unreachable(`The SSH connection to ${target} ended before Ari answered.`)
}

export interface SshTunnelDeps {
  ssh?: () => string | null
  startTimeoutMs?: number
  /** Test seam: a stand-in process that receives the same arguments. */
  spawn?: (
    file: string,
    args: string[],
    options: SpawnOptionsWithoutStdio,
  ) => ChildProcessWithoutNullStreams
}

interface Tunnel {
  child: ChildProcessWithoutNullStreams
  session: ClientHttp2Session
}

/**
 * One SSH process per computer, carrying any number of connections to that
 * host's gateway over its stdin and stdout. Nothing listens on this computer,
 * so no other program or user here can reach the host through it.
 */
export class SshTunnels {
  readonly #deps: SshTunnelDeps
  readonly #open = new Map<string, Promise<Tunnel>>()
  readonly #children = new Map<ChildProcessWithoutNullStreams, string>()
  #disposed = false

  constructor(deps: SshTunnelDeps = {}) {
    this.#deps = deps
  }

  /** Opens the tunnel, or joins the one already there. A lost one is opened again. */
  async open(origin: string): Promise<void> {
    await this.#tunnel(origin)
  }

  /** A fresh connection to the gateway at the other end. */
  async connect(origin: string): Promise<Duplex> {
    const { session } = await this.#tunnel(origin)
    return await new Promise<Duplex>((resolve, reject) => {
      const stream = session.request({ ':method': 'CONNECT', ':authority': 'gateway' })
      const fail = (): void => {
        clearTimeout(timer)
        stream.destroy()
        reject(unreachable('The Ari host stopped answering over SSH. Reconnect to try again.'))
      }
      const timer = setTimeout(fail, STREAM_TIMEOUT_MS)
      stream.once('error', fail)
      stream.once('close', fail)
      stream.once('response', (headers) => {
        if (headers[':status'] !== 200) return fail()
        clearTimeout(timer)
        stream.off('close', fail)
        stream.off('error', fail)
        // The request that takes this stream adds its own listener a tick later.
        stream.on('error', () => undefined)
        resolve(stream)
      })
    })
  }

  /** Runs `ari host pair` there, so the user never handles an invitation. */
  async invite(origin: string): Promise<string> {
    const address = parseSshAddress(origin)
    const child = this.#spawn(address, REMOTE_PAIR)
    child.stdin.end()
    const exit = await this.#finished(address, child)
    for (const line of exit.stdout.split('\n').reverse()) {
      try {
        const reply = JSON.parse(line) as { ok?: unknown; result?: { invitationId?: unknown } }
        const id = reply.result?.invitationId
        if (reply.ok === true && typeof id === 'string' && /^inv_[\w-]{1,196}$/.test(id)) return id
      } catch {
        /* Not the answer: a login shell can print its own lines. */
      }
    }
    throw sshFailure(address, exit)
  }

  release(origin: string): void {
    this.#open.delete(origin)
    for (const [child, owner] of this.#children) if (owner === origin) child.kill()
  }

  dispose(): void {
    this.#disposed = true
    this.#open.clear()
    for (const child of this.#children.keys()) child.kill()
  }

  #tunnel(origin: string): Promise<Tunnel> {
    const existing = this.#open.get(origin)
    if (existing !== undefined) return existing
    const opening = this.#start(origin)
    this.#open.set(origin, opening)
    const forget = (): void => {
      if (this.#open.get(origin) === opening) this.#open.delete(origin)
    }
    opening.then(({ session }) => {
      if (session.destroyed) forget()
      else session.once('close', forget)
    }, forget)
    return opening
  }

  async #start(origin: string): Promise<Tunnel> {
    const address = parseSshAddress(origin)
    const child = this.#spawn(address, REMOTE_BRIDGE)
    await this.#bridgeReady(address, child)
    // Node takes a pair of its own streams here; its types only name the web ones.
    const wire = Duplex.from({ readable: child.stdout, writable: child.stdin } as never)
    wire.on('error', () => undefined)
    const session = connect('http://gateway', {
      createConnection: () => wire,
      settings: { initialWindowSize: WINDOW_BYTES, enablePush: false },
    })
    session.on('error', () => undefined)
    session.once('connect', () => session.setLocalWindowSize(WINDOW_BYTES))
    session.once('close', () => child.kill())
    // Ending the wire closes the session. Destroying the session here instead makes
    // Node write to a stream that is already ending, which it treats as fatal.
    child.once('close', () => wire.destroy())
    if (child.exitCode !== null || child.signalCode !== null) wire.destroy()
    return { child, session }
  }

  #spawn(address: SshAddress, command: string): ChildProcessWithoutNullStreams {
    if (this.#disposed) throw unreachable('Ari is closing.')
    const program = (this.#deps.ssh ?? findSsh)()
    if (program === null)
      throw unreachable(
        'No SSH client was found on this computer. Install OpenSSH, then try again.',
      )
    const child = (this.#deps.spawn ?? spawn)(program, sshArguments(address, command), {
      cwd: homedir(),
      shell: false,
      stdio: 'pipe',
      windowsHide: true,
    })
    this.#children.set(child, address.origin)
    child.once('close', () => this.#children.delete(child))
    child.once('error', () => this.#children.delete(child))
    child.stdin.on('error', () => undefined)
    return child
  }

  /** Reads until the process ends. */
  #finished(
    address: SshAddress,
    child: ChildProcessWithoutNullStreams,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const output = { stdout: '', stderr: '' }
      const timer = setTimeout(() => {
        child.kill()
        reject(timedOut(address))
      }, this.#deps.startTimeoutMs ?? START_TIMEOUT_MS)
      child.stdout.on('data', (chunk: Buffer) => {
        output.stdout = (output.stdout + chunk.toString('utf8')).slice(-MAX_OUTPUT_BYTES)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        output.stderr = (output.stderr + chunk.toString('utf8')).slice(-MAX_STDERR_BYTES)
      })
      child.once('error', () => {
        clearTimeout(timer)
        reject(unreachable('The SSH client on this computer could not be started.'))
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        resolve({ code, ...output })
      })
    })
  }

  /** Skips what a login shell prints, up to the line that starts the bridge. */
  #bridgeReady(address: SshAddress, child: ChildProcessWithoutNullStreams): Promise<void> {
    return new Promise((resolve, reject) => {
      let seen = Buffer.alloc(0)
      let stderr = ''
      const settle = (error?: Error): void => {
        clearTimeout(timer)
        child.stdout.off('data', read)
        child.off('close', closed)
        child.off('error', failed)
        if (error === undefined) return resolve()
        child.kill()
        reject(error)
      }
      const read = (chunk: Buffer): void => {
        seen = Buffer.concat([seen, chunk])
        const marker = `${BRIDGE_READY}\n`
        const at = seen.indexOf(marker)
        if (at !== -1 && (at === 0 || seen[at - 1] === 10)) {
          child.stdout.pause()
          settle()
          const rest = seen.subarray(at + marker.length)
          if (rest.length > 0) child.stdout.unshift(rest)
        } else if (seen.length > MAX_OUTPUT_BYTES)
          settle(unreachable(`The SSH connection to ${address.host} did not reach Ari.`))
      }
      const closed = (code: number | null): void =>
        settle(sshFailure(address, { code, stdout: seen.toString('utf8'), stderr }))
      const failed = (): void =>
        settle(unreachable('The SSH client on this computer could not be started.'))
      const timer = setTimeout(
        () => settle(timedOut(address)),
        this.#deps.startTimeoutMs ?? START_TIMEOUT_MS,
      )
      // Read for as long as the process lives, so a full pipe never stops it.
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-MAX_STDERR_BYTES)
      })
      child.stdout.on('data', read)
      child.once('close', closed)
      child.once('error', failed)
    })
  }
}

function timedOut(address: SshAddress): RemoteError {
  return unreachable(
    `SSH to ${address.origin.slice('ssh://'.length)} did not answer in time. Check that the host is running.`,
  )
}
