/* global process, require, setInterval */
/* eslint-disable @typescript-eslint/no-require-imports */
// Stands in for the OpenSSH client: runs the real host bridge or `pair` here.
const [mode, endpoint, ...args] = process.argv.slice(2)
const { bridge, call } = require('../../../resources/cli/host.cjs')
const command = args.at(-1)
process.stdout.write('Welcome to the box\n')
if (mode === 'refused') {
  process.stderr.write('dev@box: Permission denied (publickey). token=secret\n')
  process.exitCode = 255
} else if (mode === 'missing') process.exitCode = 127
else if (mode === 'silent') setInterval(() => undefined, 1000)
else
  void (command.endsWith(' bridge') ? bridge(endpoint) : call(endpoint, { command: 'pair' })).then(
    (reply) => {
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
    },
  )
