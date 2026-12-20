// Builds, then runs the server with a local data folder: `pnpm --filter @ari/cowork-server dev`.
import { spawn } from 'node:child_process'

await import('./build.mjs')
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/main.js'], {
  stdio: 'inherit',
  env: { ...process.env, ARI_COWORK_DATA: process.env.ARI_COWORK_DATA ?? '.data' },
})
child.on('exit', (code) => process.exit(code ?? 0))
