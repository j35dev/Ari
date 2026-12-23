import { describe, expect, it } from 'vitest'
import { freshInk, inkBands } from './fresh-ink'

describe('fresh ink', () => {
  it('fades the newest words most and leaves settled ones alone', () => {
    const marks = [
      { end: 10, at: 0 },
      { end: 20, at: 320 },
      { end: 25, at: 400 },
    ]
    expect(inkBands(marks, 4, 25, 430)).toEqual([
      { band: 1, from: 10, to: 20 },
      { band: 0, from: 20, to: 25 },
    ])
  })

  it('joins what came close together, and never reaches past the end', () => {
    const marks = [
      { end: 10, at: 0 },
      { end: 30, at: 10 },
    ]
    expect(inkBands(marks, 0, 18, 20)).toEqual([{ band: 0, from: 0, to: 18 }])
  })

  it('does nothing where the browser cannot colour a range', () => {
    const root = document.createElement('p')
    root.textContent = 'One'
    const ink = freshInk(root)
    root.textContent = 'One two'
    expect(() => {
      ink.grew()
      ink.stop()
    }).not.toThrow()
    expect(root.innerHTML).toBe('One two')
  })
})
