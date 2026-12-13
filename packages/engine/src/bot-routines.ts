import {
  BOT_ROUTINE_MAX_FAILURES,
  BOT_ROUTINE_MAX_PER_BOT,
  BOT_RUN_HISTORY,
  botRoutineInputSchema,
  botRoutineSchema,
  botRunSchema,
  botScheduleSchema,
  type BotRoutine,
  type BotRoutineInput,
  type BotRun,
  type BotSchedule,
} from '@ari/contracts/bots'
import { JsonListFile, shortId } from './bots'

// ───────── schedule maths ─────────

/**
 * The first fire strictly after `after`, or null when the schedule has none
 * left. `anchor` is the routine's previous fire time: an `every` routine keeps
 * its phase from it, so a late sweep does not drift the whole series.
 *
 * `daily` is local time. The Date constructor does the calendar work, so a
 * daylight-saving change moves the fire with the wall clock rather than
 * keeping a fixed number of hours.
 */
export function nextFireAt(
  schedule: BotSchedule,
  after: number,
  anchor: number | null = null,
): number | null {
  switch (schedule.kind) {
    case 'after':
      return null
    case 'once':
      return schedule.at > after ? schedule.at : null
    case 'every': {
      if (anchor === null || anchor > after) return anchor ?? after + schedule.everyMs
      const missed = Math.floor((after - anchor) / schedule.everyMs) + 1
      return anchor + missed * schedule.everyMs
    }
    case 'daily': {
      const [hours, minutes] = schedule.time.split(':').map(Number) as [number, number]
      const from = new Date(after)
      // Eight candidates cover a full week plus today's slot having passed.
      for (let offset = 0; offset <= 7; offset++) {
        const candidate = new Date(
          from.getFullYear(),
          from.getMonth(),
          from.getDate() + offset,
          hours,
          minutes,
          0,
          0,
        )
        if (candidate.getTime() <= after) continue
        if (schedule.days.length > 0 && !schedule.days.includes(candidate.getDay())) continue
        return candidate.getTime()
      }
      return null
    }
  }
}

/** When a routine made or switched on at `now` first fires. A past `once` fires right away; `after` waits for its upstream bot. */
export function firstFireAt(schedule: BotSchedule, now: number): number | null {
  if (schedule.kind === 'after') return null
  if (schedule.kind === 'once') return schedule.at
  return nextFireAt(schedule, now)
}

export function isDue(routine: BotRoutine, now: number): boolean {
  return routine.enabled && routine.nextAt !== null && routine.nextAt <= now
}

/**
 * The routine after one fire at `now`. However many windows passed while Ari
 * was closed, this is the single fire for all of them: the next one is the
 * first slot after `now`, so a wake never produces a burst. A `once` routine
 * switches itself off.
 */
export function rearm(routine: BotRoutine, now: number): BotRoutine {
  if (routine.schedule.kind === 'after') return routine
  if (routine.schedule.kind === 'once') return { ...routine, enabled: false, nextAt: null }
  return { ...routine, nextAt: nextFireAt(routine.schedule, now, routine.nextAt) }
}

/**
 * The routine after a run ended. A run of failures switches it off with the
 * reason, instead of spending the user's allowance on something broken.
 */
export function afterOutcome(
  routine: BotRoutine,
  outcome: 'completed' | 'failed',
  detail: string | null = null,
): BotRoutine {
  if (outcome === 'completed') return { ...routine, consecutiveFailures: 0 }
  const consecutiveFailures = routine.consecutiveFailures + 1
  if (consecutiveFailures < BOT_ROUTINE_MAX_FAILURES) return { ...routine, consecutiveFailures }
  const reason = `Switched off after ${String(BOT_ROUTINE_MAX_FAILURES)} failed runs in a row${detail ? `: ${detail}` : '.'}`
  return {
    ...routine,
    consecutiveFailures,
    enabled: false,
    nextAt: null,
    disabledReason: oneLine(reason, 200),
  }
}

/** Soonest fire among enabled routines, for the roster. */
export function soonestFire(routines: readonly BotRoutine[]): number | null {
  let soonest: number | null = null
  for (const routine of routines)
    if (
      routine.enabled &&
      routine.nextAt !== null &&
      (soonest === null || routine.nextAt < soonest)
    )
      soonest = routine.nextAt
  return soonest
}

export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

// ───────── the prompt a routine sends ─────────

/** A bot ends a quiet run with exactly this when there is nothing new to tell the user. */
export const QUIET_MARKER = '[quiet]'

/** True when a reply is only the quiet marker, give or take whitespace and case. */
export function isQuietReply(text: string | null | undefined): boolean {
  return (text ?? '').trim().toLowerCase() === QUIET_MARKER
}

/**
 * What a routine run puts in the bot's chat. The header says where the message
 * came from, since the bot must not mistake a timer for the user talking.
 */
export function routinePrompt(routine: Pick<BotRoutine, 'name' | 'prompt' | 'quiet'>): string {
  const quiet = routine.quiet
    ? ` This is a quiet routine: if there is nothing new worth telling the user, reply with exactly ${QUIET_MARKER} and nothing else, and they will not be notified.`
    : ''
  return `[Routine "${routine.name}": Ari sent this on its schedule; the user did not type it and may not be at the computer. Do what it asks, then report briefly.${quiet}]\n\n${routine.prompt}`
}

/**
 * What a chained (`after`) routine puts in the downstream bot's chat, carrying
 * the upstream bot's finished output as context.
 */
export function chainRoutinePrompt(
  routine: Pick<BotRoutine, 'name' | 'prompt' | 'quiet'>,
  upstream: { botName: string; routineName: string; output: string },
): string {
  const quiet = routine.quiet
    ? ` This is a quiet routine: if there is nothing new worth telling the user, reply with exactly ${QUIET_MARKER} and nothing else, and they will not be notified.`
    : ''
  const snippet = upstream.output.trim().slice(0, 6000)
  return `[Routine "${routine.name}": triggered automatically because ${upstream.botName} finished "${upstream.routineName}". The user did not type this.${quiet}]\n\nUpstream output from ${upstream.botName}:\n${snippet || '(no text output)'}\n\nYour task:\n${routine.prompt}`
}

// ───────── stores ─────────

/**
 * One bot's routines, in `routines.json`. The scheduler and both editors (the
 * user's profile page and the bot's own `ari bot routine`) go through here.
 */
export class BotRoutines {
  readonly #file: JsonListFile<BotRoutine>
  readonly #now: () => number

  constructor(
    path: string,
    readonly botId: string,
    now: () => number = Date.now,
  ) {
    this.#file = new JsonListFile(path, botRoutineSchema)
    this.#now = now
  }

  async list(): Promise<BotRoutine[]> {
    return (await this.#file.read()).filter((routine) => routine.botId === this.botId)
  }

  async get(routineId: string): Promise<BotRoutine | null> {
    return (await this.list()).find((routine) => routine.id === routineId) ?? null
  }

  async add(raw: BotRoutineInput): Promise<BotRoutine> {
    const input = botRoutineInputSchema.parse(raw)
    return this.#file.mutate((routines) => {
      if (routines.length >= BOT_ROUTINE_MAX_PER_BOT)
        throw new Error(`A bot keeps at most ${String(BOT_ROUTINE_MAX_PER_BOT)} routines.`)
      const now = this.#now()
      const enabled = input.enabled ?? true
      const routine = botRoutineSchema.parse({
        id: shortId(4),
        botId: this.botId,
        name: input.name,
        prompt: input.prompt,
        schedule: input.schedule,
        watch: input.watch ?? null,
        lastWatchHash: null,
        enabled,
        quiet: input.quiet ?? false,
        nextAt: enabled ? firstFireAt(input.schedule, now) : null,
        consecutiveFailures: 0,
        disabledReason: null,
        createdAt: now,
      })
      return { items: [...routines, routine], result: routine }
    })
  }

  /**
   * Edits a routine. Switching it on, or changing when it runs, works the next
   * fire out again and forgives earlier failures, so "resume" really resumes.
   */
  async update(routineId: string, raw: Partial<BotRoutineInput>): Promise<BotRoutine> {
    const patch = botRoutineInputSchema.partial().parse(raw)
    return this.#file.mutate((routines) => {
      const current = routines.find((routine) => routine.id === routineId)
      if (!current) throw new Error('That routine no longer exists.')
      const now = this.#now()
      const schedule = patch.schedule ? botScheduleSchema.parse(patch.schedule) : current.schedule
      const enabled = patch.enabled ?? current.enabled
      const rescheduled =
        patch.schedule !== undefined &&
        JSON.stringify(schedule) !== JSON.stringify(current.schedule)
      const switchedOn = enabled && !current.enabled
      const watchChanged =
        patch.watch !== undefined &&
        JSON.stringify(patch.watch) !== JSON.stringify(current.watch ?? null)
      const next = botRoutineSchema.parse({
        ...current,
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
        ...(patch.quiet === undefined ? {} : { quiet: patch.quiet }),
        ...(patch.watch === undefined ? {} : { watch: patch.watch }),
        ...(watchChanged ? { lastWatchHash: null } : {}),
        schedule,
        enabled,
        nextAt: !enabled
          ? null
          : rescheduled || switchedOn || current.nextAt === null
            ? firstFireAt(schedule, now)
            : current.nextAt,
        ...(switchedOn || rescheduled ? { consecutiveFailures: 0, disabledReason: null } : {}),
        // A person pausing it is not Ari switching it off.
        ...(!enabled && patch.enabled === false ? { disabledReason: null } : {}),
      })
      return {
        items: routines.map((routine) => (routine.id === routineId ? next : routine)),
        result: next,
      }
    })
  }

  /** Scheduler bookkeeping: stores a routine exactly as given. */
  async put(next: BotRoutine): Promise<BotRoutine | null> {
    return this.#file.mutate((routines) => {
      if (!routines.some((routine) => routine.id === next.id))
        return { items: routines, result: null }
      const parsed = botRoutineSchema.parse(next)
      return {
        items: routines.map((routine) => (routine.id === next.id ? parsed : routine)),
        result: parsed,
      }
    })
  }

  /** Applies `change` to the stored copy, so two bookkeeping steps never lose each other. */
  async change(
    routineId: string,
    change: (routine: BotRoutine) => BotRoutine,
  ): Promise<BotRoutine | null> {
    return this.#file.mutate((routines) => {
      const current = routines.find((routine) => routine.id === routineId)
      if (!current) return { items: routines, result: null }
      const next = botRoutineSchema.parse(change(current))
      return {
        items: routines.map((routine) => (routine.id === routineId ? next : routine)),
        result: next,
      }
    })
  }

  async remove(routineId: string): Promise<boolean> {
    return this.#file.mutate((routines) => {
      const items = routines.filter((routine) => routine.id !== routineId)
      return { items, result: items.length !== routines.length }
    })
  }
}

/** One bot's run history, in `runs.json`, newest first and capped. */
export class BotRuns {
  readonly #file: JsonListFile<BotRun>

  constructor(path: string) {
    this.#file = new JsonListFile(path, botRunSchema)
  }

  list(): Promise<BotRun[]> {
    return this.#file.read()
  }

  /** Adds a run, or replaces the one with the same id when it moves on. */
  async record(run: BotRun): Promise<BotRun> {
    const parsed = botRunSchema.parse({
      ...run,
      detail: run.detail === null ? null : oneLine(run.detail, 300),
    })
    return this.#file.mutate((runs) => {
      const known = runs.some((entry) => entry.id === parsed.id)
      const items = known
        ? runs.map((entry) => (entry.id === parsed.id ? parsed : entry))
        : [parsed, ...runs]
      return { items: items.slice(0, BOT_RUN_HISTORY), result: parsed }
    })
  }

  /**
   * Closes runs a previous process left as `running`: nothing is going to
   * finish them, and an open run would hold its routine's overlap guard.
   */
  async closeStale(now: number, detail = 'Ari closed before this run finished.'): Promise<number> {
    return this.#file.mutate((runs) => {
      let closed = 0
      const items = runs.map((run) => {
        if (run.outcome !== 'running') return run
        closed++
        return { ...run, outcome: 'failed' as const, endedAt: now, detail }
      })
      return { items, result: closed }
    })
  }
}

export function newRunId(): string {
  return shortId(5)
}

/** A short "took 42s" note for a finished run. */
export function durationNote(startedAt: number, endedAt: number): string {
  const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000))
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60)}s`
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`
}
