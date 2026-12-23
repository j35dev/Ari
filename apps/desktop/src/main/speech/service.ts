import { stat, rm, realpath, mkdir, writeFile, rename } from 'node:fs/promises'
import { availableParallelism, totalmem } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { app, utilityProcess, type UtilityProcess } from 'electron'
import type { SettingsStore } from '@ari/engine/settings'
import type { RpcResults, SpeechModel, SpeechProgress, SpeechStatus } from '@ari/contracts/rpc'
import { WaitTimes } from './wait-times'
import type { SpeechRequest } from './worker-protocol'
import { catalog, discoverModels, modelRoots, suggestedModel } from './discovery'
import { downloadFile, prunePartialDownloads, PARTIAL_DOWNLOAD_MAX_AGE } from './download'
import {
  ENGINE_VERSION,
  ENGINE_READ_ERROR,
  verifyInstalledEngine,
  engineRelease,
  engineStampMatches,
  installEngine,
  EngineIoError,
} from './engine'
import {
  discoverVoiceModel,
  voiceModel,
  voiceStamp,
  VOICE_MODELS,
  type VoiceModel,
} from './voice-model'
import { verifyDownload } from './download'
import { withLocalFallback, type GroqSpeech } from './groq'
import { WINDOWS_SPEECH_RUNTIME_HINT } from './runtime-hint'
import { finalizeDictation } from '../../shared/dictation-format'
import type { DictationWord } from '../../shared/dictation-format'

interface SpeechResult {
  text: string
  language?: string
  words?: DictationWord[]
}

const WORKER_ACK_TIMEOUT_MS = 60_000
/** Why a download was stopped: paused downloads keep their file, cancelled ones do not. */
const PAUSE = 'paused'
/**
 * The worker process (and the model it loaded) ends after this long without a
 * request. The worker already unloads its model at five minutes, but a native
 * runtime keeps its pages, so the process sat at ~130 MB indefinitely. The next
 * dictation starts it again and loads the model, which the worker did anyway.
 */
const WORKER_IDLE_EXIT_MS = 5 * 60_000

export function speechRequestTimeout(kind: string, samples = 0, modelSize = 0): number {
  if (kind !== 'transcribe' && kind !== 'listen') return 15 * 60_000
  // CPU-only machines can take many times the recording length on larger models.
  const factor = modelSize >= 1_000_000_000 ? 60 : 30
  return 10 * 60_000 + (samples / 16_000) * factor * 1000
}

export function speechWorkerExitError(
  platform: string,
  code: number,
  hasLoaded: boolean,
  knownCause: boolean,
): string {
  const message = 'The speech engine stopped. Please retry.'
  return platform === 'win32' && code !== 0 && !knownCause && !hasLoaded
    ? `${message} ${WINDOWS_SPEECH_RUNTIME_HINT}`
    : message
}

class EngineCrash extends Error {}
type SpeechListening = NonNullable<RpcResults['speech.listen']>

export class SpeechService {
  readonly #root: string
  readonly #settings: SettingsStore
  #engine: SpeechStatus['engine'] = 'missing'
  #library: string | null = null
  #initialized: Promise<void> | null = null
  #settingsReady = false
  #engineQueue: Promise<void> = Promise.resolve()
  #checkQueued = false
  #installQueued = false
  #verifiedForSpawnAt = 0
  #lastVerifiedAt = 0
  #verifiedStamp: string | null = null
  #inspection: 'unknown' | 'present' | 'absent' = 'unknown'
  #engineIoError = false
  #installFailed = false
  #reinstallAllowed = false
  #autoInstallPath: string | null = null
  #refreshing: Promise<void> | null = null
  #refreshAgain = false
  #publishedStatus = ''
  #model: SpeechModel | null = null
  #disposed = false
  #engineError: string | null = null
  #workerStarting: Promise<UtilityProcess> | null = null
  #error: string | null = null
  #validated: string | null = null
  #configurationVersion = 0
  #preparing: Promise<void> | null = null
  #preparingPath: string | null = null
  #selecting: Promise<unknown> | null = null
  #worker: UtilityProcess | null = null
  #nextId = 0
  readonly #waits: WaitTimes
  /** Set until Ari restarts, once an engine using the graphics card has crashed. */
  #cpuOnly = false
  #pending = new Map<
    number,
    {
      resolve: (result: unknown) => void
      reject: (error: Error) => void
      worker: UtilityProcess
      kind: SpeechRequest['kind']
      budget: number
      timeout?: ReturnType<typeof setTimeout>
    }
  >()
  #downloads = new Map<string, { controller: AbortController; done: Promise<void> }>()
  #workerState = new WeakMap<
    UtilityProcess,
    {
      hasLoaded: boolean
      knownCause: boolean
      stopping: boolean
      /** Ended for being idle: a quiet exit, not an engine failure. */
      idleExit?: boolean
      acknowledgment?: ReturnType<typeof setTimeout>
    }
  >()
  #idleExit: ReturnType<typeof setTimeout> | undefined
  #progress = new Map<string, SpeechProgress>()
  #models: { at: number; value: SpeechModel[] } | null = null
  groq: GroqSpeech | null = null
  publish: (frame: SpeechProgress) => void = () => undefined

  constructor(userData: string, settings: SettingsStore) {
    this.#root = join(userData, 'speech')
    this.#settings = settings
    this.#waits = new WaitTimes(join(this.#root, 'wait-times.json'))
  }

  snapshot(): SpeechProgress[] {
    return [...this.#progress.values()]
  }

  #emit(frame: SpeechProgress): void {
    this.#progress.set(frame.id, frame)
    this.publish(frame)
  }

  #publishStatus(): void {
    if (this.#disposed) return
    const status = this.#currentStatus()
    const engineFrame = this.#progress.get('engine')
    if (
      engineFrame?.phase === 'error' &&
      (engineFrame.status?.engine !== status.engine ||
        engineFrame.status?.engineError !== status.engineError)
    )
      this.#emit({
        id: 'engine',
        phase: 'complete',
        received: engineFrame.received,
        total: engineFrame.total,
        status,
      })
    const key = JSON.stringify(status)
    if (key === this.#publishedStatus) return
    this.#publishedStatus = key
    this.#emit({
      id: 'configuration',
      phase: status.error ? 'error' : 'complete',
      received: 0,
      total: 0,
      ...(status.error ? { error: status.error } : {}),
      status,
    })
  }

  async #init(): Promise<void> {
    this.#initialized ??= (async () => {
      await this.#settings.load()
      this.#settingsReady = true
      this.#scheduleCheck(true)
      void this.#restorePaused().catch(() => undefined)
    })().catch((error: unknown) => {
      this.#initialized = null
      throw error
    })
    return this.#initialized
  }

  #queueEngine<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#engineQueue.then(() => {
      if (this.#disposed) throw new Error('Speech service stopped.')
      return run()
    })
    this.#engineQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  #scheduleCheck(prune = false): void {
    if (
      this.#disposed ||
      this.#checkQueued ||
      this.#installQueued ||
      this.#preparing ||
      this.#workerStarting
    )
      return
    this.#checkQueued = true
    void this.#queueEngine(async () => {
      if (prune)
        await prunePartialDownloads(
          join(this.#root, 'engine'),
          new Set(),
          PARTIAL_DOWNLOAD_MAX_AGE,
          '.partial',
        )
      if (!this.#recentlyVerified())
        await this.#inspectEngine(this.#engineIoError || this.#inspection === 'absent')
    })
      .catch(() => undefined)
      .finally(() => {
        this.#checkQueued = false
      })
  }

  #refreshStatus(): void {
    if (this.#disposed) return
    if (this.#refreshing) {
      this.#refreshAgain = true
      return
    }
    this.#refreshing = this.#init()
      .then(async () => {
        const model = await this.#selected()
        if (
          this.#engine === 'missing' &&
          this.#canInstall() &&
          model?.installed &&
          model.installed.path === this.#autoInstallPath &&
          this.#settings.current.speech.enabled
        ) {
          this.#autoInstallPath = null
          void this.install().catch(() => undefined)
        }
        if (
          this.#engine === 'ready' &&
          this.#settings.current.speech.enabled &&
          this.#settings.current.speech.provider !== 'groq' &&
          model?.installed &&
          model.installed.path === this.#settings.current.speech.modelPath &&
          this.#validated !== model.installed.path &&
          !this.#preparing &&
          !this.#selecting &&
          !this.#error &&
          !this.#engineError
        ) {
          this.#autoInstallPath = null
          void this.#prepare(model).catch(() => undefined)
        }
      })
      .catch((error: unknown) => {
        if (!this.#disposed && !(error instanceof EngineIoError))
          console.warn('Could not refresh speech configuration:', error)
      })
      .finally(() => {
        this.#refreshing = null
        this.#publishStatus()
        if (this.#refreshAgain) {
          this.#refreshAgain = false
          this.#refreshStatus()
        }
      })
  }

  async #inspectEngine(full: boolean): Promise<void> {
    let library: string | null
    let stamp: string | null = null
    try {
      library = await verifyInstalledEngine(
        join(this.#root, 'engine', ENGINE_VERSION),
        full,
        undefined,
        (value) => {
          stamp = value
        },
      )
    } catch (error) {
      if (this.#disposed) throw error
      throw this.#recordEngineError(error)
    }
    if (this.#disposed) return
    const wasIoError = this.#engineIoError
    this.#engineIoError = false
    this.#reinstallAllowed = false
    this.#inspection = library ? 'present' : 'absent'
    if (library) {
      this.#installFailed = false
      this.#engineError = null
      this.#library = library
      this.#engine = 'ready'
      if (full) {
        this.#autoInstallPath = null
        this.#verifiedForSpawnAt = Date.now()
        this.#lastVerifiedAt = this.#verifiedForSpawnAt
        this.#verifiedStamp = stamp
      } else if (stamp !== this.#verifiedStamp) {
        this.#verifiedForSpawnAt = 0
        this.#lastVerifiedAt = 0
      }
    } else {
      const wasInstalled = this.#library !== null
      this.#library = null
      this.#verifiedForSpawnAt = 0
      this.#lastVerifiedAt = 0
      this.#engine = 'missing'
      if (wasIoError) this.#engineError = null
      this.#validated = null
      this.#publishStatus()
      if (this.#worker) await this.#stopWorkerAndWait(this.#worker)
      if (wasInstalled)
        this.#engineError = 'The speech engine is missing or changed. Download it again.'
    }
    this.#publishStatus()
    this.#refreshStatus()
  }

  #recordEngineError(error: unknown, installFailed = false): Error {
    this.#engineIoError = error instanceof EngineIoError
    this.#installFailed = installFailed
    if (!this.#engineIoError) this.#reinstallAllowed = false
    const failure = this.#engineIoError
      ? new EngineIoError(ENGINE_READ_ERROR, { cause: error })
      : error instanceof Error
        ? error
        : new Error(String(error))
    this.#engineError = failure.message
    this.#verifiedForSpawnAt = 0
    this.#lastVerifiedAt = 0
    this.#publishStatus()
    return failure
  }

  #canInstall(): boolean {
    return this.#inspection === 'absent' && !this.#engineIoError
  }

  #recentlyVerified(): boolean {
    return (
      !this.#engineError && this.#lastVerifiedAt > 0 && Date.now() - this.#lastVerifiedAt < 60_000
    )
  }

  async models(refresh = true): Promise<SpeechModel[]> {
    if (!refresh && this.#models && Date.now() - this.#models.at < 10_000) return this.#models.value
    await prunePartialDownloads(
      join(this.#root, 'models'),
      new Set(
        catalog
          .filter((model) => this.#downloads.has(model.id))
          .map((model) => `${model.filename}.partial`),
      ),
    )
    const value = (await discoverModels(await modelRoots(join(this.#root, 'models')))).filter(
      (model) => !model.retired || model.installed || model.partial,
    )
    const suggested = suggestedModel(app.getPreferredSystemLanguages(), {
      memoryBytes: totalmem(),
      cores: availableParallelism(),
    })
    for (const model of value) if (model.id === suggested) model.recommended = true
    for (const voice of VOICE_MODELS)
      value.push(await discoverVoiceModel(join(this.#root, 'models'), voice))
    for (const model of value) {
      const wait = await this.#waits.median(model.id)
      if (wait !== null) model.wait = wait
    }
    this.#models = { at: Date.now(), value }
    return value
  }

  async #selected(): Promise<SpeechModel | null> {
    const { modelPath, modelId } = this.#settings.current.speech
    if (!modelPath) {
      this.#model = null
      this.#publishStatus()
      return null
    }
    const known = (await this.models(false)).find(
      (entry) => entry.installed && entry.installed.path === modelPath,
    )
    if (known) {
      if (this.#settings.current.speech.modelPath === modelPath) this.#model = known
      this.#publishStatus()
      return known
    }
    const file = await stat(modelPath).catch(() => null)
    if (!file?.isFile() || !modelPath.toLowerCase().endsWith('.gguf') || !file.size) {
      if (this.#settings.current.speech.modelPath === modelPath) this.#model = null
      this.#publishStatus()
      return null
    }
    const model: SpeechModel = {
      id: modelId ?? `local:${modelPath}`,
      name: basename(modelPath),
      filename: basename(modelPath),
      description: 'Local GGUF model',
      size: file.size,
      languages: [],
      sha256: null,
      repository: null,
      revision: null,
      installed: { path: modelPath, source: 'other' },
    }
    if (this.#settings.current.speech.modelPath === modelPath) this.#model = model
    this.#publishStatus()
    return model
  }

  status(): SpeechStatus {
    if (this.#settingsReady && !this.#engineError && !this.#recentlyVerified())
      this.#scheduleCheck()
    this.#refreshStatus()
    this.#publishStatus()
    return this.#currentStatus()
  }

  #usesGroq(): boolean {
    const { experimental, speech } = this.#settings.current
    return experimental.ariaEnabled && speech.enabled && speech.provider === 'groq'
  }

  #currentStatus(): SpeechStatus {
    const model = this.#model
    const cloud = this.#settingsReady && this.#usesGroq()
    return {
      engine: this.#engine,
      engineError: this.#engineError,
      engineInstallable: this.#canInstall() && !this.#installFailed,
      engineReinstallable: this.#reinstallAllowed,
      model,
      enabled: this.#settings.current.speech.enabled,
      loading: Boolean(this.#preparing && this.#settings.current.speech.enabled),
      ready:
        cloud ||
        (this.#settings.current.speech.enabled &&
          Boolean(
            model?.installed &&
            this.#validated === model.installed.path &&
            model.installed.path === this.#settings.current.speech.modelPath,
          ) &&
          this.#engine === 'ready' &&
          !this.#error),
      error: this.#error ?? this.#engineError,
    }
  }

  async #prepare(model: SpeechModel): Promise<void> {
    if (this.#selecting) await this.#selecting.catch(() => undefined)
    if (!model.installed) return
    const path = model.installed.path
    if (this.#preparing) {
      const pending = this.#preparing
      await (this.#preparingPath === path ? pending : pending.catch(() => undefined))
      return this.#prepare(model)
    }
    if (
      this.#settings.current.speech.modelPath !== path ||
      (this.#worker && this.#validated === path)
    )
      return
    const version = this.#configurationVersion
    this.#preparingPath = path
    this.#preparing = (async () => {
      try {
        await this.#retryCrash(() => this.#request({ kind: 'load', path }))
        if (
          version === this.#configurationVersion &&
          this.#settings.current.speech.modelPath === path
        ) {
          this.#validated = path
          this.#error = null
        }
      } catch (error) {
        if (
          version === this.#configurationVersion &&
          this.#settings.current.speech.modelPath === path
        ) {
          this.#validated = null
          if (!(error instanceof EngineIoError) && !this.#engineError)
            this.#error = error instanceof Error ? error.message : String(error)
        }
        throw error
      } finally {
        this.#preparing = null
        this.#preparingPath = null
        this.#publishStatus()
        this.#refreshStatus()
      }
    })()
    this.#publishStatus()
    return this.#preparing
  }

  install(): Promise<{ started: boolean }> {
    return this.#install('download')
  }

  reinstall(): Promise<{ started: boolean }> {
    return this.#install('reinstall')
  }

  async check(): Promise<SpeechStatus> {
    await this.#init()
    const retryInstall = await this.#queueEngine(async () => {
      if (this.#installFailed) return true
      try {
        await this.#inspectEngine(true)
      } catch (error) {
        if (!(error instanceof EngineIoError)) throw error
      }
      return false
    })
    if (retryInstall) {
      await this.#install('retry')
      await this.#downloads.get('engine')?.done
    }
    if (this.#engineIoError) {
      this.#reinstallAllowed = true
      this.#publishStatus()
    }
    this.#refreshStatus()
    return this.#currentStatus()
  }

  async #install(reason: 'download' | 'retry' | 'reinstall'): Promise<{ started: boolean }> {
    if (this.#disposed) throw new Error('Speech service stopped.')
    await this.#init()
    if (this.#installQueued) return { started: false }
    const allowed = (): boolean =>
      reason === 'reinstall'
        ? this.#reinstallAllowed
        : reason === 'retry'
          ? this.#installFailed
          : this.#canInstall()
    if (
      !allowed() &&
      (reason !== 'download' ||
        this.#inspection !== 'unknown' ||
        this.#engineIoError ||
        !this.#checkQueued)
    )
      return { started: false }
    this.#installQueued = true
    const task = this.#start('engine', (signal) =>
      this.#queueEngine(async () => {
        signal.throwIfAborted()
        if (reason === 'download' && this.#engine === 'error' && this.#canInstall())
          await this.#inspectEngine(true)
        if (!allowed() || this.#engine === 'downloading') return
        const prior = this.#engine
        this.#configurationVersion++
        this.#engine = 'downloading'
        this.#error = null
        this.#engineError = null
        this.#engineIoError = false
        this.#installFailed = false
        this.#reinstallAllowed = false
        this.#verifiedForSpawnAt = 0
        this.#lastVerifiedAt = 0
        this.#validated = null
        this.#publishStatus()
        try {
          signal.throwIfAborted()
          if (this.#worker) await this.#stopWorkerAndWait(this.#worker)
          this.#library = await installEngine(
            join(this.#root, 'engine'),
            signal,
            (frame) => this.#emit(frame),
            (stamp) => {
              this.#verifiedStamp = stamp
            },
          )
          this.#engine = 'ready'
          this.#inspection = 'present'
          this.#verifiedForSpawnAt = Date.now()
          this.#lastVerifiedAt = this.#verifiedForSpawnAt
        } catch (error) {
          this.#engine = signal.aborted ? prior : 'error'
          this.#installFailed = !signal.aborted
          if (!signal.aborted && error instanceof EngineIoError) {
            this.#engine = prior
            throw this.#recordEngineError(error, true)
          }
          this.#engineError = signal.aborted
            ? null
            : error instanceof Error
              ? error.message
              : String(error)
          throw error
        } finally {
          this.#publishStatus()
        }
      }),
    )
    void task.finally(() => {
      this.#installQueued = false
      this.#refreshStatus()
    })
    return { started: true }
  }

  /** Everything an unfinished download of `id` may have left on disk. */
  #leftovers(id: string): string[] {
    if (id === 'engine') {
      const archive = join(this.#root, 'engine', engineRelease().filename)
      return [`${archive}.partial`, archive]
    }
    const models = join(this.#root, 'models')
    if (voiceModel(id)) return [join(models, id)]
    const model = catalog.find((entry) => entry.id === id)
    if (!model) throw new Error('Unknown speech model.')
    return [`${join(models, model.filename)}.partial`]
  }

  /** Shows downloads that an earlier run of Ari left unfinished as paused. */
  async #restorePaused(): Promise<void> {
    const show = (id: string, received: number, total: number): void => {
      if (this.#disposed || !received || this.#downloads.has(id) || this.#progress.has(id)) return
      this.#emit({ id, phase: 'paused', received: Math.min(received, total), total })
    }
    for (const model of await this.models())
      if (!model.installed && model.partial) show(model.id, model.partial.size, model.size)
    // Last, because it throws where no engine exists for this computer.
    const release = engineRelease()
    const partial = join(this.#root, 'engine', `${release.filename}.partial`)
    show('engine', (await stat(partial).catch(() => null))?.size ?? 0, release.size)
  }

  #start(id: string, run: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const controller = new AbortController()
    const saved = this.#progress.get(id)
    const resuming = saved?.phase === 'paused' || saved?.phase === 'error'
    this.#emit({
      id,
      phase: 'downloading',
      received: resuming ? saved.received : 0,
      total: resuming ? saved.total : 0,
    })
    let terminal: SpeechProgress
    const done = Promise.resolve()
      .then(() => run(controller.signal))
      .then(() => {
        const prior = this.#progress.get(id)!
        terminal = { ...prior, phase: 'complete' }
      })
      .catch(async (error: unknown) => {
        const prior = this.#progress.get(id)!
        if (!controller.signal.aborted)
          terminal = {
            ...prior,
            phase: 'error',
            error: error instanceof Error ? error.message : String(error),
          }
        else if (controller.signal.reason === PAUSE) terminal = { ...prior, phase: 'paused' }
        else {
          // The download has closed its file by now, so it can go.
          await this.#removeLeftovers(id)
          terminal = { id, phase: 'cancelled', received: 0, total: prior.total }
        }
      })
      .finally(() => {
        this.#downloads.delete(id)
        this.#models = null
        this.#emit({ ...terminal, status: this.#currentStatus() })
      })
    this.#downloads.set(id, { controller, done })
    return done
  }

  async download(modelId: string): Promise<{ started: boolean }> {
    await this.#init()
    const voice = voiceModel(modelId)
    if (voice) return this.#downloadVoice(voice)
    const model = catalog.find((entry) => entry.id === modelId)
    if (!model) throw new Error('Unknown speech model.')
    if (this.#downloads.has(modelId)) return { started: false }
    if ([...this.#downloads.keys()].some((id) => id !== 'engine'))
      throw new Error('Another model is downloading. Pause or cancel it first.')
    const existing = (await this.models()).find((entry) => entry.id === modelId && entry.installed)
    if (existing) {
      await this.select({ modelId })
      return { started: false }
    }
    const path = join(this.#root, 'models', model.filename)
    void this.#start(modelId, async (signal) => {
      await downloadFile({
        id: modelId,
        url: `https://huggingface.co/${model.repository}/resolve/${model.revision}/${model.filename}`,
        path,
        size: model.size,
        sha256: model.sha256!,
        signal,
        progress: (frame) => this.#emit(frame),
      })
      await this.select({ modelId })
    })
    return { started: true }
  }

  async #downloadVoice(voice: VoiceModel): Promise<{ started: boolean }> {
    const { id, size } = voice.card
    if (this.#downloads.has(id)) return { started: false }
    if ([...this.#downloads.keys()].some((id) => id !== 'engine'))
      throw new Error('Another model is downloading. Pause or cancel it first.')
    const path = join(this.#root, 'models', id)
    if ((await discoverVoiceModel(join(this.#root, 'models'), voice)).installed)
      return { started: false }
    void this.#start(id, async (signal) => {
      await mkdir(path, { recursive: true })
      let completed = 0
      for (const file of voice.files) {
        const target = join(path, file.name)
        if ((await stat(target).catch(() => null))?.size === file.size) {
          try {
            await verifyDownload(target, file.sha256)
            completed += file.size
            continue
          } catch {
            await rm(target, { force: true })
          }
        }
        await downloadFile({
          id,
          url: file.url,
          path: target,
          size: file.size,
          sha256: file.sha256,
          signal,
          progress: (frame) =>
            this.#emit({
              ...frame,
              received: completed + frame.received,
              total: size,
            }),
        })
        completed += file.size
      }
      signal.throwIfAborted()
      await writeFile(join(path, 'verified.json.tmp'), voiceStamp(voice))
      await rename(join(path, 'verified.json.tmp'), join(path, 'verified.json'))
      this.#emit({
        id,
        phase: 'complete',
        received: size,
        total: size,
      })
    })
    return { started: true }
  }

  /** Stops a download and keeps what arrived; downloading again carries on from there. */
  pause(id: string): { paused: boolean } {
    const download = this.#downloads.get(id)
    download?.controller.abort(PAUSE)
    return { paused: Boolean(download) }
  }

  /** Stops a download and removes what arrived, also when it was paused before. */
  async cancel(id: string): Promise<{ cancelled: boolean }> {
    const download = this.#downloads.get(id)
    if (!download) return { cancelled: (await this.discard(id)).discarded }
    download.controller.abort()
    return { cancelled: true }
  }

  async #removeLeftovers(id: string): Promise<boolean> {
    let found = false
    for (const path of this.#leftovers(id)) {
      found ||= Boolean(await stat(path).catch(() => null))
      await rm(path, { force: true, recursive: true }).catch((error: unknown) =>
        console.warn('Could not remove an unfinished speech download:', path, error),
      )
    }
    this.#models = null
    return found
  }

  /** Removes what a stopped download left behind. */
  async discard(id: string): Promise<{ discarded: boolean }> {
    const saved = this.#progress.get(id)
    if (this.#downloads.has(id)) throw new Error('Cancel the download first.')
    // The voice keeps its unfinished files where the finished ones go.
    const voice = voiceModel(id)
    if (voice && (await discoverVoiceModel(join(this.#root, 'models'), voice)).installed)
      return { discarded: false }
    const discarded = await this.#removeLeftovers(id)
    if (saved?.phase === 'paused' || saved?.phase === 'error')
      this.#emit({ id, phase: 'cancelled', received: 0, total: saved.total })
    return { discarded }
  }

  async select(choice: { modelId?: string; path?: string }): Promise<SpeechStatus> {
    await this.#init()
    this.#models = null
    const entry = choice.modelId
      ? (await this.models()).find((model) => model.id === choice.modelId)
      : null
    const path = choice.path ?? (entry?.installed ? entry.installed.path : null)
    if (
      !path ||
      !isAbsolute(path) ||
      !path.toLowerCase().endsWith('.gguf') ||
      !(await stat(path).catch(() => null))?.isFile()
    )
      throw new Error('Choose an installed GGUF model.')
    const updating = this.#settings.update({
      speech: { modelId: entry?.id ?? null, modelPath: path, enabled: true },
    })
    this.#selecting = updating
    try {
      await updating
    } finally {
      if (this.#selecting === updating) this.#selecting = null
    }
    this.#configurationVersion++
    this.#autoInstallPath = path
    this.#error = null
    this.#validated = null
    const model = await this.#selected()
    if (model && this.#engine === 'ready' && !this.#installQueued) {
      this.#autoInstallPath = null
      if (!this.#engineError) void this.#prepare(model).catch(() => undefined)
    }
    this.#publishStatus()
    this.#refreshStatus()
    return this.#currentStatus()
  }

  async remove(modelId: string): Promise<{ removed: boolean }> {
    if (this.#downloads.has(modelId))
      throw new Error('Cancel the model download before removing it.')
    this.#models = null
    const model = (await this.models()).find((entry) => entry.id === modelId)
    if (!model?.installed || model.installed.source !== 'ari')
      throw new Error('Only models downloaded by Ari can be removed here.')
    const path = model.installed.path
    const resolved = await realpath(path)
    const root = await realpath(join(this.#root, 'models'))
    const inside = relative(root, resolved)
    if (inside.startsWith(`..${sep}`) || inside === '..' || isAbsolute(inside))
      throw new Error('This model belongs to another app and cannot be removed.')
    if (this.#settings.current.speech.modelPath === path) {
      if (this.#preparing) await this.#preparing.catch(() => undefined)
      if (this.#worker) await this.#request({ kind: 'unload', path })
      this.#validated = null
      await this.#settings.update({ speech: { modelId: null, modelPath: null, enabled: false } })
      this.#model = null
    }
    if (voiceModel(modelId)) await rm(path, { recursive: true })
    else await rm(path)
    await rm(`${path}.partial`, { force: true })
    this.#models = null
    this.#publishStatus()
    return { removed: true }
  }

  async transcribe(
    pcm: Float32Array,
    language?: string,
    listening?: string,
  ): Promise<{ text: string }> {
    if (!pcm.length || pcm.some((value) => !Number.isFinite(value) || Math.abs(value) > 1))
      throw new Error('Invalid recording.')
    await this.#init()
    if (this.#usesGroq() && this.groq)
      return withLocalFallback(
        () => this.groq!.transcribe(pcm, this.#settings.current.speech.groqModel, language),
        () => this.#transcribeLocal(pcm, language, listening),
        (message) =>
          this.#emit({ id: 'groq', phase: 'error', received: 0, total: 0, error: message }),
      )
    return this.#transcribeLocal(pcm, language, listening)
  }

  /**
   * Hears a recording while it is still running. It is an offer, not a request:
   * a busy, missing or failing model answers null, and {@link transcribe} is
   * always given the whole recording.
   */
  async listen({
    listening,
    from,
    pcm,
    shown = true,
  }: {
    listening: string
    from: number
    pcm: Float32Array
    shown?: boolean
  }): Promise<SpeechListening | null> {
    await this.#init()
    // Groq writes the text, so a head start here would load a model for nothing.
    if (!shown && this.#usesGroq()) return null
    if (!this.#settings.current.speech.enabled || this.#error || this.#preparing) return null
    const model = await this.#selected()
    if (!model?.installed) return null
    if (!this.#worker || this.#validated !== model.installed.path) {
      // The recording outlasts loading: later clips find the model ready.
      void this.#prepare(model).catch(() => undefined)
      return null
    }
    // An empty clip only asks for the model to be loaded.
    if (!pcm.length || this.#engine !== 'ready' || this.#pending.size > 0) return null
    try {
      return await this.#request<SpeechListening>({
        kind: 'listen',
        path: model.installed.path,
        pcm,
        listening,
        from,
        modelSize: model.size,
        formatText: this.#settings.current.speech.formatText,
      })
    } catch {
      return null
    }
  }

  async #transcribeLocal(
    pcm: Float32Array,
    language?: string,
    listening?: string,
  ): Promise<{ text: string }> {
    const asked = Date.now()
    if (this.#selecting) await this.#selecting.catch(() => undefined)
    const model = await this.#selected()
    if (
      (!this.#worker || (model?.installed && this.#validated !== model.installed.path)) &&
      model?.installed &&
      this.#settings.current.speech.enabled &&
      !this.#error
    )
      await this.#prepare(model)
    if (this.#preparing) await this.#preparing
    if (
      !this.#settings.current.speech.enabled ||
      !model?.installed ||
      this.#validated !== model.installed.path ||
      !this.#worker ||
      this.#engine !== 'ready' ||
      this.#error
    )
      throw new Error(this.#error ?? 'Set up speech to text in Settings.')
    const { formatText, spokenFormatting } = this.#settings.current.speech
    const ask = {
      kind: 'transcribe' as const,
      path: model.installed.path,
      pcm,
      language,
      listening,
      modelSize: model.size,
      formatText,
    }
    const result = await this.#retryCrash(() => this.#request(ask))
    if (!result.text.trim()) return { text: '' }
    if (listening) void this.#waits.add(model.id, Date.now() - asked)
    return {
      text: finalizeDictation(result.text, {
        formatText,
        spokenFormatting,
        language: language || result.language,
        words: result.words,
      }),
    }
  }

  /** Asks again when the engine went down with the graphics driver; the next one avoids it. */
  async #retryCrash<T>(ask: () => Promise<T>): Promise<T> {
    try {
      return await ask()
    } catch (error) {
      if (!(error instanceof EngineCrash) || this.#disposed) throw error
      return await ask()
    }
  }

  async #request<T = SpeechResult>(
    ask: Omit<SpeechRequest, 'id'> & { modelSize?: number },
  ): Promise<T> {
    const { modelSize, ...request } = ask
    let worker = await this.#getWorker()
    while (worker !== this.#worker || this.#workerState.get(worker)?.stopping)
      worker = await this.#getWorker()
    const id = ++this.#nextId
    clearTimeout(this.#idleExit)
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, {
        resolve: resolve as (result: unknown) => void,
        reject,
        worker,
        kind: request.kind,
        budget: speechRequestTimeout(request.kind, request.pcm?.length, modelSize),
      })
      this.#watchAcknowledgment(worker)
      try {
        worker.postMessage({ id, ...request })
      } catch {
        this.#stopWorker(worker, 'The speech engine could not receive the request. Please retry.')
      }
    })
  }

  #watchAcknowledgment(worker: UtilityProcess): void {
    const state = this.#workerState.get(worker)
    if (!state) return
    const pending = [...this.#pending.values()].filter((request) => request.worker === worker)
    // The worker posts started before model loading/inference. Queued work must
    // never spend this idle/bootstrap budget while another request is running.
    if (state.stopping || !pending.length || pending.some((request) => request.timeout)) {
      clearTimeout(state.acknowledgment)
      state.acknowledgment = undefined
      return
    }
    // Additional queued requests do not extend an already stalled dispatch.
    state.acknowledgment ??= setTimeout(() => {
      this.#stopWorker(worker, 'The speech engine did not start the request. Please retry.')
    }, WORKER_ACK_TIMEOUT_MS)
  }

  async #getWorker(): Promise<UtilityProcess> {
    if (this.#disposed) throw new Error('Speech service stopped.')
    if (this.#worker && !this.#workerState.get(this.#worker)?.stopping) return this.#worker
    this.#workerStarting ??= this.#spawnWorker().finally(() => {
      this.#workerStarting = null
    })
    return this.#workerStarting
  }

  async #spawnWorker(): Promise<UtilityProcess> {
    return this.#queueEngine(async () => {
      if (this.#worker && this.#workerState.get(this.#worker)?.stopping)
        await this.#stopWorkerAndWait(this.#worker)
      if (this.#verifiedForSpawnAt && Date.now() - this.#verifiedForSpawnAt < 60_000) {
        try {
          if (
            !this.#verifiedStamp ||
            !(await engineStampMatches(
              join(this.#root, 'engine', ENGINE_VERSION),
              this.#verifiedStamp,
            ))
          )
            this.#verifiedForSpawnAt = 0
        } catch (error) {
          throw this.#recordEngineError(error)
        }
      }
      if (!this.#verifiedForSpawnAt || Date.now() - this.#verifiedForSpawnAt >= 60_000) {
        await this.#inspectEngine(true)
      }
      if (this.#disposed) throw new Error('Speech service stopped.')
      if (!this.#worker) {
        if (!this.#library || this.#engine !== 'ready')
          throw new Error(this.#engineError ?? 'Download the speech engine in Settings.')
        const child = utilityProcess.fork(join(import.meta.dirname, 'speech-worker.js'), [], {
          serviceName: 'Speech to text',
          env: {
            ...process.env,
            TRANSCRIBE_LIBRARY: this.#library,
            ...(this.#cpuOnly ? { ARI_SPEECH_CPU: '1' } : {}),
          },
        })
        this.#worker = child
        this.#verifiedForSpawnAt = 0
        const state = {
          hasLoaded: false,
          knownCause: false,
          stopping: false,
          idleExit: false,
        }
        this.#workerState.set(child, state)
        child.on(
          'message',
          (message: { id: number; started?: boolean; result?: unknown; error?: string }) => {
            const pending = this.#pending.get(message.id)
            if (!pending || pending.worker !== child) return
            if (message.started) {
              if (pending.timeout) return
              if (!state.stopping) state.knownCause = false
              // A queued request gets its own budget only after inference dequeues it.
              pending.timeout = setTimeout(() => {
                this.#stopWorker(
                  child,
                  'Speech to text took too long. Try a smaller model or a shorter recording.',
                )
              }, pending.budget)
              this.#watchAcknowledgment(child)
              return
            }
            clearTimeout(pending.timeout)
            this.#pending.delete(message.id)
            if (message.error) {
              state.knownCause = true
              pending.reject(new Error(message.error))
            } else {
              if (pending.kind === 'load') state.hasLoaded = true
              pending.resolve(message.result ?? { text: '' })
            }
            this.#watchAcknowledgment(child)
            this.#scheduleIdleExit(child)
          },
        )
        child.on('exit', (code: number) => {
          clearTimeout(this.#workerState.get(child)?.acknowledgment)
          if (state.idleExit && this.#worker === child) {
            // Nothing was waiting and nothing failed; the next request respawns it.
            this.#worker = null
            return
          }
          // Ended by itself, and most likely by the graphics driver: the next one
          // does without. Should that end the same way, the reason was another.
          const crashed = code !== 0 && !state.stopping && !this.#cpuOnly
          if (crashed) this.#cpuOnly = true
          const message = speechWorkerExitError(
            process.platform,
            code,
            state.hasLoaded,
            state.knownCause,
          )
          if (this.#worker === child) {
            this.#worker = null
            this.#validated = null
            this.#publishStatus()
          }
          for (const [id, pending] of this.#pending) {
            if (pending.worker !== child) continue
            clearTimeout(pending.timeout)
            pending.reject(crashed ? new EngineCrash(message) : new Error(message))
            this.#pending.delete(id)
          }
        })
      }
      return this.#worker
    })
  }

  #scheduleIdleExit(worker: UtilityProcess): void {
    clearTimeout(this.#idleExit)
    this.#idleExit = setTimeout(() => {
      if (this.#worker !== worker || this.#disposed) return
      if ([...this.#pending.values()].some((request) => request.worker === worker)) return
      const state = this.#workerState.get(worker)
      if (!state || state.stopping) return
      state.idleExit = true
      state.stopping = true
      try {
        worker.kill()
      } catch {
        state.idleExit = false
        state.stopping = false
      }
    }, WORKER_IDLE_EXIT_MS)
    this.#idleExit.unref?.()
  }

  #stopWorker(worker: UtilityProcess, message = 'The speech engine stopped. Please retry.'): void {
    const state = this.#workerState.get(worker)
    if (state?.stopping) return
    if (state) {
      state.knownCause = true
      state.stopping = true
      clearTimeout(state.acknowledgment)
      state.acknowledgment = undefined
    }
    // kill/exit is not an acknowledgment guarantee. Settle our requests now,
    // and ignore late messages by removing their worker-scoped identities.
    for (const [id, pending] of this.#pending) {
      if (pending.worker !== worker) continue
      clearTimeout(pending.timeout)
      this.#pending.delete(id)
      pending.reject(new Error(message))
    }
    try {
      worker.kill()
    } catch {
      // A failed kill is not an exit. The stop waiter retains the identity and
      // reports its bounded failure without spawning another inference worker.
    }
  }

  async #stopWorkerAndWait(worker: UtilityProcess): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timeout)
        worker.removeListener('exit', finish)
        resolve()
      }
      const timeout = setTimeout(() => {
        worker.removeListener('exit', finish)
        // Keep the stopping identity rather than spawning a duplicate worker.
        reject(new Error('The speech engine did not stop. Please retry.'))
      }, 5000)
      worker.once('exit', finish)
      this.#stopWorker(worker)
    })
  }

  dispose(): void {
    this.#disposed = true
    clearTimeout(this.#idleExit)
    for (const { controller } of this.#downloads.values()) controller.abort(PAUSE)
    if (this.#worker) this.#stopWorker(this.#worker, 'Speech service stopped.')
  }
}
