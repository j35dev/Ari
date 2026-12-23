import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PhoneLinkKind,
  PhoneLinkRoute,
  RemoteConnectState,
  RemoteDeviceView,
  RemoteState,
  TailscaleState,
} from '@ari/contracts/rpc'
import { rpc } from '../../lib/rpc'

export type ConnectMethod = 'link' | 'tailscale' | 'connect'

/** The one thing the connect panel is about. */
export type ConnectPhase =
  | 'idle'
  | 'choose'
  | 'steps'
  | 'making'
  | 'failed'
  | 'code'
  | 'expired'
  | 'ask'
  | 'finishing'
  | 'connected'

/** An approved phone answers within seconds; past this it has gone away. */
const FINISH_MS = 60_000
const STEP_POLL_MS = 2_000

interface Input {
  remote: RemoteState | null
  tailscale: TailscaleState | null
  connect: RemoteConnectState | null
  /** The kind of link used before, kept while phone access is off. */
  remembered: PhoneLinkKind | null
  busy: boolean
  run: (label: string, operation: () => Promise<void>) => void
  setRemote: (state: RemoteState) => void
}

/** Carries one phone from "Connect a phone" to connected, whichever way it comes in. */
export function usePhoneConnect({
  remote,
  tailscale,
  connect,
  remembered,
  busy,
  run,
  setRemote,
}: Input) {
  /** The kind of link being made ready for a code. */
  const [making, setMaking] = useState<PhoneLinkKind | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [shown, setShown] = useState<{ expiresAt: number; method: ConnectMethod } | null>(null)
  /** The devices from before the approval, so the new one can be told apart. */
  const [before, setBefore] = useState<ReadonlySet<string> | null>(null)
  const [connected, setConnected] = useState<RemoteDeviceView | null>(null)
  const [now, setNow] = useState(Date.now)

  const link = remote?.link ?? null
  const current = link?.current ?? null
  const next = link?.next ?? null
  const invitation = remote?.invitation ?? null
  const pending = remote?.pending ?? null
  const devices = remote?.devices

  const enabled = remote?.enabled === true
  const urls: Record<ConnectMethod, string | null> = {
    link: enabled && current?.status === 'online' ? current.address : null,
    tailscale: !enabled ? null : privateUrl(remote, tailscale),
    connect: enabled && connect?.phase === 'ready' ? connect.clientUrl : null,
  }
  const method =
    (['link', 'tailscale', 'connect'] as const).find((candidate) =>
      sameAddress(invitation?.url ?? null, urls[candidate]),
    ) ?? null
  const live = invitation !== null && method !== null && invitation.expiresAt > now
  const route: PhoneLinkRoute | null =
    [next, current].find((candidate) => candidate?.kind === making) ?? null

  const phase: ConnectPhase =
    pending !== null
      ? 'ask'
      : connected !== null
        ? 'connected'
        : before !== null
          ? 'finishing'
          : making !== null
            ? route?.status === 'waiting'
              ? 'steps'
              : route?.status === 'failed'
                ? 'failed'
                : 'making'
            : choosing
              ? 'choose'
              : live
                ? 'code'
                : shown !== null && shown.expiresAt <= now
                  ? 'expired'
                  : 'idle'

  const reset = useCallback(() => {
    setMaking(null)
    setChoosing(false)
    setShown(null)
    setBefore(null)
    setConnected(null)
  }, [])

  const invite = useCallback(
    (by: ConnectMethod) => {
      reset()
      run('The code could not be made', async () =>
        setRemote(await rpc.invoke('remote.invite', { method: by })),
      )
    },
    [reset, run, setRemote],
  )

  const start = useCallback(
    (kind: PhoneLinkKind) => {
      reset()
      setMaking(kind)
      run('The link could not be started', async () => {
        try {
          setRemote(await rpc.invoke('remote.link.use', { kind }))
        } catch (error) {
          setMaking(null)
          throw error
        }
      })
    },
    [reset, run, setRemote],
  )

  // A link still being made when settings was closed is picked up again.
  const looked = useRef(false)
  useEffect(() => {
    if (remote === null || looked.current) return
    looked.current = true
    const unfinished =
      next ?? (current?.status !== 'online' && remote.devices.length === 0 ? current : null)
    if (remote.enabled && unfinished !== null) setMaking(unfinished.kind)
  }, [remote, next, current])

  // Nothing is being made any more, so there is nothing to wait for.
  const gone = making !== null && route === null && remote !== null
  useEffect(() => {
    if (gone && !busy) setMaking(null)
  }, [gone, busy])

  // The link answers from outside: now there is something to scan.
  const ready = making !== null && next === null && current?.kind === making && urls.link !== null
  useEffect(() => {
    if (ready && !busy) invite('link')
  }, [ready, busy, invite])

  const expiresAt = invitation?.expiresAt
  useEffect(() => {
    if (live && expiresAt !== undefined) setShown({ expiresAt, method })
  }, [live, expiresAt, method])

  // A quick address can change under a code that is on screen; a new code follows it.
  const kind = current?.kind
  const lost =
    shown?.method === 'link' && invitation !== null && !live && shown.expiresAt > now && !choosing
  useEffect(() => {
    if (!lost || kind === undefined) return
    setShown(null)
    setMaking(kind)
  }, [lost, kind])

  useEffect(() => {
    if (before === null || devices === undefined) return
    const added = devices.find((device) => !before.has(pairingKey(device)))
    if (added !== undefined) {
      setBefore(null)
      setShown(null)
      setConnected(added)
      return
    }
    const timer = setTimeout(() => {
      setBefore(null)
      setShown({ expiresAt: 0, method: 'link' })
    }, FINISH_MS)
    return () => clearTimeout(timer)
  }, [before, devices])

  const deadline = Math.min(
    ...[invitation?.expiresAt, pending?.expiresAt, shown?.expiresAt].filter(
      (at): at is number => at !== undefined && at > now,
    ),
  )
  useEffect(() => {
    if (!Number.isFinite(deadline)) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(0, deadline - Date.now()) + 1),
    )
    return () => clearTimeout(timer)
  }, [deadline, now])

  // The steps happen in Tailscale and the browser, so Ari looks for itself.
  const stepping = phase === 'steps'
  useEffect(() => {
    if (!stepping) return
    let open = true
    let timer: ReturnType<typeof setTimeout>
    const look = (): void => {
      timer = setTimeout(() => {
        void rpc
          .invoke('remote.link.check')
          .then((state) => {
            if (open) setRemote(state)
          })
          .catch(() => undefined)
          .finally(() => {
            if (open) look()
          })
      }, STEP_POLL_MS)
    }
    look()
    return () => {
      open = false
      clearTimeout(timer)
    }
  }, [stepping, setRemote])

  return {
    phase,
    urls,
    route,
    making,
    invitation,
    pending,
    connected,
    pendingExpired: pending !== null && pending.expiresAt <= now,
    start,
    invite,
    /** Waits for a link that something else has started. */
    follow: (kind: PhoneLinkKind) => {
      reset()
      setMaking(kind)
    },
    /** The shortest way to a code: the link used before, or the choice of one. */
    begin: () => {
      const known = current?.kind ?? remembered
      if (known !== null && known !== undefined) start(known)
      else {
        reset()
        setChoosing(true)
      }
    },
    choose: () => {
      reset()
      setChoosing(true)
    },
    /** Gives up on the link being made, for another kind. */
    instead: () => {
      reset()
      setChoosing(true)
      run('That could not be cancelled', async () =>
        setRemote(await rpc.invoke('remote.link.cancel')),
      )
    },
    again: () => {
      const last = shown?.method ?? 'link'
      if (last !== 'link' && urls[last] !== null) invite(last)
      else if (current !== null) start(current.kind)
      else {
        reset()
        setChoosing(true)
      }
    },
    cancel: () => {
      const giveUp = making !== null
      reset()
      if (giveUp || invitation !== null)
        run('That could not be cancelled', async () => {
          if (invitation !== null) setRemote(await rpc.invoke('remote.cancelInvite'))
          if (giveUp) setRemote(await rpc.invoke('remote.link.cancel'))
        })
    },
    next: () =>
      run('That page could not be opened', async () =>
        setRemote(await rpc.invoke('remote.link.continue')),
      ),
    approve: (allowTerminal: boolean) => {
      if (pending === null) return
      setBefore(new Set(devices?.map(pairingKey)))
      run('Your phone could not be allowed', async () => {
        try {
          setRemote(
            await rpc.invoke('remote.approve', {
              invitationId: pending.invitationId,
              confirmationCode: pending.confirmationCode,
              allowTerminal,
            }),
          )
        } catch (error) {
          setBefore(null)
          throw error
        }
      })
    },
    deny: () => {
      if (pending === null) return
      const { invitationId } = pending
      reset()
      run('That phone could not be turned away', async () =>
        setRemote(await rpc.invoke('remote.deny', { invitationId })),
      )
    },
    done: reset,
  }
}

export type PhoneConnect = ReturnType<typeof usePhoneConnect>

function pairingKey(device: RemoteDeviceView): string {
  return `${device.deviceId}:${device.pairedAt}`
}

function privateUrl(remote: RemoteState | null, tailscale: TailscaleState | null): string | null {
  if (sameAddress(remote?.clientUrl ?? null, tailscale?.origin ?? null))
    return remote?.clientUrl ?? null
  return tailscale?.serving === true ? tailscale.origin : null
}

/** Ari Connect names the computer in the query, so the query has to match too. */
function sameAddress(invitation: string | null, address: string | null): boolean {
  if (invitation === null || address === null) return false
  try {
    const invite = new URL(invitation)
    const target = new URL(address)
    return (
      target.protocol === 'https:' &&
      invite.origin === target.origin &&
      invite.search === target.search
    )
  } catch {
    return false
  }
}
