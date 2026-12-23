import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, LoaderCircle, Mic } from 'lucide-react'
import { rpc } from '../../lib/rpc'
import { iconButton } from '../../lib/recipes'
import { useKeepDictation } from '../speech/DictationRecovery'
import { followRecording, type LiveText } from '../speech/live-transcript'
import { startRecording } from '../speech/recorder'
import { heldKey, keyBelongsToDictation } from '../speech/target'
import { useSpeech } from '../speech/useSpeech'
import type { DictationPlace, DictationTarget } from '../../../../shared/dictation'
import { hasDictationText } from '../../../../shared/dictation-format'
import {
  LEVEL_BARS,
  LevelMeter,
  REDUCED_MOTION_STRIDE,
  levelCells,
  prefersReducedMotion,
  pushCells,
} from './LevelMeter'
import { roundButton } from './round-button'

/** Where a dictation is: nothing, acquiring the mic, capturing, or turning audio into text. */
export type SpeechState = 'idle' | 'starting' | 'recording' | 'transcribing'

/** What the status strip shows while recording: the level history and the clock. */
interface Meter {
  cells: number[]
  seconds: number
}

const EMPTY_METER: Meter = { cells: [], seconds: 0 }

/** Loads the model ahead of the first words. Loading takes seconds, speaking does not wait. */
function warmModel(): void {
  void rpc
    .invoke('speech.listen', { listening: 'warm', from: 0, pcm: new Float32Array(0) })
    .catch(() => undefined)
}

interface Attempt {
  /** Names the recording for the engine, which reads it as it grows. */
  listening: string
  disposition: 'insert' | 'recover' | 'discard'
  target?: DictationTarget
  recording?: Awaited<ReturnType<typeof startRecording>>
  releaseLease?: () => void
  /** Ends the running look at the words spoken so far. */
  unfollow?: () => void
  /** Looks after text whose field is gone. */
  keep(text: string): void
}

/** `0:07`, `12:40`: elapsed recording time. */
function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
export function SpeechButton({
  disabled = false,
  captureTarget,
  statusSlot,
  onStateChange,
  onLive,
  keepInDraft,
}: {
  disabled?: boolean
  /** Takes the field and the place in it; the callback says that field is gone. */
  captureTarget: (onLost: () => void) => DictationTarget
  /**
   * Where "Listening", the level meter and the timer are drawn. The composer
   * hands over the left side of its control row; without a slot they sit
   * beside the button.
   */
  statusSlot?: HTMLElement | null
  /** Tells the host which state the dictation is in, so it can make room. */
  onStateChange?: (state: SpeechState) => void
  /** The words heard so far; null once they have landed or been discarded. */
  onLive?: (text: LiveText | null) => void
  /** Adds words to the draft they were spoken for once its field is gone; false when it cannot. */
  keepInDraft?: (text: string, place: DictationPlace) => boolean
}) {
  const { status } = useSpeech()
  const keepText = useKeepDictation()
  const active = useRef<Attempt | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const held = useRef(heldKey())
  const [state, setState] = useState<SpeechState>('idle')
  const [meter, setMeter] = useState<Meter>(EMPTY_METER)
  const [error, setError] = useState<string | null>(null)
  const release = useCallback((attempt: Attempt): void => {
    if (active.current !== attempt) return
    active.current = null
    attempt.unfollow?.()
    attempt.target?.cancel()
    attempt.releaseLease?.()
  }, [])

  const stop = useCallback(
    async (attempt: Attempt): Promise<void> => {
      const recording = attempt.recording
      if (!recording) return
      attempt.recording = undefined
      // The full transcription is next in line, ahead of any further look.
      attempt.unfollow?.()
      const current = (): boolean => active.current === attempt
      if (current()) setState('transcribing')
      let transcript: string | undefined
      try {
        const pcm = await recording.stop()
        if (attempt.disposition === 'discard' || !pcm.length) return
        const { text } = await rpc.invoke('speech.transcribe', {
          pcm,
          listening: attempt.listening,
        })
        if (!hasDictationText(text)) return
        transcript = text
        if (current() && attempt.target) await attempt.target.insert(text, current)
        else if (attempt.disposition === 'recover') attempt.keep(text)
      } catch (reason) {
        if (attempt.disposition === 'discard') return
        if (transcript !== undefined) attempt.keep(transcript)
        else if (current()) setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        if (current()) {
          release(attempt)
          setState('idle')
        }
      }
    },
    [release],
  )

  const recover = useCallback(
    (attempt: Attempt): void => {
      attempt.disposition = 'recover'
      release(attempt)
      // If already transcribing, the existing stop call will keep the result.
      void stop(attempt)
    },
    [release, stop],
  )

  const discard = useCallback(
    (attempt: Attempt): void => {
      attempt.disposition = 'discard'
      release(attempt)
      attempt.recording?.cancel()
    },
    [release],
  )

  useLayoutEffect(() => {
    // Activity tears down effects when hiding a chat but preserves its state.
    setState('idle')
    setError(null)
    return () => {
      if (active.current) recover(active.current)
    }
  }, [recover])
  // The engine being restarted or reloaded is no reason to stop: it only has to
  // be ready by the end. A closed chat or speech switched off is one, and even
  // then what was said is kept.
  const over = disabled || status.enabled === false
  useLayoutEffect(() => {
    if (!over) return
    if (active.current) recover(active.current)
    setState('idle')
    setError(null)
  }, [over, recover])
  useLayoutEffect(() => () => onStateChange?.('idle'), [onStateChange])
  // Before paint, so the host never shows its pickers beside the status strip.
  useLayoutEffect(() => {
    onStateChange?.(state)
    if (state === 'idle') onLive?.(null)
  }, [state, onStateChange, onLive])
  useEffect(() => {
    if (state !== 'recording') return
    const startedAt = Date.now()
    // Asked for less motion, the meter steps a few times a second instead of
    // streaming; each bar then holds the loudest level it covered.
    const stride = prefersReducedMotion() ? REDUCED_MOTION_STRIDE : 1
    let ticks = 0
    let peak = 0
    const tick = setInterval(() => {
      peak = Math.max(peak, active.current?.recording?.level() ?? 0)
      ticks += 1
      const seconds = Math.floor((Date.now() - startedAt) / 1000)
      if (ticks % stride !== 0) {
        setMeter((prev) => (prev.seconds === seconds ? prev : { ...prev, seconds }))
        return
      }
      const cells = levelCells(peak)
      peak = 0
      setMeter((prev) => {
        // A steady level on a full meter draws the same row: skip the render.
        const steady = prev.cells.length === LEVEL_BARS && prev.cells.every((bar) => bar === cells)
        if (steady && prev.seconds === seconds) return prev
        return { cells: steady ? prev.cells : pushCells(prev.cells, cells), seconds }
      })
    }, 60)
    return () => clearInterval(tick)
  }, [state])

  // Losing focus never ends a dictation, inside Ari or out of it: people scroll,
  // look things up and switch windows while they speak. Only the button, Enter,
  // Esc, a lost microphone or the chat going away do.
  useLayoutEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (held.current.repeats(event)) return
      const attempt = active.current
      if (!attempt || (event.key !== 'Enter' && event.key !== 'Escape') || event.isComposing) return
      if (!keyBelongsToDictation(event, attempt.target, button.current)) return
      held.current.take(event)
      if (event.key === 'Enter') void stop(attempt)
      else {
        discard(attempt)
        setState('idle')
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [discard, stop])

  const start = async (): Promise<void> => {
    if (active.current || disabled || !status.ready) return
    const attempt: Attempt = {
      listening: crypto.randomUUID(),
      disposition: 'insert',
      keep: (text) => {
        const place = attempt.target?.place?.()
        keepText(text, place !== undefined && keepInDraft?.(text, place) === true)
      },
    }
    active.current = attempt
    setError(null)
    setState('starting')
    warmModel()
    try {
      // Capture synchronously, before microphone acquisition or any focus change.
      attempt.target = captureTarget(() => {
        if (active.current !== attempt) return
        recover(attempt)
        setState('idle')
      })
      const bridge = window.ari?.dictation
      if (bridge) {
        // Know the token before the IPC reply so navigation can release it immediately.
        const token = crypto.randomUUID()
        attempt.releaseLease = () => void bridge.release(token).catch(() => undefined)
        await bridge.acquire(token)
        if (active.current !== attempt) return
      }
      const recording = await startRecording({
        onError: (reason) => {
          if (active.current !== attempt) return
          discard(attempt)
          setError(reason.message)
          setState('idle')
        },
      })
      if (active.current !== attempt) {
        recording.cancel()
        return
      }
      attempt.recording = recording
      setMeter(EMPTY_METER)
      setState('recording')
      attempt.unfollow = followRecording({
        listening: attempt.listening,
        peek: (from) => recording.peek(from),
        listen: async (clip) => (await rpc.invoke('speech.listen', clip).catch(() => null)) ?? null,
        onText: (text) => {
          if (active.current === attempt) onLive?.(text)
        },
      })
    } catch (reason) {
      if (active.current === attempt) {
        release(attempt)
        setError(reason instanceof Error ? reason.message : String(reason))
        setState('idle')
      }
    }
  }
  const unavailable = disabled || !status.ready
  const listening = state === 'recording'
  // From the first captured sample until the transcript lands, the control is
  // the round button and the host's control row belongs to the dictation.
  const dictating = listening || state === 'transcribing'
  const title = listening
    ? 'Stop dictation (Enter); cancel (Esc)'
    : state === 'transcribing'
      ? 'Transcribing…'
      : unavailable
        ? 'Set up speech to text in Settings'
        : 'Dictate a message'

  const statusStrip = dictating ? (
    <span data-dictation-status={state} className="flex min-w-0 flex-1 items-center">
      <span className="shrink-0 ps-[9px] text-[13.5px] text-fg">
        {listening ? 'Listening' : 'Transcribing'}
      </span>
      {listening ? (
        <>
          <span className="flex shrink-0 items-center px-2">
            <LevelMeter cells={meter.cells} />
          </span>
          <span className="shrink-0 font-mono text-[12.5px] tabular-nums text-fg-subtle">
            {clock(meter.seconds)}
          </span>
        </>
      ) : null}
    </span>
  ) : null

  return (
    <span title={title} className="relative flex shrink-0 items-center">
      {statusSlot === undefined
        ? statusStrip
        : statusSlot !== null && statusStrip !== null
          ? createPortal(statusStrip, statusSlot)
          : null}
      {listening ? (
        <span className="shrink-0 whitespace-nowrap px-2 text-[12.5px] text-fg-subtle">
          Esc to discard
        </span>
      ) : null}
      {error && (
        <span role="alert" className="max-w-40 px-1.5 text-xs text-danger">
          {error}
        </span>
      )}
      <button
        ref={button}
        type="button"
        aria-label={listening ? 'Stop dictation' : 'Dictate a message'}
        aria-pressed={listening}
        disabled={
          (state === 'idle' && unavailable) || state === 'starting' || state === 'transcribing'
        }
        onPointerEnter={() => {
          if (!active.current && !unavailable) warmModel()
        }}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          const attempt = active.current
          if (attempt) void stop(attempt)
          else void start()
        }}
        className={dictating ? roundButton(listening ? 'ink' : 'idle') : iconButton}
      >
        {state === 'starting' || state === 'transcribing' ? (
          <LoaderCircle size={16} className="animate-spin" aria-hidden />
        ) : listening ? (
          <Check size={17} strokeWidth={2} aria-hidden />
        ) : (
          <Mic size={16} strokeWidth={1.75} aria-hidden />
        )}
      </button>
    </span>
  )
}
