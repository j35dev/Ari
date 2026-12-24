import { useState } from 'react'
import { Pause, Play, X } from 'lucide-react'
import { primaryButton, sectionLabel } from '../../lib/recipes'
import { FOCUS_TIMER_PRESETS_MIN, formatTimerRemaining, truncateTimerName } from './focus-timer'
import type { FocusTimerHandle } from './focus-timer'
import { fieldInput, smallIconButton } from './focus-ui'

export function TimerSection({ timer }: { timer: FocusTimerHandle }) {
  const [name, setName] = useState('')
  const [preset, setPreset] = useState(25)
  const [custom, setCustom] = useState('')
  const active = timer.status === 'running' || timer.status === 'paused'
  const progress = active && timer.durationMs > 0 ? 1 - timer.remainingMs / timer.durationMs : 0
  const minutes = custom.trim() ? Number(custom) : preset
  const valid = Number.isFinite(minutes) && minutes >= 1 && minutes <= 240

  if (active)
    return (
      <section aria-label="Focus timer">
        <div className="flex items-center gap-1">
          <p className="min-w-0 flex-1 truncate text-[13px] text-fg">
            {truncateTimerName(timer.name)}{' '}
            <span className="tabular-nums text-fg-muted">
              {formatTimerRemaining(timer.remainingMs)}
            </span>
            {timer.status === 'paused' ? <span className="text-fg-subtle"> · paused</span> : null}
          </p>
          {timer.status === 'running' ? (
            <button
              type="button"
              onClick={timer.pause}
              className={smallIconButton}
              aria-label="Pause timer"
            >
              <Pause size={14} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={timer.resume}
              className={smallIconButton}
              aria-label="Resume timer"
            >
              <Play size={14} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={timer.cancel}
            className={smallIconButton}
            aria-label="Cancel timer"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        <div
          role="progressbar"
          aria-label={`${truncateTimerName(timer.name)} progress`}
          aria-valuenow={Math.round(progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-1 h-1 overflow-hidden rounded-full bg-fg/9"
        >
          <div
            className="h-full rounded-full bg-fg-muted"
            style={{ width: `${progress * 100}%` }}
          />
        </div>
      </section>
    )

  return (
    <section aria-label="Focus timer">
      <h3 className={`mb-2 ${sectionLabel}`}>Focus timer</h3>
      {timer.status === 'finished' ? (
        <p role="status" className="pb-2 text-xs font-medium text-accent">
          {truncateTimerName(timer.name)} — done. Nice work.
        </p>
      ) : null}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          timer.start(name, minutes * 60_000)
          setName('')
          setCustom('')
        }}
      >
        <div className="flex items-center gap-1">
          {FOCUS_TIMER_PRESETS_MIN.map((option) => {
            const chosen = preset === option && !custom.trim()
            return (
              <button
                key={option}
                type="button"
                aria-pressed={chosen}
                onClick={() => {
                  setPreset(option)
                  setCustom('')
                }}
                className={`h-7 flex-1 rounded-lg text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring ${
                  chosen
                    ? 'bg-fg/9 font-medium text-fg'
                    : 'text-fg-muted hover:bg-fg/6 hover:text-fg'
                }`}
              >
                {option}m
              </button>
            )
          })}
          <input
            value={custom}
            onChange={(event) => setCustom(event.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
            placeholder="Min"
            aria-label="Custom duration in minutes"
            inputMode="numeric"
            className={`${fieldInput} !h-7 w-14 text-center tabular-nums`}
          />
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="What are you working on?"
            aria-label="Timer name"
            maxLength={32}
            className={`${fieldInput} flex-1`}
          />
          <button type="submit" disabled={!valid} className={`${primaryButton} !h-8`}>
            Start
          </button>
        </div>
      </form>
    </section>
  )
}
