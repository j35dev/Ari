/* global process, require, setInterval, SharedArrayBuffer, Int32Array, Atomics */
/* eslint-disable @typescript-eslint/no-require-imports */
// Stands in for the OpenSSH client: runs the real host bridge or `pair` here.
const [mode, endpoint, ...args] = process.argv.slice(2)
const { bridge, call } = require('../../../resources/cli/host.cjs')
const command = args.at(-1)
process.stdout.write('Welcome to the box\n')
if (process.env.ARI_TEST_PAUSE) {
  // A paused computer: nothing runs, and nothing closes either.
  const { existsSync } = require('node:fs')
  const still = new Int32Array(new SharedArrayBuffer(4))
  setInterval(() => {
    while (existsSync(process.env.ARI_TEST_PAUSE)) Atomics.wait(still, 0, 0, 20)
  }, 10).unref()
}
if (mode === 'asleep') {
  process.stderr.write('ssh: connect to host box port 22: Connection refused\n')
  process.exitCode = 255
} else if (mode === 'refused') {
  process.stderr.write('dev@box: Permission denied (publickey). token=secret\n')
  process.exitCode = 255
} else if (mode === 'missing') process.exitCode = 127
else if (mode === 'silent') setInterval(() => undefined, 1000)
else if (command === 'sh -s') {
  // The scripts need a Linux computer; here only what they are sent for is done.
  let script = ''
  process.stdin.on('data', (chunk) => (script += chunk))
  process.stdin.on('end', () => {
    const [, invitationId, code] =
      /cli approve --invitation '([^']*)' --code '([^']*)'/.exec(script) ?? []
    if (code === undefined) process.stdout.write('ari:done=1\n')
    else
      void call(endpoint, {
        command: 'approve',
        invitationId,
        code,
        allowTerminal: script.includes('--allow-terminal'),
      }).then((reply) => process.stdout.write(JSON.stringify(reply) + '\n'))
  })
} else
  void (command.endsWith(' bridge') ? bridge(endpoint) : call(endpoint, { command: 'pair' })).then(
    (reply) => {
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
    },
  )
