// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SessionStore } from '@ari/engine/session-store'
import { DriverRegistry } from '@ari/providers/registry'
import type { AdapterSession } from '@ari/providers/driver'
import { Engine } from './engine'

let repo: string
let store: SessionStore
const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'ari-no-checkpoints-'))
  store = new SessionStore({ rootDir: join(repo, '.conversations') })
  git('init', '-q')
  git('config', 'core.autocrlf', 'false')
  await writeFile(join(repo, '.gitignore'), '.conversations/\n')
  await writeFile(join(repo, 'file.txt'), 'User staged work\n')
  git('add', '.')
  await writeFile(join(repo, 'file.txt'), 'User uncommitted work\n')
  await store.append('s', {
    type: 'session.created',
    session: {
      id: 's',
      projectId: repo,
      title: 'Fast conversation',
      driverKind: 'claude',
      modelId: null,
      permissionMode: 'ask',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    },
  })
})
afterEach(async () => {
  await store.close()
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

it('continues a reopened conversation on its original native provider thread', async () => {
  const received: AdapterSession[] = []
  const registry = new DriverRegistry()
  registry.register({
    kind: 'claude',
    create: async (session) => {
      received.push(session)
      return {
        start: async function* () {
          yield { type: 'session-ref' as const, ref: 'persistent-native-thread' }
          yield { type: 'text-delta' as const, text: 'Saved reply' }
          yield { type: 'done' as const }
        },
        dispose: async () => {},
        interrupt: () => {},
      }
    },
  })
  const first = new Engine({ store, registry, publish: () => {} })
  await first.dispatch({
    type: 'turn.start',
    sessionId: 's',
    text: 'First message',
    attachments: [],
  })
  await first.quiesce('s')
  await store.close()
  store = new SessionStore({ rootDir: join(repo, '.conversations') })
  const second = new Engine({ store, registry, publish: () => {} })
  await second.dispatch({
    type: 'turn.start',
    sessionId: 's',
    text: 'Continue our conversation',
    attachments: [],
  })
  await second.quiesce('s')
  expect(received).toHaveLength(2)
  expect(received[1]?.resumeOf).toBe('persistent-native-thread')
  expect(received[1]?.permissionMode).toBe('ask')
  expect(
    (await store.load('s')).messages.filter((message) => message.role === 'user'),
  ).toHaveLength(2)
})
