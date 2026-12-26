// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_PAGE_POLICY } from '@ari/contracts/widgets'

vi.mock('electron', () => ({ protocol: { handle: vi.fn() } }))

const { SHARED_PAGE_POLICY, sharedFileResponse, sharedFileUrl } =
  await import('./shared-file-protocol')

describe('shared file protocol', () => {
  let folder: string
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'ari-shared-file-'))
  })
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('names a token, not the path, and keeps one address per file', async () => {
    const file = join(folder, 'Daily Update.docx')
    await writeFile(file, 'x')
    const url = sharedFileUrl(file)
    expect(url).toMatch(/^ari-shared-file:\/\/f\/[\w-]{24}\/Daily%20Update\.docx$/)
    expect(url).not.toContain(encodeURIComponent(folder))
    expect(sharedFileUrl(file)).toBe(url)
  })

  it('serves the bytes with the type the name implies', async () => {
    const file = join(folder, 'notes.md')
    await writeFile(file, '# Hello')
    const response = await sharedFileResponse(new Request(sharedFileUrl(file)))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(response.headers.get('content-security-policy')).toContain('sandbox')
    expect(await response.text()).toBe('# Hello')
  })

  it('answers range requests so media can seek', async () => {
    const file = join(folder, 'tone.mp3')
    await writeFile(file, '0123456789')
    const url = sharedFileUrl(file)
    const partial = await sharedFileResponse(new Request(url, { headers: { range: 'bytes=2-5' } }))
    expect(partial.status).toBe(206)
    expect(partial.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(await partial.text()).toBe('2345')
    const tail = await sharedFileResponse(new Request(url, { headers: { range: 'bytes=-3' } }))
    expect(await tail.text()).toBe('789')
    const beyond = await sharedFileResponse(new Request(url, { headers: { range: 'bytes=20-' } }))
    expect(beyond.status).toBe(416)
  })

  it('gives agent pages their own sandboxed policy and everything else none', async () => {
    const page = join(folder, 'widget.html')
    const pdf = join(folder, 'report.pdf')
    await writeFile(page, '<p>hi</p>')
    await writeFile(pdf, '%PDF-1.4')
    const html = await sharedFileResponse(new Request(sharedFileUrl(page)))
    expect(html.headers.get('content-security-policy')).toBe(SHARED_PAGE_POLICY)
    expect(SHARED_PAGE_POLICY).toContain('sandbox allow-scripts')
    const document = await sharedFileResponse(new Request(sharedFileUrl(pdf)))
    expect(document.headers.get('content-type')).toBe('application/pdf')
    expect(document.headers.get('content-security-policy')).toContain('sandbox')
  })

  it('runs a mockup under the live page rules, without Ari’s theme', async () => {
    const page = join(folder, 'calm.html')
    await writeFile(page, '<!doctype html><body style="background:#eee">hi')
    const response = await sharedFileResponse(new Request(`${sharedFileUrl(page)}?mockup`))
    expect(response.headers.get('content-security-policy')).toBe(LIVE_PAGE_POLICY)
    const html = await response.text()
    expect(html).toContain('<body style="background:#eee">hi')
    expect(html.match(/<!doctype/gi)).toHaveLength(1)
    expect(html).not.toContain('--ari-')
    const notes = join(folder, 'notes.md')
    await writeFile(notes, '# no')
    expect((await sharedFileResponse(new Request(`${sharedFileUrl(notes)}?mockup`))).status).toBe(
      415,
    )
  })

  it('refuses unknown tokens and files that are gone', async () => {
    expect((await sharedFileResponse(new Request('ari-shared-file://f/nope/x.txt'))).status).toBe(
      404,
    )
    const file = join(folder, 'gone.txt')
    await writeFile(file, 'x')
    const url = sharedFileUrl(file)
    await rm(file)
    expect((await sharedFileResponse(new Request(url))).status).toBe(404)
  })
})
