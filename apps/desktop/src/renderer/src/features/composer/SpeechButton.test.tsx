import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SpeechButton } from './SpeechButton'
import { CaptureLease } from '../../../../main/speech/capture-lease'
import type { RecordingEvents } from '../speech/recorder'

const mocks = vi.hoisted(() => ({
  ready: false,
  enabled: undefined as boolean | undefined,
  start: vi.fn(),
  invoke: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
}))
vi.mock('../speech/useSpeech', () => ({
  useSpeech: () => ({ status: { ready: mocks.ready, enabled: mocks.enabled } }),
}))
vi.mock('../speech/recorder', () => ({ startRecording: mocks.start }))
vi.mock('../../lib/rpc', () => ({
  rpc: {
    // Reading along is on offer only; `invoke` is the real transcription.
    invoke: (method: string, params?: unknown) =>
      method === 'speech.listen' ? Promise.resolve(null) : mocks.invoke(method, params),
  },
}))
beforeEach(() => {
  mocks.ready = false
  mocks.enabled = undefined
  mocks.start.mockReset().mockResolvedValue({
    stop: mocks.stop,
    cancel: mocks.cancel,
    level: () => 0.5,
    peek: () => new Float32Array(0),
  })
  mocks.stop.mockReset().mockResolvedValue(new Float32Array([0.1]))
  mocks.cancel.mockReset()
  mocks.invoke.mockReset().mockResolvedValue({ text: 'Dictated text' })
})
afterEach(() => vi.clearAllMocks())
it('disables the mic with the setup tooltip until a model is ready', () => {
  render(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  expect(screen.getByRole('button')).toBeDisabled()
  expect(screen.getByTitle('Set up speech to text in Settings')).toBeInTheDocument()
})
it('lets Enter pass through while the mic is idle', () => {
  mocks.ready = true
  render(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
  expect(mocks.stop).not.toHaveBeenCalled()
  expect(mocks.invoke).not.toHaveBeenCalled()
})
it('records with a ready model, stops on Enter, and inserts the transcript', async () => {
  mocks.ready = true
  const insert = vi.fn()
  render(
    <SpeechButton
      captureTarget={() => ({
        cancel() {},
        async insert(text) {
          insert(text)
        },
      })}
    />,
  )
  fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('button', { name: 'Stop dictation' })
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(insert).toHaveBeenCalledWith('Dictated text'))
  expect(mocks.invoke).toHaveBeenCalledWith('speech.transcribe', {
    pcm: new Float32Array([0.1]),
    listening: expect.any(String) as string,
  })
})
it('stops the microphone and transcribes a recording when its composer unmounts', async () => {
  mocks.ready = true
  const view = render(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('button', { name: 'Stop dictation' })
  view.unmount()
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledOnce())
  expect(mocks.stop).toHaveBeenCalledOnce()
})

it('cancels acquisition on Escape and never inserts a late recording', async () => {
  mocks.ready = true
  let resolve!: (recording: {
    stop: typeof mocks.stop
    cancel: typeof mocks.cancel
    level(): number
  }) => void
  mocks.start.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const insert = vi.fn()
  const cancel = vi.fn()
  render(<SpeechButton captureTarget={() => ({ insert, cancel })} />)
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(mocks.start).toHaveBeenCalled())
  fireEvent.keyDown(window, { key: 'Escape' })
  resolve({ stop: mocks.stop, cancel: mocks.cancel, level: () => 0 })
  await waitFor(() => expect(mocks.cancel).toHaveBeenCalledOnce())
  expect(cancel).toHaveBeenCalledOnce()
  expect(insert).not.toHaveBeenCalled()
})

it('releases a pending lease before the reply and leaves a new recording alone when it arrives', async () => {
  mocks.ready = true
  const capture = new CaptureLease()
  let resolveFirst!: () => void
  const acquire = vi
    .fn(async (token?: string) => capture.acquire(token))
    .mockImplementationOnce((token) => {
      const held = capture.acquire(token)
      return new Promise((resolve) => {
        resolveFirst = () => resolve(held)
      })
    })
  const release = vi.fn(async (token: string) => capture.release(token))
  const previous = window.ari
  window.ari = {
    invoke: async () => undefined,
    subscribe: () => () => undefined,
    dictation: { acquire, release },
  }
  try {
    const insert = vi.fn()
    render(<SpeechButton captureTarget={() => ({ insert, cancel() {} })} />)
    fireEvent.click(screen.getByRole('button'))
    expect(capture.busy).toBe(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(capture.busy).toBe(false)
    fireEvent.click(screen.getByRole('button'))
    await screen.findByRole('button', { name: 'Stop dictation' })
    await act(async () => resolveFirst())
    expect(capture.busy).toBe(true)
    expect(mocks.start).toHaveBeenCalledOnce()
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(capture.busy).toBe(false))
    expect(insert).toHaveBeenCalledOnce()
  } finally {
    window.ari = previous
  }
})

it('consumes Enter during transcription and releases the composer when its field goes away', async () => {
  mocks.ready = true
  let resolve!: (result: { text: string }) => void
  mocks.invoke.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const insert = vi.fn()
  let lose!: () => void
  render(
    <SpeechButton
      captureTarget={(onLost) => {
        lose = onLost
        return { insert, cancel() {} }
      }}
    />,
  )
  fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('button', { name: 'Stop dictation' })
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalled())
  const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
  window.dispatchEvent(enter)
  expect(enter.defaultPrevented).toBe(true)
  act(() => lose())
  resolve({ text: 'late result' })
  await waitFor(() => expect(screen.getByRole('button')).not.toBeDisabled())
  expect(insert).not.toHaveBeenCalled()
})

it('keeps listening when the window loses focus', async () => {
  mocks.ready = true
  render(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('button', { name: 'Stop dictation' })
  fireEvent.blur(window)
  expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeInTheDocument()
  expect(mocks.stop).not.toHaveBeenCalled()
  expect(mocks.cancel).not.toHaveBeenCalled()
})

it('keeps listening while the engine restarts, and keeps the words when speech is switched off', async () => {
  mocks.ready = true
  mocks.enabled = true
  const button = <SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />
  const view = render(button)
  fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('button', { name: 'Stop dictation' })
  mocks.ready = false
  view.rerender(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeEnabled()
  expect(mocks.stop).not.toHaveBeenCalled()
  mocks.enabled = false
  view.rerender(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  await waitFor(() => expect(mocks.stop).toHaveBeenCalledOnce())
  expect(mocks.cancel).not.toHaveBeenCalled()
})

it('does not acquire a microphone when another capture owns the lease', async () => {
  mocks.ready = true
  const previous = window.ari
  const cancel = vi.fn()
  window.ari = {
    invoke: async () => undefined,
    subscribe: () => () => undefined,
    dictation: {
      acquire: async () => {
        throw new Error('Another dictation is active')
      },
      release: async () => undefined,
    },
  }
  try {
    render(<SpeechButton captureTarget={() => ({ cancel, async insert() {} })} />)
    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Another dictation')
    expect(mocks.start).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
  } finally {
    window.ari = previous
  }
})

it('discards empty transcription without inserting whitespace', async () => {
  mocks.ready = true
  mocks.invoke.mockResolvedValue({ text: '  \n ' })
  const insert = vi.fn()
  render(<SpeechButton captureTarget={() => ({ insert, cancel() {} })} />)
  fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('button', { name: 'Stop dictation' })
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(screen.getByRole('button')).not.toBeDisabled())
  expect(insert).not.toHaveBeenCalled()
})

it('keeps long composer dictation active until Enter stops it', async () => {
  mocks.ready = true
  vi.useFakeTimers()
  const insert = vi.fn()
  render(
    <SpeechButton
      captureTarget={() => ({
        cancel() {},
        async insert(text) {
          insert(text)
        },
      })}
    />,
  )
  await act(async () => fireEvent.click(screen.getByRole('button')))
  act(() => vi.advanceTimersByTime(10 * 60_000))
  expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeEnabled()
  expect(mocks.stop).not.toHaveBeenCalled()
  expect(mocks.cancel).not.toHaveBeenCalled()
  expect(mocks.invoke).not.toHaveBeenCalled()
  await act(async () => fireEvent.keyDown(window, { key: 'Enter' }))
  expect(insert).toHaveBeenCalledWith('Dictated text')
  expect(mocks.stop).toHaveBeenCalledOnce()
})

it('cancels with Escape and discards the recording', async () => {
  mocks.ready = true
  render(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  await act(async () => fireEvent.click(screen.getByRole('button')))
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(mocks.cancel).toHaveBeenCalledOnce()
  expect(mocks.stop).not.toHaveBeenCalled()
  expect(mocks.invoke).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Dictate a message' })).toBeEnabled()
})

it('does not start transcription if cancelled while the recording is stopping', async () => {
  mocks.ready = true
  let finishStop!: (pcm: Float32Array) => void
  mocks.stop.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishStop = resolve
      }),
  )
  render(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  await act(async () => fireEvent.click(screen.getByRole('button')))
  fireEvent.keyDown(window, { key: 'Enter' })
  fireEvent.keyDown(window, { key: 'Escape' })
  await act(async () => finishStop(new Float32Array([0.1])))
  expect(mocks.invoke).not.toHaveBeenCalled()
})

it.each(['result', 'error'] as const)(
  'ignores a stale transcription %s after disabling and starting a newer recording',
  async (outcome) => {
    mocks.ready = true
    let finish!: (result: { text: string }) => void
    let fail!: (reason: Error) => void
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve
          fail = reject
        }),
    )
    const insert = vi.fn()
    const view = render(
      <SpeechButton
        captureTarget={() => ({
          cancel() {},
          async insert(text) {
            insert(text)
          },
        })}
      />,
    )
    await act(async () => fireEvent.click(screen.getByRole('button')))
    await act(async () => fireEvent.keyDown(window, { key: 'Enter' }))
    view.rerender(
      <SpeechButton
        disabled
        captureTarget={() => ({
          cancel() {},
          async insert(text) {
            insert(text)
          },
        })}
      />,
    )
    view.rerender(
      <SpeechButton
        captureTarget={() => ({
          cancel() {},
          async insert(text) {
            insert(text)
          },
        })}
      />,
    )
    await act(async () => fireEvent.click(screen.getByRole('button')))
    await act(async () => {
      if (outcome === 'result') finish({ text: 'Old dictation' })
      else fail(new Error('Old transcription failed'))
    })
    expect(insert).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeEnabled()
    await act(async () => fireEvent.keyDown(window, { key: 'Enter' }))
    expect(insert).toHaveBeenCalledWith('Dictated text')
  },
)

it('reports a genuine transcription failure and lets the user retry', async () => {
  mocks.ready = true
  mocks.invoke.mockRejectedValueOnce(new Error('Speech engine stopped'))
  render(<SpeechButton captureTarget={() => ({ cancel() {}, async insert() {} })} />)
  await act(async () => fireEvent.click(screen.getByRole('button')))
  await act(async () => fireEvent.keyDown(window, { key: 'Enter' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Speech engine stopped')
  expect(screen.getByRole('button', { name: 'Dictate a message' })).toBeEnabled()
})

it.each(['stop', 'cancel', 'failure', 'capture-error', 'stale', 'unmount'])(
  'holds the long composer target lease until %s and leaves no capture timer',
  async (outcome) => {
    mocks.ready = true
    vi.useFakeTimers()
    const capture = new CaptureLease()
    const acquire = vi.fn(async (token?: string) => capture.acquire(token))
    const release = vi.fn(async (token: string) => capture.release(token))
    const previous = window.ari
    window.ari = {
      invoke: async () => undefined,
      subscribe: () => () => undefined,
      dictation: { acquire, release },
    }
    const cancel = vi.fn()
    const insert = vi.fn(async () => {
      if (outcome === 'stale') throw new Error('The dictation target changed.')
    })
    if (outcome === 'failure')
      mocks.invoke.mockRejectedValueOnce(new Error('Speech engine stopped'))
    try {
      const view = render(<SpeechButton captureTarget={() => ({ insert, cancel })} />)
      await act(async () => fireEvent.click(screen.getByRole('button')))
      act(() => vi.advanceTimersByTime(10 * 60_000))
      expect(capture.busy).toBe(true)
      await expect(acquire()).rejects.toThrow('Another dictation')
      expect(mocks.stop).not.toHaveBeenCalled()
      expect(cancel).not.toHaveBeenCalled()
      if (outcome === 'unmount') view.unmount()
      else if (outcome === 'capture-error') {
        const events = mocks.start.mock.calls[0]![0] as RecordingEvents
        act(() => events.onError?.(new Error('Microphone disconnected')))
        expect(screen.getByRole('alert')).toHaveTextContent('Microphone disconnected')
        expect(mocks.invoke).not.toHaveBeenCalled()
      } else
        await act(async () =>
          fireEvent.keyDown(window, { key: outcome === 'cancel' ? 'Escape' : 'Enter' }),
        )
      await act(async () => {
        await Promise.resolve()
      })
      expect(capture.busy).toBe(false)
      expect(release).toHaveBeenCalledOnce()
      expect(cancel).toHaveBeenCalledOnce()
      expect(insert).toHaveBeenCalledTimes(['stop', 'stale'].includes(outcome) ? 1 : 0)
      view.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      window.ari = previous
    }
  },
)

it('ignores a late microphone failure from a cancelled capture after a new one starts', async () => {
  mocks.ready = true
  const cancel = vi.fn()
  render(<SpeechButton captureTarget={() => ({ cancel, async insert() {} })} />)
  await act(async () => fireEvent.click(screen.getByRole('button')))
  const previous = mocks.start.mock.calls[0]![0] as RecordingEvents
  fireEvent.keyDown(window, { key: 'Escape' })
  await act(async () => fireEvent.click(screen.getByRole('button')))
  act(() => previous.onError?.(new Error('Old microphone failure')))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeEnabled()
  expect(cancel).toHaveBeenCalledOnce()
})
