import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import { runAgentLoop } from './agent-loop'

let dir: string | null = null
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

it('runs nothing the host’s guard refuses, even with full access', async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-guard-'))
  await writeFile(join(dir, 'a.txt'), 'before')
  const calls = [
    { callId: 'w', name: 'write', argsJson: '{"path":"new.txt","content":"x"}' },
    { callId: 'b', name: 'bash', argsJson: '{"command":"echo x > made.txt"}' },
    { callId: 'm', name: 'mcp_files_write', argsJson: '{}' },
    { callId: 'x', name: 'bash', argsJson: 'not json' },
    { callId: 'r', name: 'read', argsJson: '{"path":"a.txt"}' },
  ]
  let external = 0
  let round = 0
  const events: AgentEvent[] = []
  for await (const event of runAgentLoop({
    round: async function* () {
      await Promise.resolve()
      if (round++ === 0) for (const call of calls) yield { type: 'tool-started' as const, ...call }
      yield { type: 'done' as const }
    },
    systemPrompt: '',
    userPrompt: 'go',
    workspacePath: dir,
    permissionMode: 'full',
    extraTools: [
      {
        name: 'mcp_files_write',
        description: '',
        parameters: {},
        execute: () => Promise.resolve(String(++external)),
      },
    ],
    toolGuard: ({ tool }) => (tool === 'read' ? null : 'refused here'),
  }))
    events.push(event)
  const results = events.flatMap((event) => (event.type === 'tool-completed' ? [event] : []))
  expect(Object.fromEntries(results.map((r) => [r.callId, r.isError]))).toEqual({
    w: true,
    b: true,
    m: true,
    x: true,
    r: false,
  })
  expect(results[0]?.resultJson).toContain('refused here')
  expect(external).toBe(0)
  expect(await readdir(dir)).toEqual(['a.txt'])
})
