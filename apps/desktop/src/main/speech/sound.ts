/** 20 ms at 16 kHz: long enough to tell a voice from a click. */
const FRAME = 320
const RATE = 16_000
/** A pause between words, as opposed to the closed lips inside one. */
const PAUSE_FRAMES = 12

function loudness(pcm: Float32Array): Float32Array {
  const frames = new Float32Array(Math.floor(pcm.length / FRAME))
  for (let i = 0; i < frames.length; i++) {
    let power = 0
    for (let j = i * FRAME; j < (i + 1) * FRAME; j++) power += pcm[j]! * pcm[j]!
    frames[i] = Math.sqrt(power / FRAME)
  }
  return frames
}

/**
 * What counts as a voice in this recording: well above the room's own noise,
 * but never above a tenth of the loud parts, so a soft last word is not lost.
 */
function voiceLevel(frames: Float32Array): number {
  const sorted = Float32Array.from(frames).sort()
  const quiet = sorted[Math.floor(sorted.length * 0.1)] ?? 0
  const loud = sorted[Math.floor(sorted.length * 0.95)] ?? 0
  return Math.max(0.0015, Math.min(quiet * 2.5, loud * 0.1))
}

export interface Voice {
  /** First and last sample of speech; both 0 when there is none. */
  from: number
  to: number
}

/** Where speech starts and ends. `level` carries the threshold over to a short end piece. */
export function findVoice(pcm: Float32Array, level?: number): Voice & { level: number } {
  const frames = loudness(pcm)
  const threshold = level ?? voiceLevel(frames)
  let first = -1
  let last = -1
  for (let i = 0; i < frames.length; i++) {
    // Two frames in a row: a mouse click is over before the second.
    if (frames[i]! < threshold || (frames[i + 1] ?? 0) < threshold) continue
    if (first < 0) first = i
    last = i + 1
  }
  return first < 0
    ? { from: 0, to: 0, level: threshold }
    : { from: first * FRAME, to: Math.min(pcm.length, (last + 1) * FRAME), level: threshold }
}

/**
 * The middle of the longest pause between two moments, or null without one.
 * With `anywhere`, the quietest spot will do.
 */
export function findPause(
  pcm: Float32Array,
  fromSeconds: number,
  toSeconds: number,
  anywhere = false,
): number | null {
  const frames = loudness(pcm)
  const threshold = voiceLevel(frames)
  const start = Math.floor((fromSeconds * RATE) / FRAME)
  const end = Math.min(frames.length, Math.floor((toSeconds * RATE) / FRAME))
  let best = -1
  let length = 0
  let run = 0
  let quietest = start
  for (let i = start; i < end; i++) {
    if (frames[i]! < frames[quietest]!) quietest = i
    run = frames[i]! < threshold ? run + 1 : 0
    if (run >= PAUSE_FRAMES && run >= length) {
      length = run
      best = i - Math.floor(run / 2)
    }
  }
  if (best >= 0) return best * FRAME
  return anywhere && end > start ? quietest * FRAME : null
}
