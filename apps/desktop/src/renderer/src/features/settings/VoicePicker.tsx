import { useState } from 'react'
import { Check, Play, Square } from 'lucide-react'
import type { SpeechModel } from '@ari/contracts/rpc'
import {
  LOCAL_VOICES,
  localVoice,
  VOICE_DOWNLOADS,
  type LocalVoiceId,
} from '@ari/contracts/aria-voices'
import { iconButton } from '../../lib/recipes'
import { rpc } from '../../lib/rpc'
import { SETTINGS_HINT_CLASS, SETTINGS_LABEL_CLASS } from './SettingsSection'

type Models = ReadonlyMap<string, SpeechModel>

export const showsKokoro = (models: Models, chosen: LocalVoiceId): boolean =>
  localVoice(chosen).engine === 'kokoro' || Boolean(models.get(VOICE_DOWNLOADS.kokoro)?.installed)

/** The voices Aria can speak with, one slim row each: hear it, choose it. */
export function VoicePicker({
  chosen,
  speaking,
  installed,
  onChoose,
  onError,
}: {
  chosen: LocalVoiceId
  /** The voice that would speak now; another one while the chosen one is not downloaded. */
  speaking: LocalVoiceId | null
  installed: Models
  onChoose: (id: LocalVoiceId) => void
  onError: (message: string) => void
}) {
  const [playing, setPlaying] = useState<LocalVoiceId | null>(null)
  const play = (id: LocalVoiceId): void => {
    onError('')
    if (playing === id) {
      setPlaying(null)
      void rpc.invoke('aria.voice.stop')
      return
    }
    setPlaying(id)
    void rpc
      .invoke('aria.voice.preview', { voice: id })
      .catch((reason: unknown) =>
        onError(reason instanceof Error ? reason.message : String(reason)),
      )
      // Another voice may be playing by now.
      .finally(() => setPlaying((now) => (now === id ? null : now)))
  }
  const voices = LOCAL_VOICES.filter(
    ({ engine }) => engine !== 'kokoro' || showsKokoro(installed, chosen),
  )
  const waiting = speaking !== null && speaking !== chosen
  return (
    <div className="px-2 py-2.5">
      <p className={`px-2 ${SETTINGS_LABEL_CLASS}`}>Voice</p>
      {waiting && (
        <p className={`mt-0.5 px-2 ${SETTINGS_HINT_CLASS}`}>
          She speaks as {localVoice(speaking).name} until {localVoice(chosen).name} is downloaded.
        </p>
      )}
      <div role="radiogroup" aria-label="Voice" className="mt-1.5">
        {voices.map(({ id, name, description }) => {
          const selected = id === chosen
          return (
            <div
              key={id}
              className="flex items-center gap-1 rounded-md pe-1 transition-colors hover:bg-fg/[0.045]"
            >
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onChoose(id)}
                className="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
              >
                <span
                  aria-hidden
                  className={`grid size-4 shrink-0 place-items-center rounded-full ${
                    selected ? 'bg-accent text-fg-on-accent' : 'border border-border-strong'
                  }`}
                >
                  {selected && <Check size={11} strokeWidth={2.5} />}
                </span>
                <span className={selected ? 'font-medium text-fg' : 'text-fg'}>{name}</span>
                <span className="truncate text-fg-subtle">{description}</span>
              </button>
              <button
                type="button"
                aria-label={playing === id ? `Stop ${name}` : `Play ${name}`}
                title={playing === id ? 'Stop' : 'Play'}
                className={iconButton}
                onClick={() => play(id)}
              >
                {playing === id ? (
                  <Square size={13} strokeWidth={1.7} aria-hidden />
                ) : (
                  <Play size={14} strokeWidth={1.7} aria-hidden />
                )}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
