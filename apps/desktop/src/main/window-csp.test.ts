// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PACKAGED_CONTENT_SECURITY_POLICY } from './window'

describe('packaged content security policy', () => {
  it('allows HTTPS audio without broadening the default source policy', () => {
    expect(PACKAGED_CONTENT_SECURITY_POLICY).toContain("default-src 'self'")
    expect(PACKAGED_CONTENT_SECURITY_POLICY).toContain("media-src 'self' https: blob:")
    expect(PACKAGED_CONTENT_SECURITY_POLICY).not.toContain('media-src *')
    // Song covers: this one host, not every https image.
    expect(PACKAGED_CONTENT_SECURITY_POLICY).toContain('ari-shared-file: https://i.ytimg.com;')
  })

  // The viewer reads a picture back to draw its thumbnail. Only packaged builds would refuse it.
  it('lets the window read the pictures it already holds', () => {
    expect(PACKAGED_CONTENT_SECURITY_POLICY).toContain("connect-src 'self' blob: ")
  })

  it('lets the syntax highlighter compile its engine, and nothing more', () => {
    expect(PACKAGED_CONTENT_SECURITY_POLICY).toContain("script-src 'self' 'wasm-unsafe-eval';")
    expect(PACKAGED_CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'")
  })
})
