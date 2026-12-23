// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { LetterToSound } from './letter-to-sound'
import { parseDictionary, Phonemes } from './phonemes'

const sounds = new LetterToSound(
  readFileSync(join(import.meta.dirname, '../../../resources/voice/pronunciation.bin')),
)
const phonemes = () =>
  new Phonemes(
    parseDictionary(
      'work w ˈ ɜ ɹ k\ntree t ɹ ˈ i\nagent ˈ A ʤ ᵊ n t\npush p ˈ ʊ ʃ\nbox b ˈ ɑ k s\nedit ˈ ɛ d ə t\nread ɹ ˈ i d\nend ˈ ɛ n d\nfile f ˈ I l\nis ɪ z',
    ),
    sounds,
  )

it('knows Ari’s own names and never spells a word it does not know', () => {
  const say = phonemes()
  expect(say.word('Ari')).toBe('ˈɑɹi')
  expect(say.word('Aria')).toBe('ˈɑɹiə')
  const guess = say.word('Quuxwidget')
  expect(guess.length).toBeGreaterThan(6)
  expect(guess).not.toMatch(/dʌb/)
  expect([...say.guessed]).toEqual(['Quuxwidget'])
})
it('builds plurals, past forms and compounds from words it knows', () => {
  const say = phonemes()
  expect(say.word('agents')).toBe('ˈAʤənts')
  expect(say.word('trees')).toBe('tɹˈiz')
  expect(say.word('boxes')).toBe('bˈɑksᵻz')
  expect(say.word('pushed')).toBe('pˈʊʃt')
  expect(say.word('edited')).toBe('ˈɛdəTᵻd')
  expect(say.word('worktree')).toBe('wˈɜɹktɹˌi')
  expect(say.guessed.size).toBe(0)
})
it('says small words by what is around them', () => {
  const say = phonemes()
  expect(say.say('the end, the file')).toBe('ði ˈɛnd, ðə fˈIl')
  expect(say.say('read it')).toMatch(/^ɹˈid/)
  expect(say.say('I have read it')).toContain('ɹˈɛd')
})
it('names initials letter by letter, with the weight on the last', () => {
  expect(phonemes().say('P R is')).toBe('ˌpiˈɑɹ ɪz')
})
it('says plainly that it reads English only', () => {
  expect(() => phonemes().say('日本語')).toThrow('English only')
})
