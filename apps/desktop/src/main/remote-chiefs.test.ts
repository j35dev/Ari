import { describe, expect, it, vi } from 'vitest'
import type { Chief, ChiefView } from '@ari/contracts/chiefs'
import type { RemoteChiefCommand } from '@ari/contracts/remote'
import {
  executeRemoteChief,
  queryRemoteChiefs,
  type ChiefAccess,
  type RemoteChiefsHost,
} from './remote-chiefs'

function view(id: string, projectId: string, patch: Partial<Chief> = {}): ChiefView {
  return {
    chief: {
      id,
      projectId,
      name: 'Atlas',
      look: { shape: 'gem', colour: 2 },
      driverKind: 'claude',
      modelId: 'model-a',
      effort: null,
      agents: null,
      permissionMode: 'full',
      instructions: 'Run the tests first.',
      maxAgents: 3,
      sessionId: `sess_${id}`,
      createdAt: 1,
      updatedAt: 1,
      ...patch,
    },
    projectName: 'Harbor',
    projectAvailable: true,
    rule: 'enforced',
    status: 'working',
    line: 'Checking the results',
    lineAt: 2,
    counts: { planned: 0, working: 1, 'needs-you': 0, done: 0 },
  }
}
const MINE = view('chief_mine01', 'proj_1')
const THEIRS = view('chief_theirs', 'proj_9')
const board = { planned: [], working: [], 'needs-you': [], done: [] }

function chiefsHost() {
  return {
    enabled: true,
    list: vi.fn(async () => [MINE, THEIRS]),
    mark: async <T>(rows: T[]) => rows,
    board: vi.fn(async () => board),
    open: vi.fn(async () => ({ ...MINE.chief, sessionId: 'sess_again' })),
    create: vi.fn(async () => MINE),
    update: vi.fn(async () => MINE),
    remove: vi.fn(async () => ({ removed: true as const, sessionId: 'sess_chief_mine01' })),
  } satisfies RemoteChiefsHost
}
/** A device granted one project of the two. */
function access(patch: Partial<ChiefAccess> = {}): ChiefAccess {
  return {
    reaches: (projectId) => projectId === 'proj_1',
    hasProject: async () => true,
    chatOpen: async () => true,
    checkBrain: async ({ modelId }) =>
      modelId === 'gone'
        ? { ok: false, code: 'unsupported_capability', message: 'Selected model is unavailable.' }
        : { ok: true, modelId },
    ...patch,
  }
}
const command = (fields: object): RemoteChiefCommand =>
  ({ clientCommandId: 'cmd', idempotencyKey: 'chief-command-1', ...fields }) as RemoteChiefCommand

describe('Chiefs for a paired phone', () => {
  it('shows only the Chiefs of projects the device was granted', async () => {
    const chiefs = chiefsHost()
    const list = await queryRemoteChiefs(chiefs, 'chiefs.list', {}, access())
    expect(list).toEqual([
      expect.objectContaining({ id: 'chief_mine01', name: 'Atlas', projectName: 'Harbor' }),
    ])
    // A list row says nothing of what the desktop keeps to itself.
    expect(JSON.stringify(list)).not.toMatch(/permissionMode|maxAgents|instructions/)
    expect(
      await queryRemoteChiefs(chiefs, 'chiefs.get', { chiefId: 'chief_mine01' }, access()),
    ).toMatchObject({ chief: { id: 'chief_mine01' }, instructions: 'Run the tests first.', board })
    expect(
      await queryRemoteChiefs(chiefs, 'chiefs.get', { chiefId: 'chief_theirs' }, access()),
    ).toBeNull()
  })

  it('answers for a Chief out of reach exactly as for one that does not exist', async () => {
    const chiefs = chiefsHost()
    for (const fields of [
      { op: 'chiefs.open' },
      { op: 'chiefs.update', patch: { name: 'Mine now' } },
      { op: 'chiefs.remove' },
    ]) {
      const theirs = await executeRemoteChief(
        chiefs,
        command({ ...fields, chiefId: 'chief_theirs' }),
        access(),
      )
      const nobody = await executeRemoteChief(
        chiefs,
        command({ ...fields, chiefId: 'chief_nobody' }),
        access(),
      )
      expect(theirs).toEqual({ ok: false, code: 'not_found', message: 'no such Chief' })
      expect(nobody).toEqual(theirs)
    }
    const { name, look, driverKind, modelId } = THEIRS.chief
    expect(
      await executeRemoteChief(
        chiefs,
        command({
          op: 'chiefs.create',
          projectId: 'proj_9',
          chief: { name, look, driverKind, modelId },
        }),
        access(),
      ),
    ).toEqual({ ok: false, code: 'not_found', message: 'no such project' })
    for (const act of [chiefs.open, chiefs.update, chiefs.remove, chiefs.create])
      expect(act).not.toHaveBeenCalled()
  })

  it('creates, changes and removes a Chief of a granted project', async () => {
    const chiefs = chiefsHost()
    const agents = { driverKind: 'codex', modelId: 'model-b', effort: null }
    expect(
      await executeRemoteChief(
        chiefs,
        command({
          op: 'chiefs.create',
          projectId: 'proj_1',
          chief: { name: 'Atlas', driverKind: 'claude', modelId: 'model-a', agents },
        }),
        access(),
      ),
    ).toMatchObject({ ok: true, result: { chief: { id: 'chief_mine01' } } })
    expect(chiefs.create).toHaveBeenCalledWith({
      projectId: 'proj_1',
      name: 'Atlas',
      driverKind: 'claude',
      modelId: 'model-a',
      effort: null,
      agents,
    })
    await executeRemoteChief(
      chiefs,
      command({
        op: 'chiefs.update',
        chiefId: 'chief_mine01',
        patch: { name: 'Rhea', brain: agents, agents: null },
      }),
      access(),
    )
    expect(chiefs.update).toHaveBeenCalledWith('chief_mine01', {
      name: 'Rhea',
      ...agents,
      agents: null,
    })
    expect(
      await executeRemoteChief(
        chiefs,
        command({ op: 'chiefs.remove', chiefId: 'chief_mine01' }),
        access(),
      ),
    ).toEqual({ ok: true, result: { removed: true, sessionId: 'sess_chief_mine01' } })
  })

  it('refuses a model this computer does not have, for the Chief or its agents', async () => {
    const chiefs = chiefsHost()
    const gone = { driverKind: 'claude', modelId: 'gone', effort: null }
    for (const patch of [{ brain: gone }, { agents: gone }])
      expect(
        await executeRemoteChief(
          chiefs,
          command({ op: 'chiefs.update', chiefId: 'chief_mine01', patch }),
          access(),
        ),
      ).toMatchObject({ ok: false, message: 'Selected model is unavailable.' })
    expect(chiefs.update).not.toHaveBeenCalled()
  })

  it('stops when the device loses the project while its command is being checked', async () => {
    const chiefs = chiefsHost()
    let granted = true
    const losing = access({
      reaches: () => granted,
      checkBrain: async ({ modelId }) => {
        granted = false
        return { ok: true, modelId }
      },
    })
    expect(
      await executeRemoteChief(
        chiefs,
        command({
          op: 'chiefs.create',
          projectId: 'proj_1',
          chief: { name: 'Atlas', driverKind: 'claude', modelId: 'model-a' },
        }),
        losing,
      ),
    ).toMatchObject({ ok: false, code: 'not_found' })
    expect(chiefs.create).not.toHaveBeenCalled()
  })

  it('names no chat when it was deleted or archived, and opens one when asked', async () => {
    const chiefs = chiefsHost()
    let open = false
    const closed = access({ chatOpen: async () => open })
    expect(await queryRemoteChiefs(chiefs, 'chiefs.list', {}, closed)).toMatchObject([
      { id: 'chief_mine01', sessionId: null },
    ])
    chiefs.open.mockImplementation(async () => {
      open = true
      return { ...MINE.chief, sessionId: 'sess_chief_mine01' }
    })
    expect(
      await executeRemoteChief(
        chiefs,
        command({ op: 'chiefs.open', chiefId: 'chief_mine01' }),
        closed,
      ),
    ).toMatchObject({ ok: true, result: { chief: { sessionId: 'sess_chief_mine01' } } })
  })
})
