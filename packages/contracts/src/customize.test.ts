import { describe, expect, it } from 'vitest'
import { customizationPrompt } from './customize'

describe('customizationPrompt', () => {
  it('offers all three levels for one command', () => {
    const prompt = customizationPrompt('/ari customize put the sidebar on the right')
    expect(prompt).toContain('put the sidebar on the right')
    for (const command of ['ari theme schema', 'ari widget schema', 'ari frontend guide'])
      expect(prompt).toContain(command)
  })
  it('reads the British spelling and requests over several lines', () => {
    expect(customizationPrompt('/ari customise a\nb')).toContain('a\nb')
  })
  it('asks first when there is no request', () => {
    expect(customizationPrompt('/ari customize')).toContain('Ask, with two or three')
  })
  it('keeps the older commands on their own level', () => {
    expect(customizationPrompt('/ari theme neon')).toContain('ari theme schema')
    expect(customizationPrompt('/ari theme neon')).not.toContain('ari frontend guide')
    expect(customizationPrompt('/ari widget weather')).toContain('ari widget schema')
  })
  it('leaves every other message alone', () => {
    for (const text of ['how do I /ari customize this?', '/ari customizer x', 'hello'])
      expect(customizationPrompt(text)).toBe(text)
  })
})
