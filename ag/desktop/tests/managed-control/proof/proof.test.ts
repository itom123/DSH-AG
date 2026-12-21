// Pure, offline contract probes: no network, no clock, no storage.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createHash,
  createPublicKey,
  createSecretKey,
  generateKeyPairSync,
  randomBytes,
  verify
} from 'node:crypto'
import {
  DEVICE_ROUTES,
  GATEWAY_ROUTES,
  InstallationKey,
  MANAGED_ERROR_CODES,
  ManagedSecret,
  bodyDigest,
  deviceIdFor,
  errorFromResponse,
  imageRequestBody,
  isSignedRoute,
  proofMessage,
  type SecretKind
} from '../../../src/main/managed/proof/index.ts'
import { cleanLabel, isManagedCode } from '../../../src/main/managed/proof/wire.ts'
import { STATUS } from '../sim/server.ts'
import {
  B,
  DEVICE_TABLE,
  ERRORS,
  FORBIDDEN_PATHS,
  GATEWAY_TABLE,
  SENTINELS,
  SHA256_BRACES,
  SHA256_EMPTY,
  VECTOR
} from './frozen.ts'
import { assertNoLeak, newKey, rejects, text, utf8 } from './helpers.ts'

const nonce = () => randomBytes(32).toString('base64url')
const POLICY = `${B}/device/policy`
const HEARTBEAT = `${B}/device/heartbeat`

test('frozen public vector: exact proof bytes, device id and Ed25519 signature', () => {
  const message = proofMessage(VECTOR.method, VECTOR.path, VECTOR.nonce, utf8(VECTOR.body))
  assert.ok(text(message) === VECTOR.message, 'canonical message differs from the frozen vector')
  assert.ok(!VECTOR.message.endsWith('\n') && !VECTOR.message.includes('\r'), 'LF separators, no final LF')
  assert.equal(deviceIdFor(VECTOR.public_key), VECTOR.device_id)
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: VECTOR.public_key }, format: 'jwk' })
  const sig = Buffer.from(VECTOR.signature, 'base64url')
  assert.equal(sig.length, 64)
  assert.ok(verify(null, message, pub, sig), 'frozen signature must verify over the client-built bytes')
  // The signature binds every component: one change anywhere fails.
  const parts = VECTOR.message.split('\n')
  const variants = [
    ['AG Harness managed v1', 'GET', ...parts.slice(2)],
    [...parts.slice(0, 2), `${VECTOR.path}/`, ...parts.slice(3)],
    [...parts.slice(0, 3), nonce(), parts[4]],
    [...parts.slice(0, 4), createHash('sha256').update('{ }').digest('hex')],
    [...parts.slice(0, 4), (parts[4] ?? '').toUpperCase()],
    ['AG Desktop installation v1', ...parts.slice(1)]
  ].map(p => p.join('\n'))
  variants.push(`${VECTOR.message}\n`, VECTOR.message.replaceAll('\n', '\r\n'))
  for (const v of variants) assert.equal(verify(null, Buffer.from(v), pub, sig), false)
})

test('GET signs empty bytes; POST empty operations sign exactly the two bytes {}', () => {
  const n = nonce()
  assert.equal(bodyDigest(new Uint8Array(0)), SHA256_EMPTY)
  assert.equal(bodyDigest(utf8('{}')), SHA256_BRACES)
  assert.ok(text(proofMessage('GET', POLICY, n, new Uint8Array(0))).endsWith(`\n${SHA256_EMPTY}`))
  assert.ok(text(proofMessage('POST', HEARTBEAT, n, utf8('{}'))).endsWith(`\n${SHA256_BRACES}`))
  assert.ok(
    text(proofMessage('GET', '/v1/models', n, new Uint8Array(0))).startsWith(
      'AG Harness managed v1\nGET\n/v1/models\n'
    )
  )
  assert.throws(() => proofMessage('GET', POLICY, n, utf8('{}')), rejects('MANAGED_INVALID_REQUEST', 'input'))
  assert.throws(
    () => proofMessage('POST', HEARTBEAT, n, new Uint8Array(0)),
    rejects('MANAGED_INVALID_REQUEST', 'input')
  )
  for (const bad of [
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    `${'A'.repeat(42)}=`,
    `${'A'.repeat(42)}+`,
    `${'A'.repeat(42)}/`
  ])
    assert.throws(
      () => proofMessage('POST', HEARTBEAT, bad, utf8('{}')),
      rejects('MANAGED_PROOF_INVALID', 'nonce')
    )
})

const deviceV2 = [...DEVICE_TABLE]
deviceV2.splice(
  deviceV2.findIndex(([, p]) => p === '/quota'),
  0,
  ['GET', '/binding', 'hgd1', null],
  ['GET', '/allowance', 'hga1', null]
)

test('the client route table is frozen v1 plus the two scoped device-key reads', () => {
  const auth = (r: { bearer: string | null; proof: boolean }) => r.bearer ?? (r.proof ? 'proof' : 'none')
  const device = Object.values(DEVICE_ROUTES).map(r => [r.method, r.path, auth(r)])
  assert.deepEqual(
    device,
    deviceV2.map(([m, p, a]) => [m, `${B}/device${p}`, a])
  )
  assert.deepEqual(
    Object.values(GATEWAY_ROUTES).map(r => [r.method, r.path, auth(r)]),
    GATEWAY_TABLE.map(([m, p]) => [m, p, 'hga1'])
  )
  const codes: string[] = [...ERRORS]
  codes.splice(codes.indexOf('MANAGED_DEVICE_REVOKED'), 0, 'MANAGED_DEVICE_KEY_UPGRADE_REQUIRED')
  assert.deepEqual([...MANAGED_ERROR_CODES], codes)
  const code = 'MANAGED_DEVICE_KEY_UPGRADE_REQUIRED'
  assert.equal(errorFromResponse(409, { code, message: code }).code, code)
})

test('only the canonical METHOD and exact escaped path of a frozen signed route can be signed', () => {
  for (const [method, suffix] of deviceV2) {
    const path = `${B}/device${suffix}`
    assert.equal(isSignedRoute(method, path), suffix !== '/challenge', `${method} ${suffix}`)
    assert.equal(isSignedRoute(method === 'GET' ? 'POST' : 'GET', path), false)
    for (const m of [
      method.toLowerCase(),
      ` ${method}`,
      `${method} `,
      'PUT',
      'HEAD',
      'OPTIONS',
      'DELETE',
      'PATCH'
    ])
      assert.equal(isSignedRoute(m, path), false)
  }
  for (const [method, path] of GATEWAY_TABLE) assert.equal(isSignedRoute(method, path), true)
  const p = HEARTBEAT
  const variants = [
    `${p}/`,
    p.replace('/device/', '/device//'),
    p.replace('/device/', '/device/./'),
    p.replace('/device/', '/x/../device/'),
    p.replace('heartbeat', 'heart%62eat'),
    p.replace('/device/', '/device%2F'),
    p.toUpperCase(),
    p.replace('device', 'Device'),
    `${p}?x=1`,
    `${p}#x`,
    `${p};x`,
    p.replaceAll('/', '\\'),
    ` ${p}`,
    `${p} `,
    `${p}\u0000`,
    p.replace('e', 'е'),
    `http://127.0.0.1${p}`,
    p.slice(1),
    B + '/device/heartbeat/../policy'
  ]
  for (const v of variants) {
    assert.equal(isSignedRoute('POST', v), false)
    assert.throws(
      () => proofMessage('POST', v, nonce(), utf8('{}')),
      rejects('MANAGED_INVALID_REQUEST', 'route')
    )
  }
})

test('/v1/usage, all of its aliases and every fixture forbidden path are unsignable', () => {
  const aliases = [
    '/v1/usage',
    '/usage',
    '/v1/usage/',
    '/V1/usage',
    '/v1//usage',
    '//v1/usage',
    '/v1/./usage',
    '/v1/x/../usage',
    '/v1/%75sage',
    '/v1/usage%2F',
    '/v1/usage?x=1',
    '/v1/usage#x',
    '/v1/usage;x',
    '\\v1\\usage',
    '/api/v1/usage',
    '/api/v1/usage/stats',
    '/v1/sub2api/billing',
    '/antigravity/v1/usage',
    '/v1/dashboard/billing/usage',
    '/dashboard/billing/usage',
    '/v1/dashboard/billing/subscription',
    '/chat/completions',
    '/images/generations',
    '/models',
    '/responses',
    '/v1/models/fixture-chat-alias',
    '/v1/images/generations/async',
    '/v1/images/edits/async',
    '/v1/embeddings',
    '/v1/messages',
    '/v1beta/models',
    '/backend-api/codex/responses',
    '/api/v1/desktop/revoke',
    `${B}/owner/state`,
    `${B}/owner/requests`,
    `${B}/capabilities`,
    `${B}/device/challenge`,
    ...FORBIDDEN_PATHS
  ]
  for (const path of aliases)
    for (const method of ['GET', 'POST'])
      assert.equal(isSignedRoute(method, path), false, `${method} ${path}`)
  const every = [...Object.values(DEVICE_ROUTES), ...Object.values(GATEWAY_ROUTES)]
    .map(r => r.path)
    .join('\n')
  assert.ok(!/usage|billing|owner|desktop|admin/.test(every))
})

test('InstallationKey wraps a synthetic Ed25519 key without exposing its private material', () => {
  const { key, privateKey } = newKey()
  const raw = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32)
  assert.equal(key.publicKey, raw.toString('base64url'))
  assert.equal(key.deviceId, createHash('sha256').update(raw).digest('hex').slice(0, 32))
  assert.equal(deviceIdFor(key.publicKey), key.deviceId)
  assert.ok(Object.isFrozen(key))
  const jwk = privateKey.export({ format: 'jwk' })
  const der = privateKey.export({ format: 'der', type: 'pkcs8' })
  const seed = Buffer.from(jwk.d ?? '', 'base64url')
  assertNoLeak(key, [
    jwk.d ?? '',
    seed.toString('hex'),
    seed.toString('base64'),
    der.toString('base64'),
    der.toString('hex')
  ])
  const clone = structuredClone(key) as unknown as Record<string, unknown>
  assert.ok(
    Object.values(clone).every(v => typeof v === 'string'),
    'IPC clone carries no KeyObject'
  )
  assert.deepEqual(JSON.parse(JSON.stringify(key)), { device_id: key.deviceId })
  const others: unknown[] = [
    generateKeyPairSync('x25519').privateKey,
    generateKeyPairSync('ed448').privateKey,
    generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey,
    createPublicKey(privateKey),
    createSecretKey(randomBytes(32)),
    der,
    jwk,
    'not a key',
    null
  ]
  for (const other of others)
    assert.throws(() => new InstallationKey(other as never), rejects('MANAGED_INVALID_REQUEST', 'input'))
  for (const bad of [
    '',
    VECTOR.public_key.slice(1),
    `${VECTOR.public_key}=`,
    VECTOR.public_key.replace(/.$/, 'd')
  ])
    assert.throws(() => deviceIdFor(bad), rejects('MANAGED_INVALID_REQUEST', 'input'))
})

test('ManagedSecret accepts only its exact namespace, binds an installation and stays redacted', () => {
  const { key } = newKey()
  const kinds: SecretKind[] = ['hgi1', 'hgp1', 'hgd1', 'hga1', 'hgr1']
  for (const kind of kinds) {
    const value = `${kind}.${randomBytes(32).toString('base64url')}`
    const binding = kind === 'hgi1' ? {} : { deviceId: key.deviceId }
    const secret = new ManagedSecret(kind, value, binding)
    assert.ok(secret.revealForProtectedStore() === value, 'exact value for the protected store')
    assert.ok(Object.isFrozen(secret))
    assertNoLeak(secret, [value, value.slice(kind.length + 1)])
    assertNoLeak({ nested: [secret], label: `${secret}`, joined: '' + secret }, [value])
    for (const other of kinds.filter(k => k !== kind))
      assert.throws(
        () => new ManagedSecret(other, value, { deviceId: key.deviceId }),
        rejects('MANAGED_INVALID_REQUEST', 'audience')
      )
  }
  const body = randomBytes(32).toString('base64url')
  const invalid = [
    `agd1.${body}.${body}`,
    `agdr1.${body}.${body}`,
    `sk-${body}`,
    `HGA1.${body}`,
    `hga1.${body.slice(1)}`,
    `hga1.${body}A`,
    `hga1.${body.slice(1)}=`,
    `hga1.${body.slice(1)}+`,
    `hga1.${body.slice(1)}/`,
    ` hga1.${body}`,
    `Bearer hga1.${body}`,
    `hga1:${body}`,
    ''
  ]
  for (const v of invalid)
    assert.throws(
      () => new ManagedSecret('hga1', v, { deviceId: key.deviceId }),
      rejects('MANAGED_INVALID_REQUEST', 'audience')
    )
  const value = `hgd1.${body}`
  assert.throws(() => new ManagedSecret('hgd1', value), rejects('MANAGED_INVALID_REQUEST', 'audience'))
  assert.throws(
    () => new ManagedSecret('hgd1', value, { deviceId: 'ABC' }),
    rejects('MANAGED_INVALID_REQUEST', 'audience')
  )
  assert.throws(
    () => new ManagedSecret('hgi1', `hgi1.${body}`, { deviceId: key.deviceId }),
    rejects('MANAGED_INVALID_REQUEST', 'audience')
  )
  assert.throws(
    () => new ManagedSecret('hga1', `hga1.${body}`, { deviceId: key.deviceId, expiresAt: Number.NaN }),
    rejects('MANAGED_INVALID_REQUEST', 'input')
  )
})

test('errors normalise to the frozen allowlist and keep no server text', () => {
  for (const code of ERRORS) {
    assert.ok(isManagedCode(code))
    assert.equal(errorFromResponse(STATUS[code], { code, message: code }).code, code)
    assert.equal(
      errorFromResponse(STATUS[code], { error: { code, type: 'permission_error', message: code } }).code,
      code
    )
  }
  const [balance = '', , , funding = '', rawKey = ''] = SENTINELS
  const cases: Array<[number, unknown, string, string]> = [
    [401, { code: 'MANAGED_PROOF_INVALID', message: funding }, 'MANAGED_NOT_AVAILABLE', 'unrecognized'],
    [
      202,
      { code: 'MANAGED_PAIRING_PENDING', message: 'MANAGED_PAIRING_PENDING' },
      'MANAGED_PAIRING_PENDING',
      'server'
    ],
    [
      403,
      { error: { code: 'MANAGED_ACCESS_UNAVAILABLE', type: 'permission_error', message: balance } },
      'MANAGED_NOT_AVAILABLE',
      'unrecognized'
    ],
    [500, { code: 500, message: funding, data: { balance } }, 'MANAGED_NOT_AVAILABLE', 'unrecognized'],
    [429, { code: 'TOO_MANY_REQUESTS', message: balance }, 'MANAGED_NOT_AVAILABLE', 'unrecognized'],
    [
      402,
      { error: { code: 'insufficient_quota', message: funding } },
      'MANAGED_NOT_AVAILABLE',
      'unrecognized'
    ],
    [401, { code: 'managed_pin_invalid' }, 'MANAGED_NOT_AVAILABLE', 'unrecognized'],
    [401, { code: 'MANAGED_PIN_INVALID ' }, 'MANAGED_NOT_AVAILABLE', 'unrecognized'],
    [401, { code: ['MANAGED_PIN_INVALID'] }, 'MANAGED_NOT_AVAILABLE', 'unrecognized'],
    [403, rawKey, 'MANAGED_NOT_AVAILABLE', 'unrecognized'],
    [418, null, 'MANAGED_NOT_AVAILABLE', 'unrecognized'],
    [503, [{ code: 'MANAGED_PIN_INVALID' }], 'MANAGED_NOT_AVAILABLE', 'unrecognized']
  ]
  for (const [status, body, code, reason] of cases) {
    const err = errorFromResponse(status, body)
    assert.equal(err.code, code)
    assert.equal(err.reason, reason)
    assert.equal(err.status, status)
    assert.equal(err.message, code)
    assert.ok(ERRORS.some(c => c === err.code))
    assertNoLeak(err, SENTINELS)
  }
})

test('Images v1 body is exactly one still with the frozen keys and bounds', () => {
  const base = { model: 'fixture-image-alias', prompt: 'a red cube', size: '1024x1024' } as const
  assert.equal(
    text(imageRequestBody(base)),
    '{"model":"fixture-image-alias","prompt":"a red cube","n":1,"size":"1024x1024","response_format":"b64_json"}'
  )
  assert.ok(text(imageRequestBody({ ...base, quality: 'high' })).endsWith(',"quality":"high"}'))
  imageRequestBody({ ...base, prompt: '\u{1F5BC}'.repeat(4000) })
  const bad: unknown[] = [
    { ...base, size: '512x512' },
    { ...base, quality: 'hd' },
    { ...base, prompt: '   ' },
    { ...base, prompt: 'a\u0000b' },
    { ...base, prompt: 'x'.repeat(4001) },
    { ...base, prompt: 'lone \ud800 surrogate' },
    { ...base, model: '' },
    { ...base, model: 'two words' },
    { ...base, model: 'm'.repeat(256) },
    { ...base, model: 'é'.repeat(128) }
  ]
  for (const input of bad)
    assert.throws(() => imageRequestBody(input as never), rejects('MANAGED_INVALID_REQUEST', 'input'))
})

test('pairing labels are trimmed, bounded by code points and free of control or format characters', () => {
  assert.equal(cleanLabel('  Studio 02  ', 80, true), 'Studio 02')
  assert.equal(cleanLabel('', 80, true), '')
  assert.equal(cleanLabel('   ', 40, false), undefined)
  assert.equal(cleanLabel('台'.repeat(80), 80, true), '台'.repeat(80))
  assert.equal(cleanLabel('\u{1F5A5}'.repeat(80), 80, true), '\u{1F5A5}'.repeat(80))
  for (const bad of ['台'.repeat(81), 'a\nb', 'a‮b', 'a‍b', 'a\u0085', '\ud800', 'tab\there', 'bom﻿mid'])
    assert.equal(cleanLabel(bad, 80, true), undefined)
  assert.equal(cleanLabel(42, 80, true), undefined)
})
