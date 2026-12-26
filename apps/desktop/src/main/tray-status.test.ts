import { describe, expect, it, vi } from 'vitest'
import { trayTooltip, updateTrayStatus } from './tray-status'

describe('trayTooltip', () => {
  it('reports idle when nothing is running', () => {
    expect(trayTooltip(0)).toBe('Ari — idle')
  })

  it('reports the live running count otherwise', () => {
    expect(trayTooltip(1)).toBe('Ari — 1 running')
  })

  it('distinguishes background availability from active provider work', () => {
    expect(trayTooltip(0, 'Ari', true)).toBe('Ari — in background · idle')
    expect(trayTooltip(1, 'Ari Dev', true)).toBe('Ari Dev — in background · 1 running')
  })
})

describe('updateTrayStatus', () => {
  it('pushes the count through the sink', () => {
    const setStatus = vi.fn()
    updateTrayStatus({ setStatus }, 3)
    expect(setStatus).toHaveBeenCalledWith(3)
  })
})
