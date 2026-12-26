import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateWatcher } from './watcher'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ari-bot-watcher-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  )
})

describe('evaluateWatcher', () => {
  it('captures baseline on first URL check and skips when unchanged', async () => {
    let html = '<html><body><h1>Price: $99</h1><script>var t=1</script></body></html>'
    const fakeFetch = (async () =>
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch

    const first = await evaluateWatcher(
      { kind: 'url', target: 'https://example.com/item' },
      null,
      process.cwd(),
      fakeFetch,
    )
    expect(first.changed).toBe(true)
    expect(first.hash).toBeTruthy()

    // Script churn alone should not trigger a change.
    html = '<html><body><h1>Price: $99</h1><script>var t=2</script></body></html>'
    const second = await evaluateWatcher(
      { kind: 'url', target: 'https://example.com/item' },
      first.hash,
      process.cwd(),
      fakeFetch,
    )
    expect(second.changed).toBe(false)
    expect(second.detail).toContain('0 tokens')

    // Visible content change triggers.
    html = '<html><body><h1>Price: $79</h1></body></html>'
    const third = await evaluateWatcher(
      { kind: 'url', target: 'https://example.com/item' },
      first.hash,
      process.cwd(),
      fakeFetch,
    )
    expect(third.changed).toBe(true)
    expect(third.hash).not.toBe(first.hash)
  })

  it('detects file content changes', async () => {
    const dir = await tempDir()
    const file = join(dir, 'notes.md')
    await writeFile(file, 'hello', 'utf8')

    const first = await evaluateWatcher({ kind: 'file', target: file }, null, dir)
    expect(first.changed).toBe(true)

    const second = await evaluateWatcher({ kind: 'file', target: file }, first.hash, dir)
    expect(second.changed).toBe(false)

    await writeFile(file, 'hello world', 'utf8')
    const third = await evaluateWatcher({ kind: 'file', target: file }, first.hash, dir)
    expect(third.changed).toBe(true)
  })
})
