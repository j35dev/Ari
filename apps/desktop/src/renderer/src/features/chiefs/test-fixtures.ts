import type { Chief, ChiefCard, ChiefView } from '@ari/contracts/chiefs'

export function chiefFixture(patch: Partial<Chief> = {}): Chief {
  return {
    id: 'chief_rhea01',
    projectId: 'proj-ari',
    name: 'Rhea',
    look: { shape: 'round', colour: 7 },
    driverKind: 'claude',
    modelId: 'opus',
    effort: null,
    agents: null,
    permissionMode: 'full',
    instructions: '',
    maxAgents: 3,
    sessionId: 'sess_rhea',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

export function chiefViewFixture(
  patch: Partial<ChiefView> = {},
  chief: Partial<Chief> = {},
): ChiefView {
  return {
    chief: chiefFixture(chief),
    projectName: 'Ari',
    projectAvailable: true,
    rule: 'enforced',
    status: 'idle',
    line: null,
    lineAt: null,
    counts: { planned: 0, working: 0, 'needs-you': 0, done: 0 },
    ...patch,
  }
}

export function cardFixture(patch: Partial<ChiefCard> = {}): ChiefCard {
  return {
    id: 'task_1',
    column: 'working',
    title: 'Speed up search',
    agent: { driverKind: 'claude', modelId: 'sonnet', effort: null },
    sessionId: 'sess_search',
    state: 'working',
    status: 'Working',
    ...patch,
  }
}
