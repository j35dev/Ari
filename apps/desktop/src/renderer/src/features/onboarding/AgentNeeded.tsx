import { useEffect, useState } from 'react'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { primaryButton } from '../../lib/recipes'
import { askAccount, canSayAccount } from './agent-account'
import type { CliAgent } from './agent-catalog'
import { openSetup } from './onboarding-presence'

type Provider = RemoteModelCatalog['providers'][number]

/** Something a message could go to. An agent Ari is still preparing counts: it only needs a moment. */
function canAnswer(row: Provider): boolean {
  if (row.driverKind === 'ari-core') return row.available !== false
  return row.installed !== false && row.authStatus !== 'unauthenticated'
}

/**
 * Whether this computer has nothing that could answer a message. The catalog
 * goes by files on disk, so when it only knows of Claude or Codex they are
 * asked too: both can be installed with nobody signed in.
 */
export function useAgentNeeded(catalog: RemoteModelCatalog | null): boolean {
  const [needed, setNeeded] = useState(false)
  useEffect(() => {
    if (catalog === null) return
    const rows = catalog.providers.filter(canAnswer)
    if (rows.length === 0 || rows.some((row) => !canSayAccount(row.driverKind))) {
      setNeeded(rows.length === 0)
      return
    }
    let alive = true
    void Promise.all(rows.map((row) => askAccount(row.driverKind as CliAgent, false))).then(
      (accounts) => {
        // An agent that could not say is given the benefit of the doubt.
        if (alive) setNeeded(accounts.every((account) => account?.signedIn === false))
      },
    )
    return () => {
      alive = false
    }
  }, [catalog])
  return needed
}

/** Stands where the composer would, with the one thing that brings it back. */
export function AgentNeeded() {
  return (
    <div className="flex items-center gap-4 rounded-2xl border border-border bg-surface-1 py-4 pl-5 pr-4">
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-medium leading-5 text-fg">Ari needs an AI to talk to</p>
        <p className="mt-0.5 text-[13px] leading-[18px] text-fg-muted">
          Connect Claude, ChatGPT or another one, then type here.
        </p>
      </div>
      <button type="button" className={primaryButton} onClick={openSetup}>
        Set up
      </button>
    </div>
  )
}
