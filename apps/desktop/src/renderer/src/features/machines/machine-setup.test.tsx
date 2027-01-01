import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useMemo } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_PROJECT_OPERATIONS,
  remoteModelCatalogSchema,
  type ProjectClone,
  type RemoteCommand,
  type RemoteQuery,
} from '@ari/contracts/remote'
import type { MachineView } from '@ari/contracts/machines'
import { dropDraftIntentMemory } from '../composer/draft-recovery-store'
import { dropDraftTextMemory } from '../composer/use-drafts'
import {
  catalogFixture,
  desktopMachineFixture,
  projectCatalogFixture,
} from './fixtures.test-support'
import { machineChoice, type SelectionHost } from './machine-policy'
import { PAUSES_MS } from './machine-projects'
import { endMachineSetup, useMachineSetup } from './machine-setup'
import { ProjectDraft, type ProjectDraftClient } from './ProjectDraft'
import type * as Reaching from './reaching'
import { groupRepositories } from './repository-groups'

const rpc = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn(() => () => {}) }))
vi.mock('../../lib/rpc', () => ({ rpc }))
const wake = vi.hoisted(() => ({ phase: undefined as 'connecting' | 'waking' | undefined }))
vi.mock('./reaching', async (original) => ({
  ...(await original<typeof Reaching>()),
  useReaching: () => wake.phase,
}))
vi.mock('../speech/useSpeech', () => ({ useSpeech: () => ({ status: { ready: false } }) }))

const group = groupRepositories([
  {
    hostId: 'local',
    hostName: 'This PC',
    projectId: 'here',
    name: 'Ari',
    checkoutLabel: 'Ari',
    local: true,
    repository: { canonicalKey: 'github.com/j35dev/ari' },
  },
])[0]!
const base: SelectionHost = {
  id: 'local',
  name: 'This PC',
  connected: true,
  compatible: true,
  hasProject: true,
  usableCatalog: true,
  preference: 'normal',
  resources: null,
}
const sandbox: SelectionHost = {
  ...base,
  id: 'host-a',
  name: 'Sandbox',
  hasProject: false,
  cloneReason: null,
}

/** The machine at the other end of the RPC, as far as a setup sees it. */
let machine: {
  view: MachineView
  connects: (MachineView | Promise<MachineView>)[]
  projects: ReturnType<typeof projectCatalogFixture>['projects']
  clone: ProjectClone | null
  /** Thrown by the next requests, as a lost connection does. */
  lost: number
  source: { url: string | null; unpushed: boolean }
  commands: RemoteCommand[]
}
const view = (fields: Partial<MachineView> = {}): MachineView => {
  const fixture = desktopMachineFixture('host-a') as MachineView
  return {
    ...fixture,
    identity: {
      ...fixture.identity!,
      projectsExtension: { version: 1, operations: [...REMOTE_PROJECT_OPERATIONS] },
    },
    ...fields,
  }
}
const running = (fields: Partial<ProjectClone> = {}): ProjectClone => ({
  cloneId: 'clone-id',
  name: 'ari',
  status: 'running',
  stage: 'downloading',
  percent: 42,
  projectId: null,
  existing: false,
  error: null,
  ...fields,
})
const finish = (fields: Partial<ProjectClone> = {}): void => {
  machine.clone = running({ status: 'done', stage: 'adding', projectId: 'there', ...fields })
}

let client: ProjectDraftClient
let clientOn: (hostId: string) => ProjectDraftClient
let hosts: SelectionHost[]
const onCreated = vi.fn()
const onRememberHost = vi.fn()

function Draft({ id = 'draft-one' }: { id?: string }) {
  const setup = useMachineSetup(id)
  // As the pane does it: what the machine got belongs to the draft's project.
  const live = useMemo(
    () =>
      setup?.projectId
        ? {
            ...group,
            checkouts: [
              ...group.checkouts,
              {
                ...group.checkouts[0]!,
                hostId: setup.hostId,
                projectId: setup.projectId,
                local: false,
              },
            ],
          }
        : group,
    [setup?.projectId, setup?.hostId],
  )
  return (
    <ProjectDraft
      draftId={id}
      machineSetup={setup}
      group={live}
      hosts={hosts}
      autoEnabled={false}
      refreshHosts={async () => hosts}
      clientFor={clientOn}
      defaultFor={() => null}
      onRememberHost={onRememberHost}
      onCreated={onCreated}
    />
  )
}

beforeEach(() => {
  Object.assign(PAUSES_MS, { ask: [30, 30, 30, 30], poll: 30 })
  localStorage.clear()
  dropDraftIntentMemory()
  dropDraftTextMemory()
  wake.phase = undefined
  onCreated.mockReset()
  onRememberHost.mockReset()
  hosts = [base, sandbox]
  clientOn = () => client
  machine = {
    view: view(),
    connects: [],
    projects: [],
    clone: running(),
    lost: 0,
    source: { url: 'https://github.com/j35dev/ari.git', unpushed: false },
    commands: [],
  }
  client = {
    catalog: vi.fn(async () => remoteModelCatalogSchema.parse(catalogFixture)),
    workspaces: vi.fn<ProjectDraftClient['workspaces']>(async (projectId) => ({
      projectId,
      truncated: false,
      options: [],
    })),
    create: vi.fn<ProjectDraftClient['create']>(async () => ({
      kind: 'remote',
      machineId: 'host-a',
      sessionId: 'sess_created',
    })),
    stage: vi.fn(async () => []),
    prompt: vi.fn(async () => {}),
    checkCreate: vi.fn(async () => null),
    checkPrompt: vi.fn(async () => false),
  }
  rpc.invoke.mockReset()
  rpc.invoke.mockImplementation(
    async (method: string, params: { query?: RemoteQuery; command?: RemoteCommand }) => {
      if (method === 'machines.list') return [machine.view]
      if (method === 'machines.connect') return machine.connects.shift() ?? view()
      if (method === 'project.cloneSource') return machine.source
      if (method === 'machines.query' || method === 'machines.command') {
        if (machine.lost > 0) {
          machine.lost--
          throw new Error('The computer request failed with an unknown outcome.')
        }
        if (params.command) machine.commands.push(params.command)
        const op = (params.query ?? params.command)!.op
        if (op === 'project.catalog') return { ok: true, result: { projects: machine.projects } }
        if (op === 'project.clone.cancel') return { ok: true, result: { cancelled: true } }
        return { ok: true, result: machine.clone }
      }
      return null
    },
  )
})
afterEach(() => {
  act(() => {
    for (const id of ['draft-one', 'draft-two']) endMachineSetup(id)
  })
})

const user = userEvent.setup()
const pickSandbox = async () => {
  await user.click(screen.getByRole('button', { name: 'Execution machine' }))
  await user.click(await screen.findByRole('menuitem', { name: /Sandbox/ }))
}
const input = () => screen.getByRole('textbox', { name: 'Message' })
const write = async (text: string) => {
  await user.type(input(), text)
  await user.click(screen.getByRole('button', { name: 'Send' }))
}
const clones = () => machine.commands.filter(({ op }) => op === 'project.clone')

describe('a machine without the project', () => {
  it('can be picked, shows its progress, and gets the message once the project is there', async () => {
    render(<Draft />)
    await user.click(screen.getByRole('button', { name: 'Execution machine' }))
    expect(await screen.findByText('Clones the project there')).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: /Sandbox/ }))
    expect(await screen.findByText('Cloning the project on Sandbox')).toBeInTheDocument()
    expect(await screen.findByText(/Downloading 42%/)).toBeInTheDocument()
    expect(clones()).toMatchObject([{ url: 'https://github.com/j35dev/ari.git' }])

    await write('Fix the tests')
    expect(screen.getByText('Your message goes out when it is ready.')).toBeInTheDocument()
    expect(client.create).not.toHaveBeenCalled()
    expect(input()).toHaveValue('Fix the tests')

    finish()
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce(), { timeout: 5000 })
    expect(client.create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'there',
        pick: expect.objectContaining({ driverKind: 'codex', modelId: 'gpt-6.1-sol' }),
      }),
    )
    expect(client.prompt).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ text: 'Fix the tests' }),
    )
  })

  it('sends the waiting message even when the user looks at another chat', async () => {
    const shown = render(<Draft />)
    await pickSandbox()
    await screen.findByText('Cloning the project on Sandbox')
    await write('Fix the tests')
    shown.unmount()
    finish()
    await waitFor(() => expect(client.prompt).toHaveBeenCalledOnce(), { timeout: 5000 })
    expect(onCreated).toHaveBeenCalledOnce()
  })

  it('still holds the message when the user comes back, and can give it back', async () => {
    const shown = render(<Draft />)
    await pickSandbox()
    await screen.findByText('Cloning the project on Sandbox')
    await write('Fix the tests')
    shown.unmount()
    render(<Draft />)
    expect(screen.getByText('Your message goes out when it is ready.')).toBeInTheDocument()
    expect(input()).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(machine.commands.at(-1)).toMatchObject({ op: 'project.clone.cancel' }),
    )
    expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('This PC')
    expect(input()).toBeEnabled()
    expect(input()).toHaveValue('Fix the tests')
    expect(client.create).not.toHaveBeenCalled()
  })

  it('keeps the text when the clone fails, says why, and can try again or go back', async () => {
    render(<Draft />)
    await pickSandbox()
    await screen.findByText('Cloning the project on Sandbox')
    await write('Fix the tests')
    const reason = 'This machine has no access to this repository.'
    machine.clone = running({ status: 'failed', error: { code: 'no-access', message: reason } })
    expect(await screen.findByText(reason, {}, { timeout: 5000 })).toBeInTheDocument()
    expect(input()).toBeEnabled()
    expect(input()).toHaveValue('Fix the tests')
    expect(client.create).not.toHaveBeenCalled()

    machine.clone = running()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Cloning the project on Sandbox')
    expect(clones()).toHaveLength(2)
    machine.clone = running({ status: 'failed', error: { code: 'no-access', message: reason } })
    await user.click(await screen.findByRole('button', { name: 'Use This PC' }, { timeout: 5000 }))
    expect(screen.queryByText(reason)).toBeNull()
    expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('This PC')
    expect(input()).toHaveValue('Fix the tests')
  })

  it.each([true, false])(
    'mentions work that is not pushed only if there is some: %s',
    async (unpushed) => {
      machine.source.unpushed = unpushed
      render(<Draft />)
      await pickSandbox()
      await screen.findByText(/Downloading 42%/)
      expect(screen.queryAllByText(/Only pushed work is there/)).toHaveLength(unpushed ? 1 : 0)
    },
  )

  it('asks again after a lost connection, with the same key, and clones once', async () => {
    render(<Draft />)
    await pickSandbox()
    await screen.findByText(/Downloading 42%/)
    machine.lost = 2
    finish()
    await waitFor(() => expect(screen.queryByText(/Cloning the project/)).toBeNull(), {
      timeout: 15_000,
    })
    expect(clones()).toHaveLength(1)
  })

  it('proposes an agent the machine has, not the one of this PC', async () => {
    const provider = catalogFixture.providers[0]!
    const local = {
      ...client,
      catalog: vi.fn(async () =>
        remoteModelCatalogSchema.parse({
          providers: [{ ...provider, driverKind: 'claude', defaultModelId: null, models: [] }],
        }),
      ),
    }
    clientOn = (hostId) => (hostId === 'local' ? local : client)
    render(<Draft />)
    await waitFor(() => expect(local.catalog).toHaveBeenCalled())
    await screen.findByRole('button', { name: /Model: Claude/ })
    await pickSandbox()
    await screen.findByRole('button', { name: /Model: Codex/ })
    await write('Hello')
    finish()
    await waitFor(() => expect(client.prompt).toHaveBeenCalledOnce(), { timeout: 15_000 })
    expect(vi.mocked(client.create).mock.calls[0]![0].pick).toMatchObject({ driverKind: 'codex' })
  })

  it('uses a project that is there already, and a folder that was not in Ari yet', async () => {
    machine.projects = projectCatalogFixture('already').projects
    render(<Draft />)
    await pickSandbox()
    await waitFor(() => expect(screen.queryByText(/Looking for|Connecting/)).toBeNull())
    await write('Hello')
    await waitFor(() => expect(client.create).toHaveBeenCalledOnce())
    expect(vi.mocked(client.create).mock.calls[0]![0].projectId).toBe('already')
    expect(clones()).toEqual([])

    machine.projects = []
    finish({ existing: true })
    render(<Draft id="draft-two" />)
    await user.click(screen.getAllByRole('button', { name: 'Execution machine' })[1]!)
    await user.click(await screen.findByRole('menuitem', { name: /Sandbox/ }))
    expect(await screen.findByText(/already had this repository/)).toBeInTheDocument()
  })

  it('starts nothing by itself for a machine chosen earlier, only once the user sends', async () => {
    const shown = render(<Draft />)
    await pickSandbox()
    await screen.findByText('Cloning the project on Sandbox')
    shown.unmount()
    // As after a restart: the choice is kept, what was running is not.
    act(() => endMachineSetup('draft-one'))
    machine.commands = []
    render(<Draft />)
    expect(
      await screen.findByText('The project is cloned on Sandbox when you send.'),
    ).toBeInTheDocument()
    expect(clones()).toEqual([])
    await write('Go')
    await screen.findByText('Cloning the project on Sandbox')
    expect(clones()).toHaveLength(1)
  })
})

describe('an offline machine', () => {
  const offline = (error: string) => view({ status: 'offline', error })
  beforeEach(() => {
    machine.view = offline('SSH could not connect to sandbox.')
    hosts = [
      base,
      { ...sandbox, connected: false, compatible: false, usableCatalog: false, connects: true },
    ]
  })
  const connects = () => rpc.invoke.mock.calls.filter(([method]) => method === 'machines.connect')

  it('connects when it is picked, and says that it wakes up', async () => {
    let answer: (machine: MachineView) => void = () => undefined
    machine.connects = [new Promise((resolve) => (answer = resolve))]
    wake.phase = 'waking'
    render(<Draft />)
    expect(connects()).toHaveLength(0)
    await pickSandbox()
    expect(await screen.findByText('Waking up Sandbox…')).toBeInTheDocument()
    answer(view())
    expect(await screen.findByText('Cloning the project on Sandbox')).toBeInTheDocument()
    // Trying again until it is awake is up to the main process.
    expect(connects()).toHaveLength(1)
  })

  it('is the default for a project that only it has, and is connected at Send', async () => {
    machine.projects = projectCatalogFixture('there').projects
    hosts = [
      { ...base, hasProject: false },
      { ...hosts[1]!, hasProject: true },
    ]
    render(<Draft />)
    expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('Sandbox')
    expect(
      await screen.findByText('Sandbox is offline. Ari connects it when you send.'),
    ).toBeInTheDocument()
    expect(connects()).toHaveLength(0)
    await write('Hello')
    await waitFor(() => expect(client.prompt).toHaveBeenCalledOnce())
    expect(connects().length).toBeGreaterThan(0)
  })

  it('wakes one that went to sleep unnoticed, also before its agents were found', async () => {
    machine.projects = projectCatalogFixture('there').projects
    hosts = [
      { ...base, hasProject: false },
      { ...sandbox, hasProject: true },
    ]
    let fail: (error: Error) => void = () => undefined
    vi.mocked(client.catalog).mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject)),
    )
    let answer: (machine: MachineView) => void = () => undefined
    machine.connects = [new Promise((resolve) => (answer = resolve))]
    const shown = render(<Draft />)
    await screen.findByText('Finding your agents…')
    await write('Hello')
    expect(await screen.findByText('Connecting to Sandbox…')).toBeInTheDocument()
    // The loss is noticed, and is not news any more: Ari is on it.
    hosts = [hosts[0]!, { ...hosts[1]!, connected: false, usableCatalog: false, connects: true }]
    shown.rerender(<Draft />)
    await act(async () => fail(new Error('The Ari host stopped answering over SSH.')))
    expect(screen.queryByText(/stopped answering/)).toBeNull()
    expect(client.create).not.toHaveBeenCalled()
    answer(view())
    await waitFor(() => expect(client.prompt).toHaveBeenCalledOnce())
    expect(client.create).toHaveBeenCalledOnce()
  })

  it('keeps saying so while it wakes one whose connection died', async () => {
    machine.projects = projectCatalogFixture('there').projects
    hosts = [base, sandbox]
    const shown = render(<Draft />)
    await pickSandbox()
    await screen.findByRole('button', { name: /^Model: / })
    let answer: (machine: MachineView) => void = () => undefined
    machine.connects = [new Promise((resolve) => (answer = resolve))]
    await write('Hello')
    expect(await screen.findByText('Connecting to Sandbox…')).toBeInTheDocument()
    hosts = [base, { ...sandbox, connected: false, usableCatalog: false, connects: true }]
    wake.phase = 'waking'
    shown.rerender(<Draft />)
    expect(screen.getByText('Waking up Sandbox…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    answer(view())
    await waitFor(() => expect(client.prompt).toHaveBeenCalledOnce())
    expect(vi.mocked(client.create).mock.calls).toEqual([
      [expect.objectContaining({ projectId: 'there' })],
    ])
  })

  it('stops waking it up when nobody waits for it any more', async () => {
    machine.connects = [new Promise(() => undefined)]
    render(<Draft />)
    await pickSandbox()
    await screen.findByText('Connecting to Sandbox…')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(rpc.invoke).toHaveBeenCalledWith('machines.stopConnecting', { machineId: 'host-a' })
  })

  it('holds a message written before the machine named its agents', async () => {
    let answer: (machine: MachineView) => void = () => undefined
    machine.connects = [new Promise((resolve) => (answer = resolve))]
    render(<Draft />)
    await pickSandbox()
    await write('Early')
    expect(screen.getByText('Your message goes out when it is ready.')).toBeInTheDocument()
    answer(view())
    finish()
    await waitFor(() => expect(client.prompt).toHaveBeenCalledOnce(), { timeout: 15_000 })
    expect(vi.mocked(client.create).mock.calls[0]![0].pick).toMatchObject({ driverKind: 'codex' })
  })

  it('says why the machine did not come, and tries once more when asked', async () => {
    machine.connects = [offline('SSH could not connect.')]
    render(<Draft />)
    await pickSandbox()
    expect(await screen.findByText('SSH could not connect.')).toBeInTheDocument()
    expect(connects()).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Cloning the project on Sandbox')).toBeInTheDocument()
    expect(connects()).toHaveLength(2)
  })
})

describe('what the picker says', () => {
  it.each([
    ['cannot be cloned', { cloneReason: 'No Git remote.' }, false, 'No Git remote.'],
    [
      'is offline and cannot be cloned',
      { connected: false, connects: true, cloneReason: 'No Git remote.' },
      false,
      'No Git remote.',
    ],
    [
      'is offline with the project',
      { connected: false, connects: true, hasProject: true, cloneReason: 'No Git remote.' },
      true,
      'Offline. Connects when you choose it.',
    ],
    [
      'is revoked',
      { connected: false, connects: false },
      false,
      'Offline — reconnect to select this machine.',
    ],
    ['has no agent', { usableCatalog: false }, false, 'No usable agent catalog on this machine.'],
    [
      'is too old for desktop chats',
      { compatible: false },
      false,
      'Update Ari on this machine before starting a session.',
    ],
    [
      'was never asked',
      { cloneReason: undefined },
      false,
      'This repository has no checkout on this machine.',
    ],
    ['has the project', { hasProject: true }, true, null],
  ] as const)('of a machine that %s', (_, fields, selectable, hint) => {
    expect(machineChoice({ ...sandbox, ...fields })).toEqual({ selectable, hint })
  })

  it('keeps a machine that cannot be set up in the list, with the reason', async () => {
    hosts = [
      base,
      { ...sandbox, cloneReason: 'Update Ari on this machine to set up projects there.' },
    ]
    render(<Draft />)
    await user.click(screen.getByRole('button', { name: 'Execution machine' }))
    const row = await screen.findByRole('menuitem', { name: /Sandbox/ })
    expect(row).toBeDisabled()
    expect(within(row).getByText(/Update Ari/)).toBeInTheDocument()
  })
})
