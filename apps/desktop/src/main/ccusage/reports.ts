import { runInstall } from '@ari/providers/install'
import type { RpcResults } from '@ari/contracts/rpc'
import { createLogger } from '@ari/shared/logger'
import { readJson, Serial, writeAtomic } from '../marketplace/files'
import type { CcusageTool } from './tool'

const log = createLogger('desktop:ccusage')

type Result = RpcResults['usage.ccusage']
type Subcommand = 'daily' | 'monthly' | 'blocks'

/** A report this recent is shown without scanning the transcripts again. */
const FRESH_MS = 10 * 60_000
const SAVED_VERSION = 1
/** Used when Ari cannot get the native program: slower, but it follows the user's own npm setup. */
const NPX = ['npx', '--prefer-offline', '-y', 'ccusage@latest']

export interface CcusageReportsOptions {
  /** Where the last daily report is kept between app starts. */
  file: string
  tool: Pick<CcusageTool, 'ensure' | 'update' | 'discard'>
  run?: typeof runInstall
  now?: () => number
}

/** Usage reports from local transcripts: one scan at a time, and the last daily one on disk. */
export class CcusageReports {
  readonly #file: string
  readonly #tool: CcusageReportsOptions['tool']
  readonly #run: typeof runInstall
  readonly #now: () => number
  readonly #scans = new Serial()
  #last: Promise<Result | null> | null = null
  #refreshing: Promise<Result> | null = null

  constructor(options: CcusageReportsOptions) {
    this.#file = options.file
    this.#tool = options.tool
    this.#run = options.run ?? runInstall
    this.#now = options.now ?? Date.now
  }

  /** The last good daily report however old it is, or null. Never starts a scan. */
  saved(): Promise<Result | null> {
    this.#last ??= this.#readSaved()
    return this.#last
  }

  /** A current daily report: the last one while it is fresh, otherwise a new scan. */
  async daily(): Promise<Result> {
    const last = await this.saved()
    const age = this.#now() - (last?.at ?? 0)
    if (last !== null && age >= 0 && age < FRESH_MS) return last
    this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = null
    })
    return this.#refreshing
  }

  async scan(subcommand: Subcommand): Promise<Result> {
    return this.#scans.run(async () => {
      const binary = await this.#tool.ensure()
      if (binary !== null) {
        const result = await this.#exec([binary, subcommand, '--json'])
        if (result !== null) {
          void this.#tool.update()
          return result
        }
        await this.#tool.discard()
      }
      return (
        (await this.#exec([...NPX, subcommand, '--json'])) ??
        failure('Could not get the usage analyzer. Check your connection and try again.')
      )
    })
  }

  async #refresh(): Promise<Result> {
    const result = await this.scan('daily')
    if (!result.ok) return result
    if (!isDailyReport(result.output)) {
      log.warn('ccusage returned an unreadable report')
      return failure('ccusage returned data Ari could not read.')
    }
    this.#last = Promise.resolve(result)
    await writeAtomic(
      this.#file,
      JSON.stringify({ version: SAVED_VERSION, at: result.at, output: result.output }),
    ).catch((error: unknown) => log.warn('could not save the usage report', { error: String(error) }))
    return result
  }

  async #readSaved(): Promise<Result | null> {
    const saved = (await readJson(this.#file)) as {
      version?: unknown
      at?: unknown
      output?: unknown
    } | null
    if (
      saved?.version !== SAVED_VERSION ||
      typeof saved.at !== 'number' ||
      typeof saved.output !== 'string' ||
      !isDailyReport(saved.output)
    )
      return null
    return { ok: true, output: saved.output, error: null, at: saved.at }
  }

  /** Runs one command to its end; null when the program could not be started. */
  async #exec(argv: string[]): Promise<Result | null> {
    // A report covers everything up to when its scan began.
    const at = this.#now()
    const stdout: string[] = []
    let result: Result | null = null
    await this.#run(
      argv,
      (event) => {
        if (event.type === 'progress') {
          if (event.line.stream === 'stdout') stdout.push(event.line.text)
        } else if (event.type === 'failed') {
          log.warn('could not start ccusage', event.reason)
        } else if (event.type === 'exit') {
          if (event.code === 0) {
            result = { ok: true, output: stdout.join('\n'), error: null, at }
            return
          }
          log.warn('ccusage exited unsuccessfully', { code: event.code, timedOut: event.timedOut })
          result = failure(
            event.timedOut ? 'Loading usage timed out.' : 'Could not read local usage.',
          )
        }
      },
      {
        timeoutMs: 90_000,
        // The whole report is wanted; a cap near the pipe's chunk size would cut into its lines.
        outputTailBytes: 16 * 1024 * 1024,
        // ccusage announces its usage ping on stderr, which nobody sees here.
        env: { CCUSAGE_TELEMETRY_DISABLED: '1' },
      },
    ).done
    return result
  }
}

function failure(error: string): Result {
  return { ok: false, output: '', error, at: null }
}

/** Accepts what the window can show: a JSON object with daily rows, npx chatter around it or not. */
function isDailyReport(output: string): boolean {
  try {
    const report = JSON.parse(
      output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1),
    ) as { daily?: unknown } | null
    return Array.isArray(report?.daily)
  } catch {
    return false
  }
}
