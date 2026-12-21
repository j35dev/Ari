import { spawn } from 'node:child_process'
import { access, constants, stat } from 'node:fs/promises'
import { delimiter, extname, join } from 'node:path'

/**
 * Editors Ari can hand a folder to, found by the command each one installs.
 * The list and launch flags follow T3 Code (MIT).
 */
interface EditorDefinition {
  id: string
  label: string
  commands: readonly string[]
  /** Flags placed before the folder. */
  args?: readonly string[]
}

const VS_CODE_ARGS = ['--new-window'] as const

const EDITORS: readonly EditorDefinition[] = [
  { id: 'vscode', label: 'VS Code', commands: ['code'], args: VS_CODE_ARGS },
  { id: 'cursor', label: 'Cursor', commands: ['cursor'], args: ['--classic', ...VS_CODE_ARGS] },
  {
    id: 'vscode-insiders',
    label: 'VS Code Insiders',
    commands: ['code-insiders'],
    args: VS_CODE_ARGS,
  },
  { id: 'vscodium', label: 'VSCodium', commands: ['codium'], args: VS_CODE_ARGS },
  { id: 'trae', label: 'Trae', commands: ['trae'], args: VS_CODE_ARGS },
  { id: 'zed', label: 'Zed', commands: ['zed', 'zeditor'] },
  { id: 'idea', label: 'IntelliJ IDEA', commands: ['idea'] },
  { id: 'webstorm', label: 'WebStorm', commands: ['webstorm'] },
  { id: 'pycharm', label: 'PyCharm', commands: ['pycharm'] },
  { id: 'goland', label: 'GoLand', commands: ['goland'] },
  { id: 'phpstorm', label: 'PhpStorm', commands: ['phpstorm'] },
  { id: 'rider', label: 'Rider', commands: ['rider'] },
  { id: 'clion', label: 'CLion', commands: ['clion'] },
  { id: 'rubymine', label: 'RubyMine', commands: ['rubymine'] },
  { id: 'rustrover', label: 'RustRover', commands: ['rustrover'] },
]

export interface InstalledEditor {
  id: string
  label: string
}

/** Extensions a Windows command may carry; Unix commands carry none. */
const SUFFIXES = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']

async function findCommand(command: string, pathEnv: string): Promise<string | null> {
  for (const dir of pathEnv.split(delimiter)) {
    // An empty or relative entry would resolve against whatever folder Ari runs in.
    if (!/^(?:[A-Za-z]:[\\/]|[\\/])/.test(dir)) continue
    for (const suffix of SUFFIXES) {
      const file = join(dir, command + suffix)
      const usable = await access(file, constants.X_OK)
        .then(() => stat(file))
        .then((info) => info.isFile())
        .catch(() => false)
      if (usable) return file
    }
  }
  return null
}

async function locate(editor: EditorDefinition, pathEnv: string): Promise<string | null> {
  for (const command of editor.commands) {
    const file = await findCommand(command, pathEnv)
    if (file !== null) return file
  }
  return null
}

/** The editors installed on this machine, in the order they are offered. */
export async function installedEditors(pathEnv: string): Promise<InstalledEditor[]> {
  const found = await Promise.all(EDITORS.map((editor) => locate(editor, pathEnv)))
  return EDITORS.flatMap((editor, index) =>
    found[index] ? [{ id: editor.id, label: editor.label }] : [],
  )
}

export interface EditorLaunch {
  file: string
  args: string[]
  /** `args` is already a quoted command line for cmd.exe. */
  verbatim: boolean
}

/**
 * How to start `file` on `folder`. A Windows `.cmd` shim only runs through
 * cmd.exe, which expands `%` even inside quotes, so a folder holding one of
 * those characters is refused rather than guessed at.
 */
export function editorLaunch(
  file: string,
  flags: readonly string[],
  folder: string,
  commandProcessor = process.env['ComSpec'] ?? 'cmd.exe',
): EditorLaunch | null {
  const extension = extname(file).toLowerCase()
  if (extension !== '.cmd' && extension !== '.bat')
    return { file, args: [...flags, folder], verbatim: false }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f"%]/.test(file + folder)) return null
  // A trailing backslash would escape the closing quote once the shim re-parses it.
  const target = folder.replace(/\\+$/, (slashes) => slashes + slashes)
  const line = [`"${file}"`, ...flags, `"${target}"`].join(' ')
  return { file: commandProcessor, args: ['/d', '/s', '/c', `"${line}"`], verbatim: true }
}

/** Opens `folder` in an installed editor. Resolves with the reason when it cannot. */
export async function openInEditor(
  id: string,
  folder: string,
  env: NodeJS.ProcessEnv,
  pathEnv: string,
): Promise<{ opened: true } | { opened: false; reason: string }> {
  const editor = EDITORS.find((entry) => entry.id === id)
  const file = editor ? await locate(editor, pathEnv) : null
  if (!editor || file === null)
    return { opened: false, reason: 'That editor is no longer installed.' }
  const launch = editorLaunch(file, editor.args ?? [], folder)
  if (launch === null)
    return {
      opened: false,
      reason: `${editor.label} cannot open a folder with % or quotes in its path.`,
    }
  return new Promise((resolve) => {
    const child = spawn(launch.file, launch.args, {
      cwd: folder,
      env,
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
    })
    child.once('error', (error) =>
      resolve({ opened: false, reason: `${editor.label} did not start: ${error.message}` }),
    )
    child.once('spawn', () => {
      child.unref()
      resolve({ opened: true })
    })
  })
}
