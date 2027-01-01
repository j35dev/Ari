import { z } from 'zod'
import { driverKindSchema, permissionModeSchema } from './common'

export const projectAgentSchema = z.object({
  driverKind: driverKindSchema,
  modelId: z.string().min(1).nullable(),
  effort: z.string().min(1).nullable(),
  /** Absent on agents saved before speeds; null is the provider's standard speed. */
  speed: z.string().min(1).nullable().optional(),
  permissionMode: permissionModeSchema,
})
export type ProjectAgent = z.infer<typeof projectAgentSchema>

export interface EffortSelection {
  resolved: string | null
  source:
    'explicit' | 'project' | 'inherited' | 'lead' | 'task' | 'provider-default' | 'unsupported'
  reason: string
  supported: string[]
}

export interface ResolvedProjectAgent extends ProjectAgent {
  source: 'arguments' | 'project' | 'lead'
  effortSelection?: EffortSelection
}

/** Recovery identity for the existing project-creation operation receipt. */
export const projectCreationProgressSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(120)
      .refine((name) => !/\p{Cc}/u.test(name)),
    /** Exact chosen filesystem path; never truncated into another identity. */
    path: z.string().min(1).max(32_767),
    created: z.boolean(),
    /** Git and registration phases identify the next action, which may have begun. */
    phase: z.enum([
      'folder_ready',
      'repository_check',
      'git_init',
      'initial_commit',
      'registering',
      'registered',
    ]),
    projectId: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine((progress) => (progress.phase === 'registered') === (progress.projectId !== undefined))
export type ProjectCreationProgress = z.infer<typeof projectCreationProgressSchema>

export const projectCreationFailureDetailsSchema = z
  .object({
    projectCreation: projectCreationProgressSchema,
    failureCode: z.enum([
      'project_git_failed',
      'project_registration_failed',
      'project_progress_failed',
    ]),
  })
  .strict()
export type ProjectCreationFailureDetails = z.infer<typeof projectCreationFailureDetailsSchema>

/**
 * Whether the project's folder still resolves on disk. Derived at read time
 * (never persisted) so a moved or unmounted folder degrades instead of
 * disappearing.
 */
export const projectStatusSchema = z.enum(['ok', 'missing'])
export type ProjectStatus = z.infer<typeof projectStatusSchema>

/** A registered workspace folder Ari can open sessions against. */
export const projectSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  /** Canonicalized (realpath'd where resolvable) absolute folder path. */
  path: z.string().min(1),
  /** Accent color chip index for sidebar rendering. */
  colorIndex: z.number().int().min(0).max(7).default(0),
  createdAt: z.number().int().nonnegative(),
  /** Last time the project was opened in the sidebar; 0 when never opened. */
  lastOpenedAt: z.number().int().nonnegative().default(0),
  /** True while the project occupies a sidebar group; false = known but closed. */
  open: z.boolean().default(false),
  defaultAgent: projectAgentSchema.nullable().optional(),
  /** Typed by the user; runs in a terminal when a session gets its own worktree. */
  setupCommand: z.string().trim().min(1).max(2000).optional(),
})
export type StoredProject = z.infer<typeof projectSchema>

/** A leading emoji is the project's icon; the rest is what people read. */
export interface ProjectLabel {
  emoji: string | null
  label: string
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * True when one grapheme is drawn as an emoji: a flag, a keycap, a joined or
 * skin-toned sequence, or a symbol asked for in its emoji form. A plain digit,
 * © or ✓ is text and stays in the name.
 */
function isEmojiGrapheme(grapheme: string): boolean {
  if (/^\p{Regional_Indicator}/u.test(grapheme))
    return /^\p{Regional_Indicator}{2}$/u.test(grapheme)
  if (grapheme.includes('\ufe0e')) return false
  if (/^[0-9#*]\ufe0f?\u20e3$/u.test(grapheme)) return true
  return (
    /\p{Emoji_Presentation}/u.test(grapheme) ||
    (/\p{Extended_Pictographic}/u.test(grapheme) && grapheme.includes('\ufe0f'))
  )
}

/**
 * Splits a project's name into its icon and its label. A name that is nothing
 * but an emoji keeps it as the label, so the label is never empty.
 */
export function projectLabel(name: string): ProjectLabel {
  const text = name.trim()
  const first = graphemes.segment(text).containing(0)?.segment
  if (!first || !isEmojiGrapheme(first)) return { emoji: null, label: text }
  const label = text.slice(first.length).trim()
  return label ? { emoji: first, label } : { emoji: null, label: text }
}

/** Typed as a folder (`~/work/x`, `/srv/x`, `C:\x`), so it is no project name. */
export function startsLikePath(name: string): boolean {
  return /^(?:~?[\\/]|\.{1,2}[\\/]|[a-z]:[\\/])/i.test(projectLabel(name).label)
}

/** The stricter rule for a project on another machine, which picks the folder itself. */
export function hasPathCharacters(name: string): boolean {
  return /^~|[\\/]/.test(projectLabel(name).label)
}

/** The name to store for an icon and a label, the inverse of `projectLabel`. */
export function projectNameWith(emoji: string | null, label: string): string {
  return [emoji, label.trim()].filter(Boolean).join(' ')
}

/** A project as handed to the renderer: stored fields plus live disk status. */
export const projectViewSchema = projectSchema.extend({
  status: projectStatusSchema,
})
export type Project = z.infer<typeof projectViewSchema>

/** Where a new project's folder would go. */
export interface ProjectPlace {
  parent: string
  path: string
  /** The folder's own name, with a number when the plain one is in use. */
  folder: string
  /** The name that was in use, or null when the folder gets its plain name. */
  taken: string | null
}

/** Metadata-only suggestion; a folder becomes trusted only after the user opens it. */
export const discoveredProjectSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  sources: z.array(z.enum(['claude', 'codex'])),
  lastUsedAt: z.number().nonnegative().nullable(),
  /** The checked-out branch when the folder is a Git repository. */
  branch: z.string().nullable().optional(),
})
export type DiscoveredProject = z.infer<typeof discoveredProjectSchema>

/** Partial discoveries remain useful when a history exceeds the scan budget. */
export interface ProjectDiscovery {
  projects: DiscoveredProject[]
  truncated: boolean
  warnings: string[]
}

/** Only workspace fields are retained from native agent records. */
export const agentWorkspaceRecordSchema = z.object({
  type: z.string().optional(),
  cwd: z.string().trim().max(4096).optional(),
  payload: z
    .object({ cwd: z.string().trim().max(4096).optional(), source: z.unknown().optional() })
    .optional(),
})

/** Claude's known folders, without retaining account or credential fields. */
export const claudeProjectPathsSchema = z.object({ projects: z.record(z.string(), z.unknown()) })
