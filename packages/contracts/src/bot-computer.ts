import { z } from 'zod'
import { botIdSchema } from './bots'

/**
 * A bot's computer. By default it is the bot's own browser on this machine: a
 * tab of Ari's in-app browser with its own persistent partition, so the bot
 * keeps its sign-ins. Optionally, with the user's own cloud-sandbox account, a
 * bot may also use a cloud Linux desktop that Ari starts on demand and pauses
 * when it is idle, so the bot keeps its files and logins between uses.
 *
 * Only boat.dev is implemented; the provider is named everywhere so others can join.
 */
export const COMPUTER_PROVIDERS = ['boat'] as const
export const computerProviderSchema = z.enum(COMPUTER_PROVIDERS)
export type ComputerProvider = z.infer<typeof computerProviderSchema>

/** A cloud desktop with no use for this long is paused. */
export const BOT_COMPUTER_IDLE_PAUSE_MS = 10 * 60_000

/** The browser tab that is a bot's own browser. */
export function botBrowserTabId(botId: string): string {
  return `bot:${botId}`
}

/** The browser tab the user takes over a bot's cloud desktop in. */
export function botDesktopTabId(botId: string): string {
  return `computer:${botId}`
}

/** What the renderer may know about a provider account. The key is never returned. */
export interface ComputerProviderSettings {
  provider: ComputerProvider
  keySet: boolean
}

/** Per bot, in `<botsDir>/<botId>/computer.json`: whether it may use the cloud desktop. */
export const botComputerConfigSchema = z.object({
  cloud: z.boolean(),
})
export type BotComputerConfig = z.infer<typeof botComputerConfigSchema>

export const botComputerStatusSchema = z.enum(['off', 'starting', 'running', 'paused', 'error'])
export type BotComputerStatus = z.infer<typeof botComputerStatusSchema>

/** The cloud desktop as it is right now. */
export interface BotComputerView {
  status: BotComputerStatus
  sandboxId: string | null
  startedAt: number | null
  lastUsedAt: number | null
  error: string | null
}

/** The bot's own browser tab, when it has one. */
export interface BotLocalComputer {
  open: boolean
  url: string | null
  title: string | null
}

/** Everything the computer panel shows for one bot. */
export interface BotComputerState {
  botId: string
  config: BotComputerConfig
  provider: ComputerProviderSettings
  local: BotLocalComputer
  cloud: BotComputerView
}

export const computerSourceSchema = z.enum(['local', 'cloud'])
export type ComputerSource = z.infer<typeof computerSourceSchema>

export interface ComputerScreenshot {
  dataUrl: string
  at: number
}

// ───────── rpc ─────────

const bot = { botId: botIdSchema }

export const botComputerRpcParams = {
  'computers.settings.get': z.undefined().optional(),
  /** Stores the provider's API key encrypted on this machine; an empty string clears it. */
  'computers.settings.setKey': z.strictObject({
    provider: computerProviderSchema,
    key: z.string().trim().max(400),
  }),
  'bots.computer.get': z.strictObject(bot),
  'bots.computer.setCloud': z.strictObject({ ...bot, cloud: z.boolean() }),
  /** Starts the cloud desktop, or resumes a paused one. */
  'bots.computer.start': z.strictObject(bot),
  'bots.computer.pause': z.strictObject(bot),
  /** Deletes the cloud desktop and everything on it. */
  'bots.computer.stop': z.strictObject(bot),
  /** A preview; never starts or resumes anything. Null when there is nothing to show. */
  'bots.computer.screenshot': z.strictObject({ ...bot, source: computerSourceSchema }),
  /** Shows the computer in Ari's browser so the user can drive it, e.g. to sign in. */
  'bots.computer.takeOver': z.strictObject({ ...bot, source: computerSourceSchema }),
}

export interface BotComputerRpcResults {
  'computers.settings.get': ComputerProviderSettings[]
  'computers.settings.setKey': ComputerProviderSettings
  'bots.computer.get': BotComputerState
  'bots.computer.setCloud': BotComputerState
  'bots.computer.start': BotComputerState
  'bots.computer.pause': BotComputerState
  'bots.computer.stop': BotComputerState
  'bots.computer.screenshot': ComputerScreenshot | null
  'bots.computer.takeOver': { tabId: string }
}
