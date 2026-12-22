import { useEffect, useState, type FormEvent } from 'react'
import { ChevronRight, Link2, UsersRound, type LucideIcon } from 'lucide-react'
import {
  COWORK_NAME_MAX,
  parseCoworkInviteLink,
  type CoworkInvitePreview,
} from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, primaryButton, quietButton } from '../../lib/recipes'
import { errorText, setActiveTeam, setCoworkRoute } from './cowork-store'
import { GitHubSignIn, useServerRules } from './GitHubSignIn'
import { FIELD, LABEL } from './cowork-parts'
import { currentProfile, setProfile } from '../profile/profile-store'

const NAME_KEY = 'ari.cowork.name'

function rememberedName(): string {
  const profile = currentProfile()?.name
  if (profile) return profile
  try {
    return localStorage.getItem(NAME_KEY) ?? ''
  } catch {
    return ''
  }
}
/** The name given to a team is the profile's name, so every team shows the same one. */
function rememberName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name)
  } catch {
    // A convenience only.
  }
  if (currentProfile()?.name !== name)
    void rpc
      .invoke('profile.save', { name })
      .then(setProfile)
      .catch(() => undefined)
}

function Page({
  title,
  lead,
  children,
}: {
  title: string
  lead: string
  children: React.ReactNode
}) {
  return (
    <section aria-label={title} className="ari-stage relative flex min-w-0 flex-1 flex-col">
      <div className="ari-scroll relative min-h-0 flex-1 overflow-y-auto px-12 pb-10 pt-[clamp(48px,16vh,160px)]">
        <div className="mx-auto w-full max-w-[520px]">
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-fg">
            {title}
          </h1>
          <p className="mt-1.5 text-[14px] text-fg-muted">{lead}</p>
          <div className="mt-7">{children}</div>
        </div>
      </div>
    </section>
  )
}

/** One of the two ways into a team. */
function WayIn({
  icon: Icon,
  title,
  detail,
  onClick,
}: {
  icon: LucideIcon
  title: string
  detail: string
  onClick: () => void
}) {
  return (
    <div className="border-b border-border">
      <button
        type="button"
        onClick={onClick}
        className="group -mx-2.5 flex w-[calc(100%+20px)] items-center gap-3.5 rounded-lg px-2.5 py-3.5 text-left transition-colors hover:bg-fg/[0.045] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
      >
        <Icon size={18} strokeWidth={1.6} aria-hidden className="shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-fg">{title}</span>
          <span className="mt-0.5 block text-[13px] text-fg-subtle">{detail}</span>
        </span>
        <ChevronRight
          size={16}
          strokeWidth={1.6}
          aria-hidden
          className="shrink-0 text-fg-subtle transition-colors group-hover:text-fg"
        />
      </button>
    </div>
  )
}

/** First visit: what a team is, and the two ways in. */
export function CoworkWelcome() {
  return (
    <Page
      title="Work with your team"
      lead="Share projects and threads with teammates. Everyone brings their own agents, which run on their own machine and account, and you all work in the same threads."
    >
      <div className="border-t border-border">
        <WayIn
          icon={Link2}
          title="Join a team"
          detail="Paste the invite link a teammate sent you."
          onClick={() => setCoworkRoute({ kind: 'join' })}
        />
        <WayIn
          icon={UsersRound}
          title="Create a team"
          detail="Host it on this computer, or on a server you or your company runs."
          onClick={() => setCoworkRoute({ kind: 'create' })}
        />
      </div>
      <p className="mt-6 text-[12.5px] leading-relaxed text-fg-subtle">
        The team server only keeps the conversation, tasks and who is online. Your code stays in
        your git remote, and your agents never leave your machine.
      </p>
    </Page>
  )
}

const WHERE_OPTION =
  'h-7 rounded-md px-2.5 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

export function CreateTeam({ hasTeams }: { hasTeams: boolean }) {
  /** Host the team server in this Ari, or use one that runs elsewhere. */
  const [where, setWhere] = useState<'here' | 'server'>('here')
  const [server, setServer] = useState('')
  const [team, setTeam] = useState('')
  const [name, setName] = useState(rememberedName)
  const [signupToken, setSignupToken] = useState('')
  const [login, setLogin] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const rules = useServerRules(where === 'server' ? server.trim() : null)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    setError(null)
    if (where === 'here') {
      if (!team.trim() || !name.trim()) return setError('Name the team, and tell it your name.')
      setBusy(true)
      try {
        const created = await rpc.invoke('cowork.host.create', {
          team: team.trim(),
          name: name.trim(),
        })
        rememberName(name.trim())
        setActiveTeam(created.teamId)
      } catch (reason) {
        setError(errorText(reason))
        setBusy(false)
      }
      return
    }
    if (!server.trim()) return setError('Enter the team server’s address.')
    if (rules.github && !login) return setError('Sign in with GitHub first.')
    if (!team.trim() || !name.trim()) return setError('Name the team, and tell it your name.')
    setBusy(true)
    try {
      const created = await rpc.invoke('cowork.create', {
        server: server.trim(),
        team: team.trim(),
        name: name.trim(),
        ...(signupToken.trim() ? { signupToken: signupToken.trim() } : {}),
      })
      rememberName(name.trim())
      setActiveTeam(created.teamId)
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  return (
    <Page title="Create a team" lead="You become its owner and can invite people with a link.">
      <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
        <div className="flex flex-col gap-1.5">
          <span id="cowork-where" className={LABEL}>
            Team server
          </span>
          <div
            role="radiogroup"
            aria-labelledby="cowork-where"
            className="flex w-fit gap-0.5 rounded-lg bg-fg/[0.05] p-0.5"
          >
            {(
              [
                ['here', 'Host on this computer'],
                ['server', 'On a server you or your company runs'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={where === value}
                onClick={() => {
                  setWhere(value)
                  setError(null)
                }}
                className={cx(
                  WHERE_OPTION,
                  where === value
                    ? 'bg-surface-0 text-fg shadow-sm'
                    : 'text-fg-muted hover:text-fg',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {where === 'here' ? (
            <span className="text-[12px] text-fg-subtle">
              Ari runs the team server while it is open. People on your network can join right away.
              For anyone else, turn on Reachable over the internet in Settings, Team.
            </span>
          ) : null}
        </div>
        {where === 'server' ? (
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Address</span>
            <input
              value={server}
              onChange={(e) => {
                setServer(e.target.value)
                setLogin(null)
              }}
              placeholder="https://team.example.com"
              autoFocus
              className={FIELD}
            />
            <span className="text-[12px] text-fg-subtle">
              Run your own with Docker: see apps/cowork-server in the Ari repository.
            </span>
          </label>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Team name</span>
            <input
              value={team}
              onChange={(e) => setTeam(e.target.value)}
              placeholder="Northwind"
              maxLength={COWORK_NAME_MAX}
              className={FIELD}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Your name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Maya"
              maxLength={COWORK_NAME_MAX}
              className={FIELD}
            />
          </label>
        </div>
        {rules.github ? (
          <GitHubSignIn
            key={server.trim()}
            server={server.trim()}
            login={login}
            onSignedIn={(next) => {
              setLogin(next)
              setName((current) => current || next)
            }}
          />
        ) : null}
        {rules.signupToken ? (
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Signup token</span>
            <input
              type="password"
              value={signupToken}
              onChange={(e) => setSignupToken(e.target.value)}
              placeholder="From whoever runs this server"
              className={FIELD}
            />
          </label>
        ) : null}
        {error ? <p className="text-[12.5px] text-danger">{error}</p> : null}
        <div className="flex items-center gap-2">
          <button type="submit" disabled={busy} className={cx(primaryButton, 'h-[30px] px-3')}>
            {busy ? 'Creating…' : 'Create team'}
          </button>
          <button
            type="button"
            onClick={() => setCoworkRoute({ kind: hasTeams ? 'home' : 'join' })}
            className={quietButton}
          >
            {hasTeams ? 'Cancel' : 'I have an invite instead'}
          </button>
        </div>
      </form>
    </Page>
  )
}

export function JoinTeam({ hasTeams }: { hasTeams: boolean }) {
  const [link, setLink] = useState('')
  const [name, setName] = useState(rememberedName)
  const [preview, setPreview] = useState<CoworkInvitePreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [login, setLogin] = useState<string | null>(null)
  const server = parseCoworkInviteLink(link)?.server ?? null
  const rules = useServerRules(server)

  useEffect(() => {
    setPreview(null)
    if (!parseCoworkInviteLink(link)) return
    let alive = true
    rpc
      .invoke('cowork.preview', { link: link.trim() })
      .then((next) => {
        if (!alive) return
        setPreview(next)
        setError(null)
      })
      .catch((reason: unknown) => {
        if (alive) setError(errorText(reason))
      })
    return () => {
      alive = false
    }
  }, [link])

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    setError(null)
    if (!parseCoworkInviteLink(link))
      return setError('Paste the whole invite link, starting with https://')
    if (rules.github && !login) return setError('Sign in with GitHub first.')
    if (!name.trim()) return setError('Tell the team your name.')
    setBusy(true)
    try {
      const joined = await rpc.invoke('cowork.join', { link: link.trim(), name: name.trim() })
      rememberName(name.trim())
      setActiveTeam(joined.teamId)
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  return (
    <Page title="Join a team" lead="Paste the invite link a teammate sent you.">
      <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Invite link</span>
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="https://team.example.com/join/…"
            autoFocus
            className={cx(FIELD, 'font-mono text-[12px]')}
          />
        </label>
        {preview ? (
          <p className="rounded-lg border border-border bg-surface-1 px-3 py-2 text-[13px] text-fg-muted">
            <span className="font-medium text-fg">{preview.invitedBy}</span> invited you to{' '}
            <span className="font-medium text-fg">{preview.teamName}</span> ·{' '}
            {preview.members === 1 ? '1 person' : `${String(preview.members)} people`}
          </p>
        ) : null}
        {server && rules.github ? (
          <GitHubSignIn
            key={server}
            server={server}
            login={login}
            onSignedIn={(next) => {
              setLogin(next)
              setName((current) => current || next)
            }}
          />
        ) : null}
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Your name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Jay"
            maxLength={COWORK_NAME_MAX}
            className={FIELD}
          />
        </label>
        {error ? <p className="text-[12.5px] text-danger">{error}</p> : null}
        <div className="flex items-center gap-2">
          <button type="submit" disabled={busy} className={cx(primaryButton, 'h-[30px] px-3')}>
            {busy ? 'Joining…' : preview ? `Join ${preview.teamName}` : 'Join team'}
          </button>
          <button
            type="button"
            onClick={() => setCoworkRoute({ kind: hasTeams ? 'home' : 'create' })}
            className={hasTeams ? quietButton : outlineButton}
          >
            {hasTeams ? 'Cancel' : 'Create a team instead'}
          </button>
        </div>
      </form>
    </Page>
  )
}
