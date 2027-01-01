import { execFile, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
export const git = (cwd: string, ...args: string[]): Promise<string> =>
  run('git', [...IDENTITY, ...args], { cwd, windowsHide: true }).then(({ stdout }) => stdout.trim())

export interface GitServer {
  origin: string
  /** Clones asked for so far; each asks for its refs once. */
  clones: number
  /** While set, the objects are not sent until `release`. */
  hold: boolean
  release: () => void
  /** Sends half of the objects and drops the connection. */
  cut: boolean
  close: () => Promise<void>
}

/** A real Git server on loopback. Repositories under `private/` ask for a sign-in. */
export async function gitServer(root: string, names: readonly string[]): Promise<GitServer> {
  const work = join(root, 'work')
  await mkdir(work, { recursive: true })
  await git(work, 'init', '-b', 'main')
  await writeFile(join(work, 'README.md'), '# Sample\n')
  await writeFile(join(work, 'data.bin'), Buffer.alloc(300_000, 7))
  await git(work, 'add', '.')
  await git(work, 'commit', '-m', 'first')
  const served = join(root, 'served')
  for (const name of names) await git(root, 'clone', '--bare', work, join(served, name))
  let waiting: (() => void)[] = []
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname.startsWith('/private/')) {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' }).end()
      return
    }
    if (url.pathname.endsWith('/info/refs')) state.clones++
    const child = spawn('git', ['http-backend'], {
      windowsHide: true,
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: served,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method ?? 'GET',
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: String(request.headers['content-encoding'] ?? ''),
        GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      },
    })
    request.pipe(child.stdin)
    const chunks: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('close', () => {
      const all = Buffer.concat(chunks)
      const split = all.indexOf('\r\n\r\n')
      const headers = Object.fromEntries(
        all
          .subarray(0, split)
          .toString('utf8')
          .split('\r\n')
          .map((line) => line.split(/:\s*/, 2) as [string, string]),
      )
      const body = all.subarray(split + 4)
      const pack = url.pathname.endsWith('/git-upload-pack') && body.includes('PACK')
      const send = (): void => {
        response.writeHead(Number.parseInt(headers['Status'] ?? '200', 10), headers)
        if (pack && state.cut)
          response.write(body.subarray(0, body.length / 2), () => response.destroy())
        else response.end(body)
      }
      if (pack && state.hold) waiting.push(send)
      else send()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const state: GitServer = {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    clones: 0,
    hold: false,
    cut: false,
    release: () => {
      state.hold = false
      for (const send of waiting) send()
      waiting = []
    },
    close: async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
  return state
}
