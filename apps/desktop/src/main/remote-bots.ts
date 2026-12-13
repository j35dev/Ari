import type { BotView, GlobalInboxItem } from '@ari/contracts/bots'
import {
  remoteBotCommandSchema,
  type RemoteBot,
  type RemoteBotCommand,
  type RemoteBotDetails,
} from '@ari/contracts/remote'
import type { BotService } from './bots/service'

/** The bot service, narrowed to what a paired phone may do with it. */
export type RemoteBotsHost = Pick<
  BotService,
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'seen'
  | 'resetChat'
  | 'routineList'
  | 'routineAdd'
  | 'routineUpdate'
  | 'routineRemove'
  | 'runNow'
  | 'runList'
  | 'memoryList'
  | 'memoryAdd'
  | 'memoryRemove'
  | 'cardList'
  | 'cardSet'
  | 'inboxList'
>

/** How many past routine runs the phone's panel shows. */
const RUNS_SHOWN = 12

export function remoteBot(view: BotView): RemoteBot {
  const { bot } = view
  return {
    id: bot.id,
    name: bot.name,
    role: bot.role,
    look: bot.look,
    driverKind: bot.driverKind,
    modelId: bot.modelId,
    effort: bot.effort,
    permissionMode: bot.permissionMode,
    sessionId: bot.sessionId,
    status: view.status,
    line: view.line,
    lineAt: view.lineAt,
    unread: view.unread,
    nextRunAt: view.nextRunAt,
    routineCount: view.routineCount,
    working: view.working.length,
  }
}

export async function queryRemoteBots(
  bots: RemoteBotsHost,
  op: string,
  params: Record<string, unknown>,
): Promise<RemoteBot[] | RemoteBotDetails | GlobalInboxItem[] | null> {
  if (op === 'bots.list') return (await bots.list()).map(remoteBot)
  if (op === 'bots.inbox.list') {
    const includeDone = params['includeDone'] === true
    const limit = typeof params['limit'] === 'number' ? params['limit'] : undefined
    return bots.inboxList({ includeDone, ...(limit === undefined ? {} : { limit }) })
  }
  if (op !== 'bots.get') return null
  const botId = String(params['botId'])
  const view = await bots.get(botId).catch(() => null)
  if (view === null) return null
  const [routines, facts, runs, cards] = await Promise.all([
    bots.routineList(botId),
    bots.memoryList(botId),
    bots.runList(botId, RUNS_SHOWN),
    bots.cardList(botId),
  ])
  return { bot: remoteBot(view), instructions: view.bot.instructions, routines, facts, runs, cards }
}

export function isRemoteBotCommand(command: { op: string }): command is RemoteBotCommand {
  return remoteBotCommandSchema.safeParse(command).success
}

/** Runs one bot command; what it returns is what the phone needs to redraw. */
export async function executeRemoteBot(
  bots: RemoteBotsHost,
  command: RemoteBotCommand,
): Promise<unknown> {
  switch (command.op) {
    case 'bots.create': {
      const view = await bots.create({
        name: command.bot.name,
        role: command.bot.role ?? '',
        instructions: command.bot.instructions ?? '',
        driverKind: command.bot.driverKind,
        modelId: command.bot.modelId,
        ...(command.bot.effort === undefined ? {} : { effort: command.bot.effort }),
      })
      return { bot: remoteBot(view) }
    }
    case 'bots.update':
      return { bot: remoteBot(await bots.update(command.botId, command.patch)) }
    case 'bots.delete':
      return bots.delete(command.botId)
    case 'bots.seen':
      return bots.seen(command.botId)
    case 'bots.resetChat':
      return { bot: remoteBot(await bots.resetChat(command.botId)) }
    case 'bots.routine.add':
      return { routine: await bots.routineAdd(command.botId, command.routine) }
    case 'bots.routine.update':
      return {
        routine: await bots.routineUpdate(command.botId, command.routineId, command.patch),
      }
    case 'bots.routine.remove':
      return bots.routineRemove(command.botId, command.routineId)
    case 'bots.routine.run':
      return { run: await bots.runNow(command.botId, command.routineId) }
    case 'bots.memory.add':
      return { facts: await bots.memoryAdd(command.botId, command.text, 'user') }
    case 'bots.memory.remove':
      return { facts: await bots.memoryRemove(command.botId, command.factId) }
    case 'bots.cards.set': {
      const { op: _op, botId, clientCommandId: _c, idempotencyKey: _k, ...change } = command
      return { cards: await bots.cardSet(botId, change) }
    }
  }
}
