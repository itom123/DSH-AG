// Independent test verifier for the in-memory peer. No private keys or signing here.
import { createHash, createPublicKey, verify } from 'node:crypto'
type ProofInput = { method: string; path: string; nonce: string; body: Uint8Array }

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function proofMessage(input: ProofInput): string {
  return ['AG Harness managed v1', input.method, input.path, input.nonce, sha256Hex(input.body)].join('\n')
}

export function deviceIdOf(publicKey: string): string {
  return createHash('sha256')
    .update(Buffer.from(publicKey, 'base64url'))
    .digest()
    .subarray(0, 16)
    .toString('hex')
}

export function verifyProof(publicKey: string, message: string, signature: string): boolean {
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' })
    const raw = Buffer.from(signature, 'base64url')
    return raw.length === 64 && verify(null, Buffer.from(message, 'utf8'), key, raw)
  } catch {
    return false
  }
}
