import { act, render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { FileExplorer } from './FileExplorer'
import { FILE_MIME } from '../composer/drag-file'

const rpcMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  subscribe: vi.fn(() => () => undefined),
}))

vi.mock('../../lib/rpc', () => ({ rpc: rpcMocks }))

const invokeMock = rpcMocks.invoke as unknown as Mock<
  (method: string, params?: unknown) => Promise<unknown>
>

const ROOT = 'C:\\demo'
const SCOPE = { projectId: 'proj_1' }

const ROOT_ENTRIES = [
  { name: 'src', type: 'dir' as const, size: 0 },
  { name: 'README.md', type: 'file' as const, size: 42 },
  { name: '.git', type: 'dir' as const },
]

const SRC_ENTRIES = [{ name: 'main.ts', type: 'file' as const, size: 120 }]

function mockFs(): void {
  invokeMock.mockImplementation(async (method, params) => {
    if (method !== 'fs.list') throw new Error(`unexpected method: ${String(method)}`)
    const { projectId, path } = params as { projectId?: string; path: string }
    // The tree is capability-scoped: a project id plus a relative path.
    // Absolute paths must never cross IPC.
    if (projectId !== SCOPE.projectId) throw new Error('missing scope')
    if (path === '.') return structuredClone(ROOT_ENTRIES)
    if (path === 'src') return structuredClone(SRC_ENTRIES)
    throw new Error('path does not exist')
  })
}

describe('FileExplorer', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    mockFs()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('renders root entries from fs.list on mount', async () => {
    render(<FileExplorer root={ROOT} scope={SCOPE} />)

    expect(await screen.findByRole('treeitem', { name: 'src' })).toBeInTheDocument()
    expect(screen.getByRole('treeitem', { name: /^README\.md/ })).toBeInTheDocument()
    expect(screen.getByText('42 B')).toBeInTheDocument()
    expect(screen.queryByRole('treeitem', { name: '.git' })).not.toBeInTheDocument()
    expect(invokeMock).toHaveBeenCalledTimes(1)
    expect(invokeMock).toHaveBeenCalledWith('fs.list', { ...SCOPE, path: '.' })
  })

  it('discards late directory replies when the owning session changes', async () => {
    let finishOld!: (entries: typeof SRC_ENTRIES) => void
    invokeMock.mockImplementation(async (method, params) => {
      if (method !== 'fs.list') throw new Error('unexpected method')
      const { sessionId, path } = params as { sessionId: string; path: string }
      if (path === '.')
        return [
          { name: 'src', type: 'dir', size: 0 },
          { name: sessionId === 'sess_b' ? 'new-host.txt' : 'old-host.txt', type: 'file', size: 1 },
        ]
      if (path === 'src' && sessionId === 'sess_a')
        return new Promise<typeof SRC_ENTRIES>((resolve) => {
          finishOld = resolve
        })
      return [{ name: 'new-host.ts', type: 'file', size: 1 }]
    })
    const a = { sessionId: 'sess_a' }
    const b = { sessionId: 'sess_b' }
    const view = render(<FileExplorer root={ROOT} scope={a} />)
    await screen.findByRole('button', { name: 'src' })
    fireEvent.click(screen.getByRole('button', { name: 'src' }))
    view.rerender(<FileExplorer root={ROOT} scope={b} />)
    await screen.findByRole('button', { name: /^new-host\.txt/ })
    await act(async () => finishOld([{ name: 'old-secret.ts', type: 'file', size: 1 }]))
    fireEvent.click(screen.getByRole('button', { name: 'src' }))
    await screen.findByRole('button', { name: /^new-host\.ts/ })
    expect(screen.queryByRole('button', { name: /^old-secret\.ts/ })).not.toBeInTheDocument()
  })

  it('expands a directory on click, listing its path once', async () => {
    const user = userEvent.setup()
    render(<FileExplorer root={ROOT} scope={SCOPE} />)
    await screen.findByRole('treeitem', { name: /^README\.md/ })

    await user.click(screen.getByRole('button', { name: 'src' }))
    expect(await screen.findByRole('treeitem', { name: /^main\.ts/ })).toBeInTheDocument()
    expect(invokeMock).toHaveBeenCalledWith('fs.list', { ...SCOPE, path: 'src' })

    // Collapsing and re-expanding serves from cache.
    await user.click(screen.getByRole('button', { name: 'src' }))
    await user.click(screen.getByRole('button', { name: 'src' }))
    expect(await screen.findByRole('treeitem', { name: /^main\.ts/ })).toBeInTheDocument()
    expect(invokeMock).toHaveBeenCalledTimes(2)
  })

  it('refresh re-lists the root plus every expanded directory', async () => {
    const user = userEvent.setup()
    render(<FileExplorer root={ROOT} scope={SCOPE} />)
    await screen.findByRole('treeitem', { name: /^README\.md/ })
    await user.click(screen.getByRole('button', { name: 'src' }))
    await screen.findByRole('treeitem', { name: /^main\.ts/ })
    invokeMock.mockClear()

    await user.click(screen.getByRole('button', { name: 'Refresh file explorer' }))

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(2)
      expect(invokeMock).toHaveBeenNthCalledWith(1, 'fs.list', { ...SCOPE, path: '.' })
      expect(invokeMock).toHaveBeenNthCalledWith(2, 'fs.list', { ...SCOPE, path: 'src' })
    })
  })

  it('surfaces fs.list failures in an alert region', async () => {
    invokeMock.mockRejectedValue(new Error('path does not exist'))
    render(<FileExplorer root="/missing" scope={SCOPE} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('path does not exist')
  })

  it('opens a clicked file in the editor and refreshes after save', async () => {
    const user = userEvent.setup()
    invokeMock.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'fs.list') {
        const path = (params as { path: string }).path
        if (path === '.') return structuredClone(ROOT_ENTRIES)
        throw new Error('path does not exist')
      }
      if (method === 'fs.readTextFile') return { content: 'saved version', truncated: false }
      if (method === 'fs.writeTextFile') return { bytesWritten: 5 }
      throw new Error(`unexpected method: ${String(method)}`)
    })
    render(<FileExplorer root={ROOT} scope={SCOPE} />)
    await screen.findByRole('treeitem', { name: /^README\.md/ })
    invokeMock.mockClear()

    await user.click(screen.getByRole('button', { name: /^README\.md/ }))
    const buffer = await screen.findByRole('textbox', { name: 'File contents' })
    await waitFor(() => expect(buffer).toHaveValue('saved version'))
    expect(invokeMock).toHaveBeenCalledWith('fs.readTextFile', { ...SCOPE, path: 'README.md' })

    await user.type(buffer, '!')

    // Saving writes through the jailed RPC and re-lists the tree.
    invokeMock.mockClear()
    invokeMock.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'fs.list') {
        const path = (params as { path: string }).path
        if (path === '.') return structuredClone(ROOT_ENTRIES)
        throw new Error('path does not exist')
      }
      return { bytesWritten: 6 }
    })
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('fs.writeTextFile', {
        ...SCOPE,
        path: 'README.md',
        content: 'saved version!',
      }),
    )
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('fs.list', { ...SCOPE, path: '.' }))
  })

  it('keeps the tree and the open file when re-rendered with an equal scope', async () => {
    const user = userEvent.setup()
    invokeMock.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'fs.list') {
        const path = (params as { path: string }).path
        if (path === '.') return structuredClone(ROOT_ENTRIES)
        throw new Error('path does not exist')
      }
      if (method === 'fs.readTextFile') return { content: 'kept', truncated: false }
      throw new Error(`unexpected method: ${String(method)}`)
    })
    const { rerender } = render(<FileExplorer root={ROOT} scope={{ ...SCOPE }} />)
    await user.click(await screen.findByRole('button', { name: /^README.md/ }))
    const buffer = await screen.findByRole('textbox', { name: 'File contents' })
    await waitFor(() => expect(buffer).toHaveValue('kept'))
    invokeMock.mockClear()

    rerender(<FileExplorer root={ROOT} scope={{ ...SCOPE }} />)
    rerender(<FileExplorer root={ROOT} scope={{ ...SCOPE }} />)

    expect(screen.getByRole('textbox', { name: 'File contents' })).toBe(buffer)
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('file rows drag with a workspace-relative mention payload', async () => {
    render(<FileExplorer root={ROOT} scope={SCOPE} />)
    await screen.findByRole('treeitem', { name: /^README\.md/ })

    const setData = vi.fn()
    fireEvent.dragStart(screen.getByRole('button', { name: /README\.md/ }), {
      dataTransfer: { setData, effectAllowed: '' },
    })

    expect(setData).toHaveBeenCalledWith(FILE_MIME, 'README.md')
  })

  it('nested file rows carry their path below the root', async () => {
    const user = userEvent.setup()
    render(<FileExplorer root={ROOT} scope={SCOPE} />)
    await screen.findByRole('treeitem', { name: /^README\.md/ })
    await user.click(screen.getByRole('button', { name: 'src' }))
    await screen.findByRole('treeitem', { name: /^main\.ts/ })

    const setData = vi.fn()
    fireEvent.dragStart(screen.getByRole('button', { name: /main\.ts/ }), {
      dataTransfer: { setData, effectAllowed: '' },
    })

    expect(setData).toHaveBeenCalledWith(FILE_MIME, 'src\\main.ts')
  })
})
