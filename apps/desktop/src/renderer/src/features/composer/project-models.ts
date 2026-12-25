import { driverKindSchema } from '@ari/contracts/common'
import type { ProjectAgent } from '@ari/contracts/project'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { resolveOfferedModel } from '@ari/providers/catalogs'
import { z } from 'zod'

const preferenceSchema = z.object({
  driverKind: driverKindSchema,
  usedAt: z.number(),
  models: z.partialRecord(
    driverKindSchema,
    z.object({
      modelId: z.string().nullable(),
      effort: z.string().nullable(),
      speed: z.string().nullable().optional(),
      usedAt: z.number(),
    }),
  ),
})

export type ProjectModelProvider = RemoteModelCatalog['providers'][number]
export type ProjectModelPick = Pick<ProjectAgent, 'driverKind' | 'modelId' | 'effort' | 'speed'>

const keyFor = (projectId: string) => `ari.composer.project-models:${projectId}`

export function readProjectModels(projectId: string): z.infer<typeof preferenceSchema> | null {
  try {
    const raw = localStorage.getItem(keyFor(projectId))
    return raw === null ? null : preferenceSchema.parse(JSON.parse(raw))
  } catch {
    return null
  }
}

export function readyProjectProvider(row: ProjectModelProvider): boolean {
  return row.available !== false && row.installed !== false && row.authStatus !== 'unauthenticated'
}

export function projectModelOffered(
  provider: ProjectModelProvider,
  modelId: string,
): string | null {
  // Endpoint handles are scoped to a configured endpoint. Match those IDs
  // and aliases literally, including punctuation in an endpoint's model ID.
  if (provider.driverKind === 'ari-core')
    return (
      provider.models.find((model) => model.id === modelId || model.aliases?.includes(modelId))
        ?.id ?? null
    )
  return resolveOfferedModel(modelId, provider.models)
}

export function projectProviderDefault(provider: ProjectModelProvider): string | null {
  return (
    (provider.defaultModelId && projectModelOffered(provider, provider.defaultModelId)) ||
    provider.models.find((model) => model.id === 'default')?.id ||
    (provider.driverKind === 'ari-core' ? (provider.models[0]?.id ?? null) : null)
  )
}

export function rememberProjectModel(
  projectId: string,
  pick: ProjectModelPick,
  provider: ProjectModelProvider | undefined,
  explicit: boolean,
  usedAt = Date.now(),
): void {
  const preference = readProjectModels(projectId)
  const models = preference?.models ?? {}
  const previous = models[pick.driverKind]
  const modelId = pick.modelId ?? (provider ? projectProviderDefault(provider) : null)
  // A send using a fallback on this host should keep the previous choice
  // available for hosts that still offer it.
  if (
    (previous === undefined || usedAt >= previous.usedAt) &&
    (explicit ||
      !previous?.modelId ||
      previous.modelId === modelId ||
      (modelId !== null && provider && projectModelOffered(provider, previous.modelId)))
  ) {
    models[pick.driverKind] = {
      modelId,
      effort: pick.effort,
      ...(pick.speed ? { speed: pick.speed } : {}),
      usedAt,
    }
  }
  // A receipt can arrive after newer sends from other chats or machines.
  const latest =
    preference && preference.usedAt > usedAt ? preference : { driverKind: pick.driverKind, usedAt }
  try {
    localStorage.setItem(keyFor(projectId), JSON.stringify({ ...latest, models }))
  } catch {
    // Preference storage is best effort and must never affect sending.
  }
}
