'use strict'
/* global Buffer, process, require, module, fetch */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')

const USAGE = [
  'ari frontend guide                          How to rework the Ari window. Start here.',
  'ari frontend create <id> [--name "<Name>"]  Copy Ari’s source at the installed version and install its packages.',
  'ari frontend build <id>                     Build it and show it in the window. The user allows the first one.',
  'ari frontend check <id>                     Type-check it.',
  'ari frontend screenshot [--size 640x480] [--out <name.png>]   PNG of the window; open it and look.',
  'ari frontend list                           Frontends on this computer.',
  'ari frontend use <id> [--from <folder>]     Show one that is already built, or a build from another folder.',
  'ari frontend update <id> [--continue]       Move your edits onto the installed Ari version.',
  'ari frontend restore                        Back to Ari’s own window.',
  'ari frontend remove <id>                    Delete its source and build. Ask the user first.',
].join('\n')

/** The package manager Ari's source pins, so a computer without one can still build. */
const PNPM = {
  version: '10.29.3',
  integrity:
    'sha512-SY4ftMylqgbB3PJhHm+vxQly/+cYmZjECekN50VmREKY/+Q+bNKs3Hdboap8xeCSqLcFTIEbqMV3D4RpPTPS3A==',
}
const BASE_REF = 'refs/ari/base'
const OUTPUT_TAIL = 6_000

const exists = (file) =>
  fs.access(file).then(
    () => true,
    () => false,
  )

function tail(text) {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\u001b\[[0-9;]*m/g, '').trim()
  return plain.length > OUTPUT_TAIL ? `…${plain.slice(-OUTPUT_TAIL)}` : plain
}

/** Runs a program to its end. Rejects with what it printed when it fails. */
function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    const collect = (chunk) => {
      output += chunk
      if (output.length > 400_000) output = output.slice(-200_000)
    }
    child.stdout.setEncoding('utf8').on('data', collect)
    child.stderr.setEncoding('utf8').on('data', collect)
    child.on('error', (error) =>
      reject(
        new Error(
          error.code === 'ENOENT'
            ? `${command} is not installed, and Ari needs it for a custom frontend.`
            : error.message,
        ),
      ),
    )
    child.on('close', (code) =>
      code === 0
        ? resolve(output)
        : reject(new Error(`${options.label ?? command} failed.\n${tail(output)}`)),
    )
  })
}

const git = (cwd, args, label) =>
  run('git', ['-c', 'core.longpaths=true', ...args], { cwd, label: label ?? `git ${args[0]}` })

/** The commands below run code from the source copy; it never needs Ari's own keys. */
function toolEnvironment() {
  const env = { ...process.env }
  for (const name of Object.keys(env)) if (/^ARI_/.test(name)) delete env[name]
  // Ari's launcher runs on the app's own runtime, which must keep acting as Node.
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
  env.CI = '1'
  return env
}

const say = (text) => process.stderr.write(`${text}\n`)

async function pnpmPath(tools) {
  const folder = path.join(tools, `pnpm-${PNPM.version}`)
  const entry = path.join(folder, 'package', 'bin', 'pnpm.cjs')
  if (await exists(entry)) return entry
  say('Getting the package manager…')
  const url = `https://registry.npmjs.org/pnpm/-/pnpm-${PNPM.version}.tgz`
  const response = await fetch(url).catch((error) => {
    throw new Error(`Could not download ${url}: ${error.message}`)
  })
  if (!response.ok) throw new Error(`Could not download ${url}: ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (`sha512-${createHash('sha512').update(bytes).digest('base64')}` !== PNPM.integrity)
    throw new Error('The downloaded package manager did not match its checksum. Nothing was run.')
  // Unpacked under another name first, so an interrupted run leaves nothing half made.
  const draft = path.join(tools, `.pnpm-${randomUUID().slice(0, 8)}`)
  await fs.mkdir(draft, { recursive: true })
  try {
    await fs.writeFile(path.join(draft, 'pnpm.tgz'), bytes)
    await run('tar', ['-xzf', 'pnpm.tgz'], { cwd: draft, label: 'Unpacking pnpm' })
    await fs.rm(path.join(draft, 'pnpm.tgz'))
    await fs.rename(draft, folder).catch(async (error) => {
      if (!(await exists(entry))) throw error
    })
  } finally {
    await fs.rm(draft, { recursive: true, force: true })
  }
  return entry
}

async function install(source, tools) {
  const pnpm = await pnpmPath(tools)
  say('Installing packages. The first time takes a few minutes…')
  await run(
    process.execPath,
    // Only the window is built, so nothing needs the packages' install scripts.
    [
      pnpm,
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
      '--filter',
      'ari',
      '--filter',
      '@ari/desktop...',
    ],
    { cwd: source, env: toolEnvironment(), label: 'Installing packages' },
  )
}

/** Fetches the source of the installed version; the first ref that exists wins. */
async function fetchBase(source, workshop) {
  let problem
  for (const ref of workshop.refs) {
    try {
      await git(source, ['fetch', '--no-tags', '--depth', '1', workshop.repository, ref])
      return (await git(source, ['rev-parse', 'FETCH_HEAD'])).trim()
    } catch (error) {
      problem = error
    }
  }
  throw new Error(
    `Could not get the source of Ari ${workshop.ariVersion} from ${workshop.repository}.\n${problem.message}`,
  )
}

/** Records the edits so far, so every build is a step that can be undone. */
async function commit(source, message) {
  await git(source, ['add', '-A'])
  const changed = (await git(source, ['status', '--porcelain'])).trim() !== ''
  if (changed) await git(source, ['commit', '--no-verify', '--no-gpg-sign', '-q', '-m', message])
  return changed
}

const versionOf = async (source) =>
  JSON.parse(await fs.readFile(path.join(source, 'apps/desktop/package.json'), 'utf8')).version

const isRebasing = async (source) =>
  (await exists(path.join(source, '.git/rebase-merge'))) ||
  (await exists(path.join(source, '.git/rebase-apply')))

const commands = {
  async create({ id, name, workshop, frontends }) {
    const source = path.join(workshop.sources, id)
    if (await exists(source))
      throw new Error(
        `${id} already has a source folder: ${source}. Edit it and run ari frontend build ${id}, or pick another id.`,
      )
    if (frontends.some((entry) => entry.id === id))
      throw new Error(`There is already a frontend called ${id}. Pick another id.`)
    const draft = path.join(workshop.sources, `.${id}-${randomUUID().slice(0, 8)}`)
    await fs.mkdir(draft, { recursive: true })
    try {
      say(`Getting the source of Ari ${workshop.ariVersion}…`)
      await git(draft, ['init', '-q'])
      for (const [key, value] of [
        ['core.longpaths', 'true'],
        ['core.autocrlf', 'false'],
        ['user.name', 'Ari'],
        ['user.email', 'ari@localhost'],
        ['ari.name', name || id],
      ])
        await git(draft, ['config', key, value])
      const base = await fetchBase(draft, workshop)
      await git(draft, ['checkout', '-q', '-b', 'custom', base])
      await git(draft, ['update-ref', BASE_REF, base])
      await fs.rename(draft, source)
    } catch (error) {
      await fs.rm(draft, { recursive: true, force: true })
      throw error
    }
    await install(source, workshop.tools)
    return {
      id,
      source,
      window: path.join(source, 'apps/desktop/src/renderer/src'),
      sharedControls: path.join(source, 'packages/ui/src'),
      next: `Edit the files, then run: ari frontend build ${id}`,
    }
  },

  async build({ id, source, workshop, use }) {
    if (await isRebasing(source))
      throw new Error(
        `An update is unfinished. Resolve it and run ari frontend update ${id} --continue.`,
      )
    const desktop = path.join(source, 'apps/desktop')
    if (!(await exists(path.join(desktop, 'node_modules')))) await install(source, workshop.tools)
    say('Building the window…')
    await run(
      process.execPath,
      [path.join(desktop, 'node_modules/vite/bin/vite.js'), 'build', '-c', 'frontend.config.ts'],
      { cwd: desktop, env: toolEnvironment(), label: 'The build' },
    )
    await commit(source, `Build ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`)
    const name = (await git(source, ['config', 'ari.name']).catch(() => '')).trim() || id
    say('Showing it in the window…')
    const used = await use({
      id,
      name: name.slice(0, 60),
      directory: path.join(desktop, 'frontend-dist'),
    })
    return {
      ...used,
      next: 'Run ari frontend screenshot --json, open the picture and check your work.',
    }
  },

  async check({ source }) {
    const desktop = path.join(source, 'apps/desktop')
    await run(
      process.execPath,
      [path.join(source, 'node_modules/typescript/bin/tsc'), '--noEmit', '--pretty', 'false'],
      { cwd: desktop, env: toolEnvironment(), label: 'The type check' },
    )
    return { checked: true }
  },

  async update({ id, source, workshop, flags }) {
    const conflicts = async () =>
      (await git(source, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean)
    const stopped = async (error) => {
      const files = await conflicts()
      if (!files.length) throw error
      return {
        id,
        conflicts: files.map((file) => path.join(source, file)),
        next: `Resolve these files, keeping what the user asked for on top of the new Ari code, then run: ari frontend update ${id} --continue`,
      }
    }
    if (flags.continue) {
      if (!(await isRebasing(source))) throw new Error('There is no unfinished update.')
      await git(source, ['add', '-A'])
      try {
        await git(source, ['-c', 'core.editor=true', 'rebase', '--continue'])
      } catch (error) {
        return stopped(error)
      }
    } else {
      if (await isRebasing(source))
        throw new Error(
          `An update is unfinished. Resolve it and run ari frontend update ${id} --continue.`,
        )
      await commit(source, 'Edits before updating Ari')
      const base = (await git(source, ['rev-parse', BASE_REF])).trim()
      const next = await fetchBase(source, workshop)
      if (next === base)
        return {
          id,
          ariVersion: await versionOf(source),
          next: 'Already on the installed version.',
        }
      // Moved before the rebase: --continue finishes against the new base.
      await git(source, ['update-ref', BASE_REF, next])
      try {
        await git(source, ['rebase', '--onto', next, base, 'custom'])
      } catch (error) {
        return stopped(error)
      }
    }
    await install(source, workshop.tools)
    return {
      id,
      ariVersion: await versionOf(source),
      next: `Run ari frontend check ${id}, fix what the new version changed, then ari frontend build ${id}`,
    }
  },
}

function parseSize(value) {
  const match = /^(\d{3,4})x(\d{3,4})$/i.exec(value)
  if (!match) throw new Error('--size looks like 640x480')
  return { width: Number(match[1]), height: Number(match[2]) }
}

/** `call(method, params, timeoutMs)` reaches the running app and answers `{ ok, result | error }`. */
async function runFrontend(argv, call) {
  const flags = {}
  const words = []
  const valued = new Set(['name', 'size', 'out', 'from', 'key'])
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i]
    if (!item.startsWith('--')) {
      words.push(item)
      continue
    }
    const name = item.slice(2)
    if (valued.has(name)) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--'))
        throw new Error(`Missing value for --${name}`)
      flags[name] = argv[++i]
    } else if (['json', 'continue', 'help'].includes(name)) flags[name] = true
    else throw new Error(`Unknown option --${name}`)
  }
  const [verb, id, ...rest] = words
  if (!verb || flags.help) return { text: USAGE }
  const needsId = ['create', 'build', 'check', 'use', 'update', 'remove'].includes(verb)
  if (!needsId && !['guide', 'list', 'restore', 'screenshot'].includes(verb)) throw new Error(USAGE)
  if (rest.length || (needsId ? !id : id !== undefined))
    throw new Error(needsId ? `frontend ${verb} needs one id` : `frontend ${verb} takes no id`)
  if (needsId && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id))
    throw new Error('Use a short lowercase id such as focus-mode: letters, digits and dashes.')
  const key = flags.key || randomUUID()
  const request = async (method, params, timeoutMs = 60_000) => {
    const reply = await call(method, params, timeoutMs)
    if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
    return reply.result
  }
  // Long enough for the user to find and answer the dialog.
  const use = (params) => request('frontend.use', { ...params, idempotencyKey: key }, 600_000)

  if (verb === 'screenshot')
    return {
      result: await request('theme.screenshot', {
        ...(flags.size ? { size: parseSize(flags.size) } : {}),
        ...(flags.out
          ? { out: path.resolve(os.tmpdir(), 'ari-theme-screenshots', flags.out) }
          : {}),
      }),
    }
  if (verb === 'list') return { result: await request('frontend.list', {}) }
  if (verb === 'restore')
    return { result: await request('frontend.restore', { idempotencyKey: key }) }
  if (verb === 'remove')
    return { result: await request('frontend.remove', { id, idempotencyKey: key }) }
  if (verb === 'use')
    return {
      result: await use({
        id,
        ...(flags.name ? { name: flags.name } : {}),
        ...(flags.from ? { directory: path.resolve(flags.from) } : {}),
      }),
    }

  const info = await request('frontend.guide', {})
  if (verb === 'guide') return { text: info.guide }
  const source = path.join(info.workshop.sources, id)
  if (verb !== 'create' && !fsSync.existsSync(source))
    throw new Error(`There is no source for ${id}. Run ari frontend create ${id} first.`)
  return {
    result: await commands[verb]({
      id,
      source,
      name: flags.name,
      flags,
      workshop: info.workshop,
      frontends: info.frontends,
      use,
    }),
  }
}

module.exports = { runFrontend, USAGE }
