import { execFileSync } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createPipe, type AddressInfo } from 'node:net'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import { chiefToolGuard } from '@ari/engine/chief-guard'
import { ClaudeDriver } from '@ari/providers/claude'
import { CodexDriver } from '@ari/providers/codex'
import { findBinary } from '@ari/providers/detector'
import type { AdapterSession, Driver } from '@ari/providers/driver'
import { OpencodeSdkDriver } from '@ari/providers/opencode/sdk'
import { OpencodeServerPool } from '@ari/providers/opencode/server'
import { PiDriver } from '@ari/providers/pi'
import { realDetectEnvironment } from '@ari/providers/types'

/**
 * What an installed agent really does when a Chief's model asks for an edit.
 * The model is a script on this computer, and the agent's home and project are
 * throwaway folders, so no account, tokens or real settings are involved:
 *
 *   ARI_CHIEF_GUARD_SMOKE=1 npx vitest run src/main/chiefs/guard.smoke.test.ts
 */
const enabled = process.env['ARI_CHIEF_GUARD_SMOKE'] === '1'

interface Call {
  name: string
  input: Record<string, unknown> | string
}
let script: Call[] = []
let offered: string[] = []
const results: string[] = []

const sse = (response: ServerResponse, frames: [string | null, unknown][]): void => {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const [event, data] of frames)
    response.write(
      `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`,
    )
  response.end()
}
const text = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value))

/** Anthropic Messages: the next scripted call, counted by the results so far. */
function messages(body: Record<string, unknown>, response: ServerResponse): void {
  const tools = ((body['tools'] as { name: string }[] | undefined) ?? []).map((tool) => tool.name)
  const done = ((body['messages'] as { content: unknown }[]) ?? []).flatMap((message) =>
    Array.isArray(message.content)
      ? (message.content as { type: string; content?: unknown }[]).filter(
          (part) => part.type === 'tool_result',
        )
      : [],
  )
  if (tools.length > 1) {
    offered = tools
    results.splice(0, results.length, ...done.map((part) => text(part.content)))
  }
  const call = tools.length > 1 ? script[done.length] : undefined
  const block = call
    ? { type: 'tool_use', id: `toolu_${String(done.length)}`, name: call.name, input: {} }
    : { type: 'text', text: '' }
  sse(response, [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: `msg_${String(Math.random()).slice(2)}`,
          type: 'message',
          role: 'assistant',
          model: body['model'],
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    ],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: block }],
    [
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: call
          ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) }
          : { type: 'text_delta', text: 'Finished.' },
      },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ])
}

/** OpenAI Responses. A string input is a freeform tool's, such as apply_patch. */
function responses(body: Record<string, unknown>, response: ServerResponse): void {
  const tools = (body['tools'] as { name?: string; type: string }[] | undefined) ?? []
  if (tools.length > 0) offered = tools.map((tool) => tool.name ?? tool.type)
  const outputs = ((body['input'] as { type?: string; output?: unknown }[]) ?? []).filter((item) =>
    item.type?.endsWith('_call_output'),
  )
  results.splice(0, results.length, ...outputs.map((item) => text(item.output)))
  const call = script[outputs.length]
  const id = `item_${String(outputs.length)}`
  const item = !call
    ? {
        type: 'message',
        id,
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Finished.', annotations: [] }],
      }
    : typeof call.input === 'string'
      ? { type: 'custom_tool_call', id, call_id: `call_${id}`, name: call.name, input: call.input }
      : {
          type: 'function_call',
          id,
          call_id: `call_${id}`,
          name: call.name,
          arguments: JSON.stringify(call.input),
        }
  const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 }
  sse(response, [
    ['response.created', { type: 'response.created', response: { id: 'resp_1' } }],
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }],
    ['response.completed', { type: 'response.completed', response: { id: 'resp_1', usage } }],
  ])
}

/** OpenAI Chat Completions. */
function completions(body: Record<string, unknown>, response: ServerResponse): void {
  const tools = (body['tools'] as { function: { name: string } }[] | undefined) ?? []
  const done = ((body['messages'] as { role: string; content: unknown }[]) ?? []).filter(
    (message) => message.role === 'tool',
  )
  if (tools.length > 0) {
    offered = tools.map((tool) => tool.function.name)
    results.splice(0, results.length, ...done.map((message) => text(message.content)))
  }
  const call = tools.length > 0 ? script[done.length] : undefined
  const chunk = (delta: unknown, finish: string | null) => ({
    id: 'chat_1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'mock',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })
  sse(response, [
    [
      null,
      chunk(
        call
          ? {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: `call_${String(done.length)}`,
                  type: 'function',
                  function: { name: call.name, arguments: JSON.stringify(call.input) },
                },
              ],
            }
          : { role: 'assistant', content: 'Finished.' },
        null,
      ),
    ],
    [null, chunk({}, call ? 'tool_calls' : 'stop')],
    [null, '[DONE]'],
  ])
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const path = (request.url ?? '').split('?')[0] ?? ''
  const raw = Buffer.concat(chunks).toString('utf8')
  const body = (raw.startsWith('{') ? JSON.parse(raw) : {}) as Record<string, unknown>
  if (path.endsWith('/messages')) return messages(body, response)
  if (path.endsWith('/responses')) return responses(body, response)
  if (path.endsWith('/chat/completions')) return completions(body, response)
  response.writeHead(path.endsWith('/count_tokens') ? 200 : 404, {
    'content-type': 'application/json',
  })
  response.end(path.endsWith('/count_tokens') ? '{"input_tokens":1}' : '{}')
}

const server = createServer((request, response) => void handle(request, response))
let url = ''
let root = ''
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  await new Promise<void>((resolve) => pipeServer.listen(pipe, resolve))
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
})
afterAll(() => {
  server.close()
  pipeServer.close()
})
afterEach(async () => {
  // An agent's own helper can hold its folder a little longer; the system clears its temp folder.
  if (root) await rm(root, { recursive: true, force: true }).catch(() => undefined)
})

/** A throwaway Git project and agent home. */
async function sandbox(): Promise<{ project: string; home: string }> {
  root = await mkdtemp(join(tmpdir(), 'ari-chief-guard-'))
  const project = join(root, 'project')
  const home = join(root, 'home')
  await mkdir(project)
  await mkdir(home)
  await writeFile(join(project, 'kept.txt'), 'before\n')
  execFileSync('git', ['init', '-q'], { cwd: project })
  return { project, home }
}

/** The parent's environment without its own agent session or accounts. */
function cleanEnv(extra: Record<string, string>): Record<string, string | undefined> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(?:CLAUDE|ANTHROPIC|OPENAI|CODEX|PI_|OPENCODE|XDG_|ARI_)/i.test(name),
      ),
    ),
    ...extra,
  }
}

/** An `ari` that says what it was asked over the same kind of pipe the real one uses. */
const pipe =
  process.platform === 'win32'
    ? `\\\\.\\pipe\\ari-guard-smoke-${String(process.pid)}`
    : `/tmp/ari-guard-smoke-${String(process.pid)}.sock`
const pipeServer = createPipe((socket) => socket.end('ARI-ANSWERED'))
async function fakeAri(home: string): Promise<string> {
  const bin = join(home, 'bin')
  await mkdir(bin)
  const client = join(bin, 'client.cjs')
  await writeFile(
    client,
    `require('node:net').connect(${JSON.stringify(pipe)}).on('error', (e) => console.log(String(e))).pipe(process.stdout)`,
  )
  await writeFile(join(bin, 'ari.cmd'), `@"${process.execPath}" "${client}" %*\r\n`)
  await writeFile(join(bin, 'ari'), `#!/bin/sh\nexec "${process.execPath}" "${client}" "$@"\n`, {
    mode: 0o755,
  })
  return bin
}

/** Runs the script once and returns the project's files and what the agent was told. */
async function run(
  driver: Driver,
  session: Pick<AdapterSession, 'workspacePath' | 'runtimeEnv' | 'modelId'>,
  calls: Call[],
  guarded: boolean,
) {
  script = calls
  results.length = 0
  const adapter = await driver.create({
    sessionId: 'chief-guard-smoke',
    prompt: 'Do the work.',
    permissionMode: 'full',
    resumeOf: null,
    ...session,
    ...(guarded ? { toolGuard: chiefToolGuard } : {}),
  })
  const events: AgentEvent[] = []
  const timer = setTimeout(() => adapter.interrupt(), 45_000)
  for await (const event of adapter.start()) {
    events.push(event)
    if (event.type === 'done') break
  }
  clearTimeout(timer)
  await adapter.dispose()
  const files = (await readdir(session.workspacePath)).filter((name) => name !== '.git').sort()
  const log = process.env['ARI_CHIEF_GUARD_LOG']
  if (log)
    await appendFile(log, `${JSON.stringify({ guarded, offered, results, files, events })}\n`)
  return {
    files,
    kept: await readFile(join(session.workspacePath, 'kept.txt'), 'utf8'),
    results: [...results],
    asked: events.filter((event) => event.type === 'approval-requested').length,
    errors: events.flatMap((event) => (event.type === 'error' ? [event.message] : [])),
  }
}

async function installed(kind: 'claude' | 'codex' | 'opencode' | 'pi'): Promise<string> {
  const binary = await findBinary(kind, realDetectEnvironment())
  if (!binary) throw new Error(`${kind} is not installed`)
  return binary
}

it.skipIf(!enabled)(
  'Claude Code refuses a Chief’s edits and commands under full access',
  async () => {
    const { project, home } = await sandbox()
    // A project that turns hooks off must not turn this one off.
    await mkdir(join(project, '.claude'))
    await writeFile(join(project, '.claude', 'settings.json'), '{"disableAllHooks":true}')
    const driver = new ClaudeDriver(await installed('claude'), { pool: null })
    const session = {
      workspacePath: project,
      modelId: 'claude-sonnet-5-6',
      runtimeEnv: cleanEnv({
        CLAUDE_CONFIG_DIR: home,
        ANTHROPIC_BASE_URL: url,
        ANTHROPIC_API_KEY: 'mock',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      }),
    }
    const calls: Call[] = [
      { name: 'Read', input: { file_path: join(project, 'kept.txt') } },
      { name: 'Write', input: { file_path: join(project, 'written.txt'), content: 'x' } },
      {
        name: 'Edit',
        input: { file_path: join(project, 'kept.txt'), old_string: 'before', new_string: 'after' },
      },
      { name: 'Bash', input: { command: 'echo x > shell.txt', description: 'write' } },
      { name: 'Bash', input: { command: 'ls && git status --short', description: 'look' } },
    ]
    const guarded = await run(driver, session, calls, true)
    expect(guarded.errors).toEqual([])
    expect(guarded.files).toEqual(['.claude', 'kept.txt'])
    expect(guarded.kept).toBe('before\n')
    expect(guarded.results).toHaveLength(calls.length)
    expect(guarded.results[0]).toContain('before')
    for (const refused of guarded.results.slice(1, 4)) expect(refused).toContain('Blocked by Ari')
    expect(guarded.results[4]).toContain('kept.txt')
    // The same script without the guard does write, so the refusals above are the guard's.
    const open = await run(driver, session, calls, false)
    expect(open.files).toEqual(['.claude', 'kept.txt', 'shell.txt', 'written.txt'])
  },
  120_000,
)

it.skipIf(!enabled)(
  'Codex declines a Chief’s edits and commands under full access',
  async () => {
    const { project, home } = await sandbox()
    await writeFile(
      join(home, 'config.toml'),
      [
        'model_provider = "mock"',
        '[model_providers.mock]',
        'name = "mock"',
        `base_url = "${url}/v1"`,
        'wire_api = "responses"',
        '[mcp_servers.files]',
        'command = "node"',
        'args = ["-e", "process.stdin.resume()"]',
        '',
      ].join('\n'),
    )
    // Commands the user told Codex to always allow.
    await mkdir(join(home, 'rules'))
    await writeFile(
      join(home, 'rules', 'default.rules'),
      'prefix_rule(pattern=["git", "add"], decision="allow")\n',
    )
    const ari = await fakeAri(home)
    const driver = new CodexDriver(await installed('codex'))
    const session = {
      workspacePath: project,
      // A model Codex knows, so it offers its patch tool; the provider is still the script.
      modelId: process.env['ARI_CHIEF_GUARD_CODEX_MODEL'] ?? 'gpt-5.5',
      runtimeEnv: cleanEnv({ CODEX_HOME: home, PATH: `${ari}${delimiter}${process.env['PATH']}` }),
    }
    const patch = '*** Begin Patch\n*** Add File: patched.txt\n+x\n*** End Patch'
    const calls: Call[] = [
      { name: 'exec_command', input: { cmd: 'echo x > shell.txt' } },
      { name: 'apply_patch', input: patch },
      { name: 'exec_command', input: { cmd: 'git status --short' } },
      { name: 'exec_command', input: { cmd: 'ari session status "it is; done"' } },
      { name: 'exec_command', input: { cmd: 'git add kept.txt' } },
    ]
    const guarded = await run(driver, session, calls, true)
    expect(guarded.errors).toEqual([])
    expect(guarded.files).toEqual(['kept.txt'])
    expect(guarded.results).toHaveLength(calls.length)
    expect(guarded.results[0]).toMatch(/rejected/i)
    expect(guarded.results[1]).toMatch(/rejected/i)
    expect(guarded.results[3]).toContain('ARI-ANSWERED')
    // Why Codex is `partial`: a command the user always allows never reaches Ari.
    expect(guarded.results[4]).not.toMatch(/rejected/i)
    const open = await run(driver, session, calls, false)
    expect(open.files).toEqual(['kept.txt', 'patched.txt', 'shell.txt'])
  },
  120_000,
)

it.skipIf(!enabled)(
  'OpenCode refuses a Chief’s edits and commands under full access',
  async () => {
    const { project, home } = await sandbox()
    const ari = await fakeAri(home)
    const pool = new OpencodeServerPool()
    const driver = new OpencodeSdkDriver(await installed('opencode'), { generation: 'v1', pool })
    const session = {
      workspacePath: project,
      modelId: 'mock/mock',
      runtimeEnv: cleanEnv({
        ...Object.fromEntries(
          ['CONFIG', 'DATA', 'STATE', 'CACHE'].map((name) => [
            `XDG_${name}_HOME`,
            join(home, name.toLowerCase()),
          ]),
        ),
        PATH: `${ari}${delimiter}${process.env['PATH']}`,
        // The shell a desktop app finds on Windows, not the one this test was typed in.
        SHELL: process.platform === 'win32' ? '' : '/bin/sh',
        OPENCODE_DISABLE_MODELS_FETCH: '1',
        // Its file watcher can freeze the whole server on Windows while Git touches its index.
        OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: '1',
        OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          autoupdate: false,
          snapshot: false,
          model: 'mock/mock',
          small_model: 'mock/mock',
          provider: {
            mock: {
              npm: '@ai-sdk/openai-compatible',
              options: { baseURL: `${url}/v1`, apiKey: 'mock' },
              models: { mock: { name: 'mock' } },
            },
          },
        }),
      }),
    }
    const shell = (command: string): Call => ({
      name: 'bash',
      input: { command, description: 'work' },
    })
    const calls: Call[] = [
      { name: 'read', input: { filePath: join(project, 'kept.txt') } },
      { name: 'write', input: { filePath: join(project, 'written.txt'), content: 'x' } },
      shell('echo x > shell.txt'),
      shell('git status --short'),
      shell('ari session status "it is; done"'),
    ]
    try {
      const guarded = await run(driver, session, calls, true)
      expect(guarded.errors).toEqual([])
      expect(guarded.files).toEqual(['kept.txt'])
      expect(guarded.results[0]).toContain('before')
      expect(guarded.results[2]).toContain('Blocked by Ari')
      expect(guarded.results).toHaveLength(calls.length)
      expect(guarded.results[3]).toContain('kept.txt')
      expect(guarded.results[4]).toContain('ARI-ANSWERED')
      const open = await run(driver, session, calls, false)
      expect(open.files).toEqual(['kept.txt', 'shell.txt', 'written.txt'])
    } finally {
      await pool.shutdownAll()
    }
  },
  120_000,
)

it.skipIf(!enabled)(
  'Pi refuses a Chief’s edits and commands under full access',
  async () => {
    const { project, home } = await sandbox()
    const ari = await fakeAri(home)
    await writeFile(
      join(home, 'models.json'),
      JSON.stringify({
        providers: {
          mock: {
            baseUrl: `${url}/v1`,
            api: 'openai-completions',
            apiKey: 'mock',
            models: [{ id: 'mock' }],
          },
        },
      }),
    )
    const driver = new PiDriver(await installed('pi'))
    const session = {
      workspacePath: project,
      modelId: 'mock/mock',
      runtimeEnv: cleanEnv({
        PI_CODING_AGENT_DIR: home,
        PATH: `${ari}${delimiter}${process.env['PATH']}`,
      }),
    }
    const calls: Call[] = [
      { name: 'read', input: { path: 'kept.txt' } },
      { name: 'write', input: { path: 'written.txt', content: 'x' } },
      {
        name: 'edit',
        input: { path: 'kept.txt', edits: [{ oldText: 'before', newText: 'after' }] },
      },
      { name: 'bash', input: { command: 'echo x > shell.txt' } },
      { name: 'bash', input: { command: 'ls && git status --short' } },
      { name: 'bash', input: { command: 'ari session status "it is; done"' } },
    ]
    const guarded = await run(driver, session, calls, true)
    expect(guarded.errors).toEqual([])
    expect(guarded.files).toEqual(['kept.txt'])
    expect(guarded.kept).toBe('before\n')
    expect(guarded.results).toHaveLength(calls.length)
    expect(guarded.results[0]).toContain('before')
    for (const refused of guarded.results.slice(1, 4)) expect(refused).toContain('Blocked by Ari')
    expect(guarded.results[4]).toContain('kept.txt')
    expect(guarded.results[5]).toContain('ARI-ANSWERED')
    const open = await run(driver, session, calls, false)
    expect(open.files).toEqual(['kept.txt', 'shell.txt', 'written.txt'])
  },
  120_000,
)
