import type { RpcResults } from '@ari/contracts/rpc'

/** What is on screen while someone speaks. */
export interface LiveText {
  /** Words that have held still for two looks running. */
  settled: string
  /** The newest words, which the next look may still change. */
  fresh: string
}

export type Listen = (clip: {
  listening: string
  from: number
  pcm: Float32Array
}) => Promise<RpcResults['speech.listen']>

const RATE = 16_000
/** Less than this is not worth a trip to the engine. */
const MIN_SECONDS = 0.2
/** The most sound one trip takes. */
const MAX_SECONDS = 28

/**
 * Hands a running recording to the engine as it grows, and reports the words as
 * they are spoken. Sound that was handed over is read while the person still
 * speaks, so little is left to do when they stop. Nothing leaves the PC, and
 * nothing depends on it: the finished recording is always handed over whole.
 */
export function followRecording({
  listening,
  peek,
  listen,
  onText = () => undefined,
  wait,
}: {
  /** Names the recording; `speech.transcribe` takes the same name. */
  listening: string
  peek: (fromSeconds: number) => Float32Array
  /** Null means not now: the model is loading, busy, or missing. */
  listen: Listen
  onText?: (text: LiveText) => void
  wait?: (ms: number) => Promise<void>
}): () => void {
  let stopped = false
  let received = 0
  let slow = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const pause =
    wait ??
    ((ms: number) =>
      new Promise<void>((done) => {
        timer = setTimeout(done, ms)
      }))

  const run = async (): Promise<void> => {
    while (!stopped) {
      const pcm = peek(received / RATE)
      if (pcm.length < MIN_SECONDS * RATE) {
        await pause(150)
        continue
      }
      const clip = pcm.length > MAX_SECONDS * RATE ? pcm.slice(0, MAX_SECONDS * RATE) : pcm
      const started = performance.now()
      const heard = await listen({ listening, from: received, pcm: clip })
      if (stopped) return
      if (!heard) {
        await pause(200)
        continue
      }
      const took = performance.now() - started
      received = heard.received
      if (heard.text) onText(heard.text)
      // A model this PC cannot run in time would only delay the real result.
      slow = took > 8_000 ? slow + 1 : 0
      if (slow >= 3) return
      await pause(Math.max(200, took * 0.5))
    }
  }
  void run().catch(() => undefined)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
