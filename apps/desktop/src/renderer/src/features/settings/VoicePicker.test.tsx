import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { SpeechModel } from '@ari/contracts/rpc'
import { VOICE_DOWNLOADS, type LocalVoiceId } from '@ari/contracts/aria-voices'
import { VoicePicker } from './VoicePicker'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke: mocks.invoke } }))

beforeEach(() => {
  mocks.invoke.mockReset().mockResolvedValue({})
})

const kokoro = new Map([[VOICE_DOWNLOADS.kokoro, { installed: { path: '/k' } } as SpeechModel]])
function show(props: Partial<Parameters<typeof VoicePicker>[0]> = {}) {
  const onChoose = vi.fn()
  const onError = vi.fn()
  const chosen: LocalVoiceId = 'juniper'
  render(
    <VoicePicker
      chosen={chosen}
      speaking={chosen}
      installed={new Map()}
      onChoose={onChoose}
      onError={onError}
      {...props}
    />,
  )
  return { onChoose, onError }
}

it('marks the chosen voice and chooses another', () => {
  const { onChoose } = show()
  expect(screen.getByRole('radio', { name: /Juniper/ })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: /Miles/ }))
  expect(onChoose).toHaveBeenCalledExactlyOnceWith('miles')
})

it('plays a voice without choosing it, and stops it again', async () => {
  let finish!: () => void
  mocks.invoke.mockImplementation((method: string) =>
    method === 'aria.voice.preview'
      ? new Promise<void>((resolve) => (finish = resolve))
      : Promise.resolve({}),
  )
  const { onChoose } = show()
  fireEvent.click(screen.getByRole('button', { name: 'Play Harper' }))
  expect(mocks.invoke).toHaveBeenCalledWith('aria.voice.preview', { voice: 'harper' })
  fireEvent.click(screen.getByRole('button', { name: 'Stop Harper' }))
  expect(mocks.invoke).toHaveBeenCalledWith('aria.voice.stop')
  expect(screen.getByRole('button', { name: 'Play Harper' })).toBeInTheDocument()
  expect(onChoose).not.toHaveBeenCalled()
  finish()
})

it('keeps showing the voice that plays now when an earlier one ends', async () => {
  const ends: (() => void)[] = []
  mocks.invoke.mockImplementation(() => new Promise<void>((resolve) => ends.push(resolve)))
  show()
  fireEvent.click(screen.getByRole('button', { name: 'Play Harper' }))
  fireEvent.click(screen.getByRole('button', { name: 'Play Edwin' }))
  ends[0]!()
  await Promise.resolve()
  expect(screen.getByRole('button', { name: 'Stop Edwin' })).toBeInTheDocument()
  ends[1]!()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Play Edwin' })).toBeInTheDocument(),
  )
})

it('says why a voice could not be played', async () => {
  mocks.invoke.mockRejectedValue(new Error('The sound could not be played. Try again.'))
  const { onError } = show()
  fireEvent.click(screen.getByRole('button', { name: 'Play Harper' }))
  await waitFor(() =>
    expect(onError).toHaveBeenLastCalledWith('The sound could not be played. Try again.'),
  )
})

it('offers the earlier voices only to someone who has them', () => {
  show()
  expect(screen.queryByRole('radio', { name: /Heart/ })).not.toBeInTheDocument()
  show({ installed: kokoro })
  expect(screen.getByRole('radio', { name: /Heart/ })).toBeInTheDocument()
})

it('says who speaks until the chosen voice is downloaded', () => {
  show({ speaking: 'heart', installed: kokoro })
  expect(screen.getByText('She speaks as Heart until Juniper is downloaded.')).toBeInTheDocument()
})
