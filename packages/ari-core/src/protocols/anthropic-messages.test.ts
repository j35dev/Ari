import { describe, expect, it } from 'vitest'
import { streamChatAnthropic, type AnthropicMessage } from './anthropic-messages'
import type { SseFetch } from './openai-chat'

function sseFrom(lines: string[]): SseFetch {
  return async () => ({
    body: (async function* () {
      for (const line of lines) yield line
    })(),
    status: 200,
    statusText: 'OK',
  })
}

const base = {
  baseUrl: 'https://api.anthropic.com',
  apiKey: 'sk-ant-test',
  model: 'claude-test-model',
  system: 'you are terse',
  messages: [
    { role: 'user' as const, content: 'hi' },
    { role: 'assistant' as const, content: 'hello' },
    { role: 'user' as const, content: 'bye' },
  ],
}

describe('anthropic messages streaming client', () => {
  it('streams thinking/text deltas and usage, terminating on message_stop', async () => {
    const events = []
    for await (const e of streamChatAnthropic(
      base,
      sseFrom([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":12}}}',
        'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"he"}}',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"llo"}}',
        'data: {"type":"message_delta","usage":{"output_tokens":7}}',
        'data: {"type":"message_stop"}',
      ]),
    )) {
      events.push(e)
    }
    expect(events.map((e) => e.type)).toEqual([
      'thinking-delta',
      'text-delta',
      'text-delta',
      'usage',
      'done',
    ])
    if (events[0]?.type === 'thinking-delta') expect(events[0].text).toBe('hmm')
    if (events[3]?.type === 'usage') {
      expect(events[3].inputTokens).toBe(12)
      expect(events[3].outputTokens).toBe(7)
    }
  })

  it('counts cached prompt tokens as input the model read', async () => {
    const events = []
    for await (const e of streamChatAnthropic(
      base,
      sseFrom([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":9,"cache_creation_input_tokens":400,"cache_read_input_tokens":6000}}}',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}',
        'data: {"type":"message_delta","usage":{"output_tokens":3}}',
        'data: {"type":"message_stop"}',
      ]),
    )) {
      events.push(e)
    }
    expect(events.find((e) => e.type === 'usage')).toEqual({
      type: 'usage',
      inputTokens: 6409,
      outputTokens: 3,
      cachedInputTokens: 6000,
      costUsd: null,
    })
  })

  it('surfaces in-stream error events as error + done', async () => {
    const events = []
    for await (const e of streamChatAnthropic(
      base,
      sseFrom([
        'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      ]),
    )) {
      events.push(e)
    }
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
    if (events[0]?.type === 'error') expect(events[0].message).toBe('Overloaded')
  })

  it('surfaces HTTP errors as error + done', async () => {
    const fetcher: SseFetch = async () => ({ body: null, status: 401, statusText: 'Unauthorized' })
    const events = []
    for await (const e of streamChatAnthropic(base, fetcher)) events.push(e)
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
    if (events[0]?.type === 'error') expect(events[0].message).toContain('401')
  })

  it('surfaces network failures as error + done', async () => {
    const fetcher: SseFetch = async () => {
      throw new Error('ECONNREFUSED')
    }
    const events = []
    for await (const e of streamChatAnthropic(base, fetcher)) events.push(e)
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
  })

  it('tolerates malformed data lines without dying', async () => {
    const events = []
    for await (const e of streamChatAnthropic(
      base,
      sseFrom([
        'data: {oops',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}',
        'data: {"type":"message_stop"}',
      ]),
    )) {
      events.push(e)
    }
    expect(events.filter((e) => e.type === 'text-delta')).toHaveLength(1)
  })

  it('sends x-api-key auth, api version, model, max_tokens, system and string messages', async () => {
    const box: { url: string; init?: RequestInit } = { url: '' }
    const fetcher: SseFetch = async (url, init) => {
      box.url = url
      box.init = init
      return {
        body: (async function* () {
          yield 'data: {"type":"message_stop"}'
        })(),
        status: 200,
        statusText: 'OK',
      }
    }
    for await (const _ of streamChatAnthropic(base, fetcher)) void _
    expect(box.url).toBe('https://api.anthropic.com/v1/messages')
    const headers = (box.init?.headers ?? {}) as Record<string, string>
    expect(headers['x-api-key']).toBe('sk-ant-test')
    expect(headers['anthropic-version']).toBe('2023-06-01')
    const body = JSON.parse(String(box.init?.body as string)) as {
      model: string
      max_tokens: number
      system?: string
      messages: { role: string; content: string }[]
      stream: boolean
    }
    expect(body.model).toBe('claude-test-model')
    expect(body.max_tokens).toBe(8192)
    expect(body.system).toBe('you are terse')
    expect(body.stream).toBe(true)
    expect(body.messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'bye' },
    ])
  })

  it('parses a native tool_use stream into a single tool-started event', async () => {
    const events = []
    for await (const e of streamChatAnthropic(
      base,
      sseFrom([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":12}}}',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu_1","name":"read"}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"note.txt\\"}"}}',
        'data: {"type":"content_block_stop","index":0}',
        'data: {"type":"message_delta","usage":{"output_tokens":5}}',
        'data: {"type":"message_stop"}',
      ]),
    )) {
      events.push(e)
    }
    expect(events.map((e) => e.type)).toEqual(['tool-started', 'usage', 'done'])
    if (events[0]?.type === 'tool-started') {
      expect(events[0].callId).toBe('tu_1')
      expect(events[0].name).toBe('read')
      expect(events[0].argsJson).toBe('{"path":"note.txt"}')
    }
    if (events[1]?.type === 'usage') {
      expect(events[1].inputTokens).toBe(12)
      expect(events[1].outputTokens).toBe(5)
    }
  })

  it('advertises tools and marks the system + last tool for caching when opted in', async () => {
    const box: { body?: string } = {}
    const fetcher: SseFetch = async (_url, init) => {
      box.body = String(init.body as string)
      return {
        body: (async function* () {
          yield 'data: {"type":"message_stop"}'
        })(),
        status: 200,
        statusText: 'OK',
      }
    }
    const tools = [
      { name: 'read', description: 'Read', input_schema: { type: 'object' } },
      { name: 'bash', description: 'Bash', input_schema: { type: 'object' } },
    ]
    for await (const _ of streamChatAnthropic({ ...base, tools, cache: true }, fetcher)) void _

    const body = JSON.parse(String(box.body)) as {
      system: { type: string; text: string; cache_control?: unknown }[]
      tools: { name: string; cache_control?: unknown }[]
    }
    expect(body.system).toEqual([
      { type: 'text', text: 'you are terse', cache_control: { type: 'ephemeral' } },
    ])
    expect(body.tools.map((t) => t.name)).toEqual(['read', 'bash'])
    expect(body.tools[0]?.cache_control).toBeUndefined()
    expect(body.tools[1]?.cache_control).toEqual({ type: 'ephemeral' })
  })

  it('leaves an uncached request with a plain string system and no cache markers', async () => {
    const box: { body?: string } = {}
    const fetcher: SseFetch = async (_url, init) => {
      box.body = String(init.body as string)
      return {
        body: (async function* () {
          yield 'data: {"type":"message_stop"}'
        })(),
        status: 200,
        statusText: 'OK',
      }
    }
    const tools = [{ name: 'read', description: 'Read', input_schema: { type: 'object' } }]
    for await (const _ of streamChatAnthropic({ ...base, tools }, fetcher)) void _

    const body = JSON.parse(String(box.body)) as {
      system: string | unknown[]
      tools: { cache_control?: unknown }[]
    }
    expect(body.system).toBe('you are terse')
    expect(body.tools[0]?.cache_control).toBeUndefined()
  })

  it('sends staged images as base64 image blocks', async () => {
    const box: { body?: string } = {}
    const fetcher: SseFetch = async (_url, init) => {
      box.body = String(init.body as string)
      return {
        body: (async function* () {
          yield 'data: {"type":"message_stop"}'
        })(),
        status: 200,
        statusText: 'OK',
      }
    }
    for await (const _ of streamChatAnthropic(
      {
        ...base,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'look' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } },
            ],
          },
        ],
      },
      fetcher,
    )) {
      void _
    }
    const body = JSON.parse(String(box.body)) as {
      messages: { role: string; content: unknown }[]
    }
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } },
        ],
      },
    ])
  })
})

describe('conversation cache breakpoints', () => {
  const MARK = { type: 'ephemeral' }
  const tools = [{ name: 'read', description: 'Read', input_schema: { type: 'object' } }]
  const result = (id: string, content = 'ok') =>
    ({ type: 'tool_result', tool_use_id: id, content }) as const
  const call = (id: string) => ({ type: 'tool_use', id, name: 'read', input: {} }) as const
  const image = {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: 'aGk=' },
  } as const

  type WireBlock = { type: string; cache_control?: unknown }

  async function sent(
    messages: AnthropicMessage[],
    extra: { cache?: boolean; system?: string; tools?: typeof tools } = {},
  ): Promise<{ raw: string; messages: { role: string; content: WireBlock[] }[] }> {
    let raw = ''
    const fetcher: SseFetch = async (_url, init) => {
      raw = String(init.body as string)
      return {
        body: (async function* () {
          yield 'data: {"type":"message_stop"}'
        })(),
        status: 200,
        statusText: 'OK',
      }
    }
    const request = { baseUrl: 'https://an.test', apiKey: null, model: 'm', messages }
    for await (const _ of streamChatAnthropic({ ...request, cache: true, ...extra }, fetcher))
      void _
    return { raw, ...(JSON.parse(raw) as { messages: { role: string; content: WireBlock[] }[] }) }
  }

  /** `turn:block` of every marked block in the conversation. */
  const marks = (messages: { content: WireBlock[] }[]) =>
    messages.flatMap((m, turn) =>
      m.content.flatMap((b, at) => (b.cache_control === undefined ? [] : [`${turn}:${at}`])),
    )

  it('marks the last block of the two newest user turns', async () => {
    const { messages } = await sent([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: [call('a')] },
      { role: 'user', content: [result('a')] },
      { role: 'assistant', content: [call('b'), call('c')] },
      { role: 'user', content: [result('b'), result('c')] },
    ])
    expect(marks(messages)).toEqual(['2:0', '4:1'])
    expect(messages[4]?.content[1]).toEqual({ ...result('c'), cache_control: MARK })
  })

  it('marks plain text and images, and sends plain text as the block it stands for', async () => {
    const { messages } = await sent([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: [{ type: 'text', text: 'look' }, image] },
    ])
    expect(messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'first', cache_control: MARK }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { ...image, cache_control: MARK },
        ],
      },
    ])
  })

  it('never marks an empty text block or a thinking block', async () => {
    const thinking = { type: 'thinking', thinking: 'hm', signature: 's' }
    const { messages } = await sent([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: [result('a'), { type: 'text', text: '' }] },
      { role: 'assistant', content: 'more' },
      // No client type for it yet, but a stored conversation could carry one.
      { role: 'user', content: [thinking as never] },
      { role: 'assistant', content: 'and' },
      { role: 'user', content: '' },
    ])
    expect(marks(messages)).toEqual(['0:0', '2:0'])
  })

  it('stays within four breakpoints whatever the request carries', async () => {
    const conversation = Array.from({ length: 30 }, (_, i): AnthropicMessage[] => [
      { role: 'user', content: i === 0 ? 'go' : [result(`c${i}`)] },
      { role: 'assistant', content: [call(`c${i + 1}`)] },
    ]).flat()
    const count = async (extra: Parameters<typeof sent>[1]) =>
      (await sent(conversation, extra)).raw.split('"cache_control"').length - 1
    expect(await count({ system: 's', tools })).toBe(4)
    expect(await count({ system: 's' })).toBe(3)
    expect(await count({ tools })).toBe(3)
    expect(await count({})).toBe(2)
    expect(await count({ system: 's', tools, cache: false })).toBe(0)
  })

  it('marks where the previous request ended after a round of 30 parallel results', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `p${i}`)
    const { messages } = await sent([
      { role: 'user', content: 'read them all' },
      { role: 'assistant', content: ids.map(call) },
      { role: 'user', content: ids.map((id) => result(id)) },
    ])
    // The API looks back 20 blocks from a breakpoint; the older one needs no search.
    expect(marks(messages)).toEqual(['0:0', '2:29'])
  })

  it("leaves the caller's messages untouched", async () => {
    const conversation: AnthropicMessage[] = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: [call('a')] },
      { role: 'user', content: [result('a')] },
    ]
    const before = structuredClone(conversation)
    await sent(conversation)
    expect(conversation).toEqual(before)
  })
})
