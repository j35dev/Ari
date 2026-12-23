import { describe, expect, it } from 'vitest'
import { projectLabel, projectNameWith } from './project'

describe('projectLabel', () => {
  it.each([
    ['🚀 Launch site', '🚀', 'Launch site'],
    ['🚀Launch', '🚀', 'Launch'],
    ['🇮🇳 Travel', '🇮🇳', 'Travel'],
    ['👩🏽‍🚀 Space', '👩🏽‍🚀', 'Space'],
    ['👨‍👩‍👧 Family', '👨‍👩‍👧', 'Family'],
    ['👍🏿 Reviews', '👍🏿', 'Reviews'],
    ['❤️ Health', '❤️', 'Health'],
    ['1️⃣ First', '1️⃣', 'First'],
    ['🏴󠁧󠁢󠁳󠁣󠁴󠁿 Trip', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', 'Trip'],
    ['🎨🔥 Studio', '🎨', '🔥 Studio'],
  ])('splits %s', (name, emoji, label) => {
    expect(projectLabel(name)).toEqual({ emoji, label })
  })

  it.each(['Ari', '3D printer', '© Archive', '✓ Done', 'Ship 🚀', '#1 fan', 'é accents', ''])(
    'leaves %j alone',
    (name) => {
      expect(projectLabel(name)).toEqual({ emoji: null, label: name })
    },
  )

  it('never leaves the label empty', () => {
    expect(projectLabel(' 🚀 ')).toEqual({ emoji: null, label: '🚀' })
  })

  it('puts an icon and a label back together', () => {
    expect(projectNameWith('🚀', ' Launch ')).toBe('🚀 Launch')
    expect(projectNameWith(null, 'Launch')).toBe('Launch')
  })
})
