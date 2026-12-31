import { describe, expect, it, vi } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { chatItems, splitBubbles, type BotGroup, type KeptRows } from './chat-items'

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
        message('assistant', 't1', [call('c1'), result('c1'), text('The lint job broke on main.')]),
      ],
      context,
    )
    expect(items[0]).toEqual({
      kind: 'event',
      key: expect.any(String) as string,
      icon: 'routine',
      text: 'CI watch',
      detail: 'Check the main branch.',
      turnId: 't1',
    })
    expect((items[1] as BotGroup).stepCount).toBe(1)
    expect(items.some((item) => item.kind === 'me')).toBe(false)
  })

  it('leaves no trace of a routine run that had nothing to say, work or not', () => {
    const run = (parts: Message['parts'], running: boolean) =>
      chatItems(
        [
          message(
            'user',
            't1',
            [text('[Routine "CI watch": Ari sent this on its schedule.]\n\nGo')],
            { origin: { kind: 'routine', routineId: 'r1' } },
          ),
          message('assistant', 't1', parts),
        ],
        { ...context, running },
      )
    expect(run([text('[quiet]')], false)).toEqual([])
    expect(run([call('c1'), result('c1'), text(' [Quiet]\n')], false)).toEqual([])
    // While it streams the run is still going, so it shows, without the marker.
    const streaming = run([text('[qui')], true)
    expect((streaming[1] as BotGroup).pieces).toEqual([])
    // Only the marker hides: a reply that merely starts like it is a reply.
    expect((run([text('[quiet] but CI is red')], false)[1] as BotGroup).pieces).toHaveLength(1)
  })

  it('folds a stopped run that said nothing into its one line', () => {
    const items = chatItems(
      [
        message(
          'user',
          't1',
          [text('[Routine "CI watch": Ari sent this on its schedule.]\n\nGo')],
          {
            origin: { kind: 'routine', routineId: 'r1' },
          },
        ),
        message('assistant', 't1', [text('Checking CI first.'), call('c1'), result('c1')]),
      ],
      { ...context, turns: new Map([['t1', { startedAt: 1, endedAt: 2, interrupted: true }]]) },
    )
    expect(items.map((item) => [item.kind, item.kind === 'event' ? item.text : null])).toEqual([
      ['event', 'CI watch · stopped'],
    ])
  })

  it('folds what the bot said before working into narration, and keeps what it handed over', () => {
    const fetch = (callId: string): MessagePart => ({
      type: 'tool-call',
      callId,
      name: 'execute',
      argsJson: JSON.stringify({
        title: 'mcp.ari-browser.browser_navigate',
        input: { tool: 'browser_navigate', arguments: { url: 'https://github.com/j35dev/Ari' } },
      }),
    })
    const items = chatItems(
      [
        message('user', 't1', [text('Any drafts?')]),
        message('assistant', 't1', [
          text('I’ll check the releases first.'),
          fetch('c1'),
          result('c1'),
          text(
            'Here is one:\n\n```ari-card\n{"type":"post","text":"Ari ships file previews."}\n```',
          ),
          call('c2'),
          result('c2'),
          text('That is the batch.'),
        ]),
      ],
      context,
    )
    const group = items[1] as BotGroup
    expect(
      group.pieces.map((piece) => [piece.kind, piece.kind === 'bubble' ? piece.narration : null]),
    ).toEqual([
      ['bubble', true],
      // It introduced a card, so it stays even though work followed.
      ['bubble', false],
      ['card', null],
      ['bubble', undefined],
    ])
    expect(group.sources).toEqual([
      { url: 'https://github.com/j35dev/Ari', title: null, site: 'github.com' },
    ])
  })

  it('reads a bot that writes for X as drafting X posts', () => {
    const items = chatItems(
      [
        message('assistant', 't1', [
          text('```text\nShip it today: three fixes and a faster chat.\n```'),
        ]),
      ],
      { ...context, draftPlatform: 'x' },
    )
    const piece = (items[0] as BotGroup).pieces[0]
    expect(piece?.kind === 'card' && piece.card.platform).toBe('x')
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
      {
        ...context,
        running: true,
        pending: [
          {
            id: 'msg_1',
            text: 'Also check 610',
            attachments: [{ id: 'att_1', name: 'a.png', mimeType: 'image/png', size: 4 }],
            delivery: 'sending',
          },
        ],
      },
    )
    expect(items.map((item) => item.kind)).toEqual(['me', 'bot', 'me'])
    expect(items[1]).toMatchObject({ live: true })
    expect(items[2]).toMatchObject({
      key: 'pending:msg_1',
      text: 'Also check 610',
      images: [{ attachmentId: 'att_1' }],
      pending: { delivery: 'sending' },
    })
  })

  it('keeps reasoning out of the conversation', () => {
    const items = chatItems(
      [message('assistant', 't1', [{ type: 'thinking', text: 'hmm' }, text('Done.')])],
      context,
    )
    expect((items[0] as BotGroup).pieces).toHaveLength(1)
  })
})

describe('chatItems, worked out again', () => {
  const page = JSON.stringify({ url: 'https://example.com/a', title: 'A page' })
  const messages = (): Message[] => [
    {
      ...message('assistant', 't1', [
        { ...(call('c1', 'WebFetch') as object), argsJson: page } as MessagePart,
        { ...(result('c1') as object), resultJson: page } as MessagePart,
        text('```ari-card\n{"type":"text","text":"A draft"}\n```\n\nhttps://example.com/a'),
      ]),
      id: 'm-fixed',
      createdAt: 1000,
    },
  ]

  it('gives the same thread, and reads no tool result a second time', () => {
    const kept: KeptRows = { blocks: [], rows: [] }
    const first = chatItems(messages(), context, kept)
    const parse = vi.spyOn(JSON, 'parse')
    try {
      // A replay brings equal messages as new objects.
      const again = chatItems(messages(), context, kept)
      expect(parse).not.toHaveBeenCalled()
      expect(again).toEqual(first)
      expect((again[0] as BotGroup).sources).toEqual([
        { url: 'https://example.com/a', title: 'A page', site: 'example.com' },
      ])
    } finally {
      parse.mockRestore()
    }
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

  it.each([
    ['routine', { origin: { kind: 'routine' as const, routineId: 'rt_1' } }, 'event'],
    ['message', {}, 'me'],
  ])('shows why a %s failed before the bot wrote anything', (_name, extra, kind) => {
    const asked = message('user', 't1', [text('Daily check')], extra)
    const turns = new Map([['t1', { startedAt: 1, endedAt: 2, error: 'spawn failed' }]])
    const items = chatItems([asked, message('user', 't2', [text('Next')])], { ...context, turns })
    expect(items.map((item) => item.kind)).toEqual([kind, 'bot', 'me'])
    expect((items[1] as BotGroup).pieces).toEqual([
      { kind: 'note', key: 'failed:t1', tone: 'error', text: 'spawn failed' },
    ])
  })

  it('says a failure once when the bot’s own message already has it', () => {
    const turns = new Map([['t1', { startedAt: 1, endedAt: 2, error: 'Not logged in' }]])
    const items = chatItems(
      [
        message('user', 't1', [text('Hi')]),
        message('assistant', 't1', [text('\n\n⚠ Not logged in')]),
      ],
      { ...context, turns },
    )
    expect((items[1] as BotGroup).pieces).toHaveLength(1)
  })

  it('offers a fresh conversation instead of showing the provider’s raw id', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('Hi')]),
        message('assistant', 't1', [
          text('\n\n⚠ No conversation found with session ID: 11111111-2222'),
        ]),
      ],
      context,
    )
    const [note] = (items[1] as BotGroup).pieces
    expect(note).toMatchObject({ kind: 'note', tone: 'error', startFresh: true })
    expect(note).toHaveProperty('text', expect.not.stringContaining('11111111'))
  })
})
