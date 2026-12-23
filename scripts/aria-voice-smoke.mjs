// Speaks with Aria's built voice process inside Electron, without starting Ari or reading its
// profile. Checks sound, timing and that "stop" is heard. Works on a packaged app.asar too:
//
//   electron scripts/aria-voice-smoke.mjs <out/main folder> <downloaded voice folder> <voice id> \
//     [file.wav]
import { app, utilityProcess } from 'electron'
import { Buffer } from 'node:buffer'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { setTimeout } from 'node:timers'
import { URL, fileURLToPath } from 'node:url'

const [out, model, voice, wav] = process.argv.slice(process.argv.indexOf('--') + 1).slice(-4)
app.setPath('userData', mkdtempSync(join(tmpdir(), 'ari-voice-smoke-')))
const TEXT =
  'The changes are ready for your review. I ran all of the tests, and the last one failed because it needs a password.'

function toWav(sounds, rate) {
  const samples = sounds.flatMap((sound) => [...sound])
  const file = Buffer.alloc(44 + samples.length * 2)
  file.write('RIFF', 0)
  file.writeUInt32LE(36 + samples.length * 2, 4)
  file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(1, 22)
  file.writeUInt32LE(rate, 24)
  file.writeUInt32LE(rate * 2, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36)
  file.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((sample, at) =>
    file.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), 44 + at * 2),
  )
  return file
}

app.on('window-all-closed', () => undefined)
void app.whenReady().then(async () => {
  const worker = utilityProcess.fork(join(resolve(out), 'voice-worker.js'), [], {
    stdio: 'inherit',
  })
  const waiting = new Map()
  let nextId = 0
  worker.on('message', (reply) => waiting.get(reply.id)?.(reply))
  worker.once('exit', (code) => {
    console.error(`The voice process ended (${code}).`)
    app.exit(1)
  })
  const ask = (request, onSound) =>
    new Promise((done, fail) => {
      const id = ++nextId
      waiting.set(id, (reply) => {
        if (reply.sound) onSound?.(reply)
        else if (reply.error) fail(new Error(reply.error))
        else done(reply)
      })
      worker.postMessage({
        id,
        voice,
        path: resolve(model),
        pronunciation: fileURLToPath(
          new URL('../apps/desktop/resources/voice/pronunciation.bin', import.meta.url),
        ),
        ...request,
      })
    })
  try {
    let began = performance.now()
    await ask({ kind: 'load' })
    const loadMs = Math.round(performance.now() - began)
    const sounds = []
    let rate = 0
    let firstMs = 0
    began = performance.now()
    await ask({ kind: 'speak', text: TEXT, speed: 1, generation: 0 }, ({ sound, sampleRate }) => {
      firstMs ||= Math.round(performance.now() - began)
      sounds.push(sound)
      rate = sampleRate
    })
    const totalMs = performance.now() - began
    const seconds = sounds.reduce((total, sound) => total + sound.length, 0) / rate
    if (seconds < 4) throw new Error(`Only ${seconds.toFixed(1)} seconds of sound came back.`)
    if (wav) writeFileSync(wav, toWav(sounds, rate))
    const speaking = ask({ kind: 'speak', text: TEXT, speed: 1, generation: 0 })
    await new Promise((done) => setTimeout(done, 300))
    began = performance.now()
    worker.postMessage({ kind: 'cancel', generation: 1 })
    if (!(await speaking).cancelled) throw new Error('Stopping was not heard.')
    const stopMs = Math.round(performance.now() - began)
    const memoryMB = Math.round(
      (app.getAppMetrics().find(({ pid }) => pid === worker.pid)?.memory.workingSetSize ?? 0) /
        1024,
    )
    console.log(
      JSON.stringify({
        electron: process.versions.electron,
        loadMs,
        firstMs,
        seconds: +seconds.toFixed(1),
        workPerSecond: +(totalMs / 1000 / seconds).toFixed(2),
        bits: sounds.length,
        stopMs,
        memoryMB,
      }),
    )
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
