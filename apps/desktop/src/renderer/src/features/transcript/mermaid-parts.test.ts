import { describe, expect, it } from 'vitest'
import { splitMermaid } from './mermaid-parts'

describe('splitMermaid', () => {
  it('leaves ordinary replies whole', () => {
    const text = 'Hello\n\n```ts\nconst a = 1\n```'
    expect(splitMermaid(text)).toEqual([{ kind: 'markdown', text }])
  })

  it('takes finished diagrams out of the prose around them', () => {
    expect(splitMermaid('Before\n\n```mermaid\ngraph TD\nA-->B\n```\n\nAfter')).toEqual([
      { kind: 'markdown', text: 'Before\n' },
      { kind: 'mermaid', text: 'graph TD\nA-->B' },
      { kind: 'markdown', text: '\nAfter' },
    ])
  })

  it('leaves an unfinished or empty diagram as code', () => {
    for (const text of ['```mermaid\ngraph TD', '```mermaid\n\n```'])
      expect(splitMermaid(text)).toEqual([{ kind: 'markdown', text }])
  })

  it('does not draw a diagram quoted inside another fence', () => {
    const text = '````md\n```mermaid\ngraph TD\n```\n````'
    expect(splitMermaid(text)).toEqual([{ kind: 'markdown', text }])
  })
})
