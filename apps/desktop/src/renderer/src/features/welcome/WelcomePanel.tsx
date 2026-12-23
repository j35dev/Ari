import { primaryButton } from '../../lib/recipes'
import { anchorBelow, type MenuAnchor } from '../../shell/ContextMenu'
import { resolveChord } from '../../lib/chord'
import { FoldMark } from '../moment/FoldMark'

/**
 * The stage once its last tab is closed. The start page is one press away, and
 * says for itself when there is no agent to talk to yet.
 */
export function WelcomePanel({
  onCreateSession,
  startPending = false,
}: {
  onCreateSession: (anchor: MenuAnchor) => void
  startPending?: boolean
}) {
  return (
    <div className="flex h-full flex-col items-center px-8 text-center">
      {/* The spacers sit the column a little above the middle, as on the start page. */}
      <div className="flex-[2]" aria-hidden="true" />
      <FoldMark width={38} pace="once" className="mb-4" />
      <h1 className="ari-session-heading text-fg">Nothing is open</h1>
      <button
        type="button"
        disabled={startPending}
        onClick={(event) => onCreateSession(anchorBelow(event.currentTarget))}
        className={`${primaryButton} mt-5`}
      >
        Start a new session
      </button>
      <p className="mt-3 text-xs text-fg-subtle">
        or press <kbd className="font-mono text-[11px]">{resolveChord('Mod+N').join('+')}</kbd>
      </p>
      <div className="flex-[3]" aria-hidden="true" />
    </div>
  )
}
