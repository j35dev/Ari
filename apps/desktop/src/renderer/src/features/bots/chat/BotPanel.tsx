import { useEffect, useState } from 'react'
import type { BotRoutine, BotView } from '@ari/contracts/bots'
import { cx, quietButton, sectionLabel, tab, tabSelected } from '../../../lib/recipes'
import { FileExplorer } from '../../files/FileExplorer'
import { SharedFilePreview } from '../../shared-files/SharedFilePreview'
import type { OpenedSharedFile } from '../../shared-files/shared-file-store'
import { ErrorBoundary } from '../../../shell/ErrorBoundary'
import { BotComputer } from '../computer/BotComputer'
import type { BotDetails } from '../bot-details'
import { BotKnowledgeCard } from '../BotKnowledge'
import { FactList, RoutineDialog, RoutineList } from '../BotRoutines'
import type { DatedCard } from './chat-items'
import { InboxTab } from './InboxTab'
import { useBotCards } from './use-bot-cards'

type PanelTab = 'overview' | 'preview' | 'inbox' | 'computer' | 'routines' | 'memory' | 'files'

export interface NeedsYou {
  key: string
  title: string
  detail: string
}

const GROUP = `${sectionLabel} px-4 pb-1 pt-4 font-normal`
const ITEM =
  'grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2 text-left'

/**
 * The panel beside a bot's chat. Overview answers "what is this bot doing and
 * what does it want from me"; the other tabs are its routines, what it
 * remembers and the files in its home.
 */
export function BotPanel({
  view,
  details,
  needsYou,
  handed = [],
  preview = null,
  projectNameOf,
  onOpenSession,
}: {
  view: BotView
  details: BotDetails
  needsYou: readonly NeedsYou[]
  /** Every card the bot handed over in the chat, newest first; the Inbox shows once there is one. */
  handed?: readonly DatedCard[]
  /** The file or screenshot last opened from the chat; its Preview tab shows while there is one. */
  preview?: OpenedSharedFile | null
  projectNameOf: (projectId: string) => string | null
  onOpenSession: (sessionId: string) => void
}) {
  const [picked, setActive] = useState<PanelTab>(preview ? 'preview' : 'overview')
  const active = picked === 'preview' && !preview ? 'overview' : picked
  // Opening a file from the chat brings its preview forward.
  useEffect(() => {
    if (preview) setActive('preview')
  }, [preview])
  const [editing, setEditing] = useState<BotRoutine | 'new' | null>(null)
  const cards = useBotCards(view.bot.id)
  const open = handed.filter((entry) => !cards.get(entry.card.id)?.status).length
  const tabs: { id: PanelTab; label: string; count?: number }[] = [
    { id: 'overview', label: 'Overview' },
    ...(preview ? [{ id: 'preview' as const, label: 'Preview' }] : []),
    ...(handed.length > 0 ? [{ id: 'inbox' as const, label: 'Inbox', count: open }] : []),
    { id: 'computer', label: 'Computer' },
    { id: 'routines', label: 'Routines', count: details.routines.length },
    { id: 'memory', label: 'Memory' },
    { id: 'files', label: 'Files' },
  ]
  const toggle = (routine: BotRoutine, enabled: boolean): void => {
    void details.setRoutineEnabled(routine.id, enabled)
  }

  return (
    <aside
      data-ari-part="panel"
      aria-label={`${view.bot.name} details`}
      className="ari-stage flex w-[380px] max-w-[42vw] shrink-0 flex-col"
    >
      <div
        role="tablist"
        aria-label="Bot panel"
        className="flex h-11 shrink-0 items-center gap-px overflow-x-auto border-b border-border px-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
          event.preventDefault()
          const index = tabs.findIndex((entry) => entry.id === active)
          const next =
            tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]
          if (next) setActive(next.id)
        }}
      >
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={entry.id === active}
            tabIndex={entry.id === active ? 0 : -1}
            onClick={() => setActive(entry.id)}
            className={cx(tab, 'shrink-0 px-2', entry.id === active && tabSelected)}
          >
            {entry.label}
            {entry.count ? (
              <span className="text-xs tabular-nums text-fg-subtle">{entry.count}</span>
            ) : null}
          </button>
        ))}
      </div>
      {details.error ? (
        <p role="status" className="px-4 pt-3 text-[13px] text-fg-subtle">
          {details.error}
        </p>
      ) : null}

      {active === 'overview' ? (
        <div
          role="tabpanel"
          aria-label="Overview"
          className="ari-scroll min-h-0 flex-1 overflow-y-auto pb-3"
        >
          {needsYou.length > 0 ? (
            <section aria-label="Needs you">
              <h3 className={GROUP}>Needs you</h3>
              {needsYou.map((item) => (
                <div key={item.key} className={ITEM}>
                  <span className="ari-status" data-status="attention" aria-hidden />
                  <span className="truncate text-sm font-medium text-fg">{item.title}</span>
                  <span className="text-xs text-fg-subtle">now</span>
                  <span className="col-span-2 col-start-2 truncate text-[13px] text-warning">
                    {item.detail}
                  </span>
                </div>
              ))}
            </section>
          ) : null}
          {view.working.length > 0 ? (
            <section aria-label="Working">
              <h3 className={GROUP}>Working</h3>
              {view.working.map((work) => (
                <button
                  key={work.sessionId}
                  type="button"
                  onClick={() => onOpenSession(work.sessionId)}
                  className={cx(
                    ITEM,
                    'transition-colors hover:bg-fg/5 focus-visible:bg-fg/5 focus-visible:outline-none',
                  )}
                >
                  <span className="ari-status" data-status="working" aria-hidden />
                  <span className="truncate text-sm font-medium text-fg">
                    {work.title || 'New session'}
                  </span>
                  <span className="max-w-28 truncate text-xs text-fg-subtle">
                    {projectNameOf(work.projectId) ?? ''}
                  </span>
                  <span className="col-span-2 col-start-2 truncate text-[13px] text-fg-subtle">
                    Working
                  </span>
                </button>
              ))}
            </section>
          ) : null}
          <section aria-label="Routines">
            <h3 className={GROUP}>Routines</h3>
            <RoutineList routines={details.routines} compact onToggle={toggle} />
          </section>
          <section aria-label="Remembers">
            <h3 className={GROUP}>Remembers</h3>
            <FactList facts={details.facts} />
          </section>
        </div>
      ) : active === 'preview' && preview ? (
        <div role="tabpanel" aria-label="Preview" className="min-h-0 flex-1">
          <ErrorBoundary label="Preview">
            <SharedFilePreview file={preview} />
          </ErrorBoundary>
        </div>
      ) : active === 'inbox' ? (
        <div role="tabpanel" aria-label="Inbox" className="flex min-h-0 flex-1 flex-col">
          <InboxTab handed={handed} cards={cards} botId={view.bot.id} />
        </div>
      ) : active === 'routines' ? (
        <div
          role="tabpanel"
          aria-label="Routines"
          className="ari-scroll min-h-0 flex-1 overflow-y-auto py-2"
        >
          <RoutineList
            routines={details.routines}
            onToggle={toggle}
            onRun={(routine) => void details.runRoutine(routine.id)}
            onEdit={setEditing}
            onRemove={(routine) => void details.removeRoutine(routine.id)}
          />
          <div className="px-2 pt-1">
            <button type="button" onClick={() => setEditing('new')} className={quietButton}>
              New routine
            </button>
          </div>
        </div>
      ) : active === 'memory' ? (
        <div
          role="tabpanel"
          aria-label="Memory"
          className="ari-scroll min-h-0 flex-1 overflow-y-auto py-2"
        >
          <FactList
            facts={details.facts}
            onAdd={details.addFact}
            onRemove={(fact) => void details.removeFact(fact.id)}
          />
          <section aria-label="Knowledge" className="mt-3 border-t border-border pt-1">
            <h3 className={GROUP}>Knowledge</h3>
            <BotKnowledgeCard botId={view.bot.id} />
          </section>
        </div>
      ) : active === 'computer' ? (
        <div role="tabpanel" aria-label="Computer" className="flex min-h-0 flex-1 flex-col">
          <BotComputer botId={view.bot.id} />
        </div>
      ) : (
        <div role="tabpanel" aria-label="Files" className="min-h-0 flex-1">
          {view.bot.sessionId ? (
            // Paths are relative to the bot's home; its session is the capability.
            <FileExplorer root="." scope={{ sessionId: view.bot.sessionId }} />
          ) : (
            <p className="p-4 text-[13px] text-fg-subtle">No files yet.</p>
          )}
        </div>
      )}

      {editing !== null ? (
        <RoutineDialog
          botId={view.bot.id}
          routine={editing === 'new' ? undefined : editing}
          onSave={(input) => details.saveRoutine(input, editing === 'new' ? undefined : editing.id)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </aside>
  )
}
