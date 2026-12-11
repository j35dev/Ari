import { describe, expect, it } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { chatItems, splitBubbles, type BotGroup } from './chat-items'

let clock = 0
function message(
  role: 'user' | 'assistant',
  turnId: string | null,
  parts: MessagePart[],
  extra: Partial<Message> = {},
): Message {
  clock += 1
  return { id: `m${clock}`, sessionId: 's', turnId, role, parts, createdAt: clock * 1000, ...extra }
}
const text = (value: string): MessagePart => ({ type: 'text', text: value })
const call = (callId: string, name = 'Read'): MessagePart => ({
  type: 'tool-call',
  callId,
  name,
  argsJson: '{"file_path":"a.ts"}',
})
const result = (callId: string): MessagePart => ({
  type: 'tool-result',
  callId,
  resultJson: '"ok"',
  isError: false,
})

const context = { botName: 'Scout', running: false }

describe('chatItems', () => {
  it('puts the user on the right and the bot’s reply in one group of bubbles', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('What changed overnight?')]),
        message('assistant', 't1', [
          text('Morning. Three pull requests changed.\n\n#612 is ready.'),
        ]),
      ],
      context,
    )
    expect(items.map((item) => item.kind)).toEqual(['me', 'bot'])
    expect(items[0]).toMatchObject({ kind: 'me', text: 'What changed overnight?' })
    const group = items[1] as BotGroup
    expect(group.pieces.map((piece) => piece.kind === 'bubble' && piece.text)).toEqual([
      'Morning. Three pull requests changed.',
      '#612 is ready.',
    ])
    expect(group.stepCount).toBe(0)
  })

  it('collapses a turn’s tool work to one step line with the turn’s duration', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('Check 609')]),
        message('assistant', 't1', [
          text('Looking.'),
          call('c1'),
          result('c1'),
          call('c2', 'Bash'),
          result('c2'),
          text('It fails typecheck.'),
          call('c3'),
          result('c3'),
        ]),
      ],
      { ...context, turns: new Map([['t1', { startedAt: 1000, endedAt: 125_000 }]]) },
    )
    const group = items[1] as BotGroup
    // Tool calls never become bubbles; they are counted on the group.
    expect(group.pieces.map((piece) => piece.kind)).toEqual(['bubble', 'bubble'])
    expect(group.stepCount).toBe(3)
    expect(group.steps.flatMap((row) => row.calls.map((entry) => entry.callId))).toEqual([
      'c1',
      'c2',
      'c3',
    ])
    expect(group.durationMs).toBe(124_000)
    expect(group.live).toBe(false)
  })

  it('starts a new group for each turn and after each user message', () => {
    const items = chatItems(
      [
        message('assistant', 't1', [text('One.')]),
        message('assistant', 't2', [text('Two.')]),
        message('user', 't3', [text('Go on')]),
        message('assistant', 't3', [text('Three.')]),
      ],
      context,
    )
    expect(items.map((item) => item.kind)).toEqual(['bot', 'bot', 'me', 'bot'])
  })

  it('turns messages other senders wrote into event lines', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('Sweep the pull requests.')], {
          origin: { kind: 'routine', routineId: 'rt_morning' },
        }),
        message('assistant', 't1', [text('Nothing new.')]),
        message('user', 't2', [text('Rebase #607')], {
          origin: { kind: 'session', sessionId: 'sess_forge' },
        }),
      ],
      {
        ...context,
        routineName: (id) => (id === 'rt_morning' ? 'Morning PR sweep' : undefined),
        senderName: (id) => (id === 'sess_forge' ? 'Forge' : undefined),
        when: () => 'today 09:00',
      },
    )
    expect(items.map((item) => item.kind)).toEqual(['event', 'bot', 'event'])
    expect(items[0]).toMatchObject({ icon: 'routine', text: 'Morning PR sweep, today 09:00' })
    expect(items[2]).toMatchObject({
      icon: 'bot',
      text: 'Forge asked Scout',
      detail: 'Rebase #607',
    })
  })

  it('shows a routine run as its name, never the wrapper Ari sends the bot', () => {
    // Exactly what `routinePrompt` in the engine writes for a quiet routine.
    const sent =
      '[Routine "CI watch": Ari sent this on its schedule; the user did not type it and may not be at the computer. Do what it asks, then report briefly. This is a quiet routine: if there is nothing new worth telling the user, reply with exactly [quiet] and nothing else, and they will not be notified.]\n\nCheck the main branch.\nSay what broke.'
    const items = chatItems(
      [
        message('user', 't1', [text(sent)], { origin: { kind: 'routine', routineId: 'gone' } }),
        message('assistant', 't1', [call('c1'), result('c1'), text(' [Quiet]\n')]),
      ],
      context,
    )
    expect(items[0]).toEqual({
      kind: 'event',
      key: expect.any(String) as string,
      icon: 'routine',
      text: 'CI watch',
      detail: 'Check the main branch.',
    })
    // The marker is a signal to Ari: the work stays, the bubble does not.
    const group = items[1] as BotGroup
    expect(group.pieces).toEqual([])
    expect(group.stepCount).toBe(1)
    expect(items.some((item) => item.kind === 'me')).toBe(false)
  })

  it('leaves nothing of a quiet reply that did no work, even while it streams', () => {
    const run = (said: string, running: boolean) =>
      chatItems(
        [
          message(
            'user',
            't1',
            [text('[Routine "CI watch": Ari sent this on its schedule.]\n\nGo')],
            {
              origin: { kind: 'routine', routineId: 'r1' },
            },
          ),
          message('assistant', 't1', [text(said)]),
        ],
        { ...context, running },
      )
    expect(run('[quiet]', false).map((item) => item.kind)).toEqual(['event'])
    const streaming = run('[qui', true)
    expect((streaming[1] as BotGroup).pieces).toEqual([])
    // Only the marker hides: a reply that merely starts like it is a reply.
    expect((run('[quiet] but CI is red', false)[1] as BotGroup).pieces).toHaveLength(1)
  })

  it('names the session behind a report, a message back and a finished run', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('[Ari update for you: added automatically by Ari.]')], {
          origin: { kind: 'completion', sessionIds: ['child1'] },
        }),
        message('user', 't2', [text('Which branch?')], {
          origin: { kind: 'session', sessionId: 'child1' },
        }),
        message('user', 't3', [text('[Ari update for you]')], {
          origin: { kind: 'completion', sessionIds: ['child1', 'child2'] },
        }),
        message('user', 't4', [text('[Ari coordination update]')], {
          origin: { kind: 'coordination', deliveryId: 'd1', messageIds: ['i1'] },
        }),
      ],
      {
        ...context,
        spawns: [{ sessionId: 'child1', title: 'Fix typecheck', at: 5, afterMessageId: null }],
      },
    )
    expect(items.filter((item) => item.kind === 'event').map((item) => item.text)).toEqual([
      '"Fix typecheck" finished',
      '"Fix typecheck" wrote to Scout',
      '2 sessions Scout started finished',
      'An update reached Scout',
    ])
  })

  it('places a started session as a card in the group that started it', () => {
    const reply = message('assistant', 't1', [text('I opened a session for the fix.')])
    const items = chatItems([reply, message('assistant', 't2', [text('Later.')])], {
      ...context,
      spawns: [{ sessionId: 'child1', title: 'Fix typecheck', at: 5, afterMessageId: reply.id }],
    })
    expect((items[0] as BotGroup).pieces.at(-1)).toEqual({
      kind: 'session',
      key: 'session:child1',
      sessionId: 'child1',
      title: 'Fix typecheck',
    })
    expect((items[1] as BotGroup).pieces).toHaveLength(1)
  })

  it('marks the last group live while a turn runs, and drops its duration', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('Go')]),
        message('assistant', 't1', [text('On it'), call('c1')]),
      ],
      { ...context, running: true, turns: new Map([['t1', { startedAt: 1, endedAt: null }]]) },
    )
    const group = items.at(-1) as BotGroup
    expect(group.live).toBe(true)
    expect(group.durationMs).toBeNull()
    expect(group.stepCount).toBe(1)
  })

  it('gives a new turn its own waiting row before the user message arrives', () => {
    const prior = message('assistant', 't1', [text('Previous answer.')])
    const turns = new Map([
      ['t1', { startedAt: 10, endedAt: 20 }],
      ['t2', { startedAt: 30, endedAt: null }],
    ])
    const active = { ...context, running: true, turns }
    const justStarted = chatItems([prior], active)
    expect(justStarted).toMatchObject([
      { live: false, turnId: 't1' },
      { live: true, turnId: 't2', pieces: [] },
    ])
    const answered = chatItems(
      [
        prior,
        message('user', 't2', [text('Continue')]),
        message('assistant', 't2', [text('Done.')]),
      ],
      active,
    )
    expect(answered.at(-1)?.key).toBe(justStarted.at(-1)?.key)
  })

  it('shows a message sent while the bot works, below the turn still running', () => {
    const items = chatItems(
      [message('user', 't1', [text('Go')]), message('assistant', 't1', [text('On it')])],
      { ...context, running: true, queued: ['Also check 610'] },
    )
    expect(items.map((item) => item.kind)).toEqual(['me', 'bot', 'me'])
    expect(items[1]).toMatchObject({ live: true })
    expect(items[2]).toMatchObject({ text: 'Also check 610', images: [] })
  })

  it('keeps reasoning out of the conversation', () => {
    const items = chatItems(
      [message('assistant', 't1', [{ type: 'thinking', text: 'hmm' }, text('Done.')])],
      context,
    )
    expect((items[0] as BotGroup).pieces).toHaveLength(1)
  })
})

describe('splitBubbles', () => {
  it('splits plain paragraphs and keeps structure with its lead-in', () => {
    expect(splitBubbles('One.\n\nTwo.')).toEqual(['One.', 'Two.'])
    expect(splitBubbles('Steps:\n\n- a\n- b')).toEqual(['Steps:\n\n- a\n- b'])
    expect(splitBubbles('Steps:\n\n- a\n\n- b')).toEqual(['Steps:\n\n- a\n\n- b'])
    expect(splitBubbles('Look:\n\n```ts\nx\n\ny\n```')).toEqual(['Look:\n\n```ts\nx\n\ny\n```'])
    expect(splitBubbles('a\n\nb\n\nc\n\nd\n\ne')).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(splitBubbles('Morning.\n\n#612 is ready.')).toEqual(['Morning.', '#612 is ready.'])
    expect(splitBubbles('Lead:\n\n# Heading')).toEqual(['Lead:', '# Heading'])
    expect(splitBubbles('  ')).toEqual([])
  })

  it('never re-splits a bubble as the reply streams in', () => {
    const text = [
      'First paragraph.',
      '',
      'Second paragraph.',
      '',
      '- one',
      '',
      '- two',
      '',
      'Lead-in:',
      '',
      '```ts',
      '',
      'const x = 1',
      '',
      '```',
      '',
      'Final paragraph.',
    ].join('\n')
    let previous = splitBubbles('')
    for (let end = 1; end <= text.length; end++) {
      const next = splitBubbles(text.slice(0, end))
      expect(next.length).toBeGreaterThanOrEqual(previous.length)
      if (previous.length > 0) {
        const tail = previous.at(-1)!
        expect(next[previous.length - 1]!.startsWith(tail)).toBe(true)
        expect(next.slice(0, previous.length - 1)).toEqual(previous.slice(0, -1))
      }
      previous = next
    }
  })
})
