// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  isSshAddress,
  parseSshAddress,
  REMOTE_BRIDGE,
  sshAddressOf,
  sshArguments,
  sshCommand,
} from './ssh-address'
import { parseMachineAddress } from './machines-network'

describe('SSH computer addresses', () => {
  it.each([
    ['ssh://instabox-Blue_1', { host: 'instabox-Blue_1' }],
    ['  ssh://dev@build.example.com:2222 ', { host: 'build.example.com', user: 'dev', port: 2222 }],
    ['SSH://box', { host: 'box' }],
  ])('accepts %s', (address, expected) => {
    expect(parseSshAddress(address)).toMatchObject(expected)
    expect(parseMachineAddress(address).route).toEqual({
      kind: 'ssh',
      origin: parseSshAddress(address).origin,
    })
  })

  it.each([
    'ssh://',
    'ssh://-oProxyCommand=calc',
    'ssh://-F@host',
    'ssh://user@-host',
    'ssh://ho st',
    'ssh://host\nother',
    'ssh://host;id',
    'ssh://$(id)',
    'ssh://`id`',
    'ssh://%h',
    'ssh://user:secret@host',
    'ssh://a@b@c',
    'ssh://host/path',
    'ssh://host/',
    'ssh://host?x=1',
    'ssh://host#pair=inv_1',
    'ssh://host:0',
    'ssh://host:65536',
    'ssh://host:22:22',
    'ssh:host',
    `ssh://${'a'.repeat(300)}`,
  ])('refuses %j', (address) => {
    expect(isSshAddress(address)).toBe(true)
    expect(() => parseMachineAddress(address)).toThrow(/Enter an SSH address/)
  })

  it('reads a bare name as SSH, and refuses an option or another scheme', () => {
    expect(sshAddressOf(' my-server ').origin).toBe('ssh://my-server')
    expect(sshAddressOf('dev@box:2222')).toEqual(parseSshAddress('ssh://dev@box:2222'))
    expect(sshCommand(sshAddressOf('dev@box:2222'))).toBe('ssh -p 2222 dev@box')
    for (const typed of ['-oProxyCommand=calc', '-F@host', 'https://host', 'a b', '$(id)', ''])
      expect(() => sshAddressOf(typed)).toThrow(/Enter an SSH address/)
  })

  it('keeps the address behind -- and the remote command constant', () => {
    const args = sshArguments(parseSshAddress('ssh://dev@box:2222'), REMOTE_BRIDGE)
    expect(args.slice(-7)).toEqual(['-l', 'dev', '-p', '2222', '--', 'box', REMOTE_BRIDGE])
    expect(args).toEqual(expect.arrayContaining(['BatchMode=yes', 'ExitOnForwardFailure=yes']))
    expect(args.join(' ')).not.toMatch(/StrictHostKeyChecking|UserKnownHostsFile/)
  })
})
