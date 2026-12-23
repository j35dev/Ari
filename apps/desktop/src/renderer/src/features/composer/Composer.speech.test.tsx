import { act, fireEvent, render as renderView, screen, waitFor } from '@testing-library/react'
import { Activity } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '@ari/ui/toast'
import { DictationRecoveryProvider } from '../speech/DictationRecovery'
import { Composer } from './Composer'
import { deleteSessionDraftText, dropDraftTextMemory, readSessionDraftText } from './use-drafts'
import { finalizeDictation } from '../../../../shared/dictation-format'

const mock = vi.hoisted(() => ({
  record: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
  invoke: vi.fn(),
  copy: vi.fn(),
  preview: vi.fn(),
}))
vi.mock('../speech/useSpeech', () => ({ useSpeech: () => ({ status: { ready: true } }) }))
vi.mock('../speech/recorder', () => ({ startRecording: mock.record }))
vi.mock('../../lib/rpc', () => ({
  rpc: {
    // Looks at the running recording are their own thing; `invoke` is the real transcription.
    invoke: (method: string, params?: unknown) =>
      method === 'speech.listen' ? mock.preview(params) : mock.invoke(method, params),
    subscribe: () => () => undefined,
  },
}))
beforeEach(() => {
  dropDraftTextMemory()
  localStorage.clear()
  mock.record.mockReset().mockResolvedValue({
    stop: mock.stop,
    cancel: mock.cancel,
    level: () => 0,
    peek: () => new Float32Array(32_000).fill(0.5),
  })
  mock.stop.mockReset().mockResolvedValue(new Float32Array([0.1]))
  mock.cancel.mockReset()
  mock.invoke.mockReset().mockResolvedValue({ text: 'dictated' })
  mock.copy.mockReset().mockResolvedValue(undefined)
  mock.preview.mockReset().mockResolvedValue(null)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mock.copy },
  })
})
afterEach(() => Reflect.deleteProperty(navigator, 'clipboard'))

function render(view: React.ReactElement) {
  return renderView(view, {
    wrapper: ({ children }) => (
      <ToastProvider>
        <DictationRecoveryProvider>{children}</DictationRecoveryProvider>
      </ToastProvider>
    ),
  })
}

async function begin() {
  const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'before OLD after' } })
  act(() => input.focus())
  input.setSelectionRange(7, 10)
  fireEvent.click(screen.getByRole('button', { name: 'Dictate a message' }))
  await screen.findByRole('button', { name: 'Stop dictation' })
  return input
}
it('dictates into the actual controlled session draft and replaces only its saved selection', async () => {
  const send = vi.fn()
  render(<Composer sessionId="session-one" onSend={send} />)
  const input = await begin()
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(input.value).toBe('before dictated after'))
  expect(input.selectionStart).toBe(15)
  expect(send).not.toHaveBeenCalled()
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem('ari.drafts') ?? '{}')['session-one']).toBe(
      'before dictated after',
    ),
  )
})
it('shows the words where they will land while they are spoken, and changes the draft only at the end', async () => {
  mock.preview.mockResolvedValue({ received: 0, text: { settled: '', fresh: 'spoken words' } })
  render(<Composer sessionId="session-one" onSend={vi.fn()} />)
  const input = await begin()
  const live = await screen.findByText('spoken words', {
    exact: false,
    selector: '[data-dictation-live], [data-dictation-live] *',
  })
  expect(live.closest('[data-dictation-live]')).toHaveTextContent('before spoken words after')
  expect(input.value).toBe('before OLD after')
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(input.value).toBe('before dictated after'))
  expect(document.querySelector('[data-dictation-live]')).toBeNull()
})
it('puts the draft back untouched when a live dictation is discarded', async () => {
  mock.preview.mockResolvedValue({ received: 0, text: { settled: '', fresh: 'spoken words' } })
  render(<Composer sessionId="session-one" onSend={vi.fn()} />)
  const input = await begin()
  await waitFor(() => expect(document.querySelector('[data-dictation-live]')).not.toBeNull())
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(document.querySelector('[data-dictation-live]')).toBeNull())
  expect(input.value).toBe('before OLD after')
  expect(mock.cancel).toHaveBeenCalled()
})
it('discards on Esc without stopping the running turn, wherever the click before it landed', async () => {
  const stopTurn = vi.fn()
  const passedOn = vi.fn()
  render(
    // The chat around the composer stops a turn on Esc as well, unless someone used it.
    <div onKeyDown={(event) => event.key === 'Escape' && !event.defaultPrevented && passedOn()}>
      <button type="button">Thought for 3s</button>
      <Composer sessionId="session-one" onSend={vi.fn()} running onStop={stopTurn} />
    </div>,
  )
  const row = screen.getByRole('button', { name: 'Thought for 3s' })
  for (const place of ['field', 'row', 'transcribing'] as const) {
    if (place === 'transcribing') mock.invoke.mockReturnValue(new Promise(() => undefined))
    const input = await begin()
    if (place === 'row') act(() => row.focus())
    if (place === 'transcribing') {
      fireEvent.keyDown(input, { key: 'Enter' })
      await screen.findByText('Transcribing')
    }
    const at = document.activeElement!
    fireEvent.keyDown(at, { key: 'Escape' })
    await screen.findByRole('button', { name: 'Dictate a message' })
    // A key held a moment too long repeats after the dictation is gone.
    fireEvent.keyDown(at, { key: 'Escape', repeat: true })
    expect(input.value).toBe('before OLD after')
  }
  expect(mock.cancel).toHaveBeenCalledTimes(2)
  expect(stopTurn).not.toHaveBeenCalled()
  expect(passedOn).not.toHaveBeenCalled()
  // The next press is a new one, and means the turn.
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Escape' })
  expect(stopTurn).toHaveBeenCalledOnce()
})
it('does not send the draft when Enter is held past the end of the dictation', async () => {
  const send = vi.fn()
  render(<Composer sessionId="session-one" onSend={send} />)
  const input = await begin()
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(input.value).toBe('before dictated after'))
  fireEvent.keyDown(input, { key: 'Enter', repeat: true })
  expect(send).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(send).toHaveBeenCalledOnce()
})
it('puts late words into the draft they were spoken for, never into the chat on screen', async () => {
  let resolve!: (result: { text: string }) => void
  mock.invoke.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const view = render(<Composer sessionId="session-one" onSend={vi.fn()} />)
  await begin()
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(mock.invoke).toHaveBeenCalled())
  view.rerender(<Composer sessionId="session-two" onSend={vi.fn()} />)
  await act(async () => resolve({ text: 'old transcript' }))
  expect(screen.getByLabelText('Message')).toHaveValue('')
  expect(await screen.findByText('Dictation saved')).toBeInTheDocument()
  expect(readSessionDraftText('session-one')).toBe('before old transcript after')
  view.rerender(<Composer sessionId="session-one" onSend={vi.fn()} />)
  expect(screen.getByLabelText('Message')).toHaveValue('before old transcript after')
})
it.each(['recording', 'transcribing'] as const)(
  'lets the same composer dictate again after switching away while %s',
  async (phase) => {
    let finish!: (result: { text: string }) => void
    mock.invoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const onSend = vi.fn()
    const chats = (away: boolean) => (
      <>
        <Activity mode={away ? 'hidden' : 'visible'}>
          <Composer sessionId="session-one" onSend={onSend} />
        </Activity>
        <Activity mode={away ? 'visible' : 'hidden'}>
          <Composer sessionId="session-two" onSend={onSend} />
        </Activity>
      </>
    )
    const view = render(chats(false))
    const input = await begin()
    if (phase === 'transcribing') {
      fireEvent.keyDown(window, { key: 'Enter' })
      await waitFor(() => expect(mock.invoke).toHaveBeenCalledTimes(1))
    }
    view.rerender(chats(true))
    const other = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(other, { target: { value: 'other draft' } })
    act(() => other.focus())
    view.rerender(chats(false))
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(input)
    expect(screen.getByRole('button', { name: 'Dictate a message' })).toBeEnabled()
    act(() => input.focus())
    input.setSelectionRange(7, 10)
    fireEvent.click(screen.getByRole('button', { name: 'Dictate a message' }))
    await screen.findByRole('button', { name: 'Stop dictation' })
    await waitFor(() => expect(mock.invoke).toHaveBeenCalledTimes(1))
    await act(async () => finish({ text: 'earlier transcript' }))
    expect(input).toHaveValue('before earlier transcript after')
    expect(other).toHaveValue('other draft')
    expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeEnabled()
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(input).toHaveValue('before earlier transcript dictated after'))
    expect(onSend).not.toHaveBeenCalled()
  },
)
it('hands the control row to the dictation while it records and takes it back after', async () => {
  const { container } = render(
    <Composer
      sessionId="session-one"
      onSend={vi.fn()}
      leading={<button type="button">pick model</button>}
    />,
  )
  const shell = container.querySelector('.ari-composer-shell') as HTMLElement
  const pickers = screen.getByRole('button', { name: 'pick model' }).parentElement as HTMLElement
  // The user is in the composer, so it is open: the pickers are on show.
  act(() => screen.getByLabelText('Message').focus())
  expect(shell).not.toHaveAttribute('data-dictation')
  expect(pickers).not.toHaveClass('hidden')

  await begin()
  expect(shell).toHaveAttribute('data-dictation', 'recording')
  // "Listening", the meter and the timer take the pickers' place; the pickers
  // stay mounted so an open choice survives the recording.
  expect(pickers).toHaveClass('hidden')
  expect(screen.getByText('Listening')).toBeInTheDocument()
  expect(screen.getByText('0:00')).toBeInTheDocument()
  expect(container.querySelectorAll('.ari-levels i')).toHaveLength(32)
  expect(screen.getByText('Esc to discard')).toBeInTheDocument()
  // The round button finishes the recording, so there is nothing to send with.
  expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()

  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(shell).not.toHaveAttribute('data-dictation'))
  expect(pickers).not.toHaveClass('hidden')
  expect(screen.queryByText('Listening')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Dictate a message' })).toBeEnabled()
})
it('says it is transcribing between the last word and the inserted text', async () => {
  let resolve!: (result: { text: string }) => void
  mock.invoke.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const { container } = render(<Composer sessionId="session-one" onSend={vi.fn()} />)
  const shell = container.querySelector('.ari-composer-shell') as HTMLElement
  const input = await begin()
  fireEvent.keyDown(window, { key: 'Enter' })
  expect(await screen.findByText('Transcribing')).toBeInTheDocument()
  expect(shell).toHaveAttribute('data-dictation', 'transcribing')
  expect(screen.queryByText('Esc to discard')).not.toBeInTheDocument()
  await waitFor(() => expect(mock.invoke).toHaveBeenCalled())
  await act(async () => resolve({ text: 'dictated' }))
  await waitFor(() => expect(input.value).toBe('before dictated after'))
  expect(screen.queryByText('Transcribing')).not.toBeInTheDocument()
  expect(shell).not.toHaveAttribute('data-dictation')
})
it('goes on listening while the person works elsewhere, then lands in its own chat', async () => {
  render(
    <>
      <Composer sessionId="session-one" onSend={vi.fn()} />
      <input aria-label="Search" />
      <p>transcript</p>
    </>,
  )
  const input = await begin()
  const search = screen.getByRole('textbox', { name: 'Search' })
  fireEvent.pointerDown(screen.getByText('transcript'))
  act(() => search.focus())
  fireEvent.keyDown(search, { key: 'Enter' })
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeEnabled()
  expect(screen.getByText('Listening')).toBeInTheDocument()
  expect(mock.stop).not.toHaveBeenCalled()
  expect(mock.cancel).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }))
  await waitFor(() => expect(input.value).toBe('before dictated after'))
  expect(search).toHaveFocus()
  expect(screen.queryByText('Dictation kept for review')).not.toBeInTheDocument()
})
it('shows the plain draft while it is edited, and still lands at the remembered place', async () => {
  mock.preview.mockResolvedValue({ received: 0, text: { settled: '', fresh: 'spoken words' } })
  render(<Composer sessionId="session-one" onSend={vi.fn()} />)
  const input = await begin()
  await waitFor(() => expect(document.querySelector('[data-dictation-live]')).not.toBeNull())
  input.setSelectionRange(0, 0)
  fireEvent.change(input, { target: { value: 'and before OLD after' } })
  input.setSelectionRange(3, 3)
  fireEvent.select(input)
  await waitFor(() => expect(document.querySelector('[data-dictation-live]')).toBeNull())
  expect(screen.getByText('Listening')).toBeInTheDocument()
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(input.value).toBe('and before dictated after'))
  expect(input.selectionStart).toBe(3)
})

it('inserts formatted paragraphs into the actual composer, then appends repeated dictation once at the cursor', async () => {
  const send = vi.fn()
  const text = finalizeDictation('i checked the logs. separately we should review the tests')
  mock.invoke.mockResolvedValueOnce({ text }).mockResolvedValueOnce({ text: 'Can you help?' })
  render(<Composer sessionId="formatted-session" onSend={send} />)
  const input = screen.getByLabelText('Message') as HTMLTextAreaElement
  input.focus()
  fireEvent.click(screen.getByRole('button', { name: 'Dictate a message' }))
  await screen.findByRole('button', { name: 'Stop dictation' })
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(input.value).toBe(text))
  expect(input.selectionStart).toBe(text.length)
  fireEvent.click(screen.getByRole('button', { name: 'Dictate a message' }))
  await screen.findByRole('button', { name: 'Stop dictation' })
  fireEvent.keyDown(window, { key: 'Enter' })
  const expected = text + ' Can you help?'
  await waitFor(() => expect(input.value).toBe(expected))
  expect(input.selectionStart).toBe(expected.length)
  expect(input.selectionEnd).toBe(expected.length)
  expect(mock.invoke).toHaveBeenCalledTimes(2)
  expect(send).not.toHaveBeenCalled()
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem('ari.drafts') ?? '{}')['formatted-session']).toBe(
      expected,
    ),
  )
})

it('adds the dictation after what was typed while it was transcribed', async () => {
  let finish!: (result: { text: string }) => void
  mock.invoke.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  render(<Composer sessionId="session-one" onSend={vi.fn()} />)
  const input = await begin()
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(mock.invoke).toHaveBeenCalled())
  fireEvent.change(input, { target: { value: 'my manual edit' } })
  await act(async () => finish({ text: 'Run the tests.' }))
  expect(input.value).toBe('my manual edit Run the tests.')
})

it('tells apart a chat that was deleted and keeps its dictation for copying', async () => {
  const view = render(<Composer sessionId="session-one" onSend={vi.fn()} />)
  await begin()
  deleteSessionDraftText('session-one')
  view.rerender(<Composer sessionId="session-two" onSend={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Copy text' }))
  expect(mock.copy).toHaveBeenCalledExactlyOnceWith('dictated')
  expect(screen.getByLabelText('Message')).toHaveValue('')
})
