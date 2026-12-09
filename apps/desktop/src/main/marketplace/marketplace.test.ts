// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  marketplaceEntrySchema,
  mcpServerSchema,
  type McpServerInput,
} from '@ari/contracts/bots'
import { aesGcmSecretBox } from '../secret-box'
import { BotSkillStore, readSkillHeader, SKILL_FILE_MAX_BYTES } from './bot-skills'
import { CATALOG } from './catalog'
import { MarketplaceService } from './index'
import { MCP_SERVER_MAX, McpServerStore } from './mcp-servers'
import {
  BOT_HOME_TOKEN,
  toAcpMcpServers,
  toCoreMcpServers,
  toPiMcpServers,
  toSdkMcpServers,
} from './session-mcp'

const BOT = 'bot_alpha01'
const OTHER = 'bot_bravo02'
const SECRET = 'ghp_super-secret-value-1234567890'

let dir: string
const box = aesGcmSecretBox(randomBytes(32))

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-marketplace-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** Every file under the temp folder, as text, to prove a value is nowhere on disk. */
async function everythingOnDisk(root: string): Promise<string> {
  let text = ''
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) text += await readFile(join(entry.parentPath, entry.name), 'utf8')
  }
  return text
}

const remote: McpServerInput = {
  name: 'github',
  title: 'GitHub',
  transport: { kind: 'http', url: 'https://api.githubcopilot.com/mcp/' },
  secrets: [
    { key: 'Authorization', label: 'Token', placement: 'header', format: 'Bearer {value}' },
  ],
}
const local: McpServerInput = {
  name: 'files',
  title: 'Files',
  transport: { kind: 'stdio', command: 'npx', args: ['-y', 'pkg', BOT_HOME_TOKEN] },
  secrets: [],
}

const skillMd = (name: string, description = 'Use when testing.'): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nDo the thing.\n`

describe('McpServerStore', () => {
  const store = (): McpServerStore => new McpServerStore({ dir: join(dir, 'mcp'), secretBox: () => box })

  it('keeps secret values out of the files and out of what it returns', async () => {
    const servers = store()
    const added = await servers.add(remote)
    expect(added.enabled).toBe(false)
    expect(added.secretsSet).toEqual([])

    const saved = await servers.setSecrets(added.id, { Authorization: SECRET })
    expect(saved.secretsSet).toEqual(['Authorization'])
    // The last required secret arriving turns the server on.
    expect(saved.enabled).toBe(true)
    expect(mcpServerSchema.safeParse(saved).success).toBe(true)

    expect(JSON.stringify(saved)).not.toContain(SECRET)
    expect(JSON.stringify(await servers.list())).not.toContain(SECRET)
    expect(await everythingOnDisk(dir)).not.toContain(SECRET)
    expect(await readFile(join(dir, 'mcp', 'servers.json'), 'utf8')).not.toContain('secretsSet')

    // A second store over the same files can still read the value back for a turn.
    expect(await store().secretValues(added.id)).toEqual({ Authorization: SECRET })
  })

  it('clears a secret with an empty string and leaves a user-disabled server off', async () => {
    const servers = store()
    const added = await servers.add(remote)
    await servers.setSecrets(added.id, { Authorization: SECRET })
    await servers.update(added.id, { enabled: false })
    const again = await servers.setSecrets(added.id, { Authorization: 'other' })
    expect(again.enabled).toBe(false)
    const cleared = await servers.setSecrets(added.id, { Authorization: '' })
    expect(cleared.secretsSet).toEqual([])
    expect(await servers.secretValues(added.id)).toEqual({})
  })

  it('refuses unknown keys, line breaks, duplicate and reserved names, and misplaced secrets', async () => {
    const servers = store()
    const added = await servers.add(remote)
    await expect(servers.setSecrets(added.id, { Nope: 'x' })).rejects.toThrow(/not a secret/)
    await expect(servers.setSecrets(added.id, { Authorization: 'a\r\nX-Evil: 1' })).rejects.toThrow(
      /line break/,
    )
    await expect(servers.add(remote)).rejects.toThrow(/already exists/)
    await expect(servers.add({ ...local, name: 'ari-browser' })).rejects.toThrow(/browser/)
    await expect(
      servers.add({ ...local, name: 'bad', secrets: [{ key: 'X', label: 'X', placement: 'header' }] }),
    ).rejects.toThrow(/variables/)
  })

  it('removes a server together with its secrets and caps the list', async () => {
    const servers = store()
    const added = await servers.add(remote)
    await servers.setSecrets(added.id, { Authorization: SECRET })
    await servers.remove(added.id)
    expect(await servers.list()).toEqual([])
    expect(await readFile(join(dir, 'mcp', 'secrets.json'), 'utf8')).toBe('{}')

    for (let index = 0; index < MCP_SERVER_MAX; index++) {
      await servers.add({ ...local, name: `s${index}` })
    }
    await expect(servers.add({ ...local, name: 'one-too-many' })).rejects.toThrow(/Remove one/)
  })

  it('starts a server with nothing to fill in enabled', async () => {
    expect((await store().add(local)).enabled).toBe(true)
  })
})

describe('BotSkillStore', () => {
  const home = (...parts: string[]): string => join(dir, 'bots', BOT, 'home', ...parts)

  it('writes a skill where both skill conventions look, then disables and removes it', async () => {
    const skills = new BotSkillStore(join(dir, 'bots'))
    const listed = await skills.write(BOT, 'my-skill', skillMd('My skill'))
    expect(listed).toEqual([
      { slug: 'my-skill', name: 'My skill', description: 'Use when testing.', source: 'written', enabled: true },
    ])
    expect(existsSync(home('.claude', 'skills', 'my-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(home('.agents', 'skills', 'my-skill', 'SKILL.md'))).toBe(true)

    const off = await skills.setEnabled(BOT, 'my-skill', false)
    expect(off[0]?.enabled).toBe(false)
    expect(existsSync(home('.claude', 'skills', 'my-skill'))).toBe(false)
    expect(existsSync(home('.agents', 'skills', 'my-skill'))).toBe(false)
    expect(existsSync(join(dir, 'bots', BOT, 'skills-disabled', 'my-skill', 'SKILL.md'))).toBe(true)

    const on = await skills.setEnabled(BOT, 'my-skill', true)
    expect(on[0]?.enabled).toBe(true)
    expect(existsSync(home('.agents', 'skills', 'my-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(dir, 'bots', BOT, 'skills-disabled', 'my-skill'))).toBe(false)

    expect(await skills.remove(BOT, 'my-skill')).toEqual([])
    expect(existsSync(home('.claude', 'skills', 'my-skill'))).toBe(false)
  })

  it('requires a name and a description in the frontmatter', async () => {
    const skills = new BotSkillStore(join(dir, 'bots'))
    await expect(skills.write(BOT, 'bad', '# No frontmatter')).rejects.toThrow(/frontmatter/)
    await expect(skills.write(BOT, 'bad', '---\nname: only\n---\nbody')).rejects.toThrow(/frontmatter/)
    await expect(skills.write(BOT, 'Bad Slug', skillMd('x'))).rejects.toThrow(/lowercase/)
    await expect(skills.setEnabled(BOT, 'missing', false)).rejects.toThrow(/not installed/)
  })

  it('copies a folder with its extra files and names it after the skill', async () => {
    const source = join(dir, 'source', 'whatever')
    await mkdir(join(source, 'references'), { recursive: true })
    await writeFile(join(source, 'SKILL.md'), skillMd('Deploy Checklist'))
    await writeFile(join(source, 'references', 'steps.md'), 'one\ntwo\n')
    await mkdir(join(source, '.git'))
    await writeFile(join(source, '.git', 'HEAD'), 'ref')

    const skills = new BotSkillStore(join(dir, 'bots'))
    const listed = await skills.installFolder(BOT, source)
    expect(listed[0]).toMatchObject({ slug: 'deploy-checklist', source: 'folder', enabled: true })
    expect(await readFile(home('.claude', 'skills', 'deploy-checklist', 'references', 'steps.md'), 'utf8')).toBe(
      'one\ntwo\n',
    )
    expect(existsSync(home('.claude', 'skills', 'deploy-checklist', '.git'))).toBe(false)
  })

  it('refuses folders without a SKILL.md, with binaries, oversized files or links', async () => {
    const skills = new BotSkillStore(join(dir, 'bots'))
    const make = async (name: string): Promise<string> => {
      const path = join(dir, 'source', name)
      await mkdir(path, { recursive: true })
      return path
    }
    const empty = await make('empty')
    await expect(skills.installFolder(BOT, empty)).rejects.toThrow(/no SKILL\.md/)
    await expect(skills.installFolder(BOT, join(dir, 'nowhere'))).rejects.toThrow(/Choose a folder/)

    const binary = await make('binary')
    await writeFile(join(binary, 'SKILL.md'), skillMd('Binary'))
    await writeFile(join(binary, 'tool.bin'), Buffer.from([1, 0, 2]))
    await expect(skills.installFolder(BOT, binary)).rejects.toThrow(/not a text file/)

    const big = await make('big')
    await writeFile(join(big, 'SKILL.md'), skillMd('Big'))
    await writeFile(join(big, 'notes.md'), 'a'.repeat(SKILL_FILE_MAX_BYTES + 1))
    await expect(skills.installFolder(BOT, big)).rejects.toThrow(/too large/)

    const linked = await make('linked')
    await writeFile(join(linked, 'SKILL.md'), skillMd('Linked'))
    const outside = join(dir, 'outside.txt')
    await writeFile(outside, 'private')
    let made = true
    try {
      await symlink(outside, join(linked, 'leak.txt'))
    } catch {
      // Windows without Developer Mode cannot create links; the rule is still covered elsewhere.
      made = false
    }
    if (made) await expect(skills.installFolder(BOT, linked)).rejects.toThrow(/contains a link/)
    expect(await skills.list(BOT)).toEqual([])
  })
})

describe('catalog', () => {
  it('has only valid entries with unique slugs, names and server names', () => {
    for (const entry of CATALOG) {
      const parsed = marketplaceEntrySchema.safeParse(entry)
      expect(parsed.success, `${entry.slug}: ${parsed.success ? '' : parsed.error.message}`).toBe(true)
    }
    const unique = (values: string[]): void => expect(new Set(values).size).toBe(values.length)
    unique(CATALOG.map((entry) => entry.slug))
    unique(CATALOG.map((entry) => entry.name.toLowerCase()))
    unique(CATALOG.flatMap((entry) => (entry.server ? [entry.server.name] : [])))
  })

  it('gives every connector a server whose sign-in matches its secrets', () => {
    const connectors = CATALOG.filter((entry) => entry.kind === 'connector')
    expect(connectors.length).toBeGreaterThanOrEqual(20)
    for (const entry of connectors) {
      expect(entry.server, entry.slug).toBeDefined()
      expect(entry.skillMd, entry.slug).toBeUndefined()
      const secrets = entry.server?.secrets ?? []
      const hasRequired = secrets.some((field) => field.optional !== true)
      // "secret" means the user must paste something; anything else must work without.
      expect(entry.signIn === 'secret', entry.slug).toBe(hasRequired)
      const placement = entry.server?.transport.kind === 'stdio' ? 'env' : 'header'
      for (const field of secrets) expect(field.placement, entry.slug).toBe(placement)
      if (entry.signIn === 'oauth') expect(entry.server?.transport.kind, entry.slug).toBe('http')
      if (entry.server?.transport.kind === 'http') {
        expect(entry.server.transport.url.startsWith('https://'), entry.slug).toBe(true)
      }
    }
  })

  it('gives every skill a short SKILL.md with a name and description', () => {
    const skills = CATALOG.filter((entry) => entry.kind === 'skill')
    expect(skills.length).toBeGreaterThanOrEqual(10)
    for (const entry of skills) {
      expect(entry.server, entry.slug).toBeUndefined()
      const header = readSkillHeader(entry.skillMd ?? '')
      expect(header.name, entry.slug).toBe(entry.slug)
      expect(header.description.length, entry.slug).toBeGreaterThan(20)
      expect((entry.skillMd ?? '').split('\n').length, entry.slug).toBeLessThanOrEqual(66)
    }
  })
})

describe('MarketplaceService', () => {
  const service = (botIds: string[] = [BOT, OTHER]): MarketplaceService =>
    new MarketplaceService({
      userData: dir,
      secretBox: () => box,
      botIds: () => Promise.resolve(botIds),
      platform: 'linux',
    })

  it('reports install state for connectors and skills', async () => {
    const marketplace = service()
    const before = await marketplace.list()
    expect(before).toHaveLength(CATALOG.length)
    expect(before.every((item) => item.serverId === null && !item.needsSetup)).toBe(true)
    expect(before.every((item) => item.botIds?.length === 0)).toBe(true)

    const github = await marketplace.install('github', [BOT])
    expect(github.serverId).not.toBeNull()
    expect(github.needsSetup).toBe(true)
    expect(github.botIds).toEqual([BOT])
    const saved = await marketplace.servers.get(github.serverId ?? '')
    expect(saved).toMatchObject({ enabled: false, catalogSlug: 'github', name: 'github' })

    await marketplace.servers.setSecrets(github.serverId ?? '', { Authorization: SECRET })
    // Installing again changes who may use it and keeps the server and its secret.
    const widened = await marketplace.install('github', null)
    expect(widened).toMatchObject({ serverId: github.serverId, needsSetup: false, botIds: null })

    const context7 = await marketplace.install('context7', null)
    expect(context7.needsSetup).toBe(false)
    expect((await marketplace.servers.get(context7.serverId ?? ''))?.enabled).toBe(true)

    const removed = await marketplace.uninstall('github')
    expect(removed).toMatchObject({ serverId: null, needsSetup: false, botIds: [] })
    expect(await everythingOnDisk(dir)).not.toContain(SECRET)
    await expect(marketplace.install('not-in-catalog', null)).rejects.toThrow(/not in the marketplace/)
  })

  it('installs a skill into the given bots, or all of them, and removes it everywhere', async () => {
    const marketplace = service()
    expect((await marketplace.install('code-review', [BOT])).botIds).toEqual([BOT])
    expect((await marketplace.extensions(BOT)).skills).toEqual([
      expect.objectContaining({ slug: 'code-review', name: 'Code review', source: 'catalog', enabled: true }),
    ])
    expect((await marketplace.extensions(OTHER)).skills).toEqual([])

    expect((await marketplace.install('code-review', null)).botIds).toEqual([BOT, OTHER])
    expect(existsSync(join(dir, 'bots', OTHER, 'home', '.agents', 'skills', 'code-review', 'SKILL.md'))).toBe(true)

    expect((await marketplace.uninstall('code-review')).botIds).toEqual([])
    expect((await marketplace.extensions(OTHER)).skills).toEqual([])
  })

  it('lists for a bot only the servers it may use', async () => {
    const marketplace = service()
    await marketplace.servers.add({ ...local, botIds: [OTHER] })
    await marketplace.servers.add({ ...local, name: 'shared' })
    expect((await marketplace.extensions(BOT)).servers.map((server) => server.name)).toEqual(['shared'])
    expect((await marketplace.extensions(OTHER)).servers.map((server) => server.name)).toEqual(['files', 'shared'])
  })
})

describe('session MCP hook', () => {
  const service = (platform: NodeJS.Platform = 'linux'): MarketplaceService =>
    new MarketplaceService({ userData: dir, secretBox: () => box, botIds: () => Promise.resolve([BOT]), platform })

  it('gives nothing to a session outside a bot project', async () => {
    const marketplace = service()
    await marketplace.servers.add(local)
    expect(await marketplace.sessionServers({ projectId: 'proj_123' })).toEqual([])
    expect(await marketplace.sessionServers({ projectId: 'adhoc' })).toEqual([])
  })

  it('resolves secrets into headers and variables at the moment of use', async () => {
    const marketplace = service()
    const github = await marketplace.servers.add(remote)
    await marketplace.servers.setSecrets(github.id, { Authorization: SECRET })
    const keyed = await marketplace.servers.add({
      name: 'search',
      title: 'Search',
      transport: { kind: 'stdio', command: 'uvx', args: ['search-mcp'], env: { MODE: 'fast' } },
      secrets: [{ key: 'API_KEY', label: 'Key', placement: 'env' }],
    })
    await marketplace.servers.setSecrets(keyed.id, { API_KEY: 'k-123' })
    await marketplace.servers.add(local)

    expect(await marketplace.sessionServers({ projectId: BOT })).toEqual([
      {
        kind: 'http',
        name: 'github',
        url: 'https://api.githubcopilot.com/mcp/',
        headers: { Authorization: `Bearer ${SECRET}` },
      },
      { kind: 'stdio', name: 'search', command: 'uvx', args: ['search-mcp'], env: { MODE: 'fast', API_KEY: 'k-123' } },
      { kind: 'stdio', name: 'files', command: 'npx', args: ['-y', 'pkg', join(dir, 'bots', BOT, 'home')], env: {} },
    ])
    // Resolving wrote nothing: the value is still only in the encrypted file.
    expect(await everythingOnDisk(dir)).not.toContain(SECRET)
  })

  it('skips servers that are off, not allowed, or missing a required secret', async () => {
    const marketplace = service()
    await marketplace.servers.add(remote)
    const off = await marketplace.servers.add(local)
    await marketplace.servers.update(off.id, { enabled: false })
    await marketplace.servers.add({ ...local, name: 'theirs', botIds: [OTHER] })
    expect(await marketplace.sessionServers({ projectId: BOT })).toEqual([])
  })

  it('leaves out an optional secret that was never set and keeps the server', async () => {
    const marketplace = service()
    await marketplace.install('context7', null)
    expect(await marketplace.sessionServers({ projectId: BOT })).toEqual([
      { kind: 'http', name: 'context7', url: 'https://mcp.context7.com/mcp', headers: {} },
    ])
  })

  it('runs npm shims through cmd on Windows, where a .cmd cannot be started directly', async () => {
    const marketplace = service('win32')
    await marketplace.servers.add(local)
    const [server] = await marketplace.sessionServers({ projectId: BOT })
    expect(server).toMatchObject({ command: 'cmd', args: ['/c', 'npx', '-y', 'pkg', join(dir, 'bots', BOT, 'home')] })
  })

  it('reshapes servers for each transport without losing or inventing any', () => {
    const servers = [
      { kind: 'http' as const, name: 'remote', url: 'https://x.test/mcp', headers: { A: 'b' } },
      { kind: 'stdio' as const, name: 'local', command: 'uvx', args: ['x'], env: { K: 'v' } },
    ]
    expect(toSdkMcpServers(servers)).toEqual({
      remote: { type: 'http', url: 'https://x.test/mcp', headers: { A: 'b' } },
      local: { type: 'stdio', command: 'uvx', args: ['x'], env: { K: 'v' } },
    })
    expect(toAcpMcpServers(servers)).toEqual([
      { type: 'http', name: 'remote', url: 'https://x.test/mcp', headers: [{ name: 'A', value: 'b' }] },
      { name: 'local', command: 'uvx', args: ['x'], env: [{ name: 'K', value: 'v' }] },
    ])
    // Pi's bridge is only known to take remote servers; Ari Core only local ones.
    expect(Object.keys(toPiMcpServers(servers))).toEqual(['remote'])
    expect(toCoreMcpServers(servers).map((server) => server.name)).toEqual(['local'])
    expect(toSdkMcpServers(undefined)).toEqual({})
    expect(toAcpMcpServers(undefined)).toEqual([])
  })
})
