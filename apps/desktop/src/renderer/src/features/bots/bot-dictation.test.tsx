import { act, fireEvent, render as renderView, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '@ari/ui/toast'
import { DictationRecoveryProvider } from '../speech/DictationRecovery'
import { BotComposer } from './chat/BotComposer'
import { TeamComposer } from './teams/TeamComposer'
import { viewFixture } from './test-fixtures'

const mock = vi.hoisted(() => ({ stop: vi.fn(), cancel: vi.fn(), copy: vi.fn() }))
vi.mock('../speech/useSpeech', () => ({ useSpeech: () => ({ status: { ready: true } }) }))
vi.mock('../speech/recorder', () => ({
  startRecording: () =>
    Promise.resolve({
      stop: mock.stop,
      cancel: mock.cancel,
      level: () => 0,
      peek: () => new Float32Array(0),
    }),
}))
vi.mock('../../lib/rpc', () => ({
  rpc: {
    invoke: (method: string) =>
      Promise.resolve(method === 'speech.transcribe' ? { text: 'spoken words' } : null),
    subscribe: () => () => undefined,
  },
}))
beforeEach(() => {
  mock.stop.mockReset().mockResolvedValue(new Float32Array([0.1]))
  mock.cancel.mockReset()
})

const onStop = vi.fn()
const onSend = vi.fn(() => Promise.resolve(true))
const scout = viewFixture({}, { name: 'Scout' }).bot
const hosts = {
  bot: <BotComposer placeholder="Message" running onSend={onSend} onStop={onStop} />,
  team: (
    <TeamComposer placeholder="Message" members={[scout]} working onSend={onSend} onStop={onStop} />
  ),
}

async function begin(host: keyof typeof hosts) {
  const view = renderView(
    <>
      <button type="button">Open files</button>
      <input aria-label="Search" />
      {hosts[host]}
    </>,
    {
      wrapper: ({ children }) => (
        <ToastProvider>
          <DictationRecoveryProvider>{children}</DictationRecoveryProvider>
        </ToastProvider>
      ),
    },
  )
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
  fireEvent.change(input, { target: { value: 'Note:' } })
  input.setSelectionRange(5, 5)
  fireEvent.click(screen.getByRole('button', { name: 'Dictate a message' }))
  await screen.findByRole('button', { name: 'Stop dictation' })
  return { ...view, input }
}

it.each(['bot', 'team'] as const)(
  'goes on listening in a %s chat while the person is elsewhere',
  async (host) => {
    const { input } = await begin(host)
    const search = screen.getByRole('textbox', { name: 'Search' })
    act(() => search.focus())
    fireEvent.keyDown(search, { key: 'Enter' })
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(mock.stop).not.toHaveBeenCalled()
    expect(mock.cancel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }))
    await waitFor(() => expect(input).toHaveValue('Note: spoken words'))
    expect(search).toHaveFocus()
    expect(onSend).not.toHaveBeenCalled()
  },
)

it.each(['bot', 'team'] as const)(
  'discards on Esc in a %s chat and stops nothing',
  async (host) => {
    const { input } = await begin(host)
    const passedOn = vi.fn()
    document.addEventListener('keydown', passedOn)
    act(() => screen.getByRole('button', { name: 'Open files' }).focus())
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await screen.findByRole('button', { name: 'Dictate a message' })
    document.removeEventListener('keydown', passedOn)
    expect(mock.cancel).toHaveBeenCalledOnce()
    expect(passedOn).not.toHaveBeenCalled()
    expect(onStop).not.toHaveBeenCalled()
    expect(input).toHaveValue('Note:')
  },
)

it('leaves Enter and Esc to the list of bots while it is open', async () => {
  const { input } = await begin('team')
  fireEvent.change(input, { target: { value: 'Note: @Sc' } })
  input.setSelectionRange(9, 9)
  fireEvent.select(input)
  await screen.findByRole('option', { name: /Scout/ })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(input.value).toBe('Note: @Scout '))
  expect(mock.stop).not.toHaveBeenCalled()
})

it('keeps the words for copying when a bot chat closes', async () => {
  const { rerender } = await begin('bot')
  rerender(<p>Bots</p>)
  expect(await screen.findByRole('button', { name: 'Copy text' })).toBeInTheDocument()
})
