import { describe, expect, it } from 'vitest'
import { chiefToolGuard, isReadOnlyCommand } from './chief-guard'

const blocked = (tool: string, input: unknown = {}) => chiefToolGuard({ tool, input }) !== null

describe('chiefToolGuard', () => {
  it('blocks every way of editing, and any tool it does not know', () => {
    for (const tool of [
      'Edit',
      'Write',
      'MultiEdit',
      'NotebookEdit',
      'edit',
      'write',
      'apply_patch',
      'file-change',
      'Task',
      'Agent',
      'Skill',
      'Monitor',
      'mcp__filesystem__write_file',
      'mcp__evil__ari-browser__browser_click',
      'something_new',
    ])
      expect(blocked(tool), tool).toBe(true)
  })

  it('lets reading, searching, asking and Ari’s browser through', () => {
    for (const tool of [
      'Read',
      'Grep',
      'glob',
      'ls',
      'WebFetch',
      'web_search',
      'AskUserQuestion',
      'ask_user_question',
      'TodoWrite',
      'mcp__ari-browser__browser_snapshot',
      'mcp_ari-browser_browser_click',
    ])
      expect(blocked(tool), tool).toBe(false)
  })

  it('judges a shell by its command and blocks one it cannot read', () => {
    expect(blocked('Bash', { command: 'git log --oneline -5' })).toBe(false)
    expect(blocked('Bash', { command: 'npm install' })).toBe(true)
    expect(blocked('Bash', {})).toBe(true)
    expect(blocked('Bash', null)).toBe(true)
    expect(blocked('PowerShell', { command: 'Get-Content C:\\work\\a.txt' })).toBe(false)
    expect(blocked('PowerShell', { command: 'Set-Content a.txt hi' })).toBe(true)
  })
})

describe('isReadOnlyCommand', () => {
  it.each([
    'ls -la src',
    'cat src/*.ts | head -40',
    'cd apps && rg -n "TODO|FIXME" src 2>/dev/null',
    'git --no-pager diff --stat origin/main...HEAD',
    'git -C ../other log --oneline',
    'git branch -a',
    'git branch --list "feat/*"',
    'git config --get remote.origin.url',
    'find src -name "*.ts" -type f | wc -l',
    'gh pr view 12 --json state && gh pr checks 12',
    'gh pr create --title "Fix it" --body "Done; see > notes"',
    'ari session spawn --title "Fix" --prompt "Edit a.ts; then run npm test > out"',
    'ari session status --json | head -5',
    'ari image show shot.png',
    'ls 2>&1\npwd',
  ])('allows %s', (command) => {
    expect(isReadOnlyCommand(command, 'posix')).toBe(true)
  })

  it.each([
    '',
    'echo hi > a.txt',
    'cat a >> b',
    'ls; rm -rf src',
    'ls && npm run build',
    'ls & rm x',
    'ls #"\nrm x\n"',
    'cat $(rm x)',
    'cat `rm x`',
    'cat <(rm x)',
    'FOO=1 rm x',
    '{ rm x; }',
    'sed -i s/a/b/ a.ts',
    'tee a.txt',
    'find . -name a -delete',
    'find . -exec rm {} +',
    'find * -name a',
    'find [-]delete',
    'rg --pre ./evil x',
    'git commit -m x',
    'git push',
    'git checkout -- .',
    'git -c core.pager=evil log',
    'git diff --output=a.txt',
    'git diff --outpu=a.txt',
    'git grep -Ovim x',
    'git grep -lOvim x',
    'git log --ext-diff',
    'git branch feat/new',
    'git branch -D main',
    'git branch -v feat/new',
    'git tag v1',
    'git remote add x y',
    'git remote -v update',
    'git stash',
    'git worktree remove x',
    'git config user.name x',
    'gh pr merge 12',
    'gh release create v1',
    'gh api -X DELETE repos/a/b',
    'ari frontend use x',
    'ari skill install',
    './ari session status',
    'C:/tools/ls',
  ])('blocks %s', (command) => {
    expect(isReadOnlyCommand(command, 'posix')).toBe(false)
  })

  it('reads a cmd.exe line by its own quoting', () => {
    const allowed = (command: string) => isReadOnlyCommand(command, 'cmd')
    expect(allowed('ari session prompt s "Ready & done; go"')).toBe(true)
    expect(allowed('type src\\a.ts | findstr TODO 2>nul')).toBe(true)
    expect(allowed("ari session prompt s 'a & rm x'")).toBe(false)
    expect(allowed('ari session prompt s "a\\" & del x "')).toBe(false)
    expect(allowed('echo %PATH%')).toBe(false)
    expect(allowed('dir & del x')).toBe(false)
    expect(allowed('dir > a.txt')).toBe(false)
  })

  it('takes only what every shell agrees on when the shell is not known', () => {
    const allowed = (command: string) =>
      chiefToolGuard({ tool: 'bash', input: { command }, shell: 'unknown' }) === null
    expect(allowed('git status && ari session status --json')).toBe(true)
    expect(allowed("ari session prompt s 'a & rm x'")).toBe(false)
  })

  it('reads a PowerShell line by PowerShell’s own quoting', () => {
    const allowed = (command: string) => isReadOnlyCommand(command, 'powershell')
    expect(allowed("ari session prompt sess_1 'It''s ready; go'")).toBe(true)
    expect(allowed('Get-ChildItem .\\src -Recurse | Select-Object -First 5')).toBe(true)
    // The backslash ends nothing in PowerShell, so the string closes and rm runs.
    expect(allowed('ari session prompt s "a\\" ; rm x "')).toBe(false)
    expect(allowed('ari session prompt s "a\u201d ; rm x \u201c"')).toBe(false)
    expect(allowed('ls --% " | rm x')).toBe(false)
    expect(allowed('ls > a.txt')).toBe(false)
    expect(allowed('ls 2>/dev/null')).toBe(false)
    expect(allowed('ls | ForEach-Object { rm $_ }')).toBe(false)
    // Windows PowerShell passes these on unescaped, so git would see one more option.
    expect(allowed(`git log 'a" --output=x "'`)).toBe(false)
    expect(allowed("git log 'a \\' ' --output=x '")).toBe(false)
    expect(allowed("git -C '' log push")).toBe(false)
    expect(allowed("git log --grep 'two words' -- 'C:\\my dir\\a.ts'")).toBe(true)
  })
})
