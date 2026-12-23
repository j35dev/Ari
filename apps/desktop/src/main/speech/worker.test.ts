// @vitest-environment node
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const model = vi.hoisted(() => ({
  load: vi.fn(),
  transcribe: vi.fn(),
  dispose: vi.fn(),
  supports: vi.fn(),
  accepts: vi.fn(() => false),
  createSession: vi.fn(),
  stream: vi.fn(),
  arch: 'parakeet',
  capabilities: { supportsStreaming: false, maxAudioMs: 0 },
  device: { deviceType: 'cpu' },
}))
vi.mock('transcribe-cpp', () => ({ TranscribeModel: { load: model.load } }))

let parent: EventEmitter & { postMessage: ReturnType<typeof vi.fn> }
beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  model.load.mockReset().mockResolvedValue(model)
  model.transcribe.mockReset().mockResolvedValue({ text: 'Dictation' })
  model.dispose.mockReset()
  model.createSession.mockReset().mockReturnValue({
    run: model.transcribe,
    stream: model.stream,
    dispose: vi.fn(),
  })
  model.capabilities = { supportsStreaming: false, maxAudioMs: 0 }
  model.device = { deviceType: 'cpu' }
  model.supports.mockReset().mockReturnValue(false)
  parent = Object.assign(new EventEmitter(), { postMessage: vi.fn() })
  vi.stubGlobal('process', { ...process, parentPort: parent })
  await import('./worker')
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function request(id: number, kind: 'load' | 'transcribe') {
  parent.emit('message', { data: { id, kind, path: 'custom.gguf', pcm: new Float32Array([0.1]) } })
}

it('unloads only after idle time, never while long inference or queued dictation is active', async () => {
  request(1, 'load')
  await vi.waitFor(() =>
    expect(parent.postMessage).toHaveBeenCalledWith({ id: 1, result: { text: '' } }),
  )
  await vi.advanceTimersByTimeAsync(4 * 60_000)
  let finish!: (result: { text: string }) => void
  model.transcribe.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  request(2, 'transcribe')
  request(3, 'transcribe')
  await vi.waitFor(() => expect(model.transcribe).toHaveBeenCalledOnce())
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(model.dispose).not.toHaveBeenCalled()
  expect(parent.postMessage).not.toHaveBeenCalledWith({ id: 3, started: true })
  finish({ text: 'Long dictation' })
  await vi.waitFor(() =>
    expect(parent.postMessage).toHaveBeenCalledWith({ id: 3, result: { text: 'Dictation' } }),
  )
  expect(parent.postMessage).toHaveBeenCalledWith({ id: 2, result: { text: 'Long dictation' } })
  expect(model.load).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(5 * 60_000 - 1000)
  expect(model.dispose).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1000)
  expect(model.dispose).toHaveBeenCalledOnce()
  request(4, 'transcribe')
  await vi.waitFor(() => expect(model.load).toHaveBeenCalledTimes(2))
})

it('reports native inference failures and loads a fresh model for a retry', async () => {
  model.transcribe.mockRejectedValueOnce(new Error('Native inference failed'))
  request(1, 'transcribe')
  await vi.waitFor(() =>
    expect(parent.postMessage).toHaveBeenCalledWith({
      id: 1,
      error: 'Error: Native inference failed',
    }),
  )
  expect(model.dispose).toHaveBeenCalledOnce()
  request(2, 'transcribe')
  await vi.waitFor(() =>
    expect(parent.postMessage).toHaveBeenCalledWith({ id: 2, result: { text: 'Dictation' } }),
  )
  expect(model.load).toHaveBeenCalledTimes(2)
})

it.each([true, false])(
  'requests native punctuation only when the existing model supports it (%s)',
  async (supported) => {
    model.supports.mockReturnValue(supported)
    model.transcribe.mockResolvedValue({
      text: 'bonjour Ari.',
      language: 'fr',
      words: [{ text: 'bonjour', t0Ms: 0, t1Ms: 300, unused: 'ignored' }],
    })
    parent.emit('message', {
      data: {
        id: 1,
        kind: 'transcribe',
        path: 'custom.gguf',
        pcm: new Float32Array([0.1]),
        formatText: true,
      },
    })
    await vi.waitFor(() => expect(model.transcribe).toHaveBeenCalledOnce())
    expect(model.transcribe.mock.calls[0]![1]).toEqual(supported ? { pnc: 'on' } : {})
    expect(parent.postMessage).toHaveBeenCalledWith({
      id: 1,
      result: {
        text: 'bonjour Ari.',
        language: 'fr',
        words: [{ text: 'bonjour', t0Ms: 0, t1Ms: 300 }],
      },
    })
  },
)

it('keeps provider defaults and requested language when text formatting is disabled', async () => {
  model.supports.mockReturnValue(true)
  parent.emit('message', {
    data: {
      id: 1,
      kind: 'transcribe',
      path: 'custom.gguf',
      pcm: new Float32Array([0.1]),
      formatText: false,
      language: 'zh',
    },
  })
  await vi.waitFor(() => expect(model.transcribe).toHaveBeenCalledOnce())
  expect(model.transcribe.mock.calls[0]![1]).toEqual({ language: 'zh' })
  expect(model.supports).not.toHaveBeenCalled()
})

const answers = (id: number): unknown =>
  parent.postMessage.mock.calls.map(([message]) => message).find((m) => m.id === id && !m.started)
const speech = (seconds: number, silence = 0): Float32Array =>
  Float32Array.from({ length: (seconds + silence) * 16_000 }, (_, i) =>
    i < seconds * 16_000 ? Math.sin(i) * 0.3 : 0,
  )
const send = (data: Record<string, unknown>): void => {
  parent.emit('message', { data: { path: 'custom.gguf', ...data } })
}

it('answers a finished recording from what it heard while it was running', async () => {
  send({ id: 1, kind: 'listen', listening: 'a', from: 0, pcm: speech(2, 1) })
  await vi.waitFor(() =>
    expect(answers(1)).toEqual({
      id: 1,
      result: { received: 48_000, text: { settled: '', fresh: 'Dictation' } },
    }),
  )
  send({ id: 2, kind: 'transcribe', listening: 'a', pcm: speech(2, 2) })
  await vi.waitFor(() => expect(answers(2)).toEqual({ id: 2, result: { text: 'Dictation' } }))
  expect(model.transcribe).toHaveBeenCalledOnce()
  // Another recording starts from nothing, and says so when it is sent only the rest.
  send({ id: 3, kind: 'listen', listening: 'b', from: 9_000, pcm: speech(1) })
  await vi.waitFor(() => expect(answers(3)).toEqual({ id: 3, result: { received: 0, text: null } }))
})

it('gives up a look that would only delay the finished recording', async () => {
  model.transcribe.mockImplementationOnce(
    (_pcm: Float32Array, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Aborted')))
      }),
  )
  send({ id: 1, kind: 'listen', listening: 'a', from: 0, pcm: speech(2) })
  await vi.waitFor(() => expect(model.transcribe).toHaveBeenCalledOnce())
  send({ id: 2, kind: 'transcribe', listening: 'a', pcm: speech(5) })
  await vi.waitFor(() => expect(answers(2)).toEqual({ id: 2, result: { text: 'Dictation' } }))
  expect(answers(1)).toEqual({ id: 1, result: { received: 32_000, text: null } })
})

it('moves to the processor when the graphics card fails, and stays there', async () => {
  model.device = { deviceType: 'gpu' }
  model.transcribe
    .mockResolvedValueOnce({ text: '' })
    .mockRejectedValueOnce(new Error('Device lost'))
  send({ id: 1, kind: 'transcribe', pcm: speech(1) })
  await vi.waitFor(() => expect(answers(1)).toEqual({ id: 1, result: { text: 'Dictation' } }))
  expect(model.load.mock.calls).toEqual([['custom.gguf'], ['custom.gguf', { backend: 'cpu' }]])
})

it('gives a streaming model sound as it comes and leaves the model free after', async () => {
  model.capabilities = { supportsStreaming: true, maxAudioMs: 0 }
  const stream = {
    feed: vi.fn(async () => undefined),
    finalize: vi.fn(async () => undefined),
    text: { full: 'So far', committed: 'So', tentative: 'far' },
    snapshot: { text: 'So far so good.', language: '', words: [] },
    reset: vi.fn(),
  }
  model.stream.mockReset().mockResolvedValue(stream)
  send({ id: 1, kind: 'listen', listening: 'a', from: 0, pcm: speech(2) })
  await vi.waitFor(() =>
    expect(answers(1)).toMatchObject({ result: { text: { settled: 'So', fresh: 'far' } } }),
  )
  send({ id: 2, kind: 'transcribe', listening: 'a', pcm: speech(3) })
  await vi.waitFor(() => expect(answers(2)).toEqual({ id: 2, result: { text: 'So far so good.' } }))
  expect(stream.feed).toHaveBeenCalledTimes(2)
  expect(stream.reset).toHaveBeenCalled()
  expect(model.transcribe).not.toHaveBeenCalled()
})

it('parts a recording that is longer than the model can take at once', async () => {
  model.capabilities = { supportsStreaming: false, maxAudioMs: 10_000 }
  model.transcribe.mockResolvedValueOnce({ text: 'One.' }).mockResolvedValueOnce({ text: 'two.' })
  send({ id: 1, kind: 'transcribe', pcm: speech(15) })
  await vi.waitFor(() => expect(answers(1)).toEqual({ id: 1, result: { text: 'One. Two.' } }))
})
