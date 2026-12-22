import { useRef } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptRow } from '../transcript/types'
import { requestFind } from './find-requests'
import { TranscriptFind } from './TranscriptFind'

const rows = ['alpha needle', 'nothing', 'needle again', 'last needle'].map(
  (text, index) => ({ kind: 'markdown', key: `r${index}`, role: 'user', text }) as unknown,
) as TranscriptRow[]
const mountRow = vi.fn()
const onJump = vi.fn()

function Harness({ hidden = false }: { hidden?: boolean }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const columnRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={scrollRef}>
      <TranscriptFind
        sessionId="s1"
        rows={rows}
        hidden={hidden}
        scrollRef={scrollRef}
        columnRef={columnRef}
        mountRow={mountRow}
        onJump={onJump}
      />
      <div ref={columnRef}>
        {rows.map((row) => (
          <p key={row.key}>{(row as { text: string }).text}</p>
        ))}
      </div>
    </div>
  )
}

const find = (): HTMLElement => screen.getByRole('textbox', { name: 'Find in conversation' })

describe('TranscriptFind', () => {
  beforeEach(() => {
    mountRow.mockClear()
    onJump.mockClear()
    Element.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => vi.restoreAllMocks())

  it('opens on request, counts messages and wraps in both directions', () => {
    render(<Harness />)
    expect(screen.queryByRole('search')).toBeNull()
    act(() => expect(requestFind('s1')).toBe(true))
    fireEvent.change(find(), { target: { value: 'NEEDLE' } })
    // jsdom has no layout, so nothing is below the fold and the last match is nearest.
    expect(screen.getByRole('status').textContent).toBe('3 of 3')
    expect(mountRow).toHaveBeenLastCalledWith('r3')
    expect(onJump).toHaveBeenCalled()

    fireEvent.keyDown(find(), { key: 'Enter' })
    expect(screen.getByRole('status').textContent).toBe('1 of 3')
    expect(mountRow).toHaveBeenLastCalledWith('r0')
    fireEvent.keyDown(find(), { key: 'Enter', shiftKey: true })
    expect(screen.getByRole('status').textContent).toBe('3 of 3')
  })

  it('says when nothing matches and keeps Escape to itself', () => {
    const outer = vi.fn()
    window.addEventListener('keydown', outer)
    render(<Harness />)
    act(() => void requestFind('s1'))
    fireEvent.change(find(), { target: { value: 'absent' } })
    expect(screen.getByRole('status').textContent).toBe('No matches')
    fireEvent.keyDown(find(), { key: 'Escape' })
    expect(screen.queryByRole('search')).toBeNull()
    expect(outer).not.toHaveBeenCalled()
    window.removeEventListener('keydown', outer)
  })

  it('is not offered by a transcript kept off screen', () => {
    render(<Harness hidden />)
    expect(requestFind('s1')).toBe(false)
  })
})
