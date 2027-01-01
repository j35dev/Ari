import { globSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parseSshAddress } from './ssh-address'

/** OpenSSH's own limit on nested includes. */
const MAX_DEPTH = 16
const MAX_BYTES = 1024 * 1024
const MAX_HOSTS = 200

/** Splits a config line the way OpenSSH does: `Key value`, `Key=value`, quotes, `#` comments. */
function words(line: string): string[] {
  const text = line.trim()
  if (text === '' || text.startsWith('#')) return []
  const [, key = '', rest = ''] = /^([^\s=]+)(?:\s*=\s*|\s+)?(.*)$/.exec(text) ?? []
  const values: string[] = []
  for (const [, quoted, plain] of rest.matchAll(/"([^"]*)"|(\S+)/g)) {
    if (plain?.startsWith('#')) break
    values.push(quoted ?? plain!)
  }
  return [key.toLowerCase(), ...values]
}

/**
 * The names a person could type after `ssh`, from their own config and the
 * files it includes. Only `Host` and `Include` lines are looked at; patterns,
 * and names Ari would not accept as an address, are left out.
 */
export function sshConfigHosts(home = homedir()): string[] {
  const folder = join(home, '.ssh')
  const hosts = new Set<string>()
  const read = (file: string, depth: number, open: readonly string[]): void => {
    if (depth > MAX_DEPTH || open.includes(file)) return
    let text: string
    try {
      const info = statSync(file)
      if (!info.isFile() || info.size > MAX_BYTES) return
      text = readFileSync(file, 'utf8')
    } catch {
      return
    }
    for (const line of text.split(/\r?\n/)) {
      const [key, ...values] = words(line)
      if (key === 'host')
        for (const name of values) {
          try {
            if (hosts.size < MAX_HOSTS) hosts.add(parseSshAddress(`ssh://${name}`).origin.slice(6))
          } catch {
            /* A pattern, or a name that cannot be an address here. */
          }
        }
      else if (key === 'include')
        for (const value of values) {
          const path = value.replace(/^~(?=[\\/])/, () => home)
          const pattern = isAbsolute(path) ? path : join(folder, path)
          try {
            for (const found of globSync(pattern.replaceAll('\\', '/')).sort())
              read(found, depth + 1, [...open, file])
          } catch {
            /* An include that cannot be read has no names to offer. */
          }
        }
    }
  }
  read(join(folder, 'config'), 0, [])
  return [...hosts]
}
