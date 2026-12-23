// @vitest-environment node
import { generateKeyPairSync, sign } from 'node:crypto'
import * as fs from 'node:fs'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { exec } from 'node:child_process'
import type * as ChildProcess from 'node:child_process'
import type { RemoteState } from '@ari/contracts/rpc'
import type { DriverKind } from '@ari/contracts/common'
import type { Engine } from './engine'
import type { SessionStore } from '@ari/engine/session-store'
import type { PtyFactory } from './terminal-service'
import { RemoteService, type RemoteServiceDeps } from './remote'
import { RemotePush } from './remote-push'
import { createRemoteGateway, type RemoteGateway } from '@ari/remote-gateway/gateway'
import { useTempDirs } from './testing/temp-dirs'

const tempDir = useTempDirs()

// Configurable wrappers allow failure injection without mutating native ESM exports.
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
}))

// Native terminal factories below are fakes and authorize no real PID kills.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  exec: vi.fn(),
}))
beforeEach(() => {
  vi.spyOn(process, 'kill').mockImplementation(() => true)
  vi.mocked(exec).mockImplementation((...args) => {
    const callback = args.at(-1) as (error: Error | null, stdout: string, stderr: string) => void
    callback(null, '', '')
    return {} as ReturnType<typeof exec>
  })
})
afterEach(() => vi.restoreAllMocks())

/**
 * The desktop end of remote access: the gateway's lifetime, the two decisions
 * the user makes in-process, and the records that outlive the process.
 *
 * These drive a real listener over real HTTP, because the parts worth testing
 * — that a device stays paired across a restart, that an invitation is single
 * use, that approval is what grants a project — are properties of the whole
 * path, not of a function.
 */

const ALLOWED = 'http://127.0.0.1:5173'

function deviceKey(): {
  jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string }
  sign: (n: string) => string
} {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' }) as {
    kty: 'EC'
    crv: 'P-256'
    x: string
    y: string
  }
  return {
    jwk,
    sign: (nonce) =>
      sign('sha256', Buffer.from(nonce), { key: privateKey, dsaEncoding: 'der' }).toString(
        'base64',
      ),
  }
}

function fakeEngine(): Engine {
  return {
    dispatch: async () => ({ accepted: true }),
    createSession: async () => undefined,
    replaySession: async () => [],
  } as unknown as Engine
}

function fakeStore(): SessionStore {
  return {
    load: async () => ({ session: null, messages: [], lastSeq: -1 }),
    listSessions: async () => [],
    subscribe: () => () => {},
  } as unknown as SessionStore
}

interface Harness {
  service: RemoteService
  dir: string
  states: RemoteState[]
}

const live: RemoteService[] = []
let counter = 0

function makeService(overrides: Partial<RemoteServiceDeps> = {}, port = 0): Harness {
  const dir = overrides.dir ?? tempDir('ari-remote-')
  const states: RemoteState[] = []
  const service = new RemoteService(
    {
      engine: fakeEngine(),
      store: fakeStore(),
      dir,
      driverKinds: () => ['claude'],
      defaultPermissionMode: () => 'ask',
      defaultDriverKind: () => 'claude',
      hasProject: async () => true,
      listProjects: async () => [{ id: 'proj_1', name: 'Ari' }],
      listModels: async () => [],
      // Distinct per service so a restart is a different gateway identity.
      mintSessionId: () => `sess_${++counter}`,
      clientOrigin: () => null,
      allowedOrigins: () => [ALLOWED],
      onChange: (state) => states.push(state),
      ...overrides,
    },
    { port },
  )
  live.push(service)
  return { service, dir, states }
}

afterEach(async () => {
  await Promise.all(live.splice(0).map((service) => service.stop()))
})

it('omits resource sampling for inventory and shares explicit local Auto sampling with host readers', async () => {
  const resources = vi.fn(async () => ({
    status: 'available' as const,
    sampledAt: 1000,
    cpuUtilization: 0.2,
    cpuCount: 4,
    availableMemoryBytes: 4 * 1024 ** 3,
    totalMemoryBytes: 8 * 1024 ** 3,
    reason: null,
  }))
  const { service } = makeService({
    desktop: {
      projects: async () => [],
      resources,
      createSession: async () => ({ sessionId: 'unused' }),
      stopChildren: async () => ({ stopped: 0 }),
      version: () => ({
        ariVersion: 'fixture',
        protocolVersion: 1,
        hostingMode: 'desktop',
        update: {
          supported: false,
          reason: 'Manual only.',
          availableVersion: null,
          stagedVersion: null,
          guidance: 'Update Ari here.',
        },
      }),
      resume: {
        get: async () => ({ at: null }),
        schedule: async (_id, at) => ({ at }),
        cancel: async () => ({ cancelled: false }),
      },
      scm: {
        summary: async () => ({ ok: false, error: { code: 'unsupported', message: 'Fixture' } }),
        status: async () => ({ ok: false, error: { code: 'unsupported', message: 'Fixture' } }),
        review: async () => ({ ok: false, error: { code: 'unsupported', message: 'Fixture' } }),
        diff: async () => ({ ok: false, error: { code: 'unsupported', message: 'Fixture' } }),
      },
    },
  })
  expect((await service.localSnapshot()).resources).toMatchObject({
    status: 'unavailable',
    sampledAt: null,
  })
  expect((await service.localSnapshot({ sampleResources: false })).resources.status).toBe(
    'unavailable',
  )
  expect(resources).not.toHaveBeenCalled()
  expect((await service.localSnapshot({ sampleResources: true })).resources).toEqual(
    await resources(),
  )
  expect(resources).toHaveBeenCalledTimes(2)
})

async function call(
  origin: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ALLOWED, ...headers },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

/** Walks a device through the pairing handshake the phone performs. */
async function pair(
  service: RemoteService,
  key: ReturnType<typeof deviceKey>,
  projectIds: string[] = ['proj_1'],
  method: 'tailscale' | 'connect' = 'tailscale',
): Promise<string> {
  const invited = service.invite(method)
  const invitationId = invited.invitation?.invitationId
  if (invitationId === undefined) throw new Error('expected an invitation')
  const origin = invited.origin
  if (origin === null) throw new Error('expected a running gateway')

  const registered = await call(origin, '/pair/request', {
    invitationId,
    displayName: 'Pixel',
    publicKey: key.jwk,
  })
  const nonce = (registered.body['result'] as Record<string, unknown>)['nonce'] as string
  service.approve(invitationId, service.state().pending?.confirmationCode ?? '', projectIds)
  const redeemed = await call(origin, '/pair/redeem', {
    invitationId,
    nonce,
    signature: key.sign(nonce),
  })
  const token = (redeemed.body['result'] as Record<string, unknown> | undefined)?.['token']
  if (typeof token !== 'string')
    throw new Error(`expected a token, got ${JSON.stringify(redeemed.body)}`)
  return token
}

describe('remote security persistence failures', () => {
  it('migrates legacy grants before constructor publication and preserves terminal choice', async () => {
    const dir = tempDir('ari-legacy-grants-')
    writeFileSync(
      join(dir, 'devices.json'),
      JSON.stringify({
        devices: [
          {
            deviceId: 'legacy-device',
            displayName: 'Phone',
            projectIds: ['saved'],
            pairedAt: 1,
            lastSeenAt: null,
            allowTerminal: true,
            publicKey: deviceKey().jwk,
          },
        ],
        revoked: [],
      }),
    )
    const { service } = makeService({ dir })
    expect(service.state().devices[0]).toMatchObject({
      allProjects: true,
      projectIds: ['saved'],
      allowTerminal: true,
    })
    expect(JSON.parse(readFileSync(join(dir, 'devices.json'), 'utf8')).devices[0].allProjects).toBe(
      true,
    )
    expect((await service.start()).enabled).toBe(true)
    expect(service.state().devices[0]?.projectIds).toEqual(['proj_1'])
  })

  function failDeviceWrites() {
    const rename = fs.renameSync
    return vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (basename(String(to)) === 'devices.json')
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      rename(from, to)
    })
  }

  it('does not issue an approved device token when saving its record fails', async () => {
    const { service, dir } = makeService()
    await service.start()
    const failure = failDeviceWrites()
    await expect(pair(service, deviceKey())).rejects.toThrow('internal_error')
    expect(service.state().error).toContain('Could not save')
    failure.mockRestore()
    await service.stop()
    const restarted = makeService({ dir }).service
    expect((await restarted.start()).devices).toEqual([])
  })

  it.each(['revoke', 'terminal'] as const)(
    'propagates failed %s withdrawal, denies runtime access and saves an explicit retry before restart',
    async (action) => {
      const { service, dir } = makeService()
      const origin = (await service.start()).origin!
      const key = deviceKey()
      const token = await pair(service, key)
      const id = service.state().devices[0]!.deviceId
      service.updateDeviceGrants(id, ['proj_1'], true)
      const saved = readFileSync(join(dir, 'devices.json'), 'utf8')
      const failure = failDeviceWrites()
      const withdraw = () =>
        action === 'revoke'
          ? service.revokeDevice(id)
          : service.updateDeviceGrants(id, ['proj_1'], false)
      expect(withdraw).toThrow('Could not save remote security state')
      expect(readFileSync(join(dir, 'devices.json'), 'utf8')).toBe(saved)
      expect(
        (await call(origin, '/query', { op: 'session.list' }, { authorization: `Bearer ${token}` }))
          .status,
      ).toBe(401)
      const challenge = await call(origin, '/device/challenge', { deviceId: id })
      const nonce = (challenge.body['result'] as { nonce: string }).nonce
      expect(
        (
          await call(origin, '/device/authorize', {
            deviceId: id,
            nonce,
            signature: key.sign(nonce),
          })
        ).status,
      ).toBe(403)
      failure.mockRestore()
      withdraw()
      await service.stop()
      expect((await service.start()).enabled).toBe(false)
      const restarted = makeService({ dir }).service
      const state = await restarted.start()
      expect(state.enabled).toBe(true)
      if (action === 'revoke') expect(state.devices).toEqual([])
      else expect(state.devices[0]?.allowTerminal).toBe(false)
    },
  )

  it('blocks unreadable device records rather than treating them as missing', async () => {
    const read = fs.readFileSync
    const denied = vi.spyOn(fs, 'readFileSync').mockImplementation(((
      ...args: Parameters<typeof fs.readFileSync>
    ) => {
      if (String(args[0]).endsWith('devices.json'))
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      return read(...args)
    }) as typeof fs.readFileSync)
    const { service } = makeService()
    expect((await service.start()).enabled).toBe(false)
    expect(service.state().error).toContain('security records')
    denied.mockRestore()
  })

  it.each(['corrupt', 'unreadable'] as const)(
    'blocks a %s command history before listener publication',
    async (mode) => {
      const { service, dir } = makeService()
      writeFileSync(join(dir, 'idempotency.json'), mode === 'corrupt' ? 'broken' : '[]')
      const read = fs.readFileSync
      const denied =
        mode === 'unreadable'
          ? vi.spyOn(fs, 'readFileSync').mockImplementation(((
              ...args: Parameters<typeof fs.readFileSync>
            ) => {
              if (String(args[0]).endsWith('idempotency.json'))
                throw Object.assign(new Error('denied'), { code: 'EACCES' })
              return read(...args)
            }) as typeof fs.readFileSync)
          : null
      expect((await service.start()).enabled).toBe(false)
      expect(service.state().error).not.toBeNull()
      denied?.mockRestore()
    },
  )
})

describe('remote service lifecycle', () => {
  it('preserves corrupt host identity and refuses both listeners without aborting local startup', async () => {
    const dir = tempDir('ari-identity-corrupt-')
    const path = join(dir, 'identity.json')
    writeFileSync(path, '{broken')
    const { service } = makeService({ dir })
    expect(service.state()).toMatchObject({
      enabled: false,
      origin: null,
      error: expect.stringMatching(/host identity/),
    })
    expect(await service.start()).toMatchObject({
      enabled: false,
      origin: null,
      error: expect.stringMatching(/preserved/),
    })
    expect(
      await service.startManaged({
        port: 0,
        issuer: 'https://broker.test',
        hostname: 'host.test',
        computerId: 'host',
        verifier: () => null,
      }),
    ).toBeNull()
    expect(service.invite().invitation).toBeNull()
    expect(readFileSync(path, 'utf8')).toBe('{broken')
  })

  it('keeps this computer usable without a keyring, and says why phones cannot connect', async () => {
    const { service, dir } = makeService({
      routeSigning: { secretBox: () => null, servedOrigins: () => [] },
    })
    expect((await service.localSnapshot()).models).toBeDefined()
    expect(await service.start(0)).toMatchObject({
      enabled: false,
      error: expect.stringMatching(/keyring/) as string,
    })
    const managed = { port: 0, issuer: 'https://x.test', hostname: 'x.test', computerId: 'c' }
    expect(await service.startManaged({ ...managed, verifier: () => null })).toBeNull()
    expect(service.running).toBe(false)
    expect(fs.readdirSync(dir)).not.toContain('host-signing.json')
  })

  it('refuses to host with an unpersisted first identity after a write failure', async () => {
    const dir = tempDir('ari-identity-write-')
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw new Error('fixture first identity write failure')
    })
    const { service } = makeService({ dir })
    expect(service.state().error).toMatch(/host identity/)
    expect(await service.start()).toMatchObject({ enabled: false, origin: null })
    expect(
      await service.startManaged({
        port: 0,
        issuer: 'https://broker.test',
        hostname: 'host.test',
        computerId: 'host',
        verifier: () => null,
      }),
    ).toBeNull()
    expect(fs.readdirSync(dir)).not.toContain('identity.json')
    expect(service.state().error).not.toMatch(/fixture/)
  })

  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => {
      resolve = done
    })
    return { promise, resolve }
  }

  const managedOptions = {
    port: 0,
    issuer: 'https://connect.example',
    hostname: 'computer.tunnel.example',
    computerId: 'computer',
    verifier: () => null,
  }

  it('shares duplicate starts while project loading is delayed', async () => {
    const projects = deferred<{ id: string; name: string }[]>()
    const createGateway = vi.fn(createRemoteGateway)
    const { service } = makeService({ listProjects: () => projects.promise, createGateway })
    const first = service.start()
    expect(service.start()).toBe(first)
    projects.resolve([{ id: 'proj_1', name: 'Ari' }])
    const ready = await first
    expect(ready.enabled).toBe(true)
    expect(createGateway).toHaveBeenCalledOnce()
  })

  it('stop waits for and cancels project loading before a listener is created', async () => {
    const projects = deferred<{ id: string; name: string }[]>()
    const entered = deferred<void>()
    const createGateway = vi.fn(createRemoteGateway)
    const { service } = makeService({
      listProjects: () => {
        entered.resolve()
        return projects.promise
      },
      createGateway,
    })
    const starting = service.start()
    await entered.promise
    let stopped = false
    const stopping = service.stop().then(() => {
      stopped = true
    })
    await Promise.resolve()
    expect(stopped).toBe(false)
    projects.resolve([])
    await Promise.all([starting, stopping])
    expect(createGateway).not.toHaveBeenCalled()
    expect(service.running).toBe(false)
  })

  it('closes a cancelled listener that finishes binding after stop', async () => {
    const bound = deferred<RemoteGateway>()
    const release = deferred<void>()
    const { service } = makeService({
      createGateway: async (options) => {
        const gateway = await createRemoteGateway(options)
        bound.resolve(gateway)
        await release.promise
        return gateway
      },
    })
    const starting = service.start()
    const gateway = await bound.promise
    const stopping = service.stop()
    release.resolve()
    await Promise.all([starting, stopping])
    expect(service.running).toBe(false)
    await expect(
      fetch(`${gateway.origin}/info`, { headers: { origin: ALLOWED } }),
    ).rejects.toThrow()
  })

  it.each(['managed', 'shutdown'] as const)(
    'fences delayed managed binding during %s stop',
    async (mode) => {
      const bound = deferred<RemoteGateway>()
      const release = deferred<void>()
      const { service } = makeService({
        createGateway: async (options) => {
          const gateway = await createRemoteGateway(options)
          if (options.managedAccess !== undefined) {
            bound.resolve(gateway)
            await release.promise
          }
          return gateway
        },
      })
      await service.start()
      const local = service.state().origin
      const starting = service.startManaged(managedOptions)
      expect(service.startManaged(managedOptions)).toBe(starting)
      const gateway = await bound.promise
      const stopping = mode === 'managed' ? service.stopManaged() : service.stop()
      release.resolve()
      expect(await starting).toBeNull()
      await stopping
      expect(service.state().clientUrl).toBeNull()
      await expect(
        fetch(`${gateway.origin}/info`, { headers: { origin: 'https://connect.example' } }),
      ).rejects.toThrow()
      expect(service.running).toBe(mode === 'managed')
      if (mode === 'shutdown')
        await expect(fetch(`${local}/info`, { headers: { origin: ALLOWED } })).rejects.toThrow()
    },
  )

  it('does not resurrect a queued managed start after shutdown cancels local startup', async () => {
    const projects = deferred<{ id: string; name: string }[]>()
    const entered = deferred<void>()
    const createGateway = vi.fn(createRemoteGateway)
    const { service } = makeService({
      listProjects: () => {
        entered.resolve()
        return projects.promise
      },
      createGateway,
    })
    const starting = service.startManaged(managedOptions)
    await entered.promise
    const stopping = service.stop()
    projects.resolve([])
    expect(await starting).toBeNull()
    await stopping
    expect(createGateway).not.toHaveBeenCalled()
    expect(service.running).toBe(false)
  })

  it('refreshes managed registrations with new projects without registering local-only devices', async () => {
    const projects = [{ id: 'proj_1', name: 'Ari' }]
    const { service } = makeService({ listProjects: async () => projects })
    await service.start()
    await pair(service, deviceKey())
    await service.startManaged({
      port: 0,
      issuer: 'https://connect.example',
      hostname: 'computer.tunnel.example',
      computerId: 'computer',
      verifier: () => null,
    })
    await pair(service, deviceKey(), [], 'connect')
    const managedDevice = service.state().devices[1]
    expect(service.pairedRecords().devices.map((device) => device.deviceId)).toEqual([
      managedDevice?.deviceId,
    ])
    projects.push({ id: 'future', name: 'New project' })
    const refreshed = await service.currentPairedRecords()
    expect(refreshed.devices).toHaveLength(1)
    expect(refreshed.devices[0]).toMatchObject({
      deviceId: managedDevice?.deviceId,
      allProjects: true,
      projectIds: ['proj_1', 'future'],
    })
  })

  it('is off until it is started, and says where it listens once it is', async () => {
    const { service } = makeService()
    expect(service.state().enabled).toBe(false)
    expect(service.state().origin).toBeNull()

    const state = await service.start()
    expect(state.enabled).toBe(true)
    expect(state.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('reports why it could not start rather than claiming to be on', async () => {
    const first = makeService()
    await first.service.start()
    const taken = first.service.state().origin
    if (taken === null) throw new Error('expected an origin')
    const port = Number(new URL(taken).port)

    // A second desktop on the same port: the user is told, and the panel does
    // not show a QR code for a listener that is not there.
    const second = makeService({}, port)
    const state = await second.service.start()
    expect(state.enabled).toBe(false)
    expect(state.error).toMatch(/another copy of Ari, is using the port/)
  })

  it('closes the listener when remote access is turned off', async () => {
    const { service } = makeService()
    const started = await service.start()
    const origin = started.origin
    if (origin === null) throw new Error('expected an origin')

    await service.stop()
    expect(service.state().enabled).toBe(false)
    await expect(call(origin, '/info', {})).rejects.toThrow()
  })

  it('announces every state change it makes', async () => {
    const { service, states } = makeService()
    await service.start()
    service.invite()
    expect(states.length).toBeGreaterThanOrEqual(2)
    expect(states[states.length - 1]?.invitation).not.toBeNull()
  })

  it('withdraws the approval prompt and the used code once a phone pairs', async () => {
    const key = deviceKey()
    const { service } = makeService()
    await service.start()
    await pair(service, key)

    // The prompt answered itself: leaving it up invites Approve clicks that
    // can only fail as conflicts, and the code must not be scanned twice.
    expect(service.state().pending).toBeNull()
    expect(service.state().invitation).toBeNull()
    expect(service.state().devices).toHaveLength(1)
  })

  it('keeps a phone that paired before a restart', async () => {
    const key = deviceKey()
    const first = makeService()
    await first.service.start()
    await pair(first.service, key)
    const deviceId = first.service.state().devices[0]?.deviceId
    await first.service.stop()

    // A restart: same records directory, a new process's worth of state.
    const second = new RemoteService(
      {
        engine: fakeEngine(),
        store: fakeStore(),
        dir: first.dir,
        driverKinds: () => ['claude'],
        defaultPermissionMode: () => 'ask',
        defaultDriverKind: () => 'claude',
        hasProject: async () => true,
        listProjects: async () => [{ id: 'proj_1', name: 'Ari' }],
        listModels: async () => [],
        mintSessionId: () => `sess_${++counter}`,
        clientOrigin: () => null,
        allowedOrigins: () => [ALLOWED],
      },
      { port: 0 },
    )
    live.push(second)

    expect(second.state().devices.map((device) => device.deviceId)).toEqual([deviceId])
    expect(second.state().devices[0]?.projectIds).toEqual(['proj_1'])
  })

  it('writes no token to disk', async () => {
    const key = deviceKey()
    const { service, dir } = makeService()
    await service.start()
    const token = await pair(service, key)

    const written = readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('')
    // The durable credential is the device key the phone holds. A copy of the
    // desktop's directory must not be a working credential of its own.
    expect(written).not.toContain(token)
    expect(written).toContain('dev_')
  })

  it('blocks remote startup over corrupt device records while keeping the desktop state readable', async () => {
    const { service, dir } = makeService()
    await service.start()
    await service.stop()
    writeFileSync(join(dir, 'devices.json'), '{ not json', 'utf8')

    const state = await service.start()
    expect(state.enabled).toBe(false)
    expect(state.devices).toEqual([])
    expect(state.error).toContain('security records')
  })
})

describe('remote service pairing decisions', () => {
  it('holds an invitation single-use and lets the user deny one', async () => {
    const { service } = makeService()
    await service.start()
    const key = deviceKey()
    const invited = service.invite()
    const invitationId = invited.invitation?.invitationId
    const origin = invited.origin
    if (invitationId === undefined || origin === null) throw new Error('expected an invitation')

    const registered = await call(origin, '/pair/request', {
      invitationId,
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    const nonce = (registered.body['result'] as Record<string, unknown>)['nonce'] as string

    service.deny(invitationId)
    const redeemed = await call(origin, '/pair/redeem', {
      invitationId,
      nonce,
      signature: key.sign(nonce),
    })
    expect(redeemed.status).toBe(409)
    expect(service.state().devices).toEqual([])
  })

  it('shows the pending device and the code both screens display', async () => {
    const { service } = makeService()
    await service.start()
    const invited = service.invite()
    const invitationId = invited.invitation?.invitationId
    const origin = invited.origin
    if (invitationId === undefined || origin === null) throw new Error('expected an invitation')

    await call(origin, '/pair/request', {
      invitationId,
      displayName: 'Pixel 9',
      publicKey: deviceKey().jwk,
    })

    // The prompt appears because a device asked, not because a timer looked.
    const pending = service.state().pending
    expect(pending?.displayName).toBe('Pixel 9')
    expect(pending?.confirmationCode).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/)
  })

  it('does not pair a device that replaced the one the user approved', async () => {
    const { service } = makeService()
    await service.start()
    const invited = service.invite()
    const invitationId = invited.invitation?.invitationId
    const origin = invited.origin
    if (invitationId === undefined || origin === null) throw new Error('expected an invitation')

    await call(origin, '/pair/request', {
      invitationId,
      displayName: 'Pixel 9',
      publicKey: deviceKey().jwk,
    })
    const seen = service.state().pending?.confirmationCode
    if (seen === undefined) throw new Error('expected a device to be asking')

    // Someone who photographed the QR registers their own key as the user
    // reaches for Approve.
    const intruder = deviceKey()
    const swapped = await call(origin, '/pair/request', {
      invitationId,
      displayName: 'Pixel 9',
      publicKey: intruder.jwk,
    })
    const nonce = (swapped.body['result'] as Record<string, unknown>)['nonce'] as string

    const state = service.approve(invitationId, seen, ['proj_1'], true)

    // The approval named a code that is no longer the one waiting, so the
    // prompt stays up showing the device that is asking now.
    expect(state.pending?.confirmationCode).toBeDefined()
    expect(state.pending?.confirmationCode).not.toBe(seen)
    const redeemed = await call(origin, '/pair/redeem', {
      invitationId,
      nonce,
      signature: intruder.sign(nonce),
    })
    expect(redeemed.status).toBe(409)
    expect(service.state().devices).toEqual([])
  })

  it('grants all projects, and revokes on request', async () => {
    const { service } = makeService()
    await service.start()
    const key = deviceKey()
    const token = await pair(service, key, ['proj_alpha'])

    const origin = service.state().origin
    if (origin === null) throw new Error('expected a running gateway')
    const listing = await call(
      origin,
      '/query',
      { op: 'session.list' },
      { authorization: `Bearer ${token}` },
    )
    expect(listing.status).toBe(200)

    const deviceId = service.state().devices[0]?.deviceId
    if (deviceId === undefined) throw new Error('expected a paired device')
    service.revokeDevice(deviceId)
    expect(service.state().devices).toEqual([])

    // The credential the phone holds stops working the moment the user says so.
    const afterRevoke = await call(
      origin,
      '/query',
      { op: 'session.list' },
      { authorization: `Bearer ${token}` },
    )
    expect(afterRevoke.status).toBe(401)
  })

  it('files a push subscription under the calling device and drops it with the device', async () => {
    let saved: string | undefined
    const push = new RemotePush({
      storage: { read: () => saved, write: (contents) => void (saved = contents) },
      store: fakeStore(),
      devices: () => service.pushDevices(),
      ariaEnabled: () => false,
    })
    const { service } = makeService({ push })
    expect(service.pushDevices()).toEqual([])
    await service.start()
    const token = await pair(service, deviceKey())
    const origin = service.state().origin
    if (origin === null) throw new Error('expected a running gateway')
    const deviceId = service.state().devices[0]?.deviceId
    if (deviceId === undefined) throw new Error('expected a paired device')
    const auth = { authorization: `Bearer ${token}` }

    const info = await fetch(`${origin}/info`, { headers: { origin: ALLOWED } })
    expect(
      ((await info.json()) as { result: { capabilities: string[] } }).result.capabilities,
    ).toEqual(expect.arrayContaining(['push.key', 'push.subscribe', 'push.unsubscribe']))
    const key = await call(origin, '/query', { op: 'push.key' }, auth)
    expect(key.body).toMatchObject({ ok: true, result: { publicKey: push.publicKey() } })
    expect((await call(origin, '/query', { op: 'push.key' })).status).toBe(401)

    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    }
    const envelope = { clientCommandId: 'c-push', idempotencyKey: 'push-key-0001' }
    // An id in the body is not a field this command has; the caller is the device.
    const forged = await call(
      origin,
      '/command',
      { op: 'push.subscribe', ...subscription, ...envelope, deviceId: 'dev_other' },
      auth,
    )
    expect(forged.status).toBe(400)
    const insecure = await call(
      origin,
      '/command',
      { op: 'push.subscribe', ...subscription, endpoint: 'http://push.example.net/x', ...envelope },
      auth,
    )
    expect(insecure.status).toBe(400)
    expect(push.subscribed(deviceId)).toBe(false)

    const accepted = await call(
      origin,
      '/command',
      { op: 'push.subscribe', ...subscription, ...envelope },
      auth,
    )
    expect(accepted.body).toMatchObject({ ok: true, result: { accepted: true } })
    expect(push.subscribed(deviceId)).toBe(true)
    expect(service.pushDevices()).toEqual([{ deviceId, allProjects: true, projectIds: ['proj_1'] }])

    service.revokeDevice(deviceId)
    expect(push.subscribed(deviceId)).toBe(false)
    expect(service.pushDevices()).toEqual([])
  })

  it("edits a paired device's grants, persisted across a restart, and refuses an unknown device", async () => {
    const { service, dir } = makeService()
    await service.start()
    await pair(service, deviceKey(), ['proj_1'])
    const deviceId = service.state().devices[0]?.deviceId
    if (deviceId === undefined) throw new Error('expected a paired device')

    const updated = service.updateDeviceGrants(deviceId, ['proj_1', 'proj_2'], true)
    expect(updated.devices[0]?.allProjects).toBe(true)
    expect(updated.devices[0]?.allowTerminal).toBe(true)

    await service.stop()

    // A restart: same records directory, a new process's worth of state.
    const { service: second } = makeService({ dir })
    expect(second.state().devices[0]).toMatchObject({
      deviceId,
      allProjects: true,
      allowTerminal: true,
    })
    expect(() => second.updateDeviceGrants('dev_missing', [], false)).toThrow()
    second.revokeDevice(deviceId)
    expect(() => second.updateDeviceGrants(deviceId, [], false)).toThrow()
  })

  it('reports a revoked device as revoked when it comes back', async () => {
    const { service } = makeService()
    await service.start()
    const key = deviceKey()
    await pair(service, key)
    const deviceId = service.state().devices[0]?.deviceId
    if (deviceId === undefined) throw new Error('expected a paired device')
    service.revokeDevice(deviceId)

    const origin = service.state().origin
    if (origin === null) throw new Error('expected a running gateway')
    const challenge = await call(origin, '/device/challenge', { deviceId })
    const nonce = (challenge.body['result'] as Record<string, unknown>)['nonce'] as string
    const authorized = await call(origin, '/device/authorize', {
      deviceId,
      nonce,
      signature: key.sign(nonce),
    })
    // "Your access was withdrawn" is a different sentence on the phone from
    // "this desktop does not know you", and only one of them invites a re-pair.
    expect(authorized.status).toBe(403)
    expect((authorized.body['error'] as Record<string, unknown>)['code']).toBe('access_revoked')
  })

  it('does nothing when asked to invite while the gateway is off', () => {
    const { service } = makeService()
    // No listener means no address for the QR code to name, and handing out an
    // invitation that can never be redeemed would be a lie on screen.
    expect(service.invite().invitation).toBeNull()
  })
})

describe('remote service addressing', () => {
  it('offers no QR code until an address a phone can reach exists', async () => {
    const { service } = makeService()
    const state = await service.start()
    // Loopback is the phone's own loopback, so there is nothing to show yet.
    expect(state.clientUrl).toBeNull()
  })

  it('encodes the reachable address and keeps the invitation in the fragment', async () => {
    const { service } = makeService({ clientOrigin: () => 'https://ari.tailnet.ts.net' })
    await service.start()
    const state = service.invite()
    expect(state.clientUrl).toBe('https://ari.tailnet.ts.net')
    expect(state.invitation?.url).toMatch(/^https:\/\/ari\.tailnet\.ts\.net\/#pair=inv_/)
  })

  it('shows a code an installed app can type, until wrong guesses disable it', async () => {
    const { service } = makeService({ clientOrigin: () => 'https://ari.tailnet.ts.net' })
    const started = await service.start()
    const invited = service.invite()
    expect(invited.invitation?.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)

    for (let attempt = 0; attempt < 9; attempt++) {
      await fetch(`${started.origin}/pair/resolve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ALLOWED },
        body: JSON.stringify({ code: '0000-0000' }),
      })
    }
    // The QR still works, so the invitation stays; only the typed code is gone.
    expect(service.state().invitation?.code).toBeNull()
    expect(service.state().invitation?.url).toBe(invited.invitation?.url)
  })

  it('lets the allowed origins grow without restarting the listener', async () => {
    const origins: string[] = [ALLOWED]
    const { service } = makeService({ allowedOrigins: () => [...origins] })
    const state = await service.start()
    const origin = state.origin
    if (origin === null) throw new Error('expected a running gateway')
    const token = await pair(service, deviceKey())

    // Enabling Tailscale adds its origin to a gateway that is already serving;
    // restarting it would drop every phone's token mid-session.
    const before = await call(
      origin,
      '/info',
      {},
      { origin: 'https://ari.tailnet.ts.net', authorization: `Bearer ${token}` },
    )
    expect(before.status).toBe(403)
    origins.push('https://ari.tailnet.ts.net')
    const after = await call(
      origin,
      '/info',
      {},
      { origin: 'https://ari.tailnet.ts.net', authorization: `Bearer ${token}` },
    )
    expect(after.status).toBe(200)
  })
})

describe('remote service internet link', () => {
  const LINK = 'https://one.trycloudflare.com'

  async function linked(origin: string | null = LINK) {
    const old = new Set<string>()
    const onDevice = vi.fn()
    const harness = makeService({
      link: {
        state: () => ({
          current: null,
          next: null,
          port: 8790,
          custom: { address: null, hasToken: false },
        }),
        origin: () => origin,
        isOld: (deviceId) => old.has(deviceId),
      },
    })
    await harness.service.start()
    const port = await harness.service.startLink({
      port: 0,
      allowedOrigins: () => [LINK],
      onDevice,
    })
    return { ...harness, old, onDevice, port, base: `http://127.0.0.1:${port}` }
  }

  it('pairs a phone that comes in by the link, and by nothing else', async () => {
    const { service, base, onDevice, old } = await linked()
    const key = deviceKey()
    const invitationId = service.invite('link').invitation?.invitationId ?? ''
    expect(service.state().invitation?.url).toBe(`${LINK}/#pair=${invitationId}`)
    const body = { invitationId, displayName: 'Pixel', publicKey: key.jwk }
    // The private listener's own origins mean nothing on the public one.
    expect((await call(base, '/pair/request', body)).status).toBe(403)

    const asked = await call(base, '/pair/request', body, { origin: LINK })
    const nonce = (asked.body['result'] as Record<string, unknown>)['nonce'] as string
    const redeem = { invitationId, nonce, signature: key.sign(nonce) }
    const early = await call(base, '/pair/redeem', redeem, { origin: LINK })
    expect(early.body['result']).toBeUndefined()
    service.approve(invitationId, service.state().pending?.confirmationCode ?? '', ['proj_1'])
    const redeemed = await call(base, '/pair/redeem', redeem, { origin: LINK })
    const token = (redeemed.body['result'] as Record<string, unknown>)['token'] as string
    const info = await call(base, '/info', {}, { origin: LINK, authorization: `Bearer ${token}` })
    expect(info.status).toBe(200)

    const deviceId = service.state().devices[0]?.deviceId ?? ''
    expect(onDevice).toHaveBeenCalledWith(deviceId, LINK)
    expect(service.state().devices[0]?.oldLink).toBeUndefined()
    old.add(deviceId)
    expect(service.state().devices[0]?.oldLink).toBe(true)
  })

  it('makes a code useless once it is no longer on screen', async () => {
    const { service, base } = await linked()
    const ask = (invitationId: string) =>
      call(
        base,
        '/pair/request',
        { invitationId, displayName: 'Pixel', publicKey: deviceKey().jwk },
        { origin: LINK },
      )
    const cancelled = service.invite('link').invitation?.invitationId ?? ''
    service.cancelInvite()
    expect((await ask(cancelled)).body['result']).toBeUndefined()
    const replaced = service.invite('link').invitation?.invitationId ?? ''
    const shown = service.invite('link').invitation?.invitationId ?? ''
    expect((await ask(replaced)).body['result']).toBeUndefined()
    expect(service.state().pending).toBeNull()
    expect((await ask(shown)).body['result']).toBeDefined()
  })

  it('shows no code before the link answers, and closes with phone access', async () => {
    const { service, base } = await linked(null)
    expect(service.invite('link').invitation).toBeNull()
    await service.stop()
    await expect(fetch(`${base}/api/identity`)).rejects.toThrow()
    await expect(
      service.startLink({ port: 0, allowedOrigins: () => [LINK], onDevice: vi.fn() }),
    ).rejects.toThrow('Phone access is off.')
  })
})

describe('remote service host wiring', () => {
  it('accepts OpenCode after hydration without restarting the running gateway', async () => {
    let kinds: DriverKind[] = ['ari-core']
    const engine = fakeEngine()
    const created = vi.spyOn(engine, 'createSession')
    const { service } = makeService({
      engine,
      driverKinds: () => kinds,
      listModels: async () => [
        { driverKind: 'opencode', models: [{ id: 'default', label: 'CLI default' }] },
      ],
    })
    const origin = (await service.start()).origin
    if (origin === null) throw new Error('Gateway did not start')
    const token = await pair(service, deviceKey())
    const create = {
      op: 'session.create',
      projectId: 'proj_1',
      driverKind: 'opencode',
      modelId: 'default',
      clientCommandId: 'c-1',
      idempotencyKey: 'before-hydration-key',
    }
    expect(
      (await call(origin, '/command', create, { authorization: `Bearer ${token}` })).status,
    ).toBe(400)
    kinds = ['ari-core', 'opencode']
    expect(
      (
        await call(
          origin,
          '/command',
          { ...create, idempotencyKey: 'after-hydration-key' },
          { authorization: `Bearer ${token}` },
        )
      ).status,
    ).toBe(200)
    expect(created).toHaveBeenCalledWith(
      expect.objectContaining({ driverKind: 'opencode', modelId: null }),
    )
    expect(service.state().origin).toBe(origin)
  })
  it('master disable closes both listeners while managed origins cannot use the Tailscale listener', async () => {
    const { service } = makeService({
      push: {
        publicKey: () => 'B'.repeat(87),
        subscribe: () => true,
        unsubscribe: () => undefined,
        retain: () => undefined,
      },
    })
    const local = (await service.start()).origin
    const port = await service.startManaged({
      port: 0,
      issuer: 'https://connect.example',
      hostname: 'computer.tunnel.example',
      computerId: 'computer',
      verifier: () => null,
    })
    if (local === null || port === null) throw new Error('Listeners did not start')
    const managed = `http://127.0.0.1:${port}`
    const info = await fetch(`${managed}/info`, { headers: { origin: 'https://connect.example' } })
    expect(info.status).toBe(200)
    const { result } = (await info.json()) as { result: { capabilities: string[] } }
    expect(result.capabilities.filter((capability) => capability.startsWith('push.'))).toEqual([])
    expect(
      (await fetch(`${local}/info`, { headers: { origin: 'https://connect.example' } })).status,
    ).toBe(403)
    expect(service.invite('connect').invitation?.url).toContain(
      'https://connect.example/?computer=computer#pair=',
    )
    await service.stop()
    await expect(fetch(`${local}/info`)).rejects.toThrow()
    await expect(fetch(`${managed}/info`)).rejects.toThrow()
    expect(service.running).toBe(false)
  })
  it('serves the built PWA from the gateway, same-origin with the API', async () => {
    const build = tempDir('ari-pwa-')
    writeFileSync(join(build, 'index.html'), '<!doctype html><title>Ari Remote</title>', 'utf8')
    const { service } = makeService({ webRoot: () => build })
    const started = await service.start()
    const origin = started.origin
    if (origin === null) throw new Error('expected a running gateway')

    // A phone under Tailscale opens the tailnet address, which proxies to this
    // listener; the shell it gets is the app that then calls the API beside it.
    const page = await fetch(`${origin}/`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Ari Remote')
  })

  it('refuses a command for an unknown session even with all-project access', async () => {
    const engine = fakeEngine()
    const dispatch = vi.spyOn(engine, 'dispatch')
    const { service } = makeService({ engine })
    await service.start()
    const token = await pair(service, deviceKey(), [])

    const origin = service.state().origin
    if (origin === null) throw new Error('expected a running gateway')
    const refused = await call(
      origin,
      '/command',
      {
        op: 'session.prompt',
        sessionId: 'sess_someone_elses',
        text: 'hello',
        clientCommandId: 'c-1',
        idempotencyKey: 'key-0123456789',
      },
      { authorization: `Bearer ${token}` },
    )

    // All-project access does not create sessions that do not exist.
    expect(refused.status).toBe(404)
    expect(dispatch).not.toHaveBeenCalled()
  })
})

describe('remote service terminals', () => {
  function terminalService(overrides: Partial<RemoteServiceDeps> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'ari-remote-terminal-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const sessions: Record<string, string> = { sess_one: 'proj_1', sess_two: 'proj_2' }
    const store = {
      ...fakeStore(),
      load: async (id: string) => ({
        session: id in sessions ? { id, projectId: sessions[id] } : null,
        messages: [],
        lastSeq: -1,
      }),
    } as unknown as SessionStore
    const engine = { ...fakeEngine(), workspace: async () => root } as unknown as Engine
    const kills: ReturnType<typeof vi.fn>[] = []
    const terminalFactory: PtyFactory = () => {
      const kill = vi.fn()
      kills.push(kill)
      return {
        pid: 2147483647,
        write: () => undefined,
        resize: () => undefined,
        kill,
        onData: () => undefined,
        onExit: () => undefined,
      }
    }
    return {
      ...makeService({ dir: join(root, 'remote'), store, engine, terminalFactory, ...overrides }),
      kills,
    }
  }

  it('rejects a managed terminal delayed past stop and keeps the old host fenced after restart', async () => {
    let managedHost: Parameters<typeof createRemoteGateway>[0]['host'] | undefined
    let release!: (workspace: string) => void
    let entered!: () => void
    const workspace = new Promise<string>((resolve) => {
      release = resolve
    })
    const loading = new Promise<void>((resolve) => {
      entered = resolve
    })
    const { service, kills } = terminalService({
      engine: {
        ...fakeEngine(),
        workspace: () => {
          entered()
          return workspace
        },
      } as unknown as Engine,
      createGateway: async (options) => {
        if (options.managedAccess !== undefined) managedHost = options.host
        return createRemoteGateway(options)
      },
    })
    await service.start()
    await pair(service, deviceKey())
    const id = service.state().devices[0]!.deviceId
    service.updateDeviceGrants(id, ['proj_1'], true)
    const options = {
      port: 0,
      issuer: 'https://connect.example',
      hostname: 'computer.tunnel.example',
      computerId: 'computer',
      verifier: () => null,
    }
    await service.startManaged(options)
    if (managedHost === undefined) throw new Error('expected managed host')
    const oldHost = managedHost
    const caller = {
      deviceId: id,
      projectIds: ['proj_1'],
      allowTerminal: true,
      managedLeaseExpiresAt: Date.now() + 60000,
    }
    const command = {
      op: 'terminal.create' as const,
      sessionId: 'sess_one',
      cols: 80,
      rows: 24,
      clientCommandId: 'delayed',
      idempotencyKey: 'delayed-managed-terminal',
    }
    const pending = oldHost.execute(caller, command)
    await loading
    await service.stopManaged()
    release('.')
    expect(await pending).toMatchObject({ ok: false, code: 'access_revoked' })
    await service.startManaged(options)
    expect(await oldHost.execute(caller, command)).toMatchObject({
      ok: false,
      code: 'access_revoked',
    })
    expect(kills).toHaveLength(0)
  })

  let key = 0
  function open(origin: string, token: string, sessionId: string) {
    return call(
      origin,
      '/command',
      {
        op: 'terminal.create',
        sessionId,
        cols: 80,
        rows: 24,
        clientCommandId: `c-${++key}`,
        idempotencyKey: `terminal-key-${key}-0123456789`,
      },
      { authorization: `Bearer ${token}` },
    )
  }

  it('opens terminals across all projects after explicit terminal approval', async () => {
    const { service, kills } = terminalService()
    const origin = (await service.start()).origin
    if (origin === null) throw new Error('expected a running gateway')
    const token = await pair(service, deviceKey(), ['proj_1'])
    const deviceId = service.state().devices[0]?.deviceId
    if (deviceId === undefined) throw new Error('expected a paired device')
    service.updateDeviceGrants(deviceId, ['proj_1'], true)

    const opened = await open(origin, token, 'sess_one')
    expect(opened.status).toBe(200)
    expect((opened.body['result'] as Record<string, unknown>)['terminalId']).toMatch(/^term_/)

    const refused = await open(origin, token, 'sess_two')
    expect(refused.status).toBe(200)
    expect(kills).toHaveLength(2)
  })

  it.each([false, true])(
    'kills an open terminal once terminal access is withdrawn, including failed persistence=%s',
    async (failSave) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      onTestFinished(() => {
        vi.useRealTimers()
      })
      const { service, kills } = terminalService()
      const origin = (await service.start()).origin
      if (origin === null) throw new Error('expected a running gateway')
      const token = await pair(service, deviceKey(), ['proj_1'])
      const deviceId = service.state().devices[0]?.deviceId
      if (deviceId === undefined) throw new Error('expected a paired device')
      service.updateDeviceGrants(deviceId, ['proj_1'], true)
      expect((await open(origin, token, 'sess_one')).status).toBe(200)

      vi.advanceTimersByTime(1000)
      expect(kills[0]).not.toHaveBeenCalled()

      if (failSave) {
        const rename = fs.renameSync
        const denied = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          if (basename(String(to)) === 'devices.json') throw new Error('disk full')
          rename(from, to)
        })
        expect(() => service.updateDeviceGrants(deviceId, ['proj_2'], false)).toThrow(
          'Could not save',
        )
        denied.mockRestore()
      } else service.updateDeviceGrants(deviceId, ['proj_2'], false)
      await vi.advanceTimersByTimeAsync(1000)
      expect(kills[0]).toHaveBeenCalledOnce()
      expect((await open(origin, token, 'sess_one')).status).toBe(failSave ? 401 : 403)
      expect((await open(origin, token, 'sess_two')).status).toBe(failSave ? 401 : 403)
    },
  )
})
