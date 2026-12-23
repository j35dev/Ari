// @vitest-environment node
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WaitTimes } from './wait-times'

it('gives the usual wait of the last dictations, also after a restart', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'ari-waits-')), 'speech', 'waits.json')
  const waits = new WaitTimes(path)
  await waits.add('one', 9_000)
  await waits.add('one', 200)
  expect(await waits.median('one')).toBeNull()
  await waits.add('one', 300)
  expect(await waits.median('one')).toBe(300)
  expect(await new WaitTimes(path).median('one')).toBe(300)
  for (let i = 0; i < 9; i++) await waits.add('one', 100)
  expect(await waits.median('one')).toBe(100)
  expect(await waits.median('two')).toBeNull()

  await writeFile(path, '{"one": 4')
  expect(await new WaitTimes(path).median('one')).toBeNull()
})
