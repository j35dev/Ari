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
  REMOTE_SCRIPT,
  sshArguments,
  sshCommand,
  type SshAddress,
} from './ssh-address'

/** Printed by `ari host bridge` once everything after it is the tunnel. */
const BRIDGE_READY = 'ari-bridge 1'
const START_TIMEOUT_MS = 45_000
const STREAM_TIMEOUT_MS = 15_000
/** A paused computer leaves its tunnel open and silent, so it is asked before it is used. */
const PING_TIMEOUT_MS = 3000
/** An answer this recent is as good as a new one. */
const HEARD_MS = 5000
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

/** Waiting can fix `no_answer` and `not_ready`; a person has to fix the others. */
export type SshReason =
  'host_not_running' | 'sign_in' | 'host_key' | 'no_answer' | 'not_ready' | 'other'

/** An SSH failure, with what a person can do about it. */
export class SshError extends RemoteError {
  constructor(
    readonly reason: SshReason,
    message: string,
    /** What to run in a terminal on this computer. */
    readonly command: string | null = null,
  ) {
    super('unreachable', message)
  }
}

const unreachable = (message: string): SshError => new SshError('other', message)

/**
 * Names what went wrong. SSH's own words stay here: they can hold user names,
 * paths and whatever a ProxyCommand prints, so they are neither shown nor logged.
 */
export function sshFailure(
  address: SshAddress,
  exit: { code: number | null; stdout: string; stderr: string },
): SshError {
  const target = address.origin.slice('ssh://'.length)
  const command = sshCommand(address)
  // A login shell can print before the command, so the answer is a line, not the whole output.
  for (const line of exit.stdout.split('\n').reverse()) {
    let code: unknown
    try {
      code = (JSON.parse(line) as { error?: { code?: unknown } } | null)?.error?.code
    } catch {
      continue
    }
    if (code === 'host_not_running')
      return new SshError(
        'host_not_running',
        `Ari is installed on ${target}, but its host is not running. Press Reconnect to start it.`,
      )
    if (code === 'gateway_unavailable')
      return new SshError(
        'not_ready',
        `The Ari host on ${target} is not ready yet. Try again in a moment.`,
      )
    if (code === 'invalid_request')
      return unreachable(
        `Ari on ${target} is too old for SSH. Add it again in Settings, Machines to update it.`,
      )
    if (code !== undefined) return unreachable(`The Ari host on ${target} refused the request.`)
  }
  if (exit.code === 255) {
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(exit.stderr))
      return new SshError(
        'host_key',
        `The SSH host key of ${target} has changed, so SSH refused to connect. Check why before you accept the new key.`,
      )
    if (/Host key verification failed/i.test(exit.stderr))
      return new SshError(
        'host_key',
        `SSH does not know the host key of ${target} yet. Connect once with “${command}” in a terminal to check and accept it.`,
        command,
      )
    if (/Permission denied|Too many authentication failures/i.test(exit.stderr))
      return new SshError(
        'sign_in',
        `SSH was refused by ${target}, or it asks for a password. Set up an SSH key, so that “${command}” signs in without a question.`,
        command,
      )
    // A name server that is away for now is not a typing mistake.
    if (/Could not resolve hostname(?!.*(temporary failure|try again))/i.test(exit.stderr))
      return new SshError(
        'other',
        `SSH does not know the name of ${target}. Check its spelling, and your SSH config.`,
      )
    return new SshError(
      'no_answer',
      `SSH could not connect to ${target}. Check that “${command}” works in a terminal.`,
      command,
    )
  }
  if (/error while loading shared libraries/i.test(exit.stderr))
    return unreachable(
      `Ari cannot start on ${target}, because system libraries are missing. Add it again in Settings, Machines to see which.`,
    )
  if (exit.code === 126 || exit.code === 127 || /Cannot find module/i.test(exit.stderr))
    return unreachable(
      `Ari is not installed on ${target}. Add it again in Settings, Machines to install it.`,
    )
  return new SshError('not_ready', `The SSH connection to ${target} ended before Ari answered.`)
}

export interface SshTunnelDeps {
  ssh?: () => string | null
  startTimeoutMs?: number
  pingTimeoutMs?: number
  heardMs?: number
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
  /** When the other end last answered. */
  heardAt: number
  ping?: Promise<boolean>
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

  /** Opens the tunnel, or joins the one already there. The only way an SSH process starts. */
  async open(origin: string): Promise<void> {
    await this.#tunnel(origin)
  }

  /**
   * Whether the other end still answers. A tunnel that does not is closed.
   * `patience` is for one that carries a request: closing it loses the answer.
   */
  async alive(origin: string, patience = 1): Promise<boolean> {
    const opening = this.#open.get(origin)
    const tunnel = await opening?.catch(() => undefined)
    if (tunnel === undefined || tunnel.session.destroyed) return false
    if (Date.now() - tunnel.heardAt < (this.#deps.heardMs ?? HEARD_MS)) return true
    tunnel.ping ??= answers(
      tunnel,
      (this.#deps.pingTimeoutMs ?? PING_TIMEOUT_MS) * patience,
    ).finally(() => (tunnel.ping = undefined))
    if (await tunnel.ping) {
      tunnel.heardAt = Date.now()
      return true
    }
    if (this.#open.get(origin) === opening) this.#open.delete(origin)
    tunnel.child.kill()
    return false
  }

  /**
   * A fresh connection to the gateway at the other end. It never opens a lost
   * tunnel again: polls and event streams come through here too, and an SSH
   * connection wakes a computer that is asleep.
   */
  async connect(origin: string): Promise<Duplex> {
    const opening = this.#open.get(origin)
    if (opening === undefined)
      throw unreachable('The SSH connection to this computer has ended. Reconnect to continue.')
    const tunnel = await opening
    const { session } = tunnel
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
        tunnel.heardAt = Date.now()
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

  /**
   * Runs a shell script there from standard input, and reports each line it
   * prints. Resolves with the exit, whatever it was, unless SSH itself failed.
   */
  async run(
    origin: string,
    script: string,
    options: { onLine?: (line: string) => void; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const address = parseSshAddress(origin)
    const child = this.#spawn(address, REMOTE_SCRIPT)
    let partial = ''
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = (partial + chunk.toString('utf8')).split('\n')
      partial = lines.pop()!.slice(-MAX_OUTPUT_BYTES)
      for (const line of lines) options.onLine?.(line)
    })
    const stop = (): void => void child.kill()
    options.signal?.addEventListener('abort', stop)
    child.stdin.end(script)
    const exit = await this.#finished(address, child, options.timeoutMs).finally(() =>
      options.signal?.removeEventListener('abort', stop),
    )
    options.signal?.throwIfAborted()
    // 255 is SSH's own; the scripts sent here never use it.
    if (exit.code === 255) throw sshFailure(address, { ...exit, stdout: '' })
    return exit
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
    const wire = wireOf(child)
    const session = connect('http://gateway', {
      createConnection: () => wire,
      settings: { initialWindowSize: WINDOW_BYTES, enablePush: false },
    })
    session.on('error', () => undefined)
    session.once('connect', () => session.setLocalWindowSize(WINDOW_BYTES))
    session.once('close', () => child.kill())
    child.once('close', () => wire.destroy())
    if (child.exitCode !== null || child.signalCode !== null) wire.destroy()
    return { child, session, heardAt: Date.now() }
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
    timeoutMs = this.#deps.startTimeoutMs ?? START_TIMEOUT_MS,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const output = { stdout: '', stderr: '' }
      const timer = setTimeout(() => {
        child.kill()
        reject(timedOut(address))
      }, timeoutMs)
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

/**
 * The process as one stream. It closes as soon as the output ends and never
 * ends by itself: an ended stream makes Node shut the socket down, and the next
 * frame written to it, such as that of a request that gives up, is then fatal.
 */
function wireOf({ stdin, stdout }: ChildProcessWithoutNullStreams): Duplex {
  const wire = new Duplex({
    read: () => void stdout.resume(),
    write: (chunk: Buffer, _encoding, done) => void stdin.write(chunk, done),
    final: (done) => void stdin.end(done),
  })
  wire.on('error', () => undefined)
  stdout.on('data', (chunk: Buffer) => {
    if (!wire.push(chunk)) stdout.pause()
  })
  stdout.once('end', () => wire.destroy())
  stdout.once('close', () => wire.destroy())
  return wire
}

/** A slow network that still delivers something counts as an answer. */
function answers({ child, session }: Tunnel, deadlineMs: number): Promise<boolean> {
  const wire = child.stdout as { bytesRead?: number }
  const read = wire.bytesRead
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(wire.bytesRead !== read), deadlineMs)
    const settle = (error: Error | null): void => {
      clearTimeout(timer)
      resolve(error === null)
    }
    if (session.destroyed || !session.ping(settle)) settle(new Error('The tunnel is closed.'))
  })
}

function timedOut(address: SshAddress): SshError {
  return new SshError(
    'no_answer',
    `SSH to ${address.origin.slice('ssh://'.length)} did not answer in time. Check that the computer is on and reachable.`,
    sshCommand(address),
  )
}
