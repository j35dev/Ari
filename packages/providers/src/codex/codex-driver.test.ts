import { describe, expect, it } from 'vitest'
import type { AdapterSession } from '../driver'
import { buildCodexArgs, unwrapCodexCommand } from './codex-driver'

const base: AdapterSession = {
  sessionId: 'sess_1',
  workspacePath: 'D:\\proj',
  prompt: 'do the thing',
  modelId: null,
  permissionMode: 'ask',
  resumeOf: null,
}

describe('buildCodexArgs', () => {
  it('uses exec --json with repo check skipped', () => {
    const args = buildCodexArgs(base)
    expect(args.slice(0, 5)).toEqual([
      '--ask-for-approval',
      'on-request',
      'exec',
      '--json',
      '--skip-git-repo-check',
    ])
    expect(args[args.length - 1]).toBe('-')
    expect(args).not.toContain(base.prompt)
  })

  it('maps permission modes to sandbox/approval flags', () => {
    expect(buildCodexArgs({ ...base, permissionMode: 'ask' })).toEqual(
      expect.arrayContaining(['--ask-for-approval', 'on-request']),
    )
    expect(buildCodexArgs({ ...base, permissionMode: 'allow-edits' })).toEqual(
      expect.arrayContaining(['--sandbox', 'workspace-write']),
    )
    expect(buildCodexArgs({ ...base, permissionMode: 'full' })).toEqual(
      expect.arrayContaining(['--sandbox', 'danger-full-access']),
    )
  })

  it('includes model when provided', () => {
    const args = buildCodexArgs({ ...base, modelId: 'gpt-5.2-codex' })
    expect(args[args.indexOf('--model') + 1]).toBe('gpt-5.2-codex')
  })

  it('passes the picked reasoning level as a config override', () => {
    // `exec` has no --effort flag; the level rides the config key the CLI
    // itself exposes for it, before the trailing prompt.
    const args = buildCodexArgs({ ...base, effort: 'xhigh' })
    expect(args[args.indexOf('-c') + 1]).toBe('model_reasoning_effort=xhigh')
    expect(args[args.length - 1]).toBe('-')
  })

  it('passes a chosen speed as the service tier', () => {
    expect(buildCodexArgs({ ...base, speed: 'priority' })).toContain('service_tier=priority')
  })

  it('omits the reasoning override when no level was picked', () => {
    expect(buildCodexArgs(base)).not.toContain('-c')
    expect(buildCodexArgs({ ...base, effort: null })).not.toContain('-c')
  })

  it('resumes an exec thread when resumeOf is set', () => {
    const args = buildCodexArgs({ ...base, resumeOf: 'thr_old' })
    expect(args.slice(2, 5)).toEqual(['exec', 'resume', 'thr_old'])
    expect(args).toContain('--json')
    expect(args[args.length - 1]).toBe('-')
  })
})

describe('unwrapCodexCommand', () => {
  it.each([
    [`/bin/zsh -lc 'git status'`, { script: 'git status', shell: 'posix' }],
    ['bash -lc ls', { script: 'ls', shell: 'posix' }],
    [`bash -lc 'echo '\\''hi'\\'''`, { script: `echo 'hi'`, shell: 'posix' }],
    [
      `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command 'git log'`,
      { script: 'git log', shell: 'powershell' },
    ],
    [`cmd.exe /c 'dir'`, { script: 'dir', shell: 'cmd' }],
  ])('reads %s', (command, expected) => {
    expect(unwrapCodexCommand(command)).toEqual(expected)
  })
  it.each([
    'git status',
    `python -c 'print(1)'`,
    // More than one word after the flag: what the shell runs is not just the first.
    `bash -lc 'ls' 'rm -rf .'`,
    `bash -lc 'ls'; rm x`,
    'bash -lc "echo $(rm x)"',
  ])('does not claim to know what %s runs', (command) => {
    expect(unwrapCodexCommand(command)).toBeNull()
  })
})
