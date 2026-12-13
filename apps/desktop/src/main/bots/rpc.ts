import type { MarketplaceService } from '../marketplace'
import type { RpcRegistry } from '../rpc-registry'
import type { BotService } from './service'

/**
 * The renderer's bot methods. Teams (`bots.teams.*`) and extensions
 * (`bots.extensions.*`, `bots.skills.*`, `mcp.servers.*`, `marketplace.*`)
 * are registered by their own services.
 */
export function registerBotsRpc(
  r: RpcRegistry,
  bots: BotService,
  marketplace?: MarketplaceService,
): void {
  r.register('bots.list', () => bots.list())
  r.register('bots.get', ({ botId }) => bots.get(botId))
  r.register('bots.create', ({ bot }) => bots.create(bot))
  r.register('bots.update', ({ botId, patch }) => bots.update(botId, patch))
  r.register('bots.delete', ({ botId }) => bots.delete(botId))
  r.register('bots.seen', ({ botId }) => bots.seen(botId))
  r.register('bots.resetChat', ({ botId }) => bots.resetChat(botId))

  r.register('bots.cards.list', ({ botId }) => bots.cardList(botId))
  r.register('bots.cards.set', ({ botId, ...change }) => bots.cardSet(botId, change))
  r.register('bots.inbox.list', (params) => bots.inboxList(params ?? {}))

  r.register('bots.knowledge.list', ({ botId }) => bots.knowledgeList(botId))
  r.register('bots.knowledge.addFile', ({ botId, path }) => bots.knowledgeAddFile(botId, path))
  r.register('bots.knowledge.addNote', ({ botId, name, content }) =>
    bots.knowledgeAddNote(botId, name, content),
  )
  r.register('bots.knowledge.remove', ({ botId, name }) => bots.knowledgeRemove(botId, name))

  r.register('bots.blueprint.export', async ({ botId }) => {
    const ext = marketplace ? await marketplace.extensions(botId) : null
    const slugs = ext
      ? ext.skills.filter((s) => s.enabled && s.source === 'catalog').map((s) => s.slug)
      : []
    return bots.exportBlueprint(botId, slugs)
  })
  r.register('bots.blueprint.create', (params) =>
    bots.createFromBlueprint(
      params,
      marketplace
        ? async (botId, slugs) => {
            for (const slug of slugs) {
              await marketplace.install(slug, [botId]).catch(() => undefined)
            }
          }
        : undefined,
    ),
  )

  r.register('bots.memory.list', ({ botId }) => bots.memoryList(botId))
  r.register('bots.memory.add', ({ botId, text }) => bots.memoryAdd(botId, text, 'user'))
  r.register('bots.memory.remove', ({ botId, factId }) => bots.memoryRemove(botId, factId))

  r.register('bots.routines.list', ({ botId }) => bots.routineList(botId))
  r.register('bots.routines.add', ({ botId, routine }) => bots.routineAdd(botId, routine))
  r.register('bots.routines.update', ({ botId, routineId, patch }) =>
    bots.routineUpdate(botId, routineId, patch),
  )
  r.register('bots.routines.remove', ({ botId, routineId }) => bots.routineRemove(botId, routineId))
  r.register('bots.routines.runNow', ({ botId, routineId }) => bots.runNow(botId, routineId))
  r.register('bots.runs.list', ({ botId, limit }) => bots.runList(botId, limit))
}
