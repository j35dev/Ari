import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatFiles } from './chat-attachments'
import { BotComposer } from './BotComposer'

vi.mock('../../composer/SpeechButton', () => ({ SpeechButton: () => null }))

const document = { name: 'release notes.pdf', path: 'D:\\Documents\\release notes.pdf' }
const image = () => new File(['image bytes'], 'capture.png', { type: 'image/png' })
const pdf = () => new File(['pdf bytes'], document.name, { type: 'application/pdf' })

beforeEach(() => {
  vi.stubGlobal('ari', {
    filePath: (file: File) => (file.name === document.name ? document.path : ''),
  })
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => vi.unstubAllGlobals())

function composer(
  onSend = vi.fn<(text: string, files: ChatFiles) => Promise<boolean>>().mockResolvedValue(true),
) {
  const view = render(
    <BotComposer placeholder="Message Scout" running={false} onSend={onSend} onStop={vi.fn()} />,
  )
  return { ...view, input: screen.getByRole('textbox', { name: 'Message Scout' }), onSend }
}

it('pastes clipboard images and documents as removable attachments', async () => {
  const { input, onSend } = composer()
  const capture = image()
  const pasted = fireEvent.paste(input, { clipboardData: { files: [capture, pdf()] } })

  expect(pasted).toBe(false)
  expect(screen.getByAltText('capture.png')).toBeInTheDocument()
  expect(
    within(screen.getByRole('list', { name: 'Attached documents' })).getByText(document.name),
  ).toBeInTheDocument()
  expect(input).toHaveValue('')
  await userEvent.click(screen.getByRole('button', { name: 'Remove ' + document.name }))
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(onSend).toHaveBeenCalledWith('', { images: [capture], documents: [] })
  await waitFor(() => expect(screen.queryByAltText('capture.png')).not.toBeInTheDocument())
})

it('accepts a document drop anywhere in the composer and keeps it after a failed send', async () => {
  const onSend = vi
    .fn<(text: string, files: ChatFiles) => Promise<boolean>>()
    .mockResolvedValue(false)
  const { input, container } = composer(onSend)
  const panel = container.querySelector('.bot-chat-composer')
  const attach = screen.getByRole('button', { name: 'Attach files' })
  const dataTransfer = { types: ['Files'], files: [pdf()], dropEffect: 'none' }
  fireEvent.change(input, { target: { value: 'Check the rollout.' } })
  fireEvent.dragEnter(attach, { dataTransfer })
  expect(panel).toHaveAttribute('data-file-drop')
  expect(fireEvent.dragOver(attach, { dataTransfer })).toBe(false)
  expect(dataTransfer.dropEffect).toBe('copy')
  expect(fireEvent.drop(attach, { dataTransfer })).toBe(false)
  expect(panel).not.toHaveAttribute('data-file-drop')

  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(onSend).toHaveBeenCalledWith('Check the rollout.', { images: [], documents: [document] })
  await waitFor(() => expect(input).toHaveValue('Check the rollout.'))
  expect(screen.getByRole('button', { name: 'Remove ' + document.name })).toBeInTheDocument()
})

it('falls back to clipboard file items and lets ordinary text paste through', () => {
  const { input } = composer()
  expect(fireEvent.paste(input, { clipboardData: { files: [], items: [] } })).toBe(true)

  const capture = image()
  expect(
    fireEvent.paste(input, {
      clipboardData: { files: [], items: [{ kind: 'file', getAsFile: () => capture }] },
    }),
  ).toBe(false)
  expect(screen.getByAltText('capture.png')).toBeInTheDocument()
})

it('uses the same attachment handling for files selected with the picker', () => {
  const { container } = composer()
  const picker = container.querySelector('input[type="file"]')!
  expect(picker).not.toHaveAttribute('accept')
  fireEvent.change(picker, { target: { files: [image(), pdf()] } })
  expect(screen.getByAltText('capture.png')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Remove ' + document.name })).toBeInTheDocument()
})
