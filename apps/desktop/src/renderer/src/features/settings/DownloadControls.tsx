import { useEffect, useRef, useState } from 'react'
import type { SpeechProgress } from '@ari/contracts/rpc'
import { Button } from '@ari/ui/button'
import { rpc } from '../../lib/rpc'
import { useSpeech } from '../speech/useSpeech'

export function sizeLabel(bytes: number): string {
  return bytes >= 1_000_000_000
    ? `${(bytes / 1_000_000_000).toFixed(1)} GB`
    : `${Math.round(bytes / 1_000_000)} MB`
}
export function progressLabel(frame: SpeechProgress): string {
  if (frame.phase === 'verifying') return 'Verifying…'
  if (frame.phase === 'installing') return 'Preparing…'
  return frame.total
    ? `${Math.min(100, Math.round((frame.received / frame.total) * 100))}%`
    : 'Downloading…'
}
export function inProgress(
  frame?: SpeechProgress,
): frame is SpeechProgress & { phase: 'downloading' | 'verifying' | 'installing' } {
  return Boolean(frame && ['downloading', 'verifying', 'installing'].includes(frame.phase))
}

/** `120 of 740 MB`, `0.4 of 1.2 GB`: both numbers in the unit of the total. */
export function amountLabel(received: number, total: number): string {
  if (total >= 1_000_000_000)
    return `${(received / 1_000_000_000).toFixed(1)} of ${(total / 1_000_000_000).toFixed(1)} GB`
  return `${Math.round(received / 1_000_000)} of ${Math.round(total / 1_000_000)} MB`
}

/** `8.2 MB/s · 2 min left`; empty until there is enough to go by. */
export function paceLabel(bytesPerSecond: number | null, remaining: number): string {
  if (!bytesPerSecond || bytesPerSecond < 1_000) return ''
  const speed =
    bytesPerSecond >= 10_000_000
      ? `${Math.round(bytesPerSecond / 1_000_000)} MB/s`
      : bytesPerSecond >= 100_000
        ? `${(bytesPerSecond / 1_000_000).toFixed(1)} MB/s`
        : `${Math.round(bytesPerSecond / 1_000)} KB/s`
  const seconds = remaining / bytesPerSecond
  const left =
    seconds < 60
      ? 'under 1 min left'
      : seconds < 5_400
        ? `${Math.round(seconds / 60)} min left`
        : `${Math.round(seconds / 3_600)} h left`
  return `${speed} · ${left}`
}

const PACE_WINDOW_MS = 8_000

/** Download speed over the last few seconds, so one slow moment does not swing it. */
function usePace(frame: SpeechProgress | undefined): number | null {
  const samples = useRef<{ at: number; received: number }[]>([])
  const [pace, setPace] = useState<number | null>(null)
  const downloading = frame?.phase === 'downloading' && frame.received > 0
  const received = frame?.received ?? 0
  useEffect(() => {
    if (!downloading) {
      samples.current = []
      setPace(null)
      return
    }
    const now = Date.now()
    const recent = samples.current.filter((sample) => now - sample.at < PACE_WINDOW_MS)
    // Going backwards means the server started the file over.
    samples.current = recent.some((sample) => sample.received > received) ? [] : recent
    samples.current.push({ at: now, received })
    const first = samples.current[0]!
    if (now - first.at >= 1_000) setPace(((received - first.received) / (now - first.at)) * 1_000)
  }, [downloading, received])
  return pace
}

export interface DownloadControlsProps {
  /** A model id, Aria's voice included, or `engine` for the speech engine. */
  id: string
  /** What is being downloaded, for screen readers: "Pause Kokoro English". */
  name: string
  /** The words on the first button. */
  label?: string
  disabled?: boolean
  /** Starts or resumes the download, when `speech.download` is not the way to do it. */
  onDownload?: () => Promise<unknown>
}

/**
 * Everything to do with one download: start, pause, resume, cancel, how far it
 * is and how long it will take. A download that was left unfinished shows as
 * paused, also after Ari was closed. Draw it where the thing is not installed
 * yet; what an installed model offers is up to the caller.
 */
export function DownloadControls({
  id,
  name,
  label = 'Download',
  disabled = false,
  onDownload,
}: DownloadControlsProps) {
  const { progress } = useSpeech()
  const frame = progress[id]
  const pace = usePace(frame)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setFailure(null)
    try {
      await action()
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }
  const download = (): void =>
    void run(onDownload ?? (() => rpc.invoke('speech.download', { modelId: id })))
  const cancel = (): void => void run(() => rpc.invoke('speech.cancel', { modelId: id }))

  const active = inProgress(frame)
  const kept = frame && !active && frame.phase !== 'complete' && frame.received > 0
  const error = failure ?? (frame?.phase === 'error' ? frame.error : null)
  const percent = frame?.total ? Math.min(100, (frame.received / frame.total) * 100) : 0

  if (!active && !kept)
    return (
      <span className="flex items-center gap-2">
        {error && <Failure text={error} />}
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || busy}
          aria-label={error ? `Retry ${name}` : `${label} ${name}`}
          onClick={download}
        >
          {error ? 'Retry' : label}
        </Button>
      </span>
    )

  const amount = frame.total ? amountLabel(frame.received, frame.total) : 'Starting…'
  const line =
    frame.phase === 'downloading'
      ? [amount, paceLabel(pace, frame.total - frame.received)].filter(Boolean).join(' · ')
      : active
        ? frame.phase === 'verifying'
          ? 'Checking the download…'
          : 'Setting up…'
        : `Paused · ${amount}`
  return (
    <span className="flex items-center gap-2" data-download={active ? 'active' : 'paused'}>
      <span className="flex w-64 flex-col gap-1.5">
        {error && <Failure text={error} />}
        <span
          role="status"
          className="whitespace-nowrap text-end text-[12.5px] tabular-nums text-fg-subtle"
        >
          {line}
        </span>
        <span
          role="progressbar"
          aria-label={`${name} download`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
          className="block h-1 w-full overflow-hidden rounded-full bg-fg/9"
        >
          <span
            className={`block h-full rounded-full transition-[width] duration-200 ${active ? 'bg-fg' : 'bg-fg/35'}`}
            style={{ width: `${percent}%` }}
          />
        </span>
      </span>
      {frame.phase === 'downloading' ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          aria-label={`Pause ${name}`}
          onClick={() => void run(() => rpc.invoke('speech.pause', { modelId: id }))}
        >
          Pause
        </Button>
      ) : active ? null : (
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || busy}
          aria-label={`Resume ${name}`}
          onClick={download}
        >
          Resume
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-label={active ? `Cancel ${name}` : `Remove ${name}`}
        onClick={cancel}
      >
        {active ? 'Cancel' : 'Remove'}
      </Button>
    </span>
  )
}

function Failure({ text }: { text: string }) {
  return (
    <span role="alert" className="max-w-60 text-end text-[12.5px] leading-4 text-danger">
      {text}
    </span>
  )
}
