import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Dialog } from '@ari/ui/dialog'
import { PROFILE_NAME_MAX, type ProfileActivityDay } from '@ari/contracts/profile'
import { rpc } from '../../lib/rpc'
import { cx, primaryButton, quietButton, textButton } from '../../lib/recipes'
import { ActivityChart, type ChartDay } from './ActivityChart'
import { PersonAvatar } from './PersonAvatar'
import { editProfile, nameColour, setProfile, squarePicture, useProfile } from './profile-store'

const FIELD =
  'h-9 w-full rounded-lg border border-border bg-surface-1 px-3 text-[14px] text-fg transition-colors placeholder:text-fg-subtle hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

function errorText(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : String(reason)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function localChartDays(days: readonly ProfileActivityDay[]): ChartDay[] {
  return days.map((day) => ({
    date: day.date,
    total: day.prompts + day.sessions + day.team,
    parts: [
      [day.prompts === 1 ? 'message to agents' : 'messages to agents', day.prompts],
      [day.sessions === 1 ? 'session started' : 'sessions started', day.sessions],
      [day.team === 1 ? 'team message' : 'team messages', day.team],
    ],
  }))
}

/** The person's own profile: picture, name, and a year of what they did in Ari. */
export function ProfileDialog() {
  const { view, editing } = useProfile()
  if (!editing || !view) return null
  return <ProfileEditor key="profile" />
}

function ProfileEditor() {
  const { view } = useProfile()
  const [name, setName] = useState(view?.name ?? '')
  /** A picture chosen here, sent on save; null means remove it. */
  const [picture, setPicture] = useState<{ base64: string; url: string } | null | undefined>()
  const [activity, setActivity] = useState<ProfileActivityDay[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    void rpc
      .invoke('profile.activity')
      .then((days) => live && setActivity(days))
      .catch(() => live && setActivity([]))
    return () => {
      live = false
    }
  }, [])

  if (!view) return null
  const shown = picture === undefined ? (view.picture?.dataUrl ?? null) : (picture?.url ?? null)
  const changed = name.trim() !== view.name || picture !== undefined
  const close = () => editProfile(false)

  async function choose(file: File | undefined): Promise<void> {
    if (!file) return
    setError(null)
    try {
      const base64 = await squarePicture(file)
      setPicture({ base64, url: `data:image/webp;base64,${base64}` })
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!changed) return close()
    setBusy(true)
    setError(null)
    try {
      if (picture === null) setProfile(await rpc.invoke('profile.picture.clear'))
      else if (picture)
        setProfile(await rpc.invoke('profile.picture.set', { dataBase64: picture.base64 }))
      if (name.trim() !== view?.name)
        setProfile(await rpc.invoke('profile.save', { name: name.trim() }))
      close()
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  const teams =
    view.teams === 0
      ? 'Teammates see this once you join a team.'
      : `Shown in your ${view.teams === 1 ? 'team' : `${String(view.teams)} teams`}.`

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <Dialog.Content className="!w-[min(680px,92vw)]">
        <Dialog.Title className="sr-only">Your profile</Dialog.Title>
        <form noValidate onSubmit={(e) => void save(e)} className="flex flex-col gap-5">
          <div className="flex items-center gap-4">
            <button
              type="button"
              aria-label="Change picture"
              onClick={() => input.current?.click()}
              className="group relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
            >
              <PersonAvatar
                name={name || view.name || '?'}
                colour={nameColour(name || view.name)}
                picture={shown}
                size={64}
              />
              <span className="absolute inset-0 grid place-items-center rounded-full bg-black/45 text-[11px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">
                Change
              </span>
            </button>
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                void choose(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <input
                aria-label="Your name"
                value={name}
                placeholder="Your name"
                maxLength={PROFILE_NAME_MAX}
                autoFocus
                onChange={(e) => setName(e.target.value)}
                className={FIELD}
              />
              <div className="flex items-center gap-1 text-[12px] text-fg-subtle">
                <span className="min-w-0 flex-1 truncate">{teams}</span>
                <button
                  type="button"
                  onClick={() => input.current?.click()}
                  className={cx(textButton, '!h-6 !px-1.5 !text-[12px]')}
                >
                  {shown ? 'Change picture' : 'Add a picture'}
                </button>
                {shown ? (
                  <button
                    type="button"
                    onClick={() => setPicture(null)}
                    className={cx(textButton, '!h-6 !px-1.5 !text-[12px]')}
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          <section aria-label="Activity" className="border-t border-border pt-4">
            {activity === null ? (
              <div className="h-[132px]" />
            ) : (
              <ActivityChart days={localChartDays(activity)} noun={['thing done', 'things done']} />
            )}
          </section>

          {error ? <p className="text-[12.5px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={close} className={quietButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !changed} className={primaryButton}>
              Save
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}
