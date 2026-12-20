/**
 * The team server this computer hosts, in its own utility process so a fault
 * in it cannot stall Ari's main process. Main sends `start` and `stop`; this
 * answers `ready` or `failed`.
 */
import { startHostedCoworkServer, type HostedCoworkServer } from '@ari/cowork-server/host'
import type { CoworkHostToMain, CoworkHostToWorker } from './cowork-host-protocol'

let hosted: HostedCoworkServer | null = null

function send(message: CoworkHostToMain): void {
  process.parentPort?.postMessage(message)
}

process.parentPort?.on('message', (event: { data: CoworkHostToWorker }) => {
  const message = event.data
  if (message.type === 'start') {
    if (hosted) return
    startHostedCoworkServer({ dataDir: message.dataDir, ports: message.ports })
      .then((server) => {
        hosted = server
        send({
          type: 'ready',
          port: server.port,
          serverId: server.serverId,
          signupToken: server.signupToken,
        })
      })
      .catch((error: unknown) => {
        send({ type: 'failed', error: error instanceof Error ? error.message : String(error) })
        process.exit(1)
      })
    return
  }
  if (message.type === 'stop') {
    const closing = hosted?.close() ?? Promise.resolve()
    hosted = null
    void closing.finally(() => process.exit(0))
  }
})
