// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { HoldToTalk, SENT_MS } from './model'

describe('hold to talk', () => {
  it('listens once per hold, transcribes on release and hides after sent', () => {
    const flow = new HoldToTalk()
    expect(flow.down(0)).toBe(true)
    expect(flow.down(1)).toBe(false)
    expect(flow.state.phase).toBe('listening')
    flow.up(10)
    expect(flow.down(11)).toBe(false)
    flow.finish(1, '  Fix\n the build  ', 20)
    expect(flow.state).toMatchObject({ phase: 'sent', text: 'Fix the build' })
    flow.tick(20 + SENT_MS - 1)
    expect(flow.state.phase).toBe('sent')
    flow.tick(20 + SENT_MS)
    expect(flow.state.phase).toBe('hidden')
  })

  it('cancels quietly and ignores results from a cancelled hold', () => {
    const flow = new HoldToTalk()
    flow.down(0)
    flow.cancel()
    flow.up(10)
    flow.finish(1, 'Do not send', 20)
    expect(flow.state.phase).toBe('hidden')
    flow.down(30)
    flow.up(40)
    flow.finish(1, 'Old message', 50)
    expect(flow.state.phase).toBe('transcribing')
    flow.finish(2, '', 60)
    expect(flow.state.phase).toBe('hidden')
  })

  it.each(['listening', 'transcribing'] as const)(
    'preserves genuine failures during %s and ignores their late results',
    (phase) => {
      const flow = new HoldToTalk()
      flow.down(0)
      if (phase === 'transcribing') flow.up(0)
      flow.error(1, 'The speech engine stopped. Please retry.', false, 600_000)
      expect(flow.state).toMatchObject({
        phase: 'error',
        text: 'The speech engine stopped. Please retry.',
      })
      flow.finish(1, 'Late speech', 600_001)
      expect(flow.state.phase).toBe('error')
      flow.tick(606_000)
      expect(flow.state.phase).toBe('hidden')
    },
  )

  it('keeps a clickable setup hint after readiness fails on a press', () => {
    const flow = new HoldToTalk()
    flow.down(0)
    flow.error(1, 'Set up speech to text in Settings', true, 1)
    flow.up(2)
    expect(flow.state).toMatchObject({ phase: 'error', setup: true })
  })
})
