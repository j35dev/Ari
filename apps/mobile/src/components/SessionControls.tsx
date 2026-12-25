import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, FastForward, PencilLine, ShieldCheck, Zap } from 'lucide-react'
import type { PermissionMode } from '@ari/contracts/common'
import type { RemoteEffortOption } from '@ari/contracts/remote'
import { ProviderLogo } from '@ari/ui/provider-logo'
import { useApp } from '../lib/app-state'
import {
  effortChoices,
  effortLabel,
  modeChoices,
  modeLabel,
  speedChoices,
} from '../lib/session-controls'
import { ModelPicker } from './ModelPicker'
import { OptionSheet } from './OptionSheet'

const modeIcons = { ask: ShieldCheck, 'allow-edits': PencilLine, full: Zap } as const

/**
 * The composer's two controls on one tinted ground: the model with its effort,
 * which open one menu, and what the agent may do on its own. Effort and mode
 * appear only when the desktop reports their options, which is also when it
 * accepts them from a phone.
 */
export function SessionControls({
  driverKind,
  modelId,
  modelLabel,
  effort,
  speed = null,
  permissionMode,
  picked,
  running = false,
  disabled = false,
  fixedProvider = false,
  onModel,
  onEffort,
  onSpeed,
  onMode,
}: {
  /** The agent in effect, whose levels and modes are offered. */
  driverKind: string
  modelId: string
  modelLabel: string | null
  effort: string | null
  /** Null is the provider's standard speed. */
  speed?: string | null
  permissionMode: PermissionMode
  /** The agent the user chose; '' while the computer's default stands. Omitted, `driverKind`. */
  picked?: string
  /** A turn is under way: the model waits for it, effort and mode apply to the next one. */
  running?: boolean
  disabled?: boolean
  fixedProvider?: boolean
  /** A promise, when given, lasts until the session itself shows the change. */
  onModel: (driverKind: string, modelId: string) => void | Promise<void>
  onEffort: (effort: string) => void | Promise<void>
  onSpeed?: (speed: string | null) => void | Promise<void>
  onMode: (mode: PermissionMode) => void
}): ReactNode {
  const app = useApp()
  const [open, setOpen] = useState<'model' | 'mode' | null>(null)
  /** A choice on its way to the computer, shown as made until the session itself says so. */
  const [asked, setAsked] = useState<{
    effort?: string
    modelId?: string
    speed?: string | null
  } | null>(null)
  const inModel = asked?.modelId ?? modelId
  const inEffort = asked?.effort ?? effort
  const show = (choice: NonNullable<typeof asked>, done: void | Promise<void>): void => {
    if (done === undefined) return
    setAsked(choice)
    void done.finally(() => setAsked((held) => (held === choice ? null : held)))
  }
  // With nothing picked, the computer's default model decides which levels there are.
  const inUse = inModel || (picked === '' ? (app.catalog?.defaults?.modelId ?? '') : '')
  const [answers, setAnswers] = useState<ReadonlyMap<string, RemoteEffortOption[]>>(new Map())
  const about = JSON.stringify([driverKind, inUse])
  const reported = effortChoices(app.catalog, driverKind, inUse)
  const modes = modeChoices(app.catalog, driverKind)
  const efforts = reported === null ? [] : (answers.get(about) ?? reported)
  const speeds = onSpeed === undefined ? [] : speedChoices(app.catalog, driverKind, inUse)
  const inSpeed = asked?.speed === undefined ? speed : asked.speed
  const faster = speeds.find((option) => option.id === inSpeed)
  const session = app.session
  useEffect(() => {
    if (open !== 'model' || session === null || !session.supports('models.efforts')) return
    let cancelled = false
    void session
      .query<{ efforts: RemoteEffortOption[] }>('models.efforts', {
        driverKind,
        ...(inUse ? { modelId: inUse } : {}),
      })
      .then((result) => {
        if (!cancelled && result.efforts.length > 0)
          setAnswers((held) => new Map(held).set(about, result.efforts))
      })
      // The provider's own list is already showing; a failed lookup changes nothing.
      .catch((error: unknown) => console.warn('Could not read this model’s effort levels', error))
    return () => {
      cancelled = true
    }
  }, [open, session, driverKind, inUse, about])
  const level = efforts.length > 0 ? effortLabel(efforts, inEffort) : null
  const ModeIcon = modeIcons[permissionMode]
  const name = modelLabel ?? 'Connecting…'
  return (
    <>
      <div className="flex h-9 min-w-0 items-center rounded-[12px] bg-surface-2">
        <button
          type="button"
          className="control-chip min-w-0 pl-3 pr-2"
          aria-label={`Model: ${name}${level === null ? '' : `, effort: ${level}`}${faster ? `, ${faster.label} speed` : ''}`}
          disabled={disabled}
          onClick={() => setOpen('model')}
        >
          {driverKind !== '' && <ProviderLogo kind={driverKind} size={14} />}
          <span className="truncate text-fg">{name}</span>
          {level !== null && <span className="shrink-0 max-[374px]:hidden">{level}</span>}
          {faster && (
            <FastForward size={12} aria-hidden className="shrink-0 fill-current text-fg-subtle" />
          )}
          <ChevronDown
            size={13}
            aria-hidden
            className="shrink-0 text-fg-subtle max-[374px]:hidden"
          />
        </button>
        {modes !== null && (
          <>
            <span aria-hidden className="h-4 w-px shrink-0 bg-border-strong" />
            <button
              type="button"
              className={`control-chip shrink-0 pl-2 pr-2.5 ${permissionMode === 'full' ? 'text-warning' : ''}`}
              aria-label={`Permissions: ${modeLabel(modes, permissionMode)}`}
              disabled={disabled}
              onClick={() => setOpen('mode')}
            >
              <ModeIcon size={16} aria-hidden className="shrink-0" />
            </button>
          </>
        )}
      </div>
      {open === 'model' && (
        <ModelPicker
          fixedProvider={fixedProvider}
          driverKind={picked ?? driverKind}
          modelId={inModel}
          efforts={{
            options: efforts,
            selected:
              efforts.find((option) => option.id === inEffort)?.id ??
              (efforts.find((option) => option.current === true) ?? efforts[0])?.id ??
              null,
            onSelect: (next) => show({ effort: next }, onEffort(next)),
          }}
          {...(onSpeed === undefined
            ? {}
            : {
                speeds: {
                  options: speeds,
                  selected: faster?.id ?? null,
                  onSelect: (next) => show({ speed: next }, onSpeed(next)),
                },
              })}
          {...(running ? { locked: 'The model can change once this turn is done.' } : {})}
          onClose={() => setOpen(null)}
          onSelect={(driver, model) => show({ modelId: model }, onModel(driver, model))}
        />
      )}
      {open === 'mode' && modes !== null && (
        <OptionSheet
          title="Permissions"
          options={modes}
          selected={permissionMode}
          {...(running ? { note: 'Applies to the next turn.' } : {})}
          onSelect={onMode}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  )
}
