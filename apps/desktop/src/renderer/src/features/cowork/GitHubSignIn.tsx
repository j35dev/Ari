import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { CoworkMyTeam, CoworkSignIn } from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, primaryButton, quietButton } from '../../lib/recipes'
import { errorText, setActiveTeam } from './cowork-store'

/** How a server lets people in, once its address is known. */
export function useServerRules(server: string | null): {
  signupToken: boolean
  github: boolean
} {
  const [rules, setRules] = useState({ signupToken: false, github: false })
  useEffect(() => {
    setRules({ signupToken: false, github: false })
    if (!server || !/^https?:\/\/[^/]+/.test(server)) return
    let alive = true
    // The address is typed a key at a time; ask once it looks finished.
    const timer = setTimeout(() => {
      rpc
        .invoke('cowork.health', { server })
        .then((health) => {
          if (alive)
            setRules({ signupToken: health.signup === 'token', github: health.signIn === 'github' })
        })
        .catch(() => undefined)
    }, 400)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [server])
  return rules
}

/**
 * Signs in to a team server with a GitHub device code: the code is typed on
 * github.com, so this app and the server never see a password. Afterwards it
 * offers the teams this person is already in, for a second computer.
 */
export function GitHubSignIn({
  server,
  login,
  onSignedIn,
}: {
  server: string
  login: string | null
  onSignedIn: (login: string) => void
}) {
  const [flow, setFlow] = useState<CoworkSignIn | null>(null)
  const [teams, setTeams] = useState<CoworkMyTeam[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  // A new handler from the parent must not restart the wait.
  const signedInRef = useRef(onSignedIn)
  signedInRef.current = onSignedIn

  useEffect(() => {
    if (!flow) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async (): Promise<void> => {
      try {
        const { signedIn } = await rpc.invoke('cowork.signIn.poll', { server, flow: flow.flow })
        if (!alive) return
        if (!signedIn) {
          timer = setTimeout(() => void poll(), flow.intervalMs)
          return
        }
        setFlow(null)
        signedInRef.current(signedIn.login)
        const mine = await rpc.invoke('cowork.signIn.teams', { server }).catch(() => [])
        if (alive) setTeams(mine)
      } catch (reason) {
        if (!alive) return
        setFlow(null)
        setError(errorText(reason, 'GitHub sign-in did not finish. Try again.'))
      }
    }
    timer = setTimeout(() => void poll(), flow.intervalMs)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [flow, server])

  async function start(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setFlow(await rpc.invoke('cowork.signIn.start', { server }))
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function open(team: CoworkMyTeam): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const joined = await rpc.invoke('cowork.signIn.open', { server, teamId: team.teamId })
      setActiveTeam(joined.teamId)
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  return (
    <div className="ari-theme-panel rounded-xl border border-border bg-surface-0/70 p-3 text-[13px]">
      {login ? (
        <p className="flex items-center gap-2 text-fg-muted">
          <Check size={14} aria-hidden className="text-success" />
          <span>
            Signed in as <span className="font-medium text-fg">{login}</span>
          </span>
        </p>
      ) : flow ? (
        <div className="flex flex-col gap-2.5">
          <p className="text-fg-muted">Enter this code on GitHub:</p>
          <div className="flex items-center gap-2">
            <code className="select-all rounded-lg bg-fg/[0.06] px-3 py-1 font-mono text-[18px] font-semibold tracking-[0.12em] text-fg">
              {flow.userCode}
            </code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(flow.userCode).then(() => setCopied(true))
              }}
              className={outlineButton}
            >
              {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <a
              href={flow.url}
              target="_blank"
              rel="noopener noreferrer"
              className={cx(primaryButton, 'no-underline')}
            >
              Open GitHub
            </a>
          </div>
          <p role="status" className="text-[12.5px] text-fg-subtle">
            Waiting for GitHub…{' '}
            <button type="button" onClick={() => setFlow(null)} className="underline">
              Cancel
            </button>
          </p>
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-fg-muted">
            This server asks who you are first. It sees your GitHub name, nothing else.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void start()}
            className={primaryButton}
          >
            Sign in with GitHub
          </button>
        </div>
      )}
      {teams.length > 0 ? (
        <div className="mt-2.5 border-t border-border pt-2">
          <p className="text-[12.5px] text-fg-subtle">Teams you are already in</p>
          {teams.map((team) => (
            <div key={team.teamId} className="flex h-9 items-center gap-2">
              <span className="min-w-0 truncate font-medium text-fg">{team.teamName}</span>
              <span className="text-[12.5px] text-fg-subtle">
                {team.members === 1 ? '1 person' : `${String(team.members)} people`}
              </span>
              <span className="flex-1" />
              <button
                type="button"
                disabled={busy}
                onClick={() => void open(team)}
                className={quietButton}
              >
                Open here
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {error ? <p className="mt-2 text-[12.5px] text-danger">{error}</p> : null}
    </div>
  )
}
