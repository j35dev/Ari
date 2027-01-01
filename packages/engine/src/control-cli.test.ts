import { describe, expect, it } from 'vitest'
import { controlCliApproval, isSafeControlCommand } from './control-cli'

const orchestrationCommands = [
  'ari session integrate sess_1 --snapshot abc --key i --json',
  'ari session destroy sess_1 --key d --json',
  'ari session delete sess_1 --key d --json',
  'ari session answer sess_1 --input input_1 "Use the shared parser" --key a --json',
  'ari routine add --in 10 --prompt "Check the worker" --key r --json',
  'ari routine list --json',
  'ari routine ls --json',
  'ari routine rm routine_1 --json',
  'ari routine remove routine_1 --json',
  'ari project default proj_1 --agent claude --model opus',
  'ari project lead proj_1 --agent codex --model gpt --effort high',
  'ari project lead proj_1 --reset',
  'ari session switch sess_1 --agent codex --model gpt --effort high',
  'ari session spawn --project proj_1 --title Research --prompt Inspect',
  'ari task integrate --params \'{"taskId":"task_1","resultId":"result_1","snapshotCommit":"abc"}\' --key i',
  'ari orchestration integrate --params \'{"taskId":"task_1","resultId":"result_1","snapshotCommit":"abc"}\' --key i',
  'ari task routine.add --params \'{"prompt":"Check the worker","at":1234}\' --key r',
  'ari orchestration routine.remove --params \'{"routineId":"routine_1"}\' --key r',
]

const outputAndChainCommands = [
  'ari env && ari agents --json',
  'ari session spawn --title A --agent codex --key a --json || ari session spawn --help',
  'ari session diff sess_1 --stat --json | tail -n 20',
  '"$ARI_CLI" --skill 2>&1 | head -100',
  'ari env 2>&1',
  'ari env | head',
  'ari env | head -n 20',
  'ari env | tail',
  'ari env | tail -20',
  'ari session integrate sess_1 --snapshot abc --key i --json 2>&1 | head -n 20 && ari session destroy sess_1 --key d --json',
]

describe('isSafeControlCommand', () => {
  it.each([
    ...orchestrationCommands,
    ...outputAndChainCommands,
    'ari env --json',
    'ari agents --json',
    'ari --skill',
    '"$ARI_CLI" --skill',
    'ari.cmd session status --json',
    'ari session spawn --agent claude --model claude-haiku-5-5 --role research --json --key essay-1 --title "Essay on tides" --prompt "Write a 3000 word essay. Use no tools; say \\"done\\"."',
    "ari session prompt sess_1 'Run `pnpm test` and report $? to me' --key p-1 --json",
    'ari session prompt sess_1 "Read the notes about &&, ||, and |" --key p-2 --json',
    'ari session wait --children sess_a,sess_b --any --timeout 600 --json',
    'ari parent message "Which API should I target?" --key q-1 --json',
    'ari theme schema --json',
    'ari theme install --file one-piece/theme.json --key one-piece-1 --json',
    'ari theme remove custom:one-piece --json',
    'ari theme reset --json',
    'ari widget schema --json',
    'ari widget validate --file weather/widget.json --json',
    'ari widget remove widget:weather --json',
    'ari frontend guide',
    'ari frontend list --json',
    'ari frontend restore --json',
    // Real assignments run to several lines; inside quotes that is only text.
    'ari session spawn --title "Parser" --agent codex --key p-1 --json --prompt "Fix the parser.\n\nScope: src/parse.\n- add tests\n- report changed files"',
  ])('allows %s', (command) => {
    expect(isSafeControlCommand(command)).toBe(true)
  })

  it.each([
    // Not Ari, or Ari doing something that still deserves a prompt.
    'git status',
    'ari skill install claude',
    'ari skill install claude | head -n 20',
    'ari env && ari skill install claude',
    'ari',
    'ari session',
    'ari routine unknown',
    'ari project unknown',
    'ari task unknown',
    // Theme commands that change what is on screen or capture it.
    'ari theme install --file one-piece/theme.json --preview --key one-piece-1 --json',
    'ari theme install --file one-piece/theme.json "--preview" --json',
    'ari theme preview custom:one-piece --json',
    'ari theme screenshot --json',
    'ari theme screenshot --out /tmp/shot.png --json',
    // A widget is a running page in the window, so adding one asks.
    'ari widget install --file weather/widget.json --json',
    // These run code from the copy, replace the window, delete work or capture the screen.
    'ari frontend create focus --name "Focus"',
    'ari frontend build focus --json',
    'ari frontend check focus',
    'ari frontend update focus',
    'ari frontend use focus',
    'ari frontend remove focus',
    'ari frontend screenshot --json',
    // Other commands, however they are attached.
    'ari env; rm -rf .',
    'ari env && rm -rf .',
    'ari env || rm -rf .',
    'ari env | sh',
    'ari env | head -n 20 /etc/passwd',
    'ari env | head -n 20 | tail -n 10',
    'ari env & calc',
    'ari env\nrm -rf .',
    'ari session prompt sess_1 "first line\nsecond" --key k\nrm -rf .',
    'ari env > ~/.bashrc',
    'ari session read sess_1 --json < /etc/passwd',
    // Expansion and substitution, including inside double quotes.
    'ari session prompt sess_1 "$(cat ~/.ssh/id_rsa)" --key k',
    'ari session prompt sess_1 "`whoami`" --key k',
    'ari session prompt sess_1 $HOME --key k',
    'ari session read ../*',
    // Quoting tricks that end the string earlier than it looks.
    'ari session prompt sess_1 "a\\\\" ; rm -rf x ; echo "b" --key k',
    'ari session prompt sess_1 "unterminated',
    // Something else answering to the name.
    './ari env',
    'ARI_CLI=evil "$ARI_CLI" env',
  ])('leaves %s to the user', (command) => {
    expect(isSafeControlCommand(command)).toBe(false)
  })
})

describe('controlCliApproval', () => {
  const options = [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'no', name: 'Deny', kind: 'reject_once' },
  ]
  const request = (fields: Record<string, unknown> = {}) => ({
    toolName: 'Bash',
    summaryJson: JSON.stringify({ command: 'ari session status --json', description: 'Check' }),
    options,
    ...fields,
  })

  it('answers a safe Bash request with the allow-once option', () => {
    expect(controlCliApproval(request())).toBe('once')
  })

  it('declines other tools, other commands, malformed requests and requests without a one-time grant', () => {
    expect(controlCliApproval(request({ toolName: 'PowerShell' }))).toBeNull()
    expect(controlCliApproval(request({ toolName: 'Ari delegation' }))).toBeNull()
    expect(
      controlCliApproval(request({ summaryJson: JSON.stringify({ command: 'rm -rf .' }) })),
    ).toBeNull()
    expect(controlCliApproval(request({ summaryJson: 'not json' }))).toBeNull()
    expect(controlCliApproval(request({ summaryJson: JSON.stringify({ command: 7 }) }))).toBeNull()
    expect(
      controlCliApproval(
        request({ options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }] }),
      ),
    ).toBeNull()
  })
})

describe('Aria commands', () => {
  it('runs project and session lookups without a prompt', () => {
    expect(isSafeControlCommand('ari project ask proj_1 "Fix login" --key login')).toBe(true)
    expect(
      isSafeControlCommand(
        'ari project create --name "Garden planner" --path "D:/Projects/garden" --key garden',
      ),
    ).toBe(true)
    expect(isSafeControlCommand('ari projects --json')).toBe(true)
    expect(isSafeControlCommand('ari machines "my box" --json')).toBe(true)
    expect(isSafeControlCommand('ari sessions --query "login bug" --active --json')).toBe(true)
  })
})

describe('bot commands', () => {
  it.each([
    'ari bot list --json',
    'ari bot memory',
    'ari bot remember "The user ships on Fridays."',
    'ari bot forget f001',
    'ari bot routine add --name "Morning" --daily 09:00 --days mon,fri --prompt "Summarise open PRs" --quiet',
    'ari bot routine add --name Hourly --every 2h --prompt "Check CI"',
    'ari bot routine list',
    'ari bot routine pause r001',
    'ari bot routine resume r001',
    'ari bot routine remove r001 && ari bot routine list',
    'ari bot create --name Scout --role "Finds news" --agent claude --model opus --key scout-1 --json',
    'ari bot update bot_abc123 --instructions "Keep it short." --key u1',
    'ari bot ask bot_abc123 "Find the release notes." --wait --key ask-1 --json',
    'ari bot remember --bot bot_abc123 "Weekly digests"',
    'ari bot routine list --bot bot_abc123',
    'ari bot team list --json',
    'ari bot team show team_abc123',
    'ari bot team create --name Launch --bots bot_abc123,bot_def456 --key t1 --json',
    'ari bot team update team_abc123 --remove bot_abc123 --lead none',
    'ari bot team ask team_abc123 "@Scout go" --wait && ari bot team stop team_abc123',
    'ari bot team wait team_abc123 --timeout 60',
  ])('runs %s without a prompt', (command) => {
    expect(isSafeControlCommand(command)).toBe(true)
  })
  it.each([
    'ari bot',
    'ari bot delete x',
    'ari bot rm bot_abc123 --key d1',
    'ari bot team',
    'ari bot team delete team_abc123 --key d1',
    'ari bot team rm team_abc123',
    'ari bot routine',
    'ari bot routine nuke r001',
    'ari bot remember $(cat ~/.ssh/id_rsa)',
  ])('still asks for %s', (command) => {
    expect(isSafeControlCommand(command)).toBe(false)
  })
})

describe('chief commands', () => {
  it.each([
    'ari chief list --json',
    'ari chief create --project proj_1 --name Morgan --agent claude --model opus --max-agents 3 --key c1 --json',
    'ari chief update chief_abc123 --instructions "Small pull requests." --key u1',
    'ari chief ask chief_abc123 "Fix the login page" --wait --key a1 --json',
  ])('runs %s without a prompt', (command) => {
    expect(isSafeControlCommand(command)).toBe(true)
  })
  it.each([
    'ari chief',
    'ari chief remove chief_abc123 --key r1',
    'ari chief nuke chief_abc123',
    'ari chief ask chief_abc123 $(cat ~/.ssh/id_rsa)',
  ])('still asks for %s', (command) => {
    expect(isSafeControlCommand(command)).toBe(false)
  })
})
