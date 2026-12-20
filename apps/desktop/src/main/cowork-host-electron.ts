import { join } from 'node:path'
import { utilityProcess } from 'electron'
import type { CoworkHostView } from '@ari/contracts/cowork'
import type { SecretBox } from '@ari/ari-core/endpoints'
import { createLogger } from '@ari/shared/logger'
import { CoworkHost, type CoworkHostWorker } from './cowork-host'
import type { CoworkHostToMain } from './cowork-host-protocol'
import { CoworkTunnel, ensureCloudflared } from './cowork-tunnel'
import type { CoworkService } from './cowork'

const log = createLogger('desktop:cowork-host')

/** The hosted team server wired to Electron: a utility process and data under userData. */
export function createCoworkHost(options: {
  userData: string
  secrets: () => SecretBox | null
  service: Pick<CoworkService, 'create' | 'hostRoute'>
  onChange: (view: CoworkHostView) => void
}): CoworkHost {
  const dir = join(options.userData, 'cowork-host')
  return new CoworkHost({
    dir,
    secrets: options.secrets,
    service: options.service,
    onChange: options.onChange,
    fork: (): CoworkHostWorker => {
      const child = utilityProcess.fork(join(import.meta.dirname, 'cowork-host.js'), [], {
        serviceName: 'Ari team server',
        stdio: 'pipe',
      })
      const forward = (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split(/\r?\n/))
          if (line.trim()) log.info(line.trim())
      }
      child.stdout?.on('data', forward)
      child.stderr?.on('data', forward)
      return {
        postMessage: (message) => child.postMessage(message),
        on: (_event, listener: (message: CoworkHostToMain) => void) =>
          child.on('message', listener),
        once: (_event, listener: (code: number) => void) => child.once('exit', listener),
        kill: () => child.kill(),
      }
    },
    tunnel: (changed) =>
      new CoworkTunnel({
        binary: () => ensureCloudflared({ dir: join(dir, 'cloudflared') }),
        home: join(dir, 'cloudflared', 'home'),
        onChange: changed,
      }),
  })
}
