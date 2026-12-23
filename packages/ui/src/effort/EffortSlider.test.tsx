import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EffortSlider, type EffortLevel } from './EffortSlider'

const LEVELS: EffortLevel[] = [
  { id: 'high', label: 'High', current: true },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' },
]

function setup(props: Partial<Parameters<typeof EffortSlider>[0]> = {}) {
  const onSelect = vi.fn()
  const onStep = vi.fn()
  render(
    <EffortSlider
      size="compact"
      options={LEVELS}
      selected="low"
      onSelect={onSelect}
      onStep={onStep}
      {...props}
    />,
  )
  const track = screen.getByRole('slider', { name: 'Effort' })
  // 15px of padding at each end leaves 200px of travel.
  track.getBoundingClientRect = () => new DOMRect(0, 0, 230, 32)
  return { track, onSelect, onStep }
}

/** jsdom's own pointer events carry no position. */
const pointer = (track: HTMLElement, type: string, clientX: number, button = 0) =>
  fireEvent(track, new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button }))

describe('EffortSlider', () => {
  it('chooses the level under a click on the track', () => {
    const { track, onSelect } = setup()
    pointer(track, 'pointerdown', 210)
    expect(onSelect).not.toHaveBeenCalled()
    pointer(track, 'pointerup', 210)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('high')
  })

  it('follows a drag and chooses once, on letting go', () => {
    const { track, onSelect, onStep } = setup()
    pointer(track, 'pointerdown', 16)
    pointer(track, 'pointermove', 110)
    expect(track).toHaveAttribute('aria-valuetext', 'Medium')
    pointer(track, 'pointermove', 400)
    expect(track).toHaveAttribute('aria-valuetext', 'High')
    pointer(track, 'pointermove', 120)
    pointer(track, 'pointerup', 120)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('medium')
    expect(onStep).toHaveBeenCalledTimes(3)
  })

  it('ignores the right button', () => {
    const { track, onSelect } = setup()
    pointer(track, 'pointerdown', 210, 2)
    pointer(track, 'pointerup', 210, 2)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('does nothing while disabled', () => {
    const { track, onSelect } = setup({ disabled: true })
    pointer(track, 'pointerdown', 210)
    pointer(track, 'pointerup', 210)
    fireEvent.keyDown(track, { key: 'End' })
    expect(onSelect).not.toHaveBeenCalled()
    expect(track).toHaveAttribute('aria-disabled', 'true')
    expect(track).toHaveAttribute('tabindex', '-1')
  })

  it.each([
    ['ArrowRight', 'high'],
    ['ArrowUp', 'high'],
    ['ArrowLeft', 'low'],
    ['ArrowDown', 'low'],
    ['Home', 'low'],
    ['End', 'high'],
  ])('moves with %s', (key, level) => {
    const { track, onSelect } = setup({ selected: 'medium' })
    fireEvent.keyDown(track, { key })
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(level)
  })

  it("rests at the agent's own level under its own name until one is chosen", () => {
    const { track, onSelect } = setup({ selected: null, unsetLabel: 'Agent default' })
    expect(track).toHaveAttribute('aria-valuetext', 'Agent default')
    expect(track).toHaveAttribute('aria-valuenow', '2')
    // Clicking where it rests makes that level the choice.
    pointer(track, 'pointerdown', 210)
    pointer(track, 'pointerup', 210)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('high')
  })

  it('is not there with nothing to choose between', () => {
    render(<EffortSlider options={LEVELS.slice(0, 1)} selected="high" onSelect={vi.fn()} />)
    expect(screen.queryByRole('slider')).toBeNull()
  })
})
