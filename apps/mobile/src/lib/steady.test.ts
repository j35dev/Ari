import { expect, it } from 'vitest'
import { markdownPieces } from './steady'

it('cuts a reply where a block surely starts, losing nothing', () => {
  const text = 'One\nstill one\n\n## Two\n\n- a\n\n- b\n\n  under b\n\n1. c\n\nThree\n'
  const pieces = markdownPieces(text)
  expect(pieces.join('')).toBe(text)
  expect(pieces).toEqual([
    'One\nstill one\n\n',
    '## Two\n\n- a\n\n- b\n\n  under b\n\n1. c\n\n',
    'Three\n',
  ])
})

it('never cuts inside a code block, closed or not', () => {
  const fenced = '```ts\na\n\nb\n```'
  expect(markdownPieces(`${fenced}\n\nAfter`)).toEqual([`${fenced}\n\n`, 'After'])
  expect(markdownPieces('````md\n```\n\nstill\n')).toHaveLength(1)
})
