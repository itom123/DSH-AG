// Managed installation key material (main process only).
//
// Replaces the lifecycle's assumed InstallationSigner seam. Only key generation and PKCS#8
// (de)serialisation happen here; there is deliberately no sign() call here. Every
// signature is produced inside proof's ManagedTransport by its module-private signer, so the proof
// message, nonce handling and signature have exactly one implementation.

import { createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { InstallationKey } from './deps.ts'

/**
 * The lifecycle's persisted identity. `secret` is the Ed25519 private key as PKCS#8 DER, unpadded
 * base64url: opaque material that only the protected store may hold. `publicKey`/`deviceId` come
 * from proof's InstallationKey (32 raw bytes base64url; hex of the first 16 bytes of SHA-256).
 */
export type Installation = { secret: string; publicKey: string; deviceId: string }

/** Fresh, separate managed identity (never the personal installation key). */
export function generateInstallation(): { installation: Installation; key: InstallationKey } {
  const { privateKey } = generateKeyPairSync('ed25519')
  const key = new InstallationKey(privateKey)
  const secret = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
  return { installation: { secret, publicKey: key.publicKey, deviceId: key.deviceId }, key }
}

/**
 * Rebuilds the opaque key from protected material. Refuses anything that is not canonical PKCS#8
 * of an Ed25519 private key belonging to `deviceId`. Errors never carry the material.
 */
export function installationKey(secret: string, deviceId: string): InstallationKey {
  let privateKey: KeyObject
  try {
    privateKey = createPrivateKey({ key: Buffer.from(secret, 'base64url'), format: 'der', type: 'pkcs8' })
  } catch {
    throw new Error('managed installation key unreadable')
  }
  if (privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url') !== secret)
    throw new Error('managed installation key not canonical')
  const key = new InstallationKey(privateKey)
  if (key.deviceId !== deviceId) throw new Error('managed installation key does not match its device')
  return key
}
