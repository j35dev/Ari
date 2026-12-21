import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { editorLaunch, installedEditors, openInEditor } from './editors'

describe('installedEditors', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ari-editors-'))
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  it('lists only the editors whose command is on PATH', async () => {
    const bin = join(root, 'bin')
    await mkdir(bin)
    const suffix = process.platform === 'win32' ? '.cmd' : ''
    for (const command of ['zed', 'code']) {
      await writeFile(join(bin, command + suffix), '')
      await chmod(join(bin, command + suffix), 0o755)
    }
    // A folder that shares a command's name is not that command.
    await mkdir(join(bin, `cursor${suffix}`))

    expect(await installedEditors([join(root, 'missing'), bin].join(delimiter))).toEqual([
      { id: 'vscode', label: 'VS Code' },
      { id: 'zed', label: 'Zed' },
    ])
  })

  it('ignores relative PATH entries', async () => {
    expect(await installedEditors(['', '.', 'bin'].join(delimiter))).toEqual([])
  })

  it('explains an editor that is not installed', async () => {
    expect(await openInEditor('vscode', root, {}, '')).toEqual({
      opened: false,
      reason: 'That editor is no longer installed.',
    })
  })
})

describe('editorLaunch', () => {
  it('passes the folder as its own argument to a real program', () => {
    expect(editorLaunch('/usr/bin/code', ['--new-window'], '/work/a & b')).toEqual({
      file: '/usr/bin/code',
      args: ['--new-window', '/work/a & b'],
      verbatim: false,
    })
  })

  it('quotes the folder for a Windows shim', () => {
    expect(editorLaunch('C:\\VS Code\\code.cmd', ['--new-window'], 'D:\\a & b', 'cmd.exe')).toEqual(
      {
        file: 'cmd.exe',
        args: ['/d', '/s', '/c', '""C:\\VS Code\\code.cmd" --new-window "D:\\a & b""'],
        verbatim: true,
      },
    )
    expect(editorLaunch('C:\\code.cmd', [], 'D:\\', 'cmd.exe')?.args.at(-1)).toBe(
      '""C:\\code.cmd" "D:\\\\""',
    )
  })

  it.each(['D:\\%PATH%', 'D:\\a"&calc', 'D:\\a\nb'])('refuses %j through a shim', (folder) => {
    expect(editorLaunch('C:\\code.cmd', [], folder)).toBeNull()
  })
})
