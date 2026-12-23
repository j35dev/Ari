// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Message } from '@ari/contracts/message'
import { Conversation } from '../session/Conversation'
import { OpenFileContext } from './chat-files'
import { FileScreen } from './FileScreen'
import { contained } from './contained-page'

const files: Record<string, string> = {
  'a.png': 'png',
  'drawing.svg': '<svg onload="alert(1)"/>',
  'page.html': '<h1>Hi</h1><script src="https://cdn.example/x.js"></script>',
  'notes.md': '# Notes\n\n<script>alert(1)</script>',
}
let offered = true
const query = vi.fn(async (op: string, params: Record<string, unknown> = {}) => {
  if (op === 'attachments.read')
    return {
      attachment: { id: '1', name: 'p', mimeType: 'image/png', dataBase64: btoa('png') },
      error: null,
    }
  const text = files[String(params['path'])]
  if (text === undefined) return { file: null, error: 'This file is no longer on your computer.' }
  return {
    file: {
      name: params['path'],
      mimeType: 'text/html',
      size: text.length,
      modifiedAt: 1,
      offset: 0,
      dataBase64: btoa(text),
      nextOffset: null,
    },
    error: null,
  }
})
const session = {
  query,
  supports: (op: string) => op !== 'sharedFile.read' || offered,
}
vi.mock('../../lib/app-state', () => ({ useApp: () => ({ session, connection: 'connected' }) }))

const made: string[] = []
const revoked: string[] = []
beforeEach(() => {
  offered = true
  made.length = 0
  revoked.length = 0
  let next = 0
  URL.createObjectURL = () => {
    const url = `blob:${++next}`
    made.push(url)
    return url
  }
  URL.revokeObjectURL = (url) => void revoked.push(url)
})
afterEach(cleanup)

const message = (id: string, role: 'user' | 'assistant', parts: Message['parts']): Message => ({
  id,
  sessionId: 's',
  turnId: null,
  role,
  createdAt: 1,
  parts,
})
const shares = (...paths: string[]): string => `\`\`\`ari-file\n${paths.join('\n')}\n\`\`\``
const chat = [
  message('u', 'user', [
    { type: 'image', attachmentId: '1', name: 'photo.png' } as Message['parts'][number],
  ]),
  message('a', 'assistant', [{ type: 'text', text: shares('a.png', 'notes.md', 'drawing.svg') }]),
]

it('opens a picture over the chat, among the chat’s others, and Back puts it away', async () => {
  render(
    <OpenFileContext value={vi.fn()}>
      <Conversation messages={chat} sessionId="s" />
    </OpenFileContext>,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Open photo.png' }))
  expect(await screen.findByRole('dialog', { name: 'photo.png' })).toBeTruthy()
  expect(screen.getByText('1 of 3')).toBeTruthy()
  fireEvent.keyDown(document, { key: 'ArrowRight' })
  expect(screen.getByRole('dialog', { name: 'a.png' })).toBeTruthy()
  history.back()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('never gives a drawing an address that could open as a page of this app', async () => {
  render(
    <OpenFileContext value={vi.fn()}>
      <Conversation messages={chat} sessionId="s" />
    </OpenFileContext>,
  )
  const drawing = await screen.findByAltText('drawing.svg')
  expect(drawing.tagName).toBe('IMG')
  expect(drawing.getAttribute('src')).toMatch(/^data:image\/svg\+xml/)
})

it('lets go of its pictures when the chat closes', async () => {
  const { unmount } = render(<Conversation messages={chat} sessionId="s" />)
  await screen.findByAltText('photo.png')
  unmount()
  expect(revoked).toEqual(made)
})

it('opens a shared file by the exact path the reply gave', () => {
  const open = vi.fn()
  render(
    <OpenFileContext value={open}>
      <Conversation messages={chat} sessionId="s" />
    </OpenFileContext>,
  )
  fireEvent.click(screen.getByRole('button', { name: /notes/ }))
  expect(open).toHaveBeenCalledWith({ sessionId: 's', path: 'notes.md' })
})

it('only names a file when the computer cannot hand it over yet', () => {
  offered = false
  render(
    <OpenFileContext value={vi.fn()}>
      <Conversation messages={chat} sessionId="s" />
    </OpenFileContext>,
  )
  expect(screen.queryByRole('button', { name: /notes/ })).toBeNull()
  expect(screen.getAllByText('Open it on your computer')).toHaveLength(3)
})

it('draws a shared web page in a frame of its own, with nothing from outside', async () => {
  render(<FileScreen opened={{ sessionId: 's', path: 'page.html' }} onBack={vi.fn()} />)
  const frame = await screen.findByTitle('page.html')
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
  const source = frame.getAttribute('srcdoc') ?? ''
  expect(source.indexOf('Content-Security-Policy')).toBeLessThan(source.indexOf('<h1>'))
  expect(source).toContain("connect-src 'none'")
  expect(screen.getByText('Parts that load from the internet are left out here.')).toBeTruthy()
  expect(contained('<p>Plain</p>').reachesOut).toBe(false)
})

it('reads a document without running what is in it', async () => {
  const { container } = render(
    <FileScreen opened={{ sessionId: 's', path: 'notes.md' }} onBack={vi.fn()} />,
  )
  expect(await screen.findByRole('heading', { name: 'Notes', level: 1 })).toBeTruthy()
  expect(container.querySelector('script')).toBeNull()
})

it('says what the computer said when a file is gone, and offers to try again', async () => {
  render(<FileScreen opened={{ sessionId: 's', path: 'gone.pdf' }} onBack={vi.fn()} />)
  expect((await screen.findByRole('alert')).textContent).toBe(
    'This file is no longer on your computer.',
  )
  const asked = query.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(query.mock.calls.length).toBe(asked + 1))
})
