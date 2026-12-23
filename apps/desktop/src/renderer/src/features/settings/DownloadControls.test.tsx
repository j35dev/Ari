import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SpeechProgress } from '@ari/contracts/rpc'
import { DownloadControls, amountLabel, paceLabel } from './DownloadControls'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  progress: {} as Record<string, SpeechProgress>,
}))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke: mocks.invoke } }))
vi.mock('../speech/useSpeech', () => ({ useSpeech: () => ({ progress: mocks.progress }) }))

const frame = (over: Partial<SpeechProgress>): SpeechProgress => ({
  id: 'tiny',
  phase: 'downloading',
  received: 200_000_000,
  total: 800_000_000,
  ...over,
})
beforeEach(() => {
  mocks.progress = {}
  mocks.invoke.mockReset().mockResolvedValue({})
})
afterEach(() => vi.useRealTimers())

it('starts a download', async () => {
  render(<DownloadControls id="tiny" name="Tiny" />)
  fireEvent.click(screen.getByRole('button', { name: 'Download Tiny' }))
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith('speech.download', { modelId: 'tiny' }),
  )
})

it('shows amount, speed and time left, and pauses or cancels', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  mocks.progress = { tiny: frame({}) }
  const view = render(<DownloadControls id="tiny" name="Tiny" />)
  expect(screen.getByRole('status')).toHaveTextContent('200 of 800 MB')
  vi.advanceTimersByTime(2_000)
  mocks.progress = { tiny: frame({ received: 210_000_000 }) }
  view.rerender(<DownloadControls id="tiny" name="Tiny" />)
  expect(screen.getByRole('status')).toHaveTextContent(
    /210 of 800 MB · [45]\.\d MB\/s · 2 min left/,
  )
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '26')
  fireEvent.click(screen.getByRole('button', { name: 'Pause Tiny' }))
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith('speech.pause', { modelId: 'tiny' }),
  )
  await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel Tiny' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Cancel Tiny' }))
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith('speech.cancel', { modelId: 'tiny' }),
  )
})

it('offers Resume and Remove for a paused download', async () => {
  mocks.progress = { tiny: frame({ phase: 'paused' }) }
  const resume = vi.fn().mockResolvedValue({})
  render(<DownloadControls id="tiny" name="Tiny" onDownload={resume} />)
  expect(screen.getByRole('status')).toHaveTextContent('Paused · 200 of 800 MB')
  fireEvent.click(screen.getByRole('button', { name: 'Resume Tiny' }))
  expect(resume).toHaveBeenCalledOnce()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove Tiny' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Remove Tiny' }))
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith('speech.cancel', { modelId: 'tiny' }),
  )
})

it('keeps what arrived after a failure and says what happened', () => {
  mocks.progress = {
    tiny: frame({ phase: 'error', error: 'The connection was lost. Resume to carry on.' }),
  }
  const view = render(<DownloadControls id="tiny" name="Tiny" />)
  expect(screen.getByRole('alert')).toHaveTextContent('The connection was lost')
  expect(screen.getByRole('button', { name: 'Resume Tiny' })).toBeEnabled()
  mocks.progress = { tiny: frame({ phase: 'error', received: 0, error: 'Download failed (404).' }) }
  view.rerender(<DownloadControls id="tiny" name="Tiny" />)
  expect(screen.getByRole('button', { name: 'Retry Tiny' })).toBeEnabled()
})

it('writes amounts and pace the way people read them', () => {
  expect(amountLabel(400_000_000, 1_200_000_000)).toBe('0.4 of 1.2 GB')
  expect(paceLabel(null, 1)).toBe('')
  expect(paceLabel(12_000_000, 60_000_000)).toBe('12 MB/s · under a minute left')
  expect(paceLabel(50_000, 900_000_000)).toBe('50 KB/s · 5 h left')
})
