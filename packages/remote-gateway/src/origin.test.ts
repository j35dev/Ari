import { describe, expect, it } from 'vitest'
import { isOriginAllowed, parseAllowedOrigins } from './origin'

const ALLOWED = parseAllowedOrigins('http://127.0.0.1:8787,https://connect.example.com')

describe('origin allowlist', () => {
  it('rejects a different port on an allowed host', () => {
    expect(isOriginAllowed('http://127.0.0.1:9999', ALLOWED)).toBe(false)
  })

  it('rejects a different scheme on an allowed host', () => {
    expect(isOriginAllowed('https://127.0.0.1:8787', ALLOWED)).toBe(false)
  })

  it('rejects a subdomain of an allowed host', () => {
    expect(isOriginAllowed('https://evil.connect.example.com', ALLOWED)).toBe(false)
  })

  it('never allows a wildcard, in any spelling', () => {
    for (const value of ['*', 'http://*', 'https://*.example.com', 'null']) {
      expect(isOriginAllowed(value, ALLOWED)).toBe(false)
    }
  })

  it('allows nothing when the allowlist is empty', () => {
    expect(isOriginAllowed('http://127.0.0.1:8787', parseAllowedOrigins(''))).toBe(false)
  })

  it('compares case-insensitively, as hostnames are', () => {
    expect(isOriginAllowed('HTTPS://CONNECT.EXAMPLE.COM', ALLOWED)).toBe(true)
  })
})
