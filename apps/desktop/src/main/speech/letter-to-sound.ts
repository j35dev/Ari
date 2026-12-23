import { gunzipSync } from 'node:zlib'

/**
 * How to say a word that no dictionary lists.
 *
 * The file built by `scripts/build-voice-pronunciation.mjs` holds two things:
 * a list of names and words missing from the voice's own dictionary (from the
 * CMU Pronouncing Dictionary), and a very small network that turns letters into
 * phonemes (PeterReid/graphemes_to_phonemes_en_us, Apache-2.0: one encoder and
 * one decoder layer, about 750,000 weights). It is small enough to run here in
 * plain JavaScript in a few milliseconds a word.
 */
interface Header {
  words: number
  graphemes: string
  phonemes: string
  tensors: { name: string; rows: number; cols: number }[]
}
interface Matrix {
  rows: number
  cols: number
  data: Float32Array
}
interface Looked {
  keys: Float32Array
  values: Float32Array
}
const HEADER_BYTES = 4
const START = 1
const END = 2

const gelu = (x: number): number => {
  // Abramowitz & Stegun 7.1.26 for erf.
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-z * z)
  return 0.5 * x * (1 + (x < 0 ? -erf : erf))
}

function join(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

export class LetterToSound {
  readonly words = new Map<string, string>()
  private readonly weights = new Map<string, Matrix>()
  private readonly graphemes = new Map<string, number>()
  private readonly phonemes: string[]
  private readonly memo = new Map<string, string>()
  private readonly longest: number

  constructor(file: Uint8Array) {
    const bytes = gunzipSync(file)
    const headerLength = bytes.readUInt32LE(0)
    const header = JSON.parse(
      bytes.toString('utf8', HEADER_BYTES, HEADER_BYTES + headerLength),
    ) as Header
    let at = HEADER_BYTES + headerLength
    for (const line of bytes.toString('utf8', at, at + header.words).split('\n')) {
      const space = line.indexOf(' ')
      if (space > 0) this.words.set(line.slice(0, space), line.slice(space + 1))
    }
    at += header.words
    for (const { name, rows, cols } of header.tensors) {
      // Each row is a scale followed by signed bytes.
      const data = new Float32Array(rows * cols)
      for (let row = 0; row < rows; row++) {
        const scale = bytes.readFloatLE(at)
        at += 4
        for (let col = 0; col < cols; col++) data[row * cols + col] = bytes.readInt8(at++) * scale
      }
      this.weights.set(name, { rows, cols, data })
    }
    // The first four symbols of each alphabet are padding, start, end and unknown.
    ;[...header.graphemes].forEach((letter, id) => {
      if (id > 3) this.graphemes.set(letter, id)
    })
    this.phonemes = [...header.phonemes]
    this.longest = this.weight('encoder.embed_positions').rows - 2
  }

  /** Phonemes for a spelling, or an empty string when it has no letters. */
  guess(word: string): string {
    const known = this.memo.get(word)
    if (known !== undefined) return known
    const ids = [...word].flatMap((letter) => this.graphemes.get(letter) ?? [])
    let sounds = ''
    for (let at = 0; at < ids.length; at += this.longest - 2)
      sounds += this.run([START, ...ids.slice(at, at + this.longest - 2), END])
    if (this.memo.size > 2000) this.memo.clear()
    this.memo.set(word, sounds)
    return sounds
  }

  private weight(name: string): Matrix {
    const matrix = this.weights.get(name)
    if (!matrix) throw new Error(`The pronunciation file is missing ${name}.`)
    return matrix
  }

  private linear(name: string, input: Float32Array): Float32Array {
    const { rows, cols, data } = this.weight(`${name}.weight`)
    const bias = this.weight(`${name}.bias`).data
    const count = input.length / cols
    const out = new Float32Array(count * rows)
    for (let i = 0; i < count; i++)
      for (let row = 0; row < rows; row++) {
        let sum = bias[row]!
        for (let col = 0; col < cols; col++) sum += data[row * cols + col]! * input[i * cols + col]!
        out[i * rows + row] = sum
      }
    return out
  }

  private norm(name: string, input: Float32Array): Float32Array {
    const scale = this.weight(`${name}.weight`).data
    const bias = this.weight(`${name}.bias`).data
    const size = scale.length
    const out = new Float32Array(input.length)
    for (let at = 0; at < input.length; at += size) {
      let mean = 0
      for (let i = 0; i < size; i++) mean += input[at + i]!
      mean /= size
      let variance = 0
      for (let i = 0; i < size; i++) variance += (input[at + i]! - mean) ** 2
      const deviation = Math.sqrt(variance / size + 1e-5)
      for (let i = 0; i < size; i++)
        out[at + i] = ((input[at + i]! - mean) / deviation) * scale[i]! + bias[i]!
    }
    return out
  }

  /** Keys and values of what attention looks at. */
  private look(name: string, source: Float32Array): Looked {
    return {
      keys: this.linear(`${name}.k_proj`, source),
      values: this.linear(`${name}.v_proj`, source),
    }
  }

  /** Single-head attention. */
  private attend(name: string, input: Float32Array, { keys, values }: Looked): Float32Array {
    const query = this.linear(`${name}.q_proj`, input)
    const size = this.weight(`${name}.q_proj.weight`).rows
    const sources = keys.length / size
    const mixed = new Float32Array(query.length)
    const scores = new Float32Array(sources)
    for (let at = 0; at < query.length; at += size) {
      let top = -Infinity
      for (let s = 0; s < sources; s++) {
        let dot = 0
        for (let i = 0; i < size; i++) dot += query[at + i]! * keys[s * size + i]!
        scores[s] = dot / Math.sqrt(size)
        top = Math.max(top, scores[s]!)
      }
      let total = 0
      for (let s = 0; s < sources; s++) total += scores[s] = Math.exp(scores[s]! - top)
      for (let s = 0; s < sources; s++) {
        const share = scores[s]! / total
        for (let i = 0; i < size; i++) mixed[at + i]! += share * values[s * size + i]!
      }
    }
    return this.linear(`${name}.out_proj`, mixed)
  }

  private embed(side: 'encoder' | 'decoder', ids: number[], from = 0): Float32Array {
    const { cols, data } = this.weight('shared')
    const positions = this.weight(`${side}.embed_positions`).data
    const out = new Float32Array(ids.length * cols)
    ids.forEach((id, at) => {
      for (let i = 0; i < cols; i++)
        // Positions are stored from index two, as BART does.
        out[at * cols + i] = data[id * cols + i]! + positions[(from + at + 2) * cols + i]!
    })
    return this.norm(`${side}.layernorm_embedding`, out)
  }

  private feedForward(name: string, input: Float32Array): Float32Array {
    return this.linear(`${name}.fc2`, this.linear(`${name}.fc1`, input).map(gelu))
  }

  private run(ids: number[]): string {
    const add = (a: Float32Array, b: Float32Array) => a.map((value, i) => value + b[i]!)
    const layer = 'encoder.layers.0'
    let source = this.embed('encoder', ids)
    source = this.norm(
      `${layer}.self_attn_layer_norm`,
      add(
        source,
        this.attend(`${layer}.self_attn`, source, this.look(`${layer}.self_attn`, source)),
      ),
    )
    source = this.norm(`${layer}.final_layer_norm`, add(source, this.feedForward(layer, source)))

    const step = 'decoder.layers.0'
    const spelling = this.look(`${step}.encoder_attn`, source)
    const past: Looked = { keys: new Float32Array(), values: new Float32Array() }
    const shared = this.weight('shared')
    const bias = this.weight('final_logits_bias').data
    let previous = START
    let sounds = ''
    for (let at = 0; at < this.longest - 1; at++) {
      let last = this.embed('decoder', [previous], at)
      const own = this.look(`${step}.self_attn`, last)
      past.keys = join(past.keys, own.keys)
      past.values = join(past.values, own.values)
      last = this.norm(
        `${step}.self_attn_layer_norm`,
        add(last, this.attend(`${step}.self_attn`, last, past)),
      )
      last = this.norm(
        `${step}.encoder_attn_layer_norm`,
        add(last, this.attend(`${step}.encoder_attn`, last, spelling)),
      )
      last = this.norm(`${step}.final_layer_norm`, add(last, this.feedForward(step, last)))
      let best = END
      let top = -Infinity
      for (let id = 0; id < shared.rows; id++) {
        let score = bias[id]!
        for (let i = 0; i < shared.cols; i++) score += shared.data[id * shared.cols + i]! * last[i]!
        if (score > top) {
          top = score
          best = id
        }
      }
      if (best === END) break
      if (best > 3) sounds += this.phonemes[best] ?? ''
      previous = best
    }
    return sounds.replace(/ɾ/g, 'T').replace(/ʔ/g, 't')
  }
}
