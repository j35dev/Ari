import { describe, expect, it } from 'vitest'
import type { Command } from '@ari/contracts/commands'
import type { MessageOrigin } from '@ari/contracts/message'
import type { Session } from '@ari/contracts/session'
import { decideCommand, previewDispatch, sentByPerson, type DispatchIds } from './dispatcher'
import { applyEvent, initialReadModel } from './projection'

const session: Session = {
  id: 'sess_1',
  projectId: 'proj_1',
  title: 'T',
  driverKind: 'claude',
  modelId: null,
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1000,
  updatedAt: 1000,
}

const ids: DispatchIds = { turnId: 'turn_1', messageId: 'msg_1' }

function modelWithSession() {
  return applyEvent(initialReadModel(), {
    type: 'session.created',
    seq: 0,
    at: 1000,
    sessionId: session.id,
    session,
  })
}

describe('decideCommand', () => {
  it('rejects the provider switch command outside Aria, including unused sessions', () => {
    const result = decideCommand(
      modelWithSession(),
      {
        type: 'session.provider.switch',
        sessionId: session.id,
        driverKind: 'opencode',
        modelId: 'model',
        effort: null,
      },
      ids,
    )
    expect(result).toMatchObject({
      accepted: false,
      reason: 'provider switching is only available to Aria and the project sessions it launched',
      events: [],
    })
  })

  it.each(['aria', 'lead', 'session'] as const)(
    'records %s switches without interrupting the active turn',
    (kind) => {
      let model = modelWithSession()
      model.session =
        kind === 'aria'
          ? { ...session, projectId: 'helm' }
          : {
              ...session,
              ...(kind === 'lead' ? { lead: true as const } : {}),
              createdBy: { kind: 'session', sessionId: 'aria' },
            }
      model = previewDispatch(model, {
        accepted: true,
        events: [{ type: 'turn.started', turnId: 'running' }],
      })
      const result = decideCommand(
        model,
        {
          type: 'session.provider.switch',
          sessionId: session.id,
          driverKind: 'opencode',
          modelId: 'model',
          effort: 'high',
        },
        ids,
      )
      expect(result.events).toEqual([
        {
          type: 'session.provider.switched',
          driverKind: 'opencode',
          modelId: 'model',
          effort: 'high',
          afterTurnId: 'running',
          afterMessageId: null,
        },
      ])
      const next = previewDispatch(model, result)
      expect(next.session).toMatchObject({
        driverKind: 'opencode',
        modelId: 'model',
        effort: 'high',
      })
      expect(next.activeTurnId).toBe('running')
      expect(next.providerHandoffPending).toBe(true)
    },
  )

  it('restarts the conversation on the same settings, but only between turns', () => {
    const restart = { type: 'session.provider.restart', sessionId: session.id } as const
    let model = modelWithSession()
    expect(decideCommand(model, restart, ids).events).toEqual([])

    model.session = { ...session, modelId: 'model', effort: 'high', speed: 'fast' }
    model = previewDispatch(model, {
      accepted: true,
      events: [{ type: 'turn.started', turnId: 'running' }],
    })
    expect(decideCommand(model, restart, ids).accepted).toBe(false)

    model = previewDispatch(model, {
      accepted: true,
      events: [
        { type: 'session.ref.observed', ref: 'gone' },
        {
          type: 'turn.settled',
          turnId: 'running',
          stopReason: 'error',
          errorMessage: 'missing',
        },
      ],
    })
    expect(model.providerSessionId).toBe('gone')
    const next = previewDispatch(model, decideCommand(model, restart, ids))
    expect(next.providerSessionId).toBeNull()
    expect(next.providerHandoffPending).toBe(true)
    expect(next.session).toMatchObject({
      driverKind: 'claude',
      modelId: 'model',
      effort: 'high',
      speed: 'fast',
      permissionMode: 'ask',
    })
  })

  it('keeps a chosen speed on its provider and drops it with the provider', () => {
    const update = (model: ReturnType<typeof modelWithSession>, change: object) =>
      previewDispatch(
        model,
        decideCommand(model, { type: 'session.update', sessionId: session.id, ...change }, ids),
      )
    const fast = update(modelWithSession(), { speed: 'fast' })
    expect(fast.session?.speed).toBe('fast')
    expect(update(fast, { modelId: 'other' }).session?.speed).toBe('fast')
    expect(update(fast, { driverKind: 'opencode', modelId: 'x' }).session?.speed).toBeNull()
  })

  it('keeps same-provider model changes and initial ordinary provider choices on session.update', () => {
    const initial = decideCommand(
      modelWithSession(),
      { type: 'session.update', sessionId: session.id, driverKind: 'opencode', modelId: 'model' },
      ids,
    )
    expect(initial.accepted).toBe(true)
    const started = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [{ type: 'turn.started', turnId: 'running' }],
    })
    expect(
      decideCommand(
        started,
        { type: 'session.update', sessionId: session.id, driverKind: 'opencode' },
        ids,
      ).accepted,
    ).toBe(false)
    expect(
      decideCommand(
        started,
        {
          type: 'session.update',
          sessionId: session.id,
          driverKind: 'claude',
          modelId: 'opus',
          effort: 'high',
        },
        ids,
      ).events,
    ).toEqual([{ type: 'session.updated', driverKind: 'claude', modelId: 'opus', effort: 'high' }])
    started.session = { ...session, projectId: 'helm' }
    expect(
      decideCommand(
        started,
        { type: 'session.update', sessionId: session.id, driverKind: 'opencode', modelId: 'model' },
        ids,
      ),
    ).toMatchObject({
      accepted: false,
      reason: 'use session.provider.switch to change the provider',
      events: [],
    })
  })

  it('changes an unused Aria provider through a plain update with no divider or handoff', () => {
    const model = modelWithSession()
    model.session = { ...session, projectId: 'helm' }
    for (const type of ['session.update', 'session.provider.switch'] as const) {
      const decision = decideCommand(
        model,
        { type, sessionId: session.id, driverKind: 'opencode', modelId: 'chosen', effort: null },
        ids,
      )
      expect(decision.events).toEqual([
        { type: 'session.updated', driverKind: 'opencode', modelId: 'chosen', effort: null },
      ])
      expect(previewDispatch(model, decision).providerHandoffPending).toBeUndefined()
    }
  })

  it.each(['message', 'turn', 'ref'])(
    'locks ordinary providers when the journal has a %s',
    (evidence) => {
      const model = modelWithSession()
      if (evidence === 'message')
        model.messages = [
          { id: 'm', sessionId: session.id, turnId: null, role: 'user', parts: [], createdAt: 0 },
        ]
      if (evidence === 'turn')
        model.lastTurn = { turnId: 't', stopReason: 'completed', settledAt: 0 }
      if (evidence === 'ref') model.providerSessionId = 'native'
      expect(
        decideCommand(
          model,
          { type: 'session.update', sessionId: session.id, driverKind: 'opencode' },
          ids,
        ).accepted,
      ).toBe(false)
    },
  )

  it('rejects commands for unknown sessions', () => {
    const result = decideCommand(
      initialReadModel(),
      { type: 'turn.interrupt', sessionId: 'sess_x' },
      ids,
    )
    expect(result.accepted).toBe(false)
    expect(result.reason).toBe('unknown session')
  })

  it('accepts turn.start when idle and emits started + message + running', () => {
    const result = decideCommand(
      modelWithSession(),
      { type: 'turn.start', sessionId: 'sess_1', text: 'fix it', attachments: [] },
      ids,
    )
    expect(result.accepted).toBe(true)
    expect(result.events.map((e) => e.type)).toEqual([
      'turn.started',
      'user.message.added',
      'session.status.changed',
    ])
    const preview = previewDispatch(modelWithSession(), result)
    expect(preview.status).toBe('running')
    expect(preview.activeTurnId).toBe('turn_1')
    expect(preview.messages).toHaveLength(1)
  })

  it.each(['turn.start', 'message.enqueue'] as const)(
    'restores an archived session when %s starts a human turn',
    (type) => {
      const archived = previewDispatch(modelWithSession(), {
        accepted: true,
        events: [{ type: 'session.updated', archived: true, pinned: true }],
      })
      const decision = decideCommand(
        archived,
        { type, sessionId: 'sess_1', text: 'continue', attachments: [] },
        ids,
      )
      expect(decision.accepted).toBe(true)
      expect(previewDispatch(archived, decision)).toMatchObject({
        activeTurnId: 'turn_1',
        session: { archived: false, pinned: true, title: 'T', status: 'running' },
      })
      expect(archived.session?.archived).toBe(true)
    },
  )

  it('restores an archived running session for an accepted human follow-up', () => {
    const archived = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [
        { type: 'turn.started', turnId: 'turn_1' },
        { type: 'session.updated', archived: true, pinned: true },
      ],
    })
    const decision = decideCommand(
      archived,
      { type: 'message.enqueue', sessionId: 'sess_1', text: 'next', attachments: [] },
      ids,
      { kind: 'human' },
    )
    expect(decision.accepted).toBe(true)
    expect(previewDispatch(archived, decision)).toMatchObject({
      activeTurnId: 'turn_1',
      session: { archived: false, pinned: true, title: 'T' },
      queuedMessages: [{ text: 'next', attachments: [], origin: { kind: 'human' } }],
    })
  })

  it.each([false, true])(
    'preserves archive for non-human prompts with active turn %s',
    (active) => {
      const archived = previewDispatch(modelWithSession(), {
        accepted: true,
        events: [
          { type: 'session.updated', archived: true },
          ...(active ? [{ type: 'turn.started' as const, turnId: 'turn_1' }] : []),
        ],
      })
      const inputs = [
        { command: { type: 'message.enqueue' as const, hold: true } },
        { command: { type: 'message.enqueue' as const, priority: 'routine' as const } },
        { command: { type: 'message.enqueue' as const, priority: 'room' as const } },
        {
          command: { type: 'message.enqueue' as const },
          origin: { kind: 'session' as const, sessionId: 'child' },
        },
        {
          command: { type: 'turn.start' as const },
          origin: { kind: 'completion' as const, sessionIds: ['child'] },
        },
      ]
      for (const input of inputs) {
        const decision = decideCommand(
          archived,
          { ...input.command, sessionId: 'sess_1', text: 'background work', attachments: [] },
          ids,
          input.origin,
        )
        expect(previewDispatch(archived, decision).session?.archived).toBe(true)
      }
    },
  )

  it('preserves archive when a human start is rejected', () => {
    const archived = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [
        { type: 'turn.started', turnId: 'turn_1' },
        { type: 'session.updated', archived: true },
      ],
    })
    const decision = decideCommand(
      archived,
      { type: 'turn.start', sessionId: 'sess_1', text: 'again', attachments: [] },
      ids,
    )
    expect(decision.accepted).toBe(false)
    expect(decision.reason).toBe('a turn is already active')
    expect(previewDispatch(archived, decision).session?.archived).toBe(true)
  })

  it('folds staged images into image parts ahead of the text', () => {
    const ref = { id: 'att_1', name: 'shot.png', mimeType: 'image/png', size: 8 }
    const result = decideCommand(
      modelWithSession(),
      { type: 'turn.start', sessionId: 'sess_1', text: 'look', attachments: [ref] },
      ids,
    )
    expect(result.accepted).toBe(true)
    const added = result.events.find((e) => e.type === 'user.message.added')
    expect(added).toMatchObject({
      message: {
        parts: [
          {
            type: 'image',
            attachmentId: 'att_1',
            name: 'shot.png',
            mimeType: 'image/png',
            size: 8,
          },
          { type: 'text', text: 'look' },
        ],
      },
    })
  })

  it('omits the text part for image-only turns', () => {
    const ref = { id: 'att_1', name: 'shot.png', mimeType: 'image/png', size: 8 }
    const result = decideCommand(
      modelWithSession(),
      { type: 'turn.start', sessionId: 'sess_1', text: '', attachments: [ref] },
      ids,
    )
    expect(result.accepted).toBe(true)
    const added = result.events.find((e) => e.type === 'user.message.added')
    expect(added).toMatchObject({ message: { parts: [{ type: 'image', attachmentId: 'att_1' }] } })
    expect(result.events.some((e) => e.type === 'session.updated')).toBe(false)
  })

  it('never names Aria’s or a bot’s chat after a prompt, and refuses to rename Aria’s', () => {
    for (const projectId of ['helm', 'bot_scout01']) {
      const chat = applyEvent(initialReadModel(), {
        type: 'session.created',
        seq: 0,
        at: 1000,
        sessionId: session.id,
        session: { ...session, projectId, title: 'New session' },
      })
      const sent = decideCommand(
        chat,
        { type: 'turn.start', sessionId: 'sess_1', text: 'fix the parser', attachments: [] },
        ids,
      )
      expect(sent.accepted).toBe(true)
      expect(sent.events.some((event) => event.type === 'session.updated')).toBe(false)
      const renamed = decideCommand(
        chat,
        { type: 'session.update', sessionId: 'sess_1', title: 'Parser work' },
        ids,
      )
      expect(renamed.accepted).toBe(projectId !== 'helm')
    }
  })

  it('names an untitled root from its first prompt and leaves a child title alone', () => {
    const root = applyEvent(initialReadModel(), {
      type: 'session.created',
      seq: 0,
      at: 1000,
      sessionId: session.id,
      session: { ...session, title: 'New session' },
    })
    const named = decideCommand(
      root,
      { type: 'turn.start', sessionId: 'sess_1', text: 'fix the parser', attachments: [] },
      ids,
    )
    expect(named.events).toContainEqual({ type: 'session.updated', title: 'fix the parser' })

    const child = applyEvent(initialReadModel(), {
      type: 'session.created',
      seq: 0,
      at: 1000,
      sessionId: session.id,
      session: { ...session, title: 'Edit queued message', parentSessionId: 'sess_root' },
    })
    const kept = decideCommand(
      child,
      {
        type: 'turn.start',
        sessionId: 'sess_1',
        text: 'fix the parser\n\nand a lot more',
        attachments: [],
      },
      ids,
    )
    expect(kept.events.some((event) => event.type === 'session.updated')).toBe(false)
  })

  it('carries the wake priority of a queued turn', () => {
    const running = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [{ type: 'turn.started', turnId: 'turn_1' }],
    })
    const result = decideCommand(
      running,
      {
        type: 'message.enqueue',
        sessionId: 'sess_1',
        text: 'nightly sweep',
        attachments: [],
        hold: true,
        priority: 'routine',
      },
      ids,
    )
    expect(result.events[0]).toMatchObject({
      type: 'message.enqueued',
      held: true,
      priority: 'routine',
    })
  })

  it('starts a turn when an enqueue arrives with no active turn', () => {
    const result = decideCommand(
      modelWithSession(),
      { type: 'message.enqueue', sessionId: 'sess_1', text: 'hi', attachments: [] },
      ids,
    )
    expect(result.accepted).toBe(true)
    expect(result.startsTurn).toBe(true)
    expect(result.events.map((e) => e.type)).toEqual([
      'turn.started',
      'user.message.added',
      'session.status.changed',
    ])
  })

  it('steers an older queued message into the active turn, under a name of its own', () => {
    const running = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [
        { type: 'turn.started', turnId: 'turn_1' },
        { type: 'message.enqueued', text: 'focus on the parser', attachments: [] },
      ],
    })
    const result = decideCommand(
      running,
      { type: 'message.steer', sessionId: 'sess_1', text: 'focus on the parser', attachments: [] },
      ids,
    )
    // Whether the agent takes it is only known later; until then it is on its way.
    expect(result.accepted).toBe(true)
    expect(previewDispatch(running, result).queuedMessages).toEqual([
      { text: 'focus on the parser', attachments: [], id: 'msg_1', delivery: 'waiting' },
    ])
  })

  it('takes every send of a person as one that joins the running turn', () => {
    const message = { sessionId: 'sess_1', text: 'hi', attachments: [] }
    const live = { type: 'message.enqueue', live: true, ...message }
    expect(sentByPerson({ type: 'turn.start', ...message })).toEqual(live)
    expect(sentByPerson({ type: 'message.enqueue', ...message })).toEqual(live)
    const held: Command = { type: 'message.enqueue', hold: true, ...message }
    expect(sentByPerson(held)).toBe(held)

    const idle = decideCommand(modelWithSession(), sentByPerson(held), ids)
    expect(idle.startsTurn).toBeUndefined()
    expect(decideCommand(modelWithSession(), live as Command, ids).startsTurn).toBe(true)
  })

  it('lets only a person steer; work Ari hands over keeps a turn of its own', () => {
    const running = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [{ type: 'turn.started', turnId: 'turn_1' }],
    })
    const command: Command = {
      type: 'message.enqueue',
      live: true,
      sessionId: 'sess_1',
      text: 'do this',
      attachments: [],
    }
    const deliveryFrom = (origin?: MessageOrigin) =>
      previewDispatch(
        running,
        decideCommand(running, command, { ...ids, delivery: 'sending' }, origin),
      ).queuedMessages[0]?.delivery
    expect(deliveryFrom()).toBe('sending')
    expect(deliveryFrom({ kind: 'human' })).toBe('sending')
    expect(deliveryFrom({ kind: 'session', sessionId: 'lead' })).toBeUndefined()
    expect(deliveryFrom({ kind: 'routine', routineId: 'r' })).toBeUndefined()
  })

  it('keeps an unsent message until it is sent or removed', () => {
    const message = { id: 'msg_0', text: 'left over', attachments: [] }
    const stopped = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [
        { type: 'message.enqueued', ...message, delivery: 'sending' },
        { type: 'message.dequeued', ...message, delivery: 'stopped' },
      ],
    })
    expect(stopped.queuedMessages).toEqual([])
    expect(stopped.unsentMessages).toEqual([{ ...message, delivery: 'stopped' }])

    const wanted = { sessionId: 'sess_1', messageId: 'msg_0', text: 'left over' }
    const sent = decideCommand(stopped, { type: 'message.steer', attachments: [], ...wanted }, ids)
    expect(sent.startsTurn).toBe(true)
    expect(previewDispatch(stopped, sent)).toMatchObject({ unsentMessages: [] })
    const removed = decideCommand(
      stopped,
      { type: 'message.dequeue', attachments: [], ...wanted },
      ids,
    )
    expect(previewDispatch(stopped, removed)).toMatchObject({ messages: [], unsentMessages: [] })
  })

  it('refuses to steer a message that is not queued or has no turn, and accepts one with images', () => {
    const idle = modelWithSession()
    expect(
      decideCommand(
        idle,
        { type: 'message.steer', sessionId: 'sess_1', text: 'hi', attachments: [] },
        ids,
      ).accepted,
    ).toBe(false)

    const running = previewDispatch(idle, {
      accepted: true,
      events: [{ type: 'turn.started', turnId: 'turn_1' }],
    })
    expect(
      decideCommand(
        running,
        { type: 'message.steer', sessionId: 'sess_1', text: 'never queued', attachments: [] },
        ids,
      ).accepted,
    ).toBe(false)

    const ref = { id: 'att_9', name: 'b.png', mimeType: 'image/png', size: 4 }
    const imaged = previewDispatch(running, {
      accepted: true,
      events: [{ type: 'message.enqueued', text: 'see this', attachments: [ref] }],
    })
    expect(
      decideCommand(
        imaged,
        { type: 'message.steer', sessionId: 'sess_1', text: 'see this', attachments: [ref] },
        ids,
      ).accepted,
    ).toBe(true)
    // The images are part of which queued message is meant.
    expect(
      decideCommand(
        imaged,
        { type: 'message.steer', sessionId: 'sess_1', text: 'see this', attachments: [] },
        ids,
      ).accepted,
    ).toBe(false)
  })

  it('drops a queued message, echoing its stored origin', () => {
    const origin = { kind: 'session' as const, sessionId: 'child_1' }
    const running = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [
        { type: 'turn.started', turnId: 'turn_1' },
        { type: 'message.enqueued', text: 'from the child', attachments: [], origin },
      ],
    })
    // The command carries no origin (the UI has none); the decider must echo
    // the stored one or the projection's origin-aware match never lands.
    const result = decideCommand(
      running,
      { type: 'message.dequeue', sessionId: 'sess_1', text: 'from the child', attachments: [] },
      ids,
    )
    expect(result.accepted).toBe(true)
    expect(result.events).toEqual([
      { type: 'message.dequeued', text: 'from the child', attachments: [], origin },
    ])
    expect(previewDispatch(running, result).queuedMessages).toEqual([])
  })

  it('refuses to drop a message that is not queued', () => {
    const running = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [{ type: 'turn.started', turnId: 'turn_1' }],
    })
    expect(
      decideCommand(
        running,
        { type: 'message.dequeue', sessionId: 'sess_1', text: 'ghost', attachments: [] },
        ids,
      ).accepted,
    ).toBe(false)
  })

  it('carries staged images on queued messages', () => {
    const running = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [{ type: 'turn.started', turnId: 'turn_1' }],
    })
    const ref = { id: 'att_9', name: 'b.png', mimeType: 'image/png', size: 4 }
    const result = decideCommand(
      running,
      { type: 'message.enqueue', sessionId: 'sess_1', text: '', attachments: [ref] },
      ids,
    )
    expect(result.accepted).toBe(true)
    expect(previewDispatch(running, result).queuedMessages).toEqual([
      { id: 'msg_1', text: '', attachments: [ref] },
    ])
  })

  it('interrupts the active turn and returns to idle', () => {
    let model = modelWithSession()
    model = previewDispatch(model, {
      accepted: true,
      events: [
        { type: 'turn.started', turnId: 'turn_1' },
        { type: 'session.status.changed', from: 'idle', to: 'running', reason: null },
      ],
    })
    const result = decideCommand(model, { type: 'turn.interrupt', sessionId: 'sess_1' }, ids)
    expect(result.accepted).toBe(true)
    const preview = previewDispatch(model, result)
    expect(preview.status).toBe('idle')
    expect(preview.activeTurnId).toBeNull()
  })

  it('answers pending approvals exactly once', () => {
    let model = modelWithSession()
    model = previewDispatch(model, {
      accepted: true,
      events: [
        {
          type: 'approval.requested',
          approvalId: 'a1',
          toolName: 'bash',
          summaryJson: '{}',
          options: [],
        },
      ],
    })
    const command: Command = {
      type: 'approval.respond',
      sessionId: 'sess_1',
      approvalId: 'a1',
      decision: 'allow',
    }
    expect(decideCommand(model, command, ids).accepted).toBe(true)
    const answered = previewDispatch(model, decideCommand(model, command, ids))
    expect(decideCommand(answered, command, ids).accepted).toBe(false)
  })

  it('journals the exact option chosen, and rejects one never offered', () => {
    let model = modelWithSession()
    model = previewDispatch(model, {
      accepted: true,
      events: [
        {
          type: 'approval.requested',
          approvalId: 'a1',
          toolName: 'bash',
          summaryJson: '{}',
          options: [
            { optionId: 'accept', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'acceptForSession', name: 'Allow for this session', kind: 'allow_always' },
            { optionId: 'decline', name: 'Deny', kind: 'reject_once' },
          ],
        },
      ],
    })
    // Both grants share the `allow_always` kind, so only the id distinguishes
    // them — and the projection has to carry them for that check to be possible.
    expect(model.pendingApprovals[0]?.options.map((o) => o.optionId)).toEqual([
      'accept',
      'acceptForSession',
      'decline',
    ])

    const forged: Command = {
      type: 'approval.respond',
      sessionId: 'sess_1',
      approvalId: 'a1',
      optionId: 'acceptWithExecpolicyAmendment',
    }
    expect(decideCommand(model, forged, ids).accepted).toBe(false)

    const command: Command = {
      type: 'approval.respond',
      sessionId: 'sess_1',
      approvalId: 'a1',
      optionId: 'acceptForSession',
    }
    const decided = decideCommand(model, command, ids)
    expect(decided.accepted).toBe(true)
    expect(decided.accepted && decided.events[0]).toMatchObject({
      type: 'approval.responded',
      approvalId: 'a1',
      optionId: 'acceptForSession',
    })
  })

  it('accepts input.respond for a live agent question and answers once', () => {
    let model = modelWithSession()
    model = previewDispatch(model, {
      accepted: true,
      events: [
        { type: 'turn.started', turnId: 'turn_1' },
        { type: 'input.requested', inputId: 'q1', prompt: 'Pick one', choicesJson: '["a","b"]' },
      ],
    })
    const command: Command = {
      type: 'input.respond',
      sessionId: 'sess_1',
      inputId: 'q1',
      value: 'a',
    }
    const result = decideCommand(model, command, ids)
    expect(result.accepted).toBe(true)
    expect(result.events[0]?.type).toBe('input.responded')
    const answered = previewDispatch(model, result)
    expect(answered.pendingInputs).toHaveLength(0)
    expect(decideCommand(answered, command, ids).accepted).toBe(false)
  })

  it('rejects input.respond without a matching pending question', () => {
    let model = modelWithSession()
    model = previewDispatch(model, {
      accepted: true,
      events: [{ type: 'turn.started', turnId: 'turn_1' }],
    })
    const result = decideCommand(
      model,
      { type: 'input.respond', sessionId: 'sess_1', inputId: 'q_missing', value: 'x' },
      ids,
    )
    expect(result.accepted).toBe(false)
    expect(result.reason).toContain('unknown or already-answered')
  })

  it('accepts an input response for a background agent question between turns', () => {
    const model = previewDispatch(modelWithSession(), {
      accepted: true,
      events: [
        {
          type: 'input.requested',
          inputId: 'background-question',
          prompt: 'Which target?',
          choicesJson: null,
        },
      ],
    })
    expect(model.activeTurnId).toBeNull()
    expect(
      decideCommand(
        model,
        {
          type: 'input.respond',
          sessionId: 'sess_1',
          inputId: 'background-question',
          value: 'Desktop',
        },
        ids,
      ).accepted,
    ).toBe(true)
  })

  it('rejects retired checkpoint undo even when a legacy checkpoint exists', () => {
    let model = modelWithSession()
    model = previewDispatch(model, {
      accepted: true,
      events: [{ type: 'checkpoint.captured', turnId: 't1', gitRef: 'refs/ari/s/t1' }],
    })
    const result = decideCommand(
      model,
      { type: 'checkpoint.revert', sessionId: 'sess_1', turnId: 't1' },
      ids,
    )
    expect(result.accepted).toBe(false)
    expect(result.reason).toContain('removed')
    expect(result.events).toEqual([])
  })

  it('pins, archives, and unpins through session.update patches', () => {
    const pin = decideCommand(
      modelWithSession(),
      { type: 'session.update', sessionId: 'sess_1', pinned: true },
      ids,
    )
    expect(pin.accepted).toBe(true)
    expect(pin.events[0]).toEqual({ type: 'session.updated', pinned: true })
    let model = previewDispatch(modelWithSession(), pin)
    expect(model.session?.pinned).toBe(true)

    const archive = decideCommand(
      model,
      { type: 'session.update', sessionId: 'sess_1', archived: true },
      ids,
    )
    expect(archive.events[0]).toEqual({ type: 'session.updated', archived: true })
    model = previewDispatch(model, archive)
    expect(model.session?.archived).toBe(true)
    expect(model.session?.pinned).toBe(true)

    // Unpin + unarchive round-trip back to the defaults.
    const clear = decideCommand(
      model,
      { type: 'session.update', sessionId: 'sess_1', archived: false, pinned: false },
      ids,
    )
    expect(clear.accepted).toBe(true)
    model = previewDispatch(model, clear)
    expect(model.session?.archived).toBe(false)
    expect(model.session?.pinned).toBe(false)
  })
})
