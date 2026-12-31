import type { ChildWorkState } from './agent-control'
import { isBotProjectId, isBotSession } from './bots'

/**
 * Aria runs sessions in the user's projects, with leads available on request.
 * Its own sessions use a built-in home under Ari's data directory;
 * membership of that home identifies Aria independently of its UI.
 *
 * In code it goes by its code name, Helm (`isHelmSession`, `HELM_PROJECT_ID`),
 * so a search for it never wades through the renderer's `aria-*` attributes.
 */
export const HELM_PROJECT_ID = 'helm'
export const HELM_NAME = 'Aria'
export const HELM_MAX_PROJECTS = 15
export const HELM_DESCRIPTION_CHARS = 100
export const HELM_RECENT_SESSIONS = 3
export const HELM_SESSION_TITLE_CHARS = 80
export const HELM_ERROR_MESSAGE_CHARS = 300

/** Compact routing clues gathered by the desktop, without reading folders during a turn. */
export interface HelmProjectContext {
  description?: string | null
  repository?: string | null
  recentSessionTitles?: readonly string[]
  open?: boolean
  lastOpenedAt?: number
  lastViewed?: boolean
}

export function isHelmSession(session: { projectId: string } | null | undefined): boolean {
  return session?.projectId === HELM_PROJECT_ID
}

/**
 * The name a session goes by. Aria's chat is always Aria: earlier versions named
 * it after its first prompt, and a title saved then is kept but never shown.
 */
export function sessionName(session: { projectId: string; title: string }): string {
  return isHelmSession(session) ? HELM_NAME : session.title
}

/**
 * Aria and every bot work the same way: from a home of their own they start
 * and follow sessions in the user's projects, and hear back when those finish.
 */
export function isCoordinatorSession(
  session: { projectId: string } | null | undefined,
): boolean {
  return isHelmSession(session) || isBotSession(session)
}

/** Only coordinators (Aria, bots) create top-level project sessions with a session creator. */
export function isHelmProjectSession(
  session:
    | {
        projectId: string
        parentSessionId?: string | null
        lead?: boolean
        createdBy?: { kind: string } | null
      }
    | null
    | undefined,
): boolean {
  return Boolean(
    session &&
    !isCoordinatorSession(session) &&
    !session.parentSessionId &&
    session.createdBy?.kind === 'session',
  )
}

/** Project leads survive the Aria chat that created them. */
export function isHelmProjectLead(session: Parameters<typeof isHelmProjectSession>[0]): boolean {
  return isHelmProjectSession(session) && session?.lead === true
}

/**
 * These coordinators can carry their conversation to a different provider. A
 * bot's or a Chief's brain can be changed at any time, so a bot's chats and a
 * project's own lead sessions qualify too.
 */
export function canSwitchProvider(session: Parameters<typeof isHelmProjectSession>[0]): boolean {
  return (
    isCoordinatorSession(session) ||
    isHelmProjectSession(session) ||
    (session?.lead === true && !session.parentSessionId)
  )
}

/** True for the homes Ari owns: Aria's and each bot's. Never a folder the user added. */
export function isHiddenProjectId(projectId: string | null | undefined): boolean {
  return projectId === HELM_PROJECT_ID || isBotProjectId(projectId)
}

/**
 * Aria and the bots have their own entry points, outside the project's
 * navigation surfaces. Every list of projects or sessions a person browses
 * goes through these two filters.
 */
export function visibleProjects<T extends { id: string }>(projects: readonly T[]): T[] {
  return projects.filter((project) => !isHiddenProjectId(project.id))
}

export function visibleSessions<T extends { projectId: string }>(sessions: readonly T[]): T[] {
  return sessions.filter((session) => !isHiddenProjectId(session.projectId))
}

/** One session as Aria's `sessions find` reports it. */
export interface HelmSessionRow {
  sessionId: string
  title: string
  projectId: string
  projectName: string | null
  parentSessionId: string | null
  driverKind: string
  modelId: string | null
  state: 'working' | 'queued' | 'needs_user' | 'needs_agent' | 'idle'
  workState?: ChildWorkState
  lastSeq?: number
  questionOwnerSessionId?: string | null
  pendingInputs?: { inputId: string; prompt: string; choicesJson: string | null }[]
  pendingApprovals?: { approvalId: string; toolName: string; summaryJson: string }[]
  /** Latest settled turn; null during newer or delegated work, or before any turn. */
  latestTurn: {
    turnId: string
    stopReason: 'completed' | 'interrupted' | 'error'
    settledAt: number
    /** Whitespace-collapsed provider failure, bounded by HELM_ERROR_MESSAGE_CHARS. */
    errorMessage: string | null
  } | null
  /** Started by Aria, so its reports come back to Aria. */
  startedByAria: boolean
  updatedAt: number
  /** The current turn's last assistant text, or the latest settled turn's; null while queued. */
  preview: string | null
}
