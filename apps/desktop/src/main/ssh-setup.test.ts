// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { approveScript, CHECK_SCRIPT, setupScript, shellQuote } from './ssh-scripts'
import { findRelease, isOlder, setupFailure, SshSetup, type AriRelease } from './ssh-setup'
import { sshFailure, type SshTunnels } from './ssh-tunnel'
import { parseSshAddress } from './ssh-address'

const release: AriRelease = {
  version: '0.6.0',
  appImage: { url: 'https://release/Ari.AppImage', sha512: 'a'.repeat(128), bytes: 1000 },
  deb: { url: 'https://release/Ari-0.6.0.deb', sha512: 'b'.repeat(128), bytes: 500 },
}
const lines = (values: Record<string, string>, missing: string[] = []): string =>
  [
    'Welcome to the box',
    ...Object.entries(values).map(([name, value]) => `ari:${name}=${value}`),
    ...missing.map((item) => `ari:missing=${item}`),
    '',
  ].join('\n')
const linux = {
  system: 'Linux x86_64',
  home: '/home/dev',
  distro: 'ubuntu 24.04',
  name: 'Ubuntu 24.04.5 LTS',
  uid: '1000',
  by: '',
  status: '',
  apt: '1',
  sandbox: 'ok',
  done: '1',
}
const ready = (version: string, working = 0, waiting = 0): string =>
  JSON.stringify({ ok: true, result: { ready: true, version, port: 8787, working, waiting } })

/** A computer that answers with `stdout`, and remembers every script it was sent. */
function setup(stdout: string, find = async () => release) {
  const scripts: string[] = []
  const ssh = new SshSetup({
    version: '0.6.0',
    release: vi.fn(find),
    tunnels: {
      run: async (_origin, script, options) => {
        scripts.push(script)
        for (const line of stdout.split('\n')) options?.onLine?.(line)
        return { code: 0, stdout, stderr: '' }
      },
    },
  })
  return { ssh, scripts }
}
const check = (values: Record<string, string>, missing?: string[]) =>
  setup(lines({ ...linux, ...values }, missing)).ssh.check('my-server')
const options = { install: true, stopSessions: false, withoutSandbox: false }
const failed = (code: string, install = true, values: Record<string, string> = {}) =>
  setup(lines({ home: '/home/dev', ...values, fail: code }))
    .ssh.prepare('ssh://my-server', { ...options, install })
    .then(
      () => null,
      (error: unknown) => setupFailure(error),
    )

describe('what a check finds', () => {
  it('only looks: a check sends the read-only script and nothing else', async () => {
    const { ssh, scripts } = setup(lines(linux))
    expect(await ssh.check('my-server')).toMatchObject({
      address: 'ssh://my-server',
      system: 'Ubuntu 24.04.5 LTS',
      installed: null,
      usable: false,
      running: false,
      install: { version: '0.6.0', bytes: 1000, command: null },
      needs: null,
      sandbox: 'ok',
    })
    expect(scripts).toEqual([CHECK_SCRIPT])
    expect(CHECK_SCRIPT).not.toMatch(
      /apt-get install|mkdir|rm -|curl -f|systemctl (re)?start|serve/,
    )
  })

  it('names missing packages and the one command that adds them', async () => {
    const found = await check({ sandbox: 'profile' }, ['xvfb', 'libasound.so.2', 'curl', 'evil;id'])
    expect(found.needs?.names).toEqual(['Xvfb', 'ALSA', 'curl', 'a sandbox permission'])
    expect(found.needs?.command).toBe(
      `sudo apt-get update && sudo apt-get install -y --no-install-recommends xvfb libasound2t64 curl ca-certificates && printf '%s\\n' 'abi <abi/4.0>,' 'profile ari-host "/home/dev/.local/share/ari-host/*/ari" flags=(unconfined) { userns, }' | sudo tee /etc/apparmor.d/ari-host >/dev/null && sudo apparmor_parser -r /etc/apparmor.d/ari-host`,
    )
    expect((await check({ distro: 'debian 12' }, ['libasound.so.2'])).needs?.command).toMatch(
      /libasound2$/,
    )
    expect((await check({ distro: 'debian 13' }, ['libasound.so.2'])).needs?.command).toMatch(
      /libasound2t64$/,
    )
    expect((await check({ uid: '0' }, ['xvfb'])).needs?.command).not.toContain('sudo')
    expect((await check({ apt: '', distro: 'fedora 43' }, ['xvfb'])).needs).not.toBeNull()
  })

  it('never puts an odd home folder into a command for root', async () => {
    await expect(check({ sandbox: 'profile', home: "/home/x'; id; '" })).rejects.toThrow(
      /unusual name/,
    )
  })

  it.each([
    [{ system: 'Darwin arm64' }, /runs Darwin arm64/],
    [{ system: 'Linux aarch64' }, /runs Linux aarch64/],
    [{ musl: '1' }, /without glibc/],
    [{ system: '' }, /did not run a shell command/],
    [{ foreign: '1' }, /already runs on my-server, but for another user/],
  ])('refuses %j', async (values, message) => {
    await expect(check(values)).rejects.toThrow(message)
  })

  it('reuses an Ari that is installed and running, whoever started it', async () => {
    const { ssh } = setup(
      lines({
        ...linux,
        by: 'system',
        version: '0.6.0',
        service: '1',
        status: ready('0.6.0', 1, 1),
      }),
    )
    expect(await ssh.check('instabox-demo')).toMatchObject({
      installed: { by: 'system', version: '0.6.0' },
      usable: true,
      running: true,
      sessions: 2,
      install: null,
      needs: null,
    })
  })

  it('updates a system package only through its service, and otherwise shows the command', async () => {
    const old = { by: 'system', version: '0.5.0', status: ready('0.5.0') }
    expect((await check({ ...old, service: '1', sudo: '1' })).install).toEqual({
      version: '0.6.0',
      bytes: 500,
      command: null,
    })
    expect((await check({ ...old, service: '1' })).install?.command).toBe(
      'curl -fLO https://release/Ari-0.6.0.deb && sudo apt-get install -y ./Ari-0.6.0.deb && sudo systemctl restart ari-instabox',
    )
    expect((await check(old)).install?.command).not.toContain('systemctl')
    expect(await check({ by: 'system', version: '0.4.9' })).toMatchObject({ usable: false })
  })

  it('offers no older version, and still connects when this Ari has no release', async () => {
    expect((await check({ by: 'ari', version: '0.7.0' })).install).toBeNull()
    const gone = async () => Promise.reject(new Error('none'))
    const older = setup(lines({ ...linux, by: 'ari', version: '0.5.0' }), gone)
    expect(await older.ssh.check('box')).toMatchObject({ usable: true, install: null })
    await expect(setup(lines(linux), gone).ssh.check('box')).rejects.toThrow('none')
  })
})

describe('a computer that is asleep', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  const asleep = () =>
    sshFailure(parseSshAddress('ssh://box'), { code: 255, stdout: '', stderr: 'Connection reset' })
  const sleeper = () => {
    vi.useFakeTimers()
    const run = vi.fn<SshTunnels['run']>(async () => Promise.reject(asleep()))
    return {
      run,
      ssh: new SshSetup({ version: '0.6.0', tunnels: { run }, release: async () => release }),
    }
  }

  it('is checked again until it is awake, and says so meanwhile', async () => {
    const { run, ssh } = sleeper()
    const found = ssh.check('box')
    await vi.advanceTimersByTimeAsync(2_500)
    expect(run).toHaveBeenCalledTimes(2)
    expect(ssh.progress('ssh://box')).toEqual({ step: 'connect', percent: null, waking: true })
    run.mockResolvedValue({ code: 0, stdout: lines(linux), stderr: '' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await found).toMatchObject({ address: 'ssh://box' })
    expect(ssh.progress('ssh://box')).toBeNull()
    expect(ssh.cancel('ssh://box')).toBe(false)
  })

  it('gives up after about 90 seconds', async () => {
    const { ssh } = sleeper()
    const failure = ssh.check('box').catch((error: unknown) => setupFailure(error))
    await vi.advanceTimersByTimeAsync(92_000)
    expect(await failure).toMatchObject({ step: 'connect', command: 'ssh box' })
  })

  it('is left alone once the wait is cancelled', async () => {
    const { run, ssh } = sleeper()
    const failure = ssh.wake('ssh://box').catch((error: unknown) => setupFailure(error))
    await vi.advanceTimersByTimeAsync(2_500)
    expect(ssh.cancel('ssh://box')).toBe(true)
    expect(await failure).toMatchObject({ message: 'Cancelled.' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run).toHaveBeenCalledTimes(2)
    expect(run.mock.calls[0]![2]?.signal?.aborted).toBe(true)
  })

  it('never gets a setup script twice', async () => {
    const { run, ssh } = sleeper()
    await expect(ssh.prepare('ssh://box', options)).rejects.toThrow(/could not connect/)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('a setup that stops', () => {
  it.each([
    ['disk', 'connect', /disk of my-server is full/],
    ['downloader', 'download', /neither curl nor wget/],
    ['download', 'download', /internet connection/],
    ['checksum', 'verify', /does not match the checksum.*not run/],
    ['unpack', 'unpack', /could not be unpacked/],
    ['libraries', 'check', /System packages .* missing/],
    ['busy', 'stop', /Sessions are working.*nothing was stopped/],
    ['foreign', 'check', /another user/],
    ['package', 'check', /left alone/],
    ['sudo', 'stop', /sudo is not available there without a password/],
    ['constructor', 'start', /did not start/],
  ])('names %s', async (code, step, message) => {
    expect(await failed(code)).toMatchObject({
      step,
      message: expect.stringMatching(message) as string,
      sandbox: false,
    })
  })

  it('gives the command for root, or the choice to go without the sandbox', async () => {
    expect((await failed('sandbox-profile'))?.command).toContain('apparmor_parser -r')
    expect((await failed('sandbox-profile', true, { home: '/a b' }))?.command).toBeNull()
    expect(await failed('sandbox-blocked')).toMatchObject({ sandbox: true, command: null })
    expect(await failed('sandbox-root')).toMatchObject({ sandbox: true })
    expect((await failed('sudo', false))?.command).toBe('sudo systemctl start ari-instabox')
  })

  it('reports the step a lost connection ended in, and the download as it grows', async () => {
    const seen: unknown[] = []
    const { ssh } = setup(lines({ step: 'download', bytes: '420' }))
    const report = vi.spyOn(ssh, 'report')
    await expect(ssh.prepare('ssh://box', options)).rejects.toMatchObject({ step: 'download' })
    for (const [, progress] of report.mock.calls) seen.push(progress)
    expect(seen).toContainEqual({ step: 'download', percent: 42 })
  })

  it.each([
    ['Host key verification failed.', /does not know the host key/, 'ssh -p 2222 dev@box'],
    ['REMOTE HOST IDENTIFICATION HAS CHANGED!', /has changed/, null],
    ['Permission denied (publickey,password).', /asks for a password/, 'ssh -p 2222 dev@box'],
    ['Connection timed out', /could not connect/, 'ssh -p 2222 dev@box'],
  ])('names SSH saying %j', (stderr, message, command) => {
    const error = sshFailure(parseSshAddress('ssh://dev@box:2222'), {
      code: 255,
      stdout: '',
      stderr,
    })
    expect(setupFailure(error)).toMatchObject({
      step: 'connect',
      message: expect.stringMatching(message) as string,
      command,
    })
  })
})

describe('the release', () => {
  const yml = (sha = Buffer.alloc(64, 7).toString('base64')) =>
    `version: 0.6.0\nfiles:\n  - url: Ari-0.6.0.AppImage\n    sha512: ${sha}\n    size: 10\n    blockMapSize: 3\n  - url: Ari-0.6.0.deb\n    sha512: ${sha}\n    size: 20\npath: Ari-0.6.0.AppImage\n`
  const answer = (status: number, text = '') =>
    vi.fn(async () => new Response(text, { status })) as unknown as typeof fetch

  it('is exactly this version, with its published checksums', async () => {
    const fetched = answer(200, yml())
    expect(await findRelease('0.6.0', fetched)).toMatchObject({
      appImage: { sha512: '07'.repeat(64), bytes: 10 },
      deb: { sha512: '07'.repeat(64), bytes: 20 },
    })
    expect(fetched).toHaveBeenCalledWith(
      'https://github.com/j35dev/Ari/releases/download/v0.6.0/latest-linux.yml',
      expect.anything(),
    )
  })

  it('is never guessed', async () => {
    await expect(findRelease('0.6.1', answer(404))).rejects.toThrow(/no published release/)
    await expect(findRelease('0.6.0', answer(200, yml('short')))).rejects.toThrow(/no published/)
    const unused = answer(200, yml())
    await expect(findRelease('0.6.0-dev', unused)).rejects.toThrow(/no published release/)
    expect(unused).not.toHaveBeenCalled()
    await expect(findRelease('0.6.0', answer(500))).rejects.toThrow(/could not read the checksums/)
  })

  it('compares versions by number', () => {
    expect(isOlder('0.9.0', '0.10.0')).toBe(true)
    expect(isOlder('1.0.0', '0.10.0')).toBe(false)
    expect(isOlder('0.6.0', '0.6.0')).toBe(false)
    expect(isOlder(null, '0.6.0')).toBe(false)
  })
})

it('quotes every value a script carries', () => {
  const nasty = `a'b"$(id)\`id\`\n;rm`
  const quoted = shellQuote(nasty)
  expect(quoted).toBe(`'a'\\''b"$(id)\`id\`\n;rm'`)
  expect(approveScript({ invitationId: nasty, code: nasty, allowTerminal: true })).toContain(
    `--invitation ${quoted} --code ${quoted} --allow-terminal`,
  )
  const script = setupScript({
    install: { ...release, appImage: { url: nasty, sha512: nasty } },
    stopSessions: false,
    withoutSandbox: false,
  })
  expect(script).toContain(`\napp_url=${quoted}\napp_sha=${quoted}\n`)
})
