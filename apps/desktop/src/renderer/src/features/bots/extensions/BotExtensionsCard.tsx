import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, Plug, Trash2 } from 'lucide-react'
import type { BotExtensions } from '@ari/contracts/bots'
import { Switch } from '@ari/ui/switch'
import { card, cx, quietButton, rowAction } from '../../../lib/recipes'
import { rpc } from '../../../lib/rpc'
import { errorText, serverState } from './extensions-data'
import { MarketplaceDialog, type MarketplaceStart } from './MarketplaceDialog'
import { StateText } from './parts'

const CAPTION = 'mb-2 flex min-h-6 items-center text-[13px] font-medium text-fg-subtle'
const ROW = 'group/ext flex min-h-11 items-center gap-3 px-4 py-2'

/**
 * The "Skills and connections" card on a bot's profile: what this bot has,
 * with the switches that matter day to day. Everything else (keys, which bots,
 * adding more) happens in the marketplace, opened already pointed at this bot.
 */
export function BotExtensionsCard({ botId }: { botId: string }): React.JSX.Element | null {
  const [extensions, setExtensions] = useState<BotExtensions | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [market, setMarket] = useState<MarketplaceStart | null>(null)
  const request = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const mine = ++request.current
    try {
      const next = await rpc.invoke('bots.extensions.get', { botId })
      if (mine !== request.current) return
      setExtensions(next)
      setError(null)
    } catch (reason) {
      if (mine === request.current)
        setError(errorText(reason, 'Skills and connections are unavailable.'))
    }
  }, [botId])

  useEffect(() => {
    setExtensions(null)
    void load()
    return () => {
      request.current++
    }
  }, [load])

  /** Skill changes answer with the bot's new state, so no second read is needed. */
  async function change(work: () => Promise<BotExtensions>): Promise<void> {
    const mine = ++request.current
    try {
      const next = await work()
      if (mine === request.current) {
        setExtensions(next)
        setError(null)
      }
    } catch (reason) {
      if (mine === request.current) setError(errorText(reason))
    }
  }

  const skills = extensions?.skills ?? []
  const servers = extensions?.servers ?? []

  return (
    <section aria-label="Skills and connections">
      <h2 className={CAPTION}>
        Skills and connections
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setMarket({})}
          className={cx(quietButton, 'h-[22px] px-1.5')}
        >
          Add
        </button>
      </h2>
      <div className={card}>
        {error ? (
          <p role="alert" className="px-4 py-3 text-[13px] text-danger">
            {error}
          </p>
        ) : extensions === null ? (
          <p className="px-4 py-3 text-[13px] text-fg-subtle">Loading…</p>
        ) : skills.length === 0 && servers.length === 0 ? (
          <p className="px-4 py-3 text-[13px] text-fg-subtle">
            No skills or connections yet. Add some from the marketplace.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {skills.map((skill) => (
              <li key={`skill:${skill.slug}`} className={ROW}>
                <BookOpen
                  size={14}
                  strokeWidth={1.7}
                  aria-hidden
                  className="shrink-0 text-fg-subtle"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-fg">{skill.name}</p>
                  {skill.description ? (
                    <p className="truncate text-[13px] text-fg-subtle">{skill.description}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${skill.name}`}
                  title="Remove"
                  onClick={() =>
                    void change(() => rpc.invoke('bots.skills.remove', { botId, slug: skill.slug }))
                  }
                  className={cx(
                    rowAction,
                    'opacity-0 focus-visible:opacity-100 group-hover/ext:opacity-100',
                  )}
                >
                  <Trash2 size={12} strokeWidth={1.8} aria-hidden />
                </button>
                <Switch
                  aria-label={`${skill.name} enabled`}
                  checked={skill.enabled}
                  onCheckedChange={(enabled) =>
                    void change(() =>
                      rpc.invoke('bots.skills.setEnabled', { botId, slug: skill.slug, enabled }),
                    )
                  }
                />
              </li>
            ))}
            {servers.map((server) => {
              const state = serverState(server)
              return (
                <li key={`server:${server.id}`} className={ROW}>
                  <Plug
                    size={14}
                    strokeWidth={1.7}
                    aria-hidden
                    className="shrink-0 text-fg-subtle"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg">{server.title}</p>
                    <p className="truncate text-[13px] text-fg-subtle">
                      {server.botIds === null ? 'Shared with every bot' : 'Allowed for this bot'}
                    </p>
                  </div>
                  <StateText state={state} />
                  <button
                    type="button"
                    aria-label={`Set up ${server.title}`}
                    onClick={() =>
                      setMarket(
                        server.catalogSlug !== null
                          ? { slug: server.catalogSlug }
                          : { tab: 'installed', serverId: server.id },
                      )
                    }
                    className={cx(quietButton, 'h-[22px] px-1.5')}
                  >
                    {state === 'needs-setup' ? 'Set up' : 'Manage'}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <MarketplaceDialog
        open={market !== null}
        onClose={() => {
          setMarket(null)
          // Whatever was changed in there, the card shows it on the way out.
          void load()
        }}
        botId={botId}
        {...(market ? { start: market } : {})}
      />
    </section>
  )
}
