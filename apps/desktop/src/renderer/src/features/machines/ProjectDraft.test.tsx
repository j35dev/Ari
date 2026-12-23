import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { ProjectDraft, type ProjectDraftClient } from './ProjectDraft'
import { groupRepositories } from './repository-groups'
import type { SelectionHost } from './machine-policy'
import { catalogFixture } from './fixtures.test-support'
import { remoteModelCatalogSchema } from '@ari/contracts/remote'
import { dropDraftIntentMemory } from '../composer/draft-recovery-store'
import { setOnboardingShown } from '../onboarding/onboarding-presence'
import { dropDraftTextMemory } from '../composer/use-drafts'
import { readProjectModels, rememberProjectModel } from '../composer/project-models'

const rpc = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn(() => () => {}) }))
vi.mock('../../lib/rpc', () => ({ rpc }))
vi.mock('../speech/useSpeech', () => ({ useSpeech: () => ({ status: { ready: false } }) }))
const group = groupRepositories(['local', 'host-a', 'host-b'].map((hostId) => ({
  hostId, hostName: hostId === 'local' ? 'This PC' : hostId, projectId: `project-${hostId}`,
  name: 'Ari', checkoutLabel: `Checkout ${hostId}`, local: hostId === 'local', repository: { canonicalKey: 'github.com/ari/ari' },
})))[0]!
const host = (id: string, cpu = 0.2): SelectionHost => ({ id, name: id === 'local' ? 'This PC' : id,
  connected: true, compatible: true, hasProject: true, usableCatalog: true, preference: 'normal',
  resources: { sampledAt: Date.now(), available: true, cpuUtilization: cpu,
    availableMemoryBytes: 4 * 1024 ** 3, totalMemoryBytes: 16 * 1024 ** 3 },
})
const pick = { driverKind: 'codex' as const, modelId: 'gpt-6.1-sol', permissionMode: 'ask' as const, effort: 'high' }
let client: ProjectDraftClient
let props: ComponentProps<typeof ProjectDraft>
beforeEach(() => {
  localStorage.clear(); dropDraftIntentMemory(); dropDraftTextMemory(); rpc.invoke.mockReset()
  client = {
    catalog: vi.fn(async () => remoteModelCatalogSchema.parse(catalogFixture)),
    workspaces: vi.fn<ProjectDraftClient['workspaces']>(async (projectId) => ({ projectId, truncated: false, options: [
      { token: 'branch-main', label: 'Main branch', kind: 'branch', branch: 'main', workspaceMode: 'isolated' },
    ] })),
    create: vi.fn<ProjectDraftClient['create']>(async () => ({ kind: 'remote', machineId: 'host-a', sessionId: 'sess_created' })),
    stage: vi.fn(async () => []), prompt: vi.fn(async () => {}),
    checkCreate: vi.fn(async () => null), checkPrompt: vi.fn(async () => false),
  }
  props = { draftId: 'draft-one', group, hosts: [host('local'), host('host-a'), host('host-b')],
    refreshHosts: vi.fn(async () => props.hosts),
    autoEnabled: false, clientFor: () => client, defaultFor: () => pick, onRememberHost: vi.fn(),
    onCreated: vi.fn() }
})
const start = async () => {
  const user = userEvent.setup()
  render(<ProjectDraft {...props} initialHostId="host-a" />)
  await screen.findByRole('button', { name: 'Project workspace' })
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Keep this original prompt')
  await user.click(screen.getByRole('button', { name: 'Send' }))
  return user
}

describe('the agent an open draft goes to', () => {
  const chip = () => screen.findByRole('button', { name: /^Model: / })
  const claudeToo = () => remoteModelCatalogSchema.parse({ ...catalogFixture, providers: [
    ...catalogFixture.providers.filter((row) => row.driverKind !== 'claude'),
    { driverKind: 'claude', available: true, installed: true, authStatus: 'authenticated', defaultModelId: 'opus',
      models: [{ id: 'opus', label: 'Opus' }], modes: [{ id: 'ask', label: 'Ask', ariMode: 'ask' }] },
  ] })
  const claude = { driverKind: 'claude' as const, modelId: 'opus', permissionMode: 'ask' as const, effort: null }
  beforeEach(() => { vi.mocked(client.catalog).mockImplementation(async () => claudeToo()) })

  it('stays when the project’s usual agent changes under it, typed in or not', async () => {
    const user = userEvent.setup()
    const view = render(<ProjectDraft {...props} initialHostId="host-a" />)
    await waitFor(async () => expect(await chip()).toHaveAccessibleName(/^Model: Codex/))
    view.rerender(<ProjectDraft {...props} initialHostId="host-a" defaultFor={() => claude} />)
    expect(await chip()).toHaveAccessibleName(/^Model: Codex/)
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'For Codex only')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(client.create).toHaveBeenCalledOnce())
    expect(vi.mocked(client.create).mock.calls[0]![0].pick).toMatchObject({ driverKind: 'codex', modelId: 'gpt-6.1-sol' })
  })
  it('is still there when the user comes back to what they wrote, and only then', async () => {
    const user = userEvent.setup()
    const first = render(<ProjectDraft {...props} initialHostId="host-a" />)
    await waitFor(async () => expect(await chip()).toHaveAccessibleName(/^Model: Codex/))
    first.unmount()
    // Nothing was written, so the draft is as good as new.
    const blank = render(<ProjectDraft {...props} initialHostId="host-a" defaultFor={() => claude} />)
    await waitFor(async () => expect(await chip()).toHaveAccessibleName(/^Model: Claude/))
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'For Claude')
    blank.unmount()
    render(<ProjectDraft {...props} initialHostId="host-a" />)
    await screen.findByRole('button', { name: 'Project workspace' })
    expect(await chip()).toHaveAccessibleName(/^Model: Claude/)
  })
  it('is the one just set up, once setup finishes over the draft', async () => {
    const view = render(<ProjectDraft {...props} initialHostId="host-a" setup={null} />)
    await waitFor(async () => expect(await chip()).toHaveAccessibleName(/^Model: Codex/))
    view.rerender(<ProjectDraft {...props} initialHostId="host-a" setup={{ driverKind: null }} />)
    expect(await chip()).toHaveAccessibleName(/^Model: Codex/)
    view.rerender(<ProjectDraft {...props} initialHostId="host-a" setup={{ driverKind: 'claude' }} />)
    await waitFor(async () => expect(await chip()).toHaveAccessibleName(/^Model: Claude/))
  })
  it('names none, and sends nothing, until the agents have been found', async () => {
    let found!: () => void
    vi.mocked(client.catalog).mockImplementation(() => new Promise((resolve) => { found = () => resolve(claudeToo()) }))
    const user = userEvent.setup()
    render(<ProjectDraft {...props} initialHostId="host-a" />)
    expect(await screen.findByText('Finding your agents…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Model: / })).toBeNull()
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Early{Enter}')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(client.create).not.toHaveBeenCalled()
    await act(async () => found())
    expect(await chip()).toHaveAccessibleName(/^Model: Codex/)
    expect(screen.queryByText('Finding your agents…')).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Early')
  })
})

describe('project draft with normal Composer', () => {
  it.each(['create', 'stage', 'prompt'] as const)('shows startup progress while %s is pending, then hands off without a recovery warning', async (phase) => {
    let resume!: () => void
    const pending = new Promise<void>((resolve) => { resume = resolve })
    const scope = { kind: 'remote' as const, machineId: 'host-a', sessionId: 'sess_created' }
    if (phase === 'create') vi.mocked(client.create).mockImplementation(async () => { await pending; return scope })
    if (phase === 'stage') vi.mocked(client.stage).mockImplementation(async () => { await pending; return [] })
    if (phase === 'prompt') vi.mocked(client.prompt).mockImplementation(async () => { await pending })

    const user = userEvent.setup()
    const view = render(<ProjectDraft {...props} initialHostId="host-a" />)
    await screen.findByRole('button', { name: 'Project workspace' })
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.paste(input, { clipboardData: { files: [new File(['image'], 'shot.png', { type: 'image/png' })] } })
    await user.type(input, 'A fresh first prompt')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(client[phase]).toHaveBeenCalledOnce())

    expect(screen.getByText('Starting session…')).toBeInTheDocument()
    expect(screen.queryByText('Check the original submission before continuing.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check original submission' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open created session' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(client.create).toHaveBeenCalledOnce()

    await act(async () => { resume(); await pending })
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(props.onCreated).toHaveBeenCalledWith(scope, undefined, pick)
    expect(screen.getByText('Opening session…')).toBeInTheDocument()
    expect(screen.queryByText('Check the original submission before continuing.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check original submission' })).toBeNull()
    expect(localStorage.getItem('ari.machines.projectDraft.attempt.v1:draft-one')).toBeNull()
    view.unmount()
  })
  it('starts on This PC, changes host without creating, and never detects local providers for the supplied catalog', async () => {
    const user = userEvent.setup()
    render(<ProjectDraft {...props} />)
    await screen.findByRole('button', { name: 'Project workspace' })
    expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('This PC')
    await user.click(screen.getByRole('button', { name: 'Execution machine' }))
    await user.click(screen.getByRole('menuitem', { name: 'host-a' }))
    expect(props.onRememberHost).toHaveBeenCalledWith('host-a')
    expect(client.create).not.toHaveBeenCalled()
    expect(rpc.invoke).not.toHaveBeenCalledWith('providers.detect')
    expect(rpc.invoke.mock.calls.some(([method]) => String(method).startsWith('endpoints.'))).toBe(false)
  })
  it('puts a first idea in the composer to read, without sending it', async () => {
    const user = userEvent.setup()
    render(<ProjectDraft {...props} initialHostId="host-a" />)
    await screen.findByRole('button', { name: 'Project workspace' })
    await user.click(screen.getByRole('button', { name: 'Find something to fix' }))
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    expect(input.value).toMatch(/^Find one real bug/)
    expect(input).toHaveFocus()
    expect(client.create).not.toHaveBeenCalled()
  })
  it('offers setup instead of a composer when this PC has nothing to answer, until setup changes that', async () => {
    const ready = remoteModelCatalogSchema.parse(catalogFixture)
    client.catalog = vi.fn(async () => ({
      ...ready,
      providers: ready.providers.map((row) => ({ ...row, installed: false, available: false })),
    }))
    render(<ProjectDraft {...props} hosts={[host('local')]} />)
    expect(await screen.findByRole('button', { name: 'Set up' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Find something to fix' })).toBeNull()
    client.catalog = vi.fn(async () => ready)
    rpc.invoke.mockResolvedValue({ accounts: [] })
    act(() => { setOnboardingShown(true); setOnboardingShown(false) })
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeInTheDocument()
  })
  it('keeps an abandoned draft choice out of the project preference', async () => {
    const [codex] = catalogFixture.providers
    client.catalog = vi.fn(async () => remoteModelCatalogSchema.parse({
      ...catalogFixture,
      providers: [{ ...codex, models: codex!.models.map((model) => ({
        ...model, efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }],
      })) }],
    }))
    const user = userEvent.setup()
    const view = render(<ProjectDraft {...props} />)
    await screen.findByRole('button', { name: 'Project workspace' })
    await user.click(screen.getByRole('button', { name: /^Model:/ }))
    await user.click(await screen.findByRole('button', { name: 'Use default' }))
    view.unmount()
    expect(readProjectModels(group.id)).toBeNull()
    render(<ProjectDraft {...props} draftId="fresh" />)
    await screen.findByRole('button', { name: 'Project workspace' })
    expect(screen.getByRole('button', { name: /^Model:/ })).toHaveTextContent('High')
  })
  it('keeps the reasoning level when the model changes within one agent', async () => {
    const catalog = remoteModelCatalogSchema.parse({
      ...catalogFixture,
      providers: [{ ...catalogFixture.providers[0]!, models: [
        ...catalogFixture.providers[0]!.models,
        { id: 'gpt-6.1-mini', label: 'GPT 6.1 Mini', efforts: [{ id: 'high', label: 'High' }] },
      ] }],
    })
    client.catalog = vi.fn(async () => catalog)
    const user = userEvent.setup()
    render(<ProjectDraft {...props} />)
    await screen.findByRole('button', { name: 'Project workspace' })
    expect(screen.getByRole('button', { name: /^Model:/ })).toHaveTextContent('High')
    await user.click(screen.getByRole('textbox', { name: 'Message' }))
    await user.click(screen.getByRole('button', { name: /^Model:/ }))
    await user.click(await screen.findByRole('option', { name: /GPT 6.1 Mini/ }))
    expect(screen.getByRole('button', { name: /^Model:/ })).toHaveTextContent('High')
  })

  it('prefocuses the last model for each provider and records an explicit choice after the prompt succeeds', async () => {
    const catalog = remoteModelCatalogSchema.parse({
      ...catalogFixture,
      providers: [
        catalogFixture.providers[0],
        {
          driverKind: 'claude', available: true, defaultModelId: 'sonnet',
          models: [{ id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }],
        },
      ],
    })
    const [codex, claude] = catalog.providers
    rememberProjectModel(group.id, { driverKind: 'claude', modelId: 'opus', effort: null }, claude, true)
    rememberProjectModel(group.id, pick, codex, true)
    client.catalog = vi.fn(async () => catalog)
    vi.mocked(client.prompt).mockRejectedValueOnce(new Error('Connection lost'))
    const user = userEvent.setup()
    const view = render(<ProjectDraft {...props} initialHostId="host-a" />)
    await user.click(await screen.findByRole('button', { name: /Model: Codex/ }))
    await user.click(await screen.findByRole('button', { name: 'Claude' }))
    const menu = screen.getByRole('combobox')
    expect(document.getElementById(menu.getAttribute('aria-activedescendant')!)).toHaveTextContent('Opus')
    expect(readProjectModels(group.id)?.driverKind).toBe('codex')
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('button', { name: /Model: Claude.*Opus/ })).toBeVisible()
    // The menu is still open on the pick.
    await user.click(await screen.findByRole('option', { name: 'Sonnet' }))
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Use Sonnet')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    const check = await screen.findByRole('button', { name: 'Check original submission' })
    expect(readProjectModels(group.id)?.models.claude?.modelId).toBe('opus')
    vi.mocked(client.checkPrompt).mockResolvedValue(true)
    await user.click(check)
    await waitFor(() => expect(readProjectModels(group.id)).toMatchObject({
      driverKind: 'claude', models: {
        claude: { modelId: 'sonnet', effort: null },
        codex: { modelId: pick.modelId, effort: pick.effort },
      },
    }))
    view.unmount()
    render(<ProjectDraft {...props} draftId="next" initialHostId="host-a" />)
    expect(await screen.findByRole('button', { name: /Model: Claude.*Sonnet/ })).toBeVisible()
  })

  it('uses the configured project model when there is no remembered choice', async () => {
    client.catalog = vi.fn(async () => remoteModelCatalogSchema.parse({
      ...catalogFixture,
      providers: [{ ...catalogFixture.providers[0], models: [
        ...catalogFixture.providers[0]!.models, { id: 'project-model', label: 'Configured model' },
      ] }],
    }))
    props.defaultFor = () => ({ ...pick, modelId: 'project-model' })
    render(<ProjectDraft {...props} initialHostId="host-a" />)
    expect(await screen.findByRole('button', { name: /Model: Codex.*Configured model/ })).toBeVisible()
  })

  it('uses the host default without losing a model unavailable on that host', async () => {
    rememberProjectModel(group.id, { ...pick, modelId: 'another-host-model' }, undefined, true)
    const view = render(<ProjectDraft {...props} initialHostId="host-a" />)
    await screen.findByRole('button', { name: /Model: Codex.*GPT/ })
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Use the fallback' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(client.create).toHaveBeenCalledWith(expect.objectContaining({ pick: expect.objectContaining({ modelId: pick.modelId }) }))
    expect(readProjectModels(group.id)?.models.codex?.modelId).toBe('another-host-model')
    view.unmount()
    client.catalog = vi.fn(async () => remoteModelCatalogSchema.parse({
      ...catalogFixture,
      providers: [{ ...catalogFixture.providers[0], models: [
        ...catalogFixture.providers[0]!.models, { id: 'another-host-model', label: 'Available again' },
      ] }],
    }))
    render(<ProjectDraft {...props} draftId="next" initialHostId="host-a" />)
    expect(await screen.findByRole('button', { name: /Model: Codex.*Available again/ })).toBeVisible()
  })
  it('leaves Auto stable through resource refresh and recomputes only when reselected', async () => {
    const user = userEvent.setup()
    props.hosts = [host('host-a', 0.1), host('host-b', 0.5)]
    const view = render(<ProjectDraft {...props} autoEnabled />)
    await screen.findByRole('button', { name: 'Project workspace' })
    const originalReason = screen.getByText(/10% CPU/).textContent
    expect(props.refreshHosts).toHaveBeenCalledOnce()
    props.hosts = [host('host-a', 0.6), host('host-b', 0.05)]
    view.rerender(<ProjectDraft {...props} autoEnabled />)
    expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('Auto · host-a')
    expect(screen.getByText(/10% CPU/).textContent).toBe(originalReason)
    await user.click(screen.getByRole('button', { name: 'Execution machine' }))
    await user.click(screen.getByRole('menuitem', { name: /Auto/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('Auto · host-b'))
    expect(props.refreshHosts).toHaveBeenCalledTimes(2)
    expect(client.create).not.toHaveBeenCalled()
  })
  it('requires manual selection when Auto resources are busy or stale, while keeping a busy manual host usable', async () => {
    const user = userEvent.setup()
    props.hosts = [host('host-a', 0.9), { ...host('host-b'), resources: { ...host('host-b').resources!, sampledAt: Date.now() - 60_000 } }]
    render(<ProjectDraft {...props} autoEnabled />)
    await screen.findByText(/Select a machine manually/)
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Do this')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(client.create).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Execution machine' }))
    expect(screen.getByRole('menuitem', { name: 'host-a' })).toBeEnabled()
  })
  it('restores a branch choice with its immutable host lock', async () => {
    const user = userEvent.setup()
    const view = render(<ProjectDraft {...props} initialHostId="host-a" />)
    await screen.findByRole('button', { name: 'Project workspace' })
    await user.click(screen.getByRole('button', { name: 'Project workspace' }))
    await user.click(await screen.findByRole('option', { name: /^Main branch/ }))
    expect(screen.getByRole('button', { name: 'Execution machine' })).toBeDisabled()
    view.unmount()
    render(<ProjectDraft {...props} />)
    await screen.findByRole('button', { name: 'Project workspace' })
    expect(screen.getByRole('button', { name: 'Project workspace' })).toHaveTextContent('Main branch')
    expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('host-a')
    expect(screen.getByRole('button', { name: 'Execution machine' })).toBeDisabled()
    expect(client.create).not.toHaveBeenCalled()
  })
  it('samples only eligible Auto candidates and waits for default-Auto metadata once', async () => {
    props.hosts = [host('host-a'), { ...host('host-b'), preference: 'manual-only' },
      { ...host('local'), connected: false }]
    const view = render(<ProjectDraft {...props} autoEnabled autoReady={false} />)
    expect(props.refreshHosts).not.toHaveBeenCalled()
    view.rerender(<ProjectDraft {...props} autoEnabled autoReady />)
    await screen.findByRole('button', { name: 'Project workspace' })
    expect(props.refreshHosts).toHaveBeenCalledWith(['host-a'])
    view.rerender(<ProjectDraft {...props} autoEnabled autoReady />)
    expect(props.refreshHosts).toHaveBeenCalledOnce()
  })
  it('samples only the fixed Auto host before Send, refuses busy without a receipt, and allows a manual send', async () => {
    const user = userEvent.setup()
    props.hosts = [host('host-a', 0.1), host('host-b', 0.2)]
    render(<ProjectDraft {...props} autoEnabled />)
    await screen.findByRole('button', { name: 'Project workspace' })
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Original Auto prompt')
    vi.mocked(props.refreshHosts).mockResolvedValue([host('host-a', 0.95), host('host-b', 0.01)])
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(/Busy — select a machine manually/)
    expect(props.refreshHosts).toHaveBeenLastCalledWith(['host-a'])
    expect(client.create).not.toHaveBeenCalled()
    expect(localStorage.getItem('ari.machines.projectDraft.attempt.v1:draft-one')).toBeNull()
    expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('Auto · host-a')
    await user.click(screen.getByRole('button', { name: 'Execution machine' }))
    await user.click(screen.getByRole('menuitem', { name: 'host-a' }))
    await screen.findByRole('button', { name: 'Project workspace' })
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(props.refreshHosts).toHaveBeenCalledTimes(2)
    expect(client.create).toHaveBeenCalledOnce()
  })
  it('does not reselect a restored Auto choice from cached resources', async () => {
    localStorage.setItem('ari.machines.projectDraft.choice.v1:draft-one', JSON.stringify({ groupId: group.id,
      selection: { mode: 'auto', hostId: 'host-a', reason: 'Original choice' }, checkoutId: 'project-host-a',
      workspaceLocked: false, pick }))
    props.hosts = [host('host-a', 0.8), host('host-b', 0.01)]
    render(<ProjectDraft {...props} autoEnabled />)
    await screen.findByRole('button', { name: 'Project workspace' })
    expect(props.refreshHosts).not.toHaveBeenCalled()
    expect(screen.getByText('Original choice')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Execution machine' })).toHaveTextContent('host-a')
  })
  it('retains the original receipt and text through repeated unknown creation checks without retry', async () => {
    vi.mocked(client.create).mockRejectedValue(new Error('Acknowledgement lost'))
    const user = await start()
    await screen.findByRole('button', { name: 'Check original submission' })
    expect(screen.getByRole('button', { name: 'Execution machine' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep this original prompt')
    for (let i = 0; i < 2; i++) {
      await user.click(screen.getByRole('button', { name: 'Check original submission' }))
      await waitFor(() => expect(client.checkCreate).toHaveBeenCalledTimes(i + 1))
    }
    expect(client.create).toHaveBeenCalledOnce()
    expect(client.prompt).not.toHaveBeenCalled()
    expect(props.onCreated).not.toHaveBeenCalled()
  })
  it('clears the receipt and lets the same text be sent again when the host confirms nothing was created', async () => {
    vi.mocked(client.create).mockRejectedValueOnce(new Error('Session creation was not confirmed.'))
    vi.mocked(client.checkCreate).mockResolvedValue('not-created')
    const user = await start()
    await user.click(await screen.findByRole('button', { name: 'Check original submission' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Check original submission' })).toBeNull())
    expect(client.checkCreate).toHaveBeenCalledWith('draft-one', 'project-host-a')
    expect(localStorage.getItem('ari.machines.projectDraft.attempt.v1:draft-one')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep this original prompt')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(client.create).toHaveBeenCalledTimes(2)
  })
  it('shows checking progress during recovery without creating or sending another request', async () => {
    vi.mocked(client.create).mockRejectedValue(new Error('Acknowledgement lost'))
    const user = await start()
    await screen.findByRole('button', { name: 'Check original submission' })
    let resume!: () => void
    const pending = new Promise<void>((resolve) => { resume = resolve })
    vi.mocked(client.checkCreate).mockImplementation(async () => { await pending; return null })

    await user.click(screen.getByRole('button', { name: 'Check original submission' }))
    expect(screen.getByText('Checking session…')).toBeInTheDocument()
    expect(screen.queryByText('Starting session…')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check original submission' })).toBeNull()
    expect(client.create).toHaveBeenCalledOnce()
    expect(client.prompt).not.toHaveBeenCalled()

    await act(async () => { resume(); await pending })
    await screen.findByRole('button', { name: 'Check original submission' })
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep this original prompt')
    expect(client.create).toHaveBeenCalledOnce()
    expect(client.prompt).not.toHaveBeenCalled()
  })
  it('never recreates or resends a confirmed session with an uncertain first prompt', async () => {
    vi.mocked(client.prompt).mockRejectedValue(new Error('Prompt acknowledgement lost'))
    const user = await start()
    await screen.findByRole('button', { name: 'Check original submission' })
    await user.click(screen.getByRole('button', { name: 'Check original submission' }))
    await waitFor(() => expect(client.checkPrompt).toHaveBeenCalledOnce())
    expect(client.create).toHaveBeenCalledOnce(); expect(client.prompt).toHaveBeenCalledOnce()
    expect(client.checkCreate).not.toHaveBeenCalled(); expect(props.onCreated).not.toHaveBeenCalled()
    vi.mocked(client.checkPrompt).mockResolvedValue(true)
    await user.click(screen.getByRole('button', { name: 'Check original submission' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith({ kind: 'remote', machineId: 'host-a', sessionId: 'sess_created' }, undefined, pick))
  })
  it('moves original text and image intent to the created session after a staging failure', async () => {
    vi.mocked(client.stage).mockRejectedValue(new Error('Stage acknowledgement lost'))
    const user = userEvent.setup()
    render(<ProjectDraft {...props} initialHostId="host-a" />)
    await screen.findByRole('button', { name: 'Project workspace' })
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.paste(input, { clipboardData: { files: [new File(['original image bytes'], 'shot.png', { type: 'image/png' })] } })
    await user.type(input, 'Original with images')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Open created session' })
    await user.click(screen.getByRole('button', { name: 'Open created session' }))
    expect(client.create).toHaveBeenCalledOnce(); expect(client.stage).toHaveBeenCalledOnce()
    expect(client.prompt).not.toHaveBeenCalled()
    expect(props.onCreated).toHaveBeenCalledWith({ kind: 'remote', machineId: 'host-a', sessionId: 'sess_created' },
      expect.objectContaining({ text: 'Original with images', images: [expect.objectContaining({ metadata: expect.objectContaining({ name: 'shot.png' }) })] }),
      pick)
  })
  it('offers Full access at the start for providers whose native ACP modes omit a full-access mode (e.g. Antigravity)', async () => {
    const catalog = remoteModelCatalogSchema.parse({
      defaults: { driverKind: 'antigravity', modelId: 'gemini-4-neon', permissionMode: 'full', configuredDriverKind: 'antigravity' },
      providers: [{
        driverKind: 'antigravity',
        available: true,
        defaultModelId: 'gemini-4-neon',
        models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: [{ id: 'high', label: 'High' }] }],
        efforts: [{ id: 'high', label: 'High' }],
        modes: [
          { id: 'default', label: 'Default', description: 'Ask before edits and commands.', ariMode: 'ask', current: true },
          { id: 'accept-edits', label: 'Accept edits', description: 'Approve file edits automatically.', ariMode: 'allow-edits' },
          { id: 'plan', label: 'Plan', description: 'Plan carefully before executing.', ariMode: 'ask' },
        ],
      }],
    })
    client.catalog = vi.fn(async () => catalog)
    props.defaultFor = () => ({ driverKind: 'antigravity', modelId: 'gemini-4-neon', permissionMode: 'full', effort: 'high' })
    const user = userEvent.setup()
    render(<ProjectDraft {...props} />)
    await screen.findByRole('button', { name: 'Project workspace' })

    const permissionButton = screen.getByRole('button', { name: /Permission mode/ })
    expect(permissionButton).toHaveTextContent('Full access')
    await user.click(permissionButton)
    expect(screen.getByRole('option', { name: /Default/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Plan/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Accept edits/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Full access/ })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('option', { name: /Full access/ }))

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Start with full auto')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(client.create).toHaveBeenCalledOnce())
    expect(client.create).toHaveBeenCalledWith(expect.objectContaining({
      pick: expect.objectContaining({ driverKind: 'antigravity', permissionMode: 'full' }),
    }))
  })
})
