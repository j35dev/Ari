import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BotExtensions,
  BotSkill,
  BotView,
  MarketplaceEntry,
  MarketplaceItem,
  McpServer,
} from '@ari/contracts/bots'
import { BotExtensionsCard } from './BotExtensionsCard'
import { MarketplaceDialog } from './MarketplaceDialog'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../../lib/rpc', () => ({ rpc: { invoke } }))

const ADA = 'bot_ada0001'
const BEN = 'bot_ben0002'
const TOKEN = 'ghp_typed-by-the-user'

function botView(id: string, name: string): BotView {
  return {
    bot: {
      id,
      name,
      role: '',
      look: { shape: 'pebble', style: 'flat', colour: 0 },
      instructions: '',
      driverKind: 'claude',
      modelId: null,
      effort: null,
      permissionMode: 'full',
      accountId: null,
      sessionId: null,
      createdAt: 1,
      updatedAt: 1,
    },
    status: 'idle',
    line: null,
    lineAt: null,
    unread: false,
    nextRunAt: null,
    routineCount: 0,
    working: [],
  }
}

const GITHUB: MarketplaceEntry = {
  slug: 'github',
  kind: 'connector',
  name: 'GitHub',
  summary: 'Repositories, issues and pull requests.',
  description: 'GitHub’s hosted server.',
  category: 'code',
  publisher: 'GitHub',
  signIn: 'secret',
  server: {
    name: 'github',
    title: 'GitHub',
    transport: { kind: 'http', url: 'https://api.githubcopilot.com/mcp/' },
    secrets: [
      {
        key: 'Authorization',
        label: 'Personal access token',
        help: 'Settings → Developer settings.',
        placement: 'header',
        format: 'Bearer {value}',
      },
    ],
  },
}
const LINEAR: MarketplaceEntry = {
  slug: 'linear',
  kind: 'connector',
  name: 'Linear',
  summary: 'Issues and projects.',
  description: 'Linear’s hosted server.',
  category: 'work',
  publisher: 'Linear',
  signIn: 'oauth',
  server: {
    name: 'linear',
    title: 'Linear',
    transport: { kind: 'http', url: 'https://mcp.linear.app/mcp' },
    secrets: [],
  },
}
const REVIEW: MarketplaceEntry = {
  slug: 'code-review',
  kind: 'skill',
  name: 'Code review',
  summary: 'Review a diff for bugs first.',
  description: 'Use when asked to review a diff.',
  category: 'code',
  publisher: 'Ari',
  skillMd:
    '---\nname: code-review\ndescription: Use when asked to review a diff.\n---\n\n# Code review\n',
}

/** A small stand-in for the main process, enough to drive the real flows. */
function backend() {
  const state = {
    servers: [] as McpServer[],
    skills: new Map<string, BotSkill[]>([
      [ADA, []],
      [BEN, []],
    ]),
    bots: [botView(ADA, 'Ada'), botView(BEN, 'Ben')],
    fail: new Map<string, string>(),
    pickedFolder: 'C:/skills/deploy' as string | null,
  }
  const entries = [GITHUB, LINEAR, REVIEW]
  const missing = (server: McpServer): boolean =>
    server.secrets.some(
      (field) => field.optional !== true && !server.secretsSet.includes(field.key),
    )
  const item = (entry: MarketplaceEntry): MarketplaceItem => {
    if (entry.kind === 'connector') {
      const server = state.servers.find((candidate) => candidate.catalogSlug === entry.slug)
      return {
        entry,
        serverId: server?.id ?? null,
        needsSetup: server ? missing(server) : false,
        botIds: server ? server.botIds : [],
      }
    }
    const botIds = [...state.skills]
      .filter(([, skills]) => skills.some((skill) => skill.slug === entry.slug))
      .map(([id]) => id)
    return { entry, serverId: null, needsSetup: false, botIds }
  }
  const extensions = (botId: string): BotExtensions => ({
    skills: state.skills.get(botId) ?? [],
    servers: state.servers.filter(
      (server) => server.botIds === null || server.botIds.includes(botId),
    ),
  })
  const putSkill = (botId: string, skill: BotSkill): void => {
    const rest = (state.skills.get(botId) ?? []).filter((existing) => existing.slug !== skill.slug)
    state.skills.set(botId, [...rest, skill])
  }
  type Params = Record<string, unknown>
  const handlers: Record<string, (params: Params) => unknown> = {
    'marketplace.list': () => entries.map(item),
    'mcp.servers.list': () => state.servers,
    'bots.list': () => state.bots,
    'bots.extensions.get': ({ botId }) => extensions(botId as string),
    'marketplace.install': ({ slug, botIds }) => {
      const entry = entries.find((candidate) => candidate.slug === slug)
      if (!entry) throw new Error('That is not in the marketplace.')
      if (entry.kind === 'connector' && entry.server) {
        const existing = state.servers.find((server) => server.catalogSlug === slug)
        if (existing) existing.botIds = botIds as string[] | null
        else {
          state.servers.push({
            ...entry.server,
            id: `mcp_${entry.slug}`,
            secretsSet: [],
            enabled: entry.server.secrets.every((field) => field.optional === true),
            botIds: botIds as string[] | null,
            catalogSlug: entry.slug,
            createdAt: 1,
          })
        }
      } else {
        for (const botId of (botIds as string[] | null) ?? state.bots.map(({ bot }) => bot.id)) {
          putSkill(botId, {
            slug: entry.slug,
            name: entry.name,
            description: entry.description,
            source: 'catalog',
            enabled: true,
          })
        }
      }
      return item(entry)
    },
    'marketplace.uninstall': ({ slug }) => {
      state.servers = state.servers.filter((server) => server.catalogSlug !== slug)
      for (const [botId, skills] of state.skills) {
        state.skills.set(
          botId,
          skills.filter((skill) => skill.slug !== slug),
        )
      }
      const entry = entries.find((candidate) => candidate.slug === slug)
      if (!entry) throw new Error('That is not in the marketplace.')
      return item(entry)
    },
    'mcp.servers.setSecrets': ({ serverId, values }) => {
      const server = state.servers.find((candidate) => candidate.id === serverId)
      if (!server) throw new Error('That server is no longer saved.')
      const wasMissing = missing(server)
      for (const [key, value] of Object.entries(values as Record<string, string>)) {
        server.secretsSet = server.secretsSet.filter((existing) => existing !== key)
        if (value !== '') server.secretsSet.push(key)
      }
      if (wasMissing && !missing(server)) server.enabled = true
      return server
    },
    'mcp.servers.add': ({ server }) => {
      const input = server as McpServer
      const added: McpServer = {
        ...input,
        id: `mcp_${input.name}`,
        secretsSet: [],
        enabled: input.secrets.length === 0,
        botIds: input.botIds ?? null,
        catalogSlug: null,
        createdAt: 1,
      }
      state.servers.push(added)
      return added
    },
    'mcp.servers.update': ({ serverId, patch }) => {
      const server = state.servers.find((candidate) => candidate.id === serverId)
      if (!server) throw new Error('That server is no longer saved.')
      Object.assign(server, patch)
      return server
    },
    'mcp.servers.remove': ({ serverId }) => {
      state.servers = state.servers.filter((server) => server.id !== serverId)
      return { removed: true }
    },
    'bots.skills.write': ({ botId, slug }) => {
      putSkill(botId as string, {
        slug: slug as string,
        name: slug as string,
        description: '',
        source: 'written',
        enabled: true,
      })
      return extensions(botId as string)
    },
    'bots.skills.installFolder': ({ botId }) => {
      putSkill(botId as string, {
        slug: 'deploy',
        name: 'Deploy',
        description: '',
        source: 'folder',
        enabled: true,
      })
      return extensions(botId as string)
    },
    'bots.skills.setEnabled': ({ botId, slug, enabled }) => {
      state.skills.set(
        botId as string,
        (state.skills.get(botId as string) ?? []).map((skill) =>
          skill.slug === slug ? { ...skill, enabled: enabled as boolean } : skill,
        ),
      )
      return extensions(botId as string)
    },
    'bots.skills.remove': ({ botId, slug }) => {
      state.skills.set(
        botId as string,
        (state.skills.get(botId as string) ?? []).filter((skill) => skill.slug !== slug),
      )
      return extensions(botId as string)
    },
    'dialog.pickFolder': () => ({ path: state.pickedFolder }),
  }
  invoke.mockImplementation((method: string, params?: Params) => {
    const failure = state.fail.get(method)
    if (failure !== undefined) return Promise.reject(new Error(failure))
    const handler = handlers[method]
    if (!handler) return Promise.reject(new Error(`unexpected call ${method}`))
    try {
      // A copy, as IPC would make: the UI must not see later mutations of our state.
      return Promise.resolve(structuredClone(handler(params ?? {})))
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
  return state
}

const calls = (method: string): unknown[] =>
  invoke.mock.calls.filter(([name]) => name === method).map(([, params]) => params as unknown)

beforeEach(() => {
  invoke.mockReset()
})

describe('MarketplaceDialog', () => {
  it('browses, searches and filters the catalog', async () => {
    backend()
    const user = userEvent.setup()
    render(<MarketplaceDialog open onClose={() => undefined} />)

    expect(await screen.findByRole('button', { name: /GitHub/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Linear/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Code review/ })).not.toBeInTheDocument()

    await user.click(
      within(screen.getByRole('group', { name: 'Category' })).getByRole('button', { name: 'Work' }),
    )
    expect(screen.queryByRole('button', { name: /GitHub/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Linear/ })).toBeInTheDocument()

    await user.click(
      within(screen.getByRole('group', { name: 'Category' })).getByRole('button', { name: 'All' }),
    )
    await user.type(screen.getByRole('searchbox'), 'pull requests')
    expect(screen.getByRole('button', { name: /GitHub/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Linear/ })).not.toBeInTheDocument()

    await user.clear(screen.getByRole('searchbox'))
    await user.click(screen.getByRole('button', { name: 'Skills' }))
    expect(screen.getByRole('button', { name: /Code review/ })).toBeInTheDocument()
  })

  it('connects a connector for the preselected bot and never shows the stored token again', async () => {
    const state = backend()
    const user = userEvent.setup()
    render(<MarketplaceDialog open onClose={() => undefined} botId={ADA} />)

    await user.click(await screen.findByRole('button', { name: /GitHub/ }))
    expect(screen.getByText(/Needs a key or token/)).toBeInTheDocument()
    expect(screen.getByText('Settings → Developer settings.')).toBeInTheDocument()
    // Opened from Ada's profile: the install is hers unless the user widens it.
    expect(screen.getByRole('radio', { name: 'Only these' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Ada' })).toBeChecked()

    const field = screen.getByLabelText(/Personal access token/)
    expect(field).toHaveAttribute('type', 'password')
    await user.type(field, TOKEN)
    await user.click(screen.getByRole('button', { name: 'Connect' }))

    await screen.findByRole('button', { name: 'Save' })
    expect(calls('marketplace.install')).toEqual([{ slug: 'github', botIds: [ADA] }])
    expect(calls('mcp.servers.setSecrets')).toEqual([
      { serverId: 'mcp_github', values: { Authorization: TOKEN } },
    ])
    expect(state.servers[0]).toMatchObject({ enabled: true, secretsSet: ['Authorization'] })

    expect(screen.getByText('Saved')).toBeInTheDocument()
    expect(screen.getByLabelText(/Personal access token/)).toHaveValue('')
    expect(screen.queryByDisplayValue(TOKEN)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain(TOKEN)
    expect(screen.getByText('Connected')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await screen.findByRole('button', { name: 'Connect' })
    expect(calls('marketplace.uninstall')).toEqual([{ slug: 'github' }])
    expect(state.servers).toEqual([])
  })

  it('shows a connector waiting for its key as needing setup, and lists it under Installed', async () => {
    backend()
    const user = userEvent.setup()
    render(<MarketplaceDialog open onClose={() => undefined} />)

    await user.click(await screen.findByRole('button', { name: /GitHub/ }))
    expect(screen.getByRole('radio', { name: /All bots/ })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('button', { name: 'Save' })
    expect(calls('marketplace.install')).toEqual([{ slug: 'github', botIds: null }])
    expect(calls('mcp.servers.setSecrets')).toEqual([])
    expect(screen.getByText('Needs setup')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Back/ }))
    await user.click(screen.getByRole('button', { name: 'Installed' }))
    expect(screen.getByRole('button', { name: /GitHub.*Needs setup/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Linear/ })).not.toBeInTheDocument()
  })

  it('installs a skill into chosen bots and removes it from ones unpicked', async () => {
    const state = backend()
    const user = userEvent.setup()
    render(<MarketplaceDialog open onClose={() => undefined} start={{ tab: 'skills' }} />)

    await user.click(await screen.findByRole('button', { name: /Code review/ }))
    await user.click(screen.getByRole('button', { name: 'Install' }))
    await screen.findByRole('button', { name: 'Save' })
    expect(state.skills.get(ADA)).toHaveLength(1)
    expect(state.skills.get(BEN)).toHaveLength(1)

    await user.click(screen.getByRole('radio', { name: 'Only these' }))
    await user.click(screen.getByRole('checkbox', { name: 'Ada' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(state.skills.get(BEN)).toEqual([]))
    expect(state.skills.get(ADA)).toHaveLength(1)
    expect(calls('bots.skills.remove')).toEqual([{ botId: BEN, slug: 'code-review' }])
  })

  it('refuses to install for no bots at all, and reports a rejected call', async () => {
    const state = backend()
    const user = userEvent.setup()
    render(<MarketplaceDialog open onClose={() => undefined} start={{ slug: 'linear' }} />)

    await screen.findByRole('button', { name: 'Connect' })
    expect(screen.getByText(/Signs in through your browser/)).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'Only these' }))
    await user.click(screen.getByRole('button', { name: 'Connect' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Pick at least one bot')
    expect(calls('marketplace.install')).toEqual([])

    state.fail.set('marketplace.install', 'A server named "linear" already exists.')
    await user.click(screen.getByRole('checkbox', { name: 'Ben' }))
    await user.click(screen.getByRole('button', { name: 'Connect' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('already exists')
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
  })

  it('adds a custom local server with a secret, then manages it from Installed', async () => {
    const state = backend()
    const user = userEvent.setup()
    render(<MarketplaceDialog open onClose={() => undefined} />)

    await user.click(await screen.findByRole('button', { name: 'Custom' }))
    await user.click(screen.getByRole('button', { name: 'Add server' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Name it')

    await user.type(screen.getByLabelText('Name'), 'weather')
    await user.type(screen.getByLabelText('Command'), 'uvx')
    await user.type(screen.getByLabelText('Arguments'), 'weather-mcp{Enter}--units=metric')
    await user.type(screen.getByLabelText('Variables'), 'REGION=eu')
    await user.click(screen.getByRole('button', { name: 'Add a secret' }))
    await user.type(screen.getByLabelText('Secret 1 variable'), 'WEATHER_KEY')
    await user.type(screen.getByLabelText('Secret 1 value'), 's3cret')
    await user.click(screen.getByRole('button', { name: 'Add server' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Added weather.')
    expect(calls('mcp.servers.add')).toEqual([
      {
        server: {
          name: 'weather',
          title: 'weather',
          transport: {
            kind: 'stdio',
            command: 'uvx',
            args: ['weather-mcp', '--units=metric'],
            env: { REGION: 'eu' },
          },
          secrets: [{ key: 'WEATHER_KEY', label: 'WEATHER_KEY', placement: 'env' }],
          botIds: null,
        },
      },
    ])
    expect(calls('mcp.servers.setSecrets')).toEqual([
      { serverId: 'mcp_weather', values: { WEATHER_KEY: 's3cret' } },
    ])
    // The form is cleared: the typed value is gone from the page.
    expect(document.body.textContent).not.toContain('s3cret')
    expect(screen.queryByDisplayValue('s3cret')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Installed' }))
    await user.click(screen.getByRole('button', { name: /weather/ }))
    expect(screen.getByText('uvx weather-mcp --units=metric')).toBeInTheDocument()
    await user.click(screen.getByRole('switch', { name: 'Turned on' }))
    await waitFor(() => expect(state.servers[0]?.enabled).toBe(false))
    expect(await screen.findByText('Off')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(state.servers).toEqual([]))
    expect(await screen.findByText('Nothing installed yet.')).toBeInTheDocument()
  })

  it('adds a custom remote server with a header secret', async () => {
    backend()
    const user = userEvent.setup()
    render(<MarketplaceDialog open onClose={() => undefined} botId={BEN} />)

    await user.click(await screen.findByRole('button', { name: 'Custom' }))
    await user.click(screen.getByRole('button', { name: 'Remote address' }))
    await user.type(screen.getByLabelText('Name'), 'internal')
    await user.type(screen.getByLabelText('Address'), 'ftp://nope')
    await user.click(screen.getByRole('button', { name: 'Add server' }))
    expect(screen.getByRole('alert')).toHaveTextContent('starting with https://')

    await user.clear(screen.getByLabelText('Address'))
    await user.type(screen.getByLabelText('Address'), 'https://mcp.internal.test/mcp')
    await user.click(screen.getByRole('button', { name: 'Add a secret' }))
    await user.type(screen.getByLabelText('Secret 1 header'), 'Authorization')
    await user.type(screen.getByLabelText('Secret 1 value'), 'Bearer abc')
    await user.click(screen.getByRole('button', { name: 'Add server' }))

    await screen.findByRole('status')
    expect(calls('mcp.servers.add')).toEqual([
      {
        server: {
          name: 'internal',
          title: 'internal',
          transport: { kind: 'http', url: 'https://mcp.internal.test/mcp' },
          secrets: [{ key: 'Authorization', label: 'Authorization', placement: 'header' }],
          botIds: [BEN],
        },
      },
    ])
  })

  it('writes a skill for one bot and imports a folder', async () => {
    const state = backend()
    const user = userEvent.setup()
    render(<MarketplaceDialog open onClose={() => undefined} botId={BEN} />)

    await user.click(await screen.findByRole('button', { name: 'Custom' }))
    await user.click(screen.getByRole('button', { name: 'Skill' }))
    expect(screen.getByLabelText('Bot')).toHaveValue(BEN)

    await user.click(screen.getByRole('button', { name: 'Save skill' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Give it an id')

    await user.type(screen.getByLabelText(/write one: id/), 'release-check')
    await user.click(screen.getByRole('button', { name: 'Save skill' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved release-check to Ben.')
    const [written] = calls('bots.skills.write') as {
      botId: string
      slug: string
      skillMd: string
    }[]
    expect(written).toMatchObject({ botId: BEN, slug: 'release-check' })
    expect(written?.skillMd).toContain('description:')

    await user.click(screen.getByRole('button', { name: /Choose folder/ }))
    expect(await screen.findByText('Imported the skill into Ben.')).toBeInTheDocument()
    expect(calls('bots.skills.installFolder')).toEqual([{ botId: BEN, path: 'C:/skills/deploy' }])

    // Cancelling the folder picker does nothing.
    state.pickedFolder = null
    await user.click(screen.getByRole('button', { name: /Choose folder/ }))
    await waitFor(() => expect(calls('dialog.pickFolder')).toHaveLength(2))
    expect(calls('bots.skills.installFolder')).toHaveLength(1)

    state.fail.set('bots.skills.installFolder', 'That folder has no SKILL.md at its top level.')
    state.pickedFolder = 'C:/empty'
    await user.click(screen.getByRole('button', { name: /Choose folder/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no SKILL.md')
  })

  it('says so when the marketplace cannot be read', async () => {
    const state = backend()
    state.fail.set('marketplace.list', 'The marketplace is unavailable.')
    render(<MarketplaceDialog open onClose={() => undefined} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('The marketplace is unavailable.')
  })

  it('renders nothing and asks for nothing while closed', () => {
    backend()
    render(<MarketplaceDialog open={false} onClose={() => undefined} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('BotExtensionsCard', () => {
  it('lists a bot’s skills and servers, toggles and removes skills', async () => {
    const state = backend()
    state.skills.set(ADA, [
      {
        slug: 'code-review',
        name: 'Code review',
        description: 'Review diffs.',
        source: 'catalog',
        enabled: true,
      },
    ])
    state.servers.push({
      ...(GITHUB.server as NonNullable<MarketplaceEntry['server']>),
      id: 'mcp_github',
      secretsSet: [],
      enabled: false,
      botIds: null,
      catalogSlug: 'github',
      createdAt: 1,
    })
    const user = userEvent.setup()
    render(<BotExtensionsCard botId={ADA} />)

    expect(await screen.findByText('Code review')).toBeInTheDocument()
    expect(screen.getByText('Needs setup')).toBeInTheDocument()

    await user.click(screen.getByRole('switch', { name: 'Code review enabled' }))
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Code review enabled' })).not.toBeChecked(),
    )
    expect(calls('bots.skills.setEnabled')).toEqual([
      { botId: ADA, slug: 'code-review', enabled: false },
    ])

    await user.click(screen.getByRole('button', { name: 'Remove Code review' }))
    await waitFor(() => expect(screen.queryByText('Code review')).not.toBeInTheDocument())
    expect(state.skills.get(ADA)).toEqual([])
  })

  it('opens setup on the server’s own page and refreshes when the marketplace closes', async () => {
    const state = backend()
    state.servers.push({
      ...(GITHUB.server as NonNullable<MarketplaceEntry['server']>),
      id: 'mcp_github',
      secretsSet: [],
      enabled: false,
      botIds: [ADA],
      catalogSlug: 'github',
      createdAt: 1,
    })
    const user = userEvent.setup()
    render(<BotExtensionsCard botId={ADA} />)

    await user.click(await screen.findByRole('button', { name: 'Set up GitHub' }))
    const dialog = await screen.findByRole('dialog', { name: 'Marketplace' })
    await user.type(await within(dialog).findByLabelText(/Personal access token/), TOKEN)
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await within(dialog).findByText('Connected')

    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText('Connected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Set up GitHub' })).toHaveTextContent('Manage')
  })

  it('opens the marketplace preselected to this bot from Add, and survives a failed read', async () => {
    const state = backend()
    const user = userEvent.setup()
    const { unmount } = render(<BotExtensionsCard botId={BEN} />)
    expect(await screen.findByText(/No skills or connections yet/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add' }))
    const dialog = await screen.findByRole('dialog', { name: 'Marketplace' })
    await user.click(await within(dialog).findByRole('button', { name: /Linear/ }))
    expect(within(dialog).getByRole('checkbox', { name: 'Ben' })).toBeChecked()
    unmount()

    state.fail.set('bots.extensions.get', 'Bots are still starting.')
    render(<BotExtensionsCard botId={BEN} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Bots are still starting.')
  })
})
