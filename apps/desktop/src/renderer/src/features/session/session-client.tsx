import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { z } from 'zod'
import { rpcParams, type RpcMethod, type SessionEventFrame } from '@ari/contracts/rpc'
import { attachmentRefSchema } from '@ari/contracts/attachments'
import { commandSchema } from '@ari/contracts/commands'
import { machineEventsFrameSchema } from '@ari/contracts/machines'
import {
  remoteQuerySchema, remoteDesktopQueryResultSchemas, remoteDesktopSessionResultSchema,
  remoteModelCatalogSchema, remoteAttachmentSchema, remoteFilesSchema, remoteFileSchema,
  remoteDesktopFrameSchema, remoteAllowanceSchema,
  type RemoteQuery, type RemoteModelCatalog,
} from '@ari/contracts/remote'
import { fileToBase64 } from '@ari/ui/file-base64'
import { rpc as localRpc } from '../../lib/rpc'
import { connectMachine } from '../machines/reaching'
import { remoteQuery, sendRemote, readReceipt, resolveReceipt, type RemoteAction, type RemoteReceipt } from '../machines/remote-client'
import { sessionViewKey, type SessionScope } from './session-scope'
import { transcriptStore } from './transcript-store'
import { readEarlier, readLastSeq, readNewest, type ReadPage } from './saved-transcript'
import {
  assertMachineOperation, machineEpoch, sessionMachine, machineCapabilityReason,
  observeMachineInventory, machineInventoryRevision, refreshMachineInventory,
} from './session-machine-access'

export { sessionViewKey, parseSessionViewKey, type SessionScope } from './session-scope'

/** The machine was not there, so nothing of what was asked has left. */
export class MachineNotReached extends Error {}

export type SessionAvailability = 'available' | 'offline' | 'incompatible' | 'revoked' | 'unavailable'
export interface SessionClient {
  readonly scope: SessionScope
  readonly viewKey: string
  readonly availability: SessionAvailability
  readonly readOnly: boolean
  readonly authorizationEpoch: number
  readonly invoke: typeof localRpc.invoke
  readonly subscribe: typeof localRpc.subscribe
  /** `whenAwake`: what stands in the way once a machine that is offline is connected. */
  capabilityReason(operation: string, whenAwake?: boolean): string | null
  receipt(scope?: string): RemoteReceipt | null
  checkReceipt(scope?: string): Promise<unknown>
  /** Only for what a person does: this wakes a machine that is asleep. */
  reconnect(signal?: AbortSignal): Promise<void>
  stageImages(files: File[]): Promise<z.infer<typeof attachmentRefSchema>[]>
}

const OPERATIONS: Partial<Record<RpcMethod, string>> = {
  'session.load': 'session.desktop.get', 'session.tasks': 'session.desktop.get',
  'session.resume.get': 'session.resume.get', 'session.resume.schedule': 'session.resume.schedule',
  'session.resume.cancel': 'session.resume.cancel', 'session.stopChildren': 'session.stopChildren',
  'providers.models': 'models.list', 'providers.efforts': 'models.efforts', 'providers.allowance': 'usage.allowance',
  'attachments.stage': 'attachments.stage', 'attachments.read': 'attachments.read',
  'files.index': 'files.index', 'fs.list': 'files.list', 'fs.readTextFile': 'files.read', 'fs.writeTextFile': 'pastes.stage',
  'plan.get': 'plan.get', 'git.turnDiff': 'changes.turn', 'git.turnDiffFile': 'changes.turnFile',
  'scm.summary': 'scm.desktop.summary', 'scm.status': 'scm.desktop.status', 'scm.review': 'scm.desktop.review',
  'scm.diff': 'scm.desktop.diff',
}
const COMMAND_OPERATIONS: Record<string, string> = {
  // Not the plain steer: that one sends the words again when the message is already gone.
  'turn.start': 'session.prompt', 'message.enqueue': 'session.queue', 'message.steer': 'session.steer.attachments',
  'message.dequeue': 'session.dequeue', 'turn.interrupt': 'session.interrupt',
  'session.update': 'session.update', 'session.provider.switch': 'session.provider.switch',
  'approval.respond': 'approval.respond', 'input.respond': 'input.respond',
}
export function sessionOperation(method: string): string {
  return OPERATIONS[method as RpcMethod] ?? COMMAND_OPERATIONS[method] ?? method
}

/** An immutable host/session binding. Unsupported calls fail before reaching any local engine RPC. */
export function createSessionClient(requested: SessionScope): SessionClient {
  const scope = Object.freeze({ ...requested }) as SessionScope
  const viewKey = sessionViewKey(scope)
  if (scope.kind === 'local') {
    return {
      scope, viewKey, availability: 'available', readOnly: false, authorizationEpoch: 0,
      invoke: (method, params) => localRpc.invoke(method, params), subscribe: (name, params, onEvent) => localRpc.subscribe(name, params, onEvent), capabilityReason: () => null,
      receipt: () => null, checkReceipt: () => Promise.reject(new Error('Local actions have no remote receipt.')),
      reconnect: async () => {},
      stageImages: async (files) => (await localRpc.invoke('attachments.stage', { files: await encodeImages(files) })).attachments,
    }
  }
  const { machineId, sessionId } = scope
  if (!machineId || !sessionId) throw new Error('A remote session requires an exact machine and session id.')
  const turnSnapshots = new Map<string, string>()
  /** Older saved messages that made no sense: from then on this chat is replayed. */
  let savedDamaged = false
  const query = async (value: unknown): Promise<unknown> => {
    const parsed = remoteQuerySchema.parse(value)
    let epoch: number
    let result: unknown
    try {
      epoch = await assertMachineOperation(machineId, parsed.op)
      result = await remoteQuery(machineId, parsed)
    } catch (error) {
      if (client.availability !== 'offline') throw error
      // What it last said about this chat. Reading that does not wake it.
      epoch = machineEpoch(machineId)
      result = await localRpc.invoke('machines.remembered', { machineId, query: parsed })
      if (result === null) throw error
    }
    if (epoch !== machineEpoch(machineId)) throw new Error('Access changed while reading this session.')
    if (parsed.op in remoteDesktopQueryResultSchemas)
      return remoteDesktopQueryResultSchemas[parsed.op as keyof typeof remoteDesktopQueryResultSchemas].parse(result)
    return result
  }
  let acting: Promise<unknown> = Promise.resolve()
  /** One after the other, so a model chosen before a message is also set before it. */
  const act = (action: RemoteAction): Promise<unknown> => {
    const turn = acting.then(async () => {
      await client.reconnect()
      try {
        return await dispatch(action)
      } catch (error) {
        // The machine went away before the action left, so it may still go out, once.
        if (!neverLeft(error) || client.availability !== 'offline') throw error
        await client.reconnect()
        return dispatch(action)
      }
    })
    acting = turn.catch(() => undefined)
    return turn
  }
  const dispatch = async (action: RemoteAction): Promise<unknown> => {
    if (client.readOnly) throw new Error('This remote session is read-only. Reconnect to a compatible host to continue.')
    const epoch = await assertMachineOperation(machineId, action.op)
    if (client.readOnly) throw new Error('Access changed before dispatching this session action.')
    const result = await sendRemote(machineId, 'sessionId' in action ? action.sessionId : sessionId, action)
    if (epoch !== machineEpoch(machineId)) throw new Error('Access changed while confirming this session action.')
    return result
  }
  const assertSession = (params: Record<string, unknown>): void => {
    if ('sessionId' in params && params.sessionId !== sessionId) throw new Error('This action belongs to another session.')
    if ('projectId' in params && params.projectId !== undefined) throw new Error('Remote session tools cannot use a client project root.')
  }
  const invoke = async (method: RpcMethod, raw?: unknown): Promise<unknown> => {
    const p = (rpcParams[method].parse(raw) ?? {}) as Record<string, unknown>
    assertSession(p)
    let result: unknown
    switch (method) {
      case 'command.dispatch': {
        const command = commandSchema.parse(p.command)
        if (!('sessionId' in command) || command.sessionId !== sessionId) throw new Error('This command belongs to another session.')
        const op = COMMAND_OPERATIONS[command.type]
        if (!op) throw new Error('This control is unavailable on remote sessions.')
        const { type: _type, sessionId: _id, ...fields } = command
        const attachmentIds = 'attachments' in fields ? fields.attachments.map((ref) => ref.id) : undefined
        let action: unknown
        if (command.type === 'turn.start' || command.type === 'message.enqueue' || command.type === 'message.dequeue' || command.type === 'message.steer') {
          if (command.type === 'message.enqueue' && (command.hold || (command.priority && command.priority !== 'human')))
            throw new Error('Remote delegated queue policy is unavailable.')
          action = { op, sessionId, text: command.text, attachmentIds }
        } else {
          if (command.type === 'session.update' && (command.driverKind !== undefined || command.archived !== undefined))
            throw new Error('Use the supported provider switch; remote session administration is unavailable.')
          if (command.type === 'approval.respond' && (!command.optionId || command.decision !== undefined))
            throw new Error('Select the exact host approval option.')
          if (command.type === 'input.respond' && command.expectedTurnId !== undefined)
            throw new Error('This host does not support fenced coordination answers.')
          // The host keeps background agents by itself, and takes no word about them.
          action = command.type === 'turn.interrupt' ? { op, sessionId } : { op, sessionId, ...fields }
        }
        result = await act(action as RemoteAction)
        break
      }
      case 'session.load':
      case 'session.tasks': {
        const metadata = remoteDesktopSessionResultSchema.parse(await query({ op: 'session.desktop.get', sessionId }))
        // Who works for this chat right now is nothing to remember.
        if (method === 'session.tasks' && client.availability === 'offline') throw new Error('This machine is not connected.')
        if (metadata.session.id !== sessionId || metadata.summary.id !== sessionId) throw new Error('The host returned another session.')
        result = method === 'session.tasks' ? metadata.tasks ?? [] : {
          ...metadata, activeTurnId: metadata.liveTurnId,
          // A boolean context marker is sufficient; native provider identifiers never cross the wire.
          hasProviderContext: metadata.context.hasProviderContext,
        }
        break
      }
      case 'session.resume.get': case 'plan.get':
        result = await query({ op: method, sessionId }); break
      case 'session.resume.schedule': case 'session.resume.cancel': case 'session.stopChildren':
        result = await act({ ...p, op: method, sessionId } as RemoteAction); break
      case 'attachments.read':
        result = remoteAttachmentSchema.parse(await query({ op: 'attachments.read', sessionId, attachmentId: p.id })); break
      case 'attachments.stage': {
        const attachments = []
        for (const file of p.files as Record<string, unknown>[]) {
          const staged = z.object({ attachments: attachmentRefSchema.array() }).parse(await act({ op: 'attachments.stage', sessionId, files: [file] } as RemoteAction))
          attachments.push(...staged.attachments)
        }
        result = { attachments }; break
      }
      case 'providers.models': {
        const catalog = remoteModelCatalogSchema.parse(await query({ op: 'models.list' }))
        result = catalog.providers.map((provider) => ({ kind: provider.driverKind, ...provider })); break
      }
      case 'providers.efforts':
        result = await query({ op: 'models.efforts', driverKind: p.kind, ...(p.modelId ? { modelId: p.modelId } : {}) }); break
      case 'providers.allowance': {
        const allowance = remoteAllowanceSchema.parse(await query({ op: 'usage.allowance', driverKind: p.kind }))
        result = { kind: allowance.driverKind, ...allowance, checkedAt: Date.now(), detail: '', resetCredits: { availableCount: allowance.bankedResets, nextExpiresAt: null } }; break
      }
      case 'files.index': {
        const paths: string[] = []
        let cursor: string | undefined
        do {
          const page = remoteDesktopQueryResultSchemas['files.index'].parse(await query({ op: 'files.index', sessionId, cursor, limit: 200 }))
          paths.push(...page.paths)
          if (page.nextCursor === cursor) throw new Error('The host repeated a file cursor.')
          cursor = page.nextCursor ?? undefined
        } while (cursor && paths.length < 20000)
        result = { paths }; break
      }
      case 'fs.list': {
        const files = remoteFilesSchema.parse(await query({ op: 'files.list', sessionId, path: p.path === '.' ? '' : p.path ?? '', limit: 200 }))
        if (files.error || files.nextCursor) throw new Error(files.error ?? 'This directory is too large to list completely.')
        result = files.entries.map((entry) => ({ name: entry.name, type: entry.kind === 'directory' ? 'dir' : 'file', size: entry.size ?? 0 })); break
      }
      case 'fs.readTextFile': {
        const file = remoteFileSchema.parse(await query({ op: 'files.read', sessionId, path: p.path }))
        if (file.error || file.kind !== 'text' || file.content === null) throw new Error(file.error ?? 'This host file cannot be displayed as text.')
        result = { content: file.content, truncated: false }; break
      }
      case 'fs.writeTextFile':
        // Paste staging chooses its destination on the host; a generated client path grants no write authority.
        result = await act({ op: 'pastes.stage', sessionId, text: p.content } as RemoteAction); break
      case 'git.turnDiff': {
        result = await query({ op: 'changes.turn', sessionId, turnId: p.turnId })
        const summary = (result as { summary?: { baseOid: string; headOid: string } }).summary
        if (summary) turnSnapshots.set(JSON.stringify([summary.baseOid, summary.headOid]), p.turnId as string)
        break
      }
      case 'git.turnDiffFile': {
        const turnId = turnSnapshots.get(JSON.stringify([p.baseOid, p.headOid]))
        if (!turnId) throw new Error('Reload the host turn summary before opening this file.')
        result = await query({ op: 'changes.turnFile', sessionId, turnId, path: p.path }); break
      }
      case 'scm.summary': case 'scm.status':
        result = await query({ op: OPERATIONS[method], sessionId }); break
      case 'scm.review':
        result = await query({ op: 'scm.desktop.review', sessionId, comparison: p.comparison }); break
      case 'scm.diff':
        result = await query({ op: 'scm.desktop.diff', sessionId, snapshotId: p.snapshotId, path: p.path, context: p.context }); break
      case 'scm.cancel': result = { cancelled: true }; break
      default: throw new Error(`This host does not support ${method}.`)
    }
    return result
  }
  // Each branch validates its wire DTO; bind the finite normal RPC vocabulary once at this seam.
  const typedInvoke = invoke as SessionClient['invoke']
  const client: SessionClient = {
    scope, viewKey, invoke: typedInvoke,
    get authorizationEpoch() { return machineEpoch(machineId) },
    get availability() {
      const machine = sessionMachine(machineId)
      if (!machine) return 'unavailable'
      return machine.status === 'connected' ? 'available' : machine.status === 'incompatible' ? 'incompatible' :
        machine.status === 'revoked' || machine.status === 'unpaired' ? 'revoked' : 'offline'
    },
    get readOnly() { return client.availability !== 'available' || client.capabilityReason('events.desktop.subscribe') !== null },
    capabilityReason(operation, whenAwake) { return machineCapabilityReason(sessionMachine(machineId), sessionOperation(operation), whenAwake) },
    receipt(receiptScope = sessionId) { return readReceipt(machineId, receiptScope) },
    async checkReceipt(receiptScope = sessionId) {
      await assertMachineOperation(machineId, 'command.status')
      return resolveReceipt(machineId, receiptScope)
    },
    async reconnect(signal) {
      try { await connectMachine(machineId, signal) } catch (error) {
        await refreshMachineInventory().catch(() => undefined)
        throw new MachineNotReached(error instanceof Error ? error.message : String(error))
      }
      // The news that it is connected may still be on its way.
      if (client.availability !== 'available') await refreshMachineInventory()
    },
    async stageImages(files) { return (await typedInvoke('attachments.stage', { files: await encodeImages(files) })).attachments },
    subscribe(name, params, onEvent) {
      if (name !== 'session.events') return () => {}
      assertSession(params)
      let closed = false
      let stopStream: (() => void) | null = null
      let mode: 'full' | 'resume' = 'full'
      let started = false
      let failed = false
      let nextSeq = 0
      let throughSeq = -1
      let completed = false
      let fromSeq = typeof params.fromSeq === 'number' ? params.fromSeq : undefined
      let cursor = fromSeq ?? -1
      /** The stream only adds to saved messages already shown: together they are a full read. */
      let openedFromSaved = false
      /** Set while the messages before the ones on screen still have to be read. */
      let loadEarlier: (() => void) | null = null
      const readPage: ReadPage = async (page) => {
        const ask = async () => {
          if (closed) throw new Error('This chat was closed.')
          return query({ op: 'session.desktop.snapshot', sessionId, ...page })
        }
        // A reply cut off part way is asked for once more; nothing of it was shown.
        return ask().catch(ask)
      }
      const openFromSaved = async (epoch: number): Promise<void> => {
        if (params.replay === false) { fromSeq = (await readLastSeq(readPage)) ?? undefined; return }
        const newest = await readNewest(readPage, sessionId)
        if (closed || !newest) return
        fromSeq = newest.snapshot.seq
        openedFromSaved = true
        const earlierFollows = newest.from > 0
        onEvent({ sessionId, snapshot: newest.snapshot, earlierFollows, replay: true } satisfies SessionEventFrame)
        if (!earlierFollows) return
        loadEarlier = () => {
          loadEarlier = null
          void readEarlier(readPage, sessionId, newest).catch(() => null).then((pages) => {
            if (closed) return
            const earlier = epoch === machineEpoch(machineId) ? pages : null
            if (earlier === null && client.availability === 'available') savedDamaged = true
            onEvent({ sessionId, earlier, replay: true } satisfies SessionEventFrame)
          })
        }
      }
      const finishUnavailable = () => {
        if (closed || failed) return
        failed = true
        onEvent({ sessionId, replayDone: true, replayOutcome: 'incomplete', liveTurnId: null } satisfies SessionEventFrame)
        loadEarlier?.()
      }
      /** Without its machine a chat shows what is remembered of it, unless it is on screen already. */
      const showRemembered = async (): Promise<void> => {
        const empty = transcriptStore(viewKey).getSnapshot().length === 0
        const newest = client.availability === 'offline' && params.replay !== false && empty
          ? await readNewest(readPage, sessionId).catch(() => null) : null
        if (closed) return
        if (!newest || client.availability !== 'offline') { finishUnavailable(); return }
        failed = true
        onEvent({ sessionId, snapshot: newest.snapshot, replay: true } satisfies SessionEventFrame)
        onEvent({ sessionId, replayDone: true, replayOutcome: 'complete' } satisfies SessionEventFrame)
      }
      void assertMachineOperation(machineId, 'events.desktop.subscribe').then(async (epoch) => {
        if (closed) return
        // Whatever goes wrong with the saved messages, replaying every event still works.
        if (fromSeq === undefined && !savedDamaged && client.capabilityReason('session.desktop.snapshot') === null)
          await openFromSaved(epoch).catch(() => undefined)
        if (closed) return
        if (epoch !== machineEpoch(machineId)) { finishUnavailable(); return }
        cursor = fromSeq ?? -1
        stopStream = localRpc.subscribe('machines.events', { machineId, sessionId, desktop: true, ...(fromSeq === undefined ? {} : { fromSeq }) }, (raw) => {
          if (closed || failed || epoch !== machineEpoch(machineId)) return
          const envelope = machineEventsFrameSchema.safeParse(raw)
          if (!envelope.success) { finishUnavailable(); return }
          if (envelope.data.machineId !== machineId) return
          const message = envelope.data.message
          if (message.type === 'error' || message.type === 'events.desync') { finishUnavailable(); return }
          const parsed = remoteDesktopFrameSchema.safeParse(message)
          if (!parsed.success) { finishUnavailable(); return }
          if (parsed.data.sessionId !== sessionId) return
          const frame = parsed.data.frame
          switch (frame.kind) {
            case 'start':
              if (started) { finishUnavailable(); return }
              if ((frame.replayMode === 'resume' && (frame.fromSeq !== cursor || frame.throughSeq < cursor)) ||
                (frame.replayMode === 'full' && frame.fromSeq !== null)) { finishUnavailable(); return }
              if (completed) onEvent({ sessionId, replayStart: true, replayMode: frame.replayMode })
              mode = frame.replayMode; started = true
              nextSeq = (frame.fromSeq ?? -1) + 1; throughSeq = frame.throughSeq
              break
            case 'chunk':
              if (!started || !frame.events.every((event, index) => event.sessionId === sessionId && event.seq === nextSeq + index && event.seq <= throughSeq)) {
                finishUnavailable(); return
              }
              nextSeq += frame.events.length
              cursor = Math.max(cursor, nextSeq - 1)
              onEvent({ sessionId, events: frame.events, replay: true, replayMode: mode })
              break
            case 'terminal':
              if (!started || (frame.replayOutcome === 'complete' && (frame.seq !== throughSeq || nextSeq !== throughSeq + 1))) {
                finishUnavailable(); return
              }
              onEvent({ sessionId, replayDone: true, replayOutcome: frame.replayOutcome, liveTurnId: frame.liveTurnId, replayMode: openedFromSaved ? 'full' : mode, seq: frame.seq })
              started = false; completed = true; openedFromSaved = false
              cursor = Math.max(cursor, frame.seq)
              // The chat is live by now; what is older can take its time.
              loadEarlier?.()
              break
            case 'live':
              if (frame.event.sessionId === sessionId) {
                cursor = Math.max(cursor, frame.event.seq)
                onEvent({ sessionId, event: frame.event })
              }
              break
          }
        })
      }).catch(() => showRemembered())
      return () => { closed = true; stopStream?.() }
    },
  }
  return client
}

/** Refused on this PC, because the machine was not connected. */
const neverLeft = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'unauthenticated'

export async function encodeImages(files: File[]): Promise<{ name: string; mimeType: string; dataBase64: string }[]> {
  return Promise.all(files.map(async (file) => ({
    name: file.name, mimeType: file.type, dataBase64: await fileToBase64(file),
  })))
}

const Context = createContext<SessionClient | null>(null)
// Outside a session, the normal tools explicitly operate on local project roots.
const localProjectClient = createSessionClient({ kind: 'local', sessionId: '' })
export function SessionClientProvider({ scope, client: supplied, children }: {
  scope?: SessionScope; client?: SessionClient; children: ReactNode
}) {
  const client = useMemo(() => supplied ?? (scope ? createSessionClient(scope) : null), [supplied, scope?.kind, scope?.sessionId, scope?.kind === 'remote' ? scope.machineId : null])
  if (!client) throw new Error('SessionClientProvider requires an explicit scope or client.')
  useSyncExternalStore(client.scope.kind === 'remote' ? observeMachineInventory : () => () => {}, machineInventoryRevision)
  return <Context.Provider value={client}>{children}</Context.Provider>
}
export function useSessionClient(): SessionClient {
  const client = useContext(Context) ?? localProjectClient
  useSyncExternalStore(client.scope.kind === 'remote' ? observeMachineInventory : () => () => {}, machineInventoryRevision)
  return client
}
export async function readHostModelCatalog(machineId: string): Promise<RemoteModelCatalog> {
  const epoch = await assertMachineOperation(machineId, 'models.list')
  const catalog = remoteModelCatalogSchema.parse(await remoteQuery(machineId, { op: 'models.list' } satisfies RemoteQuery))
  if (epoch !== machineEpoch(machineId)) throw new Error('Access changed while reading host models.')
  return catalog
}
