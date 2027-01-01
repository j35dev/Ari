/**
 * Which Git addresses Ari will clone. The same check runs where the address is
 * typed and on the machine that clones it, because that machine trusts nobody.
 *
 * Git can run programs and read local files through an address (`ext::`,
 * `file:`, a plain path, or a host that looks like an option), so only plain
 * http, https and ssh addresses pass. Refusals never repeat the address: it may
 * hold a credential.
 */
export type CloneUrl =
  | {
      ok: true
      url: string
      /** The repository's own name, for its folder and its project. */
      name: string
      host: string
    }
  | { ok: false; reason: string }

const SHAPE = 'Use an https:// or git@ address of a repository.'
const CREDENTIAL =
  'Take the sign-in part out of the address. The machine uses its own Git sign-in, and Ari never sends one.'
/** A name or an address, never an option and never percent-encoded into one. */
const HOST = /^(?:[a-z0-9_](?:[a-z0-9._-]*[a-z0-9_])?|\[[0-9a-f:.]+\])$/i
const USER = /^[a-z0-9_][a-z0-9._~+-]*$/i

const refuse = (reason: string): CloneUrl => ({ ok: false, reason })

function accept(url: string, host: string, path: string): CloneUrl {
  const parts = path.replace(/^\/+|\/+$/g, '').split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.startsWith('-')))
    return refuse(SHAPE)
  let name = parts.at(-1)!.replace(/\.git$/i, '')
  try {
    name = decodeURIComponent(name)
  } catch {
    return refuse(SHAPE)
  }
  // The name becomes a folder after it is made safe; control characters never belong in one.
  return name === '' || /\p{Cc}/u.test(name)
    ? refuse(SHAPE)
    : { ok: true, url, name: name.slice(0, 100), host: host.toLowerCase() }
}

export function parseCloneUrl(raw: string): CloneUrl {
  const value = raw.trim()
  if (
    value === '' ||
    value.length > 2048 ||
    value.startsWith('-') ||
    /[\s\\\p{Cc}]/u.test(value) ||
    /^[a-z0-9+.-]*::/i.test(value) ||
    /(?:^|\/)\.\.?(?:\/|$)/.test(value)
  )
    return refuse(SHAPE)
  if (!value.includes('://')) {
    // git@host:owner/repo. One letter before the colon is a Windows drive.
    const match = /^(?:([^/:@]+)@)?([^/:@]{2,}):([^:?#]+)$/.exec(value)
    if (!match) return refuse(/^[^/]*:[^/]*@/.test(value) ? CREDENTIAL : SHAPE)
    const [, user, host, path] = match
    if (path!.includes('@')) return refuse(CREDENTIAL)
    if ((user !== undefined && !USER.test(user)) || !HOST.test(host!) || /^-/.test(path!))
      return refuse(SHAPE)
    return accept(value, host!, path!)
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return refuse(SHAPE)
  }
  const web = url.protocol === 'https:' || url.protocol === 'http:'
  if (!web && url.protocol !== 'ssh:') return refuse(SHAPE)
  // A lone name on a web address is often the token itself.
  if (url.password !== '' || (web && url.username !== '')) return refuse(CREDENTIAL)
  // Web addresses carry tokens in a query too, and a repository needs neither.
  if (url.search !== '' || url.hash !== '' || /[?#]/.test(value)) return refuse(CREDENTIAL)
  if (!HOST.test(url.hostname) || (url.username !== '' && !USER.test(url.username)))
    return refuse(SHAPE)
  return accept(value, url.hostname, url.pathname)
}

/** True while someone is typing an address rather than a project's name. */
export function looksLikeCloneUrl(text: string): boolean {
  return /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|[^\s/:@]+@[^\s/:@]+:|[a-z0-9+.-]*::)/i.test(text)
}

/**
 * A remote's address as another machine may have it: without the sign-in this
 * computer keeps in it. Null when it is nothing another machine could clone.
 */
export function shareableCloneUrl(remote: string): string | null {
  let value = remote.trim()
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      url.username = ''
      url.password = ''
      url.search = ''
      url.hash = ''
      value = url.href
    } catch {
      return null
    }
  }
  const parsed = parseCloneUrl(value)
  return parsed.ok ? parsed.url : null
}

const FORGES = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])

/**
 * The same repository over the other protocol. A machine is often signed in for
 * one of the two only, and these forges serve both under the same path.
 */
export function otherCloneUrl(url: string): string | null {
  const ssh = /^(?:ssh:\/\/)?git@([^/:]+)[:/](.+)$/i.exec(url)
  if (ssh && FORGES.has(ssh[1]!.toLowerCase())) return `https://${ssh[1]!}/${ssh[2]!}`
  const web = /^https:\/\/([^/:]+)\/(.+)$/i.exec(url)
  if (web && FORGES.has(web[1]!.toLowerCase())) return `git@${web[1]!}:${web[2]!}`
  return null
}
