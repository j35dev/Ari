// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JournalEvent } from '@ari/contracts/events'
import { useTempDirs } from '../testing/temp-dirs'
import { HostActivity } from './host-activity'
import { startHostControl, type HostControl } from './host-control'
import { parseHostLaunch } from './host-launch'

const cli = createRequire(import.meta.url)('../../../resources/cli/host.cjs') as {
  parseHost(argv: string[]): Record<string, unknown>
  runHost(argv: string[], env?: NodeJS.ProcessEnv): Promise<number>
  call(endpoint: string, request: object): Promise<unknown>
}
const tempDir = useTempDirs()
const open: HostControl[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(open.splice(0).map((control) => control.close()))
})
async function control(profile = tempDir('ari-host-')) {
  const handle = vi.fn(async (request: object) => ({ ok: true as const, result: request }))
  const channel = await startHostControl(
    profile,
    handle,
    process.platform === 'win32' ? { path: `\\\\.\\pipe\\ari-host-${randomUUID()}` } : {},
  )
  open.push(channel)
  return { profile, handle, path: channel.path }
}
const raw = (path: string, text: string) =>
  new Promise<string>((resolve) => {
    const socket = connect(path, () => socket.write(text))
    let answer = ''
    socket.on('data', (chunk) => (answer += chunk.toString()))
    socket.on('error', () => undefined)
    socket.on('close', () => resolve(answer))
  })

describe('the host control channel', () => {
  it('answers a known command', async () => {
    const { path, handle } = await control()
    expect(await cli.call(path, { command: 'status' })).toEqual({
      ok: true,
      result: { v: 1, command: 'status' },
    })
    expect(handle).toHaveBeenCalledTimes(1)
  })

  it('refuses agent control frames, a token beside a command, and oversized input', async () => {
    const { path, handle } = await control()
    for (const text of [
      JSON.stringify({ type: 'hello', version: 1, token: 'agent-token' }),
      JSON.stringify({ v: 1, command: 'pair', token: 'agent-token' }),
      JSON.stringify({ v: 1, command: 'approve', invitationId: 'inv_1' }),
      'not json',
      'x'.repeat(20_000),
    ])
      expect(await raw(path, `${text}\n`)).toContain('invalid_request')
    expect(handle).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')(
    'is a socket only this user can open, even in a folder that was open to others',
    async () => {
      const profile = tempDir('ari-host-')
      mkdirSync(join(profile, 'control'))
      chmodSync(join(profile, 'control'), 0o777)
      const { path } = await control(profile)
      expect(statSync(join(profile, 'control')).mode & 0o777).toBe(0o700)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(statSync(path).isSocket()).toBe(true)
    },
  )
})

describe('ari host', () => {
  const output = () => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    return () => JSON.parse(String(write.mock.calls.at(-1)?.[0])) as unknown
  }

  it('refuses to run for an agent', async () => {
    const printed = output()
    const env = { ARI_CONTROL_TOKEN: 'agent-token', ARI_CONTROL_ENDPOINT: 'agent.sock' }
    expect(
      await cli.runHost(['approve', '--invitation', 'inv_1', '--code', 'A', '--json'], env),
    ).toBe(2)
    expect(printed()).toMatchObject({ ok: false, error: { code: 'agent_refused' } })
  })

  it('exits non-zero when no host runs', async () => {
    const printed = output()
    const profile = tempDir('ari-host-')
    expect(await cli.runHost(['status', '--json', '--profile', profile], {})).toBe(5)
    expect(printed()).toMatchObject({ ok: false, error: { code: 'host_not_running' } })
  })

  it('reads its commands strictly', () => {
    expect(
      cli.parseHost(['approve', '--invitation', 'inv_1', '--code', 'AB', '--allow-terminal']),
    ).toMatchObject({
      request: { command: 'approve', invitationId: 'inv_1', code: 'AB', allowTerminal: true },
    })
    expect(cli.parseHost(['serve', '--port', '9000'])).toMatchObject({ port: 9000 })
    for (const argv of [
      ['approve', '--invitation', 'inv_1'],
      ['deny'],
      ['serve', '--port', '0'],
      ['status', '--port', '1'],
      ['pair', 'extra'],
      ['unknown'],
    ])
      expect(() => cli.parseHost(argv)).toThrow()
  })
})

it('starts as a host only when asked, on Linux', () => {
  const argv = ['ari', '--ari-host-port=8787', '--ari-host-profile=/home/dev/.ari-host']
  expect(parseHostLaunch(['ari'], 'linux')).toBeNull()
  expect(() => parseHostLaunch(argv, 'win32')).toThrow(/Linux/)
  expect(() => parseHostLaunch(argv.slice(0, 2), 'linux')).toThrow(/profile/)
})

it('counts working and waiting sessions apart, and moves seq with every change', () => {
  const activity = new HostActivity(() => 1000)
  const push = (sessionId: string, event: object) => {
    const before = activity.summary().seq
    activity.observe(sessionId, event as JournalEvent)
    expect(activity.summary().seq).toBeGreaterThan(before)
  }
  activity.seed(500)
  expect(activity.summary()).toEqual({ working: 0, waiting: 0, seq: 500 })
  push('a', { type: 'turn.started', turnId: '1' })
  push('b', { type: 'turn.started', turnId: '2' })
  expect(activity.summary()).toMatchObject({ working: 2, waiting: 0 })
  push('a', { type: 'approval.requested', approvalId: 'x' })
  expect(activity.summary()).toMatchObject({ working: 1, waiting: 1 })
  push('a', { type: 'approval.responded', approvalId: 'x' })
  push('b', { type: 'input.requested', inputId: 'q' })
  push('b', { type: 'turn.settled', turnId: '2' })
  expect(activity.summary()).toMatchObject({ working: 1, waiting: 0 })
  push('a', { type: 'approval.requested', approvalId: 'y', taskId: 'sub' })
  push('a', { type: 'turn.settled', turnId: '1' })
  expect(activity.summary()).toMatchObject({ working: 0, waiting: 1 })
  push('a', { type: 'background.task.updated', taskId: 'sub', status: 'completed' })
  expect(activity.summary()).toMatchObject({ working: 0, waiting: 0 })
})
