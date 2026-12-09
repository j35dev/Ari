import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { SecretBox } from '@ari/ari-core/endpoints'
import {
  mcpServerInputSchema,
  mcpServerSchema,
  type McpServer,
  type McpServerInput,
  type McpTransport,
  type SecretField,
} from '@ari/contracts/bots'
import { readJson, Serial, writeAtomic } from './files'

export const MCP_SERVER_MAX = 100

/** Ari's own browser server owns this name in every session. */
const RESERVED_NAME = /^ari[-_]browser$/

/** What `servers.json` holds: everything but which secrets have a value. */
const storedServerSchema = mcpServerSchema.omit({ secretsSet: true })
type StoredServer = z.infer<typeof storedServerSchema>

/** `secrets.json`: server id to secret key to ciphertext. Never plain text. */
const secretsFileSchema = z.record(z.string(), z.record(z.string(), z.string()))
type SecretsFile = z.infer<typeof secretsFileSchema>

export type McpServerPatch = Partial<
  Pick<McpServer, 'title' | 'transport' | 'secrets' | 'enabled' | 'botIds'>
>

export interface McpServerStoreOptions {
  /** Folder holding servers.json and secrets.json, typically `<userData>/mcp`. */
  dir: string
  /** Encrypts secret values at rest; resolved lazily, since the keyring may not be ready at start. */
  secretBox: () => SecretBox
  now?: () => number
}

function required(fields: readonly SecretField[]): SecretField[] {
  return fields.filter((field) => field.optional !== true)
}

/** A stdio server takes variables and a remote one takes headers; the other placement has nowhere to go. */
function assertPlacement(transport: McpTransport, secrets: readonly SecretField[]): void {
  const placement = transport.kind === 'stdio' ? 'env' : 'header'
  const keys = new Set<string>()
  for (const field of secrets) {
    if (field.placement !== placement) {
      throw new Error(
        transport.kind === 'stdio'
          ? `A local server takes secrets as variables; "${field.key}" is set up as a header.`
          : `A remote server takes secrets as headers; "${field.key}" is set up as a variable.`,
      )
    }
    if (keys.has(field.key)) throw new Error(`The secret "${field.key}" is listed twice.`)
    keys.add(field.key)
  }
}

/**
 * MCP servers saved on this machine, shared by every bot allowed to use them.
 *
 * Two files: `servers.json` is the configuration and is safe to read, and
 * `secrets.json` holds only ciphertext from the app's secret box. A secret's
 * plain value exists in memory at two moments: when the user saves it and
 * when a bot's turn starts.
 */
export class McpServerStore {
  readonly #serversPath: string
  readonly #secretsPath: string
  readonly #box: () => SecretBox
  readonly #now: () => number
  readonly #serial = new Serial()

  constructor(options: McpServerStoreOptions) {
    this.#serversPath = join(options.dir, 'servers.json')
    this.#secretsPath = join(options.dir, 'secrets.json')
    this.#box = options.secretBox
    this.#now = options.now ?? Date.now
  }

  /** Entries that still parse; one bad record never hides the rest. */
  async #readServers(): Promise<StoredServer[]> {
    const parsed = await readJson(this.#serversPath)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((value) => {
      const result = storedServerSchema.safeParse(value)
      return result.success ? [result.data] : []
    })
  }

  async #readSecrets(): Promise<SecretsFile> {
    const result = secretsFileSchema.safeParse(await readJson(this.#secretsPath))
    return result.success ? result.data : {}
  }

  async #writeServers(servers: StoredServer[]): Promise<void> {
    await writeAtomic(this.#serversPath, JSON.stringify(servers, null, 2))
  }

  async #writeSecrets(secrets: SecretsFile): Promise<void> {
    await writeAtomic(this.#secretsPath, JSON.stringify(secrets, null, 2))
  }

  /** A secret counts as set only while its ciphertext still decrypts on this machine. */
  #view(server: StoredServer, secrets: SecretsFile): McpServer {
    const stored = secrets[server.id] ?? {}
    const box = this.#box()
    const secretsSet = server.secrets
      .map((field) => field.key)
      .filter((key) => {
        const cipher = stored[key]
        return cipher !== undefined && box.decrypt(cipher) !== null
      })
    return { ...server, secretsSet }
  }

  async list(): Promise<McpServer[]> {
    const [servers, secrets] = await Promise.all([this.#readServers(), this.#readSecrets()])
    return servers.map((server) => this.#view(server, secrets))
  }

  async get(serverId: string): Promise<McpServer | null> {
    return (await this.list()).find((server) => server.id === serverId) ?? null
  }

  /**
   * Saves a server. It starts enabled only when nothing is left to fill in: a
   * server waiting for a key would fail on every turn until the user got to it.
   */
  add(
    input: McpServerInput,
    extra: { catalogSlug?: string | null } = {},
  ): Promise<McpServer> {
    return this.#serial.run(async () => {
      const parsed = mcpServerInputSchema.parse(input)
      assertPlacement(parsed.transport, parsed.secrets)
      if (RESERVED_NAME.test(parsed.name)) {
        throw new Error(`"${parsed.name}" is the name of Ari's own browser server.`)
      }
      const servers = await this.#readServers()
      if (servers.length >= MCP_SERVER_MAX) {
        throw new Error(`This machine already has ${MCP_SERVER_MAX} servers. Remove one first.`)
      }
      if (servers.some((server) => server.name === parsed.name)) {
        throw new Error(`A server named "${parsed.name}" already exists.`)
      }
      const server: StoredServer = {
        id: `mcp_${randomBytes(6).toString('hex')}`,
        name: parsed.name,
        title: parsed.title,
        transport: parsed.transport,
        secrets: parsed.secrets,
        enabled: required(parsed.secrets).length === 0,
        botIds: parsed.botIds ?? null,
        catalogSlug: extra.catalogSlug ?? null,
        createdAt: this.#now(),
      }
      await this.#writeServers([...servers, server])
      return this.#view(server, await this.#readSecrets())
    })
  }

  update(serverId: string, patch: McpServerPatch): Promise<McpServer> {
    return this.#serial.run(async () => {
      const servers = await this.#readServers()
      const current = servers.find((server) => server.id === serverId)
      if (!current) throw new Error('That server is no longer saved.')
      const next: StoredServer = storedServerSchema.parse({
        ...current,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.transport !== undefined ? { transport: patch.transport } : {}),
        ...(patch.secrets !== undefined ? { secrets: patch.secrets } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.botIds !== undefined ? { botIds: patch.botIds } : {}),
      })
      assertPlacement(next.transport, next.secrets)
      const secrets = await this.#readSecrets()
      // Values for fields that no longer exist would otherwise sit on disk forever.
      const kept = new Set(next.secrets.map((field) => field.key))
      const stored = secrets[serverId]
      if (stored && Object.keys(stored).some((key) => !kept.has(key))) {
        secrets[serverId] = Object.fromEntries(
          Object.entries(stored).filter(([key]) => kept.has(key)),
        )
        await this.#writeSecrets(secrets)
      }
      await this.#writeServers(servers.map((server) => (server.id === serverId ? next : server)))
      return this.#view(next, secrets)
    })
  }

  remove(serverId: string): Promise<{ removed: true }> {
    return this.#serial.run(async () => {
      const servers = await this.#readServers()
      await this.#writeServers(servers.filter((server) => server.id !== serverId))
      const secrets = await this.#readSecrets()
      if (serverId in secrets) {
        await this.#writeSecrets(
          Object.fromEntries(Object.entries(secrets).filter(([id]) => id !== serverId)),
        )
      }
      return { removed: true }
    })
  }

  /**
   * Stores or clears secret values; an empty string clears one. A server that
   * was waiting on its last required secret turns on when it arrives. One the
   * user turned off stays off.
   */
  setSecrets(serverId: string, values: Record<string, string>): Promise<McpServer> {
    return this.#serial.run(async () => {
      const servers = await this.#readServers()
      const server = servers.find((candidate) => candidate.id === serverId)
      if (!server) throw new Error('That server is no longer saved.')
      const secrets = await this.#readSecrets()
      const before = this.#view(server, secrets)
      const stored = { ...(secrets[serverId] ?? {}) }
      const box = this.#box()
      for (const [key, value] of Object.entries(values)) {
        if (!server.secrets.some((field) => field.key === key)) {
          throw new Error(`"${key}" is not a secret this server asks for.`)
        }
        // A line break would let a pasted value add a header of its own.
        if (/[\r\n\0]/.test(value)) throw new Error('A secret cannot contain a line break.')
        if (value === '') delete stored[key]
        else stored[key] = box.encrypt(value)
      }
      const nextSecrets = { ...secrets, [serverId]: stored }
      await this.#writeSecrets(nextSecrets)
      const after = this.#view(server, nextSecrets)
      if (!server.enabled && isMissingSecrets(before) && !isMissingSecrets(after)) {
        const enabled = { ...server, enabled: true }
        await this.#writeServers(servers.map((item) => (item.id === serverId ? enabled : item)))
        return this.#view(enabled, nextSecrets)
      }
      return after
    })
  }

  /**
   * Plain secret values for one server, for the moment a turn starts. Never
   * sent over RPC and never logged; callers hand them straight to the provider.
   */
  async secretValues(serverId: string): Promise<Record<string, string>> {
    const stored = (await this.#readSecrets())[serverId] ?? {}
    const box = this.#box()
    const values: Record<string, string> = {}
    for (const [key, cipher] of Object.entries(stored)) {
      const value = box.decrypt(cipher)
      if (value !== null) values[key] = value
    }
    return values
  }
}

/** True while a required secret has no stored value. */
export function isMissingSecrets(server: Pick<McpServer, 'secrets' | 'secretsSet'>): boolean {
  return required(server.secrets).some((field) => !server.secretsSet.includes(field.key))
}

/** Whether a bot may use a server: listed, or the server is open to every bot. */
export function allowsBot(server: Pick<McpServer, 'botIds'>, botId: string): boolean {
  return server.botIds === null || server.botIds.includes(botId)
}
