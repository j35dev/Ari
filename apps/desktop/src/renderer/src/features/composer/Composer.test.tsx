import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from './Composer'
import { FILE_MIME, FILE_SCOPE_MIME } from './drag-file'
import * as dragFiles from './drag-file'
import {
  createSessionClient,
  SessionClientProvider,
  type SessionClient,
} from '../session/session-client'
import { PASTE_FILE_MIN_BYTES } from './paste-as-file'
import { applyAppearance } from '../../lib/appearance'
import { defaultSettings } from '@ari/contracts/settings'
import { dropDraftIntentMemory, RECOVERY_STORAGE_KEY } from './draft-recovery-store'
import { dropDraftTextMemory } from './use-drafts'
import { ARI_SLASH_COMMANDS, type SlashCommand } from '@ari/contracts/slash-commands'

beforeEach(() => {
  dropDraftIntentMemory()
  dropDraftTextMemory()
})

const rpcMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  subscribe: vi.fn(() => () => undefined),
  useSpeech: vi.fn(() => ({ status: { ready: false } })),
}))

vi.mock('../../lib/rpc', () => ({ rpc: rpcMocks }))
vi.mock('../speech/useSpeech', () => ({ useSpeech: rpcMocks.useSpeech }))

describe('Composer', () => {
  it('sends trimmed text on click and clears the field', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    await user.type(screen.getByLabelText('Message'), '  fix the bug  ')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('fix the bug', [])
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('sends on Enter and inserts newline on Shift+Enter', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'line one{Shift>}{Enter}{/Shift}line two')
    expect(onSend).not.toHaveBeenCalled()
    await user.type(input, '{Enter}')
    expect(onSend).toHaveBeenCalledOnce()
  })

  it('recalls sent prompts with the arrows from an empty field and returns to it', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} history={['first prompt', 'second prompt']} />)
    const input = screen.getByLabelText('Message')
    await user.click(input)
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('second prompt')
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('first prompt')
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('first prompt')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(input).toHaveValue('')
  })

  it('leaves the arrows alone once the user is writing or has edited a recalled prompt', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} history={['first prompt', 'second prompt']} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'my draft')
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('my draft')

    await user.clear(input)
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('second prompt')
    await user.type(input, ' again')
    await user.keyboard('{ArrowUp}{ArrowDown}')
    expect(input).toHaveValue('second prompt again')
  })

  it('does not send empty or whitespace-only messages', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    await user.type(screen.getByLabelText('Message'), '   ')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).not.toHaveBeenCalled()
  })

  it('shows a stop button while running and calls onStop', async () => {
    const user = userEvent.setup()
    const onStop = vi.fn()
    render(<Composer onSend={vi.fn()} onStop={onStop} running />)
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    expect(onStop).toHaveBeenCalledOnce()
  })

  it('stops a running turn on Esc, and only a running one', async () => {
    const user = userEvent.setup()
    const onStop = vi.fn()
    const { rerender } = render(<Composer onSend={vi.fn()} onStop={onStop} running={false} />)
    const input = screen.getByLabelText('Message')
    await user.click(input)
    await user.keyboard('{Escape}')
    expect(onStop).not.toHaveBeenCalled()
    rerender(<Composer onSend={vi.fn()} onStop={onStop} running />)
    await user.keyboard('{Shift>}{Escape}{/Shift}')
    expect(onStop).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onStop).toHaveBeenCalledOnce()
  })

  it('lets an open slash popup take Esc before the turn does', async () => {
    const user = userEvent.setup()
    const onStop = vi.fn()
    render(
      <Composer
        onSend={vi.fn()}
        onStop={onStop}
        running
        commands={[
          {
            name: 'compact',
            description: 'Free up context',
            argumentHint: null,
            source: 'builtin',
            run: 'prompt-text',
          },
        ]}
      />,
    )
    const input = screen.getByLabelText('Message')
    await user.type(input, '/co')
    expect(screen.getByRole('listbox', { name: 'Slash commands' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Slash commands' })).toBeNull()
    expect(onStop).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onStop).toHaveBeenCalledOnce()
  })

  it('drops the queued tab the moment its message leaves the queue', () => {
    const onRemoveQueued = vi.fn()
    const { rerender } = render(
      <Composer
        onSend={vi.fn()}
        running
        queued={[{ text: 'Release after merging', attachments: [] }]}
        onRemoveQueued={onRemoveQueued}
      />,
    )
    expect(screen.getByRole('list', { name: 'Queued messages' })).toBeInTheDocument()
    // The engine dequeued it into a turn: no exit animation may keep a stale,
    // removable copy on screen.
    rerender(<Composer onSend={vi.fn()} running queued={[]} onRemoveQueued={onRemoveQueued} />)
    expect(screen.queryByRole('list', { name: 'Queued messages' })).not.toBeInTheDocument()
    expect(screen.queryByText('Release after merging')).not.toBeInTheDocument()
  })

  it('shows exactly one glyph on the round button through quick start/stop flips', () => {
    const { rerender } = render(<Composer onSend={vi.fn()} onStop={vi.fn()} running={false} />)
    const shown = () => {
      const button = screen.getByRole('button', { name: /^(Send|Stop)$/ })
      return [...button.querySelectorAll('[data-glyph]')]
        .filter((glyph) => glyph.classList.contains('opacity-100'))
        .map((glyph) => glyph.getAttribute('data-glyph'))
    }
    expect(shown()).toEqual(['send'])
    for (const running of [true, false, true, true, false, true]) {
      rerender(<Composer onSend={vi.fn()} onStop={vi.fn()} running={running} />)
      expect(shown()).toEqual([running ? 'stop' : 'send'])
    }
  })

  it('announces queued messages behind the active turn', () => {
    render(
      <Composer
        onSend={vi.fn()}
        running
        queued={[
          { text: 'a', attachments: [] },
          { text: 'b', attachments: [] },
        ]}
      />,
    )
    expect(screen.getByText(/2 queued messages/)).toBeInTheDocument()
  })

  it('identifies coordination input and keeps it out of user prompt editing', () => {
    render(
      <Composer
        onSend={vi.fn()}
        running
        queued={[
          {
            text: 'API contract changed',
            attachments: [],
            origin: { kind: 'session', sessionId: 'worker-1' },
            senderLabel: 'API worker',
          },
        ]}
        onSteerQueued={vi.fn()}
        onRemoveQueued={vi.fn()}
        onEditQueued={vi.fn()}
      />,
    )
    expect(screen.getByText('API worker')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Edit queued message/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Steer queued message/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Remove queued message/ })).toBeNull()
  })

  it('describes an idle held queue without claiming a turn is running', () => {
    render(<Composer onSend={vi.fn()} queued={[{ text: 'Follow-up', attachments: [] }]} />)
    expect(screen.getByText(/waiting to start/)).toBeInTheDocument()
    expect(screen.queryByText(/current turn/)).toBeNull()
  })

  it('steers and removes individual queued messages', async () => {
    const user = userEvent.setup()
    const onSteerQueued = vi.fn()
    const onRemoveQueued = vi.fn()
    render(
      <Composer
        onSend={vi.fn()}
        running
        queued={[{ text: 'focus on the parser', attachments: [] }]}
        onSteerQueued={onSteerQueued}
        onRemoveQueued={onRemoveQueued}
      />,
    )

    await user.click(screen.getByRole('button', { name: /steer queued message 1/i }))
    expect(onSteerQueued).toHaveBeenCalledWith({ text: 'focus on the parser', attachments: [] })

    await user.click(screen.getByRole('button', { name: /remove queued message 1/i }))
    expect(onRemoveQueued).toHaveBeenCalledWith({ text: 'focus on the parser', attachments: [] })
  })

  it('steers a queued message carrying images, but offers no edit for it', async () => {
    const user = userEvent.setup()
    const onSteerQueued = vi.fn()
    const attachment = { id: 'att_1', name: 'a.png', mimeType: 'image/png', size: 4 }
    render(
      <Composer
        onSend={vi.fn()}
        running
        queued={[
          {
            text: 'see this',
            attachments: [attachment],
          },
        ]}
        onSteerQueued={onSteerQueued}
        onRemoveQueued={vi.fn()}
        onEditQueued={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: /steer queued message 1/i }))
    expect(onSteerQueued).toHaveBeenCalledWith({ text: 'see this', attachments: [attachment] })
    expect(screen.queryByRole('button', { name: /edit queued message/i })).toBeNull()
    expect(screen.getByRole('button', { name: /remove queued message 1/i })).toBeInTheDocument()
  })

  it('edits a queued message by handing it back through onEditQueued', async () => {
    const user = userEvent.setup()
    const onEditQueued = vi.fn()
    render(
      <Composer
        onSend={vi.fn()}
        running
        queued={[{ text: 'focus on the parser', attachments: [] }]}
        onEditQueued={onEditQueued}
      />,
    )

    await user.click(screen.getByRole('button', { name: /edit queued message 1/i }))
    expect(onEditQueued).toHaveBeenCalledWith({ text: 'focus on the parser', attachments: [] })
  })

  it('edits the newest queued text message with Alt+Up from the start of the field', async () => {
    const user = userEvent.setup()
    const onEditQueued = vi.fn()
    render(
      <Composer
        onSend={vi.fn()}
        running
        queued={[
          { text: 'older text', attachments: [] },
          {
            text: 'see this',
            attachments: [{ id: 'att_1', name: 'a.png', mimeType: 'image/png', size: 4 }],
          },
        ]}
        onEditQueued={onEditQueued}
      />,
    )
    const input = screen.getByLabelText('Message')
    await user.click(input)
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(onEditQueued).toHaveBeenCalledWith({ text: 'older text', attachments: [] })
  })

  it('leaves Alt+Up alone when the caret is not at the start of the field', async () => {
    const user = userEvent.setup()
    const onEditQueued = vi.fn()
    render(
      <Composer
        onSend={vi.fn()}
        running
        queued={[{ text: 'a', attachments: [] }]}
        onEditQueued={onEditQueued}
      />,
    )
    const input = screen.getByLabelText('Message')
    await user.type(input, 'draft')
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(onEditQueued).not.toHaveBeenCalled()
  })

  it('leaves Alt+Up alone when the queue is empty or edit is not wired', async () => {
    const user = userEvent.setup()
    const onEditQueued = vi.fn()
    const { rerender } = render(<Composer onSend={vi.fn()} running onEditQueued={onEditQueued} />)
    const input = screen.getByLabelText('Message')
    await user.click(input)
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(onEditQueued).not.toHaveBeenCalled()

    rerender(<Composer onSend={vi.fn()} running queued={[{ text: 'a', attachments: [] }]} />)
    await user.click(screen.getByLabelText('Message'))
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(screen.queryByRole('button', { name: /edit queued message/i })).toBeNull()
  })

  it('sits extra chrome on the top of the plate', () => {
    render(<Composer onSend={vi.fn()} above={<div>2 children</div>} />)
    expect(screen.getByText('2 children')).toBeInTheDocument()
  })

  it('keeps stash and send as the trailing actions in the foot', () => {
    render(<Composer onSend={vi.fn()} leading={<span>agent</span>} />)
    const stash = screen.getByRole('button', { name: /prompt stash/i })
    const send = screen.getByRole('button', { name: 'Send' })
    expect(stash.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('re-measures its height only when typing could shrink or overflow it', () => {
    render(<Composer onSend={vi.fn()} />)
    const field = screen.getByLabelText('Message')
    // 62px is the field's floor: about two lines of draft.
    let contentHeight = 62
    Object.defineProperty(field, 'scrollHeight', { configurable: true, get: () => contentHeight })
    Object.defineProperty(field, 'clientHeight', { configurable: true, get: () => 62 })
    fireEvent.change(field, { target: { value: 'a' } })
    // A marker the old collapse-and-remeasure would overwrite.
    field.style.height = '63px'

    // Still fits: no collapse to `auto`, no write at all.
    fireEvent.change(field, { target: { value: 'ab' } })
    expect(field.style.height).toBe('63px')

    // Wrapped onto a new line: grows to the content.
    contentHeight = 84
    fireEvent.change(field, { target: { value: 'abc' } })
    expect(field.style.height).toBe('84px')

    // Deleting may shrink it: measured from scratch.
    contentHeight = 62
    fireEvent.change(field, { target: { value: 'ab' } })
    expect(field.style.height).toBe('62px')
  })

  it('reflows an existing draft in both directions after changing text size', async () => {
    const { unmount } = render(<Composer onSend={vi.fn()} />)
    const field = screen.getByLabelText('Message')
    let contentHeight = 84
    Object.defineProperty(field, 'scrollHeight', { configurable: true, get: () => contentHeight })
    Object.defineProperty(field, 'clientHeight', { configurable: true, get: () => 62 })
    fireEvent.change(field, { target: { value: 'keep this draft' } })
    try {
      contentHeight = 106
      applyAppearance({ ...defaultSettings.appearance, fontSize: 18 })
      await waitFor(() => expect(field.style.height).toBe('106px'))
      contentHeight = 62
      applyAppearance(defaultSettings.appearance)
      await waitFor(() => expect(field.style.height).toBe('62px'))
      expect(field).toHaveValue('keep this draft')
    } finally {
      unmount()
      applyAppearance(defaultSettings.appearance)
    }
  })
})

describe('Composer resting state', () => {
  /** The plate advertises its compact rest state on the shell element. */
  const isResting = (container: HTMLElement): boolean =>
    container.querySelector('[data-resting]') !== null

  /**
   * Renders the composer beside an outside control so focus can genuinely
   * leave the plate the way it does when the user goes back to the transcript.
   */
  function renderWithOutsideControl(props: ComponentProps<typeof Composer>) {
    const view = render(
      <div>
        <button type="button">transcript</button>
        <Composer {...props} />
      </div>,
    )
    return { ...view, leave: screen.getByRole('button', { name: 'transcript' }) }
  }

  it('rests to a single row while a turn runs and the plate loses focus', async () => {
    const user = userEvent.setup()
    const { container, leave } = renderWithOutsideControl({ onSend: vi.fn(), running: true })

    await user.click(leave)
    expect(isResting(container)).toBe(true)

    await user.click(screen.getByLabelText('Message'))
    expect(isResting(container)).toBe(false)
  })

  it('keeps resting after the turn completes instead of springing back open', async () => {
    // The plate folding open the moment an agent finishes is the jumpiness the
    // resting state exists to remove — and it is when the user is reading the
    // result, not typing.
    const user = userEvent.setup()
    const { container, leave, rerender } = renderWithOutsideControl({
      onSend: vi.fn(),
      running: true,
    })

    await user.click(leave)
    expect(isResting(container)).toBe(true)

    rerender(
      <div>
        <button type="button">transcript</button>
        <Composer onSend={vi.fn()} running={false} />
      </div>,
    )
    expect(isResting(container)).toBe(true)
  })

  it('rests an untouched empty plate, so an idle session stays clean', () => {
    const { container } = render(<Composer onSend={vi.fn()} />)
    expect(isResting(container)).toBe(true)
  })

  it('reopens when the plate itself is clicked, not only the field', async () => {
    const user = userEvent.setup()
    const { container, leave } = renderWithOutsideControl({ onSend: vi.fn(), running: true })

    await user.click(leave)
    expect(isResting(container)).toBe(true)

    // The plate's own padding, not the textarea: the resting bar is mostly
    // padding, so a click anywhere on it has to count as "I want to type".
    const shell = container.querySelector('.ari-composer-shell') as HTMLElement
    await user.click(shell)
    expect(isResting(container)).toBe(false)
  })

  it('never rests over a parked draft, so typed text is never hidden', async () => {
    const user = userEvent.setup()
    const { container, leave } = renderWithOutsideControl({ onSend: vi.fn(), running: true })

    await user.type(screen.getByLabelText('Message'), 'hold this thought')
    await user.click(leave)

    expect(isResting(container)).toBe(false)
    expect(screen.getByLabelText('Message')).toHaveValue('hold this thought')
  })

  it('never rests over staged images', async () => {
    const user = userEvent.setup()
    const { container, leave } = renderWithOutsideControl({ onSend: vi.fn(), running: true })
    const image = new File(['x'], 'shot.png', { type: 'image/png' })

    fireEvent.paste(screen.getByLabelText('Message'), {
      clipboardData: { files: [image], length: 1 },
    })
    await user.click(leave)

    expect(isResting(container)).toBe(false)
  })

  it('does not fold while focus stays inside the plate', async () => {
    // The model / effort / permission chips are real buttons in the foot.
    // Blur-of-the-textarea would fold the plate out from under the picker.
    const user = userEvent.setup()
    const { container } = render(
      <Composer onSend={vi.fn()} running leading={<button type="button">pick model</button>} />,
    )

    await user.click(screen.getByRole('button', { name: 'pick model' }))
    expect(isResting(container)).toBe(false)
  })

  it('keeps Stop reachable while resting', async () => {
    const user = userEvent.setup()
    const onStop = vi.fn()
    const { container, leave } = renderWithOutsideControl({
      onSend: vi.fn(),
      onStop,
      running: true,
    })
    await user.click(leave)
    expect(isResting(container)).toBe(true)

    // Stop lives in the overlaid foot, so the resting plate still offers the
    // one action a live turn needs. Clicking it focuses a control inside the
    // plate and expands it again — in the app that is the correct end state
    // too, since stopping clears `running`.
    const stop = screen.getByRole('button', { name: 'Stop' })
    expect(stop).toBeVisible()
    await user.click(stop)

    expect(onStop).toHaveBeenCalledOnce()
  })

  it('never rests under docked attention UI', () => {
    const { container } = render(
      <Composer onSend={vi.fn()} running attentionRequired above={<div>Approve this?</div>} />,
    )
    expect(isResting(container)).toBe(false)
  })

  it('still rests under a child-session rail, which is only a peek strip', () => {
    const { container } = render(
      <Composer onSend={vi.fn()} running above={<div>2 children</div>} />,
    )
    expect(isResting(container)).toBe(true)
  })

  it('opens to the full two-row layout: pickers and stash beside the field', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <Composer onSend={vi.fn()} leading={<button type="button">pick model</button>} />,
    )
    const pickers = screen.getByRole('button', { name: 'pick model' }).parentElement
    const stash = screen.getByRole('button', { name: /prompt stash/i }).parentElement
    // At rest only the field, the microphone and send are on show.
    expect(isResting(container)).toBe(true)
    expect(pickers).toHaveClass('hidden')
    expect(stash).toHaveClass('hidden')
    expect(screen.getByRole('button', { name: 'Send' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Dictate a message' })).toBeVisible()

    await user.click(screen.getByLabelText('Message'))
    expect(isResting(container)).toBe(false)
    expect(pickers).not.toHaveClass('hidden')
    expect(stash).not.toHaveClass('hidden')
  })

  it('says a running send will queue rather than promising a send', () => {
    render(<Composer onSend={vi.fn()} running />)
    expect(screen.getByLabelText('Message')).toHaveAttribute('placeholder', 'Message will queue…')
  })

  it('queues a draft from the button while a turn is running and still stops', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    const onStop = vi.fn()
    render(<Composer onSend={onSend} onStop={onStop} running />)
    await user.type(screen.getByLabelText('Message'), 'do this next')
    await user.click(screen.getByRole('button', { name: 'Queue message' }))
    expect(onSend).toHaveBeenCalledWith('do this next', [])
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    expect(onStop).toHaveBeenCalledOnce()
  })
})

describe('Composer prompt stash', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('Mod+S stashes the draft, clears the field, and the menu restores it', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'remember this prompt')
    expect(input).toHaveValue('remember this prompt')

    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    await waitFor(() => expect(input).toHaveValue(''))

    await user.click(screen.getByRole('button', { name: /prompt stash/i }))
    await user.click(screen.getByRole('menuitem', { name: /remember this prompt/ }))

    await waitFor(() =>
      expect(screen.getByLabelText('Message')).toHaveValue('remember this prompt'),
    )
  })

  it('stash entries persist for a fresh composer mount', async () => {
    const user = userEvent.setup()
    const first = render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'persistent idea')
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    first.unmount()

    render(<Composer onSend={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /prompt stash/i }))
    expect(screen.getByText('persistent idea')).toBeInTheDocument()
  })

  it('entries can be removed from the stash menu', async () => {
    localStorage.setItem(
      'ari.prompt-stash',
      JSON.stringify([{ text: 'doomed draft', savedAt: Date.now() }]),
    )
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: /prompt stash/i }))
    await user.click(screen.getByRole('button', { name: 'Remove from stash' }))

    expect(screen.queryByText('doomed draft')).not.toBeInTheDocument()
    expect(localStorage.getItem('ari.prompt-stash')).toBe('[]')
  })
})

describe('Composer draft seeding', () => {
  it('ignores seeds for another session and accepts its own nonce independently', async () => {
    localStorage.clear()
    const onSend = vi.fn()
    const { rerender } = render(
      <Composer
        onSend={onSend}
        sessionId="s1"
        seed={{ sessionId: 's1', text: 'first', nonce: 1 }}
      />,
    )
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('first'))
    rerender(
      <Composer
        onSend={onSend}
        sessionId="s2"
        seed={{ sessionId: 's1', text: 'late first', nonce: 2 }}
      />,
    )
    expect(screen.getByLabelText('Message')).toHaveValue('')
    rerender(
      <Composer
        onSend={onSend}
        sessionId="s2"
        seed={{ sessionId: 's2', text: 'second', nonce: 1 }}
      />,
    )
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('second'))
  })

  it('keeps a complete draft when the send handler refuses a duplicate attempt', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn(() => false)
    render(<Composer onSend={onSend} />)
    const input = screen.getByLabelText('Message')
    fireEvent.paste(input, {
      clipboardData: { files: [new File(['image'], 'shot.png', { type: 'image/png' })] },
    })
    await user.type(input, 'keep everything{Enter}')
    expect(input).toHaveValue('keep everything')
    expect(screen.getByAltText('shot.png')).toBeInTheDocument()
  })

  it('does not take focus when automatically recovering into an empty draft', async () => {
    const onSend = vi.fn()
    const { rerender } = render(<Composer onSend={onSend} />)
    const stash = screen.getByRole('button', { name: /prompt stash/i })
    act(() => stash.focus())
    rerender(<Composer onSend={onSend} seed={{ text: 'unsent', nonce: 1, focus: false }} />)
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('unsent'))
    expect(stash).toHaveFocus()
  })

  it('replaces the draft, focuses the field, and sends the edited text', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    const { rerender } = render(<Composer onSend={onSend} />)
    await user.type(screen.getByLabelText('Message'), 'draft in progress')
    rerender(<Composer onSend={onSend} seed={{ text: 'first attempt, corrected:', nonce: 1 }} />)

    const input = screen.getByLabelText('Message')
    await waitFor(() => expect(input).toHaveValue('first attempt, corrected:'))
    await waitFor(() => expect(input).toHaveFocus())
    await user.type(input, ' with the fix{Enter}')
    expect(onSend).toHaveBeenCalledWith('first attempt, corrected: with the fix', [])
  })

  it('applies a new nonce over both user edits and earlier seeds', async () => {
    const { rerender } = render(<Composer onSend={vi.fn()} seed={{ text: 'one', nonce: 1 }} />)
    const input = screen.getByLabelText('Message')
    await waitFor(() => expect(input).toHaveValue('one'))
    rerender(<Composer onSend={vi.fn()} seed={{ text: 'two', nonce: 2 }} />)
    await waitFor(() => expect(input).toHaveValue('two'))
  })

  it('ignores a repeated nonce so typing is never clobbered', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<Composer onSend={vi.fn()} seed={{ text: 'seed', nonce: 7 }} />)
    const input = screen.getByLabelText('Message')
    await waitFor(() => expect(input).toHaveValue('seed'))
    await user.clear(input)
    await user.type(input, 'my own words')
    rerender(<Composer onSend={vi.fn()} seed={{ text: 'seed', nonce: 7 }} />)
    expect(input).toHaveValue('my own words')
  })

  it('inserts a seed at the caret and keeps the rest of the draft', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText<HTMLTextAreaElement>('Message')
    await user.type(input, 'hello world')
    input.setSelectionRange(6, 6)
    rerender(<Composer onSend={vi.fn()} seed={{ text: '> quoted\n', nonce: 1, mode: 'insert' }} />)
    await waitFor(() => expect(input).toHaveValue('hello > quoted\nworld'))
    expect(input).toHaveFocus()
    expect(input.selectionStart).toBe('hello > quoted\n'.length)
  })

  it('shows a quote reply as a card and sends it over the typed message', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    const onClear = vi.fn()
    render(
      <Composer
        onSend={onSend}
        reply={{ quote: '> Hi! What would\n> you like?', label: 'Claude', onClear }}
      />,
    )
    expect(screen.getByText('Replying to Claude')).toBeInTheDocument()
    // The card shows the quoted words, not the markdown marks.
    expect(screen.getByText(/Hi! What would/)).toHaveTextContent('Hi! What would you like?')
    const input = screen.getByLabelText<HTMLTextAreaElement>('Message')
    expect(input).toHaveValue('')
    await waitFor(() => expect(input).toHaveFocus())

    await user.type(input, 'Fix the tabs{Enter}')
    expect(onSend).toHaveBeenCalledWith('> Hi! What would\n> you like?\n\nFix the tabs', [])
    expect(onClear).toHaveBeenCalledOnce()
  })

  it('drops a quote reply from its cancel button', async () => {
    const user = userEvent.setup()
    const onClear = vi.fn()
    render(<Composer onSend={vi.fn()} reply={{ quote: '> hi', label: 'Codex', onClear }} />)
    await user.click(screen.getByRole('button', { name: 'Cancel reply' }))
    expect(onClear).toHaveBeenCalledOnce()
  })
})

describe('Composer image attachments', () => {
  function imageFile(name: string): File {
    return new File([new Uint8Array(8)], name, { type: 'image/png' })
  }

  /** Minimal FileList stand-in, as paste/drop handlers receive. */
  function fakeFileList(files: File[]): FileList {
    return Object.assign([...files], {
      item: (index: number) => files[index] ?? null,
    })
  }

  function pasteImages(input: HTMLElement, files: File[]): void {
    fireEvent.paste(input, { clipboardData: { files: fakeFileList(files) } })
  }

  it('renders the attachment strip after pasting images', () => {
    render(<Composer onSend={vi.fn()} />)
    pasteImages(screen.getByLabelText('Message'), [imageFile('shot.png')])

    const strip = screen.getByRole('list', { name: 'Attached images' })
    expect(strip).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'shot.png' })).toBeInTheDocument()
  })

  it('ignores non-image paste payloads', () => {
    render(<Composer onSend={vi.fn()} />)
    pasteImages(screen.getByLabelText('Message'), [
      new File(['hello'], 'notes.txt', { type: 'text/plain' }),
    ])

    expect(screen.queryByRole('list', { name: 'Attached images' })).not.toBeInTheDocument()
  })

  it('removes a chip via its remove button', () => {
    render(<Composer onSend={vi.fn()} />)
    pasteImages(screen.getByLabelText('Message'), [imageFile('a.png'), imageFile('b.png')])
    expect(screen.getAllByRole('listitem')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Remove a.png' }))

    expect(screen.getByRole('img', { name: 'b.png' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'a.png' })).not.toBeInTheDocument()
  })

  it('clears pending images when the message is sent', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    const input = screen.getByLabelText('Message')
    pasteImages(input, [imageFile('shot.png')])
    await user.type(input, 'look at this{Enter}')

    expect(onSend).toHaveBeenCalledOnce()
    const [sentText, sentFiles] = onSend.mock.calls[0] as [string, File[]]
    expect(sentText).toBe('look at this')
    expect(sentFiles.map((f) => f.name)).toEqual(['shot.png'])
    expect(screen.queryByRole('list', { name: 'Attached images' })).not.toBeInTheDocument()
  })

  it('sends images with empty text', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    const input = screen.getByLabelText('Message')
    pasteImages(input, [imageFile('shot.png')])
    await user.type(input, '{Enter}')

    expect(onSend).toHaveBeenCalledOnce()
    const [sentText, sentFiles] = onSend.mock.calls[0] as [string, File[]]
    expect(sentText).toBe('')
    expect(sentFiles.map((f) => f.name)).toEqual(['shot.png'])
  })
})

describe('Composer large paste', () => {
  beforeEach(() => {
    // Drafts persist per session and flush on unmount; a prior paste must not
    // come back as this test's starting text.
    localStorage.clear()
    rpcMocks.invoke.mockReset()
    rpcMocks.invoke.mockResolvedValue({ bytesWritten: 1 })
  })

  function pasteText(input: HTMLElement, text: string, init: ClipboardEventInit = {}): boolean {
    return fireEvent.paste(input, {
      ...init,
      clipboardData: {
        files: [],
        getData: (type: string) => (type === 'text/plain' ? text : ''),
      },
    })
  }

  function pendingWrite() {
    let resolve!: () => void
    let reject!: (error: Error) => void
    rpcMocks.invoke.mockReturnValueOnce(
      new Promise<void>((done, fail) => {
        resolve = done
        reject = fail
      }),
    )
    return { resolve, reject }
  }

  it.each(['resolve', 'reject'] as const)(
    'keeps edits made over a selected range while the paste write will %s',
    async (outcome) => {
      const user = userEvent.setup()
      const write = pendingWrite()
      render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
      const input = screen.getByLabelText<HTMLTextAreaElement>('Message')
      fireEvent.change(input, { target: { value: 'before selected after' } })
      act(() => input.focus())
      input.setSelectionRange(7, 15)
      const pasted = 'x'.repeat(PASTE_FILE_MIN_BYTES)
      pasteText(input, pasted)
      await user.keyboard(' new thought')

      await act(async () => {
        if (outcome === 'resolve') write.resolve()
        else write.reject(new Error('disk full'))
      })

      expect(input).toHaveValue(`before ${pasted} new thought after`)
    },
  )

  it('compacts an untouched paste at the original selection and preserves a moved caret', async () => {
    const write = pendingWrite()
    render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
    const input = screen.getByLabelText<HTMLTextAreaElement>('Message')
    fireEvent.change(input, { target: { value: 'before selected after' } })
    input.setSelectionRange(7, 15)
    const pasted = 'x'.repeat(PASTE_FILE_MIN_BYTES)
    pasteText(input, pasted)
    expect(input).toHaveValue(`before ${pasted} after`)
    expect(input.selectionStart).toBe(7 + pasted.length)
    input.setSelectionRange(2, 5)

    await act(async () => write.resolve())

    const params = rpcMocks.invoke.mock.calls[0]?.[1] as { path: string }
    expect(input).toHaveValue(`before @${params.path}  after`)
    expect(input.selectionStart).toBe(2)
    expect(input.selectionEnd).toBe(5)
  })

  it('does not refocus the editor when a paste write finishes', async () => {
    const write = pendingWrite()
    render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
    pasteText(screen.getByLabelText('Message'), 'x'.repeat(PASTE_FILE_MIN_BYTES))
    const stash = screen.getByRole('button', { name: /prompt stash/i })
    act(() => stash.focus())

    await act(async () => write.resolve())

    expect(stash).toHaveFocus()
  })

  it.each(['resolve', 'reject'] as const)(
    'sends the complete paste before the write will %s and keeps the next draft',
    async (outcome) => {
      const write = pendingWrite()
      const onSend = vi.fn()
      render(<Composer onSend={onSend} sessionId="sess_1" />)
      const input = screen.getByLabelText('Message')
      fireEvent.change(input, { target: { value: 'context ' } })
      const textarea = input as HTMLTextAreaElement
      textarea.setSelectionRange(8, 8)
      const pasted = 'x'.repeat(PASTE_FILE_MIN_BYTES)
      pasteText(input, pasted)
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.change(input, { target: { value: 'next draft' } })

      await act(async () => {
        if (outcome === 'resolve') write.resolve()
        else write.reject(new Error('disk full'))
      })

      expect(onSend).toHaveBeenCalledExactlyOnceWith(`context ${pasted}`, [])
      expect(input).toHaveValue('next draft')
    },
  )

  it('keeps a pending paste in the persisted draft when unmounted before a failed write', async () => {
    const write = pendingWrite()
    const first = render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
    const pasted = 'x'.repeat(PASTE_FILE_MIN_BYTES)
    pasteText(screen.getByLabelText('Message'), pasted)
    first.unmount()

    await act(async () => write.reject(new Error('disk full')))

    render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
    expect(screen.getByLabelText('Message')).toHaveValue(pasted)
  })

  it('does not apply a completed paste to a different session', async () => {
    const write = pendingWrite()
    const onSend = vi.fn()
    const { rerender, unmount } = render(<Composer onSend={onSend} sessionId="sess_1" />)
    const pasted = 'x'.repeat(PASTE_FILE_MIN_BYTES)
    pasteText(screen.getByLabelText('Message'), pasted)
    // Identical text in another session still belongs to that session.
    localStorage.setItem('ari.drafts', JSON.stringify({ sess_2: pasted }))
    rerender(<Composer onSend={onSend} sessionId="sess_2" />)

    await act(async () => write.resolve())

    expect(screen.getByLabelText('Message')).toHaveValue(pasted)
    unmount()
    render(<Composer onSend={onSend} sessionId="sess_1" />)
    expect(screen.getByLabelText('Message')).toHaveValue(pasted)
  })

  it('leaves a short paste for the field to insert', () => {
    render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
    const input = screen.getByLabelText('Message')
    const allowed = pasteText(input, 'hello')
    expect(allowed).toBe(true)
    expect(rpcMocks.invoke).not.toHaveBeenCalled()
    expect(input).toHaveValue('')
  })

  it('writes a 32 KiB paste to .ari/pastes and inserts a mention', async () => {
    render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
    const input = screen.getByLabelText('Message')
    const pasted = 'a'.repeat(PASTE_FILE_MIN_BYTES)
    const allowed = pasteText(input, pasted)
    expect(allowed).toBe(false)
    await waitFor(() => expect(rpcMocks.invoke).toHaveBeenCalledOnce())
    const [method, params] = rpcMocks.invoke.mock.calls[0] as [
      string,
      { sessionId: string; path: string; content: string },
    ]
    expect(method).toBe('fs.writeTextFile')
    expect(params.sessionId).toBe('sess_1')
    expect(params.path).toMatch(/^\.ari\/pastes\/.+\.txt$/)
    expect(params.content).toBe(pasted)
    await waitFor(() => expect(input).toHaveValue(`@${params.path} `))
  })

  it('keeps Ctrl+Shift and Meta+Shift pastes inline', () => {
    render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
    const input = screen.getByLabelText('Message')
    const pasted = 'a'.repeat(PASTE_FILE_MIN_BYTES)
    // Paste events omit modifier keys, so the shortcut is observed on keydown.
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true, shiftKey: true })
    expect(pasteText(input, pasted)).toBe(true)
    fireEvent.keyUp(window, { key: 'v', ctrlKey: false, shiftKey: false })
    fireEvent.keyDown(window, { key: 'v', metaKey: true, shiftKey: true })
    expect(pasteText(input, pasted)).toBe(true)
    fireEvent.keyUp(window, { key: 'v', metaKey: false, shiftKey: false })
    expect(rpcMocks.invoke).not.toHaveBeenCalled()
  })

  it('inserts the text inline when the write fails', async () => {
    rpcMocks.invoke.mockReset()
    rpcMocks.invoke.mockRejectedValue(new Error('disk full'))
    render(<Composer onSend={vi.fn()} sessionId="sess_1" />)
    const input = screen.getByLabelText('Message')
    const pasted = 'b'.repeat(PASTE_FILE_MIN_BYTES)
    pasteText(input, pasted)
    await waitFor(() => expect(input).toHaveValue(pasted))
    expect(rpcMocks.invoke).toHaveBeenCalledOnce()
  })

  it('inserts inline when the composer has no session to write into', () => {
    render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    const pasted = 'c'.repeat(PASTE_FILE_MIN_BYTES)
    pasteText(input, pasted)
    expect(rpcMocks.invoke).not.toHaveBeenCalled()
    expect(input).toHaveValue(pasted)
  })
})

describe('Composer owning machine input', () => {
  const scope = { kind: 'remote' as const, machineId: 'host-a', sessionId: 'sess_wire' }
  const viewKey = JSON.stringify(['host-a', 'sess_wire'])
  let client: SessionClient
  const hostInvoke = vi.fn<(method: string, params?: unknown) => Promise<unknown>>()
  beforeEach(() => {
    localStorage.clear()
    rpcMocks.invoke.mockReset()
    rpcMocks.useSpeech.mockClear()
    hostInvoke.mockReset()
    hostInvoke.mockResolvedValue({ bytesWritten: 32768, path: '.ari/pastes/host-issued.txt' })
    client = {
      ...createSessionClient({ kind: 'local', sessionId: 'sess_wire' }),
      scope,
      viewKey,
      invoke: hostInvoke as SessionClient['invoke'],
    }
  })
  const paste = (input: HTMLElement, text: string) =>
    fireEvent.paste(input, {
      clipboardData: { files: [], getData: (type: string) => (type === 'text/plain' ? text : '') },
    })
  it('writes long text through the owning client with its wire ID and uses the host-issued path', async () => {
    render(
      <SessionClientProvider client={client}>
        <Composer sessionId={viewKey} onSend={vi.fn()} />
      </SessionClientProvider>,
    )
    const input = screen.getByRole('textbox', { name: 'Message' })
    const text = 'a'.repeat(PASTE_FILE_MIN_BYTES)
    paste(input, text)
    expect(client.invoke).toHaveBeenCalledWith(
      'fs.writeTextFile',
      expect.objectContaining({ sessionId: 'sess_wire', content: text }),
    )
    await waitFor(() => expect(input).toHaveValue('@.ari/pastes/host-issued.txt '))
    expect(rpcMocks.invoke.mock.calls.some(([method]) => method === 'fs.writeTextFile')).toBe(false)
    expect(rpcMocks.useSpeech).not.toHaveBeenCalled()
  })
  it('retains long text after an unknown host paste outcome and never falls back or retries', async () => {
    hostInvoke.mockRejectedValue(new Error('Acknowledgement lost'))
    const view = render(
      <SessionClientProvider client={client}>
        <Composer sessionId={viewKey} onSend={vi.fn()} />
      </SessionClientProvider>,
    )
    const text = 'a'.repeat(PASTE_FILE_MIN_BYTES)
    paste(screen.getByRole('textbox', { name: 'Message' }), text)
    await waitFor(() => expect(client.invoke).toHaveBeenCalledOnce())
    view.unmount()
    render(
      <SessionClientProvider client={client}>
        <Composer sessionId={viewKey} onSend={vi.fn()} />
      </SessionClientProvider>,
    )
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(text)
    expect(client.invoke).toHaveBeenCalledOnce()
    expect(rpcMocks.invoke.mock.calls.some(([method]) => method === 'fs.writeTextFile')).toBe(false)
  })
  it('keeps a remote draft paste inline without local speech or filesystem calls', () => {
    render(
      <Composer sessionId="project-draft:remote-input" draftOnly remoteInput onSend={vi.fn()} />,
    )
    const text = 'b'.repeat(PASTE_FILE_MIN_BYTES)
    paste(screen.getByRole('textbox', { name: 'Message' }), text)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(text)
    expect(rpcMocks.invoke).not.toHaveBeenCalled()
    expect(rpcMocks.useSpeech).not.toHaveBeenCalled()
  })
  it('refuses OS paths on paste/drop while retaining image bytes for the owning first-send handler', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn(() => false)
    const osPath = vi.spyOn(dragFiles, 'osFilePath')
    render(
      <Composer sessionId="project-draft:remote-files" draftOnly remoteInput onSend={onSend} />,
    )
    const input = screen.getByRole('textbox', { name: 'Message' })
    const image = new File(['bytes'], 'shot.png', { type: 'image/png' })
    const other = new File(['secret'], 'private.txt', { type: 'text/plain' })
    fireEvent.paste(input, { clipboardData: { files: [other] } })
    fireEvent.drop(input, { dataTransfer: { files: [other, image], getData: () => '' } })
    expect(osPath).not.toHaveBeenCalled()
    expect(input).toHaveValue('')
    expect(screen.getByRole('img', { name: 'shot.png' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('', [image])
    expect(rpcMocks.invoke).not.toHaveBeenCalled()
    osPath.mockRestore()
  })
  it('accepts only file references stamped with the owning session and refuses an unbound remote key', () => {
    const view = render(
      <SessionClientProvider client={client}>
        <Composer sessionId={viewKey} onSend={vi.fn()} />
      </SessionClientProvider>,
    )
    const input = screen.getByRole('textbox', { name: 'Message' })
    const drag = (owner: string) => ({
      files: [],
      getData: (type: string) =>
        type === FILE_MIME ? 'src/host.ts' : type === FILE_SCOPE_MIME ? owner : '',
    })
    fireEvent.drop(input, { dataTransfer: drag('') })
    fireEvent.drop(input, { dataTransfer: drag(JSON.stringify(['host-b', 'sess_wire'])) })
    expect(input).toHaveValue('')
    fireEvent.drop(input, { dataTransfer: drag(viewKey) })
    expect(input).toHaveValue('@src/host.ts ')
    view.unmount()
    localStorage.clear()
    dropDraftTextMemory()
    render(<Composer sessionId={viewKey} onSend={vi.fn()} />)
    paste(screen.getByRole('textbox', { name: 'Message' }), 'c'.repeat(PASTE_FILE_MIN_BYTES))
    expect(rpcMocks.invoke.mock.calls.some(([method]) => method === 'fs.writeTextFile')).toBe(false)
  })
})

describe('Composer mention popup', () => {
  const SUGGESTIONS = ['src/app.ts', 'src/main.tsx', 'docs/arch.md']

  it('renders nothing without suggestions even on an @ token', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} />)
    await user.type(screen.getByLabelText('Message'), '@')
    expect(screen.queryByRole('listbox', { name: 'File mentions' })).not.toBeInTheDocument()
  })

  it('lists matching paths and inserts the chosen one on Enter', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} suggestions={SUGGESTIONS} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'fix @ap')
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]!.textContent).toContain('src/app.ts')
    await user.type(input, '{Enter}')
    expect(onSend).not.toHaveBeenCalled()
    expect(input).toHaveValue('fix @src/app.ts ')
    expect(screen.queryByRole('listbox', { name: 'File mentions' })).not.toBeInTheDocument()
  })

  it('includes the inserted mention when the message is sent', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} suggestions={SUGGESTIONS} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, '@main')
    await user.type(input, '{Enter}')
    await user.type(input, 'x{Enter}')
    expect(onSend).toHaveBeenCalledWith('@src/main.tsx x', [])
  })

  it('lists at most 8 paths', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 10 }, (_, i) => `file-${i}.ts`)
    render(<Composer onSend={vi.fn()} suggestions={many} />)
    await user.type(screen.getByLabelText('Message'), '@')
    expect(screen.getAllByRole('option')).toHaveLength(8)
  })
})

describe('Composer file drag-drop', () => {
  /** DataTransfer stand-in for an in-app pane-row drag (see drag-file.ts). */
  function fileDrag(path: string) {
    return {
      types: [FILE_MIME],
      files: [],
      getData: (type: string) => (type === FILE_MIME ? path : ''),
    }
  }

  it('inserts a dragged pane file as a mention at the caret', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'see ')

    fireEvent.dragOver(input, { dataTransfer: fileDrag('src/app.ts') })
    fireEvent.drop(input, { dataTransfer: fileDrag('src/app.ts') })

    expect(input).toHaveValue('see @src/app.ts ')
  })

  it('keeps OS file drops on the image attachment path', () => {
    render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    const file = new File([new Uint8Array(8)], 'shot.png', { type: 'image/png' })

    fireEvent.drop(input, {
      dataTransfer: { types: ['Files'], files: [file], getData: () => '' },
    })

    expect(screen.getByRole('list', { name: 'Attached images' })).toBeInTheDocument()
    expect(input).toHaveValue('')
  })

  /** Electron exposes the absolute path on OS files; tests stamp it on. */
  function osFile(name: string, type: string, path: string): File {
    return Object.assign(new File(['x'], name, { type }), { path })
  }

  function drop(target: Element, files: File[]) {
    fireEvent.drop(target, { dataTransfer: { types: ['Files'], files, getData: () => '' } })
  }

  it('attaches a dropped file instead of writing its path, and sends the path', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'look at')

    drop(input, [osFile('notes.txt', 'text/plain', 'D:\\docs\\notes.txt')])

    expect(input).toHaveValue('look at')
    expect(screen.getByText('notes.txt').closest('[title]')).toHaveAttribute(
      'title',
      'D:\\docs\\notes.txt',
    )
    await user.type(input, '{Enter}')
    expect(onSend).toHaveBeenCalledWith('look at\n\nD:\\docs\\notes.txt', [])
    expect(screen.queryByText('notes.txt')).not.toBeInTheDocument()
  })

  it('sends attached files alone, quoting paths with spaces and quotes', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    const input = screen.getByLabelText('Message')

    drop(input, [
      osFile('plan.md', 'text/markdown', 'D:\\my docs\\plan.md'),
      osFile('odd.md', 'text/markdown', '/home/u/a"b.md'),
    ])

    expect(input).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('"D:\\my docs\\plan.md" "/home/u/a\\"b.md"', [])
  })

  it('attaches images and files from one drop', () => {
    render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    const image = new File([new Uint8Array(8)], 'shot.png', { type: 'image/png' })

    drop(input, [image, osFile('notes.txt', 'text/plain', 'D:\\docs\\notes.txt')])

    const list = screen.getByRole('list', { name: 'Attachments' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(input).toHaveValue('')
  })

  it('removes an attached file', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} />)
    drop(screen.getByLabelText('Message'), [
      osFile('notes.txt', 'text/plain', 'D:\\docs\\notes.txt'),
    ])

    await user.click(screen.getByRole('button', { name: 'Remove notes.txt' }))

    expect(screen.queryByText('notes.txt')).not.toBeInTheDocument()
  })

  it('prefers the preload bridge path over the bare file name', () => {
    const holder = window as unknown as { ari?: { filePath?: (file: File) => string } }
    const bridged = holder.ari
    holder.ari = { ...bridged, filePath: () => 'D:\\real\\from-os.txt' }
    try {
      render(<Composer onSend={vi.fn()} />)
      drop(screen.getByLabelText('Message'), [
        new File(['x'], 'from-os.txt', { type: 'text/plain' }),
      ])

      expect(screen.getByText('from-os.txt').closest('[title]')).toHaveAttribute(
        'title',
        'D:\\real\\from-os.txt',
      )
    } finally {
      if (bridged === undefined) delete holder.ari
      else holder.ari = bridged
    }
  })

  it('attaches a pasted file from this PC', () => {
    render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    const files = Object.assign([osFile('notes.txt', 'text/plain', 'D:\\docs\\notes.txt')], {
      item: (index: number) =>
        [osFile('notes.txt', 'text/plain', 'D:\\docs\\notes.txt')][index] ?? null,
    })

    fireEvent.paste(input, { clipboardData: { files } })

    expect(input).toHaveValue('')
    expect(screen.getByText('notes.txt')).toBeInTheDocument()
  })

  it('attaches a file dropped anywhere in the window', () => {
    // jsdom lays nothing out; the drop target only takes composers on screen.
    const rects = vi
      .spyOn(Element.prototype, 'getClientRects')
      .mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList)
    try {
      render(
        <>
          <p>Transcript</p>
          <Composer onSend={vi.fn()} />
        </>,
      )
      const image = new File([new Uint8Array(8)], 'shot.png', { type: 'image/png' })

      drop(screen.getByText('Transcript'), [image, osFile('notes.txt', 'text/plain', 'D:\\n.txt')])

      expect(screen.getByRole('list', { name: 'Attachments' })).toBeInTheDocument()
      expect(screen.getByText('n.txt')).toBeInTheDocument()
    } finally {
      rects.mockRestore()
    }
  })
})

describe('Composer session drafts', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('keeps corrupt session attachment intent out of an unscoped welcome composer', () => {
    localStorage.setItem(RECOVERY_STORAGE_KEY, '{broken')
    const scoped = render(<Composer sessionId="s1" onSend={vi.fn()} />)
    expect(screen.getByText(/Saved attachment context is unreadable/)).toBeInTheDocument()
    scoped.unmount()
    render(<Composer onSend={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'start here' } })
    expect(screen.queryByText(/Saved attachment context is unreadable/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('restores unsent text after unmount for the same session', async () => {
    const user = userEvent.setup()
    const first = render(<Composer sessionId="s1" onSend={vi.fn()} />)
    await user.type(screen.getByLabelText('Message'), 'unsent thought')
    first.unmount()

    render(<Composer sessionId="s1" onSend={vi.fn()} />)
    expect(screen.getByLabelText('Message')).toHaveValue('unsent thought')
  })

  it('does not leak a draft into a different session', async () => {
    const user = userEvent.setup()
    const first = render(<Composer sessionId="s1" onSend={vi.fn()} />)
    await user.type(screen.getByLabelText('Message'), 'only for s1')
    first.unmount()

    render(<Composer sessionId="s2" onSend={vi.fn()} />)
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('clears the stored draft after send', async () => {
    const user = userEvent.setup()
    const first = render(<Composer sessionId="s1" onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'ship it')
    await user.type(input, '{Enter}')
    first.unmount()

    render(<Composer sessionId="s1" onSend={vi.fn()} />)
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })
})

describe('Composer mention highlight', () => {
  it('renders a highlighted mark behind the field for each reference', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'see @src/app.ts ok')

    const mark = screen.getByText('@src/app.ts')
    expect(mark.tagName).toBe('MARK')
    expect(mark).toHaveClass('bg-accent-subtle')
  })

  it('does not highlight mid-word @ text', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} />)
    await user.type(screen.getByLabelText('Message'), 'mail bob@example.com now')

    expect(document.querySelector('mark')).toBeNull()
  })

  it('paints the overlay inside the field box, never across the plate', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, 'see @src/app.ts ok')

    // The highlight mirror must share the textarea's wrapper (inset-0 = the
    // field's own box) so it cannot bleed over the send controls once the
    // draft grows past MAX_HEIGHT and the field scrolls.
    const mark = screen.getByText('@src/app.ts')
    const overlay = mark.closest('div[aria-hidden="true"]')!
    expect(overlay.parentElement).toBe(input.parentElement)
    expect(overlay.contains(screen.getByRole('button', { name: 'Send' }))).toBe(false)

    // Both layers must reserve the same scrollbar gutter so line wrapping —
    // and therefore character alignment — stays identical while scrolling.
    expect(input.className).toContain('scrollbar-gutter')
    expect(overlay.className).toContain('scrollbar-gutter')
  })
})

describe('Composer slash commands', () => {
  it('hands triage to the app without sending a project prompt', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn(),
      onTriage = vi.fn()
    render(<Composer onSend={onSend} onTriage={onTriage} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, '/ari triage Ari freezes on session switch')
    expect(screen.getByText(/Opens Ari Triage with your agent/)).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(onTriage).toHaveBeenCalledWith('Ari freezes on session switch')
    expect(onSend).not.toHaveBeenCalled()
    expect(input).toHaveValue('')
  })
  it('accepts a bare triage command and preserves a draft when opening is refused', async () => {
    const user = userEvent.setup(),
      onSend = vi.fn(),
      onTriage = vi.fn(() => false)
    render(<Composer onSend={onSend} onTriage={onTriage} />)
    await user.type(screen.getByLabelText('Message'), '/ari triage {Enter}')
    expect(onTriage).toHaveBeenCalledWith('')
    expect(screen.getByLabelText('Message')).toHaveValue('/ari triage ')
    expect(onSend).not.toHaveBeenCalled()
  })
  it('does not run local triage against a remote session', async () => {
    const user = userEvent.setup(),
      onSend = vi.fn(),
      onTriage = vi.fn()
    render(<Composer onSend={onSend} onTriage={onTriage} remoteInput />)
    await user.type(screen.getByLabelText('Message'), '/ari triage remote bug{Enter}')
    expect(onTriage).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('local conversation')
    expect(screen.getByLabelText('Message')).toHaveValue('/ari triage remote bug')
  })
  const commands: SlashCommand[] = [
    ...ARI_SLASH_COMMANDS,
    {
      name: 'compact',
      description: 'Free up context',
      argumentHint: '<instructions>',
      source: 'builtin',
      run: 'prompt-text',
    },
    {
      name: 'model',
      description: 'Set the model',
      argumentHint: null,
      source: 'builtin',
      run: 'unsupported',
      reason: "Choose the model with Ari's model picker under the message box.",
    },
  ]

  it('opens the menu on a leading slash, filters, and inserts without sending', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    const onCommandMenu = vi.fn()
    render(<Composer onSend={onSend} commands={commands} onCommandMenu={onCommandMenu} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, '/')
    expect(onCommandMenu).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringContaining('/ari theme'),
      expect.stringContaining('/ari triage'),
      expect.stringContaining('/ari widget'),
      expect.stringContaining('/compact'),
      expect.stringContaining('/model'),
    ])
    await user.type(input, 'com')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    await user.keyboard('{Enter}')
    expect(input).toHaveValue('/compact ')
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox', { name: 'Slash commands' })).toBeNull()
    await user.keyboard('{Enter}')
    expect(onSend).toHaveBeenCalledWith('/compact', [])
  })

  it('closes on Escape and keeps the typed text', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} commands={commands} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, '/co')
    expect(screen.getByRole('listbox', { name: 'Slash commands' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Slash commands' })).toBeNull()
    expect(input).toHaveValue('/co')
  })

  it('keeps a command Ari cannot run in the field, with the reason', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    render(<Composer onSend={onSend} commands={commands} />)
    const input = screen.getByLabelText('Message')
    await user.type(input, '/model opus{Enter}')
    expect(onSend).not.toHaveBeenCalled()
    expect(input).toHaveValue('/model opus')
    expect(screen.getByRole('status')).toHaveTextContent("Ari's model picker")
    await user.clear(input)
    await user.type(input, '/quit{Escape}{Enter}')
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('terminal app')
  })

  it('offers Ari’s own commands when the session has no list', async () => {
    const user = userEvent.setup()
    render(<Composer onSend={vi.fn()} commandsNote="Loading the agent’s commands…" />)
    await user.type(screen.getByLabelText('Message'), '/')
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringContaining('/ari theme'),
      expect.stringContaining('/ari triage'),
      expect.stringContaining('/ari widget'),
    ])
    expect(screen.getByText('Loading the agent’s commands…')).toBeInTheDocument()
    await user.keyboard('{Tab}')
    expect(screen.getByLabelText('Message')).toHaveValue('/ari theme ')
  })
})
