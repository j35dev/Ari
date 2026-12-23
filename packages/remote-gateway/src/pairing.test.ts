import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { PairingService, type PersistedPairing } from './pairing'

function deviceKey(): {
  jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string }
  sign: (nonce: string) => string
} {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' }) as {
    kty: 'EC'
    crv: 'P-256'
    x: string
    y: string
  }
  return {
    jwk,
    sign: (nonce) =>
      sign('sha256', Buffer.from(nonce), { key: privateKey, dsaEncoding: 'der' }).toString(
        'base64',
      ),
  }
}

function serviceAt(clock: { now: number }): PairingService {
  return new PairingService({ now: () => clock.now, invitationTtlMs: 5 * 60 * 1000 })
}

/** The code the desktop is showing for the device asking now, which an approval must name. */
function shownCode(service: PairingService, invitationId: string): string {
  return service.pending(invitationId)?.confirmationCode ?? ''
}

function approved(clock = { now: 1_000 }): {
  service: PairingService
  invitationId: string
  key: ReturnType<typeof deviceKey>
  /** The nonce the server issued with the registration, to be signed back. */
  nonce: string
  clock: { now: number }
} {
  const service = serviceAt(clock)
  const key = deviceKey()
  const invitation = service.begin('http://127.0.0.1:8787')
  const registered = service.request(invitation.invitationId, {
    displayName: 'Pixel',
    publicKey: key.jwk,
  })
  if (!registered.ok) throw new Error('expected the registration to be accepted')
  service.approve(invitation.invitationId, shownCode(service, invitation.invitationId), ['proj_1'])
  return { service, invitationId: invitation.invitationId, key, nonce: registered.nonce, clock }
}

describe('pairing', () => {
  it('preserves a migrated snapshot and terminal decision until the project registry loads', () => {
    const saved: PersistedPairing[] = []
    const registry: { projectIds: string[] | undefined } = { projectIds: undefined }
    const record = {
      deviceId: 'dev_legacy',
      displayName: 'Computer',
      publicKey: deviceKey().jwk,
      projectIds: ['saved'],
      pairedAt: 1,
      lastSeenAt: null,
      allowTerminal: true,
    }
    const service = new PairingService({
      restored: { devices: [record], revoked: [] },
      projectIds: () => registry.projectIds,
      persist: { save: (state) => saved.push(state) },
    })
    expect(saved[0]?.devices[0]).toMatchObject({
      allProjects: true,
      projectIds: ['saved'],
      allowTerminal: true,
    })
    expect(service.devices()[0]?.projectIds).toEqual(['saved'])
    registry.projectIds = []
    expect(service.devices()[0]?.projectIds).toEqual([])
  })

  it('migrates legacy project scope without granting terminal or restoring revoked devices', () => {
    const key = deviceKey()
    const saved: PersistedPairing[] = []
    const record = {
      deviceId: 'dev_legacy',
      displayName: 'Phone',
      publicKey: key.jwk,
      projectIds: ['old'],
      pairedAt: 1,
      lastSeenAt: null,
    }
    let projects = ['old', 'new']
    const service = new PairingService({
      restored: {
        devices: [record, { ...record, deviceId: 'dev_revoked', allowTerminal: true }],
        revoked: [{ deviceId: 'dev_revoked', revokedAt: 2 }],
      },
      projectIds: () => projects,
      persist: { save: (state) => saved.push(state) },
    })
    expect(service.devices()).toMatchObject([
      {
        deviceId: 'dev_legacy',
        allProjects: true,
        allowTerminal: false,
        projectIds: ['old', 'new'],
      },
    ])
    expect(saved.at(-1)?.devices[0]?.allProjects).toBe(true)
    projects = ['old', 'new', 'future']
    expect(service.devices()[0]?.projectIds).toEqual(projects)
    expect(service.isDeviceActive('dev_revoked')).toBe(false)
    expect(service.toPersisted().revoked).toEqual([{ deviceId: 'dev_revoked', revokedAt: 2 }])
  })

  it('approves without a project picker and exposes future projects on the existing token', () => {
    let projects: string[] = []
    const service = new PairingService({ projectIds: () => projects })
    const key = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const request = service.request(invitation.invitationId, {
      displayName: 'Computer',
      publicKey: key.jwk,
    })
    if (!request.ok) throw new Error('registration refused')
    expect(service.approve(invitation.invitationId, request.pending.confirmationCode)).toEqual({
      ok: true,
    })
    const result = service.redeem(invitation.invitationId, {
      nonce: request.nonce,
      signature: key.sign(request.nonce),
    })
    if (!result.ok) throw new Error('redemption refused')
    expect(result.device).toMatchObject({ allProjects: true, allowTerminal: false, projectIds: [] })
    projects = ['future']
    expect(service.authenticate(result.token)?.projectIds).toEqual(['future'])
    service.updateGrants(result.device.deviceId, [], true)
    expect(service.authenticate(result.token)).toMatchObject({
      allProjects: true,
      projectIds: ['future'],
      allowTerminal: true,
    })
    service.revoke(result.device.deviceId)
    expect(service.authenticate(result.token)).toBeUndefined()
  })

  it('issues a single-use invitation that expires', () => {
    const clock = { now: 1_000 }
    const service = serviceAt(clock)
    const invitation = service.begin('http://127.0.0.1:8787')

    expect(invitation.invitationId).toBeTruthy()
    expect(invitation.gatewayOrigin).toBe('http://127.0.0.1:8787')
    expect(invitation.expiresAt).toBe(1_000 + 5 * 60 * 1000)
    expect(service.status(invitation.invitationId)).toBe('pending')
  })

  it('reports an invitation past its expiry as expired, not pending', () => {
    const clock = { now: 1_000 }
    const service = serviceAt(clock)
    const invitation = service.begin('http://127.0.0.1:8787')
    clock.now = invitation.expiresAt + 1
    expect(service.status(invitation.invitationId)).toBe('expired')
  })

  it('will not register a device against an expired invitation', () => {
    const clock = { now: 1_000 }
    const service = serviceAt(clock)
    const invitation = service.begin('http://127.0.0.1:8787')
    clock.now = invitation.expiresAt + 1
    const result = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: deviceKey().jwk,
    })
    expect(result).toEqual({ ok: false, code: 'invitation_expired' })
  })

  it('shows the same confirmation code on both screens', () => {
    const service = serviceAt({ now: 1_000 })
    const key = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const result = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // Derived from the registered key, so a swapped key changes the digits.
    expect(result.pending.confirmationCode).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/)
    expect(result.pending.confirmationCode).toBe(
      service.pending(invitation.invitationId)?.confirmationCode,
    )
    expect(result.pending.displayName).toBe('Pixel')
  })

  it('gives two different devices two different codes', () => {
    const service = serviceAt({ now: 1_000 })
    const first = service.begin('http://127.0.0.1:8787')
    const second = service.begin('http://127.0.0.1:8787')
    const a = service.request(first.invitationId, { displayName: 'A', publicKey: deviceKey().jwk })
    const b = service.request(second.invitationId, { displayName: 'B', publicKey: deviceKey().jwk })
    expect(a.ok && b.ok && a.pending.confirmationCode !== b.pending.confirmationCode).toBe(true)
  })

  it('issues the nonce the client has to sign, and does not accept one it chose', () => {
    const { service, invitationId, key } = approved()
    // The server's nonce is not anything the client supplied, so a client
    // cannot fix in advance what it will be asked to prove.
    expect(
      service.redeem(invitationId, {
        nonce: 'client-chosen',
        signature: key.sign('client-chosen'),
      }),
    ).toEqual({ ok: false, code: 'invalid_signature' })
  })

  it('redeems an approved invitation and issues a device credential', () => {
    const { service, invitationId, key, nonce } = approved()
    const result = service.redeem(invitationId, { nonce, signature: key.sign(nonce) })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.device.displayName).toBe('Pixel')
    expect(result.device.projectIds).toEqual(['proj_1'])
    expect(result.token).toBeTruthy()
    expect(service.status(invitationId)).toBe('redeemed')
  })

  it('withdraws the approval prompt once the invitation is answered', () => {
    // The desktop kept showing "a device wants to connect" after the phone
    // had paired, and every Approve click then failed as a conflict.
    const changes: string[] = []
    const clock = { now: 1_000 }
    const service = new PairingService({
      now: () => clock.now,
      onChange: () => changes.push('changed'),
    })
    const key = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const registered = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    if (!registered.ok) throw new Error('expected the registration to be accepted')
    service.approve(invitation.invitationId, shownCode(service, invitation.invitationId), [
      'proj_1',
    ])
    expect(service.pending(invitation.invitationId)).toBeDefined()

    const redeemed = service.redeem(invitation.invitationId, {
      nonce: registered.nonce,
      signature: key.sign(registered.nonce),
    })
    expect(redeemed.ok).toBe(true)
    expect(service.pending(invitation.invitationId)).toBeUndefined()
    expect(changes.length).toBeGreaterThan(0)
  })

  it('refuses a signature made by a different key', () => {
    const { service, invitationId, nonce } = approved()
    const impostor = deviceKey()
    const result = service.redeem(invitationId, { nonce, signature: impostor.sign(nonce) })
    expect(result).toEqual({ ok: false, code: 'invalid_signature' })
  })

  it('refuses a signature over a nonce this server never issued', () => {
    const { service, invitationId, nonce, key } = approved()
    const result = service.redeem(invitationId, {
      nonce,
      signature: key.sign('a-different-nonce'),
    })
    expect(result).toEqual({ ok: false, code: 'invalid_signature' })
  })

  it('refuses a nonce issued for another invitation', () => {
    // Two devices asking to pair at once: the nonce one registered with must
    // not redeem the other's invitation.
    const service = serviceAt({ now: 1_000 })
    const first = deviceKey()
    const second = deviceKey()
    const invitationA = service.begin('http://127.0.0.1:8787')
    const invitationB = service.begin('http://127.0.0.1:8787')
    const registeredA = service.request(invitationA.invitationId, {
      displayName: 'A',
      publicKey: first.jwk,
    })
    service.request(invitationB.invitationId, { displayName: 'B', publicKey: second.jwk })
    if (!registeredA.ok) throw new Error('expected the registration to be accepted')
    service.approve(invitationB.invitationId, shownCode(service, invitationB.invitationId), [])

    expect(
      service.redeem(invitationB.invitationId, {
        nonce: registeredA.nonce,
        signature: second.sign(registeredA.nonce),
      }),
    ).toEqual({ ok: false, code: 'invalid_signature' })
  })

  it('refuses a device challenge used as a redemption proof', () => {
    // The other direction of the same binding: a nonce minted for a device
    // that is already paired must not stand in for a registration.
    const { service, invitationId, key } = approved()
    const forDevice = service.challenge('dev_somewhere_else')
    expect(
      service.redeem(invitationId, {
        nonce: forDevice.nonce,
        signature: key.sign(forDevice.nonce),
      }),
    ).toEqual({ ok: false, code: 'invalid_signature' })
  })

  it('refuses a replayed nonce', () => {
    const { service, invitationId, nonce, key } = approved()
    expect(service.redeem(invitationId, { nonce, signature: key.sign(nonce) }).ok).toBe(true)
    const second = service.begin('http://127.0.0.1:8787')
    const registered = service.request(second.invitationId, {
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    if (!registered.ok) throw new Error('expected the registration to be accepted')
    service.approve(second.invitationId, shownCode(service, second.invitationId), [])

    // The signature is genuine, but the nonce that made it fresh is spent, so
    // a captured proof cannot be replayed into a second device.
    expect(service.redeem(second.invitationId, { nonce, signature: key.sign(nonce) })).toEqual({
      ok: false,
      code: 'invalid_signature',
    })
  })

  it('burns the invitation on a bad signature instead of reporting it redeemed', () => {
    const { service, invitationId, nonce } = approved()
    const impostor = deviceKey()
    expect(service.redeem(invitationId, { nonce, signature: impostor.sign(nonce) })).toEqual({
      ok: false,
      code: 'invalid_signature',
    })
    // Claimed, so the wrong key cannot try again — but nobody redeemed it, and
    // saying "redeemed" would be a lie the desktop would show the user.
    expect(service.status(invitationId)).toBe('denied')
    expect(service.devices()).toHaveLength(0)
  })

  it('refuses redemption before the user has approved', () => {
    const service = serviceAt({ now: 1_000 })
    const key = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const registered = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    if (!registered.ok) throw new Error('expected the registration to be accepted')
    expect(
      service.redeem(invitation.invitationId, {
        nonce: registered.nonce,
        signature: key.sign(registered.nonce),
      }),
    ).toEqual({ ok: false, code: 'conflict' })
  })

  it('refuses an approval given to a device that has since been replaced', () => {
    // Whoever photographed the QR can register against it too, and the last
    // registration is the one that waits. The user read the phone's code, so
    // their approval must not land on a key that slipped in behind it.
    const service = serviceAt({ now: 1_000 })
    const phone = deviceKey()
    const intruder = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const invitationId = invitation.invitationId
    service.request(invitationId, { displayName: 'Pixel', publicKey: phone.jwk })
    const seen = shownCode(service, invitationId)
    const swapped = service.request(invitationId, { displayName: 'Pixel', publicKey: intruder.jwk })
    if (!swapped.ok) throw new Error('expected the registration to be accepted')

    expect(service.approve(invitationId, seen, ['proj_1'], true)).toEqual({
      ok: false,
      code: 'conflict',
    })
    // Nothing was granted: the intruder cannot redeem, and the request still
    // waits so the desktop can show the device that is asking now.
    expect(service.status(invitationId)).toBe('pending')
    expect(service.pending(invitationId)?.confirmationCode).toBe(swapped.pending.confirmationCode)
    expect(
      service.redeem(invitationId, {
        nonce: swapped.nonce,
        signature: intruder.sign(swapped.nonce),
      }),
    ).toEqual({ ok: false, code: 'conflict' })
    expect(service.devices()).toEqual([])
  })

  it('takes one spelling of a key, so its code cannot be steered', () => {
    const service = serviceAt({ now: 1_000 })
    const { invitationId } = service.begin('http://127.0.0.1:8787')
    const { jwk } = deviceKey()
    for (const x of [`${jwk.x}!!`, `${jwk.x}=`, ` ${jwk.x}`])
      expect(
        service.request(invitationId, { displayName: 'Pixel', publicKey: { ...jwk, x } }),
      ).toEqual({ ok: false, code: 'unsupported_capability' })
    expect(service.pending(invitationId)).toBeUndefined()
  })

  it('approves the device whose code the user confirmed after it asks again', () => {
    const service = serviceAt({ now: 1_000 })
    const phone = deviceKey()
    const intruder = deviceKey()
    const { invitationId } = service.begin('http://127.0.0.1:8787')
    service.request(invitationId, { displayName: 'Mallory', publicKey: intruder.jwk })
    const registered = service.request(invitationId, { displayName: 'Pixel', publicKey: phone.jwk })
    if (!registered.ok) throw new Error('expected the registration to be accepted')

    expect(service.approve(invitationId, registered.pending.confirmationCode, ['proj_1'])).toEqual({
      ok: true,
    })
    expect(
      service.redeem(invitationId, {
        nonce: registered.nonce,
        signature: phone.sign(registered.nonce),
      }).ok,
    ).toBe(true)
  })

  it('refuses an approval that names no code at all', () => {
    const service = serviceAt({ now: 1_000 })
    const { invitationId } = service.begin('http://127.0.0.1:8787')
    service.request(invitationId, { displayName: 'Pixel', publicKey: deviceKey().jwk })
    expect(service.approve(invitationId, '', ['proj_1'])).toEqual({ ok: false, code: 'conflict' })
    expect(service.status(invitationId)).toBe('pending')
  })

  it('refuses a second redemption of the same invitation', () => {
    const { service, invitationId, key, nonce } = approved()
    expect(service.redeem(invitationId, { nonce, signature: key.sign(nonce) }).ok).toBe(true)
    // Single use, and the second attempt fails closed rather than minting a
    // second device from a QR code someone photographed.
    expect(service.redeem(invitationId, { nonce, signature: key.sign(nonce) })).toEqual({
      ok: false,
      code: 'invitation_used',
    })
    expect(service.devices()).toHaveLength(1)
  })

  it('lets the user deny a request, and denies rather than ignores', () => {
    const service = serviceAt({ now: 1_000 })
    const key = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const registered = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    if (!registered.ok) throw new Error('expected the registration to be accepted')
    service.deny(invitation.invitationId)
    expect(service.status(invitation.invitationId)).toBe('denied')
    expect(
      service.redeem(invitation.invitationId, {
        nonce: registered.nonce,
        signature: key.sign(registered.nonce),
      }),
    ).toEqual({ ok: false, code: 'conflict' })
  })

  it('revokes a device so its credential stops being accepted', () => {
    const { service, invitationId, key, nonce } = approved()
    const redeemed = service.redeem(invitationId, { nonce, signature: key.sign(nonce) })
    expect(redeemed.ok).toBe(true)
    if (!redeemed.ok) return

    expect(service.isDeviceActive(redeemed.device.deviceId)).toBe(true)
    expect(service.revoke(redeemed.device.deviceId)).toBe(true)
    expect(service.isDeviceActive(redeemed.device.deviceId)).toBe(false)
    expect(service.devices()).toHaveLength(0)
  })

  it('reports revoking an unknown device rather than pretending it worked', () => {
    const service = serviceAt({ now: 1_000 })
    expect(service.revoke('dev_never_existed')).toBe(false)
  })

  it('records the last time a device was seen', () => {
    const clock = { now: 1_000 }
    const { service, invitationId, key, nonce } = approved(clock)
    const redeemed = service.redeem(invitationId, { nonce, signature: key.sign(nonce) })
    if (!redeemed.ok) throw new Error('expected redemption')
    clock.now = 9_000
    service.touch(redeemed.device.deviceId)
    expect(service.devices()[0]?.lastSeenAt).toBe(9_000)
  })

  it('only verifies against the key registered for that invitation', () => {
    // Two approved invitations in flight; a signature valid for one must not
    // redeem the other.
    const clock = { now: 1_000 }
    const service = serviceAt(clock)
    const a = deviceKey()
    const b = deviceKey()
    const invA = service.begin('http://127.0.0.1:8787')
    const invB = service.begin('http://127.0.0.1:8787')
    const registeredA = service.request(invA.invitationId, { displayName: 'A', publicKey: a.jwk })
    const registeredB = service.request(invB.invitationId, { displayName: 'B', publicKey: b.jwk })
    service.approve(invA.invitationId, shownCode(service, invA.invitationId), [])
    service.approve(invB.invitationId, shownCode(service, invB.invitationId), [])
    if (!registeredA.ok || !registeredB.ok)
      throw new Error('expected the registrations to be accepted')

    expect(
      service.redeem(invA.invitationId, {
        nonce: registeredA.nonce,
        signature: b.sign(registeredA.nonce),
      }),
    ).toEqual({ ok: false, code: 'invalid_signature' })
  })
})

describe('typed pairing codes', () => {
  it('mints a short code with each invitation and resolves it back', () => {
    const service = serviceAt({ now: 1_000 })
    const invitation = service.begin('http://127.0.0.1:8787')

    expect(invitation.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
    expect(service.resolve(invitation.code)).toEqual({
      ok: true,
      invitationId: invitation.invitationId,
    })
  })

  it('resolves a code typed in lower case with a separator', () => {
    const service = serviceAt({ now: 1_000 })
    const invitation = service.begin('http://127.0.0.1:8787')
    const typed = `${invitation.code.slice(0, 4)}-${invitation.code.slice(4)}`.toLowerCase()

    expect(service.resolve(typed)).toEqual({ ok: true, invitationId: invitation.invitationId })
  })

  it('gives two invitations two different codes', () => {
    const service = serviceAt({ now: 1_000 })
    expect(service.begin('http://127.0.0.1:8787').code).not.toBe(
      service.begin('http://127.0.0.1:8787').code,
    )
  })

  it('answers a wrong code and an expired one identically', () => {
    const clock = { now: 1_000 }
    const service = serviceAt(clock)
    const invitation = service.begin('http://127.0.0.1:8787')

    expect(service.resolve('00000000')).toEqual({ ok: false, code: 'not_found' })
    clock.now = invitation.expiresAt + 1
    expect(service.resolve(invitation.code)).toEqual({ ok: false, code: 'not_found' })
  })

  it('stops resolving a code once its invitation is answered', () => {
    const service = serviceAt({ now: 1_000 })
    const key = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const registered = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    if (!registered.ok) throw new Error('expected the registration to be accepted')
    service.approve(invitation.invitationId, shownCode(service, invitation.invitationId), [
      'proj_1',
    ])
    service.redeem(invitation.invitationId, {
      nonce: registered.nonce,
      signature: key.sign(registered.nonce),
    })

    expect(service.resolve(invitation.code)).toEqual({ ok: false, code: 'not_found' })
    expect(service.invitationCode(invitation.invitationId)).toBeNull()
  })

  it('stops resolving a code the user denied', () => {
    const service = serviceAt({ now: 1_000 })
    const invitation = service.begin('http://127.0.0.1:8787')
    service.request(invitation.invitationId, { displayName: 'Pixel', publicKey: deviceKey().jwk })
    service.deny(invitation.invitationId)

    expect(service.resolve(invitation.code)).toEqual({ ok: false, code: 'not_found' })
  })

  it('disables the code after too many wrong guesses and leaves the link working', () => {
    let changes = 0
    const service = new PairingService({ now: () => 1_000, onChange: () => changes++ })
    const invitation = service.begin('http://127.0.0.1:8787')

    for (let attempt = 0; attempt < 8; attempt++) service.resolve('00000000')
    expect(service.resolve(invitation.code).ok).toBe(true)

    service.resolve('00000000')
    expect(service.resolve(invitation.code)).toEqual({ ok: false, code: 'not_found' })
    expect(service.invitationCode(invitation.invitationId)).toBeNull()
    // The desktop has to hear about it to tell the user to mint a new code.
    expect(changes).toBe(1)
    expect(service.status(invitation.invitationId)).toBe('pending')
    expect(
      service.request(invitation.invitationId, {
        displayName: 'Pixel',
        publicKey: deviceKey().jwk,
      }).ok,
    ).toBe(true)
  })

  it('does not count malformed input as a guess', () => {
    const service = serviceAt({ now: 1_000 })
    const invitation = service.begin('http://127.0.0.1:8787')

    for (let attempt = 0; attempt < 20; attempt++) service.resolve('https://ari.tailnet.ts.net/')
    expect(service.resolve(invitation.code).ok).toBe(true)
  })
})

describe('device credentials', () => {
  it('authenticates a device from the token it was issued', () => {
    const { service, invitationId, key, nonce } = approved()
    const redeemed = service.redeem(invitationId, { nonce, signature: key.sign(nonce) })
    if (!redeemed.ok) throw new Error('expected redemption')
    // The token is the only thing the client keeps in memory, so it has to
    // name the device on its own — an id the client never received is no use.
    expect(service.authenticate(redeemed.token)?.deviceId).toBe(redeemed.device.deviceId)
  })

  it('refuses a token that was never issued', () => {
    const { service, invitationId, key, nonce } = approved()
    service.redeem(invitationId, { nonce, signature: key.sign(nonce) })
    expect(service.authenticate('not-a-real-token')).toBeUndefined()
    expect(service.authenticate('')).toBeUndefined()
  })

  it('stops authenticating a token once its device is revoked', () => {
    const { service, invitationId, key, nonce } = approved()
    const redeemed = service.redeem(invitationId, { nonce, signature: key.sign(nonce) })
    if (!redeemed.ok) throw new Error('expected redemption')
    expect(service.revoke(redeemed.device.deviceId)).toBe(true)
    // Revocation is the whole point of the device list; a credential that
    // outlives it would make the list decorative.
    expect(service.authenticate(redeemed.token)).toBeUndefined()
  })

  it('stops authenticating a token that has aged out', () => {
    const clock = { now: 1_000 }
    const service = new PairingService({
      now: () => clock.now,
      invitationTtlMs: 5 * 60 * 1000,
      tokenTtlMs: 60 * 60 * 1000,
    })
    const key = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const registered = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    if (!registered.ok) throw new Error('expected the registration to be accepted')
    service.approve(invitation.invitationId, shownCode(service, invitation.invitationId), [])
    const redeemed = service.redeem(invitation.invitationId, {
      nonce: registered.nonce,
      signature: key.sign(registered.nonce),
    })
    if (!redeemed.ok) throw new Error('expected redemption')

    expect(service.authenticate(redeemed.token)).toBeDefined()
    clock.now += 60 * 60 * 1000 + 1
    // The token is operational and short-lived by design; the device key, not
    // this, is what makes the pairing remembered.
    expect(service.authenticate(redeemed.token)).toBeUndefined()
  })

  it('keeps two devices on their own tokens', () => {
    const service = serviceAt({ now: 1_000 })
    const a = deviceKey()
    const b = deviceKey()
    const invA = service.begin('http://127.0.0.1:8787')
    const invB = service.begin('http://127.0.0.1:8787')
    const regA = service.request(invA.invitationId, { displayName: 'A', publicKey: a.jwk })
    const regB = service.request(invB.invitationId, { displayName: 'B', publicKey: b.jwk })
    if (!regA.ok || !regB.ok) throw new Error('expected the registrations to be accepted')
    service.approve(invA.invitationId, shownCode(service, invA.invitationId), [])
    service.approve(invB.invitationId, shownCode(service, invB.invitationId), [])
    const first = service.redeem(invA.invitationId, {
      nonce: regA.nonce,
      signature: a.sign(regA.nonce),
    })
    const second = service.redeem(invB.invitationId, {
      nonce: regB.nonce,
      signature: b.sign(regB.nonce),
    })
    if (!first.ok || !second.ok) throw new Error('expected both redemptions')
    expect(first.token).not.toBe(second.token)
    expect(service.authenticate(first.token)?.displayName).toBe('A')
    expect(service.authenticate(second.token)?.displayName).toBe('B')
  })
})

describe('remembered devices', () => {
  function paired(): {
    service: PairingService
    key: ReturnType<typeof deviceKey>
    deviceId: string
    token: string
  } {
    const { service, invitationId, key, nonce } = approved()
    const redeemed = service.redeem(invitationId, { nonce, signature: key.sign(nonce) })
    if (!redeemed.ok) throw new Error('expected redemption')
    return { service, key, deviceId: redeemed.device.deviceId, token: redeemed.token }
  }

  it('exchanges a fresh proof for a new token without re-pairing', () => {
    const { service, key, deviceId, token } = paired()
    const challenge = service.challenge(deviceId)
    const result = service.authorize(deviceId, {
      nonce: challenge.nonce,
      signature: key.sign(challenge.nonce),
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.device.deviceId).toBe(deviceId)
    expect(result.device.projectIds).toEqual(['proj_1'])
    expect(result.token).not.toBe(token)
    expect(service.authenticate(result.token)?.deviceId).toBe(deviceId)
  })

  it('answers a challenge for a device it does not know', () => {
    const { service } = paired()
    // Issued either way, so this route tells someone guessing ids nothing.
    expect(service.challenge('dev_never_existed').nonce).toBeTruthy()
  })

  it('refuses to authorize a device it does not know', () => {
    const { service, key } = paired()
    const challenge = service.challenge('dev_never_existed')
    expect(
      service.authorize('dev_never_existed', {
        nonce: challenge.nonce,
        signature: key.sign(challenge.nonce),
      }),
    ).toEqual({ ok: false, code: 'not_found' })
  })

  it('reports a revoked device as revoked rather than as a stranger', () => {
    const { service, key, deviceId } = paired()
    expect(service.revoke(deviceId)).toBe(true)
    const challenge = service.challenge(deviceId)
    // The phone has to be able to tell "your access was withdrawn" from "this
    // desktop does not know you", because only one of those is worth offering
    // to pair again.
    expect(
      service.authorize(deviceId, { nonce: challenge.nonce, signature: key.sign(challenge.nonce) }),
    ).toEqual({ ok: false, code: 'access_revoked' })
  })

  it('refuses a proof signed by another key', () => {
    const { service, deviceId } = paired()
    const impostor = deviceKey()
    const challenge = service.challenge(deviceId)
    expect(
      service.authorize(deviceId, {
        nonce: challenge.nonce,
        signature: impostor.sign(challenge.nonce),
      }),
    ).toEqual({ ok: false, code: 'invalid_signature' })
  })

  it('refuses a challenge issued for a different device', () => {
    const service = serviceAt({ now: 1_000 })
    const one = deviceKey()
    const two = deviceKey()
    const invOne = service.begin('http://127.0.0.1:8787')
    const invTwo = service.begin('http://127.0.0.1:8787')
    const regOne = service.request(invOne.invitationId, { displayName: 'One', publicKey: one.jwk })
    const regTwo = service.request(invTwo.invitationId, { displayName: 'Two', publicKey: two.jwk })
    if (!regOne.ok || !regTwo.ok) throw new Error('expected the registrations to be accepted')
    service.approve(invOne.invitationId, shownCode(service, invOne.invitationId), [])
    service.approve(invTwo.invitationId, shownCode(service, invTwo.invitationId), [])
    const redeemedOne = service.redeem(invOne.invitationId, {
      nonce: regOne.nonce,
      signature: one.sign(regOne.nonce),
    })
    const redeemedTwo = service.redeem(invTwo.invitationId, {
      nonce: regTwo.nonce,
      signature: two.sign(regTwo.nonce),
    })
    if (!redeemedOne.ok || !redeemedTwo.ok) throw new Error('expected both redemptions')

    const challenge = service.challenge(redeemedOne.device.deviceId)
    expect(
      service.authorize(redeemedTwo.device.deviceId, {
        nonce: challenge.nonce,
        signature: two.sign(challenge.nonce),
      }),
    ).toEqual({ ok: false, code: 'invalid_signature' })
  })

  it('refuses a replayed authorization proof', () => {
    const { service, key, deviceId } = paired()
    const challenge = service.challenge(deviceId)
    const proof = { nonce: challenge.nonce, signature: key.sign(challenge.nonce) }
    expect(service.authorize(deviceId, proof).ok).toBe(true)
    expect(service.authorize(deviceId, proof)).toEqual({ ok: false, code: 'invalid_signature' })
  })
})

describe('pairing persistence', () => {
  function restored(state: PersistedPairing): PairingService {
    return new PairingService({ now: () => 1_000, restored: state })
  }

  function pairedService(clock = { now: 1_000 }): {
    service: PairingService
    saved: PersistedPairing[]
    key: ReturnType<typeof deviceKey>
    deviceId: string
    token: string
  } {
    const saved: PersistedPairing[] = []
    const service = new PairingService({
      now: () => clock.now,
      persist: { save: (state) => saved.push(state) },
    })
    const key = deviceKey()
    const invitation = service.begin('http://127.0.0.1:8787')
    const registered = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: key.jwk,
    })
    if (!registered.ok) throw new Error('expected the registration to be accepted')
    service.approve(invitation.invitationId, shownCode(service, invitation.invitationId), [
      'proj_1',
    ])
    const redeemed = service.redeem(invitation.invitationId, {
      nonce: registered.nonce,
      signature: key.sign(registered.nonce),
    })
    if (!redeemed.ok) throw new Error('expected redemption')
    return { service, saved, key, deviceId: redeemed.device.deviceId, token: redeemed.token }
  }

  it('remembers a device across a restart, and hands it a new token', () => {
    const first = pairedService()
    const state = first.service.toPersisted()
    const second = restored(state)

    expect(second.devices()).toHaveLength(1)
    expect(second.devices()[0]?.deviceId).toBe(first.deviceId)
    expect(second.devices()[0]?.projectIds).toEqual(['proj_1'])
    // The token was never written down, so the phone proves its key again —
    // and gets a different token, not the one it happened to still hold.
    expect(second.authenticate(first.token)).toBeUndefined()
    const challenge = second.challenge(first.deviceId)
    const authorized = second.authorize(first.deviceId, {
      nonce: challenge.nonce,
      signature: first.key.sign(challenge.nonce),
    })
    expect(authorized.ok).toBe(true)
    if (!authorized.ok) return
    expect(authorized.token).not.toBe(first.token)
    expect(second.authenticate(authorized.token)?.deviceId).toBe(first.deviceId)
  })

  it('writes down nothing that a token could be minted from', () => {
    const { service, token } = pairedService()
    const written = JSON.stringify(service.toPersisted())
    // A copy of this file must not be a working credential, so the token and
    // its digest are both absent from it.
    expect(written).not.toContain(token)
    expect(written).toContain('publicKey')
  })

  it('keeps the revocation across a restart', () => {
    const { service, deviceId, key } = pairedService()
    expect(service.revoke(deviceId)).toBe(true)
    const second = restored(service.toPersisted())

    expect(second.devices()).toHaveLength(0)
    expect(second.isDeviceActive(deviceId)).toBe(false)
    const challenge = second.challenge(deviceId)
    expect(
      second.authorize(deviceId, { nonce: challenge.nonce, signature: key.sign(challenge.nonce) }),
    ).toEqual({ ok: false, code: 'access_revoked' })
  })

  it('saves on every change a restart has to remember', () => {
    const { saved } = pairedService()
    // One for the pairing itself; revocation is covered above.
    expect(saved.length).toBeGreaterThan(0)
    expect(saved[saved.length - 1]?.devices).toHaveLength(1)
  })

  it("edits a device's grants and keeps them across a restart", () => {
    const { service, saved, token, deviceId } = pairedService()
    expect(service.updateGrants(deviceId, ['proj_2', 'proj_2', 'proj_3'], true)).toBe(true)

    const device = service.authenticate(token)
    expect(device?.projectIds).toEqual(['proj_2', 'proj_3'])
    expect(device?.allowTerminal).toBe(true)
    expect(saved[saved.length - 1]?.devices[0]?.projectIds).toEqual(['proj_2', 'proj_3'])
    expect(saved[saved.length - 1]?.devices[0]?.allowTerminal).toBe(true)

    const second = restored(service.toPersisted())
    expect(second.devices()[0]?.projectIds).toEqual(['proj_2', 'proj_3'])
    expect(second.devices()[0]?.allowTerminal).toBe(true)
  })

  it('refuses to edit an unknown or revoked device', () => {
    const { service, saved, deviceId } = pairedService()
    expect(service.updateGrants('dev_missing', ['proj_1'], false)).toBe(false)
    expect(service.revoke(deviceId)).toBe(true)
    const before = saved.length
    expect(service.updateGrants(deviceId, ['proj_1'], true)).toBe(false)
    expect(saved.length).toBe(before)
  })

  it('drops a restored record whose key is not usable', () => {
    // A truncated or hand-edited file must not produce a device that can never
    // authenticate and can never be explained.
    const service = restored({
      devices: [
        {
          deviceId: 'dev_broken',
          displayName: 'Broken',
          projectIds: [],
          pairedAt: 1,
          lastSeenAt: null,
          publicKey: { kty: 'EC', crv: 'P-256', x: 'not-base64url', y: 'nope' },
        },
      ],
      revoked: [],
    })
    expect(service.devices()).toHaveLength(0)
  })
})

describe('pairing public key material', () => {
  it('defaults terminal authority off and persists only explicit desktop approval', () => {
    for (const grant of [false, true]) {
      const service = serviceAt({ now: 1000 })
      const key = deviceKey()
      const { invitationId } = service.begin('http://127.0.0.1:8787')
      const requested = service.request(invitationId, { displayName: 'Phone', publicKey: key.jwk })
      if (!requested.ok) throw new Error('Registration refused')
      const nonce = requested.nonce
      if (grant) service.approve(invitationId, shownCode(service, invitationId), ['proj_1'], true)
      else service.approve(invitationId, shownCode(service, invitationId), ['proj_1'])
      const result = service.redeem(invitationId, { nonce, signature: key.sign(nonce) })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.device.allowTerminal).toBe(grant)
      expect(
        new PairingService({ now: () => 1000, restored: service.toPersisted() }).devices()[0]
          ?.allowTerminal,
      ).toBe(grant)
    }
  })
  it('rejects a key that is not a P-256 EC key', () => {
    const service = serviceAt({ now: 1_000 })
    const invitation = service.begin('http://127.0.0.1:8787')
    const result = service.request(invitation.invitationId, {
      displayName: 'Pixel',
      publicKey: { kty: 'RSA', crv: 'P-256', x: 'a', y: 'b' } as never,
    })
    expect(result.ok).toBe(false)
  })

  it('accepts a real P-256 key', () => {
    const service = serviceAt({ now: 1_000 })
    const invitation = service.begin('http://127.0.0.1:8787')
    expect(
      service.request(invitation.invitationId, { displayName: 'Pixel', publicKey: deviceKey().jwk })
        .ok,
    ).toBe(true)
    // And the material really is usable as a key.
    expect(() => createPublicKey({ key: deviceKey().jwk, format: 'jwk' })).not.toThrow()
  })
})
