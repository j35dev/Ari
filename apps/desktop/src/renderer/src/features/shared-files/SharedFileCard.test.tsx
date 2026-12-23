import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SharedFiles } from './SharedFileCard'
import { closeSharedFile, SharedFileOpener, useOpenedSharedFile } from './shared-file-store'
import { parseDelimited } from '@ari/ui/delimited'
import {
  closeImageViewer,
  closeSite,
  useImageViewer,
  useOpenedSite,
} from '../media-viewer/media-viewer-store'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))

function Opened() {
  const file = useOpenedSharedFile()
  return <output data-testid="opened">{file ? `${file.name}|${file.title ?? ''}` : ''}</output>
}

function Viewer() {
  const gallery = useImageViewer()
  const site = useOpenedSite()
  return (
    <>
      <output data-testid="viewer">{gallery?.items[gallery.index]?.key ?? ''}</output>
      <output data-testid="site">{site?.name ?? ''}</output>
    </>
  )
}

const found = (path: string) => ({
  found: true,
  url: `ari-shared-file://f/t/${encodeURIComponent(path)}`,
  name: path.split('/').at(-1),
  path: `C:/work/${path}`,
  size: 2048,
  modifiedAt: 1,
})

beforeEach(() => {
  invoke.mockReset()
  closeSharedFile()
  closeImageViewer()
  closeSite()
})

describe('SharedFiles', () => {
  it('shows a document as a card and opens it in the preview panel', async () => {
    invoke.mockImplementation(async (method: string, params: { path: string }) =>
      method === 'sharedFile.resolve' ? found(params.path) : { opened: true },
    )
    render(
      <>
        <SharedFiles source="out/BKRM_V9_Daily_Update_2026-11-18.docx" pending={false} />
        <Opened />
      </>,
    )
    expect(screen.getByText('BKRM V9 Daily Update 2026 11 18')).toBeInTheDocument()
    expect(screen.getByText('Document · DOCX')).toBeInTheDocument()
    await userEvent.click(
      await screen.findByRole('button', { name: 'BKRM V9 Daily Update 2026 11 18' }),
    )
    expect(screen.getByTestId('opened')).toHaveTextContent('BKRM_V9_Daily_Update_2026-11-18.docx')

    await userEvent.click(screen.getByRole('button', { name: /Show .* in folder/ }))
    expect(invoke).toHaveBeenCalledWith('shell.openLocalFile', {
      path: 'C:/work/out/BKRM_V9_Daily_Update_2026-11-18.docx',
      reveal: true,
    })
  })

  it('opens an image in the viewer and a web page on the stage, not the side panel', async () => {
    invoke.mockImplementation(async (method: string, params: { path: string }) =>
      method === 'sharedFile.resolve' ? found(params.path) : { opened: true },
    )
    render(
      <>
        <SharedFiles source={'out/hero.png\nsite/index.html'} pending={false} />
        <Opened />
        <Viewer />
      </>,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Open hero' }))
    expect(screen.getByTestId('viewer')).toHaveTextContent('file:out/hero.png')
    expect(screen.getByTestId('opened')).toHaveTextContent('')

    await userEvent.click(await screen.findByRole('button', { name: 'index' }))
    expect(screen.getByTestId('site')).toHaveTextContent('index.html')
    expect(screen.getByTestId('opened')).toHaveTextContent('')
  })

  it('opens through a surface’s own opener instead of the workspace panel', async () => {
    invoke.mockImplementation(async (_method: string, params: { path: string }) =>
      found(params.path),
    )
    const own = vi.fn()
    render(
      <>
        <SharedFileOpener.Provider value={own}>
          <SharedFiles source="shots/home.png" pending={false} />
        </SharedFileOpener.Provider>
        <Opened />
      </>,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Open home' }))
    expect(own).toHaveBeenCalledWith(expect.objectContaining({ name: 'home.png' }))
    expect(screen.getByTestId('opened')).toBeEmptyDOMElement()
  })

  it('keeps images and web pages in a surface’s own opener', async () => {
    invoke.mockImplementation(async (_method: string, params: { path: string }) =>
      found(params.path),
    )
    const own = vi.fn()
    render(
      <>
        <SharedFileOpener.Provider value={own}>
          <SharedFiles source="site/index.html" pending={false} />
        </SharedFileOpener.Provider>
        <Viewer />
      </>,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'index' }))
    expect(own).toHaveBeenCalledWith(expect.objectContaining({ name: 'index.html' }))
    expect(screen.getByTestId('site')).toBeEmptyDOMElement()
  })

  it('uses the title the agent gave', async () => {
    invoke.mockImplementation(async (_method: string, params: { path: string }) =>
      found(params.path),
    )
    render(<SharedFiles source='{"path": "a/q3.xlsx", "title": "Q3 numbers"}' pending={false} />)
    expect(screen.getByText('Q3 numbers')).toBeInTheDocument()
    expect(screen.getByText('Spreadsheet · XLSX')).toBeInTheDocument()
  })

  it('says when a file is not there and offers nothing to click', async () => {
    invoke.mockResolvedValue({
      found: false,
      reason: 'The file or folder could not be found or accessed.',
    })
    render(<SharedFiles source="gone.pdf" pending={false} />)
    expect(await screen.findByText('Not available')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('gives audio a play button in the card', async () => {
    invoke.mockImplementation(async (_method: string, params: { path: string }) =>
      found(params.path),
    )
    render(<SharedFiles source="sounds/chime.wav" pending={false} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play chime' })).toBeEnabled())
    expect(screen.getByRole('slider', { name: 'Seek chime' })).toBeInTheDocument()
  })

  it('waits for a line to finish while the reply streams', () => {
    invoke.mockReturnValue(new Promise(() => undefined))
    const { container } = render(<SharedFiles source="out/rep" pending />)
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(container.querySelector('.animate-pulse')).not.toBeNull()
  })
})

describe('parseDelimited', () => {
  it('keeps quoted separators, quotes and line breaks inside a field', () => {
    expect(parseDelimited('\uFEFFname,note\r\n"Doe, J","said ""hi""\nthen left"\n', ',')).toEqual([
      ['name', 'note'],
      ['Doe, J', 'said "hi"\nthen left'],
    ])
    expect(parseDelimited('a\tb\n1\t2', '\t')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
  })
})
