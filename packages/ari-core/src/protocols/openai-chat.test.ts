import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamChatCompletion, type SseFetch } from './openai-chat'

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
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'test-model',
  messages: [{ role: 'user' as const, content: 'hi' }],
}

describe('openai chat streaming client', () => {
  it('streams text deltas and usage', async () => {
    const events = []
    for await (const e of streamChatCompletion(
      base,
      sseFrom([
        'data: {"choices":[{"delta":{"content":"he"}}]}',
        'data: {"choices":[{"delta":{"content":"llo"}}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}',
        'data: [DONE]',
      ]),
    )) {
      events.push(e)
    }
    expect(events.map((e) => e.type)).toEqual([
      'text-delta',
      'text-delta',
      'usage',
      'done',
    ])
    if (events[2]?.type === 'usage') {
      expect(events[2].inputTokens).toBe(5)
      expect(events[2].outputTokens).toBe(2)
    }
  })

  it('accumulates tool-call argument deltas and emits tool-started once parseable', async () => {
    const events = []
    for await (const e of streamChatCompletion(
      base,
      sseFrom([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"bash","arguments":"{\\"co"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"mmand\\":\\"ls\\"}"}}]}}]}',
        'data: [DONE]',
      ]),
    )) {
      events.push(e)
    }
    const started = events.find((e) => e.type === 'tool-started')
    if (started?.type === 'tool-started') {
      expect(started.callId).toBe('c1')
      expect(started.name).toBe('bash')
      expect(JSON.parse(started.argsJson)).toEqual({ command: 'ls' })
    } else {
      throw new Error('expected tool-started')
    }
  })

  it('surfaces HTTP errors as error + done', async () => {
    const fetcher: SseFetch = async () => ({ body: null, status: 401, statusText: 'Unauthorized' })
    const events = []
    for await (const e of streamChatCompletion(base, fetcher)) events.push(e)
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
    if (events[0]?.type === 'error') expect(events[0].message).toContain('401')
  })

  it('surfaces network failures as error + done', async () => {
    const fetcher: SseFetch = async () => {
      throw new Error('ECONNREFUSED')
    }
    const events = []
    for await (const e of streamChatCompletion(base, fetcher)) events.push(e)
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
  })

  it('tolerates malformed data lines without dying', async () => {
    const events = []
    for await (const e of streamChatCompletion(
      base,
      sseFrom(['data: {oops', 'data: {"choices":[{"delta":{"content":"ok"}}]}', 'data: [DONE]']),
    )) {
      events.push(e)
    }
    expect(events.filter((e) => e.type === 'text-delta')).toHaveLength(1)
  })

  it('sends bearer auth and model in the request body', async () => {
    const box: { url: string; init?: RequestInit } = { url: '' }
    const fetcher: SseFetch = async (url, init) => {
      box.url = url
      box.init = init
      return { body: (async function* () { yield 'data: [DONE]' })(), status: 200, statusText: 'OK' }
    }
    for await (const _ of streamChatCompletion(base, fetcher)) void _
    expect(box.url).toBe('https://api.example.com/v1/chat/completions')
    const headers = (box.init?.headers ?? {}) as Record<string, string>
    expect(headers['authorization']).toBe('Bearer sk-test')
    const body = JSON.parse(String(box.init?.body as string)) as { model: string; stream: boolean }
    expect(body.model).toBe('test-model')
    expect(body.stream).toBe(true)
  })

  it('sends staged images as multimodal content parts', async () => {
    const box: { body?: string } = {}
    const fetcher: SseFetch = async (_url, init) => {
      box.body = String(init.body as string)
      return { body: (async function* () { yield 'data: [DONE]' })(), status: 200, statusText: 'OK' }
    }
    for await (const _ of streamChatCompletion(
      {
        ...base,
        messages: [
          {
            role: 'user',
            content: 'look',
            images: [{ dataBase64: 'aGk=', mimeType: 'image/png' }],
          },
        ],
      },
      fetcher,
    )) {
      void _
    }
    const body = JSON.parse(box.body ?? '{}') as {
      messages: { role: string; content: unknown }[]
    }
    expect(body.messages[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,aGk=' } },
      ],
    })
  })

  it('moves tool images after the whole run of parallel tool results', async () => {
    const box: { body?: string } = {}
    const fetcher: SseFetch = async (_url, init) => {
      box.body = String(init.body as string)
      return { body: (async function* () { yield 'data: [DONE]' })(), status: 200, statusText: 'OK' }
    }
    for await (const _ of streamChatCompletion(
      {
        ...base,
        messages: [
          { role: 'user', content: 'shoot both' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              { id: 'a', name: 'shot', argsJson: '{}' },
              { id: 'b', name: 'shot', argsJson: '{}' },
            ],
          },
          {
            role: 'tool',
            content: '"[image: image/png, 1 KB]"',
            toolCallId: 'a',
            images: [{ dataBase64: 'aGk=', mimeType: 'image/png' }],
          },
          { role: 'tool', content: '"no image"', toolCallId: 'b' },
        ],
      },
      fetcher,
    )) {
      void _
    }
    const body = JSON.parse(box.body ?? '{}') as {
      messages: { role: string; content: unknown; tool_call_id?: string }[]
    }
    expect(body.messages.map((m) => [m.role, m.tool_call_id])).toEqual([
      ['user', undefined],
      ['assistant', undefined],
      ['tool', 'a'],
      ['tool', 'b'],
      ['user', undefined],
    ])
    expect(body.messages[2]?.content).toBe('"[image: image/png, 1 KB]"')
    expect(body.messages[4]?.content).toEqual([
      { type: 'text', text: 'Image returned by tool call a.' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,aGk=' } },
    ])
  })

  it('sends reasoning_effort when the session picked a level', async () => {
    const box: { body?: string } = {}
    const fetcher: SseFetch = async (_url, init) => {
      box.body = String(init.body as string)
      return { body: (async function* () { yield 'data: [DONE]' })(), status: 200, statusText: 'OK' }
    }
    for await (const _ of streamChatCompletion({ ...base, reasoningEffort: 'high' }, fetcher)) void _
    const body = JSON.parse(String(box.body)) as {
      reasoning_effort?: string
      reasoning?: { effort?: string }
    }
    expect(body.reasoning_effort).toBe('high')
    expect(body.reasoning).toEqual({ effort: 'high' })
  })

  it('advertises tools as OpenAI functions when given a schema list', async () => {
    const box: { body?: string } = {}
    const fetcher: SseFetch = async (_url, init) => {
      box.body = String(init.body as string)
      return { body: (async function* () { yield 'data: [DONE]' })(), status: 200, statusText: 'OK' }
    }
    for await (const _ of streamChatCompletion(
      {
        ...base,
        tools: [
          {
            name: 'read',
            description: 'Read a file',
            parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
          },
        ],
      },
      fetcher,
    )) {
      void _
    }
    const body = JSON.parse(box.body ?? '{}') as {
      tools?: { type: string; function: { name: string } }[]
      tool_choice?: string
    }
    expect(body.tool_choice).toBe('auto')
    expect(body.tools?.[0]).toEqual({
      type: 'function',
      function: {
        name: 'read',
        description: 'Read a file',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      },
    })
  })

  it('routes reasoning_content and <think> tags to thinking-delta, not the reply', async () => {
    const events = []
    for await (const e of streamChatCompletion(
      base,
      sseFrom([
        'data: {"choices":[{"delta":{"reasoning_content":"planning"}}]}',
        'data: {"choices":[{"delta":{"content":"<think>inner</think>Hi there"}}]}',
        'data: [DONE]',
      ]),
    )) {
      events.push(e)
    }
    const thinking = events
      .filter((e) => e.type === 'thinking-delta')
      .map((e) => (e.type === 'thinking-delta' ? e.text : ''))
      .join('')
    const text = events
      .filter((e) => e.type === 'text-delta')
      .map((e) => (e.type === 'text-delta' ? e.text : ''))
      .join('')
    expect(thinking).toBe('planninginner')
    expect(text).toBe('Hi there')
  })

  it('recovers DSML markup in the content as tool-started and does not emit it as text', async () => {
    const events = []
    for await (const e of streamChatCompletion(
      base,
      sseFrom([
        'data: {"choices":[{"delta":{"content":"Let me look.\\n"}}]}',
        'data: {"choices":[{"delta":{"content":"<|DSML|invoke name=\\"read\\"><|DSML|parameter name=\\"file\\" string=\\"true\\">PROGRESS.md</|DSML|parameter></|DSML|invoke>"}}]}',
        'data: [DONE]',
      ]),
    )) {
      events.push(e)
    }
    const text = events
      .filter((e) => e.type === 'text-delta')
      .map((e) => (e.type === 'text-delta' ? e.text : ''))
      .join('')
    expect(text).toBe('Let me look.\n')
    expect(text).not.toContain('DSML')
    const started = events.filter((e) => e.type === 'tool-started')
    expect(started).toHaveLength(1)
    if (started[0]?.type === 'tool-started') {
      expect(started[0].name).toBe('read')
      expect(JSON.parse(started[0].argsJson)).toEqual({ path: 'PROGRESS.md' })
    }
  })

  it('reports the endpoint own error text and how many attempts were spent', async () => {
    const failing: SseFetch = () =>
      Promise.resolve({
        body: null,
        status: 500,
        statusText: 'Internal Server Error',
        errorBody: '{"error":{"message":"upstream bedrock throttled"}}',
        attempts: 5,
      })
    const events = []
    for await (const e of streamChatCompletion(base, failing)) events.push(e)
    expect(events).toHaveLength(2)
    const error = events[0]
    expect(error?.type).toBe('error')
    if (error?.type === 'error') {
      expect(error.message).toBe(
        'endpoint error 500: Internal Server Error (5 attempts) — ' +
          '{"error":{"message":"upstream bedrock throttled"}}',
      )
      expect(error.rawJson).toBe('{"error":{"message":"upstream bedrock throttled"}}')
    }
    expect(events[1]).toEqual({ type: 'done' })
  })

  it('reports a mid-stream break as an error instead of ending the round quietly', async () => {
    const breaking: SseFetch = () =>
      Promise.resolve({
        body: (async function* () {
          yield 'data: {"choices":[{"delta":{"content":"partial"}}]}'
          throw new Error('socket hang up')
        })(),
        status: 200,
        statusText: 'OK',
      })
    const events = []
    for await (const e of streamChatCompletion(base, breaking)) events.push(e)
    expect(events.map((e) => e.type)).toEqual(['text-delta', 'error', 'done'])
    const error = events[1]
    if (error?.type === 'error') expect(error.message).toContain('socket hang up')
  })

  it('stays quiet about a stream the user interrupted', async () => {
    const controller = new AbortController()
    const aborting: SseFetch = () =>
      Promise.resolve({
        body: (async function* () {
          // A payloadless line yields no event, so an interrupted stream is
          // observably silent rather than merely empty.
          yield 'data:'
          controller.abort()
          throw new Error('The operation was aborted')
        })(),
        status: 200,
        statusText: 'OK',
      })
    const events = []
    for await (const e of streamChatCompletion(
      { ...base, signal: controller.signal },
      aborting,
    )) {
      events.push(e)
    }
    expect(events).toEqual([{ type: 'done' }])
  })

  it('does not flush a tool call whose arguments were cut off mid-stream', async () => {
    const breaking: SseFetch = () =>
      Promise.resolve({
        body: (async function* () {
          yield 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"bash","arguments":"{\\"com"}}]}}]}'
          throw new Error('socket hang up')
        })(),
        status: 200,
        statusText: 'OK',
      })
    const events = []
    for await (const e of streamChatCompletion(base, breaking)) events.push(e)
    expect(events.some((e) => e.type === 'tool-started')).toBe(false)
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
  })
})

describe('streamed tool arguments', () => {
  afterEach(() => vi.restoreAllMocks())

  /** One tool call whose name arrives with delta `namedAt`, or with every delta. */
  async function started(deltas: string[], namedAt: number | 'always' = 0): Promise<string[]> {
    const lines = deltas.map((args, i) => {
      const name = namedAt === 'always' || i === namedAt ? { name: 'write' } : {}
      const call = { index: 0, function: { ...name, arguments: args } }
      return JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })
    })
    const out: string[] = []
    for await (const e of streamChatCompletion(base, sseFrom([...lines, '[DONE]']))) {
      if (e.type === 'tool-started') out.push(`${e.name}:${e.argsJson}`)
    }
    return out
  }

  /** The rule the client has to keep: parse all that arrived after every delta. */
  function parsedEveryTime(deltas: string[], namedAt: number | 'always'): string[] {
    const out: string[] = []
    let call: { name: string; args: string } | null = null
    for (const [i, delta] of deltas.entries()) {
      call ??= { name: '', args: '' }
      if (namedAt === 'always' || i === namedAt) call.name = 'write'
      call.args += delta
      if (!call.name) continue
      try {
        JSON.parse(call.args)
      } catch {
        continue
      }
      out.push(`${call.name}:${call.args}`)
      call = null
    }
    if (call) out.push(`${call.name}:${call.args}`)
    return out
  }

  const pieces = (text: string, size: number): string[] =>
    Array.from({ length: Math.ceil(text.length / size) }, (_, i) =>
      text.slice(i * size, (i + 1) * size),
    )

  it.each([
    ['empty', ''],
    ['an empty object', '{}'],
    ['nested', '{"a":{"b":[1,{"c":[]}]},"d":"}"}'],
    ['escaped', '{"a":"\\"}\\\\","b":"\\u007b\\n"}'],
    ['a string that holds JSON', '"{\\"path\\":\\"a\\"}"'],
    ['bare values', 'null 1'],
    ['cut off', '{"a":[1,2'],
    ['one bracket too many', '{"a":1}}'],
    ['an unescaped quote', '{"a":"say "hi" {}"}'],
    ['two objects', '{"a":1} {"b":2}'],
    ['spaces around', ' \n{"a":1}\n '],
    ['not JSON', '}{ path = a'],
  ])('starts the same call at the same delta: %s', async (_label, text) => {
    for (const size of [1, 3, 1000]) {
      const deltas = text === '' ? [''] : pieces(text, size)
      expect(await started(deltas)).toEqual(parsedEveryTime(deltas, 0))
    }
  })

  it('agrees with parsing after every delta on random and damaged arguments', async () => {
    let seed = 7
    const below = (n: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % n
    }
    const alphabet = [
      '{',
      '}',
      '[',
      ']',
      '"',
      '\\',
      '\n',
      ' ',
      ',',
      ':',
      'a',
      '1',
      'é',
      '😀',
      'null',
    ]
    const noise = () => Array.from({ length: below(8) }, () => alphabet[below(15)]).join('')
    const value = (depth: number): unknown => {
      const kind = below(depth > 3 ? 4 : 7)
      if (kind === 0) return below(1000) - 500
      if (kind === 1) return [null, true, false][below(3)]
      if (kind < 4) return noise()
      if (kind === 4) return Array.from({ length: below(4) }, () => value(depth + 1))
      return Object.fromEntries(Array.from({ length: below(4) }, () => [noise(), value(depth + 1)]))
    }

    for (let run = 0; run < 3000; run++) {
      let text = JSON.stringify(value(0), null, below(3))
      const at = below(text.length + 1)
      const damage = below(5)
      if (damage === 0) text = text.slice(0, at)
      if (damage === 1) text = text.slice(0, at) + noise() + text.slice(at)
      if (damage === 2) text = text.slice(0, at) + text.slice(at + 1)
      const deltas: string[] = []
      for (let i = 0; i < text.length;) deltas.push(text.slice(i, (i += 1 + below(9))))
      const namedAt = below(4) === 0 ? 'always' : below(4) === 0 ? below(deltas.length + 1) : 0
      const label = JSON.stringify({ deltas, namedAt })
      expect(await started(deltas, namedAt), label).toEqual(parsedEveryTime(deltas, namedAt))
    }
  })

  it.each([
    ['valid', ':'],
    ['broken', ' '],
  ])('parses large %s arguments once, not once per delta', async (_label, colon) => {
    const content = 'if (a) { b["c"] = "\\d" }\n'.repeat(400)
    const text = JSON.stringify({ path: 'a.ts', content }).replace(':', colon)
    const deltas = pieces(text + ' '.repeat(40), 4)
    const parse = vi.spyOn(JSON, 'parse')
    expect((await started(deltas))[0]?.trimEnd()).toBe(`write:${text}`)
    const attempts = parse.mock.calls.filter(([arg]) => arg.startsWith('{"path"'))
    expect(attempts).toHaveLength(1)
  })
})
