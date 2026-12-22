import { useEffect, useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { MarketplaceEntry, MarketplaceItem, McpServer } from '@ari/contracts/bots'
import { MARKETPLACE_CATEGORIES } from '@ari/contracts/bots'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { Dialog } from '@ari/ui/dialog'
import { cx, iconButton, tab as tabClass, tabSelected } from '../../../lib/recipes'
import { SETTINGS_FIELD_CLASS } from '../../settings/SettingsSection'
import { setBotsRoute, upsertBot } from '../bots-store'
import { CustomTab } from './CustomTab'
import { EntryPage, ServerPage } from './EntryPage'
import {
  CATEGORY_LABEL,
  isInstalled,
  serverState,
  useMarketplaceData,
  type MarketplaceData,
} from './extensions-data'
import { HINT, EntryTile, StateText } from './parts'

export type MarketplaceTab =
  'connectors' | 'playbooks' | 'blueprints' | 'skills' | 'installed' | 'custom'

const TABS: readonly (readonly [MarketplaceTab, string])[] = [
  ['connectors', 'Connectors'],
  ['playbooks', 'Web apps'],
  ['blueprints', 'Ready-made bots'],
  ['skills', 'Skills'],
  ['installed', 'Installed'],
  ['custom', 'Custom'],
]

/** What the dialog opens on, for callers that send the user to one thing. */
export interface MarketplaceStart {
  tab?: MarketplaceTab
  /** A catalog entry to open. */
  slug?: string
  /** A saved server to open. */
  serverId?: string
}

type Page = { kind: 'entry'; slug: string } | { kind: 'server'; serverId: string } | null

const CHIP =
  'inline-flex h-6 items-center rounded-md px-2 text-[12.5px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring aria-pressed:bg-fg/9 aria-pressed:text-fg'
const CARD =
  'group flex min-h-[92px] flex-col gap-2 rounded-xl border border-border p-3 text-left transition-colors hover:border-border-strong hover:bg-fg/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

function matches(entry: MarketplaceEntry, query: string): boolean {
  if (query === '') return true
  const text = `${entry.name} ${entry.publisher} ${entry.summary} ${entry.category}`.toLowerCase()
  return query.split(/\s+/).every((word) => text.includes(word))
}

function EntryCard({
  item,
  server,
  onOpen,
}: {
  item: MarketplaceItem
  server: McpServer | null
  onOpen: () => void
}) {
  const { entry } = item
  return (
    <li>
      <button type="button" onClick={onOpen} className={cx(CARD, 'h-full w-full')}>
        <span className="flex w-full items-center gap-2.5">
          {entry.kind === 'blueprint' && entry.blueprint?.look ? (
            <BotAvatar look={entry.blueprint.look} size={32} />
          ) : (
            <EntryTile name={entry.name} />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-fg">{entry.name}</span>
            <span className="block truncate text-[12.5px] text-fg-subtle">
              {entry.kind === 'skill'
                ? 'Skill'
                : entry.kind === 'playbook'
                  ? 'Bot browser'
                  : entry.kind === 'blueprint'
                    ? CATEGORY_LABEL[entry.category]
                    : entry.publisher}
            </span>
          </span>
          {server ? (
            <StateText state={serverState(server)} />
          ) : isInstalled(item) ? (
            <span className="shrink-0 text-[12.5px] text-fg-subtle">Installed</span>
          ) : null}
        </span>
        <span className="line-clamp-2 text-[13px] leading-[1.45] text-fg-muted">
          {entry.summary}
        </span>
      </button>
    </li>
  )
}

function Grid({
  items,
  data,
  onOpen,
  empty,
}: {
  items: readonly MarketplaceItem[]
  data: MarketplaceData
  onOpen: (slug: string) => void
  empty: string
}) {
  if (items.length === 0) {
    return empty ? <p className={cx(HINT, 'px-6 py-8 text-center')}>{empty}</p> : null
  }
  return (
    <ul className="grid grid-cols-1 gap-2.5 px-6 pb-6 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <EntryCard
          key={item.entry.slug}
          item={item}
          server={data.servers.find((server) => server.id === item.serverId) ?? null}
          onOpen={() => onOpen(item.entry.slug)}
        />
      ))}
    </ul>
  )
}

/**
 * The marketplace: connectors and skills that ship with Ari, what this
 * machine has installed, and a place to add things that are not listed.
 * Installs apply to `botId` by default when the dialog is opened from a bot.
 */
export function MarketplaceDialog({
  open,
  onClose,
  botId,
  start,
}: {
  open: boolean
  onClose: () => void
  /** Preselects the bot that installs apply to. */
  botId?: string
  start?: MarketplaceStart
}): React.JSX.Element | null {
  const { data, error, reload } = useMarketplaceData(open)
  const [tab, setTab] = useState<MarketplaceTab>('connectors')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<MarketplaceEntry['category'] | null>(null)
  const [page, setPage] = useState<Page>(null)

  // Each opening starts where the caller pointed, not where the last one ended.
  const startTab = start?.tab
  const startSlug = start?.slug
  const startServer = start?.serverId
  useEffect(() => {
    if (!open) return
    setTab(startTab ?? 'connectors')
    setQuery('')
    setCategory(null)
    setPage(
      startSlug
        ? { kind: 'entry', slug: startSlug }
        : startServer
          ? { kind: 'server', serverId: startServer }
          : null,
    )
  }, [open, startTab, startSlug, startServer])

  const kind: MarketplaceEntry['kind'] =
    tab === 'skills'
      ? 'skill'
      : tab === 'playbooks'
        ? 'playbook'
        : tab === 'blueprints'
          ? 'blueprint'
          : 'connector'
  const needle = query.trim().toLowerCase()
  const listed = useMemo(
    () => (data?.items ?? []).filter((item) => item.entry.kind === kind),
    [data, kind],
  )
  const categories = useMemo(
    () => MARKETPLACE_CATEGORIES.filter((id) => listed.some((item) => item.entry.category === id)),
    [listed],
  )
  const shown = listed.filter(
    (item) =>
      matches(item.entry, needle) && (category === null || item.entry.category === category),
  )
  const installed = (data?.items ?? []).filter(
    (item) => isInstalled(item) && matches(item.entry, needle),
  )
  const custom = (data?.servers ?? []).filter(
    (server) =>
      server.catalogSlug === null &&
      (needle === '' || `${server.title} ${server.name}`.toLowerCase().includes(needle)),
  )

  const openItem =
    page?.kind === 'entry' ? data?.items.find((item) => item.entry.slug === page.slug) : undefined
  const openServer =
    page?.kind === 'server'
      ? data?.servers.find((server) => server.id === page.serverId)
      : undefined
  const browsing = openItem === undefined && openServer === undefined

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Content
        size="lg"
        aria-label="Marketplace"
        aria-labelledby={undefined}
        aria-describedby={undefined}
        className="h-[min(720px,88vh)]! w-[min(980px,94vw)]!"
      >
        <header className="flex shrink-0 items-center gap-3 px-6 pb-3 pt-5">
          <h2 className="text-[15px] font-medium text-fg">Marketplace</h2>
          <span className="flex-1" />
          {browsing && tab !== 'custom' ? (
            <label className="relative">
              <Search
                size={13}
                strokeWidth={1.8}
                aria-hidden
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle"
              />
              <input
                type="search"
                aria-label="Search the marketplace"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search"
                className={cx(SETTINGS_FIELD_CLASS, 'w-56 pl-8')}
              />
            </label>
          ) : null}
          <button type="button" aria-label="Close" onClick={onClose} className={iconButton}>
            <X size={15} strokeWidth={1.8} aria-hidden />
          </button>
        </header>

        {error ? (
          <p role="alert" className="shrink-0 px-6 pb-3 text-[13px] text-danger">
            {error}
          </p>
        ) : null}

        {data === null ? (
          error ? null : (
            <p className={cx(HINT, 'px-6')}>Loading…</p>
          )
        ) : openItem ? (
          <EntryPage
            key={openItem.entry.slug}
            item={openItem}
            server={data.servers.find((server) => server.id === openItem.serverId) ?? null}
            bots={data.bots}
            {...(botId ? { botId } : {})}
            nameOf={(slug) =>
              data.items.find((item) => item.entry.slug === slug)?.entry.name ?? slug
            }
            onBack={() => setPage(null)}
            onChanged={reload}
            onBotCreated={(view) => {
              upsertBot(view)
              onClose()
              setBotsRoute({ kind: 'chat', botId: view.bot.id })
            }}
          />
        ) : openServer ? (
          <ServerPage
            key={openServer.id}
            server={openServer}
            bots={data.bots}
            onBack={() => setPage(null)}
            onChanged={reload}
          />
        ) : (
          <>
            <nav aria-label="Marketplace sections" className="flex shrink-0 gap-0.5 px-5 pb-3">
              {TABS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={tab === id}
                  onClick={() => {
                    setTab(id)
                    setCategory(null)
                  }}
                  className={cx(tabClass, tab === id && tabSelected)}
                >
                  {label}
                </button>
              ))}
            </nav>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {tab === 'connectors' ||
              tab === 'playbooks' ||
              tab === 'blueprints' ||
              tab === 'skills' ? (
                <>
                  <div
                    role="group"
                    aria-label="Category"
                    className="flex flex-wrap gap-0.5 px-5 pb-3"
                  >
                    <button
                      type="button"
                      aria-pressed={category === null}
                      onClick={() => setCategory(null)}
                      className={CHIP}
                    >
                      All
                    </button>
                    {categories.map((id) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={category === id}
                        onClick={() => setCategory(id)}
                        className={CHIP}
                      >
                        {CATEGORY_LABEL[id]}
                      </button>
                    ))}
                  </div>
                  <Grid
                    items={shown}
                    data={data}
                    onOpen={(slug) => setPage({ kind: 'entry', slug })}
                    empty="Nothing matches. Try another word, or add it under Custom."
                  />
                </>
              ) : tab === 'installed' ? (
                <>
                  <Grid
                    items={installed}
                    data={data}
                    onOpen={(slug) => setPage({ kind: 'entry', slug })}
                    empty={custom.length > 0 ? '' : 'Nothing installed yet.'}
                  />
                  {custom.length > 0 ? (
                    <section aria-label="Custom servers" className="px-6 pb-6">
                      <h3 className="mb-2 text-[13px] font-medium text-fg-subtle">
                        Custom servers
                      </h3>
                      <ul className="divide-y divide-border rounded-xl border border-border">
                        {custom.map((server) => (
                          <li key={server.id}>
                            <button
                              type="button"
                              onClick={() => setPage({ kind: 'server', serverId: server.id })}
                              className="flex h-11 w-full items-center gap-3 px-3 text-left transition-colors hover:bg-fg/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                            >
                              <span className="min-w-0 flex-1 truncate text-sm text-fg">
                                {server.title}
                              </span>
                              <StateText state={serverState(server)} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                </>
              ) : (
                <CustomTab bots={data.bots} {...(botId ? { botId } : {})} onChanged={reload} />
              )}
            </div>
          </>
        )}
      </Dialog.Content>
    </Dialog>
  )
}
