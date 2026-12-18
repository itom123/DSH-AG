import assert from 'node:assert/strict'
import { generateKeyPairSync, randomInt, type KeyObject } from 'node:crypto'
import { inspect } from 'node:util'
import {
  InstallationKey,
  ManagedError,
  type ErrorReason,
  type ManagedCode
} from '../../../src/main/managed/proof/index.ts'

export const utf8 = (s: string) => new TextEncoder().encode(s)
export const text = (b: Uint8Array) => new TextDecoder().decode(b)

/** Test-time, in-memory Ed25519 installation key; never persisted. */
export function newKey(): { key: InstallationKey; privateKey: KeyObject } {
  const { privateKey } = generateKeyPairSync('ed25519')
  return { key: new InstallationKey(privateKey), privateKey }
}

/** Synthetic eight-digit PIN with a leading zero, generated per run. */
export const syntheticPin = () => `0${String(randomInt(0, 10_000_000)).padStart(7, '0')}`

/** assert.throws / assert.rejects matcher that prints only codes, never values. */
export const rejects = (code: ManagedCode, reason: ErrorReason) => (e: unknown) => {
  assert.ok(e instanceof ManagedError, 'expected a ManagedError')
  assert.equal(e.code, code)
  assert.equal(e.reason, reason)
  return true
}

/** Everything an accidental log line, JSON dump or Electron IPC message could expose. */
export function surfaces(value: unknown): string {
  let cloned = ''
  try {
    cloned = JSON.stringify(structuredClone(value)) ?? ''
  } catch {
    cloned = ''
  }
  let plain = ''
  try {
    plain = String(value)
  } catch {
    plain = ''
  }
  return [
    JSON.stringify(value) ?? '',
    inspect(value, { depth: 10, showHidden: true, getters: true }),
    plain,
    cloned
  ].join('\n')
}

/** Fails without printing the material it looked for. */
export function assertNoLeak(value: unknown, secrets: readonly string[]) {
  const all = surfaces(value)
  const leaked = secrets.filter(s => s.length >= 8 && all.includes(s)).length
  assert.equal(leaked, 0, 'credential, PIN, nonce, key or sentinel material reached an observable surface')
}
