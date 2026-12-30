import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { it } from 'vitest'
import { WorkspaceWatcher } from './watcher'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function once(i: number): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ari-diag-'))
  await mkdir(join(root, 'src', 'deep'), { recursive: true })
  for (const f of ['a.ts', 'src/b.ts', 'src/deep/c.ts']) await writeFile(join(root, f), '1')
  const seen: [number, string][] = []
  let at = 0
  let lost = ''
  const w = new WorkspaceWatcher({
    recursive: true,
    debounceMs: 50,
    events: {
      onChange: (p) => p.forEach((x) => seen.push([Date.now() - at, relative(root, x)])),
      onLost: () => (lost += ' LOST'),
    },
  })
  w.watch(root)
  await sleep(400)
  seen.length = 0
  at = Date.now()
  await rm(join(root, 'src'), { recursive: true })
  await sleep(5000)
  await w.close()
  const early = seen.filter(([t]) => t <= 500).map(([, n]) => n)
  const ok = early.includes('src/b.ts') && early.includes('src/deep/c.ts')
  return `${ok ? 'ok ' : 'BAD'} ${i}${lost} ${JSON.stringify(seen)}`
}

it('loops', { timeout: 600_000 }, async () => {
  const lines: string[] = []
  for (let round = 0; round < 40; round++)
    lines.push(...(await Promise.all(Array.from({ length: 8 }, (_, i) => once(round * 8 + i)))))
  const bad = lines.filter((l) => l.startsWith('BAD'))
  console.log(`DIAG bad ${bad.length} of ${lines.length}`)
  for (const l of [...bad.slice(0, 25), ...lines.slice(0, 3)]) console.log('DIAG', l)
})
