import { describe, expect, it } from 'vitest'
import { coworkServerOf, isPrivateHost, secureCoworkServer } from './cowork-address'

describe('team server addresses', () => {
  it('allows https anywhere', () => {
    expect(secureCoworkServer('https://team.example.com/')).toBe('https://team.example.com')
    expect(secureCoworkServer('https://abc-def.trycloudflare.com')).toBe(
      'https://abc-def.trycloudflare.com',
    )
  })

  it('allows plain http only on this computer or the local network', () => {
    for (const host of [
      '127.0.0.1',
      'localhost',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.20',
      '169.254.10.10',
      '100.64.0.1',
      '100.127.255.254',
      'studio.local',
      '[::1]',
      '[fd12:3456::1]',
      '[fe80::1]',
    ])
      expect(secureCoworkServer(`http://${host}:7420`), host).toMatch(/^http:\/\//)

    for (const host of [
      'team.example.com',
      '8.8.8.8',
      '172.32.0.1',
      '100.128.0.1',
      '192.169.0.1',
      '[2001:db8::1]',
      'local.example.com',
    ])
      expect(() => secureCoworkServer(`http://${host}:7420`), host).toThrow(/https:\/\//)
  })

  it('refuses what is not an address', () => {
    expect(() => secureCoworkServer('ftp://team.example.com')).toThrow()
    expect(() => secureCoworkServer('not an address')).toThrow()
    expect(isPrivateHost('')).toBe(false)
  })

  it('reads the server out of an invite link', () => {
    expect(coworkServerOf(`https://team.example.com/join/${'c'.repeat(43)}`)).toBe(
      'https://team.example.com',
    )
    expect(coworkServerOf('http://192.168.1.20:7420')).toBe('http://192.168.1.20:7420')
    expect(() => coworkServerOf(`http://team.example.com/join/${'c'.repeat(43)}`)).toThrow()
  })
})
