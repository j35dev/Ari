import { expect, it } from 'vitest'
import { groupRepositories } from '../machines/repository-groups'
import { isTriagePath, TRIAGE_GROUP_ID, TRIAGE_GROUP_KEY } from './triage-group'

const id = `triage_${'a'.repeat(32)}`

it('knows the folders Ari makes for a triage', () => {
  expect(isTriagePath(`C:\\Users\\me\\AppData\\Roaming\\Ari\\triage\\workspaces\\${id}`)).toBe(true)
  expect(isTriagePath(`/home/me/.config/Ari/triage/workspaces/${id}/fix`)).toBe(true)
  expect(isTriagePath('/home/me/code/triage')).toBe(false)
})

it('names the group the way the sidebar groups repositories', () => {
  const [group] = groupRepositories([
    {
      hostId: 'local',
      hostName: 'This PC',
      projectId: 'p1',
      name: 'Ari Triage',
      checkoutLabel: 'one',
      local: true,
      repository: { canonicalKey: TRIAGE_GROUP_KEY },
    },
  ])
  expect(group?.id).toBe(TRIAGE_GROUP_ID)
})
