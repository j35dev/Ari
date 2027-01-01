// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  REMOTE_PROJECT_OPERATIONS,
  remoteCommandEnvelopeSchema,
  type FoundRepositories,
  type ProjectClone,
  type RemoteCommand,
  type RemoteProjectCatalog,
} from '@ari/contracts/remote'
import { ProjectStore } from '@ari/engine/projects'
import type { RemoteCaller } from '@ari/remote-gateway/host'
import { createRemoteGateway, type RemoteGateway } from '@ari/remote-gateway/gateway'
import { PairingService, type PersistedPairing } from '@ari/remote-gateway/pairing'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FoundRepositoryList } from './found-repositories'
import { loadMachineIdentity } from './machine-identity'
import { MachinesService } from './machines'
import { ProjectClones } from './project-clone'
import { createProject } from './project-create'
import { createRemoteHost, type RemoteHostDeps } from './remote-host'
import { repositoryIdentities } from './remote-host-metadata'
import {
  executeRemoteProject,
  queryRemoteProjects,
  type RemoteProjectsHost,
} from './remote-projects'
import { aesGcmSecretBox } from './secret-box'
import { git, gitServer, type GitServer } from './testing/git-server'

let shared: string
let server: GitServer
beforeAll(async () => {
  shared = await realpath(await mkdtemp(join(tmpdir(), 'ari-git-server-')))
  server = await gitServer(shared, ['team/sample.git'])
})
afterAll(async () => {
  await server.close()
  await rm(shared, { recursive: true, force: true, maxRetries: 10 })
})

let root: string
let home: string
let clones: ProjectClones
const cleanup: (() => Promise<unknown> | unknown)[] = []
beforeEach(async () => {
  server.clones = 0
  root = await realpath(await mkdtemp(join(tmpdir(), 'ari-remote-projects-')))
  home = join(root, 'home')
  await mkdir(home)
})
afterEach(async () => {
  server.release()
  for (const close of cleanup.splice(0).reverse()) await close()
  await clones.dispose()
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function services(): { projects: ProjectStore; host: RemoteProjectsHost } {
  const projects = new ProjectStore({ dir: join(root, 'host') })
  const place = () => ({ projects, home, userData: join(root, 'host') })
  const open = async (path: string, name?: string) => {
    const project = await projects.open(path, name)
    repositoryIdentities.forget(project.path)
    return project
  }
  const found = new FoundRepositoryList({
    discover: async () => [],
    roots: async () => [home],
    known: () => projects.load(),
    open,
    identities: repositoryIdentities,
  })
  clones = new ProjectClones({ place, existing: (key) => found.find(key), register: open })
  return {
    projects,
    host: { clones, found, create: (name) => createProject(place(), { name }) },
  }
}

const command = (fields: Record<string, unknown>, key: string = crypto.randomUUID()) =>
  remoteCommandEnvelopeSchema.parse({
    ...fields,
    clientCommandId: `client_${key}`,
    idempotencyKey: key,
  })

describe('a paired machine', { timeout: 60_000 }, () => {
  /** A real gateway and a real client; `legacy` is a host from before these operations. */
  async function paired(legacy = false) {
    const { projects, host: remoteProjects } = services()
    let saved: PersistedPairing | undefined
    let receipts: string | undefined
    const identity = loadMachineIdentity(join(root, 'host'), 'test')
    const start = async (port: number): Promise<RemoteGateway> => {
      await projects.load()
      const pairing = new PairingService({
        ...(saved ? { restored: saved } : {}),
        persist: { save: (state) => (saved = structuredClone(state)) },
        projectIds: () => projects.list().map(({ id }) => id),
      })
      return createRemoteGateway({
        host: createRemoteHost({
          engine: {} as RemoteHostDeps['engine'],
          store: { listSessions: async () => [] } as unknown as RemoteHostDeps['store'],
          driverKinds: [],
          defaultPermissionMode: () => 'ask',
          defaultDriverKind: () => null,
          hasProject: async (id: string) => projects.get(id) !== null,
          listProjects: async () => projects.load(),
          listModels: async () => [],
          pairing,
          mintSessionId: () => 'sess_same',
          desktop: { projects: () => projects.load() } as unknown as NonNullable<
            RemoteHostDeps['desktop']
          >,
          ...(legacy ? {} : { projects: remoteProjects }),
        } as unknown as RemoteHostDeps),
        identity: { ...identity, name: 'Sandbox' },
        port,
        allowedOrigins: () => [],
        pairing,
        idempotency: {
          ...(receipts ? { restore: receipts } : {}),
          persist: (json) => (receipts = json),
        },
      })
    }
    let gateway = await start(0)
    cleanup.push(() => gateway.close())
    const box = aesGcmSecretBox(randomBytes(32))
    const machines = new MachinesService({
      dir: join(root, 'client'),
      secretBox: () => box,
      allowLoopback: true,
      decisionPollMs: 2,
      decisionTimeoutMs: 5000,
    })
    cleanup.push(() => machines.dispose())
    const invite = gateway.pairing.begin(gateway.origin)
    const { id } = await machines.add(`${gateway.origin}/#pair=${invite.invitationId}`)
    await machines.pair({ machineId: id, displayName: 'Desktop' })
    const code = await vi.waitFor(() => {
      const pending = gateway.pairing.pending(invite.invitationId)
      expect(pending).toBeDefined()
      return pending!.confirmationCode
    })
    gateway.pairing.approve(invite.invitationId, code)
    await vi.waitFor(() => expect(machines.pairStatus(id).status).toBe('connected'))
    return {
      projects,
      view: () => machines.list().find((view) => view.id === id)!,
      send: (value: RemoteCommand) => machines.command(id, value),
      clone: (cloneId: string) =>
        machines.query(id, { op: 'project.clone.get', cloneId }) as Promise<ProjectClone | null>,
      found: () => machines.query(id, { op: 'project.found' }) as Promise<FoundRepositories>,
      catalog: () => machines.query(id, { op: 'project.catalog' }) as Promise<RemoteProjectCatalog>,
      connect: () => machines.connect(id),
      stop: () => gateway.close(),
      restart: async () => {
        gateway = await start(gateway.port)
      },
    }
  }
  const done = (machine: { clone: (id: string) => Promise<ProjectClone | null> }, id: string) =>
    vi.waitFor(
      async () => {
        const clone = await machine.clone(id)
        expect(clone?.status).toBe('done')
        return clone!
      },
      { timeout: 20_000, interval: 100 },
    )

  it('clones once for a repeated command and lists the project without a reconnect', async () => {
    const machine = await paired()
    expect(machine.view().identity?.projectsExtension?.operations).toEqual(
      REMOTE_PROJECT_OPERATIONS,
    )
    // The lists an older desktop reads name none of them, or it could not connect.
    const { projectsExtension: _, ...rest } = machine.view().identity!
    expect(JSON.stringify(rest)).not.toContain('project.clone')
    await machine.projects.open(home, 'Home')
    expect((await machine.catalog()).projects).toHaveLength(1)
    const start = command({
      op: 'project.clone',
      cloneId: 'clone-0001',
      url: `${server.origin}/team/sample.git`,
    })
    const replies = [await machine.send(start), await machine.send(start)]
    expect(replies[0]).toMatchObject({ cloneId: 'clone-0001', name: 'sample' })
    const clone = await done(machine, 'clone-0001')
    // The reply was lost and the key with it: the clone's own id still finds it.
    await machine.send(command({ ...start, idempotencyKey: undefined, clientCommandId: undefined }))
    expect(server.clones).toBe(1)
    const { projects } = await machine.catalog()
    expect(
      projects.map(({ name, repositoryIdentity }) => [name, repositoryIdentity?.displayName]),
    ).toEqual([
      ['Home', undefined],
      ['sample', 'team/sample'],
    ])
    expect(projects[1]!.id).toBe(clone.projectId)
    expect(JSON.stringify(clone)).not.toMatch(/127\.0\.0\.1|home/)
  })

  it('goes on while the connection is gone and tells how it ended afterwards', async () => {
    const machine = await paired()
    server.hold = true
    await machine.send(
      command({
        op: 'project.clone',
        cloneId: 'clone-0001',
        url: `${server.origin}/team/sample.git`,
      }),
    )
    await vi.waitFor(() => expect(server.clones).toBe(1), { timeout: 20_000 })
    await machine.stop()
    await expect(machine.clone('clone-0001')).rejects.toThrow()
    server.release()
    await vi.waitFor(() => expect(machine.projects.list()).toHaveLength(1), { timeout: 20_000 })
    await machine.restart()
    await machine.connect()
    expect(await done(machine, 'clone-0001')).toMatchObject({
      projectId: machine.projects.list()[0]!.id,
    })
    expect(server.clones).toBe(1)
  })

  it('adds a found repository and makes an empty project, and names no folder', async () => {
    const machine = await paired()
    await git(home, 'init', 'lying-around')
    const listed = await machine.found()
    expect(listed.repositories).toMatchObject([{ name: 'lying-around', repository: null }])
    expect(JSON.stringify(listed)).not.toContain(root.replaceAll('\\', '\\\\'))
    const added = await machine.send(
      command({ op: 'project.found.add', token: listed.repositories[0]!.token }),
    )
    expect(added).toMatchObject({ name: 'lying-around' })
    const make = command({ op: 'project.new', name: 'Fresh start' })
    const made = await machine.send(make)
    expect(await machine.send(make)).toEqual(made)
    expect(JSON.stringify([added, made])).not.toContain('home')
    expect(machine.projects.list().map(({ name }) => name)).toEqual(['lying-around', 'Fresh start'])
  })

  it('makes no project from a folder path', async () => {
    const machine = await paired()
    for (const name of ['/home/dev/x.git', '~/work/x', '~', 'team/x', 'C:\\work', '🌊 /srv/x'])
      await expect(machine.send(command({ op: 'project.new', name })), name).rejects.toThrow(
        /cannot be a folder path/,
      )
    expect(machine.projects.list()).toEqual([])
  })

  it('refuses an address and a token it does not take, with the reason', async () => {
    const machine = await paired()
    for (const url of ['file:///etc', 'ext::sh', 'https://a:secret@example.com/team/sample.git'])
      await expect(
        machine.send(command({ op: 'project.clone', cloneId: 'clone-0001', url })),
      ).rejects.toThrow(/address/)
    await expect(
      machine.send(command({ op: 'project.found.add', token: 'made-up' })),
    ).rejects.toThrow(/Open the list again/)
    expect(await machine.clone('clone-0001')).toBeNull()
  })

  it('keeps working with a host from before these operations', async () => {
    const machine = await paired(true)
    expect(machine.view().identity?.projectsExtension).toBeUndefined()
    await expect(machine.found()).rejects.toThrow(/does not support project.found/)
    expect((await machine.catalog()).projects).toEqual([])
    expect(machine.view().status).toBe('connected')
  })
})

describe('a device limited to some projects', () => {
  const limited: RemoteCaller = { deviceId: 'phone', projectIds: ['p'], allProjects: false }

  it.each([
    command({ op: 'project.clone', cloneId: 'clone-0001', url: 'https://example.com/a/b.git' }),
    command({ op: 'project.clone.cancel', cloneId: 'clone-0001' }),
    command({ op: 'project.found.add', token: 'token' }),
    command({ op: 'project.new', name: 'New' }),
  ])('may not use $op', async (refused) => {
    const { projects, host } = services()
    expect(
      await executeRemoteProject(
        host,
        limited,
        refused as Parameters<typeof executeRemoteProject>[2],
      ),
    ).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(await projects.load()).toEqual([])
    expect(await readdir(home)).toEqual([])
  })

  it('is told of no clone and no folder', async () => {
    const { host } = services()
    await git(home, 'init', 'lying-around')
    expect(await queryRemoteProjects(host, limited, 'project.found', {})).toBeNull()
    clones.start('phone', { cloneId: 'clone-0001', url: 'http://127.0.0.1:1/a/b.git' })
    const params = { cloneId: 'clone-0001' }
    expect(await queryRemoteProjects(host, limited, 'project.clone.get', params)).toBeNull()
    expect(
      await queryRemoteProjects(
        host,
        { ...limited, allProjects: true },
        'project.clone.get',
        params,
      ),
    ).not.toBeNull()
    // Removed from this computer while it was asking.
    expect(await queryRemoteProjects(host, undefined, 'project.found', {})).toBeNull()
  })
})
