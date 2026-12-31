import { expect, it } from 'vitest'
import {
  canSwitchProvider,
  isHelmProjectLead,
  isHelmProjectSession,
  visibleProjects,
  visibleSessions,
} from './helm'

it('keeps Aria outside project navigation and recognizes only its persistent project leads', () => {
  expect(visibleProjects([{ id: 'helm' }, { id: 'project' }])).toEqual([{ id: 'project' }])
  expect(visibleSessions([{ projectId: 'helm' }, { projectId: 'project' }])).toEqual([
    { projectId: 'project' },
  ])
  const lead = { projectId: 'project', lead: true, createdBy: { kind: 'session' } }
  expect(isHelmProjectLead(lead)).toBe(true)
  expect(canSwitchProvider(lead)).toBe(true)
  const direct = { projectId: 'project', createdBy: { kind: 'session' } }
  expect(isHelmProjectSession(direct)).toBe(true)
  expect(isHelmProjectLead(direct)).toBe(false)
  expect(canSwitchProvider(direct)).toBe(true)
  expect(canSwitchProvider({ projectId: 'helm' })).toBe(true)
  for (const other of [
    null,
    { ...lead, parentSessionId: 'parent' },
    { ...lead, projectId: 'helm' },
  ]) {
    expect(isHelmProjectLead(other)).toBe(false)
    expect(canSwitchProvider(other)).toBe(other?.projectId === 'helm')
  }
  // A lead the user started is not Aria's, but may be a Chief, whose provider can change.
  const own = { ...lead, createdBy: { kind: 'human' } }
  expect(isHelmProjectLead(own)).toBe(false)
  expect(canSwitchProvider(own)).toBe(true)
  expect(canSwitchProvider({ projectId: 'project', createdBy: { kind: 'human' } })).toBe(false)
})

it('hides every bot home, and lets bots coordinate the way Aria does', async () => {
  const { isCoordinatorSession, isHiddenProjectId } = await import('./helm')
  const { isBotProjectId, isBotSession } = await import('./bots')
  const projects = [{ id: 'helm' }, { id: 'bot_abc123' }, { id: 'proj_1' }, { id: 'robot_x' }]
  expect(visibleProjects(projects)).toEqual([{ id: 'proj_1' }, { id: 'robot_x' }])
  const sessions = [
    { projectId: 'bot_abc123', id: 'chat' },
    { projectId: 'bot_abc123', id: 'thread', parentSessionId: null },
    { projectId: 'helm', id: 'aria' },
    { projectId: 'proj_1', id: 'work' },
  ]
  expect(visibleSessions(sessions).map((session) => session.id)).toEqual(['work'])
  expect(isHiddenProjectId('bot_abc123')).toBe(true)
  expect(isHiddenProjectId('helm')).toBe(true)
  expect(isHiddenProjectId('proj_bot_1')).toBe(false)
  expect(isHiddenProjectId(null)).toBe(false)
  expect(isBotProjectId('bot_abc123')).toBe(true)
  expect(isBotSession({ projectId: 'helm' })).toBe(false)
  expect(isCoordinatorSession({ projectId: 'bot_abc123' })).toBe(true)
  expect(isCoordinatorSession({ projectId: 'helm' })).toBe(true)
  expect(isCoordinatorSession({ projectId: 'proj_1' })).toBe(false)
  // A bot's brain can change, so its chat may switch provider.
  expect(canSwitchProvider({ projectId: 'bot_abc123' })).toBe(true)
  // A bot's own chat or thread is never mistaken for work started in a project.
  expect(isHelmProjectSession({ projectId: 'bot_abc123', createdBy: { kind: 'session' } })).toBe(false)
  expect(isHelmProjectSession({ projectId: 'proj_1', createdBy: { kind: 'session' } })).toBe(true)
})
