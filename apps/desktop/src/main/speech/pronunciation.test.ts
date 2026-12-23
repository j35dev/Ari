// @vitest-environment node
import { expect, it } from 'vitest'
import { labelWords, normalizeCloudSpeech, normalizeSpeech, numberWords } from './pronunciation'

it.each([
  [
    'About $123.4, 42% and 1,234 tests.',
    'About one hundred twenty-three dollars and forty cents, forty-two percent and one thousand two hundred thirty-four tests.',
  ],
  [
    '0.67 real time, $0.04 and 1.234 seconds.',
    'zero point six seven real time, four cents and one point two three four seconds.',
  ],
  ['$1.5M and €20', 'one point five million dollars and twenty euros'],
  [
    'It took 3 s, 250ms and 1 min.',
    'It took three seconds, two hundred fifty milliseconds and one minute.',
  ],
  ['Version 0.4.9 is out.', 'Version zero point four point nine is out.'],
  [
    'v2 on 2026-12-23 at 15:30',
    'version two on December twenty-third, twenty twenty-six at fifteen thirty',
  ],
  ['December 20th at 3:45 PM', 'December twentieth at three forty-five P M'],
  ['We stop at 5 p.m. Then we go.', 'We stop at five P M. Then we go.'],
  [
    'PR 652, issue #1204 and port 3000',
    'P R six fifty-two, issue twelve oh four and port three thousand',
  ],
  ['VS Code opens it.', 'V S Code opens it.'],
  ['Tom et al. vs. Dr. Lee, e.g. today', 'Tom et al. versus Doctor Lee, for example, today'],
  ['“It’s ready…” 3–5 minutes → done.', '"It\'s ready..." three to five minutes to done.'],
  ['See https://github.com/j35dev/Ari/pull/3.', 'See git hub dot com.'],
])('says %s', (written, said) => {
  expect(normalizeSpeech(written)).toBe(said)
})

it('names files, code and initials the way people do', () => {
  expect(normalizeSpeech('I changed SpeechButton.tsx, package.json and .env.')).toBe(
    'I changed Speech Button, package dot jason and dot env.',
  )
  expect(normalizeSpeech('The README on GitHub uses OAuth and PostgreSQL.')).toBe(
    'The read me on git hub uses oh auth and post gress.',
  )
  expect(normalizeSpeech('APIs, a PR and the CLI are READY.')).toBe(
    "A P I's, a P R and the C L I are ready.",
  )
  expect(normalizeSpeech('the useState hook')).toBe('the use State hook')
})

it('counts without losing digits', () => {
  expect(numberWords(-12)).toBe('minus twelve')
  expect(numberWords(1_000_001)).toBe('one million one')
  expect(labelWords('404')).toBe('four oh four')
  expect(labelWords('500')).toBe('five hundred')
})

it('respells the names a voice without a dictionary gets wrong', () => {
  expect(normalizeCloudSpeech('Ari and Aria checked it.')).toBe('Ahree and Ahria checked it.')
})
