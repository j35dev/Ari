import { describe, expect, it, vi } from 'vitest'
import { appendDictation, dictationFailure, dictationSupported, startDictation } from './dictation'

class FakeRecognition {
  static last: FakeRecognition | null = null
  lang = ''
  continuous = false
  interimResults = false
  onresult: ((event: unknown) => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  started = false
  constructor() {
    FakeRecognition.last = this
  }
  start(): void {
    this.started = true
  }
  stop(): void {
    this.onend?.()
  }
  abort(): void {}
  hear(resultIndex: number, results: { isFinal: boolean; text: string }[]): void {
    this.onresult?.({
      resultIndex,
      results: results.map((result) => ({ isFinal: result.isFinal, 0: { transcript: result.text } })),
    })
  }
}

describe('dictation', () => {
  it('is offered only where the browser can recognise speech', () => {
    expect(dictationSupported({})).toBe(false)
    expect(dictationSupported({ webkitSpeechRecognition: FakeRecognition })).toBe(true)
    expect(() => startDictation({ onText: vi.fn(), onEnd: vi.fn() }, {})).toThrow()
  })

  it('reports settled words and the phrase still being heard', () => {
    const onText = vi.fn()
    const onEnd = vi.fn()
    const dictation = startDictation(
      { onText, onEnd },
      { SpeechRecognition: FakeRecognition, navigator: { language: 'en-GB' } },
    )
    const recognition = FakeRecognition.last!
    expect(recognition).toMatchObject({
      started: true,
      lang: 'en-GB',
      continuous: true,
      interimResults: true,
    })
    recognition.hear(0, [{ isFinal: false, text: 'run the' }])
    expect(onText).toHaveBeenLastCalledWith('', 'run the')
    recognition.hear(0, [{ isFinal: true, text: 'run the tests ' }])
    expect(onText).toHaveBeenLastCalledWith('run the tests', '')
    recognition.hear(1, [
      { isFinal: true, text: 'run the tests ' },
      { isFinal: false, text: ' then commit' },
    ])
    expect(onText).toHaveBeenLastCalledWith('run the tests', 'then commit')
    dictation.stop()
    expect(onEnd).toHaveBeenCalledWith(null)
  })

  it('explains a refused microphone and stays quiet about silence', () => {
    const onEnd = vi.fn()
    startDictation({ onText: vi.fn(), onEnd }, { SpeechRecognition: FakeRecognition })
    FakeRecognition.last!.onerror?.({ error: 'not-allowed' })
    FakeRecognition.last!.onend?.()
    expect(onEnd).toHaveBeenCalledWith(expect.stringContaining('Allow the microphone'))
    expect(dictationFailure('no-speech')).toBeNull()
    expect(dictationFailure('aborted')).toBeNull()
  })

  it('joins spoken words onto typed ones with a single space', () => {
    expect(appendDictation('', ' hello ')).toBe('hello')
    expect(appendDictation('Fix it', 'and test')).toBe('Fix it and test')
    expect(appendDictation('Fix it\n', 'and test')).toBe('Fix it\nand test')
    expect(appendDictation('Fix it', '  ')).toBe('Fix it')
  })
})
