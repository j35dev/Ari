import { describe, expect, it } from 'vitest'
import { quotePathForPrompt, splitFileReferences, withFileReferences } from './prompt-files'

describe('splitFileReferences', () => {
  it('reads back what the composer appended', () => {
    const paths = ['D:\\work\\notes.pdf', 'D:\\work\\order export.csv', '/home/me/a.txt']
    const sent = `Check these\n\n${paths.map(quotePathForPrompt).join(' ')}`
    expect(splitFileReferences(sent)).toEqual({ body: 'Check these', paths })
    expect(splitFileReferences(withFileReferences('Hi', [{ path: paths[1]! }]))).toEqual({
      body: 'Hi',
      paths: [paths[1]],
    })
    expect(splitFileReferences(quotePathForPrompt(paths[1]!))).toEqual({
      body: '',
      paths: [paths[1]],
    })
  })

  it.each([
    'Look at D:\\work\\notes.pdf please',
    '/compact',
    'one\n\ntwo words',
    'see\n\nD:\\a.txt and more',
    '',
  ])('leaves %j whole', (text) => {
    expect(splitFileReferences(text)).toEqual({ body: text, paths: [] })
  })
})
