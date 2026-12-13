import type { MarketplaceEntry } from '@ari/contracts/bots'
import { BLUEPRINT_ENTRIES } from './catalog-blueprints'
import { CONNECTOR_ENTRIES } from './catalog-connectors'
import { PLAYBOOK_ENTRIES } from './catalog-playbooks'
import { SKILL_ENTRIES } from './catalog-skills'

/** The marketplace as it ships: nothing is fetched to list it. */
export const CATALOG: readonly MarketplaceEntry[] = [
  ...CONNECTOR_ENTRIES,
  ...PLAYBOOK_ENTRIES,
  ...SKILL_ENTRIES,
  ...BLUEPRINT_ENTRIES,
]

export function catalogEntry(slug: string): MarketplaceEntry | null {
  return CATALOG.find((entry) => entry.slug === slug) ?? null
}
