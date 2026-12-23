import { createContext, useContext } from 'react'
import type { BotCardState } from '@ari/contracts/bots'
import type { PostPlatform } from '@ari/contracts/bot-cards'

// Apart from BotCard, which draws Markdown, so a bot's chat opens without waiting for that.
export type CardChange = Partial<Pick<BotCardState, 'status' | 'text' | 'checked' | 'choice'>>

/** A bot's card states and where its plain drafts are meant to go. */
export interface BotCards {
  get: (id: string) => BotCardState | undefined
  set: (id: string, change: CardChange) => void
  /** A bot that writes for one platform has its plain drafts read as posts there. */
  platform: PostPlatform | null
}

const BotCardsContext = createContext<BotCards | null>(null)
export const BotCardsProvider = BotCardsContext.Provider

/** Inside a bot's chat, the cards it handed over; elsewhere, null. */
export function useBotCards(): BotCards | null {
  return useContext(BotCardsContext)
}
