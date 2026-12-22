/** Every triage works in a folder of its own; the sidebar shows them as one project. */
export const TRIAGE_GROUP_KEY = 'ari:triage'
export const TRIAGE_GROUP_ID = `repository:${JSON.stringify(TRIAGE_GROUP_KEY)}`

/** Whether a project folder is one Ari made for a triage: the case itself, or its fix checkout. */
export function isTriagePath(path: string): boolean {
  return /[\\/]triage[\\/]workspaces[\\/]triage_[a-f0-9]{32}(?:[\\/]fix)?[\\/]?$/.test(path)
}
