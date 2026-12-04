import { beforeEach, expect, it } from 'vitest'
import { readProjectModels, rememberProjectModel } from './project-models'

beforeEach(() => localStorage.clear())

it('keeps newer project choices when a previous send is confirmed later', () => {
  const codex = { driverKind: 'codex' as const, modelId: 'sol', effort: 'high' }
  const claude = { driverKind: 'claude' as const, modelId: 'sonnet', effort: null }
  rememberProjectModel('project', codex, undefined, true, 20)
  rememberProjectModel('project', claude, undefined, true, 30)
  rememberProjectModel('project', { ...codex, modelId: 'astra' }, undefined, true, 10)
  expect(readProjectModels('project')).toMatchObject({
    driverKind: 'claude',
    models: { codex: { modelId: 'sol' }, claude: { modelId: 'sonnet' } },
  })
})
