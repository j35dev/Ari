import { describe, expect, it } from 'vitest'
import {
  gatewayInfoSchema,
  REMOTE_CHIEF_OPERATIONS,
  remoteCommandEnvelopeSchema,
  remoteOperationSchema,
  remoteQuerySchema,
  requiresAuthentication,
} from './remote'

const receipt = { clientCommandId: 'cmd', idempotencyKey: 'chief-command-1' }
const chief = {
  name: 'Atlas',
  look: { shape: 'gem', colour: 2 },
  driverKind: 'claude',
  modelId: 'model-a',
}
const accepts = (command: object): boolean =>
  remoteCommandEnvelopeSchema.safeParse({ ...receipt, ...command }).success

describe('Chiefs on a paired phone', () => {
  it('takes a new Chief with its look, models and instructions', () => {
    expect(accepts({ op: 'chiefs.create', projectId: 'proj_1', chief })).toBe(true)
    expect(
      accepts({
        op: 'chiefs.create',
        projectId: 'proj_1',
        chief: {
          ...chief,
          effort: 'high',
          instructions: 'Run the tests first.',
        },
      }),
    ).toBe(true)
  })

  it("no longer takes a separate model for the Chief's agents", () => {
    const agents = { driverKind: 'codex', modelId: 'model-b', effort: null }
    expect(accepts({ op: 'chiefs.create', projectId: 'proj_1', chief: { ...chief, agents } })).toBe(
      false,
    )
    expect(accepts({ op: 'chiefs.update', chiefId: 'chief_atlas1', patch: { agents: null } })).toBe(
      false,
    )
  })

  it('leaves permissions, the agent limit and taking over a chat to the desktop', () => {
    for (const field of [
      { permissionMode: 'full' },
      { maxAgents: 16 },
      { adoptSessionId: 'sess_1' },
      { projectId: 'proj_2' },
    ])
      expect(
        accepts({ op: 'chiefs.create', projectId: 'proj_1', chief: { ...chief, ...field } }),
      ).toBe(false)
    for (const patch of [{ permissionMode: 'full' }, { maxAgents: 16 }, { projectId: 'proj_2' }])
      expect(accepts({ op: 'chiefs.update', chiefId: 'chief_atlas1', patch })).toBe(false)
  })

  it('changes a provider only together with its model and effort', () => {
    const update = (patch: object): boolean =>
      accepts({ op: 'chiefs.update', chiefId: 'chief_atlas1', patch })
    expect(update({ driverKind: 'codex' })).toBe(false)
    expect(update({ brain: { driverKind: 'codex' } })).toBe(false)
    expect(update({ brain: { driverKind: 'codex', modelId: 'model-b', effort: null } })).toBe(true)
    expect(update({ name: 'Rhea' })).toBe(true)
  })

  it('needs a paired device for all of it, and refuses anything it does not declare', () => {
    for (const op of REMOTE_CHIEF_OPERATIONS) expect(requiresAuthentication(op)).toBe(true)
    expect(remoteQuerySchema.safeParse({ op: 'chiefs.list' }).success).toBe(true)
    expect(remoteQuerySchema.safeParse({ op: 'chiefs.get', chiefId: 'nope' }).success).toBe(false)
    expect(accepts({ op: 'chiefs.remove', chiefId: 'chief_atlas1', files: true })).toBe(false)
  })

  it('is announced where a phone from before Chiefs does not look', () => {
    // Older phones check `capabilities` against this closed list, and refuse the whole answer.
    for (const op of REMOTE_CHIEF_OPERATIONS)
      expect(remoteOperationSchema.safeParse(op).success).toBe(false)
    const info = {
      protocolVersion: 1,
      capabilities: ['session.list'],
      chiefsExtension: { version: 1, operations: [...REMOTE_CHIEF_OPERATIONS] },
    }
    const older = gatewayInfoSchema.omit({ chiefsExtension: true })
    expect(older.parse(info)).toEqual({ protocolVersion: 1, capabilities: ['session.list'] })
    expect(gatewayInfoSchema.parse(info)).toEqual(info)
  })
})
