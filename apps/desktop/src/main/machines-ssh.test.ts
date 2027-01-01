// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { text } from 'node:stream/consumers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionStore } from '@ari/engine/session-store'
import { PairingService } from '@ari/remote-gateway/pairing'
import { SSH_ROUTE_AUDIENCE } from '@ari/contracts/route-auth'
import type { Engine } from './engine'
import { HostActivity } from './host/host-activity'
import { runHostCommand, startHostControl } from './host/host-control'
import { MachineNetwork } from './machines-network'
import { MachinesRegistry } from './machines-registry'
import { MachinesService, type MachinesServiceDeps } from './machines'
import { registerMachinesRpc } from './machines-rpc'
import { RemoteService, type RemoteServiceDeps } from './remote'
import { RpcRegistry } from './rpc-registry'
import { aesGcmSecretBox, hostSecretBox } from './secret-box'
import { findSsh, sshFailure, SshTunnels, type SshTunnelDeps } from './ssh-tunnel'
import { parseSshAddress } from './ssh-address'
import { useTempDirs } from './testing/temp-dirs'

const tempDir = useTempDirs()
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
})

/** A real gateway, signing identity and control channel, reached only as a host is. */
async function host(dir = tempDir('ari-ssh-host-')) {
  const origins: string[] = [SSH_ROUTE_AUDIENCE]
  const remote = new RemoteService(
    {
      engine: {} as Engine,
      store: {
        load: async (id: string) => ({
          session: id === 'sess_1' ? { id, projectId: 'proj_1' } : null,
          messages: [],
          lastSeq: -1,
        }),
        readConversationSnapshot: async () => ({ messages: [], controls: [], lastSeq: -1 }),
        listSessions: async () => box.sessions(),
        subscribe: () => {
          box.streams++
          return () => {}
        },
      } as unknown as SessionStore,
      dir: join(dir, 'remote'),
      driverKinds: () => [],
      defaultPermissionMode: () => 'ask',
      defaultDriverKind: () => null,
      hasProject: async () => true,
      listProjects: async () => [{ id: 'proj_1', name: 'Repo' }],
      listModels: async () => [],
      agents: {
        query: async () => {
          box.onRead()
          return { events: [], last: -1, more: false }
        },
        execute: async () => {
          box.carriedOut++
          box.onRead()
          return { ok: true, result: { accepted: true } }
        },
      } as unknown as NonNullable<RemoteServiceDeps['agents']>,
      mintSessionId: () => 'sess_1',
      clientOrigin: () => null,
      allowedOrigins: () => origins,
      routeSigning: {
        secretBox: () => hostSecretBox(dir),
        servedOrigins: () => origins,
      },
    },
    { port: 0 },
  )
  await remote.start()
  const run = (request: Parameters<typeof runHostCommand>[0]) =>
    runHostCommand(request, {
      remote,
      version: '1.0.0',
      port: 0,
      activity: () => new HostActivity().summary(),
      addProject: async () => Promise.reject(new Error('unused')),
    })
  const control = await startHostControl(
    dir,
    run,
    process.platform === 'win32' ? { path: `\\\\.\\pipe\\ari-host-${randomUUID()}` } : {},
  )
  const box = {
    sessions: (): unknown[] => [],
    /** Happens while an agent's read or command is carried out. */
    onRead: (): void => undefined,
    carriedOut: 0,
    streams: 0,
    dir,
    origins,
    remote,
    run,
    endpoint: control.path,
    stopped: false,
    stop: async () => {
      if (box.stopped) return
      box.stopped = true
      await control.close()
      await remote.stop()
    },
  }
  cleanups.push(box.stop)
  return box
}

function fakeSsh(
  target: () => { mode?: string; endpoint?: string; pause?: string },
  /** Sees each script before the computer does. */
  onScript: (script: string) => unknown = () => undefined,
) {
  const children: ChildProcess[] = []
  const calls: string[][] = []
  const scripts: string[] = []
  const deps: SshTunnelDeps = {
    ssh: () => '/usr/bin/ssh',
    spawn: (_file, args) => {
      const { mode = 'run', endpoint = '', pause = '' } = target()
      calls.push(args)
      const child = spawn(
        process.execPath,
        [join(import.meta.dirname, 'testing', 'fake-ssh.cjs'), mode, endpoint, ...args],
        { env: { ...process.env, ARI_TEST_PAUSE: pause } },
      )
      children.push(child)
      if (args.at(-1) === 'sh -s') {
        const end = child.stdin.end.bind(child.stdin)
        child.stdin.end = ((script: string) => {
          scripts.push(script)
          void Promise.resolve(onScript(script)).then(() => end(script))
          return child.stdin
        }) as typeof child.stdin.end
      }
      return child
    },
  }
  return { deps, children, calls, scripts }
}

function client(
  tunnels: SshTunnelDeps,
  dir = tempDir('ari-ssh-client-'),
  deps: Partial<MachinesServiceDeps> = {},
  network: ConstructorParameters<typeof MachineNetwork>[0] = {},
) {
  const box = aesGcmSecretBox(randomBytes(32))
  const machines = new MachinesService({
    dir,
    secretBox: () => box,
    network: new MachineNetwork({ tunnels: new SshTunnels(tunnels), ...network }),
    decisionPollMs: 5,
    ...deps,
  })
  cleanups.push(() => machines.dispose())
  return { machines, dir }
}
const ended = (child: ChildProcess) =>
  vi.waitFor(() => expect(child.exitCode ?? child.signalCode).not.toBeNull(), 5000)

describe('computers over SSH', () => {
  it('pairs from the address alone, pins the host, and opens the tunnel again after it drops', async () => {
    const box = await host()
    const ssh = fakeSsh(() => ({ endpoint: box.endpoint }))
    const { machines, dir } = client(ssh.deps)

    const added = await machines.add('ssh://my-box')
    expect(added).toMatchObject({ status: 'pairing', effectiveRoute: null })
    const code = await vi.waitFor(() => {
      const value = machines.pairStatus(added.id).confirmationCode
      expect(value).not.toBeNull()
      return value!
    })
    const pending = box.remote.state().pending!
    expect(pending.confirmationCode).toBe(code)
    expect(box.remote.state().devices).toEqual([])

    const { invitationId } = pending
    expect(
      await box.run({ v: 1, command: 'approve', invitationId, code: 'nope', allowTerminal: true }),
    ).toMatchObject({ ok: false, error: { code: 'code_mismatch' } })
    expect(box.remote.state().pending).not.toBeNull()
    expect(
      await box.run({ v: 1, command: 'approve', invitationId, code, allowTerminal: true }),
    ).toMatchObject({ ok: true })
    await vi.waitFor(() =>
      expect(machines.list()[0]).toMatchObject({
        status: 'connected',
        allowTerminal: true,
        effectiveRoute: 'ssh://my-box',
      }),
    )
    // Trust in the host's key comes from its signed manifest, as on any route.
    await vi.waitFor(() =>
      expect(new MachinesRegistry(join(dir, 'machines.json')).list()[0]?.hostKey).not.toBeNull(),
    )
    expect(machines.list()[0]?.routes.map((route) => route.origin)).toEqual(['ssh://my-box'])
    expect(await machines.query(added.id, { op: 'project.list' })).toMatchObject([{ id: 'proj_1' }])

    const tunnel = ssh.children.findLast((child) => child.exitCode === null)!
    const spawned = ssh.children.length
    tunnel.kill()
    await ended(tunnel)
    await machines.query(added.id, { op: 'project.list' }).catch(() => undefined)
    expect((await machines.connect(added.id)).status).toBe('connected')
    expect(ssh.children.length).toBeGreaterThan(spawned)

    machines.dispose()
    await Promise.all(ssh.children.map(ended))
  }, 30_000)

  it('refuses another host that answers at a pinned address', async () => {
    let target = await host()
    const ssh = fakeSsh(() => ({ endpoint: target.endpoint }))
    const { machines } = client(ssh.deps)
    const { id } = await machines.add('ssh://my-box')
    const pending = await vi.waitFor(() => {
      expect(target.remote.state().pending).not.toBeNull()
      return target.remote.state().pending!
    })
    target.remote.approve(pending.invitationId, pending.confirmationCode)
    await vi.waitFor(() => expect(machines.list()[0]?.status).toBe('connected'))
    await vi.waitFor(() => expect(machines.list()[0]?.versionReady).toBe(true))
    await machines.query(id, { op: 'project.list' })
    target = await host()
    for (const child of ssh.children) child.kill()
    await Promise.all(ssh.children.map(ended))
    expect(await machines.connect(id)).toMatchObject({ status: 'revoked' })
  }, 30_000)

  it('says when the host denies the computer', async () => {
    const box = await host()
    const { machines } = client(fakeSsh(() => ({ endpoint: box.endpoint })).deps)
    const { id } = await machines.add('ssh://my-box')
    const invitationId = await vi.waitFor(() => {
      expect(box.remote.state().pending).not.toBeNull()
      return box.remote.state().pending!.invitationId
    })
    expect(await box.run({ v: 1, command: 'deny', invitationId })).toMatchObject({ ok: true })
    await vi.waitFor(() =>
      expect(machines.pairStatus(id)).toMatchObject({
        status: 'denied',
        error: 'The host denied this computer. Ask to pair again.',
      }),
    )
  }, 30_000)

  it.each([
    ['refused', /SSH was refused by dev@box, or it asks for a password/],
    ['missing', /Ari is not installed on dev@box/],
    ['run', /its host is not running/],
  ])('names a %s connection and saves nothing', async (mode, message) => {
    const { machines } = client(fakeSsh(() => ({ mode, endpoint: join('no', 'host') })).deps)
    const error = await machines.add('ssh://dev@box').catch((failure: Error) => failure)
    expect(error).toMatchObject({ message: expect.stringMatching(message) as string })
    expect((error as Error).message).not.toContain('secret')
    expect(machines.list()).toEqual([])
  })

  it('ends an SSH process that never answers, and any left when Ari closes', async () => {
    const slow = fakeSsh(() => ({ mode: 'silent' }))
    const tunnels = new SshTunnels({ ...slow.deps, startTimeoutMs: 1000 })
    await expect(tunnels.open('ssh://box')).rejects.toThrow(/did not answer in time/)
    await ended(slow.children[0]!)
    const opening = tunnels.open('ssh://box')
    tunnels.dispose()
    await expect(opening).rejects.toThrow()
    await ended(slow.children[1]!)
    await expect(tunnels.open('ssh://box')).rejects.toThrow('Ari is closing.')
  })

  it('closes cleanly when SSH dies before its input has finished ending', async () => {
    const stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr: new PassThrough(),
      // A dead process never confirms the end of its input.
      stdin: new Writable({ write: (_chunk, _encoding, done) => done(), final: () => undefined }),
      exitCode: null,
      signalCode: null,
      kill: vi.fn(),
    })
    const tunnels = new SshTunnels({ ssh: () => 'ssh', spawn: () => child as never })
    const opening = tunnels.open('ssh://box')
    stdout.write('ari-bridge 1\n')
    // An empty HTTP/2 SETTINGS frame.
    stdout.write(Buffer.from('000000040000000000', 'hex'))
    await opening
    const stream = tunnels.connect('ssh://box')
    const lost = expect(stream).rejects.toThrow(/stopped answering/)
    await new Promise((resolve) => setTimeout(resolve, 50))
    stdout.end()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Node takes the process down if anything is written to a socket that is ending.
    const late = expect(tunnels.connect('ssh://box')).rejects.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 20))
    child.emit('close', 0)
    await Promise.all([lost, late])
    await vi.waitFor(() => expect(child.kill).toHaveBeenCalled())
  })

  it('delivers a complete reply when the gateway resets the connection after it', async () => {
    const reply = 'HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok'
    const gateway = createServer((socket) => {
      socket.on('error', () => undefined)
      socket.once('data', () =>
        socket.write(reply, () => setTimeout(() => socket.resetAndDestroy(), 20)),
      )
    })
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve))
    const { port } = gateway.address() as AddressInfo
    const control = await startHostControl(
      tempDir('ari-ssh-reset-'),
      async () => ({ ok: true, result: { ready: true, port } }) as never,
      process.platform === 'win32' ? { path: `\\\\.\\pipe\\ari-host-${randomUUID()}` } : {},
    )
    const tunnels = new SshTunnels(fakeSsh(() => ({ endpoint: control.path })).deps)
    cleanups.push(() => {
      tunnels.dispose()
      gateway.close()
      return control.close()
    })
    await tunnels.open('ssh://box')
    const stream = await tunnels.connect('ssh://box')
    const received = text(stream)
    stream.write('GET / HTTP/1.1\r\n\r\n')
    await expect(received).resolves.toBe(reply)
  })

  it('does not wake a disconnected SSH computer from the minute check', async () => {
    const box = await host()
    const ssh = fakeSsh(() => ({ endpoint: box.endpoint }))
    const { machines } = client(ssh.deps)
    await machines.add('ssh://my-box')
    const pending = await vi.waitFor(() => {
      expect(box.remote.state().pending).not.toBeNull()
      return box.remote.state().pending!
    })
    box.remote.approve(pending.invitationId, pending.confirmationCode)
    await vi.waitFor(() => expect(machines.list()[0]?.status).toBe('connected'))
    await box.stop()
    await machines.query(machines.list()[0]!.id, { op: 'project.list' }).catch(() => undefined)
    expect(machines.list()[0]?.status).toBe('offline')
    const spawned = ssh.children.length
    await machines.precheck()
    expect(ssh.children.length).toBe(spawned)
  }, 30_000)
})

describe('setting up a computer over SSH', () => {
  const click = {
    address: 'my-box',
    allowTerminal: false,
    install: false,
    stopSessions: false,
    withoutSandbox: false,
  }

  it('pairs after one click, and approves its own invitation and code only', async () => {
    const box = await host()
    // Another device was waiting before; nobody may let it in by accident.
    const other = box.remote.invite().invitation!.invitationId
    const ssh = fakeSsh(() => ({ endpoint: box.endpoint }))
    const { machines } = client(ssh.deps)
    const done = await machines.sshSetup({ ...click, allowTerminal: true })
    expect(done).toMatchObject({ ok: true, machine: { status: 'connected', allowTerminal: true } })
    expect(box.remote.state().devices).toHaveLength(1)
    const approvals = ssh.scripts.filter((script) => script.includes('cli approve'))
    expect(approvals).toHaveLength(1)
    expect(approvals[0]).not.toContain(other)
    expect(ssh.calls.flat().join(' ')).not.toMatch(/inv_|approve/)
    expect(machines.sshProgress('my-box')).toBeNull()
    // Terminal access is the choice made then, and a second click changes nothing.
    expect(await machines.sshSetup(click)).toMatchObject({ ok: true })
    expect(box.remote.state().devices).toHaveLength(1)
  }, 30_000)

  it('fails in words when the host has another device in that place', async () => {
    const box = await host()
    let approved = false
    const ssh = fakeSsh(
      () => ({ endpoint: box.endpoint }),
      (script) => {
        if (!script.includes('cli approve')) return
        approved = true
        // A newer invitation replaces the one this code belongs to.
        box.remote.invite()
      },
    )
    const { machines } = client(ssh.deps)
    expect(await machines.sshSetup(click)).toMatchObject({
      ok: false,
      failure: {
        step: 'pair',
        message: expect.stringMatching(/Ask to pair again|Try again/) as string,
      },
    })
    expect(approved).toBe(true)
    expect(box.remote.state().devices).toEqual([])
    expect(machines.list()[0]?.status).not.toBe('connected')
  }, 30_000)

  it('starts a host that stopped only when a person reconnects', async () => {
    let box = await host()
    const { dir } = box
    const ssh = fakeSsh(
      () => ({ endpoint: box.endpoint }),
      async (script) => {
        if (script.includes('start_ari') && box.stopped) box = await host(dir)
      },
    )
    const { machines } = client(ssh.deps)
    await machines.sshSetup(click)
    const { id } = machines.list()[0]!
    await vi.waitFor(() => expect(machines.list()[0]?.versionReady).toBe(true))
    const sent = ssh.scripts.length
    await box.stop()
    await machines.query(id, { op: 'project.list' }).catch(() => undefined)
    await machines.precheck()
    await expect(machines.query(id, { op: 'project.list' })).rejects.toThrow(/Reconnect/)
    expect(ssh.scripts).toHaveLength(sent)
    // Without a click it is not started, and waiting does not help.
    for (const child of ssh.children) child.kill()
    await Promise.all(ssh.children.map(ended))
    expect(await machines.connect(id)).toMatchObject({ status: 'offline' })
    expect(ssh.scripts).toHaveLength(sent)
    expect(machines.mayAnswerLater(id)).toBe(false)
    expect(await machines.connect(id, true)).toMatchObject({ status: 'connected' })
    expect(machines.mayAnswerLater(id)).toBe(true)
    expect(ssh.scripts).toHaveLength(sent + 1)
    expect(await machines.query(id, { op: 'project.list' })).toMatchObject([{ id: 'proj_1' }])
  }, 30_000)

  it('waits for a sleeping computer after a click, and sends its setup script once', async () => {
    const box = await host()
    let refusals = 2
    const ssh = fakeSsh(() => ({
      endpoint: box.endpoint,
      mode: refusals-- > 0 ? 'asleep' : 'run',
    }))
    const { machines } = client(ssh.deps)
    const setup = machines.sshSetup(click)
    await vi.waitFor(() => expect(machines.sshProgress('my-box')?.waking).toBe(true), 10_000)
    expect(ssh.scripts.some((script) => script.includes('start_ari'))).toBe(false)
    expect(await setup).toMatchObject({ ok: true })
    expect(ssh.scripts.filter((script) => script.includes('start_ari'))).toHaveLength(1)

    const { id } = machines.list()[0]!
    for (const child of ssh.children) child.kill()
    await Promise.all(ssh.children.map(ended))
    refusals = 1
    expect(await machines.connect(id)).toMatchObject({ status: 'offline' })
    expect(machines.mayAnswerLater(id)).toBe(true)
    refusals = 2
    expect(await machines.reach(id)).toMatchObject({ status: 'connected' })
  }, 40_000)

  it('ends a check that is cancelled, and its SSH process', async () => {
    const ssh = fakeSsh(() => ({ mode: 'silent' }))
    const { machines } = client(ssh.deps)
    const checking = machines.sshCheck('my-box')
    await vi.waitFor(() => expect(ssh.children).toHaveLength(1))
    expect(machines.sshCancel('my-box')).toBe(true)
    expect(await checking).toMatchObject({ ok: false, failure: { step: 'connect' } })
    await ended(ssh.children[0]!)
    expect(machines.sshCancel('my-box')).toBe(false)
  })

  it('sends nothing for an address that is not one', async () => {
    const ssh = fakeSsh(() => ({}))
    const { machines } = client(ssh.deps)
    for (const address of ['-oProxyCommand=calc', 'a;b'])
      expect(await machines.sshSetup({ ...click, address })).toMatchObject({
        ok: false,
        failure: { step: 'connect' },
      })
    expect(ssh.calls).toEqual([])
  })
})

describe('the SSH client', () => {
  it('is found by absolute path only', () => {
    const env = { SystemRoot: 'C:\\Windows', PATH: '.' }
    expect(findSsh(env, 'win32', () => false)).toBeNull()
    expect(findSsh(env, 'win32', () => true)).toMatch(/System32[\\/]OpenSSH[\\/]ssh\.exe$/)
  })
  it('missing here is said plainly', async () => {
    await expect(new SshTunnels({ ssh: () => null }).open('ssh://box')).rejects.toThrow(
      /No SSH client was found/,
    )
  })
  it.each([
    [255, 'Host key verification failed.', /does not know the host key/],
    [255, 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!', /has changed/],
    [255, 'Could not resolve hostname', /does not know the name of box/],
    [1, 'Error: Cannot find module', /not installed/],
  ])('exit %i with %j is named', (code, stderr, message) => {
    expect(sshFailure(parseSshAddress('ssh://box'), { code, stdout: '', stderr }).message).toMatch(
      message,
    )
  })
})

describe('a computer that is asleep', () => {
  /** Paired and connected, with a switch for what SSH does next. */
  async function paired(
    deps: Partial<MachinesServiceDeps> = {},
    tunnel: SshTunnelDeps = {},
    network: Parameters<typeof client>[3] = {},
  ) {
    const box = await host()
    const pause = join(tempDir('ari-ssh-pause-'), 'paused')
    const modes: string[] = []
    const ssh = fakeSsh(() => ({ endpoint: box.endpoint, pause, mode: modes.shift() ?? 'run' }))
    const phases: (string | undefined)[] = []
    const { machines, dir } = client(
      { ...ssh.deps, heardMs: 0, ...tunnel },
      undefined,
      {
        wakingAfterMs: 60_000,
        onChange: ([view]) => {
          if (phases.at(-1) !== view?.reaching) phases.push(view?.reaching)
        },
        ...deps,
      },
      network,
    )
    const { id } = await machines.add('ssh://my-box')
    const pending = await vi.waitFor(() => {
      expect(box.remote.state().pending).not.toBeNull()
      return box.remote.state().pending!
    })
    box.remote.approve(pending.invitationId, pending.confirmationCode)
    await vi.waitFor(() => expect(machines.list()[0]?.versionReady).toBe(true))
    await machines.query(id, { op: 'project.list' })
    // The key of the host is learned right after that, and a second address needs it.
    await vi.waitFor(() =>
      expect(new MachinesRegistry(join(dir, 'machines.json')).get(id).hostKey).not.toBeNull(),
    )
    const tunnels = () => ssh.calls.filter((args) => args.at(-1)?.endsWith(' bridge')).length
    /** What a sandbox that paused itself a while ago looks like: SSH gave up on it. */
    const sleep = async () => {
      for (const child of ssh.children) child.kill()
      await Promise.all(ssh.children.map(ended))
      await machines.query(id, { op: 'project.list' }).catch(() => undefined)
      expect(machines.list()[0]?.status).toBe('offline')
      phases.length = 0
    }
    return {
      ...{ box, dir, id, machines, modes, phases, sleep, ssh, tunnels },
      pause: async () => {
        writeFileSync(pause, '')
        await new Promise((resolve) => setTimeout(resolve, 200))
      },
      resume: () => rmSync(pause, { force: true }),
    }
  }

  it('is connected after the attempts it refuses while it wakes up', async () => {
    const { id, machines, modes, phases, sleep } = await paired()
    await sleep()
    modes.push('asleep', 'asleep')
    const both = [machines.reach(id), machines.reach(id)]
    expect(machines.list()[0]).toMatchObject({ status: 'offline', reaching: 'connecting' })
    for (const view of await Promise.all(both))
      expect(view).toMatchObject({ status: 'connected', error: null })
    expect(machines.list()[0]).not.toHaveProperty('reaching')
    expect(phases).toEqual(['connecting', 'waking', undefined])
    expect(modes).toEqual([])
    expect(await machines.query(id, { op: 'project.list' })).toHaveLength(1)
  }, 30_000)

  it('is called waking up once it takes longer than one that is awake', async () => {
    const { id, machines, phases, pause, resume, sleep } = await paired({ wakingAfterMs: 50 })
    await sleep()
    await pause()
    const reached = machines.reach(id)
    await vi.waitFor(() => expect(phases).toEqual(['connecting', 'waking']))
    resume()
    expect(await reached).toMatchObject({ status: 'connected' })
  }, 30_000)

  it('is noticed behind a tunnel that hangs, before anything is sent over it', async () => {
    const { id, machines, pause, resume, ssh, tunnels } = await paired({}, { pingTimeoutMs: 200 })
    expect(await machines.reach(id)).toMatchObject({ status: 'connected' })
    const before = tunnels()
    const hung = ssh.children.findLast((child) => child.exitCode === null)!
    await pause()
    const reached = machines.reach(id)
    await ended(hung)
    resume()
    expect(await reached).toMatchObject({ status: 'connected' })
    expect(tunnels()).toBe(before + 1)
  }, 30_000)

  it('is not asked again right after it answered, and a tunnel that answers is kept', async () => {
    const { id, machines, pause, resume, tunnels } = await paired(
      {},
      { heardMs: 60_000, pingTimeoutMs: 100 },
    )
    const before = tunnels()
    await pause()
    expect(await machines.reach(id)).toMatchObject({ status: 'connected' })
    resume()
    expect(tunnels()).toBe(before)
  }, 30_000)

  it.each([
    ['refused', /SSH was refused/],
    ['missing', /not installed/],
  ])(
    'fails at once when waiting cannot help: %s',
    async (mode, message) => {
      const { id, machines, modes, sleep } = await paired()
      await sleep()
      modes.push(mode, 'asleep')
      const view = await machines.reach(id)
      expect(view.status).toBe('offline')
      expect(view.error).toMatch(message)
      expect(view.error).not.toMatch(/sandbox/)
      expect(modes).toEqual(['asleep'])
    },
    30_000,
  )

  describe('that has a second address', () => {
    async function paired2() {
      let down = false
      const asleep = await paired(
        { allowLoopback: true },
        {},
        {
          allowLoopback: true,
          resolve: async () => {
            if (down) throw new Error('This address leads nowhere.')
            return [{ address: '127.0.0.1', family: 4 }]
          },
        },
      )
      const origin = asleep.box.remote.state().origin!.replace('127.0.0.1', 'localhost')
      // A host signs for one address at a time.
      const servedAt = (address: string) => void asleep.box.origins.splice(0, 1, address)
      servedAt(origin)
      await asleep.machines.addRoute(asleep.id, origin)
      servedAt(SSH_ROUTE_AUDIENCE)
      down = true
      await asleep.sleep()
      const answers = () => {
        servedAt(origin)
        down = false
      }
      return { ...asleep, origin, answers }
    }

    it('is reached there before Ari waits for SSH', async () => {
      const { answers, id, machines, modes, origin } = await paired2()
      answers()
      modes.push('asleep', 'asleep', 'asleep')
      expect(await machines.reach(id)).toMatchObject({
        status: 'connected',
        effectiveRoute: origin,
      })
      expect(modes).toHaveLength(2)
    }, 30_000)

    it('is woken over SSH when that one does not answer', async () => {
      const { id, machines, modes, phases } = await paired2()
      modes.push('asleep', 'asleep')
      expect(await machines.reach(id)).toMatchObject({
        status: 'connected',
        effectiveRoute: 'ssh://my-box',
      })
      expect(phases).toEqual(['connecting', 'waking', undefined])
    }, 30_000)

    it('fails at once when SSH says that waiting cannot help', async () => {
      const { id, machines, modes } = await paired2()
      modes.push('refused', 'asleep')
      const view = await machines.reach(id)
      expect(view).toMatchObject({ status: 'offline' })
      expect(view.error).toMatch(/SSH was refused/)
      expect(modes).toEqual(['asleep'])
    }, 30_000)
  })

  it('is given up after the limit, with what to check', async () => {
    const { id, machines, modes, sleep, ssh } = await paired({ reachLimitMs: 2500 })
    await sleep()
    modes.push('asleep', ...Array<string>(9).fill('silent'))
    const started = Date.now()
    const view = await machines.reach(id)
    expect(Date.now() - started).toBeLessThan(6000)
    expect(view.status).toBe('offline')
    expect(view.error).toMatch(/could not connect to my-box.*paused or stopped on purpose/)
    await Promise.all(ssh.children.map(ended))
  }, 30_000)

  it.each([
    ['nobody waits for it', 'machines.stopConnecting', {}],
    ['agents may not work there any more', 'machines.setAllowAgents', { allowed: false }],
  ] as const)('is left alone once %s', async (_, method, params) => {
    const { id, machines, modes, sleep, ssh, tunnels } = await paired()
    await sleep()
    modes.push('silent')
    const reached = machines.reach(id)
    await vi.waitFor(() => expect(modes).toEqual([]))
    const registry = new RpcRegistry({ send: vi.fn() })
    registerMachinesRpc(registry, machines, vi.fn())
    await registry.invoke(method, { machineId: id, ...params })
    expect(await reached).toMatchObject({ status: 'offline', error: null })
    await Promise.all(ssh.children.map(ended))
    const before = tunnels()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(tunnels()).toBe(before)
  }, 30_000)

  describe('with a token that runs out', () => {
    const sessionId = `sess_${'0'.repeat(32)}`
    const read = { op: 'agent.events', sessionId, after: -1, waitMs: 0 } as const
    const command = () => ({
      op: 'agent.remove' as const,
      sessionId,
      clientCommandId: randomUUID(),
      idempotencyKey: randomUUID(),
    })
    /** Connected with a token that lives a minute, as each one is after the first connection. */
    async function connected() {
      const statuses = new Set<string>()
      const h = await paired({ onChange: ([view]) => view && statuses.add(view.status) })
      await h.sleep()
      await h.machines.reach(h.id)
      await h.machines.query(h.id, read)
      const chat = { op: 'session.desktop.snapshot', sessionId: 'sess_1', limit: 40 } as const
      await h.machines.query(h.id, chat)
      const memory = () => readdirSync(join(h.dir, 'memory'), { recursive: true })
      await vi.waitFor(() => expect(memory().join()).toContain('.page.json'))
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
      cleanups.push(() => vi.useRealTimers())
      statuses.clear()
      const before = h.tunnels()
      return {
        ...h,
        statuses,
        memory,
        runOut: () => vi.setSystemTime(Date.now() + 61_000),
        stays: async () => {
          expect(await h.machines.remembered(h.id, chat)).not.toBeNull()
          expect(h.machines.list()[0]).toMatchObject({ status: 'connected', error: null })
          expect([...statuses].filter((status) => status !== 'connected')).toEqual([])
          expect(h.tunnels()).toBe(before)
        },
      }
    }

    it('stays connected while a read or a command takes longer than the token', async () => {
      const { box, id, machines, runOut, stays } = await connected()
      box.onRead = runOut
      expect(await machines.query(id, read)).toMatchObject({ last: -1 })
      expect(await machines.command(id, command())).toMatchObject({ accepted: true })
      expect(box.carriedOut).toBe(1)
      await stays()
    }, 30_000)

    it('stays connected when a command or a chat begins with a token that ran out', async () => {
      const { box, id, machines, runOut, stays } = await connected()
      runOut()
      expect(await machines.command(id, command())).toMatchObject({ accepted: true })
      expect(box.carriedOut).toBe(1)
      runOut()
      await machines.subscribe('chat', { machineId: id, sessionId, desktop: true }, () => undefined)
      await vi.waitFor(() => expect(box.streams).toBe(1))
      await stays()
    }, 30_000)

    it('stays connected to a host of Ari 0.6.0, which calls that revoked', async () => {
      const { box, id, machines, runOut, stays } = await connected()
      const holder = vi.spyOn(PairingService.prototype, 'holder')
      cleanups.push(() => holder.mockRestore())
      box.onRead = () => {
        box.onRead = () => undefined
        runOut()
        holder.mockReturnValueOnce(undefined)
      }
      expect(await machines.query(id, read)).toMatchObject({ last: -1 })
      await stays()
    }, 30_000)

    it.each(['read', 'command'])('is called revoked when it is, during a %s', async (what) => {
      const { box, id, machines, memory } = await connected()
      const [device] = box.remote.state().devices
      box.onRead = () => void box.remote.revokeDevice(device!.deviceId)
      await expect(
        what === 'read' ? machines.query(id, read) : machines.command(id, command()),
      ).rejects.toMatchObject({ code: what === 'read' ? 'access_revoked' : 'conflict' })
      if (what === 'command')
        await expect(machines.query(id, read)).rejects.toMatchObject({ code: 'access_revoked' })
      expect(machines.list()[0]?.status).toBe('revoked')
      await vi.waitFor(() => expect(memory()).toEqual([]))
    }, 30_000)
  })

  it('is never woken by what Ari does by itself', async () => {
    const { id, machines, sleep, ssh } = await paired()
    const frames: unknown[] = []
    await sleep()
    const before = ssh.calls.length
    await machines.precheck()
    for (const query of [
      { op: 'session.list' },
      { op: 'models.list' },
      { op: 'session.desktop.get', sessionId: 'sess_1' },
    ] as const)
      await expect(machines.query(id, query)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(
      machines.subscribe('sub', { machineId: id, sessionId: 'sess_1', desktop: true }, (frame) =>
        frames.push(frame),
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' })
    machines.list()
    // What it said before can still be read.
    expect(await machines.remembered(id, { op: 'project.list' })).toMatchObject([{ name: 'Repo' }])
    expect(ssh.calls).toHaveLength(before)
  }, 30_000)

  it('is not woken through a tunnel that broke a moment ago either', async () => {
    const { id, machines, ssh } = await paired()
    const before = ssh.calls.length
    for (const child of ssh.children) child.kill()
    await Promise.all(ssh.children.map(ended))
    // Ari still believes it is connected here.
    expect(machines.list()[0]?.status).toBe('connected')
    await expect(machines.query(id, { op: 'session.list' })).rejects.toThrow()
    expect(ssh.calls).toHaveLength(before)
    // That is how a computer falls asleep, so nothing went wrong.
    expect(machines.list()[0]).toMatchObject({ status: 'offline', error: null })
  }, 30_000)

  it('says that a command never left when the tunnel was gone before it', async () => {
    const { id, machines, ssh } = await paired()
    for (const child of ssh.children) child.kill()
    await Promise.all(ssh.children.map(ended))
    await expect(
      machines.command(id, {
        op: 'session.prompt',
        sessionId: 'sess_1',
        text: 'Hello',
        clientCommandId: randomUUID(),
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'unauthenticated' })
  }, 30_000)

  /** Left alone, it stays for the whole time from now on, and not longer. */
  const staysItsTime = async (machines: MachinesService, pass: (ms: number) => void) => {
    const { id } = machines.list()[0]!
    pass(599_000)
    await machines.precheck()
    expect(machines.list()[0]?.status).toBe('connected')
    // What Ari reads by itself is no use.
    await machines.query(id, { op: 'session.list' })
    pass(2000)
    await machines.precheck()
    expect(machines.list()[0]).toMatchObject({ status: 'offline', error: null })
  }

  it('is kept for its time from when it was paired, however long that took', async () => {
    let now = 1_000_000_000
    let asked = false
    const { machines } = await paired({
      now: () => now,
      onChange: ([view]) => {
        if (asked || view?.status !== 'pairing') return
        asked = true
        now += 290_000
      },
    })
    expect(asked).toBe(true)
    await staysItsTime(machines, (ms) => (now += ms))
  }, 30_000)

  it('is kept for its time after one click, an update of Ari there, and a reconnect', async () => {
    let now = 1_000_000_000
    const pass = (ms: number) => (now += ms)
    const box = await host()
    const ssh = fakeSsh(() => ({ endpoint: box.endpoint }))
    const secrets = aesGcmSecretBox(randomBytes(32))
    const deps = { now: () => now, secretBox: () => secrets }
    const first = client(ssh.deps, undefined, deps)
    const click = {
      ...{ address: 'my-box', allowTerminal: false, install: false },
      ...{ stopSessions: false, withoutSandbox: false },
    }
    expect(await first.machines.sshSetup(click)).toMatchObject({ ok: true })
    await staysItsTime(first.machines, pass)
    pass(3_600_000)
    // An update ends the same way: Ari there is ready, and this computer connects to it again.
    expect(await first.machines.sshSetup(click)).toMatchObject({ ok: true })
    await staysItsTime(first.machines, pass)
    await first.machines.dispose()

    const { machines } = client(ssh.deps, first.dir, deps)
    const before = ssh.calls.length
    await machines.precheck()
    expect(ssh.calls).toHaveLength(before)
    expect(await machines.reach(machines.list()[0]!.id)).toMatchObject({ status: 'connected' })
    await staysItsTime(machines, pass)
  }, 40_000)

  it('is let go once nobody used it for a while, unless something runs there', async () => {
    let now = 1_000_000
    let sessions: unknown[] = [session('running')]
    const { box, id, machines, ssh } = await paired({ now: () => now, idleMs: 600_000 })
    box.sessions = () => sessions
    await machines.reach(id)
    now += 599_000
    await machines.precheck()
    expect(machines.list()[0]?.status).toBe('connected')
    now += 2000
    await machines.precheck()
    expect(machines.list()[0]?.status).toBe('connected')
    // It waits for the user, or has more to say although its turn is over.
    for (const row of [
      session('waiting-input'),
      session('waiting-approval'),
      session('queued'),
      { ...session('settled'), background: true },
    ]) {
      sessions = [session('idle'), row]
      now += 601_000
      await machines.precheck()
      expect(machines.list()[0]?.status).toBe('connected')
    }
    sessions = [session('idle'), session('settled'), session('error')]
    // An agent there is done, and its report is still to be fetched.
    now += 601_000
    const agent = `sess_${'a'.repeat(32)}`
    await machines.query(id, { op: 'agent.events', sessionId: agent, after: -1, waitMs: 0 })
    await machines.precheck()
    expect(machines.list()[0]?.status).toBe('connected')
    now += 601_000
    // Nobody is there when Ari reads an open chat again for its memory.
    await machines.query(id, { op: 'session.desktop.snapshot', sessionId: 'sess_1', limit: 40 })
    await machines.precheck()
    expect(machines.list()[0]).toMatchObject({ status: 'offline', error: null })
    await Promise.all(ssh.children.map(ended))
    expect(await machines.reach(id)).toMatchObject({ status: 'connected' })
  }, 30_000)
})

const session = (status: string) => ({
  id: 'sess_1',
  projectId: 'proj_1',
  title: 'Work',
  updatedAt: 1,
  messageCount: 1,
  status,
})
