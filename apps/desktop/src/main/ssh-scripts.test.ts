// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { approveScript, CHECK_SCRIPT, setupScript, type SetupOptions } from './ssh-scripts'
import { useTempDirs } from './testing/temp-dirs'

const tempDir = useTempDirs()
const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

/** Stands in for Ari: answers `host status`, and serves until it is told to stop. */
const ARI = `#!/bin/sh
version=$(cat "$(dirname "$0")/version")
case "$*" in
  "-e "*) echo 8787 ;;
  *" host status --json") cat "$FAKE/status" 2>/dev/null || { echo '{"ok":false,"error":{"code":"host_not_running"}}'; exit 5; } ;;
  *" host serve "*) echo "serve $version" >>"$FAKE/log"; exec sh "$FAKE/host" "--ari-host-profile=$HOME/.ari-host" "$version" ;;
  *) printf '<%s>' "$@" >>"$FAKE/log"; echo '{"ok":true}' ;;
esac
`
const HOST = `mkdir -p "$HOME/.ari-host"
ln -sfn "box-$$" "$HOME/.ari-host/SingletonLock"
trap 'rm -f "$FAKE/status" "$HOME/.ari-host/SingletonLock"; echo stopped >>"$FAKE/log"; exit 0' TERM
printf '{"ok":true,"result":{"ready":true,"version":"%s","port":8787,"busy":false,"working":0,"waiting":0,"seq":1}}' "$2" >"$FAKE/status"
while :; do sleep 0.1; done
`

/** A Linux account with its own home, package folder, units and commands. */
function box() {
  const dir = tempDir('ari-box-')
  const at = (...parts: string[]) => join(dir, ...parts)
  const write = (path: string, text: string, mode = 0o755) => {
    mkdirSync(dirname(at(path)), { recursive: true })
    writeFileSync(at(path), text)
    chmodSync(at(path), mode)
  }
  const ari = (folder: string, version: string) => {
    write(`${folder}/ari`, ARI)
    write(`${folder}/version`, version)
  }
  const appImage = `#!/bin/sh
echo ran >>"$FAKE/log"
mkdir -p squashfs-root && cp "$FAKE/ari" squashfs-root/ari && echo 0.6.0 >squashfs-root/version
`
  write('ari', ARI)
  write('host', HOST)
  write('Ari.AppImage', appImage)
  write('ari.deb', 'deb')
  mkdirSync(at('home'))
  write('bin/Xvfb', '#!/bin/sh\n')
  write('bin/unshare', '#!/bin/sh\n')
  write('bin/ldconfig', '#!/bin/sh\necho libgtk-3.so.0 libnss3.so libgbm.so.1 libasound.so.2\n')
  write(
    'bin/curl',
    `#!/bin/sh
case "$*" in
  *api/identity*) cat "$FAKE/identity" 2>/dev/null; exit ;;
esac
echo "curl" >>"$FAKE/log"
while [ "$1" != -o ]; do shift; done
cp "$FAKE/$3" "$2"
`,
  )
  write(
    'bin/sudo',
    `#!/bin/sh
[ ! -e "$FAKE/no-sudo" ] || exit 1
shift
[ "$1" != env ] || shift 2
[ "$1" = true ] || echo "sudo $*" | sed 's#/[^ ]*/##g' >>"$FAKE/log"
"$@"
`,
  )
  write(
    'bin/systemctl',
    `#!/bin/sh
case "$1" in
  is-active) [ -e "$FAKE/status" ] ;;
  stop) rm -f "$FAKE/status" ;;
  start) printf '{"ok":true,"result":{"ready":true,"version":"%s","working":0,"waiting":0,"seq":1}}' "$(cat "$FAKE/opt/version")" >"$FAKE/status" ;;
esac
`,
  )
  write(
    'bin/apt-get',
    '#!/bin/sh\n[ ! -e "$FAKE/apt-fails" ] || exit 1\necho 0.6.0 >"$FAKE/opt/version"\n',
  )
  const env = { PATH: `${at('bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: at('home'), FAKE: dir }
  const run = (script: string, extra: NodeJS.ProcessEnv = {}) => {
    const input = script
      .replace('opt=/opt/Ari', `opt=${at('opt')}`)
      .replace('units=/etc/systemd/system', `units=${at('units')}`)
      .replace('apparmor=/etc/apparmor.d/ari-host', `apparmor=${at('profile')}`)
    const { stdout } = spawnSync('sh', ['-s'], {
      input,
      env: { ...env, ...extra },
      encoding: 'utf8',
    })
    return [...stdout.matchAll(/^ari:(\w+)=(.*)$/gm)].map(([, name, value]) => `${name}=${value}`)
  }
  const sha = (file: string) =>
    createHash('sha512')
      .update(readFileSync(at(file)))
      .digest('hex')
  const setup = (options: Partial<SetupOptions> & { update?: boolean } = {}) =>
    run(
      setupScript({
        install: options.update
          ? {
              version: '0.6.0',
              appImage: { url: 'Ari.AppImage', sha512: sha('Ari.AppImage') },
              deb: { url: 'ari.deb', sha512: sha('ari.deb') },
            }
          : null,
        stopSessions: false,
        withoutSandbox: false,
        ...options,
      }),
    )
  const status = (version: string, working = 0) =>
    write(
      'status',
      `{"ok":true,"result":{"ready":true,"version":"${version}","port":8787,"busy":${working > 0},"working":${working},"waiting":0,"seq":1}}`,
    )
  const log = () => (existsSync(at('log')) ? readFileSync(at('log'), 'utf8') : '')
  stops.push(() => {
    try {
      process.kill(Number(readlinkSync(at('home/.ari-host/SingletonLock')).split('-').at(-1)))
    } catch {
      /* Nothing was left running. */
    }
  })
  return { at, write, ari, run, setup, status, log, sha, env }
}
/** As InstaADE leaves it: the package, a system service, a wrapper, a start script and a probe. */
function instabox(version: string) {
  const computer = box()
  const files = {
    'units/ari-instabox.service': '[Service]\nRestart=on-failure\nKillMode=mixed\n',
    'home/.local/share/ari-instabox/ari': '#!/bin/sh\n',
    'home/.local/share/ari-instabox/start': '#!/bin/bash -l\n',
    'activity.d/ari': '#!/bin/sh\n',
  }
  computer.ari('opt', version)
  for (const [path, text] of Object.entries(files)) computer.write(path, text)
  const untouched = () => {
    for (const [path, text] of Object.entries(files))
      expect(readFileSync(computer.at(path), 'utf8')).toBe(text)
    expect(existsSync(computer.at('home/.local/share/ari-host'))).toBe(false)
    expect(computer.log()).not.toContain('serve')
  }
  return { ...computer, untouched }
}
const own = 'home/.local/share/ari-host'

// The scripts are only ever sent to Linux, and lean on /proc and its tools.
describe.skipIf(process.platform !== 'linux')('the scripts on a Linux computer', () => {
  it('a check changes nothing', () => {
    const { at, run, log } = box()
    const found = run(CHECK_SCRIPT)
    expect(found).toEqual(expect.arrayContaining(['by=', 'sandbox=ok', 'done=1']))
    expect(readdirSync(at('home'))).toEqual([])
    expect(log()).toBe('')
  })

  it('installs for the user, starts, and starts again after a stop without a download', () => {
    const { at, setup, log } = box()
    expect(setup({ update: true })).toEqual(expect.arrayContaining(['step=verify', 'done=1']))
    expect(readlinkSync(at(own, 'current'))).toBe('0.6.0')
    expect(readdirSync(at(own)).toSorted()).toEqual(['0.6.0', 'current', 'host.log'])
    expect(log()).toBe('curl\nran\nserve 0.6.0\n')
    process.kill(Number(readlinkSync(at('home/.ari-host/SingletonLock')).split('-').at(-1)))
    while (existsSync(at('status'))) spawnSync('sleep', ['0.1'])
    expect(setup()).toContain('done=1')
    expect(log()).toBe('curl\nran\nserve 0.6.0\nstopped\nserve 0.6.0\n')
    // One that already runs is left as it is.
    expect(setup()).not.toContain('step=start')
  })

  it('never runs a download that does not match, and leaves nothing of it', () => {
    const { at, write, run, sha, log } = box()
    const good = sha('Ari.AppImage')
    write('Ari.AppImage', '#!/bin/sh\necho ran >>"$FAKE/log"\n')
    const install = {
      version: '0.6.0',
      appImage: { url: 'Ari.AppImage', sha512: good },
      deb: { url: 'ari.deb', sha512: good },
    }
    expect(run(setupScript({ install, stopSessions: false, withoutSandbox: false })).at(-1)).toBe(
      'fail=checksum',
    )
    expect(log()).toBe('curl\n')
    expect(readdirSync(at(own))).toEqual([])
  })

  it('replaces its own older version, but not while sessions work unless told to', () => {
    const { at, ari, setup, status, log } = box()
    ari(`${own}/0.5.0`, '0.5.0')
    symlinkSync('0.5.0', at(own, 'current'))
    expect(setup()).toContain('done=1')
    status('0.5.0', 1)
    expect(setup({ update: true }).at(-1)).toBe('fail=busy')
    expect(log()).not.toContain('stopped')
    expect(readlinkSync(at(own, 'current'))).toBe('0.5.0')
    expect(setup({ update: true, stopSessions: true })).toContain('done=1')
    expect(log()).toMatch(/serve 0\.5\.0\n(.*\n)*stopped\nserve 0\.6\.0\n$/)
    expect(existsSync(at(own, '0.5.0'))).toBe(false)
  })

  it('stops before the download when the disk is full or the sandbox is not allowed', () => {
    const { write, setup, log } = box()
    write('bin/unshare', '#!/bin/sh\nexit 1\n')
    expect(setup({ update: true }).at(-1)).toMatch(/^fail=sandbox-(blocked|profile|root)$/)
    write('bin/unshare', '#!/bin/sh\n')
    write('bin/df', '#!/bin/sh\necho Filesystem\necho disk 1 1 1000 99% /\n')
    expect(setup({ update: true }).at(-1)).toBe('fail=disk')
    expect(log()).toBe('')
  })

  it('does not start a host beside one that another user runs', () => {
    const { write, setup, run, log } = box()
    write('identity', '{"ok":true,"result":{"protocolVersion":1}}')
    expect(run(CHECK_SCRIPT)).toContain('foreign=1')
    expect(setup({ update: true }).at(-1)).toBe('fail=foreign')
    expect(log()).toBe('')
  })

  it('does nothing when the script arrives in part', () => {
    const { run, log, at } = box()
    const script = setupScript({ install: null, stopSessions: true, withoutSandbox: true })
    expect(run(script.slice(0, script.lastIndexOf('main </dev/null')))).toEqual([])
    expect(log()).toBe('')
    expect(readdirSync(at('home'))).toEqual([])
  })

  it('hands the approval to the host as plain words, and an agent is still refused', () => {
    const { ari, run, log, at, env } = box()
    ari('opt', '0.6.0')
    const code = "A'; touch hacked; '"
    run(approveScript({ invitationId: 'inv_1', code, allowTerminal: true }))
    expect(log()).toContain(
      `<host><approve><--invitation><inv_1><--code><${code}><--allow-terminal>`,
    )
    const host = join(import.meta.dirname, '../../resources/cli/host.cjs')
    const refused = spawnSync(
      process.execPath,
      [
        '-e',
        `require(${JSON.stringify(host)}).runHost(['approve','--invitation','inv_1','--code','A'])`,
      ],
      { env: { ...env, ARI_CONTROL_TOKEN: 'agent' }, encoding: 'utf8' },
    )
    expect(refused.stdout).toContain('agent_refused')
    expect(existsSync(at('hacked'))).toBe(false)
  })

  describe('with an Ari that InstaADE set up', () => {
    it('reuses the running host as it is', () => {
      const computer = instabox('0.6.0')
      computer.status('0.6.0', 1)
      expect(computer.run(CHECK_SCRIPT)).toEqual(
        expect.arrayContaining(['by=system', 'service=1', 'sudo=1']),
      )
      expect(computer.setup()).toContain('done=1')
      expect(computer.log()).toBe('')
      computer.untouched()
    })

    it('starts a stopped host through the service', () => {
      const computer = instabox('0.6.0')
      expect(computer.setup()).toContain('done=1')
      expect(computer.log()).toBe(
        'sudo systemctl reset-failed ari-instabox\nsudo systemctl start ari-instabox\n',
      )
      computer.untouched()
    })

    it('updates the package and goes through the service, but never while sessions work', () => {
      const computer = instabox('0.5.0')
      computer.status('0.5.0', 1)
      expect(computer.setup({ update: true }).at(-1)).toBe('fail=busy')
      expect(computer.log()).toBe('')
      computer.status('0.5.0')
      expect(computer.setup({ update: true })).toContain('done=1')
      expect(computer.log()).toMatch(
        /^curl\nsudo systemctl stop ari-instabox\nsudo apt-get install .*ari\.deb\nsudo systemctl reset-failed ari-instabox\nsudo systemctl start ari-instabox\n$/,
      )
      expect(readFileSync(computer.at('status'), 'utf8')).toContain('0.6.0')
      computer.untouched()
    })

    it('starts the old host again when the package does not install', () => {
      const computer = instabox('0.5.0')
      computer.status('0.5.0')
      computer.write('apt-fails', '')
      expect(computer.setup({ update: true }).at(-1)).toBe('fail=unpack')
      expect(readFileSync(computer.at('status'), 'utf8')).toContain('0.5.0')
      computer.untouched()
    })

    it('says so when sudo is not available, and stops nothing', () => {
      const computer = instabox('0.5.0')
      computer.status('0.5.0')
      computer.write('no-sudo', '')
      expect(computer.run(CHECK_SCRIPT)).not.toContain('sudo=1')
      expect(computer.setup({ update: true }).at(-1)).toBe('fail=sudo')
      expect(existsSync(computer.at('status'))).toBe(true)
      rmSync(computer.at('status'))
      expect(computer.setup().at(-1)).toBe('fail=sudo')
      computer.untouched()
    })
  })

  it("leaves a user's own system package alone", () => {
    const { ari, setup, at, log } = box()
    ari('opt', '0.5.0')
    expect(setup({ update: true }).at(-1)).toBe('fail=package')
    expect(log()).toBe('')
    expect(existsSync(at(own))).toBe(false)
  })
})

it('sends scripts every POSIX shell can read', () => {
  const shell = spawnSync('sh', ['-c', 'exit 0'])
  if (shell.error !== undefined) return
  for (const script of [
    CHECK_SCRIPT,
    setupScript({ install: null, stopSessions: false, withoutSandbox: false }),
  ]) {
    expect(script).not.toContain('\r')
    expect(spawnSync('sh', ['-n'], { input: script, encoding: 'utf8' }).stderr).toBe('')
  }
})
