import { useEffect, useState, type ReactNode } from 'react'
import { FoldMark } from '@ari/ui/fold-mark'
import { Arrival } from './features/pair/Arrival'
import { PairScreen, WITHOUT_ACCESS } from './features/pair/PairScreen'
import { computerLabel } from './features/home/HomeScreen'
import { AppShell } from './shell/AppShell'
import { takeInvitationFromUrl, useApp } from './lib/app-state'
import { IS_CONNECT_BUILD } from './lib/connect'
import { ConnectScreen } from './features/connect/ConnectScreen'

/** Pairing links also work when an installed PWA receives a new fragment. */
export function App(): ReactNode {
  const app = useApp()
  const [invitation, setInvitation] = useState<string | null>(() =>
    takeInvitationFromUrl(location.href),
  )
  useEffect(() => {
    const receiveInvitation = (): void => {
      const next = takeInvitationFromUrl(location.href)
      if (next !== null) setInvitation(next)
    }
    window.addEventListener('hashchange', receiveInvitation)
    return () => window.removeEventListener('hashchange', receiveInvitation)
  }, [])
  useEffect(() => {
    if (app.connection === 'connected') setInvitation(null)
  }, [app.connection])
  // The first connection after being let in is worth a moment; every later one is not.
  const outside = app.booted && app.origin !== null && WITHOUT_ACCESS.includes(app.connection)
  const [wasOutside, setWasOutside] = useState(outside)
  const [arriving, setArriving] = useState(false)
  if (outside && !wasOutside) setWasOutside(true)
  if (wasOutside && app.connection === 'connected') {
    setWasOutside(false)
    setArriving(true)
  }

  if (IS_CONNECT_BUILD && app.origin === null) return <ConnectScreen />

  if (!app.booted) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-6 bg-bg px-6 text-center text-fg">
        <FoldMark width={64} />
        <p className="sr-only">Ari</p>
        <p role="status" className="text-[16px] text-fg-muted">
          {app.origin === null ? 'Starting' : 'Reaching your computer'}
        </p>
      </div>
    )
  }
  if (outside || app.origin === null || (invitation !== null && app.connection !== 'connected')) {
    return <PairScreen key={invitation} invitationId={invitation} onInvitation={setInvitation} />
  }
  // All transient view state and subscriptions belong to this computer/device pair.
  return (
    <>
      <AppShell key={`${app.origin}:${app.session?.deviceId ?? ''}`} />
      {arriving && (
        <Arrival
          computer={computerLabel(app.activeComputer?.name ?? null, app.origin)}
          onDone={() => setArriving(false)}
        />
      )}
    </>
  )
}
