// Builds apps/desktop/resources/voice/pronunciation.bin, which tells Aria's local voice how to
// say words its own dictionary lacks. Run it only when a source changes:
//
//   node scripts/build-voice-pronunciation.mjs <kitten-tts-2-mini folder> <kokoro lexicon-us-en.txt>
//
// Sources, both Apache-2.0 and pinned to KittenML/kitten-tts-2-mini@8e89ae2a718ee4bb893c67d67657e520e6112faf:
//   g2p/cmu_misaki_us.json  the CMU Pronouncing Dictionary (BSD) in Kokoro's phoneme alphabet
//   g2p/g2p_bart_en_us      PeterReid/graphemes_to_phonemes_en_us, letters to phonemes
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { URL } from 'node:url'
import { gzipSync } from 'node:zlib'

const [folder, lexicon] = process.argv.slice(2)
if (!folder || !lexicon) throw new Error('Give the g2p source folder and the Kokoro lexicon.')
const known = new Set(
  readFileSync(lexicon, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.split(' ')[0]),
)
const cmu = JSON.parse(readFileSync(join(folder, 'g2p/cmu_misaki_us.json'), 'utf8'))
const words = Buffer.from(
  Object.entries(cmu)
    .filter(([word]) => !known.has(word) && /^[a-z]+(?:'[a-z]+)?$/.test(word))
    .map(([word, phonemes]) => `${word} ${phonemes}`)
    .join('\n'),
)
const model = readFileSync(join(folder, 'g2p/g2p_bart_en_us/model.safetensors'))
const config = JSON.parse(readFileSync(join(folder, 'g2p/g2p_bart_en_us/config.json'), 'utf8'))
const headerLength = Number(model.readBigUInt64LE(0))
const entries = JSON.parse(model.toString('utf8', 8, 8 + headerLength))
const tensors = []
const data = []
for (const [name, entry] of Object.entries(entries)) {
  if (name === '__metadata__') continue
  const rows = entry.shape.length > 1 ? entry.shape[0] : 1
  const cols = entry.shape.at(-1)
  const start = 8 + headerLength + entry.data_offsets[0]
  tensors.push({
    name: name.replace(/^model\./, '').replace(/^(shared|.*embed_positions)\.weight$/, '$1'),
    rows,
    cols,
  })
  for (let row = 0; row < rows; row++) {
    const values = Array.from({ length: cols }, (_, col) =>
      model.readFloatLE(start + (row * cols + col) * 4),
    )
    const scale = Math.max(...values.map(Math.abs)) / 127 || 1
    const line = Buffer.alloc(4 + cols)
    line.writeFloatLE(scale, 0)
    values.forEach((value, col) => line.writeInt8(Math.round(value / scale), 4 + col))
    data.push(line)
  }
}
const header = Buffer.from(
  JSON.stringify({
    words: words.length,
    graphemes: config.grapheme_chars,
    phonemes: config.phoneme_chars,
    tensors,
  }),
)
const size = Buffer.alloc(4)
size.writeUInt32LE(header.length)
const out = new URL('../apps/desktop/resources/voice/pronunciation.bin', import.meta.url)
const file = gzipSync(Buffer.concat([size, header, words, ...data]), { level: 9 })
writeFileSync(out, file)
console.log(`${file.length} bytes`)
