'use strict'
/* global Buffer, process, setTimeout, clearTimeout, require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * `ari host …`: runs Ari without a screen on a Linux machine, and decides which
 * computers may connect to it. Everything but `serve` asks the running host over
 * a Unix socket that only this user can open.
 */
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const http2 = require('node:http2')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { Duplex } = require('node:stream')

const USAGE = [
  'On a server, “ari” stands for: ELECTRON_RUN_AS_NODE=1 /opt/Ari/ari /opt/Ari/resources/agent-cli/ari.cjs',
  'ari host serve [--port 8787]        Run Ari without a screen, in the foreground. Linux only.',
  'ari host status --json              Whether the host is ready, and what its sessions are doing.',
  'ari host pair --json                Open one invitation. Replaces the last one.',
  'ari host devices --json             The device waiting for approval, and the approved ones.',
  'ari host approve --invitation <id> --code <code> [--allow-terminal] --json',
  'ari host deny --invitation <id> --json',
  'ari host project add <folder> --json',
  'Add --profile <folder> to use another host profile. The default is ~/.ari-host.',
].join('\n')

const REPLY_TIMEOUT_MS = 10_000
const MAX_REPLY_BYTES = 1024 * 1024
const XVFB_TIMEOUT_MS = 10_000
const STOP_TIMEOUT_MS = 15_000
/** The line that ends whatever a login shell printed and starts the bridge. */
const BRIDGE_READY = 'ari-bridge 1'
const WINDOW_BYTES = 4 * 1024 * 1024

const EXIT = { invalid_request: 2, agent_refused: 2, host_not_running: 5 }
const failure = (code, message) => ({ ok: false, error: { code, message } })
class UsageError extends Error {}

function parseHost(argv) {
  const words = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i]
    if (!item.startsWith('--')) {
      words.push(item)
      continue
    }
    const name = item.slice(2)
    if (Object.hasOwn(flags, name)) throw new UsageError(`Repeated option --${name}`)
    if (['json', 'allow-terminal', 'help'].includes(name)) flags[name] = true
    else if (['port', 'profile', 'invitation', 'code'].includes(name)) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))
        throw new UsageError(`Missing value for --${name}`)
      flags[name] = argv[++i]
    } else throw new UsageError(`Unknown option --${name}`)
  }
  const [command, ...rest] = words
  const accepts = {
    serve: ['port'],
    status: [],
    pair: [],
    devices: [],
    approve: ['invitation', 'code', 'allow-terminal'],
    deny: ['invitation'],
    project: [],
    bridge: [],
  }
  if (flags.help || command === undefined) return { command: 'help' }
  if (!Object.hasOwn(accepts, command)) throw new UsageError(`Unknown host command.\n${USAGE}`)
  for (const name of Object.keys(flags))
    if (!['json', 'profile', ...accepts[command]].includes(name))
      throw new UsageError(`ari host ${command} does not take --${name}`)
  if (command === 'project') {
    if (rest[0] !== 'add' || rest.length !== 2)
      throw new UsageError('Use ari host project add <folder>')
  } else if (rest.length > 0) throw new UsageError(`Unexpected text after ari host ${command}`)
  const profile = path.resolve(flags.profile ?? path.join(os.homedir(), '.ari-host'))
  if (command === 'serve') {
    const port = flags.port ?? '8787'
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65_535)
      throw new UsageError('--port must be between 1 and 65535')
    return { command, profile, port: Number(port) }
  }
  if (command === 'project')
    return { command, profile, request: { command: 'project.add', path: path.resolve(rest[1]) } }
  if (command === 'approve') {
    if (!flags.invitation || !flags.code)
      throw new UsageError('ari host approve needs --invitation and --code')
    return {
      command,
      profile,
      request: {
        command,
        invitationId: flags.invitation,
        code: flags.code,
        allowTerminal: flags['allow-terminal'] === true,
      },
    }
  }
  if (command === 'deny') {
    if (!flags.invitation) throw new UsageError('ari host deny needs --invitation')
    return { command, profile, request: { command, invitationId: flags.invitation } }
  }
  return { command, profile, request: { command: command === 'bridge' ? 'status' : command } }
}

const socketOf = (profile) => path.join(profile, 'control', 'host.sock')

/** One request to the host listening on `endpoint`. */
function call(endpoint, request, timeoutMs = REPLY_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const socket = net.connect(endpoint)
    const chunks = []
    let size = 0
    let done = false
    const finish = (value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      resolve(value)
    }
    const timer = setTimeout(
      () => finish(failure('host_timeout', 'The Ari host did not answer in time.')),
      timeoutMs,
    )
    socket.on('connect', () => socket.write(JSON.stringify({ v: 1, ...request }) + '\n'))
    socket.on('error', () => finish(failure('host_not_running', 'No Ari host is running here.')))
    socket.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_REPLY_BYTES) finish(failure('internal_error', 'The host reply is too large.'))
      else chunks.push(chunk)
    })
    socket.on('close', () => {
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        finish(failure('internal_error', 'The host closed the connection without an answer.'))
      }
    })
  })
}

/** The Xauthority record xvfb-run would ask `xauth` for: any display, one cookie. */
function xauthority(cookie) {
  const field = (value) => {
    const length = Buffer.alloc(2)
    length.writeUInt16BE(value.length)
    return Buffer.concat([length, value])
  }
  return Buffer.concat([
    Buffer.from([0xff, 0xff]),
    field(Buffer.alloc(0)),
    field(Buffer.alloc(0)),
    field(Buffer.from('MIT-MAGIC-COOKIE-1')),
    field(cookie),
  ])
}

/**
 * Starts Xvfb directly rather than through xvfb-run, whose shell keeps SIGTERM
 * to itself and would leave the host running.
 */
function startXvfb(profile) {
  const authFile = path.join(profile, `xauthority-${process.pid}`)
  fs.writeFileSync(authFile, xauthority(randomBytes(16)), { mode: 0o600, flag: 'w' })
  return new Promise((resolve, reject) => {
    const server = spawn(
      'Xvfb',
      ['-displayfd', '3', '-screen', '0', '1280x800x24', '-nolisten', 'tcp', '-auth', authFile],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] },
    )
    const stop = () => {
      server.kill('SIGTERM')
      fs.rmSync(authFile, { force: true })
    }
    const fail = (message) => {
      clearTimeout(timer)
      stop()
      reject(new Error(message))
    }
    const timer = setTimeout(() => fail('Xvfb did not start in time.'), XVFB_TIMEOUT_MS)
    server.once('error', () =>
      fail('This machine has no display and Xvfb is not installed. Install the xvfb package.'),
    )
    server.once('exit', () => fail('Xvfb stopped while starting.'))
    let text = ''
    server.stdio[3].on('data', (chunk) => {
      text += chunk
      const display = /^(\d+)\n/.exec(text)?.[1]
      if (display === undefined) return
      clearTimeout(timer)
      server.removeAllListeners('exit')
      resolve({ env: { DISPLAY: `:${display}`, XAUTHORITY: authFile }, stop })
    })
  })
}

async function serve({ profile, port }) {
  if (process.platform !== 'linux') throw new Error('ari host serve runs on Linux only.')
  if (!process.versions.electron)
    throw new Error('Run this with the installed Ari: ELECTRON_RUN_AS_NODE=1 /opt/Ari/ari …')
  // Chromium's sandbox does not run as root either.
  if (process.getuid() === 0 && process.env.ARI_HOST_NO_SANDBOX !== '1')
    throw new Error('Run the Ari host as an ordinary user, not as root.')
  if ((await call(socketOf(profile), { command: 'status' })).ok)
    throw new Error('An Ari host is already running with this profile.')
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 })

  let child = null
  let stopping = false
  let killTimer
  const stop = () => {
    if (stopping) return
    stopping = true
    child?.kill('SIGTERM')
    killTimer = setTimeout(() => child?.kill('SIGKILL'), STOP_TIMEOUT_MS)
    killTimer.unref()
  }
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, stop)

  const display = process.env.DISPLAY ? null : await startXvfb(profile)
  try {
    if (stopping) return 0
    const env = { ...process.env, ...display?.env }
    delete env.ELECTRON_RUN_AS_NODE
    if (display) delete env.WAYLAND_DISPLAY
    child = spawn(
      process.execPath,
      [
        ...(display ? ['--ozone-platform=x11'] : []),
        ...(process.env.ARI_HOST_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
        `--ari-host-port=${port}`,
        `--ari-host-profile=${profile}`,
      ],
      { env, stdio: ['ignore', 'inherit', 'inherit'] },
    )
    const { code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })
    if (stopping) return code ?? (signal === 'SIGTERM' ? 0 : 1)
    if (signal === 'SIGTRAP')
      process.stderr.write(
        'Ari could not start its browser sandbox. In a container that forbids user namespaces, set ARI_HOST_NO_SANDBOX=1.\n',
      )
    return code || 1
  } finally {
    clearTimeout(killTimer)
    display?.stop()
  }
}

/**
 * Carries connections for one SSH client over stdin and stdout. HTTP/2 supplies
 * the framing and flow control; every stream leads to the gateway and nowhere
 * else, whatever the client asks for.
 */
async function bridge(endpoint) {
  const status = await call(endpoint, { command: 'status' })
  if (!status.ok) return status
  if (!status.result.ready)
    return failure('gateway_unavailable', 'The Ari host is still starting. Try again in a moment.')
  process.stdout.write(`${BRIDGE_READY}\n`)
  const wire = Duplex.from({ readable: process.stdin, writable: process.stdout })
  await serveBridge(wire, status.result.port)
  return null
}

function serveBridge(wire, port) {
  return new Promise((resolve) => {
    wire.on('error', () => undefined)
    const session = http2.performServerHandshake(wire, {
      settings: { initialWindowSize: WINDOW_BYTES },
    })
    session.on('connect', () => session.setLocalWindowSize(WINDOW_BYTES))
    session.on('error', () => undefined)
    session.on('close', resolve)
    session.on('stream', (stream, headers) => {
      stream.on('error', () => undefined)
      if (headers[':method'] !== 'CONNECT') {
        stream.respond({ ':status': 405 }, { endStream: true })
        return
      }
      const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true })
      socket.once('error', () => {
        if (!stream.headersSent && !stream.destroyed)
          stream.respond({ ':status': 502 }, { endStream: true })
      })
      socket.once('connect', () => {
        if (stream.destroyed) return socket.destroy()
        stream.respond({ ':status': 200 })
        stream.pipe(socket)
        socket.pipe(stream)
        // The gateway can reset a connection right after a complete reply. Ending the
        // stream still delivers that reply; an error would make HTTP/2 discard it.
        // A reply that was cut short is caught by its own length at the other end.
        socket.once('close', () => {
          stream.end()
          stream.resume()
        })
      })
      stream.once('close', () => socket.destroy())
    })
  })
}

/** Runs one host command and returns the process exit code. */
async function runHost(argv, env = process.env) {
  const print = (reply) => {
    process.stdout.write(JSON.stringify(reply) + '\n')
    return reply.ok ? 0 : (EXIT[reply.error.code] ?? 1)
  }
  let command
  try {
    command = parseHost(argv)
  } catch (error) {
    return print(failure('invalid_request', error.message))
  }
  if (command.command === 'help') {
    process.stdout.write(USAGE + '\n')
    return 0
  }
  // Deciding who may connect is a person's job. The host also ignores these
  // tokens, so this only gives an agent the reason.
  if (env.ARI_CONTROL_TOKEN || env.ARI_CONTROL_ENDPOINT)
    return print(
      failure('agent_refused', 'Agents cannot manage this host. Ask the user to run this command.'),
    )
  if (command.command === 'serve') {
    try {
      return await serve(command)
    } catch (error) {
      process.stderr.write(`${error.message}\n`)
      return 1
    }
  }
  if (command.command === 'bridge') {
    const refused = await bridge(socketOf(command.profile))
    return refused === null ? 0 : print(refused)
  }
  return print(await call(socketOf(command.profile), command.request))
}

module.exports = { parseHost, runHost, call, bridge }
