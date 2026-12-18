import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CATALOGUE_FIELDS,
  EMPLOYEE_FORBIDDEN_FIELDS,
  MANAGED_BASE_PATH,
  MANAGED_ERROR_CODES,
  MANAGED_MODELS_PATH,
  MANAGED_QUOTA_PATH,
  QUOTA_FIELDS,
  QUOTA_MAX_CHARS,
  QUOTA_WINDOW_FIELDS,
  forbiddenField,
  formatUsd,
  makeBinding,
  newerQuota,
  parseQuota,
  quotaView,
  readStrictJson,
  type Parsed,
  type RejectReason
} from '../../../src/main/managed/quota/index.ts'
import {
  SYNTHETIC_EMPLOYEE_ID,
  SYNTHETIC_OTHER_EMPLOYEE_ID,
  adaptedQuota,
  binding,
  context,
  frozenFixture,
  numbersIn,
  section,
  standInEmployee,
  strings,
  type Json,
  type QuotaExample
} from './fixture-adapter.ts'

const OBSERVED = Date.UTC(2026, 11, 13)
const r = (reason: RejectReason, at = '$', field = '') => ({ ok: false, reason, at, field })
const ok = <T>(result: Parsed<T>): T => {
  if (!result.ok) assert.fail('rejected: ' + JSON.stringify(result))
  return result.value
}
const q = (patch: Json = {}, name: QuotaExample = 'quota_limited'): Json => ({
  ...adaptedQuota(name),
  ...patch
})
const expectAll = (cases: ReadonlyArray<readonly [unknown, ReturnType<typeof r>]>) => {
  for (const [input, expected] of cases)
    assert.deepEqual(parseQuota(input, context()), expected, JSON.stringify(expected))
}
const EN_TITLE = 'Assigned key · shared across your devices'
const ZH_TITLE = '分配的密钥 · 各设备共享'

test('frozen fixture matches this module: vocabulary, forbidden fields, DTO keys, paths', () => {
  const fixture = frozenFixture() // throws unless SHA-256 is AF8BABF2…
  assert.equal(fixture.contract, 'harness-managed-v1')
  assert.equal(fixture.base_path, MANAGED_BASE_PATH)
  assert.deepEqual(
    strings('errors'),
    MANAGED_ERROR_CODES.filter(c => c !== 'MANAGED_DEVICE_KEY_UPGRADE_REQUIRED')
  )
  assert.equal(MANAGED_ERROR_CODES.length, 20)
  assert.deepEqual(strings('employee_forbidden_fields'), [...EMPLOYEE_FORBIDDEN_FIELDS])
  for (const name of ['quota_limited', 'quota_window_only', 'quota_unlimited'])
    assert.deepEqual(Object.keys(section(name)).sort(), [...QUOTA_FIELDS].sort(), name)
  const windows = section('quota_window_only').windows as Json[]
  assert.deepEqual(Object.keys(windows[0] ?? {}).sort(), [...QUOTA_WINDOW_FIELDS].sort())
  const forbiddenPaths = strings('employee_forbidden_paths')
  for (const path of [MANAGED_QUOTA_PATH, MANAGED_MODELS_PATH])
    assert.ok(!forbiddenPaths.includes(path), path)
  assert.equal((section('capabilities').features as Json).employee_key_quota, true)
  for (const field of [...QUOTA_FIELDS, ...QUOTA_WINDOW_FIELDS, ...CATALOGUE_FIELDS])
    assert.equal(forbiddenField(field), undefined, field)
})

test('the fixture stand-in employee_id is not a UUID: refused unless the test adapter swaps it', () => {
  assert.equal(standInEmployee(), 'fixture-employee-a')
  assert.deepEqual(
    parseQuota(section('quota_limited'), context()),
    r('invalid_value', '$.employee_id', 'employee_id')
  )
})

test('fixture quota_limited: one employee-key limit shared across devices', () => {
  const b = binding()
  assert.deepEqual(ok(parseQuota(adaptedQuota('quota_limited'), context(b))), {
    binding: b,
    employeeId: SYNTHETIC_EMPLOYEE_ID,
    kind: 'limited',
    used: 3.5,
    limit: 20,
    remaining: 16.5,
    windows: [],
    currency: 'USD',
    observedAt: '2026-12-13T00:00:00Z',
    observedAtMs: OBSERVED
  })
})

test('fixture quota_window_only: null total limit with unlimited=false means window-only', () => {
  const b = binding()
  assert.deepEqual(ok(parseQuota(adaptedQuota('quota_window_only'), context(b))), {
    binding: b,
    employeeId: SYNTHETIC_EMPLOYEE_ID,
    kind: 'window_only',
    used: 3.5,
    limit: null,
    remaining: null,
    windows: [{ name: '1d', span: 1, unit: 'day', used: 3.5, limit: 10, remaining: 6.5 }],
    currency: 'USD',
    observedAt: '2026-12-13T00:00:00Z',
    observedAtMs: OBSERVED
  })
})

test('fixture quota_unlimited: explicit unlimited, still showing usage', () => {
  const b = binding()
  assert.deepEqual(ok(parseQuota(adaptedQuota('quota_unlimited'), context(b))), {
    binding: b,
    employeeId: SYNTHETIC_EMPLOYEE_ID,
    kind: 'unlimited',
    used: 3.5,
    limit: null,
    remaining: null,
    windows: [],
    currency: 'USD',
    observedAt: '2026-12-13T00:00:00Z',
    observedAtMs: OBSERVED
  })
})

test('raw response text and parsed JSON give identical results', () => {
  const ctx = context()
  for (const name of ['quota_limited', 'quota_window_only', 'quota_unlimited'] as const)
    assert.deepEqual(parseQuota(JSON.stringify(adaptedQuota(name)), ctx), parseQuota(adaptedQuota(name), ctx))
})

test('binding: another employee, a superseded session and no session are all refused', () => {
  const b = binding()
  assert.deepEqual(
    parseQuota(adaptedQuota('quota_limited', SYNTHETIC_OTHER_EMPLOYEE_ID), context(b)),
    r('binding_mismatch', '$.employee_id', 'employee_id')
  )
  assert.deepEqual(
    parseQuota(adaptedQuota('quota_limited', SYNTHETIC_EMPLOYEE_ID.toUpperCase()), context(b)),
    r('invalid_value', '$.employee_id', 'employee_id')
  )
  // delayed old-session response (epoch moved on), re-pair to another employee, sign-out/mode change
  assert.deepEqual(
    parseQuota(adaptedQuota('quota_limited'), context(b, binding({ epoch: 2 }))),
    r('stale_binding')
  )
  assert.deepEqual(
    parseQuota(
      adaptedQuota('quota_limited'),
      context(b, binding({ employeeId: SYNTHETIC_OTHER_EMPLOYEE_ID }))
    ),
    r('stale_binding')
  )
  assert.deepEqual(
    parseQuota(adaptedQuota('quota_limited'), context(b, binding({ groupId: 32 }))),
    r('stale_binding')
  )
  assert.deepEqual(parseQuota(adaptedQuota('quota_limited'), context(b, null)), r('stale_binding'))
  assert.deepEqual(parseQuota('not json at all', context(b, null)), r('stale_binding')) // body never read
})

test('makeBinding accepts only canonical identities', () => {
  const good = { employeeId: SYNTHETIC_EMPLOYEE_ID, groupId: 31, deviceId: 'a'.repeat(32), epoch: 0 }
  const made = makeBinding(good)
  assert.ok(made && Object.isFrozen(made))
  const bad: Json[] = [
    { employeeId: 'fixture-employee-a' },
    { employeeId: SYNTHETIC_EMPLOYEE_ID.toUpperCase() },
    { employeeId: '{' + SYNTHETIC_EMPLOYEE_ID + '}' },
    { groupId: 0 },
    { groupId: -1 },
    { groupId: 1.5 },
    { groupId: 2 ** 53 },
    { groupId: '31' },
    { deviceId: 'A'.repeat(32) },
    { deviceId: 'a'.repeat(31) },
    { deviceId: 'g'.repeat(32) },
    { epoch: -1 },
    { epoch: 0.5 },
    { epoch: '1' }
  ]
  for (const patch of bad) assert.equal(makeBinding({ ...good, ...patch }), undefined, JSON.stringify(patch))
})

test('strict shape: forbidden fields anywhere (any spelling), unknown and missing fields', () => {
  const missing = q()
  delete missing.observed_at
  expectAll([
    [q({ note: 'x' }), r('unknown_field')],
    [q({ balance: 1 }), r('forbidden_field', '$', 'balance')],
    [q({ ownerBalance: 1 }), r('forbidden_field', '$', 'owner_balance')],
    [q({ 'Account-Balance': 1 }), r('forbidden_field', '$', 'account_balance')],
    [q({ subscriptions: [] }), r('forbidden_field', '$', 'subscriptions')],
    [q({ users: [] }), r('forbidden_field', '$', 'user')],
    [q({ apiKey: 'x' }), r('forbidden_field', '$', 'api_key')],
    [q({ otherEmployee: {} }), r('forbidden_field', '$', 'other_employees')],
    [q({ total_account_usage: 1 }), r('forbidden_field', '$', 'total_account_usage')],
    [q({ ｂａｌａｎｃｅ: 1 }), r('forbidden_field', '$', 'balance')],
    [q({ meta: { owner_id: 7 } }), r('forbidden_field', '$.*', 'owner')],
    [
      q({ windows: [{ name: '1d', used: 3.5, limit: 10, remaining: 6.5, balance: 9 }] }, 'quota_window_only'),
      r('forbidden_field', '$.windows[0]', 'balance')
    ],
    [missing, r('missing_field', '$', 'observed_at')]
  ])
})

test('strict values: negative, nonfinite, out-of-range and wrong types', () => {
  expectAll([
    [q({ used: -0.01 }), r('invalid_value', '$.used', 'used')],
    [q({ used: Number.NaN }), r('invalid_value', '$.used', 'used')],
    [q({ used: Number.POSITIVE_INFINITY }), r('invalid_value', '$.used', 'used')],
    [q({ used: 1e13 }), r('invalid_value', '$.used', 'used')],
    [q({ used: '3.5' }), r('invalid_type', '$.used', 'used')],
    [q({ used: null }), r('invalid_type', '$.used', 'used')],
    [q({ limit: 0 }), r('invalid_value', '$.limit', 'limit')],
    [q({ limit: -20 }), r('invalid_value', '$.limit', 'limit')],
    [q({ limit: '20' }), r('invalid_type', '$.limit', 'limit')],
    [q({ remaining: -1 }), r('invalid_value', '$.remaining', 'remaining')],
    [q({ unlimited: 'false' }), r('invalid_type', '$.unlimited', 'unlimited')],
    [q({ unlimited: 0 }), r('invalid_type', '$.unlimited', 'unlimited')],
    [q({ scope: 'account' }), r('invalid_value', '$.scope', 'scope')],
    [q({ scope: null }), r('invalid_type', '$.scope', 'scope')],
    [
      q({ shared_across_devices: false }),
      r('invalid_value', '$.shared_across_devices', 'shared_across_devices')
    ],
    [q({ currency: 'CNY' }), r('invalid_value', '$.currency', 'currency')],
    [q({ employee_id: 7 }), r('invalid_type', '$.employee_id', 'employee_id')],
    [[adaptedQuota('quota_limited')], r('not_object')],
    [null, r('not_object')],
    ['null', r('not_object')],
    ['3.5', r('not_object')]
  ])
  const overflow = JSON.stringify(adaptedQuota('quota_limited')).replace('"used":3.5', '"used":1e400')
  assert.deepEqual(parseQuota(overflow, context()), r('invalid_value', '$.used', 'used'))
  const zero = ok(parseQuota(q({ used: -0, limit: 20, remaining: 20 }), context()))
  assert.ok(Object.is(zero.used, 0))
})

test('ambiguous combinations are rejected', () => {
  expectAll([
    [q({ remaining: null }), r('inconsistent', '$.remaining', 'remaining')],
    [q({ limit: null }), r('inconsistent', '$.remaining', 'remaining')],
    [q({ remaining: 50 }), r('inconsistent', '$.remaining', 'remaining')],
    [q({ remaining: 10 }), r('inconsistent', '$.remaining', 'remaining')],
    [q({ used: 25, remaining: 1 }), r('inconsistent', '$.remaining', 'remaining')],
    [q({ unlimited: true }), r('inconsistent', '$.unlimited', 'unlimited')],
    [q({ unlimited: true }, 'quota_window_only'), r('inconsistent', '$.unlimited', 'unlimited')],
    [q({ unlimited: false }, 'quota_unlimited'), r('inconsistent', '$.unlimited', 'unlimited')]
  ])
  const overspent = ok(parseQuota(q({ used: 25, remaining: 0 }), context()))
  assert.equal(overspent.remaining, 0)
})

test('observed_at must be RFC 3339 as Go encodes time.Time', () => {
  for (const bad of [
    '2026-12-13',
    '2026-12-13 00:00:00Z',
    '2026-12-13t00:00:00z',
    '2026-12-13T00:00:00',
    '2026-13-01T00:00:00Z',
    '2026-02-29T00:00:00Z',
    '2026-12-13T24:00:00Z',
    '2026-12-13T00:00:60Z',
    '2026-12-13T00:00:00.1234567890Z',
    '2026-12-13T00:00:00+24:00',
    '1969-12-31T23:59:59Z',
    ' 2026-12-13T00:00:00Z'
  ])
    assert.deepEqual(
      parseQuota(q({ observed_at: bad }), context()),
      r('invalid_value', '$.observed_at', 'observed_at'),
      bad
    )
  assert.deepEqual(
    parseQuota(q({ observed_at: OBSERVED }), context()),
    r('invalid_type', '$.observed_at', 'observed_at')
  )
  const at = (observed_at: string) => ok(parseQuota(q({ observed_at }), context())).observedAtMs
  assert.equal(at('2026-12-13T00:00:00.123456789Z'), OBSERVED + 123)
  assert.equal(at('2026-12-13T01:00:00+01:00'), OBSERVED)
  assert.equal(at('2026-12-12T19:00:00-05:00'), OBSERVED)
  assert.equal(at('2028-02-29T00:00:00Z'), Date.UTC(2028, 1, 29))
})

test('windows: strict names, unique, positive limits, consistent arithmetic', () => {
  const w = (patch: Json = {}): Json => ({ name: '1d', used: 3.5, limit: 10, remaining: 6.5, ...patch })
  const qw = (windows: unknown) => q({ windows }, 'quota_window_only')
  expectAll([
    [qw('1d'), r('invalid_type', '$.windows', 'windows')],
    [qw(null), r('invalid_type', '$.windows', 'windows')],
    [qw([w(), w()]), r('inconsistent', '$.windows[1].name', 'name')],
    [qw([w({ name: 'daily' })]), r('invalid_value', '$.windows[0].name', 'name')],
    [qw([w({ name: '0d' })]), r('invalid_value', '$.windows[0].name', 'name')],
    [qw([w({ name: '1D' })]), r('invalid_value', '$.windows[0].name', 'name')],
    [qw([w({ name: 5 })]), r('invalid_type', '$.windows[0].name', 'name')],
    [qw([w({ limit: 0, remaining: 0 })]), r('invalid_value', '$.windows[0].limit', 'limit')],
    [qw([w({ remaining: 7 })]), r('inconsistent', '$.windows[0].remaining', 'remaining')],
    [qw([w({ used: -1 })]), r('invalid_value', '$.windows[0].used', 'used')],
    [qw([w({ reset_at: 'x' })]), r('unknown_field', '$.windows[0]')],
    [qw([{ name: '1d', used: 3.5, limit: 10 }]), r('missing_field', '$.windows[0]', 'remaining')],
    [qw(['1d']), r('not_object', '$.windows[0]', 'windows')],
    [
      qw(Array.from({ length: 9 }, (_, i) => w({ name: `${i + 1}h` }))),
      r('invalid_value', '$.windows', 'windows')
    ]
  ])
  // C's three windows alongside a total limit
  const all = ok(
    parseQuota(
      q({
        windows: [
          w({ name: '5h', used: 1, limit: 2, remaining: 1 }),
          w(),
          w({ name: '7d', used: 3.5, limit: 50, remaining: 46.5 })
        ]
      }),
      context()
    )
  )
  assert.equal(all.kind, 'limited')
  assert.deepEqual(
    all.windows.map(x => [x.name, x.span, x.unit]),
    [
      ['5h', 5, 'hour'],
      ['1d', 1, 'day'],
      ['7d', 7, 'day']
    ]
  )
})

test('strict JSON text: duplicate keys, a second value, BOM, truncation, size, depth, __proto__', () => {
  const text = JSON.stringify(adaptedQuota('quota_limited'))
  assert.deepEqual(
    parseQuota(text.replace('"used":3.5', '"used":3.5,"used":0'), context()),
    r('json_duplicate_key')
  )
  assert.deepEqual(
    parseQuota(text.replace('"used":3.5', '"used":3.5,"\\u0075sed":0'), context()),
    r('json_duplicate_key')
  )
  assert.deepEqual(parseQuota(text + ' {}', context()), r('json_invalid'))
  assert.deepEqual(parseQuota(text + text, context()), r('json_invalid'))
  assert.deepEqual(parseQuota('﻿' + text, context()), r('json_invalid'))
  assert.deepEqual(parseQuota(text.replace(/}$/, ',}'), context()), r('json_invalid'))
  assert.deepEqual(parseQuota(text.slice(0, -1), context()), r('json_invalid'))
  assert.deepEqual(parseQuota(' '.repeat(QUOTA_MAX_CHARS) + text, context()), r('json_too_large'))
  assert.deepEqual(parseQuota('['.repeat(40) + ']'.repeat(40), context()), r('json_too_deep'))
  const proto = text.replace('{', '{"__proto__":{"polluted":true},')
  assert.deepEqual(parseQuota(proto, context()), r('unknown_field'))
  assert.equal(({} as Json).polluted, undefined)
  assert.deepEqual(readStrictJson('{"a":[1,2,{"b":null}],"c":"\\u00e9"}', 100), {
    ok: true,
    value: { a: [1, 2, { b: null }], c: 'é' }
  })
  for (const bad of [
    '',
    ' ',
    '01',
    '1.',
    '-',
    '+1',
    'NaN',
    'Infinity',
    '"\t"',
    '"\\x"',
    '"\\u12"',
    '[1,]',
    '{"a":1,}',
    '{a:1}',
    "'a'",
    'tru',
    'nul'
  ])
    assert.deepEqual(readStrictJson(bad, 100), { ok: false, reason: 'json_invalid' }, JSON.stringify(bad))
})

test('one shared key: newerQuota keeps a single observation and never sums device copies', () => {
  const b = binding()
  const desktop = ok(parseQuota(adaptedQuota('quota_limited'), context(b)))
  const laptop = ok(parseQuota(q({ observed_at: '2026-12-13T00:00:05Z' }), context(b)))
  assert.equal(newerQuota(desktop, laptop), laptop)
  assert.equal(newerQuota(laptop, desktop), laptop)
  assert.equal(newerQuota(null, desktop), desktop)
  assert.equal(newerQuota(desktop, laptop).used, 3.5) // not 7: same key, not two balances
  const other = ok(parseQuota(adaptedQuota('quota_unlimited'), context(binding({ epoch: 2 }))))
  assert.equal(newerQuota(laptop, other), other) // another session replaces, never merges
})

test('quotaView: EN/ZH projections of the three fixture shapes', () => {
  const b = binding()
  const view = (name: QuotaExample, locale: 'en' | 'zh') =>
    quotaView(ok(parseQuota(adaptedQuota(name), context(b))), {
      locale,
      current: b,
      now: OBSERVED + 1000,
      fetchedAt: OBSERVED
    })
  const fresh = { notice: '', stale: false, atLimit: false, observedAt: '2026-12-13T00:00:00.000Z' }
  const usedAmount = { value: 3.5, text: '$3.50' }
  assert.deepEqual(view('quota_limited', 'en'), {
    state: 'limited',
    title: EN_TITLE,
    summary: '$3.50 of $20.00 used · $16.50 left',
    note: 'As of 2026-12-13 00:00 UTC',
    ...fresh,
    used: usedAmount,
    limit: { value: 20, text: '$20.00' },
    remaining: { value: 16.5, text: '$16.50' },
    windows: []
  })
  assert.deepEqual(view('quota_limited', 'zh'), {
    state: 'limited',
    title: ZH_TITLE,
    summary: '已用 $3.50 / $20.00 · 剩余 $16.50',
    note: '截至 2026-12-13 00:00 UTC',
    ...fresh,
    used: usedAmount,
    limit: { value: 20, text: '$20.00' },
    remaining: { value: 16.5, text: '$16.50' },
    windows: []
  })
  const window = {
    name: '1d',
    used: usedAmount,
    limit: { value: 10, text: '$10.00' },
    remaining: { value: 6.5, text: '$6.50' },
    atLimit: false
  }
  assert.deepEqual(view('quota_window_only', 'en'), {
    state: 'window_only',
    title: EN_TITLE,
    summary: 'No total limit · $3.50 used',
    note: 'As of 2026-12-13 00:00 UTC',
    ...fresh,
    used: usedAmount,
    limit: null,
    remaining: null,
    windows: [
      { ...window, label: '1-day window', summary: '1-day window: $3.50 of $10.00 used · $6.50 left' }
    ]
  })
  assert.deepEqual(view('quota_window_only', 'zh'), {
    state: 'window_only',
    title: ZH_TITLE,
    summary: '无总额度上限 · 已用 $3.50',
    note: '截至 2026-12-13 00:00 UTC',
    ...fresh,
    used: usedAmount,
    limit: null,
    remaining: null,
    windows: [{ ...window, label: '1 天窗口', summary: '1 天窗口：已用 $3.50 / $10.00 · 剩余 $6.50' }]
  })
  assert.deepEqual(view('quota_unlimited', 'en'), {
    state: 'unlimited',
    title: EN_TITLE,
    summary: 'No limit set on your assigned key · $3.50 used',
    note: 'As of 2026-12-13 00:00 UTC',
    ...fresh,
    used: usedAmount,
    limit: null,
    remaining: null,
    windows: []
  })
  assert.equal(view('quota_unlimited', 'zh').summary, '分配的密钥未设额度上限 · 已用 $3.50')
  for (const name of ['quota_limited', 'quota_window_only', 'quota_unlimited'] as const) {
    const projected = view(name, 'en')
    assert.deepEqual(JSON.parse(JSON.stringify(projected)), projected) // plain JSON-safe data
    const quota = ok(parseQuota(adaptedQuota(name), context(b)))
    const own = new Set([
      quota.used,
      ...(quota.kind === 'limited' ? [quota.limit, quota.remaining] : []),
      ...quota.windows.flatMap(x => [x.used, x.limit, x.remaining])
    ])
    assert.ok(
      numbersIn(projected).every(n => own.has(n)),
      'only the employee key figures are surfaced'
    )
  }
})

test('quotaView: stale, unavailable, foreign-session and limit-reached states', () => {
  const b = binding()
  const quota = ok(parseQuota(adaptedQuota('quota_limited'), context(b)))
  const stale = quotaView(quota, { locale: 'en', current: b, now: OBSERVED + 180_001, fetchedAt: OBSERVED })
  assert.ok(stale.state === 'limited' && stale.stale)
  assert.equal(stale.note, 'Not refreshed since 2026-12-13 00:00 UTC')
  assert.equal(
    quotaView(quota, { locale: 'zh', current: b, now: OBSERVED + 180_001, fetchedAt: OBSERVED }).note,
    '自 2026-12-13 00:00 UTC 起未刷新'
  )
  const noFetch = quotaView(quota, { locale: 'en', current: b, now: OBSERVED })
  assert.ok(noFetch.state !== 'unavailable' && noFetch.stale) // freshness unknown is not "fresh"
  const backwards = quotaView(quota, { locale: 'en', current: b, now: OBSERVED - 1, fetchedAt: OBSERVED })
  assert.ok(backwards.state !== 'unavailable' && backwards.stale)

  const unavailable = {
    state: 'unavailable',
    title: EN_TITLE,
    summary: 'Quota unavailable',
    note: 'Quota information is unavailable right now. Try again later.'
  }
  assert.deepEqual(quotaView(null, { locale: 'en', current: b, now: OBSERVED }), unavailable)
  assert.deepEqual(
    quotaView(quota, { locale: 'en', current: binding({ epoch: 2 }), now: OBSERVED, fetchedAt: OBSERVED }),
    unavailable
  )
  assert.deepEqual(
    quotaView(quota, { locale: 'en', current: null, now: OBSERVED, fetchedAt: OBSERVED }),
    unavailable
  )
  assert.deepEqual(quotaView(undefined, { locale: 'zh', current: b, now: OBSERVED }), {
    state: 'unavailable',
    title: ZH_TITLE,
    summary: '额度暂不可用',
    note: '暂时无法获取额度信息，请稍后再试。'
  })
  // never a fabricated zero or unlimited figure
  assert.deepEqual(numbersIn(quotaView(null, { locale: 'en', current: b, now: OBSERVED })), [])

  const spent = quotaView(ok(parseQuota(q({ used: 20, remaining: 0 }), context(b))), {
    locale: 'en',
    current: b,
    now: OBSERVED,
    fetchedAt: OBSERVED
  })
  assert.ok(spent.state === 'limited' && spent.atLimit)
  assert.equal(spent.summary, '$20.00 of $20.00 used · $0.00 left')
  assert.equal(
    spent.notice,
    'A usage limit on your assigned key has been reached. Contact your administrator.'
  )
  const windowSpent = quotaView(
    ok(
      parseQuota(
        q({ windows: [{ name: '1d', used: 10, limit: 10, remaining: 0 }] }, 'quota_window_only'),
        context(b)
      )
    ),
    { locale: 'zh', current: b, now: OBSERVED, fetchedAt: OBSERVED }
  )
  assert.ok(windowSpent.state === 'window_only' && windowSpent.atLimit && windowSpent.windows[0]?.atLimit)
  assert.equal(windowSpent.notice, '分配给你的密钥已达到用量上限，请联系管理员。')
  const custom = quotaView(quota, {
    locale: 'en',
    current: b,
    now: OBSERVED,
    fetchedAt: OBSERVED,
    formatTime: () => 'today'
  })
  assert.equal(custom.note, 'As of today')
})

test('formatUsd', () => {
  assert.equal(formatUsd(0), '$0.00')
  assert.equal(formatUsd(0.004), '<$0.01')
  assert.equal(formatUsd(0.01), '$0.01')
  assert.equal(formatUsd(16.5), '$16.50')
  assert.equal(formatUsd(1234567.891), '$1,234,567.89')
  assert.equal(formatUsd(1e12), '$1,000,000,000,000.00')
  assert.equal(formatUsd(-1), '—')
  assert.equal(formatUsd(Number.NaN), '—')
})
