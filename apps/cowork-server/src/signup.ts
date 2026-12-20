import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Where a generated signup token is kept, next to the database. */
export const SIGNUP_TOKEN_FILE = 'signup-token'

export interface Signup {
  /** Needed to create a team; null only when the owner chose open signup. */
  token: string | null
  /** Made on this start, so the caller shows it once. */
  generated: boolean
  /** The file holding the token, when it lives in the data folder. */
  file: string | null
}

/**
 * Who may create teams. Secure by default: without an explicit token, a random
 * one is made on first start and kept in the data folder, so only whoever runs
 * the server can create teams. Open signup is an explicit choice.
 */
export function resolveSignup(
  dataDir: string,
  env: { token?: string | undefined; open?: string | undefined },
): Signup {
  const token = env.token?.trim()
  if (token) return { token, generated: false, file: null }
  if (env.open === '1') return { token: null, generated: false, file: null }
  const file = join(dataDir, SIGNUP_TOKEN_FILE)
  try {
    const saved = readFileSync(file, 'utf8').trim()
    if (saved) return { token: saved, generated: false, file }
  } catch {
    // First start.
  }
  mkdirSync(dataDir, { recursive: true })
  const made = randomBytes(24).toString('base64url')
  writeFileSync(file, `${made}\n`, { mode: 0o600 })
  return { token: made, generated: true, file }
}
