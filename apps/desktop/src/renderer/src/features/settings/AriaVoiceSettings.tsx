import { useCallback, useEffect, useState } from 'react'
import type { RpcResults, SpeechModel } from '@ari/contracts/rpc'
import { VOICE_DOWNLOADS } from '@ari/contracts/aria-voices'
import { Button } from '@ari/ui/button'
import { Switch } from '@ari/ui/switch'
import { SettingsSection, SETTINGS_FIELD_CLASS } from './SettingsSection'
import { SettingsRow } from './SettingsRow'
import { useEngineSettings } from './useEngineSettings'
import { useSpeech } from '../speech/useSpeech'
import { rpc } from '../../lib/rpc'
import { DownloadControls, sizeLabel } from './DownloadControls'
import { showsKokoro, VoicePicker } from './VoicePicker'
import { VoiceNotice } from '../aria/VoiceNotice'

const SPEEDS = [
  { label: 'Slower', speed: 0.85 },
  { label: 'Normal', speed: 1 },
  { label: 'Faster', speed: 1.15 },
] as const
const nearestSpeed = (speed: number): number =>
  SPEEDS.reduce((best, next) =>
    Math.abs(next.speed - speed) < Math.abs(best.speed - speed) ? next : best,
  ).speed

export function AriaVoiceSettings() {
  const { settings, update } = useEngineSettings()
  const { progress } = useSpeech()
  const [voice, setVoice] = useState<RpcResults['aria.voice.status'] | null>(null)
  const [installed, setInstalled] = useState<ReadonlyMap<string, SpeechModel>>(new Map())
  const [keyStatus, setKeyStatus] = useState<RpcResults['speech.groq.status'] | null>(null)
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [dismissedError, setDismissedError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const refresh = useCallback(async () => {
    const [nextVoice, nextKey, models] = await Promise.all([
      rpc.invoke('aria.voice.status'),
      rpc.invoke('speech.groq.status'),
      rpc.invoke('speech.models'),
    ])
    setVoice(nextVoice)
    setInstalled(new Map(models.map((model) => [model.id, model])))
    setKeyStatus(nextKey)
  }, [])
  useEffect(() => {
    void refresh().catch(() => undefined)
    const timer = setInterval(() => void refresh().catch(() => undefined), 3000)
    return () => clearInterval(timer)
  }, [refresh])
  const run = async (action: () => Promise<unknown>) => {
    setPending(true)
    setError('')
    setDismissedError(null)
    try {
      await action()
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(false)
    }
  }
  if (!settings?.experimental.ariaEnabled) return null
  const { ariaVoice } = settings
  const quiet = ariaVoice.mode === 'off'
  const cloud = ariaVoice.engine === 'groq' || settings.speech.provider === 'groq'
  const voiceError =
    error || voice?.error || progress['aria-voice']?.error || progress['groq']?.error
  return (
    <SettingsSection title="Aria’s voice" description="Esc stops her at any time.">
      {voiceError && voiceError !== dismissedError && (
        <VoiceNotice message={voiceError} onDismiss={() => setDismissedError(voiceError)} />
      )}
      <SettingsRow
        label="Speak her answers"
        hint="When you talk to Aria, she answers out loud. Typed messages stay quiet."
      >
        <Switch
          aria-label="Speak her answers"
          checked={!quiet}
          onCheckedChange={(on) =>
            void run(() => update({ ariaVoice: { mode: on ? 'voice-replies' : 'off' } }))
          }
        />
      </SettingsRow>
      <SettingsRow
        label="Say what she’s doing while she works"
        hint="When this is off, she says one short line if the work takes a while, and then the answer."
      >
        <Switch
          aria-label="Say what she’s doing while she works"
          checked={ariaVoice.progress}
          disabled={quiet}
          onCheckedChange={(on) => void run(() => update({ ariaVoice: { progress: on } }))}
        />
      </SettingsRow>
      <SettingsRow label="Where her voice is made">
        <select
          aria-label="Where her voice is made"
          className={SETTINGS_FIELD_CLASS}
          value={ariaVoice.engine}
          onChange={(event) =>
            void run(() =>
              update({ ariaVoice: { engine: event.target.value as 'local' | 'groq' } }),
            )
          }
        >
          <option value="local">On this computer</option>
          <option value="groq">In the cloud, with Groq</option>
        </select>
      </SettingsRow>
      {ariaVoice.engine === 'local' && (
        <>
          <VoicePicker
            chosen={ariaVoice.voice}
            speaking={voice?.voice ?? null}
            installed={installed}
            onChoose={(id) => void run(() => update({ ariaVoice: { voice: id } }))}
            onError={setError}
          />
          {(['phonon', 'kokoro'] as const).map((engine) => {
            const id = VOICE_DOWNLOADS[engine]
            const model = installed.get(id)
            // Kokoro is the older, larger download: only for who has it or chose it.
            if (!model || (engine === 'kokoro' && !showsKokoro(installed, ariaVoice.voice)))
              return null
            return (
              <SettingsRow
                key={id}
                label={engine === 'phonon' ? 'Voices' : 'Earlier voices'}
                hint={
                  model.installed
                    ? `${sizeLabel(model.size)} on this computer. They work without the internet.`
                    : `One ${sizeLabel(model.size)} download for all ${engine === 'phonon' ? 'five' : 'both'}. They work without the internet.`
                }
              >
                {model.installed ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    aria-label={`Remove ${model.name}`}
                    onClick={() => void run(() => rpc.invoke('speech.remove', { modelId: id }))}
                  >
                    Remove
                  </Button>
                ) : (
                  <DownloadControls id={id} name={model.name} />
                )}
              </SettingsRow>
            )
          })}
          <SettingsRow label="Speed">
            <div
              role="radiogroup"
              aria-label="Speed"
              className="inline-flex rounded-lg bg-surface-2 p-[3px]"
            >
              {SPEEDS.map(({ label, speed }) => {
                const selected = nearestSpeed(ariaVoice.speed) === speed
                return (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => void run(() => update({ ariaVoice: { speed } }))}
                    className={`inline-flex h-7 items-center rounded-md px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring ${
                      selected ? 'bg-bg text-fg shadow-1' : 'text-fg-subtle hover:text-fg'
                    }`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </SettingsRow>
        </>
      )}
      <SettingsRow
        label="Speech input"
        hint="Applies to Aria hold-to-talk and general dictation. Local setup stays available as fallback."
      >
        <select
          aria-label="Speech input provider"
          className={SETTINGS_FIELD_CLASS}
          value={settings.speech.provider}
          onChange={(event) =>
            void run(() =>
              update({
                speech: {
                  provider: event.target.value as 'local' | 'groq',
                  ...(event.target.value === 'groq' ? { enabled: true } : {}),
                },
              }),
            )
          }
        >
          <option value="local">Local</option>
          <option value="groq">Cloud · Groq Whisper</option>
        </select>
      </SettingsRow>
      {settings.speech.provider === 'groq' && (
        <SettingsRow
          label="Groq Whisper model"
          hint="Turbo costs $0.04 per audio hour; Large v3 costs $0.111. Minimum billed request: 10 seconds."
        >
          <select
            aria-label="Groq Whisper model"
            className={SETTINGS_FIELD_CLASS}
            value={settings.speech.groqModel}
            onChange={(event) =>
              void run(() =>
                update({
                  speech: {
                    groqModel: event.target.value as 'whisper-large-v3-turbo' | 'whisper-large-v3',
                  },
                }),
              )
            }
          >
            <option value="whisper-large-v3-turbo">Whisper Large v3 Turbo</option>
            <option value="whisper-large-v3">Whisper Large v3</option>
          </select>
        </SettingsRow>
      )}
      {settings.ariaVoice.engine === 'groq' && (
        <SettingsRow
          label="Groq voice"
          hint="Orpheus V1 English · $22 per million characters. Up to 200 characters per clause."
        >
          <select
            aria-label="Groq voice"
            className={SETTINGS_FIELD_CLASS}
            value={settings.ariaVoice.groqVoice}
            onChange={(event) =>
              void run(() =>
                update({
                  ariaVoice: {
                    groqVoice: event.target.value as typeof settings.ariaVoice.groqVoice,
                  },
                }),
              )
            }
          >
            {['autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy'].map((id) => (
              <option value={id} key={id}>
                {id[0]!.toUpperCase() + id.slice(1)}
              </option>
            ))}
          </select>
        </SettingsRow>
      )}
      <SettingsRow
        label="Groq API key"
        hint={
          keyStatus?.configured
            ? 'Saved with this computer’s encrypted key storage.'
            : 'Paste your own key. It is encrypted with Electron safeStorage and never included in settings.'
        }
      >
        <input
          type="password"
          aria-label="Groq API key"
          autoComplete="off"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          className={`${SETTINGS_FIELD_CLASS} w-56 font-mono text-xs`}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={pending || !key.trim() || !keyStatus?.encryptionAvailable}
          onClick={() =>
            void run(async () => {
              await rpc.invoke('speech.groq.key', { key })
              setKey('')
            })
          }
        >
          Save key
        </Button>
        {keyStatus?.configured && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void run(() => rpc.invoke('speech.groq.key', { key: null }))}
          >
            Remove key
          </Button>
        )}
      </SettingsRow>
      {cloud && (
        <SettingsRow
          label="What leaves this computer"
          hint="Groq speech input sends only your recording. Speech output sends the spoken reply or the message you choose to read aloud. No other chat history is sent. Groq retains usage metadata; inference content is not retained by default, but reliability and abuse logs may be kept for up to 30 days. Enable Zero Data Retention in your Groq account to opt out. Missing keys or failures fall back locally with a message."
        />
      )}
    </SettingsSection>
  )
}
