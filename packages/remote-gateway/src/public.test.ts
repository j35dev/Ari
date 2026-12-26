import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRemoteGateway, type RemoteGateway, type RemoteGatewayOptions } from './gateway'
import type { RemoteHost } from './host'
import { PairingService } from './pairing'
import { PublicLimits } from './public-limits'
import { deviceKey } from './testing/device-key'

/** The listener a public address points at, seen the way a stranger sees it. */

const LINK = 'https://quiet-river-stone.trycloudflare.com'
const IDENTITY = { machineId: 'mach_1', name: 'Studio PC', ariVersion: '9.9.9' }
const HOST = {
  capabilities: () => ['gateway.info', 'session.list'],
  query: async () => ({ sessions: [] }),
} as unknown as RemoteHost

const running: RemoteGateway[] = []
afterEach(async () => {
  await Promise.all(running.splice(0).map((gateway) => gateway.close()))
})

async function start(options: Partial<RemoteGatewayOptions> = {}): Promise<RemoteGateway> {
  const gateway = await createRemoteGateway({
    host: HOST,
    allowedOrigins: [LINK],
    port: 0,
    exposure: 'public',
    identity: IDENTITY,
    ...options,
  })
  running.push(gateway)
  return gateway
}

async function post(
  gateway: RemoteGateway,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{
  status: number
  body: { ok: boolean; result?: Record<string, string>; error?: { code: string } }
}> {
  const response = await fetch(`${gateway.origin}${path}`, {
    method: 'POST',
    headers: { origin: LINK, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as never }
}

async function pair(gateway: RemoteGateway) {
  const key = deviceKey()
  const { invitationId } = gateway.pairing.begin(LINK)
  const asked = await post(gateway, '/pair/request', {
    invitationId,
    displayName: 'Phone',
    publicKey: key.jwk,
  })
  gateway.pairing.approve(invitationId, asked.body.result?.['confirmationCode'] ?? '')
  const nonce = asked.body.result?.['nonce'] ?? ''
  const done = await post(gateway, '/pair/redeem', {
    invitationId,
    nonce,
    signature: key.sign(nonce),
  })
  return { key, ...(done.body.result as unknown as { deviceId: string; token: string }) }
}

async function raw(gateway: RemoteGateway, text: string): Promise<string> {
  const socket = connect(gateway.port, '127.0.0.1')
  await once(socket, 'connect')
  let heard = ''
  socket.on('data', (chunk) => (heard += String(chunk)))
  const closed = new Promise<void>((resolve) => {
    socket.on('close', () => resolve())
    socket.on('error', () => resolve())
    setTimeout(resolve, 1_000)
  })
  socket.write(text)
  await closed
  socket.destroy()
  return heard
}

describe('a public listener', () => {
  it.each(['//', '/events%', '/events'])('survives an upgrade for %s', async (path) => {
    const gateway = await start()
    const answer = await raw(
      gateway,
      `GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: a\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    )
    expect(answer).toMatch(/^HTTP\/1\.1 40[34]/)
    expect((await fetch(`${gateway.origin}/api/identity`)).status).toBe(200)
  })

  it('answers a path that is not one without failing', async () => {
    const gateway = await start()
    expect(await raw(gateway, 'GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')).toMatch(
      /^HTTP\/1\.1 400/,
    )
  })

  it('names the computer only to a device it has paired', async () => {
    const gateway = await start()
    const identity = await (await fetch(`${gateway.origin}/api/identity`)).text()
    const info = JSON.stringify((await post(gateway, '/info', {})).body)
    const query = JSON.stringify((await post(gateway, '/query', { op: 'gateway.info' })).body)
    for (const seen of [identity, info, query]) {
      expect(seen).toContain('protocolVersion')
      for (const secret of Object.values(IDENTITY)) expect(seen).not.toContain(secret)
    }
    const { token } = await pair(gateway)
    const known = await post(gateway, '/info', {}, { authorization: `Bearer ${token}` })
    expect(known.body.result).toMatchObject(IDENTITY)
  })

  it('allows only its own address, not the private ones', async () => {
    const gateway = await start()
    for (const origin of ['https://ari.tailnet.ts.net', 'https://other.trycloudflare.com', 'null'])
      expect((await post(gateway, '/info', {}, { origin })).status).toBe(403)
    expect((await post(gateway, '/info', {})).status).toBe(200)
  })

  it('refuses a command before reading it, and a large anonymous body', async () => {
    const gateway = await start()
    // Not JSON: an answer about the credential shows the body was never parsed.
    expect((await post(gateway, '/command', 'x'.repeat(50_000))).status).toBe(401)
    expect((await post(gateway, '/pair/request', { invitationId: 'x'.repeat(9_000) })).status).toBe(
      413,
    )
  })

  it('drops a stranger who never finishes a body, so sign-in stays open', async () => {
    const gateway = await start()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const socket = connect(gateway.port, '127.0.0.1')
      socket.on('error', () => undefined)
      let closed = false
      socket.on('close', () => (closed = true))
      await once(socket, 'connect')
      socket.write(
        `POST /device/challenge HTTP/1.1\r\nHost: x\r\nOrigin: ${LINK}\r\nContent-Length: 50\r\n\r\n{`,
      )
      // Earlier requests leave timers of their own, so a running timer does not mean the body's has
      // started. Let time pass until the stranger is gone.
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
        expect(closed).toBe(true)
      })
    } finally {
      vi.useRealTimers()
    }
    expect((await fetch(`${gateway.origin}/api/identity`)).status).toBe(200)
  })

  it('runs strangers out of guesses while a paired phone still gets in', async () => {
    const gateway = await start()
    const { key, deviceId } = await pair(gateway)
    const statuses: number[] = []
    for (let i = 0; i < 45; i++)
      statuses.push((await post(gateway, '/device/challenge', { deviceId: `dev_${i}` })).status)
    expect(statuses).toContain(429)
    expect((await post(gateway, '/pair/resolve', { code: '7F3K2Q9D' })).status).toBe(429)

    const challenge = await post(gateway, '/device/challenge', { deviceId })
    const nonce = challenge.body.result?.['nonce'] ?? ''
    const authorized = await post(gateway, '/device/authorize', {
      deviceId,
      nonce,
      signature: key.sign(nonce),
    })
    expect(authorized.status).toBe(200)
  })

  it('reports the device that used it', async () => {
    const onDevice = vi.fn()
    const gateway = await start({ onDevice })
    const { deviceId, token } = await pair(gateway)
    await post(gateway, '/query', { op: 'session.list' }, { authorization: `Bearer ${token}` })
    expect(onDevice).toHaveBeenCalledWith(deviceId, LINK)
  })

  it('does not let another site frame the app', async () => {
    const webRoot = mkdtempSync(join(tmpdir(), 'ari-public-'))
    try {
      writeFileSync(join(webRoot, 'index.html'), '<!doctype html>')
      const gateway = await start({ webRoot })
      const response = await fetch(`${gateway.origin}/`)
      expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('x-robots-tag')).toContain('noindex')
    } finally {
      rmSync(webRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})

describe('PublicLimits', () => {
  it('refills over time and keeps each named id apart', () => {
    let now = 0
    const limits = new PublicLimits(() => now)
    while (limits.allow(null));
    expect(limits.allow('dev_1')).toBe(true)
    expect(limits.allow(null)).toBe(false)
    now = 2_000
    expect(limits.allow(null)).toBe(true)
  })

  it('bounds how many anonymous bodies arrive at once', () => {
    const limits = new PublicLimits()
    const held = Array.from({ length: 32 }, () => limits.receive())
    expect(limits.receive()).toBeNull()
    held[0]?.()
    held[0]?.()
    expect(limits.receive()).not.toBeNull()
    expect(limits.receive()).toBeNull()
  })
})

describe('invitations on a public address', () => {
  const key = () => deviceKey().jwk

  it('cannot be used once the user takes the code off the screen', () => {
    const pairing = new PairingService()
    const { invitationId, code } = pairing.begin(LINK)
    pairing.cancel(invitationId)
    expect(pairing.resolve(code)).toEqual({ ok: false, code: 'not_found' })
    expect(pairing.request(invitationId, { displayName: 'Late', publicKey: key() }).ok).toBe(false)
  })

  it('takes a bounded number of requests', () => {
    const pairing = new PairingService()
    const { invitationId } = pairing.begin(LINK)
    const results = Array.from({ length: 21 }, () =>
      pairing.request(invitationId, { displayName: 'Phone', publicKey: key() }),
    )
    expect(results.at(19)?.ok).toBe(true)
    expect(results.at(20)).toEqual({ ok: false, code: 'rate_limited' })
  })

  it('does not let guessed device ids push out the nonce a phone is signing', () => {
    const pairing = new PairingService()
    const phone = deviceKey()
    const { invitationId } = pairing.begin(LINK)
    const asked = pairing.request(invitationId, { displayName: 'Phone', publicKey: phone.jwk })
    if (!asked.ok) throw new Error('expected a request')
    pairing.approve(invitationId, asked.pending.confirmationCode)
    const done = pairing.redeem(invitationId, {
      nonce: asked.nonce,
      signature: phone.sign(asked.nonce),
    })
    if (!done.ok) throw new Error('expected a device')
    const { nonce } = pairing.challenge(done.device.deviceId)
    for (let i = 0; i < 400; i++) pairing.challenge(`dev_${i}`)
    expect(
      pairing.authorize(done.device.deviceId, { nonce, signature: phone.sign(nonce) }).ok,
    ).toBe(true)
  })
})
