#!/usr/bin/env node
'use strict'
/* global Buffer, process, setTimeout, clearTimeout, require, module, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports */
const net = require('node:net')
const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')

const skillPath = path.join(__dirname, 'ari', 'SKILL.md')
const THEME_USAGE = [
  'ari theme schema --json            JSON schema, design guide, CSS hooks and a working example. Start here.',
  'ari theme list --json              Themes in the library.',
  'ari theme validate --file <theme.json> [--assets <dir>] --json',
  'ari theme install --file <theme.json> [--assets <dir>] [--preview] [--key <k>] --json',
  'ari theme screenshot [--out <name.png>] --json   PNG of the Ari window in the temp ari-theme-screenshots folder; open it to check your theme.',
  'ari theme preview|remove <custom:id> --json',
  'ari theme reset --json',
  'The file is the theme object itself (version, id, name, base, colors, ...), not wrapped in another key.',
  'Files listed in assets are read from the theme file folder unless --assets is given.',
].join('\n')
const WIDGET_USAGE = [
  'ari widget schema --json            JSON schema, slots, guide and a working example. Start here.',
  'ari widget list --json              Widgets in the window.',
  'ari widget validate --file <widget.json> --json',
  'ari widget install --file <widget.json> [--key <k>] --json   Adds or replaces the widget; it shows at once.',
  'ari widget remove <widget:id> --json',
  'The file is the widget object itself (version, id, name, slot, html, ...), not wrapped in another key.',
  'Check the result with ari theme screenshot --json.',
].join('\n')
const BOT_USAGE = [
  'In a bot’s own chat (acts on that bot):',
  '  ari bot list | memory | remember "<fact>" | forget <factId>',
  '  ari bot routine add --name <name> (--every 2h | --daily 09:00 [--days mon,tue] | --at <iso>) --prompt "<what to do>" [--quiet]',
  '  ari bot routine list | pause|resume|remove <routineId>',
  'Aria only:',
  '  ari bot list --json                 Every bot: id, name, role, status, chat session, brain.',
  '  ari bot create --name "<name>" [--role "<one line>"] [--instructions "<text>"] --agent <provider> --model <model> [--effort <level>] [--permission <mode>] --key <k> --json',
  '  ari bot update <botId> [--name] [--role] [--instructions] [--permission] [--agent <provider> --model <model> [--effort]] --key <k> --json',
  '  ari bot ask <botId> "<message>" [--wait] --key <k> --json   Then ari session read|wait <sessionId>.',
  '  ari bot delete <botId> --key <k> --json   Only when the user explicitly asks.',
  '  Add --bot <botId> to memory, remember, forget and routine commands.',
  'Group chats of bots: ari bot team list, or ari bot team for every command.',
].join('\n')
const BOT_TEAM_USAGE = [
  'A bot team is a group chat of the user’s bots, not a shared team of people.',
  'A member bot may read its own teams; Aria sees and manages every team:',
  '  ari bot team list --json',
  '  ari bot team show <teamId> [--tail <messages>] [--max-chars <n>] --json   Members, lead and latest messages.',
  'Aria only:',
  '  ari bot team create --name "<name>" --bots <botId,botId,...> [--lead <botId>] --key <k> --json   Two to six bots.',
  '  ari bot team update <teamId> [--name "<name>"] [--add <botId,...>] [--remove <botId,...>] [--lead <botId>|none] --key <k> --json',
  '  ari bot team ask <teamId> "<message>" [--wait] --key <k> --json   @Name in the message picks who answers; else the lead does.',
  '  ari bot team wait <teamId> [--timeout <seconds>] --json   Until everyone is done, or a member needs an answer.',
  '  ari bot team stop <teamId> --key <k> --json',
  '  ari bot team delete <teamId> --key <k> --json   Only when the user explicitly asks. The bots stay.',
].join('\n')
// In the order of the app's colour list: a look stores the position.
const LOOK_COLOURS = ['blue', 'orange', 'pink', 'green', 'yellow', 'cyan', 'violet', 'red']
const CHIEF_USAGE = [
  'A Chief is the named lead of one project. Aria only:',
  '  ari chief list --json                Every Chief: id, name, project, status, chat session, brain.',
  '  ari chief create --project <projectId> --name "<name>" --agent <provider> --model <model> [options] --key <k> --json',
  '  ari chief update <chiefId> [--name "<name>"] [--agent <provider> --model <model>] [options] --key <k> --json',
  '  ari chief ask <chiefId> "<message>" [--wait] --key <k> --json   Then ari session read|wait <sessionId>.',
  '  ari chief remove <chiefId> --key <k> --json   Only when the user explicitly asks. Its chat, agents and files stay.',
  'Options for create and update:',
  '  --effort <level> --permission <mode> --instructions "<standing instructions>" --max-agents <1-16>',
  `  --shape pebble|round|block|dome|tri|hex|cloud|gem|pill|ghost --colour ${LOOK_COLOURS.join('|')}`,
  '  --agents-agent <provider> --agents-model <model> [--agents-effort <level>]   What its agents run on; the Chief\u2019s own when unset.',
  '  create only: --adopt <sessionId>   Turn an existing project lead into the Chief, history included.',
  '  update only: --agents-same           Put its agents back on the Chief\u2019s own provider and model.',
].join('\n')
const failure = (code, message) => ({ ok: false, error: { code, message } })

function parse(argv) {
  const positional = []
  const flags = {}
  const boolean = new Set([
    'help',
    'json',
    'wait',
    'patch',
    'stat',
    'recursive',
    'allow-stale',
    'any',
    'tools',
    'include-consumed',
    'active',
    'reset',
    'preview',
    'quiet',
    'agents-same',
  ])
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i]
    if (!item.startsWith('--')) {
      positional.push(item)
      continue
    }
    const name = item.slice(2)
    if (Object.hasOwn(flags, name)) throw new Error(`Repeated option --${name}`)
    if (boolean.has(name)) flags[name] = true
    else {
      if (!argv[i + 1] || argv[i + 1].startsWith('--'))
        throw new Error(`Missing value for --${name}`)
      flags[name] = argv[++i]
    }
  }
  const allowed = new Set([
    ...boolean,
    'title',
    'name',
    'path',
    'role',
    'agent',
    'model',
    'effort',
    'permission',
    'workspace',
    'machine',
    'instructions',
    'max-agents',
    'shape',
    'colour',
    'agents-agent',
    'agents-model',
    'agents-effort',
    'adopt',
    'bot',
    'bots',
    'add',
    'remove',
    'lead',
    'key',
    'tail',
    'turns',
    'max-chars',
    'timeout',
    'children',
    'snapshot',
    'prompt',
    'at',
    'in',
    'every',
    'daily',
    'days',
    'session',
    'find',
    'text',
    'input',
    'params',
    'params-file',
    'prompt-file',
    'project',
    'query',
    'limit',
    'file',
    'assets',
    'out',
    'help',
  ])
  for (const name of Object.keys(flags))
    if (!allowed.has(name)) throw new Error(`Unknown option --${name}`)
  const key = flags.key || randomUUID()
  const [group, verb, target, ...rest] = positional
  if (
    flags.machine &&
    !['session spawn', 'task launch', 'orchestration launch'].includes(`${group} ${verb}`)
  )
    throw new Error('--machine goes with session spawn and task launch')
  const timeoutMs = flags.timeout === undefined ? 60_000 : Number(flags.timeout) * 1000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3_600_000)
    throw new Error('Timeout must be between 0.001 and 3600 seconds')
  const readInputFile = (filename) => {
    const stat = fsSync.statSync(filename)
    if (!stat.isFile() || stat.size > 1024 * 1024)
      throw new Error('Input must be a regular file no larger than 1 MiB')
    return fsSync.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')
  }
  const promptText = (inline) => {
    if (!flags['prompt-file']) return inline
    if (inline) throw new Error('Use either inline prompt text or --prompt-file')
    const value = readInputFile(flags['prompt-file'])
    if (!value.trim() || value.length > 64_000)
      throw new Error('Prompt file must contain between 1 and 64,000 characters')
    return value
  }
  if (
    flags['prompt-file'] &&
    !(
      (group === 'parent' && verb === 'message') ||
      (group === 'project' && verb === 'ask') ||
      (group === 'session' && ['spawn', 'prompt', 'message'].includes(verb))
    )
  )
    throw new Error(
      '--prompt-file is supported for project ask, spawn, prompt and coordination messages',
    )
  if (flags['params-file'] && !['task', 'orchestration'].includes(group))
    throw new Error('--params-file is supported for orchestration commands')
  let method
  let params
  if (group === 'image') {
    if (flags.help || verb !== 'show' || !target || rest.length > 3 || rest.includes(''))
      throw new Error('Use ari image show <path> [<path> ...] [--key <k>] [--json] (up to 4 files)')
    for (const name of Object.keys(flags))
      if (!['key', 'timeout', 'json'].includes(name))
        throw new Error(`Unsupported image show option --${name}`)
    method = 'image.show'
    params = { paths: [target, ...rest].map((file) => path.resolve(file)), idempotencyKey: key }
  } else if (group === 'theme') {
    if (flags.help || !verb) throw new Error(THEME_USAGE)
    const verbs = [
      'schema',
      'list',
      'validate',
      'install',
      'preview',
      'remove',
      'reset',
      'screenshot',
    ]
    if (!verbs.includes(verb)) throw new Error(`Use ari theme ${verbs.join('|')}`)
    const fromFile = ['validate', 'install'].includes(verb)
    const needsId = ['preview', 'remove'].includes(verb)
    for (const name of Object.keys(flags)) {
      if (
        ![
          'json',
          'key',
          'timeout',
          ...(fromFile ? ['file', 'assets'] : []),
          ...(verb === 'install' ? ['preview'] : []),
          ...(verb === 'screenshot' ? ['out'] : []),
        ].includes(name)
      )
        throw new Error(`Unsupported theme ${verb} option --${name}`)
    }
    if (rest.length || (needsId ? !target : target !== undefined))
      throw new Error(
        needsId
          ? `theme ${verb} needs exactly one theme ID`
          : `theme ${verb} does not accept extra arguments`,
      )
    if (fromFile && !flags.file) throw new Error(`theme ${verb} needs --file <theme.json>`)
    params = fromFile
      ? { theme: JSON.parse(readInputFile(flags.file)) }
      : needsId
        ? { id: target }
        : {}
    // Ari reads theme files itself, so it needs absolute paths. They default to the theme's folder.
    if (fromFile && (flags.assets || params.theme?.assets?.length))
      params.assetsDir = path.resolve(flags.assets || path.dirname(path.resolve(flags.file)))
    // Ari writes screenshots only to its temp folder; a bare name lands there.
    if (verb === 'screenshot' && flags.out)
      params.out = path.resolve(os.tmpdir(), 'ari-theme-screenshots', flags.out)
    if (verb === 'install') params.preview = flags.preview === true
    if (['install', 'preview', 'remove', 'reset'].includes(verb)) params.idempotencyKey = key
    method = `theme.${verb}`
  } else if (group === 'widget') {
    if (flags.help || !verb) throw new Error(WIDGET_USAGE)
    const verbs = ['schema', 'list', 'validate', 'install', 'remove']
    if (!verbs.includes(verb)) throw new Error(`Use ari widget ${verbs.join('|')}`)
    const fromFile = ['validate', 'install'].includes(verb)
    for (const name of Object.keys(flags))
      if (!['json', 'key', 'timeout', ...(fromFile ? ['file'] : [])].includes(name))
        throw new Error(`Unsupported widget ${verb} option --${name}`)
    if (rest.length || (verb === 'remove' ? !target : target !== undefined))
      throw new Error(
        verb === 'remove'
          ? 'widget remove needs exactly one widget ID'
          : `widget ${verb} does not accept extra arguments`,
      )
    if (fromFile && !flags.file) throw new Error(`widget ${verb} needs --file <widget.json>`)
    params = fromFile
      ? { widget: JSON.parse(readInputFile(flags.file)) }
      : verb === 'remove'
        ? { id: target }
        : {}
    if (['install', 'remove'].includes(verb)) params.idempotencyKey = key
    method = `widget.${verb}`
  } else if (group === 'app') {
    if (verb !== 'open' || !['session', 'aria', 'settings', 'changes'].includes(target))
      throw new Error(
        'Use ari app open session <id>, aria, settings or changes --project <id>|--session <id>',
      )
    for (const name of Object.keys(flags))
      if (!['key', 'timeout', 'json', 'project', 'session'].includes(name))
        throw new Error(`Unsupported app open option --${name}`)
    if (target === 'session') {
      if (rest.length !== 1 || flags.project || flags.session)
        throw new Error('app open session needs exactly one session id')
      params = { view: target, sessionId: rest[0], idempotencyKey: key }
    } else {
      if (rest.length) throw new Error('app open does not accept extra arguments')
      if (target === 'changes') {
        if (Boolean(flags.project) === Boolean(flags.session))
          throw new Error('Changes needs exactly one --project or --session')
        params = {
          view: target,
          ...(flags.project ? { projectId: flags.project } : { sessionId: flags.session }),
          idempotencyKey: key,
        }
      } else {
        if (flags.project || flags.session) throw new Error('This view does not accept a context')
        params = { view: target, idempotencyKey: key }
      }
    }
    method = 'app.open'
  } else if (group === 'env') {
    method = 'runtime.info'
    params = {}
  } else if (group === 'agents' || group === 'providers') {
    method = 'providers.list'
    params = {}
  } else if (group === 'machines') {
    if (flags.help) throw new Error('Use ari machines [<name>] [--project <id>] [--json]')
    const name = positional.slice(1).join(' ')
    method = 'machines.list'
    params = {
      ...(name ? { machine: name } : {}),
      ...(flags.project ? { projectId: flags.project } : {}),
    }
  } else if (group === 'projects') {
    method = 'projects.list'
    params = {}
  } else if (group === 'project') {
    if (verb === 'create') {
      if (!flags.name || !flags.name.trim()) throw new Error('project create needs --name')
      if (target) throw new Error('Use --path to name a project folder')
      method = 'projects.create'
      params = {
        name: flags.name,
        ...(flags.path ? { path: flags.path } : {}),
        idempotencyKey: key,
      }
    } else if (verb === 'ask') {
      if (!target) throw new Error('project ask needs a project id')
      method = 'projects.ask'
      params = {
        projectId: target,
        text: promptText(rest.join(' ')),
        idempotencyKey: key,
        ...(flags.title ? { title: flags.title } : {}),
        ...(flags.agent ? { driverKind: flags.agent } : {}),
        ...(flags.model ? { modelId: flags.model } : {}),
        ...(flags.effort ? { effort: flags.effort } : {}),
        ...(flags.permission ? { permissionMode: flags.permission } : {}),
      }
    } else if (verb === 'default') {
      if (!target) throw new Error('project default needs a project id')
      if (!flags.agent) throw new Error('project default needs --agent')
      if (!flags.model)
        throw new Error('project default needs --model. Ask the user which model to use.')
      method = 'projects.setDefault'
      params = {
        projectId: target,
        driverKind: flags.agent,
        idempotencyKey: key,
        ...(flags.model ? { modelId: flags.model } : {}),
        ...(flags.effort ? { effort: flags.effort } : {}),
        ...(flags.permission ? { permissionMode: flags.permission } : {}),
      }
    } else if (verb === 'lead') {
      if (!target) throw new Error('project lead needs a project id')
      if (rest.length) throw new Error('project lead does not accept prompt text')
      if (flags.reset && (flags.agent || flags.model || flags.effort))
        throw new Error('Use either --reset or --agent with --model and optional --effort')
      if (!flags.reset && !flags.agent) throw new Error('project lead needs --agent or --reset')
      if (flags.permission) throw new Error('project lead keeps the lead permissions')
      if (!flags.reset && !flags.model)
        throw new Error('project lead needs --model. Ask the user which model to use.')
      method = 'projects.lead'
      params = {
        projectId: target,
        idempotencyKey: key,
        ...(flags.reset ? { reset: true } : { driverKind: flags.agent }),
        ...(flags.model ? { modelId: flags.model } : {}),
        ...(flags.effort ? { effort: flags.effort } : {}),
      }
    } else
      throw new Error(
        'Use ari project create, ari project ask, ari project default or ari project lead',
      )
  } else if (group === 'sessions') {
    const words = positional.slice(1).join(' ')
    if (words && flags.query) throw new Error('Use either query words or --query')
    const query = flags.query || words
    const limit = flags.limit === undefined ? undefined : Number(flags.limit)
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100))
      throw new Error('--limit must be between 1 and 100')
    method = 'sessions.find'
    params = {
      scope: flags.active ? 'active' : 'all',
      ...(query ? { query } : {}),
      ...(flags.project ? { projectId: flags.project } : {}),
      ...(limit === undefined ? {} : { limit }),
    }
  } else if (group === 'parent' && verb === 'message') {
    method = 'session.message'
    params = {
      targetSessionId: 'parent',
      text: promptText([target, ...rest].filter(Boolean).join(' ')),
      idempotencyKey: key,
    }
  } else if (group === 'orchestration' || group === 'task') {
    const verbs = new Set([
      'view',
      'inbox',
      'launch',
      'retry',
      'update',
      'review',
      'result',
      'context',
      'context.get',
      'diff',
      'integrate',
      'verify',
      'answer',
      'stop',
      'compare',
      'routine.list',
      'routine.add',
      'routine.remove',
    ])
    if (!verbs.has(verb)) throw new Error('Unknown orchestration command')
    method = `orchestration.${verb}`
    if (flags.params && flags['params-file'])
      throw new Error('Use either --params or --params-file')
    params = flags['params-file']
      ? JSON.parse(readInputFile(flags['params-file']))
      : flags.params
        ? JSON.parse(flags.params)
        : {}
    if (!params || Array.isArray(params) || typeof params !== 'object')
      throw new Error('--params must be a JSON object')
    params.sessionId = flags.session || params.sessionId || 'self'
    if (flags.machine) params.machine = flags.machine
    if (!['view', 'inbox', 'context.get', 'diff', 'routine.list'].includes(verb))
      params.idempotencyKey = flags.key || params.idempotencyKey || key
  } else if (group === 'session') {
    method = `session.${verb}`
    switch (verb) {
      case 'delivery':
        params = { targetSessionId: target, messageId: rest[0] }
        break
      case 'inbox':
        params = { includeConsumed: Boolean(flags['include-consumed']) }
        break
      case 'ack':
        params = { messageIds: [target, ...rest].filter(Boolean), idempotencyKey: key }
        break
      case 'get':
        params = { targetSessionId: target || 'self' }
        break
      case 'children':
      case 'status':
        params = { targetSessionId: target || 'self', recursive: Boolean(flags.recursive) }
        break
      case 'spawn':
        params = {
          title: flags.title,
          driverKind: flags.agent,
          idempotencyKey: key,
          ...(flags.project ? { projectId: flags.project } : {}),
          ...(flags.role ? { role: flags.role } : {}),
          ...(flags.model ? { modelId: flags.model } : {}),
          ...(flags.effort ? { effort: flags.effort } : {}),
          ...(flags.permission ? { permissionMode: flags.permission } : {}),
          ...(flags.workspace ? { workspaceMode: flags.workspace } : {}),
          ...(flags.machine ? { machine: flags.machine } : {}),
          ...(flags.prompt || flags['prompt-file'] ? { prompt: promptText(flags.prompt) } : {}),
        }
        break
      case 'switch':
        if (!target) throw new Error('session switch needs a session id')
        if (!flags.agent) throw new Error('session switch needs --agent')
        if (!flags.model)
          throw new Error('session switch needs --model. Ask the user which model to use.')
        params = {
          targetSessionId: target,
          driverKind: flags.agent,
          idempotencyKey: key,
          ...(flags.model ? { modelId: flags.model } : {}),
          ...(flags.effort ? { effort: flags.effort } : {}),
        }
        break
      case 'prompt':
        params = {
          targetSessionId: target,
          text: promptText(rest.join(' ')),
          idempotencyKey: key,
          ...(flags.effort ? { effort: flags.effort } : {}),
        }
        break
      case 'message':
        params = { targetSessionId: target, text: promptText(rest.join(' ')), idempotencyKey: key }
        break
      case 'answer':
        if (!target || !flags.input) throw new Error('session answer needs a child id and --input')
        params = {
          targetSessionId: target,
          inputId: flags.input,
          value: rest.join(' '),
          idempotencyKey: key,
        }
        break
      case 'read':
        params = {
          targetSessionId: target,
          ...(flags.tail
            ? { tailMessages: Number(flags.tail) }
            : flags.turns
              ? { tailMessages: 200 }
              : {}),
          ...(flags.turns ? { tailTurns: Number(flags.turns) } : {}),
          ...(flags['max-chars'] ? { maxChars: Number(flags['max-chars']) } : {}),
          ...(flags.tools ? { includeToolSummaries: true } : {}),
        }
        break
      case 'wait':
        params = {
          targetSessionIds: flags.children ? flags.children.split(',') : [target],
          timeoutMs,
          ...(flags.any ? { mode: 'any' } : {}),
        }
        break
      case 'stop':
        params = { targetSessionId: target, idempotencyKey: key }
        break
      case 'destroy':
      case 'delete':
        method = 'session.destroy'
        params = { targetSessionId: target, idempotencyKey: key }
        break
      case 'diff':
        params = { targetSessionId: target, patch: Boolean(flags.patch) }
        break
      case 'integrate':
        params = {
          targetSessionId: target,
          snapshotCommit: flags.snapshot,
          idempotencyKey: key,
          ...(flags['allow-stale'] ? { allowStale: true } : {}),
        }
        break
      default:
        throw new Error('Unknown session command')
    }
  } else if (group === 'bot' && verb === 'team') {
    // The user's bots talking in one chat. Teams of people are not reachable here.
    const [id, ...extra] = rest
    const reads = ['tail', 'max-chars']
    const options = {
      list: [],
      show: reads,
      create: ['name', 'bots', 'lead'],
      update: ['name', 'add', 'remove', 'lead'],
      ask: ['wait'],
      wait: reads,
      stop: [],
      delete: [],
    }
    const action = target === 'rm' ? 'delete' : target
    if (!action || !Object.hasOwn(options, action)) throw new Error(BOT_TEAM_USAGE)
    for (const name of Object.keys(flags))
      if (!['key', 'timeout', 'json', ...options[action]].includes(name))
        throw new Error(`Unsupported bot team ${action} option --${name}`)
    if (action === 'list' || action === 'create') {
      if (id) throw new Error(`bot team ${action} takes options only`)
    } else if (!id || (action !== 'ask' && extra.length))
      throw new Error(`bot team ${action} needs one team id from ari bot team list`)
    const ids = (name) => {
      const list = String(flags[name])
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
      if (list.length === 0) throw new Error(`--${name} takes bot ids from ari bot list`)
      return list
    }
    const limits = {}
    for (const [flag, field] of [
      ['tail', 'tailMessages'],
      ['max-chars', 'maxChars'],
    ])
      if (flags[flag] !== undefined) {
        limits[field] = Number(flags[flag])
        if (!Number.isInteger(limits[field]) || limits[field] < 1)
          throw new Error(`--${flag} takes a whole number`)
      }
    const lead =
      flags.lead === undefined ? {} : { leadBotId: flags.lead === 'none' ? null : flags.lead }
    method = `bot.team.${action}`
    if (action === 'list') params = {}
    else if (action === 'show') params = { teamId: id, ...limits }
    else if (action === 'wait') params = { teamId: id, timeoutMs, ...limits }
    else if (action === 'create') {
      if (!flags.name?.trim() || !flags.bots)
        throw new Error('bot team create needs --name and --bots')
      params = { name: flags.name.trim(), botIds: ids('bots'), ...lead, idempotencyKey: key }
    } else if (action === 'update') {
      if (!options.update.some((name) => flags[name] !== undefined))
        throw new Error('bot team update needs --name, --add, --remove or --lead')
      params = {
        teamId: id,
        ...(flags.name ? { name: flags.name.trim() } : {}),
        ...(flags.add ? { addBotIds: ids('add') } : {}),
        ...(flags.remove ? { removeBotIds: ids('remove') } : {}),
        ...lead,
        idempotencyKey: key,
      }
    } else if (action === 'ask') {
      const text = extra.join(' ').trim()
      if (!text) throw new Error('bot team ask needs a team id and the message, in quotes')
      params = { teamId: id, text, idempotencyKey: key }
    } else params = { teamId: id, idempotencyKey: key }
  } else if (group === 'bot') {
    // Inside a bot's chat these act on that bot. Aria names one with --bot, and
    // alone creates, updates, asks and deletes bots.
    const usage = BOT_USAGE
    const profile = ['name', 'role', 'instructions', 'agent', 'model', 'effort', 'permission']
    for (const name of Object.keys(flags))
      if (
        ![
          'key',
          'timeout',
          'json',
          ...(['memory', 'remember', 'forget', 'routine'].includes(verb) ? ['bot'] : []),
          ...(verb === 'routine' && target === 'add'
            ? ['name', 'every', 'daily', 'days', 'at', 'prompt', 'quiet']
            : []),
          ...(verb === 'create' || verb === 'update' ? profile : []),
          ...(verb === 'ask' ? ['wait'] : []),
        ].includes(name)
      )
        throw new Error(`Unsupported bot option --${name}`)
    const named = flags.bot ? { botId: flags.bot } : {}
    const choices = {
      ...(flags.role ? { role: flags.role } : {}),
      ...(flags.instructions ? { instructions: flags.instructions } : {}),
      ...(flags.agent ? { driverKind: flags.agent } : {}),
      ...(flags.model ? { modelId: flags.model } : {}),
      ...(flags.effort ? { effort: flags.effort } : {}),
      ...(flags.permission ? { permissionMode: flags.permission } : {}),
    }
    if (verb === 'list' && target === undefined) {
      method = 'bot.list'
      params = {}
    } else if (verb === 'create') {
      if (target) throw new Error('bot create takes options only; name the bot with --name')
      if (!flags.name?.trim()) throw new Error('bot create needs --name')
      if (!flags.agent || !flags.model)
        throw new Error(
          'bot create needs --agent and --model. Ask the user which provider and model the bot should run on.',
        )
      method = 'bot.create'
      params = { name: flags.name.trim(), ...choices, idempotencyKey: key }
    } else if (verb === 'update') {
      if (!target || rest.length) throw new Error('bot update needs one bot id from ari bot list')
      if ((flags.agent || flags.model || flags.effort) && !(flags.agent && flags.model))
        throw new Error(
          'bot update changes the brain with --agent and --model together, plus optional --effort. Ask the user which model to use.',
        )
      if (!profile.some((name) => flags[name] !== undefined))
        throw new Error(
          'bot update needs --name, --role, --instructions, --permission, or --agent with --model',
        )
      method = 'bot.update'
      params = {
        botId: target,
        ...(flags.name ? { name: flags.name.trim() } : {}),
        ...choices,
        idempotencyKey: key,
      }
    } else if (verb === 'ask') {
      const text = rest.join(' ').trim()
      if (!target || !text) throw new Error('bot ask needs a bot id and the message, in quotes')
      method = 'bot.ask'
      params = { botId: target, text, idempotencyKey: key }
    } else if (verb === 'delete' || verb === 'rm') {
      if (!target || rest.length) throw new Error('bot delete needs one bot id from ari bot list')
      method = 'bot.delete'
      params = { botId: target, idempotencyKey: key }
    } else if (verb === 'memory' && target === undefined) {
      method = 'bot.memory.list'
      params = { ...named }
    } else if (verb === 'remember') {
      const fact = [target, ...rest].filter(Boolean).join(' ').trim()
      if (!fact) throw new Error('bot remember needs the fact to keep, in quotes')
      method = 'bot.memory.add'
      params = { ...named, text: fact }
    } else if (verb === 'forget') {
      if (!target || rest.length)
        throw new Error('bot forget needs one fact id from ari bot memory')
      method = 'bot.memory.remove'
      params = { ...named, factId: target }
    } else if (verb === 'routine') {
      const [id, ...extra] = rest
      if (target === 'list' || target === 'ls') {
        if (id) throw new Error('bot routine list takes no arguments')
        method = 'bot.routine.list'
        params = { ...named }
      } else if (['pause', 'resume', 'remove', 'rm'].includes(target)) {
        if (!id || extra.length) throw new Error(`bot routine ${target} needs one routine id`)
        method =
          target === 'pause' || target === 'resume'
            ? 'bot.routine.setEnabled'
            : 'bot.routine.remove'
        params =
          method === 'bot.routine.remove'
            ? { ...named, routineId: id }
            : { ...named, routineId: id, enabled: target === 'resume' }
      } else if (target === 'add') {
        if (id) throw new Error('bot routine add takes options only')
        if (!flags.name?.trim()) throw new Error('bot routine add needs --name')
        if (!flags.prompt?.trim()) throw new Error('bot routine add needs --prompt')
        const chosen = ['every', 'daily', 'at'].filter((name) => flags[name] !== undefined)
        if (chosen.length !== 1)
          throw new Error('bot routine add needs exactly one of --every, --daily or --at')
        if (flags.days !== undefined && flags.daily === undefined)
          throw new Error('--days goes with --daily')
        let schedule
        if (flags.every !== undefined) {
          // A bare number is minutes, like `ari routine add --every`.
          const match = /^(\d+(?:\.\d+)?)(m|min|h|d)?$/.exec(
            String(flags.every).trim().toLowerCase(),
          )
          const unit = { m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000 }
          const everyMs = match ? Math.round(Number(match[1]) * unit[match[2] || 'm']) : NaN
          if (!Number.isFinite(everyMs) || everyMs < 300_000)
            throw new Error('--every takes a duration of at least 5 minutes, such as 30m, 2h or 1d')
          schedule = { kind: 'every', everyMs }
        } else if (flags.daily !== undefined) {
          const match = /^(\d{1,2}):(\d{2})$/.exec(String(flags.daily).trim())
          if (!match || Number(match[1]) > 23 || Number(match[2]) > 59)
            throw new Error('--daily takes a local 24-hour time, such as 09:00')
          const names = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
          const days =
            flags.days === undefined
              ? []
              : String(flags.days)
                  .split(',')
                  .map((day) => names.indexOf(day.trim().toLowerCase().slice(0, 3)))
          if (days.includes(-1)) throw new Error('--days takes weekday names, such as mon,wed,fri')
          schedule = {
            kind: 'daily',
            time: `${match[1].padStart(2, '0')}:${match[2]}`,
            days: [...new Set(days)].sort(),
          }
        } else {
          const at = Date.parse(flags.at)
          if (!Number.isFinite(at))
            throw new Error('--at takes a date and time, such as 2026-01-31T09:00')
          schedule = { kind: 'once', at }
        }
        method = 'bot.routine.add'
        params = {
          ...named,
          routine: {
            name: flags.name.trim(),
            prompt: flags.prompt,
            schedule,
            ...(flags.quiet ? { quiet: true } : {}),
          },
        }
      } else throw new Error(usage)
    } else throw new Error(usage)
  } else if (group === 'chief') {
    const brain = ['agent', 'model', 'effort']
    const agents = ['agents-agent', 'agents-model', 'agents-effort']
    const look = ['shape', 'colour']
    const profile = [
      'name',
      ...brain,
      'permission',
      'instructions',
      'max-agents',
      ...look,
      ...agents,
    ]
    const options = {
      list: [],
      create: [...profile, 'project', 'adopt'],
      update: [...profile, 'agents-same'],
      ask: ['wait'],
      remove: [],
    }
    if (!Object.hasOwn(options, verb ?? '')) throw new Error(CHIEF_USAGE)
    for (const name of Object.keys(flags))
      if (!['key', 'timeout', 'json', ...options[verb]].includes(name))
        throw new Error(`Unsupported chief ${verb} option --${name}`)
    const given = (names) => names.some((name) => flags[name] !== undefined)
    if (given(agents) && !(flags['agents-agent'] && flags['agents-model']))
      throw new Error(
        'The agents\u2019 default needs --agents-agent and --agents-model together, plus optional --agents-effort.',
      )
    if (flags['agents-same'] && given(agents))
      throw new Error('Use either --agents-same or --agents-agent with --agents-model')
    const maxAgents = flags['max-agents'] === undefined ? undefined : Number(flags['max-agents'])
    if (maxAgents !== undefined && !(Number.isInteger(maxAgents) && maxAgents > 0))
      throw new Error('--max-agents takes a whole number, such as 3')
    const colour = flags.colour ? LOOK_COLOURS.indexOf(flags.colour.toLowerCase()) : undefined
    if (colour === -1) throw new Error(`--colour takes one of ${LOOK_COLOURS.join(', ')}`)
    const choices = {
      ...(flags.name ? { name: flags.name.trim() } : {}),
      ...(flags.agent ? { driverKind: flags.agent } : {}),
      ...(flags.model ? { modelId: flags.model } : {}),
      ...(flags.effort ? { effort: flags.effort } : {}),
      ...(flags.permission ? { permissionMode: flags.permission } : {}),
      ...(flags.instructions ? { instructions: flags.instructions } : {}),
      ...(maxAgents === undefined ? {} : { maxAgents }),
      ...(given(look)
        ? {
            look: {
              ...(flags.shape ? { shape: flags.shape } : {}),
              ...(colour === undefined ? {} : { colour }),
            },
          }
        : {}),
      ...(flags['agents-same'] ? { agents: null } : {}),
      ...(given(agents)
        ? {
            agents: {
              driverKind: flags['agents-agent'],
              modelId: flags['agents-model'],
              effort: flags['agents-effort'] || null,
            },
          }
        : {}),
    }
    if (verb === 'list') {
      if (target) throw new Error('chief list takes no arguments')
      params = {}
    } else if (verb === 'create') {
      if (target) throw new Error('chief create takes options only; name the Chief with --name')
      if (!flags.project || !flags.name?.trim())
        throw new Error('chief create needs --project and --name')
      if (!flags.agent || !flags.model)
        throw new Error(
          'chief create needs --agent and --model. Ask the user which provider and model the Chief should run on.',
        )
      params = {
        projectId: flags.project,
        ...choices,
        ...(flags.adopt ? { adoptSessionId: flags.adopt } : {}),
        idempotencyKey: key,
      }
    } else if (verb === 'ask') {
      const text = rest.join(' ').trim()
      if (!target || !text) throw new Error('chief ask needs a Chief id and the message, in quotes')
      params = { chiefId: target, text, idempotencyKey: key }
    } else {
      if (!target || rest.length)
        throw new Error(`chief ${verb} needs one Chief id from ari chief list`)
      if (verb === 'update') {
        if (given(brain) && !(flags.agent && flags.model))
          throw new Error(
            'chief update changes the brain with --agent and --model together, plus optional --effort. Ask the user which model to use.',
          )
        if (Object.keys(choices).length === 0)
          throw new Error('chief update needs something to change; ari chief lists the options')
      }
      params = { chiefId: target, ...choices, idempotencyKey: key }
    }
    method = `chief.${verb}`
  } else if (group === 'routine') {
    if (verb === 'add') {
      if (!flags.prompt || flags.prompt.trim().length === 0)
        throw new Error('routine add needs --prompt')
      if (flags.at === undefined && flags.in === undefined)
        throw new Error('routine add needs --at or --in')
      const at =
        flags.at !== undefined ? Date.parse(flags.at) : Date.now() + Number(flags.in) * 60_000
      if (!Number.isFinite(at)) throw new Error('Provide a valid --at time or --in minutes')
      const everyMs =
        flags.every === undefined ? undefined : Math.round(Number(flags.every) * 60_000)
      if (everyMs !== undefined && (!Number.isFinite(everyMs) || everyMs < 300_000))
        throw new Error('--every must be at least 5 minutes')
      method = 'routine.add'
      params = {
        prompt: flags.prompt,
        at,
        ...(everyMs === undefined ? {} : { everyMs }),
        ...(flags.session ? { targetSessionId: flags.session } : {}),
        idempotencyKey: key,
      }
    } else if (verb === 'list' || verb === 'ls') {
      method = 'routine.list'
      params = flags.session ? { targetSessionId: flags.session } : {}
    } else if (verb === 'rm' || verb === 'remove') {
      if (!target) throw new Error('routine rm needs a routine id')
      method = 'routine.remove'
      params = { routineId: target, idempotencyKey: key }
    } else throw new Error('Unknown routine command')
  } else
    throw new Error(
      'Use ari env, ari agents, ari machines, ari image show <path>, ari projects, ari project <command>, ari sessions, ari session <command>, ari bot <command>, ari chief <command>, ari routine <command>, ari theme <command>, ari widget <command>, ari frontend <command>, or ari --skill',
    )
  return { method, params, flags, timeoutMs }
}

// Waking another machine, cloning the project there and sending the code takes a while.
const MACHINE_LAUNCH_MS = 900_000
const MACHINE_REACH_MS = 150_000
const REACHING = ['prompt', 'message', 'answer', 'stop', 'diff', 'integrate'].map(
  (verb) => `session.${verb}`,
)

/** How long a command may take, when the caller did not say. */
function patience({ method, params, flags, timeoutMs }) {
  if (flags.timeout !== undefined) return timeoutMs
  if (params.machine && ['session.spawn', 'orchestration.launch'].includes(method))
    return MACHINE_LAUNCH_MS
  // Starts on the machine of the task, which the command does not name.
  if (method === 'orchestration.retry') return MACHINE_LAUNCH_MS
  return REACHING.includes(method) ? MACHINE_REACH_MS : timeoutMs
}

function request(method, params, timeoutMs, env = process.env) {
  if (!env.ARI_CONTROL_ENDPOINT || !env.ARI_CONTROL_TOKEN)
    return Promise.resolve(failure('ari_not_running', 'Run this command inside an Ari session.'))
  return new Promise((resolve) => {
    const socket = net.connect(env.ARI_CONTROL_ENDPOINT)
    socket.setEncoding('utf8')
    let buffer = ''
    let done = false
    const finish = (value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      resolve(value)
    }
    const timer = setTimeout(
      () => finish(failure('control_timeout', 'Control request timed out.')),
      timeoutMs + 5000,
    )
    socket.on('connect', () =>
      socket.write(
        JSON.stringify({ type: 'hello', version: 1, token: env.ARI_CONTROL_TOKEN }) + '\n',
      ),
    )
    socket.on('error', () => finish(failure('ari_not_running', 'Cannot connect to Ari.')))
    socket.on('close', () => finish(failure('ari_not_running', 'Ari closed the connection.')))
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      if (Buffer.byteLength(buffer) > 1024 * 1024) {
        finish(failure('output_too_large', 'Response exceeds size limit.'))
        return
      }
      while (buffer.includes('\n')) {
        const end = buffer.indexOf('\n')
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let frame
        try {
          frame = JSON.parse(line)
        } catch {
          finish(failure('invalid_request', 'Malformed Ari response.'))
          return
        }
        if (frame.type === 'ready') {
          if (frame.version !== 1) {
            finish(failure('protocol_version_mismatch', 'Ari CLI and runtime versions differ.'))
            return
          }
          socket.write(JSON.stringify({ type: 'request', id: 'cli', method, params }) + '\n')
        } else if (frame.type === 'response' || frame.type === 'error') {
          finish(frame.ok ? { ok: true, result: frame.result } : { ok: false, error: frame.error })
        }
      }
    })
  })
}

async function main(argv) {
  if (argv[0] === 'host') {
    // Set, not forced: a pipe still has to drain the answer.
    process.exitCode = await require('./host.cjs').runHost(argv.slice(1))
    return
  }
  if (argv[0] === 'triage') return require('./triage.cjs').run(argv.slice(1))
  if (argv[0] === 'frontend') {
    const { text, result } = await require('./frontend.cjs').runFrontend(argv.slice(1), request)
    process.stdout.write(
      text ?? JSON.stringify({ ok: true, result }, null, argv.includes('--json') ? 0 : 2),
    )
    process.stdout.write('\n')
    return
  }
  if (argv.length === 1 && argv[0] === '--skill') {
    process.stdout.write(await fs.readFile(skillPath, 'utf8'))
    return
  }
  if (argv[0] === 'skill' && argv[1] === 'install') {
    const kind = argv[2]
    if (!['claude', 'codex'].includes(kind) || argv.length !== 3)
      throw new Error('Use ari skill install claude|codex')
    const base =
      kind === 'codex'
        ? process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
        : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
    const target = path.join(base, 'skills', 'ari', 'SKILL.md')
    const content = await fs.readFile(skillPath, 'utf8')
    await fs.mkdir(path.dirname(target), { recursive: true })
    const existing = await fs.readFile(target, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (existing && !existing.includes('protocol-version:'))
      throw new Error(
        'Existing ari skill is not managed by Ari; preserve or move it before installing.',
      )
    if (existing !== content) await fs.writeFile(target, content, 'utf8')
    process.stdout.write(
      JSON.stringify({ ok: true, path: target, updated: existing !== content }) + '\n',
    )
    return
  }
  const command = parse(argv)
  let result = await request(command.method, command.params, patience(command))
  // The launch is the same one again with its key, and goes on where it was.
  if (
    result.error?.code === 'control_timeout' &&
    command.params.machine &&
    command.params.idempotencyKey
  )
    result = failure(
      'control_timeout',
      `The launch on ${command.params.machine} takes longer. Run the same command with --key ${command.params.idempotencyKey} to go on with it.`,
    )
  if (
    result.ok &&
    command.flags.wait &&
    ['session.prompt', 'session.spawn', 'projects.ask', 'bot.ask', 'chief.ask'].includes(
      command.method,
    )
  ) {
    const id = result.result.sessionId || result.result.child.id
    const waited = await request(
      'session.wait',
      { targetSessionIds: [id], timeoutMs: command.timeoutMs },
      command.timeoutMs,
    )
    result = waited.ok ? { ok: true, result: { ...result.result, wait: waited.result } } : waited
  }
  if (result.ok && command.flags.wait && command.method === 'bot.team.ask') {
    const { teamId } = command.params
    const waited = await request(
      'bot.team.wait',
      { teamId, timeoutMs: command.timeoutMs },
      command.timeoutMs,
    )
    result = waited.ok ? { ok: true, result: { ...result.result, wait: waited.result } } : waited
  }
  process.stdout.write(JSON.stringify(result, null, command.flags.json ? 0 : 2) + '\n')
  if (!result.ok) process.exitCode = 1
}

module.exports = { parse, request, main }
if (require.main === module)
  void main(process.argv.slice(2)).catch((error) => {
    process.stdout.write(JSON.stringify(failure('invalid_request', error.message)) + '\n')
    process.exitCode = 1
  })
