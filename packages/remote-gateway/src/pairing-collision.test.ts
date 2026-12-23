import { expect, it, vi } from 'vitest'
import type * as Remote from '@ari/contracts/remote'
import { PairingService } from './pairing'
import { deviceKey } from './testing/device-key'

// The real code is a short hash, so two keys with one code can be searched
// for. Here every key made from the same pool shows the same one.
const shown = vi.hoisted(() => ({ codes: new Map<string, string>() }))
vi.mock('@ari/contracts/remote', async (load) => ({
  ...(await load<typeof Remote>()),
  pairingConfirmationCode: (material: string) => shown.codes.get(material) ?? 'OTHR-CODE',
}))

it('refuses a look-alike key even when another request came in between', () => {
  const service = new PairingService()
  const [phone, decoy, intruder] = [deviceKey(), deviceKey(), deviceKey()]
  for (const key of [phone, intruder]) shown.codes.set(`${key.jwk.x}.${key.jwk.y}`, 'SAME-CODE')
  const { invitationId } = service.begin('https://phone.example')
  const ask = (key: ReturnType<typeof deviceKey>) =>
    service.request(invitationId, { displayName: 'Pixel', publicKey: key.jwk })

  expect(ask(phone).ok).toBe(true)
  expect(ask(decoy).ok).toBe(true)
  expect(ask(intruder)).toEqual({ ok: false, code: 'conflict' })
  // The phone itself may ask again, and is the one the code approves.
  expect(ask(phone).ok).toBe(true)
  expect(service.pending(invitationId)?.publicKey).toEqual(phone.jwk)
  expect(service.approve(invitationId, 'SAME-CODE')).toEqual({ ok: true })
})
