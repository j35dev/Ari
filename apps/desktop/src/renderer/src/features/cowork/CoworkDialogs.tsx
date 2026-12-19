import { useEffect, useState, type FormEvent } from 'react'
import { Check, Copy } from 'lucide-react'
import { Dialog } from '@ari/ui/dialog'
import {
  COWORK_NAME_MAX,
  coworkInviteLink,
  coworkProjectKey,
  coworkProjectKeySchema,
  type CoworkConnectionView,
  type CoworkMember,
} from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, primaryButton, quietButton } from '../../lib/recipes'
import { coworkOp, errorText, setCoworkRoute } from './cowork-store'
import { FIELD, LABEL } from './cowork-parts'

/** One name to change: a thread's title, the team's, or your own. */
export function NameDialog({
  title,
  label,
  value,
  max = COWORK_NAME_MAX,
  onSave,
  onClose,
}: {
  title: string
  label: string
  value: string
  max?: number
  onSave: (value: string) => Promise<unknown>
  onClose: () => void
}) {
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const next = draft.trim()
    if (!next || next === value) return onClose()
    setBusy(true)
    try {
      await onSave(next)
      onClose()
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>{title}</Dialog.Title>
        <form className="mt-4 flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
          <input
            aria-label={label}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            maxLength={max}
            autoFocus
            className={FIELD}
          />
          {error ? <p className="text-[12.5px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={quietButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !draft.trim()} className={primaryButton}>
              Save
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}

export function RemoveMemberDialog({
  teamId,
  member,
  onClose,
}: {
  teamId: string
  member: CoworkMember
  onClose: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function remove(): Promise<void> {
    setBusy(true)
    try {
      await coworkOp(teamId, { op: 'member.remove', memberId: member.id })
      onClose()
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>Remove {member.name}?</Dialog.Title>
        <Dialog.Description>
          They lose access at once and their agents stop. Their open tasks go back to nobody; what
          they wrote stays.
        </Dialog.Description>
        {error ? <p className="mt-3 text-[12.5px] text-danger">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quietButton}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void remove()}
            className={cx(outlineButton, 'border-danger/40 text-danger hover:bg-danger-subtle')}
          >
            Remove
          </button>
        </div>
      </Dialog.Content>
    </Dialog>
  )
}

export function NewProjectDialog({ teamId, onClose }: { teamId: string; onClose: () => void }) {
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [repo, setRepo] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const suggested = name.trim() ? coworkProjectKey(name) : ''
  const effectiveKey = (key.trim() || suggested).toUpperCase()

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!name.trim()) return setError('Give the project a name.')
    if (!coworkProjectKeySchema.safeParse(effectiveKey).success) {
      return setError('A key is 2–6 capital letters or digits, starting with a letter, like WEB.')
    }
    setBusy(true)
    try {
      await coworkOp(teamId, {
        op: 'project.create',
        name: name.trim(),
        key: effectiveKey,
        ...(repo.trim() ? { repo: repo.trim() } : {}),
      })
      onClose()
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>New team project</Dialog.Title>
        <Dialog.Description>
          A shared home for threads and tasks. Everyone in the team sees it.
        </Dialog.Description>
        <form className="mt-4 flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="ari-web"
              maxLength={COWORK_NAME_MAX}
              autoFocus
              className={FIELD}
            />
          </label>
          <div className="grid grid-cols-[120px_1fr] gap-3">
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>Task key</span>
              <input
                value={key}
                onChange={(e) => setKey(e.target.value.toUpperCase())}
                placeholder={suggested || 'WEB'}
                maxLength={6}
                className={cx(FIELD, 'font-mono')}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>
                Repository <span className="font-normal text-fg-subtle">(optional)</span>
              </span>
              <input
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                placeholder="https://github.com/acme/web"
                className={FIELD}
              />
            </label>
          </div>
          {error ? <p className="text-[12.5px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={quietButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryButton}>
              Create project
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}

export function InviteDialog({
  connection,
  onClose,
}: {
  connection: CoworkConnectionView
  onClose: () => void
}) {
  const [link, setLink] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let alive = true
    coworkOp(connection.teamId, { op: 'invite.create' })
      .then((invite) => {
        if (alive) setLink(coworkInviteLink(connection.server, invite.code))
      })
      .catch((reason: unknown) => {
        if (alive) setError(errorText(reason))
      })
    return () => {
      alive = false
    }
  }, [connection.teamId, connection.server])

  async function copy(): Promise<void> {
    if (!link) return
    await navigator.clipboard.writeText(link)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>Invite people to {connection.teamName}</Dialog.Title>
        <Dialog.Description>
          Send this link to a teammate. In Ari they choose Team, then Join a team, and paste it. It
          works for a week.
        </Dialog.Description>
        <div className="mt-4 flex items-center gap-2">
          <input
            readOnly
            aria-label="Invite link"
            value={link ?? (error ? '' : 'Making a link…')}
            onFocus={(e) => e.currentTarget.select()}
            className={cx(FIELD, 'font-mono text-[12px]')}
          />
          <button
            type="button"
            disabled={!link}
            onClick={() => void copy()}
            className={cx(outlineButton, 'h-8 shrink-0')}
          >
            {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        {error ? <p className="mt-2 text-[12.5px] text-danger">{error}</p> : null}
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onClose} className={primaryButton}>
            Done
          </button>
        </div>
      </Dialog.Content>
    </Dialog>
  )
}

export function LeaveTeamDialog({
  connection,
  owner,
  alone,
  onClose,
}: {
  connection: CoworkConnectionView
  owner: boolean
  /** Nobody else is in the team, so leaving closes it. */
  alone: boolean
  onClose: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function leave(): Promise<void> {
    setBusy(true)
    try {
      await rpc.invoke('cowork.leave', { teamId: connection.teamId })
      setCoworkRoute({ kind: 'home' })
      onClose()
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>Leave {connection.teamName}?</Dialog.Title>
        <Dialog.Description>
          {alone
            ? 'You are the only one in this team. Leaving closes it for good, and its invites stop working.'
            : owner
              ? 'You own this team. If you are the only owner, make someone else an owner first.'
              : 'You will stop seeing its threads. To come back you need a new invite.'}
        </Dialog.Description>
        {error ? <p className="mt-3 text-[12.5px] text-danger">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quietButton}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void leave()}
            className={cx(outlineButton, 'border-danger/40 text-danger hover:bg-danger-subtle')}
          >
            Leave team
          </button>
        </div>
      </Dialog.Content>
    </Dialog>
  )
}
