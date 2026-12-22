import { useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, ExternalLink } from 'lucide-react'
import { DEFAULT_PERMISSION_MODE } from '@ari/contracts/common'
import type { BotView, MarketplaceItem, McpServer, SecretField } from '@ari/contracts/bots'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { Switch } from '@ari/ui/switch'
import { cx, outlineButton, primaryButton, quietButton } from '../../../lib/recipes'
import { rpc } from '../../../lib/rpc'
import { loadLastPick } from '../../composer/last-pick'
import { BrainPickers, type Brain } from '../BotBrain'
import {
  CATEGORY_LABEL,
  SIGN_IN_LABEL,
  errorText,
  isInstalled,
  scopeIds,
  scopeOf,
  serverState,
  type BotScope,
} from './extensions-data'
import { BotPicker, ERROR, HINT, EntryTile, LABEL, SecretFields, StateText } from './parts'

function PageShell({
  onBack,
  tile,
  title,
  subtitle,
  aside,
  children,
}: {
  onBack: () => void
  tile: string
  title: string
  subtitle: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-6">
      <button type="button" onClick={onBack} className={cx(quietButton, '-ml-2 mb-3 self-start')}>
        <ArrowLeft size={14} strokeWidth={1.8} aria-hidden />
        Back
      </button>
      <div className="flex items-center gap-3">
        <EntryTile name={tile} size={40} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] font-medium text-fg">{title}</h3>
          <p className="truncate text-[13px] text-fg-subtle">{subtitle}</p>
        </div>
        {aside}
      </div>
      {children}
    </div>
  )
}

/**
 * The part every server shares, catalog or custom: its secrets, who may use
 * it, and saving. `apply` saves the bot list and answers with the server's id,
 * which is how a connector that is not installed yet gets installed.
 */
function ServerForm({
  fields,
  server,
  bots,
  initialScope,
  submitLabel,
  apply,
  remove,
  removeLabel,
  onChanged,
  onRemoved,
}: {
  fields: readonly SecretField[]
  server: McpServer | null
  bots: readonly BotView[]
  initialScope: BotScope
  submitLabel: string
  apply: (botIds: string[] | null) => Promise<string | null>
  remove?: () => Promise<unknown>
  removeLabel?: string
  onChanged: () => Promise<void>
  onRemoved: () => void
}) {
  const [scope, setScope] = useState<BotScope>(initialScope)
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(work: () => Promise<void>): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent): void {
    event.preventDefault()
    if (!scope.all && scope.ids.length === 0) {
      setError('Pick at least one bot, or choose All bots.')
      return
    }
    void run(async () => {
      const serverId = await apply(scopeIds(scope))
      const typed = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ''))
      if (serverId !== null && Object.keys(typed).length > 0) {
        await rpc.invoke('mcp.servers.setSecrets', { serverId, values: typed })
      }
      // Typed values leave the page as soon as they are stored.
      setValues({})
      await onChanged()
    })
  }

  return (
    <form className="mt-5 flex flex-col gap-5" noValidate onSubmit={submit}>
      <SecretFields
        fields={fields}
        saved={server?.secretsSet ?? []}
        values={values}
        onChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))}
      />
      <BotPicker
        bots={bots}
        scope={scope}
        onChange={setScope}
        allHint="including ones you make later"
      />
      {server ? (
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className={LABEL}>Turned on</p>
            <p className={HINT}>Off keeps the setup and stops bots from using it.</p>
          </div>
          <Switch
            aria-label="Turned on"
            checked={server.enabled}
            disabled={busy}
            onCheckedChange={(enabled) =>
              void run(async () => {
                await rpc.invoke('mcp.servers.update', { serverId: server.id, patch: { enabled } })
                await onChanged()
              })
            }
          />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className={ERROR}>
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={busy} className={primaryButton}>
          {submitLabel}
        </button>
        {remove ? (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await remove()
                await onChanged()
                onRemoved()
              })
            }
            className={outlineButton}
          >
            {removeLabel ?? 'Remove'}
          </button>
        ) : null}
      </div>
    </form>
  )
}

/** One marketplace entry: what it is, how it signs in, and installing it. */
export function EntryPage({
  item,
  server,
  bots,
  botId,
  nameOf = (slug) => slug,
  onBack,
  onChanged,
  onBotCreated,
}: {
  item: MarketplaceItem
  /** The saved server, for an installed connector. */
  server: McpServer | null
  bots: readonly BotView[]
  /** Preselects this bot for something not installed yet. */
  botId?: string
  /** Another entry's name, for what a ready-made bot comes with. */
  nameOf?: (slug: string) => string
  onBack: () => void
  onChanged: () => Promise<void>
  onBotCreated?: (view: BotView) => void
}) {
  const { entry } = item
  const installed = isInstalled(item)
  const preselected: BotScope = botId ? { all: false, ids: [botId] } : { all: true }

  const header = (
    <>
      <p className="mt-4 whitespace-pre-line text-[13.5px] leading-[1.55] text-fg-muted">
        {entry.description || entry.summary}
      </p>
      {entry.homepage ? (
        <a
          href={entry.homepage}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex items-center gap-1 self-start text-[13px] text-fg-subtle hover:text-fg"
        >
          {new URL(entry.homepage).hostname.replace(/^www\./, '')}
          <ExternalLink size={12} strokeWidth={1.8} aria-hidden />
        </a>
      ) : null}
    </>
  )

  if (entry.kind === 'connector') {
    const transport = entry.server?.transport
    return (
      <PageShell
        onBack={onBack}
        tile={entry.name}
        title={entry.name}
        subtitle={`${entry.publisher} · ${CATEGORY_LABEL[entry.category]}`}
        aside={server ? <StateText state={serverState(server)} /> : undefined}
      >
        {header}
        <dl className="mt-4 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-xl border border-border bg-surface-0/50 px-3.5 py-3 text-[13px]">
          <dt className="text-fg-subtle">Sign-in</dt>
          <dd className="text-fg-muted">{SIGN_IN_LABEL[entry.signIn ?? 'none']}</dd>
          <dt className="text-fg-subtle">Runs</dt>
          <dd className="min-w-0 truncate font-mono text-xs leading-5 text-fg-muted">
            {transport?.kind === 'http'
              ? transport.url
              : transport
                ? [transport.command, ...transport.args].join(' ')
                : ''}
          </dd>
        </dl>
        <ServerForm
          // A fresh form once it is installed, so "Saved" reflects the new state.
          key={server?.id ?? 'new'}
          fields={server?.secrets ?? entry.server?.secrets ?? []}
          server={server}
          bots={bots}
          initialScope={server ? scopeOf(server.botIds) : preselected}
          submitLabel={installed ? 'Save' : 'Connect'}
          apply={async (botIds) =>
            (await rpc.invoke('marketplace.install', { slug: entry.slug, botIds })).serverId
          }
          {...(installed
            ? { remove: () => rpc.invoke('marketplace.uninstall', { slug: entry.slug }) }
            : {})}
          onChanged={onChanged}
          onRemoved={() => undefined}
        />
      </PageShell>
    )
  }

  if (entry.kind === 'blueprint' && entry.blueprint) {
    return (
      <BlueprintPage
        entry={entry}
        nameOf={nameOf}
        onBack={onBack}
        onCreated={(view) => onBotCreated?.(view)}
      />
    )
  }

  return (
    <PageShell
      onBack={onBack}
      tile={entry.name}
      title={entry.name}
      subtitle={`${entry.kind === 'playbook' ? 'Web app (bot browser)' : 'Skill'} · ${CATEGORY_LABEL[entry.category]}`}
      aside={
        installed ? (
          <span className="shrink-0 text-[12.5px] text-fg-subtle">Installed</span>
        ) : undefined
      }
    >
      {header}
      {entry.kind === 'playbook' ? (
        <dl className="mt-4 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-xl border border-border bg-surface-0/50 px-3.5 py-3 text-[13px]">
          <dt className="text-fg-subtle">Sign-in</dt>
          <dd className="text-fg-muted">{SIGN_IN_LABEL.browser}</dd>
          {entry.siteUrl ? (
            <>
              <dt className="text-fg-subtle">Site</dt>
              <dd className="truncate font-mono text-xs leading-5 text-fg-muted">
                {entry.siteUrl}
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}
      <SkillForm
        key={installed ? 'installed' : 'new'}
        item={item}
        bots={bots}
        initialScope={
          installed
            ? bots.length > 0 && bots.every(({ bot }) => item.botIds?.includes(bot.id))
              ? { all: true }
              : { all: false, ids: item.botIds ?? [] }
            : preselected
        }
        onChanged={onChanged}
      />
      {entry.skillMd ? (
        <details className="mt-5">
          <summary className="cursor-pointer text-[13px] text-fg-subtle hover:text-fg">
            {entry.kind === 'playbook' ? 'Read the playbook' : 'Read the skill'}
          </summary>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-fg/[0.03] p-3 font-mono text-xs leading-5 text-fg-muted">
            {entry.skillMd}
          </pre>
        </details>
      ) : null}
    </PageShell>
  )
}

function BlueprintPage({
  entry,
  nameOf,
  onBack,
  onCreated,
}: {
  entry: MarketplaceItem['entry']
  /** The catalog's name for something the bot comes with. */
  nameOf: (slug: string) => string
  onBack: () => void
  onCreated: (view: BotView) => void
}) {
  const blueprint = entry.blueprint!
  const [brain, setBrain] = useState<Brain>(() => {
    const last = loadLastPick()
    return {
      driverKind: last?.driverKind ?? 'claude',
      modelId: last?.modelId ?? null,
      effort: last?.effort ?? null,
      permissionMode: DEFAULT_PERMISSION_MODE,
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function create(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const view = await rpc.invoke('bots.blueprint.create', {
        blueprint,
        ...brain,
      })
      onCreated(view)
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-6">
      <button type="button" onClick={onBack} className={cx(quietButton, '-ml-2 mb-3 self-start')}>
        <ArrowLeft size={14} strokeWidth={1.8} aria-hidden />
        Back
      </button>
      <div className="flex items-center gap-3.5">
        {blueprint.look ? (
          <BotAvatar look={blueprint.look} size={48} />
        ) : (
          <EntryTile name={entry.name} size={44} />
        )}
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[16px] font-medium text-fg">{entry.name}</h3>
          <p className="truncate text-[13px] text-fg-subtle">
            Ready-made bot · {CATEGORY_LABEL[entry.category]}
          </p>
        </div>
      </div>
      <p className="mt-4 text-[13.5px] leading-[1.55] text-fg-muted">{entry.description}</p>
      <dl className="mt-4 grid grid-cols-[100px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
        <dt className="text-fg-subtle">Role</dt>
        <dd className="text-fg">{blueprint.role}</dd>
        {blueprint.extensions.length > 0 ? (
          <>
            <dt className="text-fg-subtle">Includes</dt>
            <dd className="text-fg-muted">{blueprint.extensions.map(nameOf).join(', ')}</dd>
          </>
        ) : null}
        {blueprint.routines.length > 0 ? (
          <>
            <dt className="text-fg-subtle">Routines</dt>
            <dd className="text-fg-muted">
              {blueprint.routines.map((r) => r.name).join(', ')} (paused until you turn them on)
            </dd>
          </>
        ) : null}
      </dl>
      <div className="mt-5 flex flex-wrap items-center gap-2 rounded-xl border border-border px-3.5 py-2.5">
        <span className="text-[13px] font-medium text-fg">Model</span>
        <span className="flex-1" />
        <BrainPickers
          brain={brain}
          permissions={false}
          onChange={(patch) => setBrain({ ...brain, ...patch })}
        />
      </div>
      {error ? (
        <p role="alert" className={cx(ERROR, 'mt-3')}>
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void create()}
          className={primaryButton}
        >
          {busy ? 'Creating…' : `Create ${blueprint.name}`}
        </button>
      </div>
    </div>
  )
}

/** Installs a catalog skill into the picked bots and takes it out of the ones unpicked. */
function SkillForm({
  item,
  bots,
  initialScope,
  onChanged,
}: {
  item: MarketplaceItem
  bots: readonly BotView[]
  initialScope: BotScope
  onChanged: () => Promise<void>
}) {
  const { slug } = item.entry
  const installed = isInstalled(item)
  const [scope, setScope] = useState<BotScope>(initialScope)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(work: () => Promise<void>): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await work()
      await onChanged()
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent): void {
    event.preventDefault()
    if (bots.length === 0) {
      setError('Make a bot first; a skill is installed into a bot.')
      return
    }
    if (!scope.all && scope.ids.length === 0) {
      setError('Pick at least one bot, or choose All bots.')
      return
    }
    void run(async () => {
      const target = scopeIds(scope)
      await rpc.invoke('marketplace.install', { slug, botIds: target })
      if (target !== null) {
        for (const botId of item.botIds ?? []) {
          if (!target.includes(botId)) await rpc.invoke('bots.skills.remove', { botId, slug })
        }
      }
    })
  }

  return (
    <form className="mt-5 flex flex-col gap-5" noValidate onSubmit={submit}>
      <BotPicker bots={bots} scope={scope} onChange={setScope} allHint="that exist now" />
      {error ? (
        <p role="alert" className={ERROR}>
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={busy} className={primaryButton}>
          {installed ? 'Save' : 'Install'}
        </button>
        {installed ? (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => void (await rpc.invoke('marketplace.uninstall', { slug })))
            }
            className={outlineButton}
          >
            Remove
          </button>
        ) : null}
      </div>
    </form>
  )
}

/** A server the user added by hand: the same setup, without a catalog entry behind it. */
export function ServerPage({
  server,
  bots,
  onBack,
  onChanged,
}: {
  server: McpServer
  bots: readonly BotView[]
  onBack: () => void
  onChanged: () => Promise<void>
}) {
  const { transport } = server
  return (
    <PageShell
      onBack={onBack}
      tile={server.title}
      title={server.title}
      subtitle={`Custom server · ${server.name}`}
      aside={<StateText state={serverState(server)} />}
    >
      <p className="mt-4 break-all font-mono text-xs leading-5 text-fg-muted">
        {transport.kind === 'http'
          ? transport.url
          : [transport.command, ...transport.args].join(' ')}
      </p>
      <ServerForm
        fields={server.secrets}
        server={server}
        bots={bots}
        initialScope={scopeOf(server.botIds)}
        submitLabel="Save"
        apply={async (botIds) => {
          await rpc.invoke('mcp.servers.update', { serverId: server.id, patch: { botIds } })
          return server.id
        }}
        remove={() => rpc.invoke('mcp.servers.remove', { serverId: server.id })}
        onChanged={onChanged}
        onRemoved={onBack}
      />
    </PageShell>
  )
}
