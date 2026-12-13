import { join } from 'node:path'
import type { SecretBox } from '@ari/ari-core/endpoints'
import {
  isBotProjectId,
  type BotExtensions,
  type BotSkill,
  type MarketplaceEntry,
  type MarketplaceItem,
  type McpServer,
} from '@ari/contracts/bots'
import type { SessionMcpServer } from '@ari/providers/driver'
import { createLogger } from '@ari/shared/logger'
import type { RpcRegistry } from '../rpc-registry'
import { BotSkillStore } from './bot-skills'
import { CATALOG } from './catalog'
import { allowsBot, isMissingSecrets, McpServerStore, type McpServerPatch } from './mcp-servers'
import { resolveSessionServer } from './session-mcp'

export { toAcpMcpServers, toCoreMcpServers, toPiMcpServers, toSdkMcpServers } from './session-mcp'

const log = createLogger('desktop:marketplace')

export interface MarketplaceServiceOptions {
  /** Ari's data directory. Servers live in `<userData>/mcp`, bots in `<userData>/bots`. */
  userData: string
  /** The app's secret box; resolved on first use so the OS keyring has time to come up. */
  secretBox: () => SecretBox
  catalog?: readonly MarketplaceEntry[]
  /** Bots that exist, for "every bot" installs. Defaults to the bot folders on disk. */
  botIds?: () => Promise<string[]>
  platform?: NodeJS.Platform
}

/**
 * Skills and MCP servers for bots, and the catalog they are installed from.
 * A skill belongs to one bot and lives in its home. A server is saved once per
 * machine with the list of bots allowed to use it, and reaches a bot's session
 * through {@link MarketplaceService.sessionServers} when a turn starts.
 */
export class MarketplaceService {
  readonly servers: McpServerStore
  readonly skills: BotSkillStore
  readonly #botsDir: string
  readonly #catalog: readonly MarketplaceEntry[]
  readonly #botIds: () => Promise<string[]>
  readonly #platform: NodeJS.Platform | undefined

  constructor(options: MarketplaceServiceOptions) {
    this.#botsDir = join(options.userData, 'bots')
    this.servers = new McpServerStore({
      dir: join(options.userData, 'mcp'),
      secretBox: options.secretBox,
    })
    this.skills = new BotSkillStore(this.#botsDir)
    this.#catalog = options.catalog ?? CATALOG
    this.#botIds = options.botIds ?? (() => this.skills.botIds())
    this.#platform = options.platform
  }

  #entry(slug: string): MarketplaceEntry {
    const entry = this.#catalog.find((candidate) => candidate.slug === slug)
    if (!entry) throw new Error('That is not in the marketplace.')
    return entry
  }

  /** A bot's installed skills and the servers it is allowed to use. */
  async extensions(botId: string): Promise<BotExtensions> {
    const [skills, servers] = await Promise.all([this.skills.list(botId), this.servers.list()])
    return { skills, servers: servers.filter((server) => allowsBot(server, botId)) }
  }

  async #skillsByBot(): Promise<Map<string, BotSkill[]>> {
    const ids = await this.#botIds()
    const lists = await Promise.all(ids.map((id) => this.skills.list(id)))
    return new Map(ids.map((id, index) => [id, lists[index] ?? []]))
  }

  #item(
    entry: MarketplaceEntry,
    servers: readonly McpServer[],
    skillsByBot: ReadonlyMap<string, BotSkill[]>,
  ): MarketplaceItem {
    if (entry.kind === 'connector') {
      const server = servers.find((candidate) => candidate.catalogSlug === entry.slug)
      return {
        entry,
        serverId: server?.id ?? null,
        needsSetup: server !== undefined && isMissingSecrets(server),
        botIds: server ? server.botIds : [],
      }
    }
    if (entry.kind === 'blueprint') {
      return { entry, serverId: null, needsSetup: false, botIds: [] }
    }
    const botIds = [...skillsByBot]
      .filter(([, skills]) => skills.some((skill) => skill.slug === entry.slug))
      .map(([id]) => id)
    return { entry, serverId: null, needsSetup: false, botIds }
  }

  async list(): Promise<MarketplaceItem[]> {
    const [servers, skillsByBot] = await Promise.all([this.servers.list(), this.#skillsByBot()])
    return this.#catalog.map((entry) => this.#item(entry, servers, skillsByBot))
  }

  async #itemFor(entry: MarketplaceEntry): Promise<MarketplaceItem> {
    const [servers, skillsByBot] = await Promise.all([this.servers.list(), this.#skillsByBot()])
    return this.#item(entry, servers, skillsByBot)
  }

  /**
   * Connector: saves the entry's server for the given bots (null for every
   * bot), or changes who may use one already saved. Skill: installs it into
   * each given bot, or every bot there is.
   */
  async install(slug: string, botIds: string[] | null): Promise<MarketplaceItem> {
    const entry = this.#entry(slug)
    if (entry.kind === 'connector') {
      if (!entry.server) throw new Error('That connector has no server to install.')
      const existing = (await this.servers.list()).find((server) => server.catalogSlug === slug)
      if (existing) await this.servers.update(existing.id, { botIds })
      else await this.servers.add({ ...entry.server, botIds }, { catalogSlug: slug })
    } else if (entry.kind === 'skill' || entry.kind === 'playbook') {
      if (entry.skillMd === undefined) throw new Error('That entry has nothing to install.')
      for (const botId of botIds ?? (await this.#botIds())) {
        await this.skills.write(botId, slug, entry.skillMd, 'catalog', entry.name)
      }
    } else {
      throw new Error('Create a bot from this blueprint instead of installing it.')
    }
    return this.#itemFor(entry)
  }

  /** Removes a connector's saved server and its secrets, or a skill/playbook from every bot that has it. */
  async uninstall(slug: string): Promise<MarketplaceItem> {
    const entry = this.#entry(slug)
    if (entry.kind === 'connector') {
      for (const server of await this.servers.list()) {
        if (server.catalogSlug === slug) await this.servers.remove(server.id)
      }
    } else if (entry.kind === 'skill' || entry.kind === 'playbook') {
      for (const botId of await this.#botIds()) await this.skills.remove(botId, slug)
    }
    return this.#itemFor(entry)
  }

  /**
   * The MCP servers a session's turn should start with: none unless the
   * session lives in a bot's home project, then every server that bot may use
   * which is on and has its required secrets. Secrets are decrypted here, at
   * the moment of use, and returned only to the caller that starts the turn.
   */
  async sessionServers(session: { projectId: string }): Promise<SessionMcpServer[]> {
    if (!isBotProjectId(session.projectId)) return []
    const botId = session.projectId
    const home = join(this.#botsDir, botId, 'home')
    const resolved: SessionMcpServer[] = []
    for (const server of await this.servers.list()) {
      if (!allowsBot(server, botId)) continue
      const secrets = server.secrets.length > 0 ? await this.servers.secretValues(server.id) : {}
      const ready = resolveSessionServer(server, secrets, {
        home,
        ...(this.#platform ? { platform: this.#platform } : {}),
      })
      if (ready) resolved.push(ready)
      // Only the name: the reason a server was left out must never carry a value.
      else if (server.enabled)
        log.info('bot server skipped: missing a secret', { server: server.name })
    }
    return resolved
  }
}

export function registerMarketplaceRpc(r: RpcRegistry, marketplace: MarketplaceService): void {
  const { servers, skills } = marketplace
  r.register('bots.extensions.get', ({ botId }) => marketplace.extensions(botId))
  r.register('bots.skills.install', async ({ botId, slug }) => {
    await marketplace.install(slug, [botId])
    return marketplace.extensions(botId)
  })
  r.register('bots.skills.installFolder', async ({ botId, path }) => {
    await skills.installFolder(botId, path)
    return marketplace.extensions(botId)
  })
  r.register('bots.skills.write', async ({ botId, slug, skillMd }) => {
    await skills.write(botId, slug, skillMd)
    return marketplace.extensions(botId)
  })
  r.register('bots.skills.setEnabled', async ({ botId, slug, enabled }) => {
    await skills.setEnabled(botId, slug, enabled)
    return marketplace.extensions(botId)
  })
  r.register('bots.skills.remove', async ({ botId, slug }) => {
    await skills.remove(botId, slug)
    return marketplace.extensions(botId)
  })

  r.register('mcp.servers.list', () => servers.list())
  r.register('mcp.servers.add', ({ server }) => servers.add(server))
  r.register('mcp.servers.update', ({ serverId, patch }) =>
    servers.update(serverId, patch as McpServerPatch),
  )
  r.register('mcp.servers.remove', ({ serverId }) => servers.remove(serverId))
  r.register('mcp.servers.setSecrets', ({ serverId, values }) =>
    servers.setSecrets(serverId, values),
  )

  r.register('marketplace.list', () => marketplace.list())
  r.register('marketplace.install', ({ slug, botIds }) => marketplace.install(slug, botIds))
  r.register('marketplace.uninstall', ({ slug }) => marketplace.uninstall(slug))
}
