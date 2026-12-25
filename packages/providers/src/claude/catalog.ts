import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk'
import type { CatalogEffort, CatalogSpeed, LiveCatalog } from '../catalogs'
import { withClaudeQuery } from './claude-driver'

const LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}
/**
 * Claude Code still flags Opus 4.8, but the API has refused its fast requests
 * since 2026-11-30 (https://code.claude.com/docs/en/fast-mode).
 */
const FAST_REMOVED = /^claude-opus-4-8\b/

/** Fast mode is paid from usage credits on a plan, and per token on an API key. */
function fastSpeed(subscription: boolean): CatalogSpeed {
  return {
    id: 'fast',
    label: 'Fast',
    description: subscription
      ? 'Up to 2.5x, billed to usage credits'
      : 'Up to 2.5x, at a higher token price',
  }
}

export function claudeCatalog(models: ModelInfo[], subscription = true): LiveCatalog {
  const rows = models.map((model) => ({
    id: model.value,
    label: model.displayName,
    description: model.description,
    ...(model.resolvedModel && model.resolvedModel !== model.value
      ? { aliases: [model.resolvedModel] }
      : {}),
    efforts: (
      model.supportedEffortLevels ??
      (model.supportsEffort ? ['low', 'medium', 'high', 'xhigh', 'max'] : [])
    ).map((id): CatalogEffort => ({ id, label: LABELS[id] ?? id })),
    effortsSource: 'agent' as const,
    ...(model.supportsFastMode && !FAST_REMOVED.test(model.resolvedModel ?? model.value)
      ? { speeds: [fastSpeed(subscription)] }
      : {}),
  }))
  const defaultModel = models.find((model) => model.value === 'default')
  return {
    models: rows,
    efforts: {
      currentId: null,
      options: [
        ...new Map(
          rows.flatMap((model) => model.efforts).map((effort) => [effort.id, effort]),
        ).values(),
      ],
    },
    modes: {
      currentId: 'default',
      options: [
        { id: 'default', label: 'Ask', ariMode: 'ask' },
        { id: 'acceptEdits', label: 'Allow edits', ariMode: 'allow-edits' },
        { id: 'bypassPermissions', label: 'Full access', ariMode: 'full' },
        { id: 'plan', label: 'Plan', ariMode: 'ask' },
      ],
    },
    defaultModelId: defaultModel?.resolvedModel ?? null,
  }
}

export function probeClaudeCatalog(
  binaryPath: string,
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<LiveCatalog> {
  return withClaudeQuery(binaryPath, cwd, env, async (runtime) => {
    const { models, account } = await runtime.initializationResult()
    return claudeCatalog(models, account?.subscriptionType !== undefined)
  })
}
