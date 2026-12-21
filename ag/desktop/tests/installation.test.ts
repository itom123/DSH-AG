import test from 'node:test'
import assert from 'node:assert/strict'
import { createPublicKey, verify } from 'node:crypto'
import { installation, newInstallation, validRemark } from '../src/main/installation.ts'
import { nonce, errorFor } from '../src/main/client.ts'
import { rejects } from './fixture.ts'

test('installation proofs bind the one-use code and leave private material out of the result', () => {
  const encoded = newInstallation()
  const identity = installation(encoded)
  const again = installation(encoded)
  const code = nonce()
  const signed = identity.proof(code)
  assert.match(identity.id, /^[a-f0-9]{32}$/)
  assert.equal(again.id, identity.id)
  assert.notEqual(installation(newInstallation()).id, identity.id)
  assert.deepEqual(Object.keys(signed).sort(), ['public_key', 'signature'])
  assert.ok(!JSON.stringify({ identity, signed }).includes(encoded))
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: signed.public_key }, format: 'jwk' })
  const valid = (s: string) =>
    verify(
      null,
      Buffer.from('AG Desktop installation v1\n' + s),
      pub,
      Buffer.from(signed.signature, 'base64url')
    )
  assert.ok(valid(code))
  assert.ok(!valid(nonce()))
  assert.throws(() => identity.proof('abc'), rejects('protocol'))
})

test('device labels reject hidden formatting, multiline, lone surrogates and overlong names', () => {
  for (const s of ['', '工作室 02', '台'.repeat(48), '🖥'.repeat(48)]) assert.equal(validRemark(s), true)
  for (const s of ['\n', 'a\u202eb', 'a\u200db', '\ud800', '台'.repeat(49), null, 23, ' leading'])
    assert.equal(validRemark(s), false)
  assert.equal(errorFor(403, { reason: 'DESKTOP_APPROVAL_REQUIRED' }), 'deviceApproval')
  assert.equal(errorFor(403, { reason: 'DESKTOP_KEY_LOCKED' }), 'keyPaused')
  assert.equal(errorFor(409, { reason: 'DESKTOP_DEVICE_CONFLICT' }), 'deviceConflict')
  assert.equal(errorFor(401, { reason: 'DESKTOP_ASSIGNMENT_CHANGED' }), 'expired')
})
