import { useState, type FormEvent } from 'react'
import { FolderOpen, Plus, X } from 'lucide-react'
import type { BotView, McpServerInput, SecretField } from '@ari/contracts/bots'
import { EXTENSION_SLUG } from '@ari/contracts/bots'
import { cx, outlineButton, primaryButton, rowAction } from '../../../lib/recipes'
import { rpc } from '../../../lib/rpc'
import { SKILL_TEMPLATE, errorText, parsePairs, scopeIds, type BotScope } from './extensions-data'
import { AREA, BotPicker, ERROR, FIELD, HINT, LABEL } from './parts'

const SEGMENT =
  'inline-flex h-7 items-center rounded-md px-2.5 text-[13px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring aria-pressed:bg-fg/9 aria-pressed:text-fg'
const SERVER_NAME = /^[a-z0-9][a-z0-9_-]{0,40}$/
const SECRET_KEY = /^[A-Za-z_][A-Za-z0-9_-]{0,80}$/

interface SecretRow {
  key: string
  value: string
}

function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-0.5">
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={SEGMENT}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

/** Adds an MCP server by hand: a local command or a remote address, with its secrets. */
function ServerForm({
  bots,
  botId,
  onAdded,
}: {
  bots: readonly BotView[]
  botId?: string
  onAdded: (message: string) => Promise<void>
}) {
  const [kind, setKind] = useState<'stdio' | 'http'>('stdio')
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [url, setUrl] = useState('')
  const [plain, setPlain] = useState('')
  const [secrets, setSecrets] = useState<SecretRow[]>([])
  const [scope, setScope] = useState<BotScope>(botId ? { all: false, ids: [botId] } : { all: true })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const local = kind === 'stdio'
  const setSecret = (index: number, patch: Partial<SecretRow>): void =>
    setSecrets((rows) => rows.map((row, at) => (at === index ? { ...row, ...patch } : row)))

  function build(): McpServerInput | string {
    const id = name.trim()
    if (!SERVER_NAME.test(id))
      return 'Name it with lowercase letters, digits, dashes or underscores.'
    const rows = secrets.filter((row) => row.key.trim() !== '' || row.value !== '')
    for (const row of rows) {
      if (!SECRET_KEY.test(row.key.trim())) {
        return local
          ? 'A secret needs a variable name, like API_KEY.'
          : 'A secret needs a header name, like Authorization.'
      }
    }
    const fields: SecretField[] = rows.map((row) => ({
      key: row.key.trim(),
      label: row.key.trim(),
      placement: local ? 'env' : 'header',
    }))
    const pairs = parsePairs(plain, local ? '=' : ':')
    const botIds = scopeIds(scope)
    if (botIds !== null && botIds.length === 0) return 'Pick at least one bot, or choose All bots.'
    if (local) {
      if (command.trim() === '') return 'Enter the command that starts the server.'
      return {
        name: id,
        title: id,
        transport: {
          kind: 'stdio',
          command: command.trim(),
          args: args
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
          ...(Object.keys(pairs).length > 0 ? { env: pairs } : {}),
        },
        secrets: fields,
        botIds,
      }
    }
    if (!/^https?:\/\/\S+$/.test(url.trim()))
      return 'Enter the server’s address, starting with https://.'
    return {
      name: id,
      title: id,
      transport: {
        kind: 'http',
        url: url.trim(),
        ...(Object.keys(pairs).length > 0 ? { headers: pairs } : {}),
      },
      secrets: fields,
      botIds,
    }
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy) return
    const server = build()
    if (typeof server === 'string') {
      setError(server)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const added = await rpc.invoke('mcp.servers.add', { server })
      const values = Object.fromEntries(
        secrets.filter((row) => row.value !== '').map((row) => [row.key.trim(), row.value]),
      )
      if (Object.keys(values).length > 0) {
        await rpc.invoke('mcp.servers.setSecrets', { serverId: added.id, values })
      }
      setName('')
      setCommand('')
      setArgs('')
      setUrl('')
      setPlain('')
      setSecrets([])
      await onAdded(`Added ${added.title}.`)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
      <Segments
        label="Server kind"
        value={kind}
        options={[
          ['stdio', 'Local command'],
          ['http', 'Remote address'],
        ]}
        onChange={setKind}
      />
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Name</span>
        <input
          aria-label="Name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="my-server"
          maxLength={41}
          spellCheck={false}
          className={FIELD}
        />
        <span className={HINT}>What the bot sees its tools grouped under.</span>
      </label>
      {local ? (
        <>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Command</span>
            <input
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="npx"
              spellCheck={false}
              className={cx(FIELD, 'font-mono text-xs')}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Arguments</span>
            <textarea
              aria-label="Arguments"
              value={args}
              onChange={(event) => setArgs(event.target.value)}
              placeholder={'-y\n@scope/server'}
              rows={3}
              spellCheck={false}
              className={AREA}
            />
            <span className={HINT}>
              One per line. ${'{BOT_HOME}'} stands for the bot’s home folder.
            </span>
          </label>
        </>
      ) : (
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Address</span>
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/mcp"
            spellCheck={false}
            className={cx(FIELD, 'font-mono text-xs')}
          />
        </label>
      )}
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>{local ? 'Variables' : 'Headers'}</span>
        <textarea
          aria-label={local ? 'Variables' : 'Headers'}
          value={plain}
          onChange={(event) => setPlain(event.target.value)}
          placeholder={local ? 'LOG_LEVEL=info' : 'X-Workspace: main'}
          rows={2}
          spellCheck={false}
          className={AREA}
        />
        <span className={HINT}>
          Plain values only, one per line. Keys and tokens go under Secrets, which are stored
          encrypted.
        </span>
      </label>
      <div className="flex flex-col gap-1.5">
        <span className={LABEL}>Secrets</span>
        {secrets.map((row, index) => (
          <div key={index} className="flex items-center gap-2">
            <input
              aria-label={local ? `Secret ${index + 1} variable` : `Secret ${index + 1} header`}
              value={row.key}
              onChange={(event) => setSecret(index, { key: event.target.value })}
              placeholder={local ? 'API_KEY' : 'Authorization'}
              spellCheck={false}
              className={cx(FIELD, 'w-44! font-mono text-xs')}
            />
            <input
              aria-label={`Secret ${index + 1} value`}
              type="password"
              autoComplete="off"
              value={row.value}
              onChange={(event) => setSecret(index, { value: event.target.value })}
              placeholder={local ? 'Value' : 'Bearer …'}
              className={FIELD}
            />
            <button
              type="button"
              aria-label={`Remove secret ${index + 1}`}
              onClick={() => setSecrets((rows) => rows.filter((_, at) => at !== index))}
              className={rowAction}
            >
              <X size={12} strokeWidth={1.8} aria-hidden />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => setSecrets((rows) => [...rows, { key: '', value: '' }])}
          className={cx(outlineButton, 'self-start')}
        >
          <Plus size={13} strokeWidth={1.8} aria-hidden />
          Add a secret
        </button>
      </div>
      <BotPicker
        bots={bots}
        scope={scope}
        onChange={setScope}
        allHint="including ones you make later"
      />
      {error ? (
        <p role="alert" className={ERROR}>
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className={cx(primaryButton, 'self-start')}>
        Add server
      </button>
    </form>
  )
}

/** Writes a SKILL.md by hand, or copies a skill folder, into one bot. */
function SkillForm({
  bots,
  botId,
  onAdded,
}: {
  bots: readonly BotView[]
  botId?: string
  onAdded: (message: string) => Promise<void>
}) {
  const [target, setTarget] = useState(botId ?? bots[0]?.bot.id ?? '')
  const [slug, setSlug] = useState('')
  const [skillMd, setSkillMd] = useState(SKILL_TEMPLATE)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const botName = bots.find(({ bot }) => bot.id === target)?.bot.name ?? 'the bot'

  async function run(work: () => Promise<string | null>): Promise<void> {
    if (busy) return
    if (target === '') {
      setError('Make a bot first; a skill is installed into a bot.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const message = await work()
      if (message !== null) await onAdded(message)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  function save(event: FormEvent): void {
    event.preventDefault()
    const id = slug.trim()
    if (!EXTENSION_SLUG.test(id)) {
      setError('Give it an id with lowercase letters, digits and dashes, like release-check.')
      return
    }
    void run(async () => {
      await rpc.invoke('bots.skills.write', { botId: target, slug: id, skillMd })
      setSlug('')
      setSkillMd(SKILL_TEMPLATE)
      return `Saved ${id} to ${botName}.`
    })
  }

  const importFolder = (): Promise<void> =>
    run(async () => {
      const { path } = await rpc.invoke('dialog.pickFolder', {})
      if (path === null) return null
      await rpc.invoke('bots.skills.installFolder', { botId: target, path })
      return `Imported the skill into ${botName}.`
    })

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={save}>
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Bot</span>
        <select
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          disabled={bots.length === 0}
          className={FIELD}
        >
          {bots.length === 0 ? <option value="">No bots yet</option> : null}
          {bots.map(({ bot }) => (
            <option key={bot.id} value={bot.id}>
              {bot.name}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <div className="min-w-0">
          <p className={LABEL}>Import a folder</p>
          <p className={HINT}>A folder with a SKILL.md and any text files it refers to.</p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void importFolder()}
          className={outlineButton}
        >
          <FolderOpen size={13} strokeWidth={1.8} aria-hidden />
          Choose folder
        </button>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Or write one: id</span>
        <input
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
          placeholder="release-check"
          maxLength={63}
          spellCheck={false}
          className={FIELD}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>SKILL.md</span>
        <textarea
          aria-label="SKILL.md"
          value={skillMd}
          onChange={(event) => setSkillMd(event.target.value)}
          rows={12}
          spellCheck={false}
          className={AREA}
        />
        <span className={HINT}>
          The description says when the bot should use the skill; that line is all it reads until
          then.
        </span>
      </label>
      {error ? (
        <p role="alert" className={ERROR}>
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className={cx(primaryButton, 'self-start')}>
        Save skill
      </button>
    </form>
  )
}

/** The Custom tab: things that are not in the catalog. */
export function CustomTab({
  bots,
  botId,
  onChanged,
}: {
  bots: readonly BotView[]
  botId?: string
  onChanged: () => Promise<void>
}) {
  const [mode, setMode] = useState<'server' | 'skill'>('server')
  const [notice, setNotice] = useState<string | null>(null)
  const added = async (message: string): Promise<void> => {
    setNotice(message)
    await onChanged()
  }
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-6 pb-6">
      <div className="flex items-center gap-3">
        <Segments
          label="What to add"
          value={mode}
          options={[
            ['server', 'MCP server'],
            ['skill', 'Skill'],
          ]}
          onChange={(next) => {
            setMode(next)
            setNotice(null)
          }}
        />
        {notice ? (
          <p role="status" className="text-[13px] text-success">
            {notice}
          </p>
        ) : null}
      </div>
      {mode === 'server' ? (
        <ServerForm bots={bots} {...(botId ? { botId } : {})} onAdded={added} />
      ) : (
        <SkillForm bots={bots} {...(botId ? { botId } : {})} onAdded={added} />
      )}
    </div>
  )
}
