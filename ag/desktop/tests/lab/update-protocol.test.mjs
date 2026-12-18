import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DesktopUpdate } from '../../src/main/updates/update.mjs'
import { laneOf, makeRequest, sha256, signedManifest } from '../../src/main/updates/protocol.mjs'
import { now, offer, origin, policy, response, sample, signed, vectors } from './update-fixture.mjs'

const base = sample()
const valid = base.target
const lane = laneOf(base.host)
const verify = (raw, clock = now) => signedManifest(Buffer.from(raw), policy.keys, lane, clock)
function next(f, document) {
  return offer({ ...f, client: new DesktopUpdate(f.options) }, signed(document)).code
}

test('strict HTTPS origin and immutable anonymous request only', () => {
  for (const bad of [
    'http://updates.invalid',
    origin + '/',
    origin + '/path',
    origin + '?q',
    origin + '#a',
    'https://test@updates.invalid',
    'https:////updates.invalid',
    'file:///mock',
    ''
  ])
    assert.throws(() => makeRequest(bad, lane), /origin/)
  const request = makeRequest(origin, lane)
  assert(Object.isFrozen(request))
  assert.deepEqual(Object.keys(request), [
    'method',
    'url',
    'redirect',
    'credentials',
    'referrerPolicy',
    'cache',
    'maxBytes'
  ])
  for (const change of [
    { status: 206 },
    { status: 307 },
    { url: origin },
    { redirected: true },
    { tlsVerified: false },
    { tlsVerified: undefined },
    { setCookie: true }
  ]) {
    const f = sample(),
      r = f.client.check('manual').request
    assert.equal(f.client.checked(r, { ...response(r, f.lane.available), ...change }).code, 'transport')
    assert.equal(f.journal.record.serial, 0)
  }
  for (const change of [{ contentType: 'text/html' }, { cacheControl: 'public' }]) {
    const f = sample(),
      r = f.client.check('manual').request
    assert.equal(
      f.client.checked(r, { ...response(r, f.lane.available), ...change }).code,
      'manifest-headers'
    )
  }
})

test('stable releases require an authenticated build and install ID even at the same semver', () => {
  for (const edit of [
    { authenticated: false },
    { authenticated: undefined },
    { build: undefined },
    { build: '10' },
    { build: 0 },
    { build: -1 },
    { build: 0.9 },
    { build: 2 ** 53 },
    { installId: undefined },
    { installId: '0'.repeat(31) },
    { installId: 'A'.repeat(32) }
  ]) {
    const c = new DesktopUpdate({ ...base.options, host: { ...base.host, ...edit } })
    assert.equal(c.check('manual').code, 'trusted-bootstrap-required')
  }
  for (const edit of [
    { edition: 'employee' },
    { edition: 'review' },
    { platform: 'windows' },
    { arch: 'arm64' },
    { channel: 'beta' },
    { platform: 'darwin' }
  ])
    assert.throws(() => new DesktopUpdate({ ...base.options, host: { ...base.host, ...edit } }))
  for (const bad of [null, 0, undefined, NaN, -1])
    assert.equal(
      new DesktopUpdate({ ...base.options, clock: () => bad }).check('manual').code,
      'untrusted-clock'
    )
})

test('signature domain, key pin, size, canonical response and no untrusted extra fields', () => {
  const good = signed(valid),
    e = JSON.parse(good)
  assert.deepEqual(verify(good).payload, valid)
  const damaged = Buffer.from(e.signature, 'base64url')
  damaged[0] ^= 1
  const other = new Map([...policy.keys, ['alias', policy.keys.get('test')]])
  assert.throws(
    () => signedManifest(Buffer.from(JSON.stringify({ ...e, key_id: 'alias' })), other, lane, now),
    /signature/
  )
  for (const bad of [
    '',
    Buffer.alloc(8193),
    Buffer.from([0xff]),
    'null',
    '[]',
    good + '\n',
    '\ufeff' + good,
    ' ' + good,
    JSON.stringify({ payload: e.payload, key_id: e.key_id, signature: e.signature }),
    good.replace('{"key_id"', '{"key_id":"test","key_id"'),
    JSON.stringify({ ...e, key: 'from-feed' }),
    JSON.stringify({ ...e, key_id: 'unknown' }),
    JSON.stringify({ ...e, key_id: 'TEST' }),
    JSON.stringify({ ...e, key_id: 'x'.repeat(33) }),
    JSON.stringify({ ...e, payload: e.payload + '=' }),
    JSON.stringify({ ...e, signature: e.signature + '=' }),
    JSON.stringify({ ...e, signature: e.signature.slice(3) }),
    JSON.stringify({ ...e, signature: damaged.toString('base64url') }),
    JSON.stringify({ ...e, signature: '' }),
    JSON.stringify({ ...e, payload: Buffer.from('{}').toString('base64url') }),
    JSON.stringify(valid)
  ])
    assert.throws(() => verify(bad))
})

test('a valid signature does not excuse duplicate keys, noncanonical bytes, shape or lane errors', () => {
  const p = JSON.stringify(valid)
  for (const doc of [
    '{}',
    p + '\n',
    p.replace('{"schema"', '{"schema":1,"schema"'),
    p.replace('"schema":1,', '').replace('"product"', '"schema":1.0,"product"'),
    p.replace('"schema":1,"product":"ag-desktop"', '"product":"ag-desktop","schema":1'),
    p.replace('ag-desktop', 'ag-\\u0064esktop'),
    { ...valid, url: origin },
    { ...valid, setupArgs: [] },
    { ...valid, state: 'none' },
    { ...valid, state: 'stopped' },
    { ...valid, state: 'withdrawn' },
    { ...valid, state: 'invalid' },
    { ...valid, schema: 2 },
    { ...valid, product: 'dsh' },
    { ...valid, channel: 'beta' },
    { ...valid, target: 'darwin-arm64' },
    { ...valid, edition: 'managed' },
    { ...valid, kind: 'pkg' },
    { ...valid, kind: 'zip' },
    { ...valid, install_id: 'a'.repeat(31) },
    { ...valid, install_id: 'G'.repeat(32) },
    { ...valid, sha256: 'a'.repeat(63) },
    { ...valid, sha256: 'A'.repeat(64) }
  ])
    assert.throws(() => verify(signed(doc)))
})

test('integer, semver, minimum and withdrawal boundaries are strict', () => {
  const withdrawn = JSON.parse(Buffer.from(JSON.parse(base.lane.withdrawn).payload, 'base64url'))
  for (const value of [null, 0, -1, 1.5, 2 ** 53, '12', false]) {
    for (const key of ['serial', 'build', 'min_build', 'size'])
      assert.throws(() => verify(signed({ ...valid, [key]: value })))
    assert.throws(() => verify(signed({ ...withdrawn, through_build: value })))
  }
  for (const bad of [
    null,
    1,
    '0.8',
    '0.08.0',
    '01.8.0',
    '0.8.00',
    '1.2.3-beta',
    '0.8.0+10',
    '0.８.0',
    '0.8.0\n',
    '9007199254740992.0.0',
    ' 0.8.0'
  ])
    for (const key of ['version', 'min_version'])
      assert.throws(() => verify(signed({ ...valid, [key]: bad })))
  for (const change of [{ min_build: valid.build }, { min_build: valid.build + 1 }, { min_version: '0.9.0' }])
    assert.throws(() => verify(signed({ ...valid, ...change })), /minimum/)
  assert.equal(
    verify(signed({ ...valid, min_version: '0.8.0', version: '0.10.0' })).payload.version,
    '0.10.0'
  )
})

test('signed validity period is UTC and half-open, capped at 24 h', () => {
  const raw = signed(valid),
    start = Date.parse(valid.issued_at),
    end = Date.parse(valid.expires_at)
  verify(raw, start)
  verify(raw, end - 1)
  for (const at of [start - 1, end, end + 1, null]) assert.throws(() => verify(raw, at))
  const expires = x => ({ ...valid, expires_at: x })
  verify(signed(expires('2026-12-17T04:00:00Z')))
  for (const value of [
    '2026-12-17T04:00:01Z',
    '2026-12-16T05:00:00.000Z',
    '2026-12-16T05:00:00+00:00',
    '2026-12-16T04:00:00Z',
    '2026-02-31T05:00:00Z',
    '2026-12-16T24:00:00Z',
    '2026-12-16t05:00:00z',
    null
  ])
    assert.throws(() => verify(signed(expires(value))))
})

test('serial, candidate high-water and permanent withdrawal survive new client instances', () => {
  const f = sample()
  assert.equal(next(f, valid), 'available')
  assert.equal(next(f, valid), 'available')
  assert.equal(next(f, { ...valid, sha256: sha256('conflict') }), 'replay')
  assert.equal(next(f, { ...valid, serial: 2, sha256: sha256('replacement') }), 'replaced')
  assert.equal(next(f, valid), 'replay')
  const above = { ...valid, serial: 3, build: 12, install_id: '1'.repeat(32), sha256: sha256('above') }
  assert.equal(next(f, above), 'available')
  assert.equal(next(f, { ...valid, serial: 4 }), 'regression')
  assert.equal(next(f, { ...above, serial: 5, build: 13 }), 'replaced')
  const withdrawn = JSON.parse(Buffer.from(JSON.parse(f.lane.withdrawn).payload, 'base64url'))
  assert.equal(next(f, { ...withdrawn, serial: 6, through_build: 13 }), 'withdrawn')
  assert.equal(next(f, { ...withdrawn, serial: 7, through_build: 11 }), 'withdrawal-regression')
  assert.equal(f.journal.record.through, 13)
  assert.equal(next(f, { ...above, serial: 8 }), 'withdrawn')
  assert.equal(
    next(f, { ...above, serial: 9, build: 14, install_id: '3'.repeat(32), sha256: sha256('14') }),
    'available'
  )
  assert.equal(next(f, { ...withdrawn, serial: 10, issued_at: '2026-12-16T03:59:59Z' }), 'replay')
  assert.equal(f.journal.record.through, 13)
})

test('version/build ordering, no same-number substitution or minimum bypass', () => {
  for (const [edit, result] of [
    [{ build: 10, min_build: 9, install_id: base.host.installId }, 'current'],
    [{ build: 10, min_build: 9 }, 'conflict'],
    [{ install_id: base.host.installId }, 'conflict'],
    [{ version: '1.0.0', build: 9, min_build: 8 }, 'downgrade'],
    [{ version: '0.7.9', min_version: '0.7.0' }, 'downgrade'],
    [{ version: '1.0.0', min_version: '0.8.1' }, 'minimum'],
    [{ build: 15, min_build: 12 }, 'minimum'],
    [{ version: '0.10.0' }, 'available']
  ])
    assert.equal(next(sample(), { ...valid, ...edit }), result)
})

test('a corrupt or unavailable journal, concurrent writer and stale lease cannot authorise installation', () => {
  for (const corrupt of [
    null,
    { serial: 0 },
    { route: 'wrong' },
    { serial: -1 },
    { through: -1 },
    { high: {} }
  ]) {
    const f = sample()
    f.journal.record = corrupt ? { ...f.journal.record, ...corrupt } : null
    if (corrupt?.serial === 0) f.journal.record.digest = 'unexpected'
    assert.equal(offer(f).code, 'checkpoint')
  }
  const failed = sample()
  failed.journal.compareExchange = () => false
  assert.equal(offer(failed).code, 'checkpoint')
  const lost = sample()
  lost.journal.read = () => {
    throw new Error('do not echo adapter details')
  }
  assert.equal(offer(lost).code, 'verification-unavailable')
  const f = sample()
  const newer = new DesktopUpdate(f.options)
  const req = f.client.check('manual').request
  assert.equal(offer({ ...f, client: newer }, f.lane.stopped).code, 'stopped')
  assert.equal(f.client.checked(req, response(req, f.lane.available)).code, 'replay')
  assert.equal(f.journal.record.serial, 3)
})

test('records are per lane, including editions and OS targets', () => {
  for (const other of vectors.lanes.slice(1)) {
    const f = sample(other)
    f.journal.record = base.journal.record
    assert.equal(offer(f).code, 'checkpoint')
  }
})
