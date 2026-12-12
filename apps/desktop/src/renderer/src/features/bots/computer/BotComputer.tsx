import { useState } from 'react'
import { MousePointer2, Pause, Play, Square } from 'lucide-react'
import { BrowserPanel } from '../../browser/BrowserPanel'
import type { ComputerSource } from '@ari/contracts/bot-computer'
import { cx, iconButton, quietButton, tab, tabSelected } from '../../../lib/recipes'
import { rpc } from '../../../lib/rpc'
import { useBotsState } from '../bots-store'
import { lightOf, SOURCE_LABEL, statusLine } from './computer-format'
import { useBotComputer } from './use-bot-computer'
import './computer.css'

const SOURCES: readonly ComputerSource[] = ['local', 'cloud']

/**
 * A bot's computer, for its panel: a preview to glance at, a status light and
 * line, and Take over for the moments only the user can do (a sign-in, a
 * CAPTCHA). The preview refreshes only while this is mounted and the window is
 * visible, quickly while the bot or its desktop is busy.
 */
export function BotComputer({ botId }: { botId: string }): React.JSX.Element {
  const { bots } = useBotsState()
  const working = bots?.find((view) => view.bot.id === botId)?.status === 'working'
  const [choice, setChoice] = useState<ComputerSource | 'auto'>('auto')
  const { state, source, shot, error, act } = useBotComputer(botId, {
    preview: choice,
    active: working,
  })
  const [busy, setBusy] = useState(false)
  const [armedStop, setArmedStop] = useState(false)
  // The tab the user is driving, shown live here: the Bots space has no side browser.
  const [driving, setDriving] = useState<string | null>(null)

  const run = (work: () => Promise<unknown>): void => {
    setBusy(true)
    setArmedStop(false)
    void act(work).finally(() => setBusy(false))
  }

  if (state === null || source === null) {
    return (
      <section aria-label="Computer" className="px-4 py-3">
        <p className="text-[13px] text-fg-subtle">{error ?? 'Loading…'}</p>
      </section>
    )
  }

  if (driving !== null) {
    return (
      <section aria-label="Computer" className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-9 items-center gap-2 px-4">
          <span className="bot-computer-light" data-state="on" aria-hidden />
          <p className="min-w-0 flex-1 truncate text-[13px] text-fg-muted">
            You have the {SOURCE_LABEL[source].toLowerCase()}
          </p>
          <button
            type="button"
            onClick={() => setDriving(null)}
            className={cx(quietButton, 'h-[26px] shrink-0 px-2')}
          >
            Hand back
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <BrowserPanel tabId={driving} />
        </div>
      </section>
    )
  }

  const cloud = state.config.cloud
  const desktop = state.cloud
  const label = SOURCE_LABEL[source]
  const line = statusLine(state, source, Date.now())
  const empty =
    source === 'local'
      ? 'Nothing open yet. Pages the bot opens show up here.'
      : desktop.status === 'paused'
        ? 'Paused. It resumes when the bot needs it.'
        : desktop.status === 'starting'
          ? 'Starting…'
          : 'Off. It starts when the bot needs it.'

  return (
    <section aria-label="Computer" className="flex flex-col gap-2 px-4 py-3">
      {cloud ? (
        <div role="tablist" aria-label="Which computer" className="flex items-center gap-0.5">
          {SOURCES.map((entry) => (
            <button
              key={entry}
              type="button"
              role="tab"
              aria-selected={entry === source}
              onClick={() => setChoice(entry)}
              className={cx(tab, 'h-6 px-2 text-xs', entry === source && tabSelected)}
            >
              {SOURCE_LABEL[entry]}
            </button>
          ))}
        </div>
      ) : null}

      <div className="bot-computer-screen">
        {shot ? (
          <img src={shot.dataUrl} alt={`${label}, as of a moment ago`} draggable={false} />
        ) : (
          <p className="px-6 text-center text-[13px] text-fg-subtle">{empty}</p>
        )}
      </div>

      <div className="flex min-h-7 items-center gap-2">
        <span className="bot-computer-light" data-state={lightOf(state, source)} aria-hidden />
        <p role="status" title={line} className="min-w-0 flex-1 truncate text-[13px] text-fg-muted">
          {line}
        </p>
        {source === 'cloud' ? (
          <span className="flex shrink-0 items-center">
            {desktop.status === 'running' ? (
              <button
                type="button"
                aria-label="Pause the cloud desktop"
                title="Pause"
                disabled={busy}
                onClick={() => run(() => rpc.invoke('bots.computer.pause', { botId }))}
                className={iconButton}
              >
                <Pause size={13} strokeWidth={1.8} aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Start the cloud desktop"
                title={desktop.status === 'paused' ? 'Resume' : 'Start'}
                disabled={busy || desktop.status === 'starting'}
                onClick={() => run(() => rpc.invoke('bots.computer.start', { botId }))}
                className={iconButton}
              >
                <Play size={13} strokeWidth={1.8} aria-hidden />
              </button>
            )}
            {desktop.sandboxId !== null ? (
              <button
                type="button"
                aria-label={
                  armedStop ? 'Confirm: delete the cloud desktop' : 'Delete the cloud desktop'
                }
                title={armedStop ? 'Click again to delete it and its files' : 'Delete'}
                disabled={busy}
                onClick={() => {
                  if (!armedStop) {
                    setArmedStop(true)
                    return
                  }
                  run(() => rpc.invoke('bots.computer.stop', { botId }))
                }}
                onBlur={() => setArmedStop(false)}
                className={cx(iconButton, armedStop && 'text-danger! hover:text-danger!')}
              >
                <Square size={12} strokeWidth={1.8} aria-hidden />
              </button>
            ) : null}
          </span>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const { tabId } = await rpc.invoke('bots.computer.takeOver', { botId, source })
              setDriving(tabId)
            })
          }
          className={cx(quietButton, 'h-[26px] shrink-0 px-2')}
        >
          <MousePointer2 size={13} strokeWidth={1.8} aria-hidden />
          Take over
        </button>
      </div>

      {error ? (
        <p role="alert" className="text-[12.5px] leading-5 text-danger">
          {error}
        </p>
      ) : null}
    </section>
  )
}
