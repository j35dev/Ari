import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AriCoreDriver } from './ari-core-driver'
import { MemoryConversationStore } from './conversation-store'
import { EndpointStore } from './endpoints'
import { streamChatAnthropic } from './protocols/anthropic-messages'

/**
 * What an Anthropic endpoint can serve from its cache over a whole session:
 * the real driver, loop and client, with only the network replaced. The cache
 * matches on the exact rendered prefix, so every check here is about bytes.
 */

interface Block {
  text: string
  marked: boolean
}

/** The request in the order the API renders it: tools, system, conversation. */
function rendered(raw: string): Block[] {
  const body = JSON.parse(raw) as {
    tools?: Record<string, unknown>[]
    system?: Record<string, unknown>[]
    messages: { role: string; content: string | Record<string, unknown>[] }[]
  }
  const blocksOf = (content: string | Record<string, unknown>[]) =>
    typeof content === 'string' ? [{ type: 'text', text: content }] : content
  const block = (at: string, { cache_control: mark, ...rest }: Record<string, unknown>): Block => ({
    text: at + JSON.stringify(rest),
    marked: mark !== undefined,
  })
  return [
    ...(body.tools ?? []).map((t) => block('tools', t)),
    ...(body.system ?? []).map((s) => block('system', s)),
    ...body.messages.flatMap((m) => blocksOf(m.content).map((b) => block(m.role, b))),
  ]
}

const textOf = (blocks: Block[]) => blocks.map((b) => b.text).join('')
const upToLastMark = (blocks: Block[]) =>
  textOf(blocks.slice(0, blocks.findLastIndex((b) => b.marked) + 1))

describe('prompt cache over a session', () => {
  let root: string
  let workspace: string
  let bodies: string[]
  let conversations: MemoryConversationStore
  let endpoints: EndpointStore

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ari-prompt-cache-'))
    workspace = join(root, 'workspace')
    await mkdir(workspace)
    const lines = Array.from({ length: 600 }, (_, i) => `line ${i} of the file under test`)
    await writeFile(join(workspace, 'notes.txt'), lines.join('\n'), 'utf8')
    bodies = []
    conversations = new MemoryConversationStore()
    endpoints = new EndpointStore({ dir: root })
    await endpoints.upsert({
      id: 'an',
      name: 'Anthropic',
      baseUrl: 'https://an.test',
      flavor: 'anthropic-messages',
      model: 'claude-test',
      headers: {},
    })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  /** One turn in which the model reads `calls` different pages, one per round. */
  async function turn(prompt: string, calls: number): Promise<void> {
    let round = 0
    const driver = new AriCoreDriver(endpoints, {
      conversations,
      clients: {
        anthropic: (request) =>
          streamChatAnthropic(request, async (_url, init) => {
            bodies.push(String(init.body as string))
            round++
            const page = JSON.stringify({ path: 'notes.txt', offset: bodies.length, limit: 30 })
            const reply =
              round > calls
                ? [{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } }]
                : [
                    {
                      type: 'content_block_start',
                      index: 0,
                      content_block: { type: 'tool_use', id: `c${bodies.length}`, name: 'read' },
                    },
                    {
                      type: 'content_block_delta',
                      index: 0,
                      delta: { type: 'input_json_delta', partial_json: page },
                    },
                    { type: 'content_block_stop', index: 0 },
                  ]
            return {
              body: (async function* () {
                for (const event of [...reply, { type: 'message_stop' }])
                  yield JSON.stringify(event)
              })(),
              status: 200,
              statusText: 'OK',
            }
          }),
      },
    })
    const adapter = await driver.create({
      sessionId: 's1',
      workspacePath: workspace,
      prompt,
      modelId: 'ep:an',
      permissionMode: 'full',
      resumeOf: null,
    })
    for await (const event of adapter.start()) {
      if (event.type === 'error') throw new Error(event.message)
    }
  }

  /** Every request must start with all the bytes the one before it cached. */
  function expectSharedPrefix(): void {
    const requests = bodies.map(rendered)
    for (const [i, request] of requests.entries()) {
      const previous = requests[i - 1]
      if (!previous) continue
      const cached = upToLastMark(previous)
      // The newest breakpoint closes the request, so nothing is left out of the cache.
      expect(cached).toBe(textOf(previous))
      expect(textOf(request).startsWith(cached), `request ${i} changed the prefix`).toBe(true)
    }
  }

  it('repeats the cached bytes exactly across the steps and turns of a session', async () => {
    await turn('read the notes', 3)
    await turn('and the rest', 2)
    await turn('thanks', 0)
    expect(bodies).toHaveLength(8)
    expectSharedPrefix()
  })

  it('pays for each byte of a 50-call turn once, not once per call', async () => {
    await turn('read everything', 50)
    expect(bodies).toHaveLength(51)

    const written = new Set<string>()
    let notRead = 0
    for (const blocks of bodies.map(rendered)) {
      // A breakpoint reads what an earlier request wrote at the same place.
      const prefixes = blocks.flatMap((b, i) => (b.marked ? [textOf(blocks.slice(0, i + 1))] : []))
      const hit = Math.max(0, ...prefixes.filter((p) => written.has(p)).map((p) => p.length))
      notRead += textOf(blocks).length - hit
      for (const prefix of prefixes) written.add(prefix)
    }
    const whole = textOf(rendered(bodies.at(-1) ?? '')).length
    expect(notRead).toBe(whole)
  })

  it('never sends more than four breakpoints and never stores one', async () => {
    await turn('read the notes', 6)
    await turn('again', 6)
    for (const raw of bodies) expect(raw.split('"cache_control"').length - 1).toBeLessThanOrEqual(4)
    expect(JSON.stringify(await conversations.load('s1'))).not.toContain('cache_control')
  })
})
