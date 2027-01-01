import { describe, expect, it } from 'vitest'
import { looksLikeCloneUrl, otherCloneUrl, parseCloneUrl, shareableCloneUrl } from './clone-url'

describe('addresses Ari clones', () => {
  it.each([
    ['https://github.com/team/sample.git', 'sample', 'github.com'],
    ['http://127.0.0.1:4000/team/sample', 'sample', '127.0.0.1'],
    ['  https://Example.com/a/b/c.git/  ', 'c', 'example.com'],
    ['ssh://git@example.com:2222/team/sample.git', 'sample', 'example.com'],
    ['git@github.com:team/sample.git', 'sample', 'github.com'],
    ['example.com:team/sample.git', 'sample', 'example.com'],
    ['git@ssh.dev.azure.com:v3/org/project/repo', 'repo', 'ssh.dev.azure.com'],
  ])('takes %s', (url, name, host) => {
    expect(parseCloneUrl(url)).toEqual({ ok: true, url: url.trim(), name, host })
  })

  it.each([
    '',
    'sample',
    'team/sample',
    'ext::sh -c id',
    'ext::id',
    'fd::17/foo',
    'file:///srv/sample.git',
    'FILE:///srv/sample.git',
    'git://example.com/team/sample.git',
    'ftp://example.com/sample.git',
    '/srv/sample.git',
    './sample.git',
    '../sample.git',
    '~/sample.git',
    'C:\\work\\sample',
    'C:/work/sample',
    '\\\\server\\share\\sample',
    '-oProxyCommand=id',
    '--upload-pack=id',
    'ssh://-oProxyCommand=id/team/sample',
    'ssh://git@-oProxyCommand=id/team/sample',
    'git@-oProxyCommand=id:team/sample',
    '-oProxyCommand=id@example.com:team/sample',
    'git@example.com:-u/sample',
    'git@example.com:--upload-pack=id',
    'https://example.com/',
    'https://example.com/team/../sample',
    'https://example.com/team/sam ple',
    'https://example.com/team/sample\n--config=x',
    'https://example.com/%',
    `https://example.com/${'a'.repeat(2100)}`,
  ])('refuses %j', (url) => {
    expect(parseCloneUrl(url).ok).toBe(false)
  })

  it.each([
    'https://me:hunter2@example.com/team/sample.git',
    'https://hunter2@example.com/team/sample.git',
    'https://:hunter2@example.com/team/sample.git',
    'ssh://git:hunter2@example.com/team/sample.git',
    'git:hunter2@example.com:team/sample.git',
    'https://example.com/team/sample.git?private_token=hunter2',
    'https://example.com/team/sample.git#hunter2',
  ])('refuses the credential in %s without repeating it', (url) => {
    const parsed = parseCloneUrl(url)
    if (parsed.ok) throw new Error('accepted')
    expect(parsed.reason).toContain('sign-in')
    expect(JSON.stringify(parsed)).not.toContain('hunter2')
  })
})

it('gives another machine the address without this PC’s sign-in, or none', () => {
  expect(shareableCloneUrl('https://me:hunter2@example.com/a/b.git?x=1')).toBe(
    'https://example.com/a/b.git',
  )
  expect(shareableCloneUrl('git@example.com:a/b.git')).toBe('git@example.com:a/b.git')
  for (const local of ['../b', '/srv/b.git', 'file:///srv/b.git', 'C:\\b', 'ssh://g:p@h/a/b'])
    expect(shareableCloneUrl(local)).toBeNull()
})

it('knows the same repository over the other protocol only where both are served', () => {
  expect(otherCloneUrl('git@github.com:a/b.git')).toBe('https://github.com/a/b.git')
  expect(otherCloneUrl('https://gitlab.com/a/b')).toBe('git@gitlab.com:a/b')
  expect(otherCloneUrl('https://example.com/a/b')).toBeNull()
})

it('tells an address from a project’s name while it is typed', () => {
  for (const text of ['https://g', 'git@github.com:', 'ssh://', 'ext::sh', 'file:///x'])
    expect(looksLikeCloneUrl(text), text).toBe(true)
  for (const text of ['My project', 'notes: 2027', 'a/b', 'me@home', 'plan B: go'])
    expect(looksLikeCloneUrl(text), text).toBe(false)
})
