import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { Readable, Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeControlAdapter, ControlProcessLike } from './cli-driver'
import {
  buildApprovalResponseFrame,
  buildInterruptFrame,
  buildUnsupportedControlResponse,
  buildUserFrame,
  wireClaudeControl,
} from './cli-driver'

class FakeChild extends EventEmitter implements ControlProcessLike {
  stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  killed = false
  /** Every JSON line written to stdin, verbatim including the trailing newline. */
  readonly lines: string[] = []

  constructor() {
    super()
    this.stdin = new PassThrough()
    this.stdin.on('data', (chunk: Buffer) => {
      this.lines.push(chunk.toString('utf8'))
    })
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
  }

  kill(): boolean {
    this.killed = true
    return true
  }
}

function harness(options?: { initialPrompt?: unknown }): {
  child: FakeChild
  adapter: ClaudeControlAdapter
} {
  const child = new FakeChild()
  return { child, adapter: wireClaudeControl(child, options) }
}

/** Pulls once so the event pump attaches its stdout/stderr listeners. */
function startPump(adapter: ClaudeControlAdapter): void {
  const iterator = adapter.start()[Symbol.asyncIterator]()
  void iterator.next()
}

/** Writes one frame into the fake child's stdout as a JSONL line. */
function emitStdout(child: FakeChild, frame: unknown): void {
  ;(child.stdout as PassThrough).write(`${JSON.stringify(frame)}\n`)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('claude stdin control frames', () => {
  it('steer frame shape snapshot (exact stream-json input schema varies across claude versions)', () => {
    const { child, adapter } = harness()

    void adapter.steer('focus on the parser module now')

    expect(child.lines).toHaveLength(1)
    // Claude names the message by this id when it reads it.
    const { uuid, ...frame } = JSON.parse(child.lines.join('')) as Record<string, unknown>
    expect(uuid).toMatch(/^[0-9a-f-]{36}$/)
    expect(frame).toEqual(buildUserFrame('focus on the parser module now'))
    expect(`${JSON.stringify(frame)}\n`).toMatchSnapshot()
  })

  it('reports a steer as undelivered when stdin is gone', () => {
    const { child, adapter } = harness()
    child.stdin.destroy()

    // The caller keeps the message queued rather than losing it, so a dead
    // stdin has to surface as false — not as a silently dropped frame.
    expect(adapter.steer('focus on the parser')).toBe(false)
    expect(child.lines).toEqual([])
  })

  it('reports a steer as delivered while stdin accepts writes', () => {
    const { child, adapter } = harness()

    expect(adapter.steer('focus on the parser')).toBe(true)
    expect(child.lines).toHaveLength(1)
  })

  it('counts a steer as read when Claude repeats it, and waits for the reply to one it missed', async () => {
    const { child, adapter } = harness()
    const events: { type: string }[] = []
    const reading = (async () => {
      for await (const event of adapter.start()) events.push(event)
    })()
    const uuidOf = (index: number): string =>
      (JSON.parse(child.lines[index]!) as { uuid: string }).uuid
    const result = (uuids: string[]) => ({
      type: 'result',
      subtype: 'success',
      user_message_uuids: uuids,
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(adapter.steer('one', [], 'msg_1')).toBe('pending')
    expect(adapter.steer('two', [], 'msg_2')).toBe('pending')
    emitStdout(child, {
      type: 'user',
      uuid: uuidOf(0),
      isReplay: true,
      message: { content: 'one' },
    })
    emitStdout(child, result([uuidOf(0)]))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events).toContainEqual({ type: 'message-read', messageId: 'msg_1' })
    expect(events.some(({ type }) => type === 'done')).toBe(false)
    emitStdout(child, {
      type: 'user',
      uuid: uuidOf(1),
      isReplay: true,
      message: { content: 'two' },
    })
    emitStdout(child, result([uuidOf(1)]))
    await vi.waitFor(() => expect(events.some(({ type }) => type === 'done')).toBe(true))
    expect(events).toContainEqual({ type: 'message-read', messageId: 'msg_2' })
    expect(events.filter(({ type }) => type === 'done')).toHaveLength(1)
    child.emit('close', 0, null)
    ;(child.stdout as PassThrough).end()
    await reading
  })

  it('steers with images as image blocks, naming any file it could not read', async () => {
    const { child, adapter } = harness()
    const dir = await mkdtemp(join(tmpdir(), 'ari-steer-'))
    const path = join(dir, 'shot.png')
    await writeFile(path, Buffer.from('png-bytes'))

    const delivered = await adapter.steer('see this', [
      { id: 'a1', name: 'shot.png', mimeType: 'image/png', path },
      { id: 'a2', name: 'gone.png', mimeType: 'image/png', path: null },
    ])

    expect(delivered).toBe(true)
    expect(child.lines).toHaveLength(1)
    const frame = JSON.parse(child.lines[0]!) as {
      message: { content: { type: string; text?: string; source?: { data: string } }[] }
    }
    expect(frame.message.content.map((part) => part.type)).toEqual(['text', 'image'])
    expect(frame.message.content[0]?.text).toContain('see this')
    expect(frame.message.content[0]?.text).toContain('gone.png')
    expect(frame.message.content[1]?.source?.data).toBe(Buffer.from('png-bytes').toString('base64'))
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('respondApproval answers can_use_tool requests with real control_response frames', () => {
    const { child, adapter } = harness()

    // A can_use_tool request arrives on stdout; its tool name is remembered.
    startPump(adapter)
    emitStdout(child, {
      type: 'control_request',
      request_id: 'req_1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } },
    })
    // Give the pump a tick to consume the line before answering.
    return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      adapter.respondApproval('req_1', 'allow')
      expect(child.lines.at(-1)).toEqual(
        `${JSON.stringify(buildApprovalResponseFrame('req_1', 'allow'))}\n`,
      )

      // always-allow upgrades to a session-scoped allow rule for the seen tool.
      emitStdout(child, {
        type: 'control_request',
        request_id: 'req_2',
        request: { subtype: 'can_use_tool', tool_name: 'Edit', input: {} },
      })
      return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
        adapter.respondApproval('req_2', 'always-allow')
        const frame = JSON.parse(child.lines.at(-1) ?? '{}') as {
          response: { response: { updatedPermissions?: { rules: { toolName: string }[] }[] } }
        }
        expect(frame.response.response.updatedPermissions?.[0]?.rules[0]?.toolName).toBe('Edit')
      })
    })
  })

  it('accepts an exact option id from callers holding the offered options', () => {
    const { child, adapter } = harness()

    startPump(adapter)
    emitStdout(child, {
      type: 'control_request',
      request_id: 'req_3',
      request: { subtype: 'can_use_tool', tool_name: 'Edit', input: {} },
    })
    return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      adapter.respondApproval('req_3', { optionId: 'deny' })
      expect(child.lines.at(-1)).toEqual(
        `${JSON.stringify(buildApprovalResponseFrame('req_3', 'deny'))}\n`,
      )
    })
  })

  it('respondApproval still answers (plain allow) when no matching request was seen', () => {
    const { child, adapter } = harness()

    adapter.respondApproval('ghost', 'allow')
    expect(child.lines).toEqual([
      `${JSON.stringify(buildApprovalResponseFrame('ghost', 'allow'))}\n`,
    ])
  })

  it('answers unsupported control subtypes with an error control_response so the CLI cannot stall', () => {
    const { child, adapter } = harness()

    startPump(adapter)
    emitStdout(child, {
      type: 'control_request',
      request_id: 'req_9',
      request: { subtype: 'mystery' },
    })

    return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      expect(child.lines.at(-1)).toEqual(
        `${JSON.stringify(buildUnsupportedControlResponse('req_9', 'mystery'))}\n`,
      )
    })
  })
})

describe('claude interrupt fallback', () => {
  it('sends the interrupt control frame first and defers the kill to the 2s fallback while the stream stays open', () => {
    vi.useFakeTimers()
    const { child, adapter } = harness()

    adapter.interrupt()

    expect(child.lines).toHaveLength(1)
    expect(JSON.parse(child.lines.join(''))).toEqual(buildInterruptFrame())
    expect(child.killed).toBe(false)

    vi.advanceTimersByTime(1999)
    expect(child.killed).toBe(false)

    vi.advanceTimersByTime(1)
    expect(child.killed).toBe(true)
  })

  it('cancels the kill fallback when the stream ends before the timer fires', () => {
    vi.useFakeTimers()
    const { child, adapter } = harness()

    adapter.interrupt()
    child.emit('close', 0)

    vi.advanceTimersByTime(10_000)
    expect(child.killed).toBe(false)
  })

  it('kills immediately instead of waiting out the timer when stdin is already gone', () => {
    vi.useFakeTimers()
    const { child, adapter } = harness()

    child.stdin.destroy()
    adapter.interrupt()

    expect(child.lines).toHaveLength(0)
    expect(child.killed).toBe(true)
  })

  it('ignores repeat interrupts while a fallback is already pending', () => {
    vi.useFakeTimers()
    const { child, adapter } = harness()

    adapter.interrupt()
    adapter.interrupt()

    expect(child.lines).toHaveLength(1)

    vi.advanceTimersByTime(2000)
    expect(child.killed).toBe(true)
  })

  it('dispose kills the process and clears any pending fallback timer', async () => {
    vi.useFakeTimers()
    const { child, adapter } = harness()

    adapter.interrupt()
    const disposed = adapter.dispose()

    // Dispose now runs the shared teardown ladder (EOF grace → SIGTERM), so
    // the kill lands inside a timer continuation rather than synchronously.
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(disposed).resolves.toBeUndefined()
    expect(child.killed).toBe(true)
  })
})
