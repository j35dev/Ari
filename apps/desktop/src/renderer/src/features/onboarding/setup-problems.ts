/**
 * What went wrong, for someone who has never seen an installer: what happened
 * and the one thing to do next. The raw output stays behind "Details".
 */
export function installProblem(reason: string | null, details: string): string {
  const text = `${reason ?? ''}\n${details}`
  if (/not available in your region|supported.countries|not supported in your/i.test(text))
    return 'This isn’t available in your country yet. Try another option.'
  if (/32-bit|not support(?:ed)? .*(?:windows|macos|version)|unsupported (?:os|platform)/i.test(text))
    return 'This computer is too old for it. Try another option.'
  if (/ENOSPC|no space left|not enough (?:disk )?space/i.test(text))
    return 'This computer is out of space. Free some up, then try again.'
  if (
    /ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|download failed|failed to download|fetch failed|could not resolve|unable to connect|remote name|connection (?:was )?(?:closed|reset)|timed? out|too long/i.test(
      text,
    )
  )
    return 'The download didn’t finish. Check your internet connection, then try again.'
  if (/EPERM|EACCES|denied|not permitted|not writable|virus|blocked/i.test(text))
    return 'This computer blocked the install. A security app may be the reason. Allow it, then try again.'
  return 'The install stopped before it was done. Try again.'
}

/** Why a key was refused, in the same words. */
export function keyProblem(company: string, error: string | null): string {
  if (error === null || /no models/i.test(error))
    return `This key works, but ${company} lists no models for it.`
  if (/HTTP 40[13]|API key/i.test(error))
    return `${company} didn’t accept this key. Copy it again and paste the whole thing.`
  if (/HTTP 402|HTTP 429/i.test(error))
    return `${company} says this key has no credit left. Add some, then try again.`
  if (/unreachable|timed out/i.test(error))
    return `Ari couldn’t reach ${company}. Check your internet connection, then try again.`
  return `${company} didn’t answer as expected. Try again in a minute.`
}
