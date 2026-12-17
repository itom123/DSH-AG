import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { nonce } from '../src/main/client.ts'
import {
  DeliveryProblem,
  canonicalKey,
  checkAuthorization,
  checkBinding,
  checkScope,
  controlBody,
  deliveredSession,
  deliveryMessage,
  deliveryNonce,
  deriveProofs,
  newIdentity,
  parseCancel,
  parseProfile,
  parseReceipt,
  parseRecord,
  parseRefusal,
  prepareBody,
  proofDigest,
  receiptDigest,
  refreshedSession,
  requestedScope,
  sameProfile,
  sameProof,
  selectExchange,
  strictJSON,
  validIdentity,
  type DeliveryRecord
} from '../src/main/delivery-protocol.ts'
import { deliveryPost } from '../src/main/delivery-transport.ts'
import { Problem } from '../src/shared.ts'
import fixture from './fixtures/delivery-v1.json' with { type: 'json' }
import { site } from './fixture.ts'

// Frozen synthetic vectors only (DESKTOP-DELIVERY-V1.fixture.json subset).
const { inputs, derivation, examples, forbidden_sentinels: sentinels } = fixture
const identity = { id: inputs.delivery_id, secret: inputs.delivery_secret }
const at = inputs.time * 1000
type Loose = Record<string, any>
const copy = (value: unknown): Loose => structuredClone(value) as Loose
const fails =
  (failure = 'protocol') =>
  (e: unknown) =>
    e instanceof DeliveryProblem && e.failure === failure
// Another valid character, so only the proof (not the format) is wrong.
const flip = (token: string) => token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')

test('derivation matches the frozen vectors byte for byte', () => {
  assert.deepEqual([...Buffer.from(inputs.delivery_secret, 'base64url')], [...Array(32).keys()])
  assert.deepEqual(
    [...Buffer.from(inputs.grant_id, 'base64url')],
    [...Array(32).keys()].map(i => i + 32)
  )
  for (const row of derivation) {
    const purpose = row.purpose as 'access' | 'refresh' | 'wallet'
    assert.equal(
      deliveryMessage(inputs.grant_id, purpose, row.group_id).toString('hex'),
      row.message_utf8_hex
    )
    assert.equal(deliveryNonce(inputs.delivery_secret, inputs.grant_id, purpose, row.group_id), row.nonce)
    assert.equal(proofDigest(row.token), row.token_digest)
  }
  const proofs = deriveProofs(inputs.delivery_secret, inputs.grant_id, parseProfile(examples.pending.profile))
  assert.deepEqual(proofs, {
    access: derivation[0].token,
    refresh: derivation[1].token,
    wallets: [{ groupId: 7, access: derivation[2].token }]
  })
  assert.equal(receiptDigest(inputs.delivery_secret), inputs.receipt_secret_digest)
  // The key is the 32 decoded bytes, never the secret's text; no final LF.
  const asText = createHmac('sha256', inputs.delivery_secret)
    .update(deliveryMessage(inputs.grant_id, 'access', 31))
    .digest('base64url')
  assert.notEqual(asText, derivation[0].nonce)
  assert.ok(!deliveryMessage(inputs.grant_id, 'access', 31).toString('utf8').endsWith('\n'))
  for (const [grant, purpose, group] of [
    [inputs.grant_id, 'Access', 31],
    [inputs.grant_id, 'access', 0],
    [inputs.grant_id, 'access', 3.5],
    [inputs.grant_id.slice(1), 'access', 31]
  ] as const)
    assert.throws(() => deliveryMessage(grant, purpose as 'access', group), fails())
})

test('identities are random, canonical and validated', () => {
  const a = newIdentity()
  const b = newIdentity()
  assert.ok(validIdentity(a) && validIdentity(b))
  assert.match(a.id, /^[0-9a-f]{32}$/)
  assert.equal(a.secret.length, 43)
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.secret, b.secret)
  assert.deepEqual(
    newIdentity(n => Buffer.alloc(n, 255)),
    { id: 'f'.repeat(32), secret: '_'.repeat(42) + '8' }
  )
  assert.ok(validIdentity(identity))
  // Same bytes, but nonzero unused bits: not canonical.
  const loose = inputs.delivery_secret.slice(0, -1) + '9'
  assert.deepEqual(Buffer.from(loose, 'base64url'), Buffer.from(inputs.delivery_secret, 'base64url'))
  for (const bad of [
    { ...identity, secret: loose },
    { ...identity, secret: inputs.delivery_secret + '=' },
    { ...identity, secret: inputs.delivery_secret.slice(1) },
    { ...identity, secret: inputs.delivery_secret.replace('A', '+') },
    { ...identity, id: identity.id.toUpperCase() },
    { ...identity, id: identity.id.slice(1) },
    { ...identity, extra: 1 },
    { id: identity.id }
  ])
    assert.ok(!validIdentity(bad))
  assert.ok(canonicalKey(inputs.grant_id) && !canonicalKey(inputs.grant_id.slice(0, -1) + '9'))
})

test('strict JSON rejects duplicates, aliases, trailing data and deep nesting', () => {
  assert.deepEqual(strictJSON(' {"a_1":[true,false,null,"x\\n",-1.5e2,{}],"b":{}} '), {
    a_1: [true, false, null, 'x\n', -150, {}],
    b: {}
  })
  assert.deepEqual(strictJSON('[[[[[[1]]]]]]'), [[[[[[1]]]]]])
  for (const bad of [
    '{"phase":"pending","phase":"active"}',
    '{"phase":"pending","\\u0070hase":"active"}',
    '{"a":1}{"b":2}',
    '{"a":1} x',
    '[[[[[[[1]]]]]]]',
    '{"__proto__":{"admin":true}}',
    '{"Phase":1}',
    "{'a':1}",
    '{"a":01}',
    '{"a":1,}',
    '[1,]',
    '{"a":"\u0001"}',
    '﻿{}',
    '{"a":NaN}',
    'nul',
    '',
    '"unterminated'
  ])
    assert.throws(() => strictJSON(bad), fails(), bad)
})

test('receipts: fixture examples pass, every deviation fails closed', () => {
  const pending = parseReceipt(copy(examples.pending), identity.id, 'prepare')
  assert.equal(pending.phase, 'pending')
  assert.equal(pending.grant_expires, 0)
  assert.deepEqual(parseReceipt(copy(examples.pending), identity.id, 'status'), pending)
  const active = parseReceipt(copy(examples.ack_active), identity.id, 'ack')
  assert.equal(active.phase, 'active')
  assert.ok(sameProfile(pending.profile, active.profile))
  // Status and prepare never carry model tokens.
  assert.throws(() => parseReceipt(copy(examples.ack_active), identity.id, 'status'), fails())
  assert.throws(() => parseReceipt(copy(examples.ack_active), identity.id, 'prepare'), fails())
  const cancelled = copy(examples.pending)
  cancelled.phase = 'cancelled'
  assert.equal(parseReceipt(cancelled, identity.id, 'status').phase, 'cancelled')
  const pendingCases: [string, (r: Loose) => void][] = [
    ['unknown field', r => (r.balance = sentinels[0])],
    ['missing field', r => delete r.runtime_available],
    ['version', r => (r.version = 2)],
    ['other delivery', r => (r.delivery_id = 'f'.repeat(32))],
    ['non-canonical grant', r => (r.grant_id = r.grant_id.slice(0, -1) + '9')],
    ['phase', r => (r.phase = 'revoked')],
    ['fractional deadline', r => (r.ack_deadline = 1.5)],
    ['string deadline', r => (r.ack_deadline = String(r.ack_deadline))],
    ['allocated while pending', r => (r.grant_expires = r.ack_deadline + 10)],
    ['runtime while pending', r => (r.runtime_available = true)],
    ['refresh while pending', r => (r.initial_refresh_usable = true)],
    ['tokens before ACK', r => (r.session = copy(examples.ack_active.session))],
    ['profile balance', r => (r.profile.balance = sentinels[0])],
    ['profile subscription', r => (r.profile.subscription = sentinels[1])],
    ['upstream error', r => (r.profile.error = sentinels[2])],
    ['wallet key', r => (r.profile.wallets[0].api_key = sentinels[3])],
    ['wallets not an array', r => (r.profile.wallets = {})],
    ['image list missing', r => delete r.profile.image_group_ids],
    ['image outside groups', r => (r.profile.image_group_ids = [99])],
    ['duplicate image', r => (r.profile.image_group_ids = [31, 31])],
    ['wallet repeats root', r => (r.profile.wallets[0].group_id = 31)],
    ['invisible label', r => (r.profile.label = '‮ \u0007')],
    ['platform', r => (r.profile.group_platform = 'Open AI')],
    ['user', r => (r.profile.user_id = 0)]
  ]
  for (const [name, change] of pendingCases) {
    const r = copy(examples.pending)
    change(r)
    assert.throws(() => parseReceipt(r, identity.id, 'prepare'), fails(), name)
  }
  const activeCases: [string, (r: Loose) => void][] = [
    ['active without allocation', r => (r.grant_expires = 0)],
    ['beyond 30 days', r => (r.grant_expires = r.ack_deadline + 30 * 86400 + 1)],
    ['before creation', r => (r.grant_expires = r.ack_deadline - 300)],
    ['refresh without runtime', r => (r.runtime_available = false)],
    ['session without current proofs', r => (r.initial_refresh_usable = false)],
    ['session while activating', r => ((r.phase = 'activating'), (r.runtime_available = false))],
    ['session while cancelled', r => (r.phase = 'cancelled')]
  ]
  for (const [name, change] of activeCases) {
    const r = copy(examples.ack_active)
    change(r)
    assert.throws(() => parseReceipt(r, identity.id, 'ack'), fails(), name)
  }
})

test('problems map to existing issues; a renewal never reads as the session expiring', () => {
  const failures = [
    'busy',
    'capability',
    'device',
    'storage',
    'offline',
    'timeout',
    'unavailable',
    'approval',
    'assignmentChanged',
    'expired',
    'cancelled',
    'account',
    'scope',
    'conflict',
    'lost',
    'group',
    'limit',
    'rate',
    'protocol'
  ] as const
  for (const failure of failures) {
    const login = new DeliveryProblem(failure)
    const renewal = new DeliveryProblem(failure, true, 'renewal')
    assert.ok(login instanceof Problem && renewal.kept && !login.kept)
    assert.equal(login.message, login.code)
    assert.notEqual(renewal.code, 'expired')
  }
  assert.equal(new DeliveryProblem('expired').code, 'expired')
  assert.equal(new DeliveryProblem('lost').code, 'expired')
  assert.equal(new DeliveryProblem('cancelled').code, 'denied')
  assert.equal(new DeliveryProblem('lost', false, 'renewal').code, 'renewFailed')
  assert.equal(new DeliveryProblem('cancelled', false, 'renewal').code, 'renewCancelled')
  assert.equal(new DeliveryProblem('account', false, 'renewal').code, 'accountMismatch')
  assert.equal(new DeliveryProblem('device', false, 'renewal').code, 'imagesUnsupported')
  assert.equal(new DeliveryProblem('rate', false, 'renewal').code, 'rate')
  assert.equal(new DeliveryProblem('storage', false, 'renewal').code, 'storage')
})

test('cancel answers and refusals use exactly the fixed shapes', () => {
  parseCancel(copy(examples.cancel), identity.id)
  for (const change of [
    (r: Loose) => (r.phase = 'pending'),
    (r: Loose) => (r.delivery_id = 'a'.repeat(32)),
    (r: Loose) => (r.version = '1'),
    (r: Loose) => (r.grant_id = inputs.grant_id)
  ]) {
    const r = copy(examples.cancel)
    change(r)
    assert.throws(() => parseCancel(r, identity.id), fails())
  }
  const known = {
    DESKTOP_DELIVERY_INVALID_REQUEST: 400,
    DESKTOP_DELIVERY_UNKNOWN: 404,
    DESKTOP_DELIVERY_CONFLICT: 409,
    DESKTOP_DELIVERY_CANCELLED: 409,
    DESKTOP_DELIVERY_EXPIRED: 410,
    DESKTOP_DELIVERY_LIMIT: 429,
    DESKTOP_DELIVERY_UNAVAILABLE: 503,
    DESKTOP_APPROVAL_REQUIRED: 403,
    DESKTOP_ASSIGNMENT_CHANGED: 401,
    DESKTOP_EXPIRED: 401,
    DESKTOP_GROUP_DENIED: 403,
    DESKTOP_DEVICE_LIMIT: 403,
    DESKTOP_LIMIT: 429
  }
  for (const [reason, status] of Object.entries(known))
    assert.equal(parseRefusal(status, { code: status, reason, message: reason }), reason)
  for (const [status, body] of [
    [503, { code: 404, reason: 'DESKTOP_DELIVERY_UNKNOWN', message: 'DESKTOP_DELIVERY_UNKNOWN' }],
    [410, { code: 410, reason: 'DESKTOP_DELIVERY_UNKNOWN', message: 'DESKTOP_DELIVERY_UNKNOWN' }],
    [404, { code: 404, reason: 'DESKTOP_DELIVERY_UNKNOWN', message: 'unknown receipt' }],
    [
      404,
      {
        code: 404,
        reason: 'DESKTOP_DELIVERY_UNKNOWN',
        message: 'DESKTOP_DELIVERY_UNKNOWN',
        raw: sentinels[2]
      }
    ],
    [503, { code: 503, reason: 'DESKTOP_UNAVAILABLE', message: 'DESKTOP_UNAVAILABLE' }],
    [500, { code: 500, reason: sentinels[2], message: sentinels[2] }],
    [404, []]
  ] as const)
    assert.equal(parseRefusal(status, body), undefined)
})

test('only the exact policy refusal for the requested operation is terminal', async t => {
  let status = 0
  let source = ''
  let type = 'application/json'
  const origin = await site(t, (req, res) => {
    req.resume()
    res.writeHead(status, { 'Content-Type': type }).end(source)
  })
  const pkce = { code: nonce(), verifier: nonce(), redirect: 'http://127.0.0.1:50123/ag/callback' }
  const uncertain = { kind: 'uncertain', cause: 'status' }
  for (const [operation, code, reason] of [
    ['prepare', 403, 'DESKTOP_APPROVAL_REQUIRED'],
    ['ack', 401, 'DESKTOP_ASSIGNMENT_CHANGED']
  ] as const) {
    const refusal = { code, reason, message: reason }
    status = code
    source = JSON.stringify(refusal)
    type = 'application/json'
    for (const endpoint of ['prepare', 'ack', 'status', 'cancel'] as const) {
      const body = endpoint === 'prepare' ? prepareBody(identity, pkce) : controlBody(identity)
      const reply = await deliveryPost(origin, endpoint, body, AbortSignal.timeout(5000))
      assert.deepEqual(reply, endpoint === operation ? { kind: 'refused', reason } : uncertain)
    }
    const wrong = code === 403 ? 401 : 403
    const payload = operation === 'prepare' ? prepareBody(identity, pkce) : controlBody(identity)
    for (const [http, body, mime] of [
      [wrong, refusal],
      [wrong, { ...refusal, code: wrong }],
      [code, { ...refusal, code: wrong }],
      [code, { ...refusal, code: String(code) }],
      [code, { ...refusal, message: sentinels[0] }],
      [code, { code, reason }],
      [code, { ...refusal, extra: sentinels[1] }],
      [code, source.replace('{', '{"code":200,')],
      [code, refusal, 'text/html']
    ] as const) {
      status = http
      source = typeof body === 'string' ? body : JSON.stringify(body)
      type = mime ?? 'application/json'
      assert.deepEqual(await deliveryPost(origin, operation, payload, AbortSignal.timeout(5000)), uncertain)
    }
  }
})

test('an ACK session is accepted only when every token equals its derived proof', () => {
  const receipt = parseReceipt(copy(examples.ack_active), identity.id, 'ack')
  const profile = receipt.profile
  const session = deliveredSession(receipt, identity, inputs.grant_id, profile, at)
  assert.equal(session.owner, '45')
  assert.deepEqual(session.account, {
    name: 'SYNTHETIC PERSONAL ACCOUNT',
    keyId: 1234,
    group: 'Fixture composite',
    groupId: 31,
    platform: 'composite',
    expires: 1799798410 * 1000
  })
  assert.deepEqual(session.wallets, [
    { groupId: 7, group: 'Fixture OpenAI', platform: 'openai', access: derivation[2].token, keyId: undefined }
  ])
  assert.deepEqual(session.imageGroupIds, [31])
  assert.equal(session.deviceId, undefined)
  const otherGrant = Buffer.alloc(32, 9).toString('base64url')
  const cases: [string, (s: Loose) => void][] = [
    ['access proof', s => (s.access_token = flip(s.access_token))],
    ['refresh proof', s => (s.refresh_token = flip(s.refresh_token))],
    ['wallet proof', s => (s.wallets[0].access_token = flip(s.wallets[0].access_token))],
    [
      'wallet proof of another group',
      s =>
        (s.wallets[0].access_token =
          'agd1.' +
          inputs.grant_id +
          '.' +
          deliveryNonce(inputs.delivery_secret, inputs.grant_id, 'wallet', 8))
    ],
    [
      'another grant',
      s => {
        s.access_token = 'agd1.' + otherGrant + '.' + nonce()
        s.refresh_token = 'agdr1.' + otherGrant + '.' + nonce()
        s.wallets[0].access_token = 'agd1.' + otherGrant + '.' + nonce()
      }
    ],
    ['device binding', s => ((s.device_id = 'a'.repeat(32)), (s.managed = false))],
    ['unknown field', s => (s.balance = sentinels[0])],
    ['other device key', s => (s.wallets[0].other_key = sentinels[3])],
    ['missing key', s => delete s.key_id],
    ['access too long', s => (s.expires_in = 601)],
    ['access over', s => (s.expires_in = 0)],
    ['protocol', s => (s.protocol = 'browser-session')],
    ['grant expiry', s => (s.grant_expires += 1)],
    ['image scope', s => (s.image_group_ids = [])],
    ['wallet missing', s => (s.wallets = [])],
    ['wallet renamed', s => (s.wallets[0].group_name = 'Other')],
    ['label', s => (s.label = 'Other')],
    ['account', s => (s.user_id = 46)]
  ]
  for (const [name, change] of cases) {
    const raw = copy(examples.ack_active)
    change(raw.session)
    const r = parseReceipt(raw, identity.id, 'ack')
    assert.throws(() => deliveredSession(r, identity, inputs.grant_id, profile, at), fails(), name)
  }
  const stranger = { ...identity, secret: Buffer.alloc(32, 1).toString('base64url') }
  assert.throws(() => deliveredSession(receipt, stranger, inputs.grant_id, profile, at), fails())
  // The local clock decides expiry like Connection.access does.
  assert.throws(
    () => deliveredSession(receipt, identity, inputs.grant_id, profile, 1799798410 * 1000),
    fails()
  )
  assert.ok(sameProof(derivation[0].token, derivation[0].token))
  assert.ok(!sameProof(derivation[0].token, derivation[1].token))
  assert.ok(!sameProof(derivation[0].token, derivation[0].token + 'x'))
})

test('a refreshed session keeps grant, profile and fixed expiry with rotated tokens', () => {
  const profile = parseProfile(examples.pending.profile)
  const rotated = (change?: (s: Loose) => void) => {
    const s = copy(examples.ack_active.session)
    s.access_token = 'agd1.' + inputs.grant_id + '.' + nonce()
    s.refresh_token = 'agdr1.' + inputs.grant_id + '.' + nonce()
    s.wallets[0].access_token = 'agd1.' + inputs.grant_id + '.' + nonce()
    change?.(s)
    return s
  }
  const s = refreshedSession(rotated(), inputs.grant_id, profile, 1799798410, at)
  assert.equal(s.owner, '45')
  assert.equal(
    refreshedSession(
      rotated(x => (x.image_group_ids = [])),
      inputs.grant_id,
      profile,
      1799798410,
      at
    ).imageGroupIds,
    undefined
  )
  for (const change of [
    (x: Loose) => (x.image_group_ids = [31, 7]),
    (x: Loose) => (x.refresh_token = 'agdr1.' + Buffer.alloc(32, 3).toString('base64url') + '.' + nonce()),
    (x: Loose) => (x.grant_expires = 1799798411),
    (x: Loose) => (x.device_id = 'b'.repeat(32)),
    (x: Loose) => (x.subscription = sentinels[1])
  ])
    assert.throws(() => refreshedSession(rotated(change), inputs.grant_id, profile, 1799798410, at), fails())
})

test('scope and binding: the account, groups and image scope requested, nothing wider', () => {
  const profile = parseProfile(examples.pending.profile)
  const renewal = { mode: 'renewal' as const, owner: '45', replaces: nonce(), wallets: true, images: true }
  checkScope(profile, { mode: 'login', wallets: true, images: true })
  checkScope(profile, renewal)
  assert.throws(() => checkScope(profile, { ...renewal, owner: '46' }), fails('account'))
  assert.throws(() => checkScope(profile, { mode: 'login', wallets: true, images: false }), fails('scope'))
  assert.throws(() => checkScope(profile, { mode: 'login', wallets: false, images: false }), fails('scope'))
  assert.deepEqual(checkBinding({ mode: 'login', wallets: true, images: false }), {
    mode: 'login',
    wallets: true,
    images: false
  })
  assert.deepEqual(checkBinding(renewal), renewal)
  for (const bad of [
    { mode: 'login', wallets: true, images: true, owner: '45' },
    { mode: 'renewal', owner: '45', wallets: true, images: true },
    { ...renewal, owner: '045' },
    { ...renewal, replaces: 'short' },
    { mode: 'login', wallets: false, images: true },
    { mode: 'login', wallets: true, images: true, managed: true },
    { mode: 'device', wallets: true, images: true }
  ])
    assert.throws(() => checkBinding(bad), fails())
})

test('capability: legacy unless exactly v1; decided before any exchange', () => {
  const base = { version: 1, pkce: 'S256' }
  assert.equal(selectExchange(base), 'legacy')
  assert.equal(selectExchange({ ...base, delivery_receipts_v1: false }), 'legacy')
  assert.equal(
    selectExchange({ ...base, delivery_receipts_v1: false, delivery_ack_timeout_seconds: 300 }),
    'legacy'
  )
  const v1 = { ...base, delivery_receipts_v1: true, delivery_ack_timeout_seconds: 300 }
  assert.equal(selectExchange(v1), 'delivery-v1')
  assert.equal(selectExchange({ ...v1, device_keys: true }), 'legacy')
  assert.equal(selectExchange({ ...v1, device_keys: true }, { deviceBound: true }), 'legacy')
  for (const bad of [
    { delivery_receipts_v1: true },
    { delivery_receipts_v1: true, delivery_ack_timeout_seconds: 299 },
    { delivery_receipts_v1: true, delivery_ack_timeout_seconds: '300' },
    { delivery_receipts_v1: 'true', delivery_ack_timeout_seconds: 300 },
    { delivery_receipts_v1: 1, delivery_ack_timeout_seconds: 300 },
    { delivery_receipts_v1: null, delivery_ack_timeout_seconds: 300 }
  ])
    assert.throws(() => selectExchange({ ...base, ...bad }), fails('capability'))
  assert.throws(
    () => selectExchange({ ...v1, version: 2 }),
    e => e instanceof Problem && !(e instanceof DeliveryProblem) && e.code === 'pending'
  )
  // No installation proof in v1: a signed renewal is refused, not narrowed.
  assert.throws(
    () => selectExchange(v1, { deviceBound: true }),
    e => fails('device')(e) && (e as Problem).code === 'imagesUnsupported'
  )
  assert.equal(selectExchange(base, { deviceBound: true }), 'legacy')
  assert.deepEqual(requestedScope({ wallets: true, image_generation: true }), { wallets: true, images: true })
  assert.deepEqual(requestedScope({ wallets: false, image_generation: true }), {
    wallets: false,
    images: false
  })
  assert.deepEqual(requestedScope({ wallets: true }), { wallets: true, images: false })
})

test('bodies are flat and exact; the PKCE tuple is checked before use', () => {
  const pkce = { code: nonce(), verifier: nonce(), redirect: 'http://127.0.0.1:50123/ag/callback' }
  assert.deepEqual(checkAuthorization(pkce), pkce)
  assert.deepEqual(Object.keys(prepareBody(identity, pkce)), [
    'code',
    'code_verifier',
    'redirect_uri',
    'delivery_id',
    'delivery_secret'
  ])
  assert.deepEqual(controlBody(identity), { delivery_id: identity.id, delivery_secret: identity.secret })
  assert.ok(
    Buffer.byteLength(JSON.stringify(prepareBody(identity, { ...pkce, verifier: 'v'.repeat(128) }))) < 2048
  )
  for (const bad of [
    { ...pkce, redirect: 'http://localhost:50123/ag/callback' },
    { ...pkce, redirect: 'https://127.0.0.1:50123/ag/callback' },
    { ...pkce, redirect: 'http://127.0.0.1:50123/ag/callback?x=1' },
    { ...pkce, redirect: 'http://127.0.0.1:0/ag/callback' },
    { ...pkce, redirect: 'http://127.0.0.1:65536/ag/callback' },
    { ...pkce, code: pkce.code.slice(1) },
    { ...pkce, verifier: 'short' },
    { ...pkce, verifier: nonce() + '/' },
    { ...pkce, state: 'x' }
  ])
    assert.throws(() => checkAuthorization(bad), fails())
})

test('records round-trip and impossible states are refused as storage faults', () => {
  const origin = 'http://127.0.0.1:1'
  const binding = { mode: 'login' as const, wallets: true, images: true }
  const pkce = { code: nonce(), verifier: nonce(), redirect: 'http://127.0.0.1:50123/ag/callback' }
  const preparing: DeliveryRecord = {
    v: 1,
    origin,
    ...identity,
    binding,
    stage: 'preparing',
    created: at,
    pkce
  }
  const prepared: DeliveryRecord = {
    v: 1,
    origin,
    ...identity,
    binding,
    stage: 'prepared',
    created: at,
    grant: inputs.grant_id,
    profile: parseProfile(examples.pending.profile),
    deadline: examples.pending.ack_deadline
  }
  for (const record of [
    preparing,
    prepared,
    { ...prepared, stage: 'cancelling' as const },
    { ...preparing, restart: 'review' },
    { ...prepared, restart: 'once' }
  ])
    assert.deepEqual(parseRecord(JSON.parse(JSON.stringify(record)), origin), record)
  for (const bad of [
    { ...preparing, origin: 'http://127.0.0.1:2' },
    { ...preparing, grant: inputs.grant_id },
    { ...preparing, pkce: undefined },
    { ...prepared, grant: undefined },
    { ...prepared, pkce },
    { ...prepared, stage: 'active' },
    { ...prepared, restart: true },
    { ...preparing, restart: 'yes' },
    { ...prepared, stage: 'cancelling', restart: 'once' },
    { ...prepared, stage: 'cancelling', restart: 'review' },
    { ...prepared, secret: inputs.delivery_secret.slice(0, -1) + '9' },
    { ...prepared, deadline: 0 },
    { ...prepared, extra: true },
    { ...prepared, profile: { ...prepared.profile, balance: sentinels[0] } }
  ])
    assert.throws(
      () => parseRecord(JSON.parse(JSON.stringify(bad)), origin),
      e => fails('storage')(e) && (e as Problem).code === 'storage'
    )
})

test('transport: exact flat POST; replies classified without trusting bodies', async t => {
  let mode = 'ok'
  const seen: { headers: IncomingMessage['headers']; body: string; url?: string }[] = []
  const origin = await site(t, async (req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    for await (const chunk of req) body += chunk
    seen.push({ headers: req.headers, body, url: req.url })
    const reply = (status: number, text: string | Buffer, type = 'application/json') =>
      res.writeHead(status, { 'Content-Type': type }).end(text)
    const refusal = (status: number, reason: string, extra = {}) =>
      reply(status, JSON.stringify({ code: status, reason, message: reason, ...extra }))
    switch (mode) {
      case 'ok':
        return reply(200, JSON.stringify(examples.pending))
      case 'html':
        return reply(200, JSON.stringify(examples.pending), 'text/html')
      case 'duplicate':
        return reply(200, JSON.stringify(examples.pending).replace('"phase":', '"phase":"active","phase":'))
      case 'large':
        return reply(200, JSON.stringify({ ...examples.pending, pad: 'x'.repeat(70000) }))
      case 'utf8':
        return reply(200, Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]))
      case 'unknown':
        return refusal(404, 'DESKTOP_DELIVERY_UNKNOWN')
      case 'raw':
        return refusal(404, 'DESKTOP_DELIVERY_UNKNOWN', { detail: sentinels[2] })
      case 'proxy':
        return reply(503, '<html>bad gateway</html>', 'text/html')
      case 'redirect':
        return res.writeHead(302, { Location: 'http://127.0.0.1:1/' }).end()
      case 'drop':
        return void req.socket.destroy()
      case 'slow':
        return void setTimeout(() => reply(200, JSON.stringify(examples.pending)), 400)
    }
  })
  const post = (signal = AbortSignal.timeout(5000), timeout = 2000) =>
    deliveryPost(origin, 'status', controlBody(identity), signal, timeout)
  assert.deepEqual(await post(), { kind: 'ok', data: examples.pending })
  const { headers, body, url } = seen[0]
  assert.equal(url, '/api/v1/desktop/delivery/v1/status')
  assert.equal(headers['content-type'], 'application/json')
  assert.ok(!headers.authorization && !headers.cookie)
  assert.equal(body, JSON.stringify({ delivery_id: identity.id, delivery_secret: identity.secret }))
  for (const [name, expected] of [
    ['html', { kind: 'uncertain', cause: 'malformed' }],
    ['duplicate', { kind: 'uncertain', cause: 'malformed' }],
    ['large', { kind: 'uncertain', cause: 'malformed' }],
    ['utf8', { kind: 'uncertain', cause: 'malformed' }],
    ['unknown', { kind: 'refused', reason: 'DESKTOP_DELIVERY_UNKNOWN' }],
    ['raw', { kind: 'uncertain', cause: 'status' }],
    ['proxy', { kind: 'uncertain', cause: 'status' }],
    ['redirect', { kind: 'uncertain', cause: 'offline' }],
    ['drop', { kind: 'uncertain', cause: 'offline' }]
  ] as const) {
    mode = name
    assert.deepEqual(await post(), expected, name)
  }
  mode = 'slow'
  assert.deepEqual(await post(undefined, 100), { kind: 'uncertain', cause: 'timeout' })
  const stop = new AbortController()
  const pending = post(stop.signal)
  stop.abort()
  assert.deepEqual(await pending, { kind: 'uncertain', cause: 'aborted' })
  const before = seen.length
  await assert.rejects(
    deliveryPost(origin, 'prepare', { code: 'x'.repeat(2100) }, AbortSignal.timeout(1000)),
    fails()
  )
  assert.equal(seen.length, before)
})
