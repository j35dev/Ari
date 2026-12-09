import type { MarketplaceEntry } from '@ari/contracts/bots'
import { CONNECTOR_ENTRIES } from './catalog-connectors'
import { SKILL_ENTRIES } from './catalog-skills'

/** The marketplace as it ships: nothing is fetched to list it. */
export const CATALOG: readonly MarketplaceEntry[] = [...CONNECTOR_ENTRIES, ...SKILL_ENTRIES]

export function catalogEntry(slug: string): MarketplaceEntry | null {
  return CATALOG.find((entry) => entry.slug === slug) ?? null
}
