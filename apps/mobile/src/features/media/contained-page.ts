import { LIVE_PAGE_POLICY } from '@ari/contracts/widgets'

/** The rules a page inside a reply already runs under on the computer; the frame adds the sandbox. */
const POLICY = LIVE_PAGE_POLICY.replace(/;\s*sandbox\b.*$/, '')

/**
 * An agent's page, made safe to draw on the phone. The policy comes before
 * anything the page says, so it cannot load or send a thing; the frame it goes
 * in gives it an origin of its own, away from this app and its keys.
 */
export function contained(html: string): { html: string; reachesOut: boolean } {
  const page = html.replace(/^\uFEFF?\s*<!doctype[^>]*>/i, '')
  return {
    html: `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">${page}`,
    reachesOut:
      /<(?:script|img|link|iframe|video|audio|source)\b[^>]*\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(
        page,
      ) || /@import\s+(?:url\()?\s*["']?\s*(?:https?:)?\/\//i.test(page),
  }
}
