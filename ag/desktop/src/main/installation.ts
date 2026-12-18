import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { Problem } from '../shared.ts'

// This key identifies an installation for one AG origin. It never signs
// arbitrary renderer input and it is not a substitute for the PKCE login.
export function newInstallation() {
  return generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')
}
export function installation(encoded: string) {
  const privateKey = createPrivateKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'pkcs8' })
  const publicKey = createPublicKey(privateKey).export({ format: 'jwk' })
  if (publicKey.crv !== 'Ed25519' || !publicKey.x) throw new Problem('storage')
  const publicID = publicKey.x
  const id = createHash('sha256').update(Buffer.from(publicID, 'base64url')).digest('hex').slice(0, 32)
  return {
    id,
    proof(code: string) {
      if (!/^[\w-]{43}$/.test(code)) throw new Problem('protocol')
      return {
        public_key: publicID,
        signature: sign(null, Buffer.from('AG Desktop installation v1\n' + code), privateKey).toString(
          'base64url'
        )
      }
    }
  }
}
export type Installation = ReturnType<typeof installation>

export function validRemark(note: unknown): note is string {
  return (
    typeof note === 'string' &&
    note.trim() === note &&
    Array.from(note).length <= 48 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(note)
  )
}
