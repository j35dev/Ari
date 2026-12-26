// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { AcpUpdateFolder } from '../../../../../../packages/providers/src/acp/protocol'
import { streamProcessEvents } from '../../../../../../packages/providers/src/process-stream'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { pushMessageParts, type MessagePart } from '@ari/contracts/message'
import { groupBlocks } from '../../src/features/transcript/groupBlocks'
import type { TranscriptBlock } from '../../src/features/transcript/types'

describe('source-confirmed edge cases (documents behavior, does not fix production)', () => {
  it('the shared CLI pump preserves a final JSON line without a newline', async () => {
    class FixtureProcess extends EventEmitter {
      stdout = new PassThrough()
      stderr = new PassThrough()
    }
    const child = new FixtureProcess()
    const mapped: string[] = []
    const iterator = streamProcessEvents(
      child,
      (line) => {
        mapped.push(line)
        return []
      },
      { label: 'fixture', handshakeTimeoutMs: 0 },
    )[Symbol.asyncIterator]()
    const first = iterator.next()
    child.stdout.write('{"type":"final"}')
    child.emit('close', 0)
    expect((await first).value).toEqual({ type: 'done' })
    expect(mapped).toEqual(['{"type":"final"}'])
  })
  it('ACP deduplicates repeated terminal updates', () => {
    const folder = new AcpUpdateFolder(() => 0)
    const update = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'a',
      status: 'completed',
      rawOutput: 'done',
    }
    expect(folder.fold({ update }).map((event) => event.type)).toEqual([
      'tool-started',
      'tool-completed',
    ])
    expect(folder.fold({ update }).map((event) => event.type)).toEqual([])
  })
  it('the shared part fold replaces starts and repeated results', () => {
    const parts: MessagePart[] = []
    const call: MessagePart = { type: 'tool-call', callId: 'a', name: 'read', argsJson: '{}' }
    const result: MessagePart = {
      type: 'tool-result',
      callId: 'a',
      resultJson: 'done',
      isError: false,
    }
    pushMessageParts(parts, [call, call, result, result])
    expect(parts.map((part) => part.type)).toEqual(['tool-call', 'tool-result'])
  })
  it('the current grouper separates tool-only turn boundaries', () => {
    const blocks: TranscriptBlock[] = ['a', 'b'].map((turnId, index) => ({
      kind: 'tool-call',
      key: `${index}`,
      role: 'assistant',
      turnId,
      callId: `${index}`,
      name: 'read',
      argsJson: '{}',
    }))
    const rows = groupBlocks(blocks)
    expect(rows).toHaveLength(2)
    expect(rows[0]?.kind === 'tool-group' && rows[0].calls).toHaveLength(1)
  })
})
