import type { ReactNode } from 'react'
import { useApp } from '../lib/app-state'
import { PHONE_PAGE } from '../lib/phone-page'

/** The computer did not answer: the two likely reasons, and the one thing to do. */
export function Unreachable({ className }: { className?: string }): ReactNode {
  const app = useApp()
  const old = app.connection === 'version-mismatch'
  return (
    <div className={className}>
      <p className="max-w-[20rem] text-[16px] leading-relaxed text-fg-muted">
        {old
          ? 'Ari on your computer is a different version from this app. Update it, then try again.'
          : 'It may be asleep. Wake it, and this opens by itself.'}
      </p>
      <button
        type="button"
        className="answer-button mt-6 px-6"
        onClick={() => void app.reconnect().catch(() => undefined)}
      >
        Try again
      </button>
      {!old && (
        <p className="mt-6 max-w-[20rem] text-[14px] leading-relaxed text-fg-subtle">
          Still nothing? Its link may have changed. On your computer, open Ari, then {PHONE_PAGE},
          and scan the new code.
        </p>
      )}
    </div>
  )
}
