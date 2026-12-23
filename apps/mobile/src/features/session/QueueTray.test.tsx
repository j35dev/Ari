// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { QueuedMessage } from '@ari/contracts/attachments'
import { QueueTray } from './QueueTray'

afterEach(cleanup)
const waiting = (...texts: string[]): QueuedMessage[] =>
  texts.map((text) => ({ text, attachments: [] }))

it('takes no room when nothing waits', () => {
  expect(render(<QueueTray queued={[]} sending={[]} />).container.childElementCount).toBe(0)
})
it('shows what waits, marks the next one, and offers only what the computer can do', () => {
  render(<QueueTray queued={waiting('First', 'Second')} sending={[]} />)
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'NextFirst',
    'Second',
  ])
  expect(screen.queryAllByRole('button')).toEqual([])
})
it('folds more than two into one line', () => {
  render(<QueueTray queued={waiting('First', 'Second', 'Third')} sending={[]} />)
  expect(screen.queryByRole('list')).toBeNull()
  const line = screen.getByRole('button', { name: /3 waiting/ })
  expect(line.textContent).toContain('First')
  fireEvent.click(line)
  expect(screen.getAllByRole('listitem')).toHaveLength(3)
})
it('acts on one message at a time', async () => {
  let done!: () => void
  const onRemove = vi.fn(() => new Promise<void>((resolve) => (done = resolve)))
  const onSendNow = vi.fn(async () => {})
  const queued = waiting('First', 'Second')
  render(<QueueTray queued={queued} sending={[]} onSendNow={onSendNow} onRemove={onRemove} />)
  fireEvent.click(screen.getByRole('button', { name: 'Remove: Second' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send now: First' }))
  expect(onRemove).toHaveBeenCalledExactlyOnceWith(queued[1])
  expect(onSendNow).not.toHaveBeenCalled()
  done()
  const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send now: First' })
  await waitFor(() => expect(send.disabled).toBe(false))
  fireEvent.click(send)
  expect(onSendNow).toHaveBeenCalledWith(queued[0])
})
it('names another chat’s message and leaves it to that chat', () => {
  render(
    <QueueTray
      queued={[{ text: 'Done', attachments: [], origin: { kind: 'session', sessionId: 'child' } }]}
      sending={[]}
      titleOf={() => 'Fix the tests'}
      onRemove={vi.fn()}
    />,
  )
  expect(screen.getByRole('listitem').textContent).toBe('NextFix the testsDone')
  expect(screen.queryByRole('button')).toBeNull()
})
