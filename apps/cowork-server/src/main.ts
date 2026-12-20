import { join, resolve } from 'node:path'
import { createCoworkServer } from './server'
import { resolveSignup } from './signup'

/**
 * Ari team server. Configuration is environment only, so the same image runs
 * on a laptop, a VPS or a container host:
 *
 *   PORT                       port to listen on (default 7420)
 *   HOST                       address to bind (default 0.0.0.0)
 *   ARI_COWORK_DATA            directory for the SQLite file (default ./data)
 *   ARI_COWORK_SIGNUP_TOKEN    the token creating a team needs; made and saved
 *                              in the data folder on first start when unset
 *   ARI_COWORK_OPEN_SIGNUP     set to 1 to let anyone who reaches it create teams
 *   ARI_COWORK_GITHUB_CLIENT_ID  if set, people sign in with GitHub first
 *   ARI_COWORK_TEAM_STORAGE_MB  file space per team in megabytes (default 1024)
 *   ARI_COWORK_TRUST_PROXY     set to 1 behind a reverse proxy
 */
const port = Number(process.env.PORT ?? 7420)
const host = process.env.HOST ?? '0.0.0.0'
const dataDir = resolve(process.env.ARI_COWORK_DATA ?? 'data')
const signup = resolveSignup(dataDir, {
  token: process.env.ARI_COWORK_SIGNUP_TOKEN,
  open: process.env.ARI_COWORK_OPEN_SIGNUP,
})
const signupToken = signup.token
const githubClientId = process.env.ARI_COWORK_GITHUB_CLIENT_ID
const storageMb = Number(process.env.ARI_COWORK_TEAM_STORAGE_MB || NaN)

const server = createCoworkServer({
  database: join(dataDir, 'cowork.sqlite'),
  ...(signupToken ? { signupToken } : {}),
  ...(githubClientId ? { githubClientId } : {}),
  ...(storageMb >= 0 ? { teamStorage: storageMb * 1024 * 1024 } : {}),
  trustProxy: process.env.ARI_COWORK_TRUST_PROXY === '1',
})

server.http.listen(port, host, () => {
  console.log(`[cowork] Ari team server on http://${host}:${String(port)}`)
  console.log(`[cowork] data in ${dataDir}`)
  if (githubClientId) console.log('[cowork] people sign in with GitHub')
  if (!signupToken)
    console.log(
      '[cowork] open signup: anyone who can reach this server can create a team (ARI_COWORK_OPEN_SIGNUP=1)',
    )
  else if (signup.generated)
    // Shown once. It stays in the data folder for whoever runs the server.
    console.log(
      `[cowork] creating a team needs this signup token: ${signupToken}\n[cowork] it is saved in ${signup.file ?? ''}`,
    )
  else
    console.log(
      signup.file
        ? `[cowork] creating a team needs the signup token saved in ${signup.file}`
        : '[cowork] creating a team needs the signup token',
    )
})

let stopping = false
function stop(): void {
  if (stopping) return
  stopping = true
  console.log('[cowork] shutting down')
  void server.close().then(() => process.exit(0))
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
