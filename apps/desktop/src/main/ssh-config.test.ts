// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { sshConfigHosts } from './ssh-config'
import { useTempDirs } from './testing/temp-dirs'

const tempDir = useTempDirs()
function home(files: Record<string, string>): string {
  const dir = tempDir('ari-ssh-config-')
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, '.ssh', name)), { recursive: true })
    writeFileSync(join(dir, '.ssh', name), text)
  }
  return dir
}

it('lists the names of the config and its includes, once each and without patterns', () => {
  const dir = home({
    config: [
      'Include ~/.ssh/tools/config',
      'Include "conf.d/*.conf" missing.conf',
      '# Host commented',
      'Host web db-1 *.example.com !bad host?',
      '  HostName secret.internal',
      '  User admin',
      'host = "build box" quoted # Host later',
      'HOST\tweb',
      'Match host other',
      'Host *',
    ].join('\r\n'),
    'tools/config': 'Host instabox-demo\n  ProxyCommand tool --token x\n',
    'conf.d/a.conf': 'Host nested\nInclude deeper\n',
    'conf.d/ignored.txt': 'Host ignored\n',
    deeper: 'Host deep\n',
  })
  expect(sshConfigHosts(dir)).toEqual(['instabox-demo', 'nested', 'deep', 'web', 'db-1', 'quoted'])
})

it('leaves out names that could not be an address, and ends include loops', () => {
  const dir = home({
    config: 'Include config other\nHost -oProxyCommand=x $(id) a;b %h user@name ok\n',
    other: 'Include config\nHost fine\n',
  })
  expect(sshConfigHosts(dir)).toEqual(['fine', 'user@name', 'ok'])
  expect(sshConfigHosts(tempDir('ari-no-ssh-'))).toEqual([])
})
