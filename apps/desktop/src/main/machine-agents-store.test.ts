// @vitest-environment node
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { MachineAgentsStore } from './machine-agents-store'
import { useTempDirs } from './testing/temp-dirs'

const temporary = useTempDirs()

it('allows nothing until the user does, and remembers it', () => {
  const path = join(temporary('ari-machine-agents-store-'), 'machines', 'agents.json')
  const store = new MachineAgentsStore(path)
  expect(store.allows('sandbox')).toBe(false)
  store.setAllowed('sandbox', true)
  store.addRemoval({ machineId: 'sandbox', sessionId: 'sess_1' })
  store.addRemoval({ machineId: 'sandbox', sessionId: 'sess_1' })
  const again = new MachineAgentsStore(path)
  expect(again.allows('sandbox')).toBe(true)
  expect(again.allows('other')).toBe(false)
  expect(again.removals()).toEqual([{ machineId: 'sandbox', sessionId: 'sess_1' }])
  again.setAllowed('sandbox', false)
  again.dropRemoval('sess_1')
  const last = new MachineAgentsStore(path)
  expect([last.allows('sandbox'), last.removals()]).toEqual([false, []])
})

it('allows nothing when its file is damaged', () => {
  const path = join(temporary('ari-machine-agents-store-'), 'agents.json')
  writeFileSync(path, '{"version":1,"allowed":["sandbox"]')
  expect(new MachineAgentsStore(path).allows('sandbox')).toBe(false)
})
