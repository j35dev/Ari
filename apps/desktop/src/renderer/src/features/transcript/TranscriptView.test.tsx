import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Activity, createElement } from 'react'
import type { Message } from '@ari/contracts/message'
import { TranscriptView } from './TranscriptView'
import { ImageLightbox } from '../media-viewer/ImageLightbox'
import { closeImageViewer } from '../media-viewer/media-viewer-store'

vi.mock('./attachment-urls', () => ({
  attachmentDataUrl: () => Promise.resolve('data:image/png;base64,aGk='),
}))

// jsdom implements neither ResizeObserver nor element scrolling; TranscriptView's
// stick-to-bottom effect calls scrollTo during mount (same stubs as the perf test).
if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => {}
}
Element.prototype.getBoundingClientRect = () => ({ height: 64 }) as DOMRect

afterEach(() => {
  cleanup()
  closeImageViewer()
})

function message(id: string): Message {
  return {
    id,
    sessionId: 'sess_1',
    turnId: null,
    role: 'user',
    parts: [{ type: 'text', text: `hello ${id}` }],
    createdAt: 1,
  }
}

describe('TranscriptView announcements', () => {
  it('renders a slim provider divider between the old turn and the next prompt', () => {
    const old = {
      ...message('old'),
      role: 'assistant' as const,
      turnId: 'old-turn',
      parts: [{ type: 'text' as const, text: 'Earlier reply' }],
    }
    const next = { ...message('next'), turnId: 'new-turn' }
    const { container } = render(
      <TranscriptView
        sessionId="sess_1"
        messages={[old, next]}
        providerSwitches={[
          {
            type: 'session.provider.switched',
            seq: 5,
            at: 2,
            sessionId: 'sess_1',
            driverKind: 'claude',
            modelId: 'opus-id',
            effort: null,
            afterTurnId: 'old-turn',
            afterMessageId: 'old',
          },
        ]}
        modelLabel={() => 'Opus'}
      />,
    )
    const divider = screen.getByRole('separator')
    expect(divider).toHaveTextContent('Switched to Claude · Opus')
    expect(divider.querySelector('button')).toBeNull()
    const rows = container.querySelectorAll('[data-index]')
    expect(rows[0]).toHaveTextContent('Earlier reply')
    expect(rows[1]).toContainElement(divider)
    expect(rows[2]).toHaveTextContent('hello next')
  })

  it('switches to plain streaming text and expanded tools without changing the journal', async () => {
    const prompt = message('prompt')
    const reply: Message = {
      ...message('reply'),
      role: 'assistant',
      turnId: 'turn_1',
      parts: [
        { type: 'tool-call', callId: 'c', name: 'Bash', argsJson: '{"command":"pnpm typecheck"}' },
        { type: 'tool-result', callId: 'c', resultJson: 'Typecheck passed', isError: false },
        { type: 'text', text: '**Ready** to review' },
      ],
    }
    const view = (terminal: boolean, current = reply, running = false) => (
      <TranscriptView
        sessionId="sess_1"
        messages={[prompt, current]}
        chatStyle={terminal ? 'terminal' : 'conversation'}
        running={running}
      />
    )
    const { container, rerender } = render(view(false))
    expect(container.querySelector('.ari-md strong')).toHaveTextContent('Ready')
    expect(screen.queryByText('Typecheck passed')).not.toBeInTheDocument()
    rerender(view(true, reply, true))
    expect(container.querySelector('.ari-terminal-output')).toHaveTextContent('**Ready** to review')
    expect(container.querySelector('.ari-terminal-output')).toHaveAttribute('data-streaming')
    expect(screen.getByText('Typecheck passed')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Ran pnpm typecheck' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    const growing: Message = {
      ...reply,
      parts: [...reply.parts.slice(0, 2), { type: 'text', text: '**Ready** to review now' }],
    }
    rerender(view(true, growing, true))
    expect(container.querySelector('.ari-terminal-output')).toHaveTextContent('review now')
    rerender(view(false, growing))
    expect(container.querySelector('.ari-md strong')).toHaveTextContent('Ready')
    expect(container.querySelector('.ari-terminal-output')).toBeNull()
    expect(screen.getByText('hello prompt')).toBeInTheDocument()
  })
  it('announces the turn, not every streamed flush', () => {
    const { rerender } = render(
      createElement(TranscriptView, { sessionId: 'sess_1', messages: [message('m1')] }),
    )
    const log = screen.getByRole('log', { name: 'Conversation transcript' })
    expect(log).toHaveAttribute('aria-live', 'off')
    expect(screen.getByRole('status')).toHaveTextContent('')

    rerender(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [message('m1')],
        running: true,
      }),
    )
    expect(screen.getByRole('status')).toHaveTextContent('Agent is replying')
    rerender(createElement(TranscriptView, { sessionId: 'sess_1', messages: [message('m1')] }))
    expect(screen.getByRole('status')).toHaveTextContent('Reply finished')
  })
})

describe('TranscriptView delegation', () => {
  const titles: Record<string, string> = { child_a: 'Parser', child_b: 'Docs' }
  const onOpenSession = vi.fn()
  const view = (messages: Message[], extra: Record<string, unknown> = {}) =>
    createElement(TranscriptView, {
      sessionId: 'sess_1',
      messages,
      sessionTitle: (id: string) => titles[id],
      onOpenSession,
      ...extra,
    })

  it('keeps a delegation wake out of the conversation', () => {
    const notice: Message = {
      ...message('n'),
      origin: { kind: 'completion', sessionIds: ['child_a', 'child_b'] },
      parts: [
        {
          type: 'text',
          text: '[Ari delegation update: added automatically by Ari, not written by the user.]\n\nParser (child_a) finished its turn.\nReport:\nFixed it.',
        },
      ],
    }
    const question: Message = {
      ...message('q-wake'),
      origin: { kind: 'question', sessionId: 'child_a', inputId: 'in_1' },
      parts: [{ type: 'text', text: '[Ari delegation question: Parser is waiting.]' }],
    }
    const coordination: Message = {
      ...message('coordination'),
      origin: { kind: 'coordination', deliveryId: 'wake', messageIds: ['inbox'] },
      parts: [{ type: 'text', text: '[Ari coordination inbox notice]' }],
    }
    render(view([message('a'), notice, question, coordination, message('b')]))
    expect(screen.queryByRole('button', { name: /Delegation update/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/Fixed it/)).not.toBeInTheDocument()
    expect(screen.queryByText(/delegation question/)).not.toBeInTheDocument()
    expect(screen.queryByText(/coordination inbox notice/)).not.toBeInTheDocument()
    expect(screen.getByText('hello a')).toBeInTheDocument()
    expect(screen.getByText('hello b')).toBeInTheDocument()
  })

  it('names the session a relayed message came from and offers no edit', async () => {
    const relayed: Message = { ...message('q'), origin: { kind: 'session', sessionId: 'child_a' } }
    render(view([relayed], { onEditUserMessage: vi.fn() }))
    await userEvent.click(screen.getByRole('button', { name: 'From session Parser' }))
    expect(onOpenSession).toHaveBeenCalledWith('child_a')
    expect(screen.queryByRole('button', { name: 'Edit message' })).not.toBeInTheDocument()
  })

  it('renders delegated children as task cards that open the child', async () => {
    const delegations = [
      {
        sessionId: 'child_a',
        title: 'Parser',
        role: 'review',
        driverKind: 'codex',
        modelId: 'gpt-5',
        state: 'done' as const,
        startedAt: null,
        report: 'Two findings.\nSee notes.',
        anchor: { messageId: 'a', partIndex: 0 },
      },
      {
        sessionId: 'child_b',
        title: 'Docs',
        role: null,
        driverKind: 'claude',
        modelId: null,
        state: 'working' as const,
        startedAt: Date.now() - 5_000,
        report: null,
        anchor: { messageId: 'a', partIndex: 0 },
      },
    ]
    const { container } = render(view([message('a')], { delegations }))
    // Several agents are one row: the count and how it is going, in words.
    const group = screen.getByRole('button', { name: /^2 agents/ })
    expect(group).toHaveTextContent('1 working, 1 result ready')
    expect(group).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('[data-activity="working"]')).not.toBeNull()
    // Each agent stays out of the way until the row is opened.
    expect(screen.queryByRole('button', { name: 'Open Parser: Result ready' })).toBeNull()
    await userEvent.click(group)
    expect(group).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Two findings. See notes.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Open Parser: Result ready' }))
    expect(onOpenSession).toHaveBeenCalledWith('child_a')
  })
})

describe('TranscriptView row entrance', () => {
  const view = (messages: Message[], loading = false) =>
    createElement(TranscriptView, { sessionId: 'sess_1', messages, loading })

  it('animates rows that arrive after load, not the history it opened with', () => {
    const { container, rerender } = render(view([message('a')]))
    expect(container.querySelectorAll('.ari-enter-rise')).toHaveLength(0)

    rerender(view([message('a'), message('b')]))
    const fresh = container.querySelectorAll('.ari-enter-rise')
    expect(fresh).toHaveLength(1)
    expect(fresh[0]).toHaveTextContent('hello b')

    // A later re-render must not drop the class mid-entrance.
    rerender(view([message('a'), message('b')]))
    expect(container.querySelectorAll('.ari-enter-rise')).toHaveLength(1)

    // Once the entrance has played the class comes off, so re-showing a
    // hidden pane cannot replay it.
    // jsdom has no AnimationEvent, so React listens for the prefixed name there.
    const risen = container.querySelector('.ari-enter-rise')!
    for (const type of ['animationend', 'webkitAnimationEnd']) {
      fireEvent(risen, new Event(type, { bubbles: true }))
    }
    expect(container.querySelectorAll('.ari-enter-rise')).toHaveLength(0)
  })

  it('treats rows delivered by the initial load as history', () => {
    const { container, rerender } = render(view([], true))
    rerender(view([message('a'), message('b')]))
    expect(container.querySelectorAll('.ari-enter-rise')).toHaveLength(0)
  })

  it('animates the first message of an empty session', () => {
    const { container, rerender } = render(view([]))
    rerender(view([message('a')]))
    expect(container.querySelectorAll('.ari-enter-rise')).toHaveLength(1)
  })

  it('does not announce rows that land while the view is kept hidden', () => {
    const hiddenView = (messages: Message[], hidden: boolean) =>
      createElement(TranscriptView, { sessionId: 'sess_1', messages, hidden })
    const { container, rerender } = render(hiddenView([message('a')], false))
    rerender(hiddenView([message('a'), message('b')], true))
    rerender(hiddenView([message('a'), message('b')], false))
    expect(container.querySelectorAll('.ari-enter-rise')).toHaveLength(0)
  })
})

describe('TranscriptView loading state', () => {
  it('shows four skeleton rows while the initial session.load resolves', () => {
    const { container } = render(
      createElement(TranscriptView, { sessionId: 'sess_1', messages: [], loading: true }),
    )

    expect(container.querySelectorAll('.ari-pulse')).toHaveLength(4)
    expect(screen.queryByText(/No messages yet/)).not.toBeInTheDocument()
  })

  it('shows the empty state once loading finishes with no messages', () => {
    render(createElement(TranscriptView, { sessionId: 'sess_1', messages: [], loading: false }))

    expect(screen.getByText(/No messages yet/)).toBeInTheDocument()
  })

  it('stays pinned when a scroll event is content growth, not a reader move', () => {
    const { container } = render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [message('m1'), message('m2'), message('m3')],
      }),
    )
    const scroller = container.querySelector('[aria-label="Conversation transcript"]')
    expect(scroller).not.toBeNull()
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 4000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 400 })
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 0 })
    fireEvent.scroll(scroller!)
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).not.toBeInTheDocument()
  })

  it('returns a kept-alive view to where the reader left off', () => {
    const messages = [message('m1'), message('m2'), message('m3')]
    const view = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <TranscriptView sessionId="sess_1" messages={messages} />
      </Activity>
    )
    const { container, rerender } = render(view('visible'))
    const scroller = container.querySelector<HTMLElement>('[aria-label="Conversation transcript"]')!
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 4000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 400 })
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 3600,
    })
    fireEvent.scroll(scroller)
    scroller.scrollTop = 1200
    fireEvent.scroll(scroller)
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeInTheDocument()

    // Hiding resets the offset, as `display:none` does in a browser.
    rerender(view('hidden'))
    scroller.scrollTop = 0
    rerender(view('visible'))

    expect(scroller.scrollTop).toBe(1200)
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeInTheDocument()
  })

  it('opens history at its end in the same frame it arrives', () => {
    const view = (messages: Message[], loading: boolean) => (
      <TranscriptView sessionId="sess_1" messages={messages} loading={loading} />
    )
    const { container, rerender } = render(view([], true))
    const scroller = container.querySelector<HTMLElement>('[aria-label="Conversation transcript"]')!
    const scrollTo = vi.fn()
    scroller.scrollTo = scrollTo as typeof scroller.scrollTo
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 4000 })

    rerender(view([message('m1'), message('m2')], false))

    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 4000 }))
  })

  describe('when older messages arrive above', () => {
    /** Rows of 100 px each, in a scroller 400 px high. */
    function open(messages: Message[]) {
      const view = (shown: Message[]) =>
        createElement(TranscriptView, { sessionId: 'sess_1', messages: shown })
      const { container, rerender } = render(view(messages))
      const scroller = container.querySelector<HTMLElement>(
        '[aria-label="Conversation transcript"]',
      )!
      const rows = () => [...scroller.querySelector('div.ari-chat-column')!.children]
      const measure = vi
        .spyOn(Element.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: Element) {
          return { height: 100, top: rows().indexOf(this) * 100 - scroller.scrollTop } as DOMRect
        })
      onTestFinished(() => measure.mockRestore())
      let top = 0
      Object.defineProperty(scroller, 'scrollHeight', { get: () => rows().length * 100 })
      Object.defineProperty(scroller, 'clientHeight', { get: () => 400 })
      Object.defineProperty(scroller, 'scrollTop', {
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, rows().length * 100 - 400))
        },
      })
      scroller.scrollTo = (({ top: to }: ScrollToOptions) => {
        scroller.scrollTop = to ?? 0
      }) as typeof scroller.scrollTo
      scroller.scrollTop = 1e6
      fireEvent.scroll(scroller)
      return { scroller, show: (shown: Message[]) => rerender(view(shown)) }
    }
    const all = Array.from({ length: 30 }, (_, i) => message(`m${i}`))

    it('stays at the end', () => {
      const { scroller, show } = open(all.slice(20))
      show(all)
      expect(scroller.scrollTop).toBe(2600)
    })

    it.each([0, 250])('keeps a reader %i px down where they are', (at) => {
      const { scroller, show } = open(all.slice(20))
      scroller.scrollTop = at
      fireEvent.scroll(scroller)
      show(all)
      expect(scroller.scrollTop).toBe(2000 + at)
      expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeInTheDocument()
    })
  })

  it('re-pins to the tail when switching sessions', () => {
    const { rerender, container } = render(
      createElement(TranscriptView, { sessionId: 'sess_1', messages: [message('m1')] }),
    )
    const scroller = container.querySelector('[aria-label="Conversation transcript"]')
    expect(scroller).not.toBeNull()
    fireEvent.wheel(scroller!, { deltaY: -48 })
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeInTheDocument()

    rerender(
      createElement(TranscriptView, {
        sessionId: 'sess_2',
        messages: [message('m2'), message('m3')],
      }),
    )
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).not.toBeInTheDocument()
  })
})

describe('TranscriptView image output', () => {
  it('renders provider images as assistant content', async () => {
    render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [
          {
            ...message('generated'),
            role: 'assistant',
            parts: [
              {
                type: 'image',
                attachmentId: 'att_generated',
                name: 'generated.png',
                mimeType: 'image/png',
                size: 2,
              },
            ],
          },
        ],
      }),
    )

    expect(screen.getByRole('list', { name: 'Generated images' })).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: 'generated.png' })).toHaveAttribute(
      'src',
      'data:image/png;base64,aGk=',
    )
  })

  it('opens images in the viewer and steps through every image in the chat', async () => {
    const user = userEvent.setup()
    const image = (id: string, name: string): Message => ({
      ...message(id),
      role: 'assistant',
      parts: [{ type: 'image', attachmentId: `att_${id}`, name, mimeType: 'image/png', size: 2 }],
    })
    render(
      createElement(
        'div',
        null,
        createElement(TranscriptView, {
          sessionId: 'sess_1',
          messages: [image('first', 'first.png'), image('second', 'second.png')],
        }),
        createElement(ImageLightbox),
      ),
    )

    await user.click(await screen.findByRole('button', { name: 'Open second.png' }))

    const viewer = screen.getByRole('dialog', { name: 'Image: second' })
    expect(viewer).toHaveTextContent('2 of 2')
    expect(await within(viewer).findByRole('img', { name: 'second' })).toHaveAttribute(
      'src',
      'data:image/png;base64,aGk=',
    )
    expect(within(viewer).getByRole('link', { name: 'Download' })).toHaveAttribute(
      'download',
      'second.png',
    )
    expect(within(viewer).getByRole('button', { name: 'Next image' })).toBeDisabled()

    await user.click(within(viewer).getByRole('button', { name: 'Previous image' }))
    expect(screen.getByRole('dialog', { name: 'Image: first' })).toHaveTextContent('1 of 2')

    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('dialog', { name: 'Image: second' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('TranscriptView message actions', () => {
  it('offers edit on user bubbles and reports the bubble text', async () => {
    const user = userEvent.setup()
    const onEditUserMessage = vi.fn()
    render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [message('m1')],
        onEditUserMessage,
      }),
    )

    await user.click(screen.getByRole('button', { name: 'Edit message' }))
    expect(onEditUserMessage).toHaveBeenCalledWith('hello m1')
  })

  it('hides the edit affordance without a handler', () => {
    render(createElement(TranscriptView, { sessionId: 'sess_1', messages: [message('m1')] }))

    expect(screen.queryByRole('button', { name: 'Edit message' })).not.toBeInTheDocument()
  })
})

describe('TranscriptView regenerate action', () => {
  function assistantMessage(id: string): Message {
    return { ...message(id), role: 'assistant' }
  }

  it('shows regenerate only on the newest assistant message and invokes it', async () => {
    const user = userEvent.setup()
    const onRegenerate = vi.fn()
    render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [assistantMessage('a1'), message('m2'), assistantMessage('a2')],
        onRegenerate,
      }),
    )

    const buttons = screen.getAllByRole('button', { name: 'Regenerate response' })
    expect(buttons).toHaveLength(1)
    await user.click(buttons[0]!)
    expect(onRegenerate).toHaveBeenCalledOnce()
  })

  it('passes the disabled state through while a turn runs', () => {
    render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [assistantMessage('a1')],
        onRegenerate: vi.fn(),
        regenerateDisabled: true,
      }),
    )

    expect(screen.getByRole('button', { name: 'Regenerate response' })).toBeDisabled()
  })

  it('omits regenerate without a handler', () => {
    render(
      createElement(TranscriptView, { sessionId: 'sess_1', messages: [assistantMessage('a1')] }),
    )

    expect(screen.queryByRole('button', { name: 'Regenerate response' })).not.toBeInTheDocument()
  })

  it('shows a sent quote reply as a quote card over the message', () => {
    const reply: Message = {
      ...message('r1'),
      parts: [{ type: 'text', text: '> Hi! What would\n> you like?\n\nFix the tabs' }],
    }
    render(createElement(TranscriptView, { sessionId: 'sess_1', messages: [reply] }))

    const bubble = document.querySelector('.ari-user-bubble') as HTMLElement
    expect(bubble.querySelector('blockquote')).toHaveTextContent('Hi! What would you like?')
    expect(bubble).not.toHaveTextContent('>')
    expect(bubble).toHaveTextContent('Fix the tabs')
  })

  it('quotes every assistant reply from all of its text parts', async () => {
    const user = userEvent.setup()
    const onQuoteAssistant = vi.fn()
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const first: Message = {
      ...assistantMessage('a1'),
      parts: [
        { type: 'text', text: 'alpha' },
        { type: 'text', text: 'beta' },
      ],
    }
    const second: Message = {
      ...assistantMessage('a2'),
      parts: [
        { type: 'text', text: 'one' },
        { type: 'tool-call', callId: 'c', name: 'bash', argsJson: '{}' },
        { type: 'text', text: 'two' },
      ],
    }
    render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [first, second],
        onQuoteAssistant,
      }),
    )

    const quotes = screen.getAllByRole('button', { name: 'Quote reply' })
    expect(quotes).toHaveLength(2)
    await user.click(quotes[0]!)
    expect(onQuoteAssistant).toHaveBeenCalledWith('> alpha\n> beta')
    await user.click(quotes[1]!)
    expect(onQuoteAssistant).toHaveBeenLastCalledWith('> one\n> two')

    const copies = screen.getAllByRole('button', { name: 'Copy' })
    await user.click(copies[1]!)
    expect(writeText).toHaveBeenCalledWith('two')
  })
})

const TURN_DIFF =
  'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n'

describe('TranscriptView per-turn diff cards', () => {
  function turnMessage(id: string, turnId: string): Message {
    return {
      id,
      sessionId: 'sess_1',
      turnId,
      role: 'assistant',
      parts: [{ type: 'text', text: `edited in ${turnId}` }],
      createdAt: 1,
    }
  }

  it('renders no card for a shell-only turn without a checkpoint diff', () => {
    const { container } = render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [
          {
            ...turnMessage('m2', 'turn_7'),
            parts: [
              {
                type: 'tool-call',
                callId: 'c1',
                name: 'exec_command',
                argsJson: '{"cmd":"ari projects"}',
              },
              { type: 'tool-result', callId: 'c1', resultJson: '"ok"', isError: false },
            ],
          },
        ],
        turnDiffs: {},
      }),
    )

    expect(container.querySelector('[data-turn-diff]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry turn diff' })).not.toBeInTheDocument()
  })

  it('expands into the shared unified diff viewer when clicked', async () => {
    const user = userEvent.setup()
    render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [turnMessage('m2', 'turn_7')],
        turnDiffs: { turn_7: TURN_DIFF },
      }),
    )

    await user.click(screen.getByRole('button', { name: 'Turn diff: 1 file changed' }))

    expect(screen.getByRole('button', { name: 'Toggle src/a.ts' })).toBeInTheDocument()
    // parseDiff strips marker characters, so rows render bare content.
    expect(screen.getByText('new')).toBeInTheDocument()
    expect(screen.getByText('old')).toBeInTheDocument()
  })

  it('reports a turn only once its last row nears the viewport', () => {
    const observed: Element[] = []
    let notify: (entries: Partial<IntersectionObserverEntry>[]) => void = () => undefined
    class FakeObserver {
      constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        notify = callback
      }
      observe(node: Element): void {
        observed.push(node)
      }
      unobserve(node: Element): void {
        observed.splice(observed.indexOf(node), 1)
      }
      disconnect(): void {
        observed.length = 0
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    try {
      const onTurnInView = vi.fn()
      render(
        createElement(TranscriptView, {
          sessionId: 'sess_1',
          messages: [
            { ...message('u1'), turnId: 'turn_1' },
            turnMessage('a1', 'turn_1'),
            { ...message('u2'), turnId: 'turn_2' },
            turnMessage('a2', 'turn_2'),
          ],
          onTurnInView,
        }),
      )
      // One watched row per turn: its last one.
      expect(observed.map((node) => (node as HTMLElement).dataset.turnEnd)).toEqual([
        'turn_1',
        'turn_2',
      ])
      expect(onTurnInView).not.toHaveBeenCalled()

      const last = observed[1] as Element
      act(() => notify([{ target: last, isIntersecting: true }]))
      expect(onTurnInView).toHaveBeenCalledTimes(1)
      expect(onTurnInView).toHaveBeenCalledWith('turn_2')
      expect(observed).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('TranscriptView tool bursts', () => {
  function toolMessage(id: string, settled = true): Message {
    return {
      id,
      sessionId: 'sess_1',
      turnId: null,
      role: 'assistant',
      parts: [
        { type: 'tool-call', callId: 'c1', name: 'Read', argsJson: '{"path":"src/a.ts"}' },
        ...(settled
          ? ([
              { type: 'tool-result', callId: 'c1', resultJson: '"ok"', isError: false },
            ] satisfies Message['parts'])
          : []),
      ],
      createdAt: 1,
    }
  }

  it('shows live activity as its steps and folds the exploration once the turn settles', async () => {
    const { rerender } = render(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [toolMessage('m1', false)],
        running: true,
      }),
    )

    const live = document.querySelector('[data-activity="working"]')
    expect(live).toHaveAttribute('aria-label', expect.stringMatching(/Working: Reading src\/a\.ts/))
    expect(screen.getByRole('button', { name: 'Reading src/a.ts' })).toBeInTheDocument()

    rerender(
      createElement(TranscriptView, {
        sessionId: 'sess_1',
        messages: [toolMessage('m1')],
        running: false,
      }),
    )

    // The row holds live for a beat, so a turn that immediately dequeues the
    // next message cannot make it fold and spring open again.
    expect(document.querySelector('[data-activity="working"]')).not.toBeNull()

    const settled = await screen.findByRole('button', { name: 'Explored 1 file' })
    expect(settled).toHaveAttribute('aria-expanded', 'false')
    expect(document.querySelector('[data-activity="working"]')).toBeNull()
  })

  it('keeps a whole stretch of work in one burst, its newest commands on screen', () => {
    const parts: Message['parts'] = []
    for (let i = 0; i < 9; i++) {
      parts.push({ type: 'tool-call', callId: `c${i}`, name: 'Bash', argsJson: '{"command":"ls"}' })
      parts.push({ type: 'tool-result', callId: `c${i}`, resultJson: '"ok"', isError: false })
    }
    const message: Message = {
      id: 'm1',
      sessionId: 'sess_1',
      turnId: null,
      role: 'assistant',
      parts,
      createdAt: 1,
    }
    const { container } = render(
      createElement(TranscriptView, { sessionId: 'sess_1', messages: [message] }),
    )

    expect(container.querySelectorAll('.ari-burst')).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Ran ls' })).toHaveLength(6)
    expect(screen.getByRole('button', { name: '3 earlier steps' })).toBeInTheDocument()
  })
})

describe('TranscriptView notices', () => {
  it('shows a notice in full, and not as a failed turn', () => {
    const noted: Message = {
      id: 'a1',
      sessionId: 'sess_1',
      turnId: 'turn_1',
      role: 'assistant',
      parts: [{ type: 'text', text: '\n\nℹ Always allow now covers every tool in this session.' }],
      createdAt: 1,
    }
    render(createElement(TranscriptView, { sessionId: 'sess_1', messages: [noted] }))

    expect(screen.getByRole('note')).toHaveTextContent(
      'Always allow now covers every tool in this session.',
    )
    expect(screen.queryByRole('button', { name: /Turn failed/ })).not.toBeInTheDocument()
  })
})

describe('TranscriptView failure history', () => {
  it('keeps raw provider errors collapsed until details are requested', async () => {
    const user = userEvent.setup()
    const failed: Message = {
      id: 'a1',
      sessionId: 'sess_1',
      turnId: 'turn_1',
      role: 'assistant',
      parts: [{ type: 'text', text: '\n\n⚠ Error: spawn claude ENOENT' }],
      createdAt: 1,
    }
    render(createElement(TranscriptView, { sessionId: 'sess_1', messages: [failed] }))

    const disclosure = screen.getByRole('button', {
      name: 'Turn failed: Agent could not start',
    })
    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/spawn claude ENOENT/)).not.toBeInTheDocument()

    await user.click(disclosure)
    expect(disclosure).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(/spawn claude ENOENT/)).toBeInTheDocument()
  })
})

describe('TranscriptView progressive mount', () => {
  function stubObserver(): {
    observed: Element[]
    intersect: (node: Element) => void
    restore: () => void
  } {
    const observed: Element[] = []
    let notify: (entries: Partial<IntersectionObserverEntry>[]) => void = () => undefined
    class FakeObserver {
      constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        notify = callback
      }
      observe(node: Element): void {
        observed.push(node)
      }
      unobserve(node: Element): void {
        const at = observed.indexOf(node)
        if (at >= 0) observed.splice(at, 1)
      }
      disconnect(): void {
        observed.length = 0
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    return {
      observed,
      intersect: (node) => act(() => notify([{ target: node, isIntersecting: true }])),
      restore: () => vi.unstubAllGlobals(),
    }
  }

  const history = (count: number): Message[] =>
    Array.from({ length: count }, (_, i) => message(`h${i}`))

  it('mounts only the tail of a long history and the rest as the reader nears it', () => {
    const io = stubObserver()
    try {
      const { container, rerender } = render(
        createElement(TranscriptView, { sessionId: 'sess_1', messages: history(300) }),
      )
      expect(screen.getByText('hello h299')).toBeInTheDocument()
      expect(screen.queryByText('hello h0')).not.toBeInTheDocument()
      const placeholders = container.querySelectorAll('[data-lazy-row]')
      expect(placeholders.length).toBeGreaterThan(150)
      // Every row keeps its place in the flow, mounted or not.
      expect(container.querySelectorAll('[data-index]')).toHaveLength(300)

      const first = io.observed.find(
        (node) =>
          (node as HTMLElement).dataset.lazyRow === placeholders[0]?.getAttribute('data-lazy-row'),
      )
      expect(first).toBeDefined()
      io.intersect(first as Element)
      expect(screen.getByText('hello h0')).toBeInTheDocument()
      expect(first).toContainElement(screen.getByText('hello h0'))

      // A row that arrives live mounts at once.
      rerender(
        createElement(TranscriptView, {
          sessionId: 'sess_1',
          messages: [...history(300), message('live')],
        }),
      )
      expect(screen.getByText('hello live')).toBeInTheDocument()
    } finally {
      io.restore()
    }
  })

  it('leaves older messages arriving above as placeholders, unannounced', () => {
    const io = stubObserver()
    try {
      const all = history(300)
      const view = (messages: Message[], loadingEarlier: boolean) =>
        createElement(TranscriptView, { sessionId: 'sess_1', messages, loadingEarlier })
      const { container, rerender } = render(view(all.slice(260), true))
      expect(container.querySelector('[data-lazy-row]')).toBeNull()
      expect(screen.getByText('Loading earlier messages…')).toBeInTheDocument()
      const shown = screen.getByText('hello h299')

      rerender(view([...all, message('live')], false))
      expect(screen.queryByText('Loading earlier messages…')).not.toBeInTheDocument()
      expect(container.querySelectorAll('[data-lazy-row]')).toHaveLength(260)
      expect(container.querySelectorAll('[data-index]')).toHaveLength(301)
      expect(screen.getByText('hello h299')).toBe(shown)
      const risen = [...container.querySelectorAll('.ari-enter-rise')]
      expect(risen.map((row) => row.textContent)).toEqual([expect.stringContaining('hello live')])
    } finally {
      io.restore()
    }
  })

  it('mounts a short history whole', () => {
    const io = stubObserver()
    try {
      const { container } = render(
        createElement(TranscriptView, { sessionId: 'sess_1', messages: history(20) }),
      )
      expect(container.querySelector('[data-lazy-row]')).toBeNull()
    } finally {
      io.restore()
    }
  })
})
