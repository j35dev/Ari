// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import type { Command } from '@ari/contracts/commands'
import type { JournalEvent } from '@ari/contracts/events'
import { SessionStore } from '@ari/engine/session-store'
import type { AdapterSession, Driver } from '@ari/providers/driver'
import { DriverRegistry } from '@ari/providers/registry'
import { Engine } from '../engine'
import { aesGcmSecretBox } from '../secret-box'
import { MarketplaceService } from './index'

const BOT = 'bot_alpha01'
const SECRET = 'lin_api_never-journal-this-0987'

let dir: string
let store: SessionStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-bot-mcp-'))
  store = new SessionStore({ storage: 'jsonl', rootDir: join(dir, 'sessions') })
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** Records what each turn was created with, then answers and finishes. */
function recordingDriver(created: AdapterSession[]): Driver {
  return {
    kind: 'claude',
    create: (session) => {
      created.push(session)
      const iterator = (async function* (): AsyncGenerator<AgentEvent> {
        yield { type: 'text-delta', text: 'ok' }
        yield { type: 'done' }
      })()
      return Promise.resolve({
        start: () => ({ [Symbol.asyncIterator]: () => iterator }),
        interrupt: () => undefined,
        dispose: () => Promise.resolve(),
      })
    },
  }
}

async function runTurn(engine: Engine, sessionId: string, projectId: string): Promise<void> {
  await store.append(sessionId, {
    type: 'session.created',
    session: {
      id: sessionId,
      projectId,
      title: 'Chat',
      driverKind: 'claude',
      modelId: null,
      permissionMode: 'ask',
      status: 'idle',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  })
  await engine.dispatch({ type: 'turn.start', sessionId, text: 'hello' } as Command)
  const startedAt = Date.now()
  while ((await store.load(sessionId)).status !== 'idle' || (await store.load(sessionId)).messages.length < 2) {
    if (Date.now() - startedAt > 15_000) throw new Error('turn never settled')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

async function everythingOnDisk(root: string): Promise<string> {
  let text = ''
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) text += await readFile(join(entry.parentPath, entry.name), 'latin1')
  }
  return text
}

it("hands a bot's servers to its own turns only, and keeps their secrets off disk", async () => {
  const box = aesGcmSecretBox(randomBytes(32))
  const keyed = new MarketplaceService({
    userData: dir,
    secretBox: () => box,
    botIds: () => Promise.resolve([BOT]),
    platform: 'linux',
  })
  const linear = await keyed.install('linear', [BOT])
  await keyed.servers.setSecrets(linear.serverId ?? '', { Authorization: SECRET })
  // A connector that still needs its token must not reach the turn.
  await keyed.install('github', [BOT])

  const created: AdapterSession[] = []
  const published: JournalEvent[] = []
  const registry = new DriverRegistry()
  registry.register(recordingDriver(created))
  const engine = new Engine({
    store,
    registry,
    publish: (_sessionId, event) => published.push(event),
    resolveWorkspace: () => Promise.resolve(dir),
    sessionMcpServers: (session) => keyed.sessionServers(session),
  })

  await runTurn(engine, 'sess_bot_chat', BOT)
  await runTurn(engine, 'sess_project', 'proj_1')

  expect(created).toHaveLength(2)
  expect(created[0]?.mcpServers).toEqual([
    {
      kind: 'http',
      name: 'linear',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: `Bearer ${SECRET}` },
    },
  ])
  expect(created[1]?.mcpServers).toBeUndefined()

  // Not in what subscribers saw, and not in any journal or config file.
  expect(JSON.stringify(published)).not.toContain(SECRET)
  expect(await everythingOnDisk(dir)).not.toContain(SECRET)
})

it('still runs the turn when the servers cannot be read', async () => {
  const created: AdapterSession[] = []
  const registry = new DriverRegistry()
  registry.register(recordingDriver(created))
  const engine = new Engine({
    store,
    registry,
    publish: () => undefined,
    resolveWorkspace: () => Promise.resolve(dir),
    sessionMcpServers: () => Promise.reject(new Error('disk gone')),
  })
  await runTurn(engine, 'sess_bot_broken', BOT)
  expect(created).toHaveLength(1)
  expect(created[0]?.mcpServers).toBeUndefined()
})
