// Frozen privacy sentinels (fixture synthetic_private_source_only) run against
// allowed AND rejected outputs. Sentinel values are read from the fixture at
// runtime and never written to disk; assertion messages carry only ids.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ISSUES,
  MANAGED_ERROR_CODES,
  catalogueView,
  forbiddenField,
  formatUsd,
  issueView,
  managedIssue,
  modelChoices,
  newerQuota,
  parseCatalogue,
  parseQuota,
  quotaView,
  type Parsed
} from '../../../src/main/managed/quota/index.ts'
import {
  SYNTHETIC_OTHER_EMPLOYEE_ID,
  adaptedQuota,
  binding,
  context,
  keysIn,
  section,
  sentinelHits,
  sentinelNeedles,
  strings,
  uiWordHits,
  type Json
} from './fixture-adapter.ts'

const here = dirname(fileURLToPath(import.meta.url))
const OBSERVED = Date.UTC(2026, 11, 13)
const needles = sentinelNeedles()
const leaks = (value: unknown) => sentinelHits(JSON.stringify(value) ?? '', needles)
const ok = <T>(result: Parsed<T>): T => {
  if (!result.ok) assert.fail('rejected: ' + JSON.stringify(result))
  return result.value
}
const secrets = (): Record<string, string> => {
  const source = section('synthetic_private_source_only')
  return Object.fromEntries(
    Object.entries(source).filter((e): e is [string, string] => typeof e[1] === 'string')
  )
}
const numericPart = (value: string) => Number(/([0-9]+(?:\.[0-9]+)?)$/.exec(value)?.[1] ?? Number.NaN)

test('sentinel needles come from the frozen fixture and detect raw and formatted forms', () => {
  const s = secrets()
  assert.ok(Object.keys(s).length >= 5)
  const ids = sentinelHits(JSON.stringify(s), needles).filter(id => !id.includes(':'))
  assert.deepEqual(ids.sort(), [...Object.keys(s), 'sentinel_prefix'].sort())
  for (const [id, value] of Object.entries(s)) {
    const n = numericPart(value)
    if (!Number.isFinite(n)) continue
    // positive control: if a projection ever surfaced the figure, the scan would see it
    assert.ok(sentinelHits(formatUsd(n), needles).includes(id + ':number'), id)
    assert.ok(sentinelHits(String(n), needles).includes(id + ':number'), id)
  }
})

test('allowed outputs (fixture quotas, model_example, all 19 issue views) carry no sentinel or finance wording', () => {
  const b = binding()
  for (const name of ['quota_limited', 'quota_window_only', 'quota_unlimited'] as const) {
    const quota = ok(parseQuota(adaptedQuota(name), context(b)))
    assert.deepEqual(leaks(quota), [], name)
    for (const locale of ['en', 'zh'] as const) {
      const view = quotaView(quota, { locale, current: b, now: OBSERVED, fetchedAt: OBSERVED })
      assert.deepEqual(leaks(view), [], `${name} ${locale}`)
      assert.deepEqual(uiWordHits(JSON.stringify(view)), [], `${name} ${locale}`)
      assert.deepEqual(
        keysIn(view).filter(k => forbiddenField(k)),
        [],
        `${name} ${locale}`
      )
    }
  }
  const catalogue = ok(parseCatalogue(section('model_example'), context(b)))
  for (const locale of ['en', 'zh'] as const) {
    const view = catalogueView(modelChoices(catalogue), { locale, imagesPermitted: true, current: b })
    assert.deepEqual(leaks(view), [], locale)
    assert.deepEqual(uiWordHits(JSON.stringify(view)), [], locale)
  }
  for (const code of MANAGED_ERROR_CODES)
    for (const locale of ['en', 'zh'] as const) {
      const view = issueView(managedIssue(ISSUES[code].status, { code, message: code }), locale)
      assert.deepEqual(leaks(view), [], code)
      assert.deepEqual(uiWordHits(view.title + ' ' + view.body), [], code)
    }
})

test('rejected outputs: sentinel-laden quota bodies are refused without echo', () => {
  const b = binding()
  const s = secrets()
  const base = () => adaptedQuota('quota_limited')
  const inputs: unknown[] = [
    { ...base(), ...s },
    { ...base(), owner_balance: s.owner_balance },
    { ...base(), [s.owner_balance ?? 'missing']: 1 },
    { ...base(), [s.owner_raw_key ?? 'missing']: 1 },
    { ...base(), detail: s.raw_service_error },
    { ...base(), currency: s.owner_balance },
    { ...base(), observed_at: s.raw_service_error },
    { ...base(), scope: s.owner_subscriptions },
    { ...base(), used: s.other_employee_usage },
    {
      ...adaptedQuota('quota_window_only'),
      windows: [{ name: '1d', used: 3.5, limit: 10, remaining: 6.5, subscription: s.owner_subscriptions }]
    },
    {
      ...adaptedQuota('quota_window_only'),
      windows: [{ name: s.other_employee_usage, used: 3.5, limit: 10, remaining: 6.5 }]
    },
    // another employee's figures under the same key
    {
      ...adaptedQuota('quota_limited', SYNTHETIC_OTHER_EMPLOYEE_ID),
      used: numericPart(s.other_employee_usage ?? '')
    },
    JSON.stringify({ ...base(), employee_id: s.owner_raw_key }),
    JSON.stringify({ ...base(), message: s.raw_service_error }),
    `{"error":"${s.raw_service_error}"}`
  ]
  for (const [i, input] of inputs.entries()) {
    const result = parseQuota(input, context(b))
    assert.equal(result.ok, false, `input ${i} accepted`)
    assert.deepEqual(leaks(result), [], `input ${i}`)
    const view = quotaView(null, { locale: 'en', current: b, now: OBSERVED }) // what a refusal renders as
    assert.deepEqual(leaks(view), [], `input ${i} view`)
  }
  // a delayed response for an old session is dropped before it is read
  const late = parseQuota(
    { ...base(), ...s },
    context(b, binding({ employeeId: SYNTHETIC_OTHER_EMPLOYEE_ID }))
  )
  assert.deepEqual(late, { ok: false, reason: 'stale_binding', at: '$', field: '' })
  // an observation from an earlier session never renders for the current one
  const earlier = ok(parseQuota(base(), context(binding({ epoch: 0 }))))
  const view = quotaView(newerQuota(null, earlier), {
    locale: 'en',
    current: b,
    now: OBSERVED,
    fetchedAt: OBSERVED
  })
  assert.equal(view.state, 'unavailable')
})

test('rejected outputs: sentinel-laden catalogue bodies are refused without echo', () => {
  const b = binding()
  const s = secrets()
  const base = () => section('model_example')
  const inputs: unknown[] = [
    { ...base(), ...s },
    { ...base(), owner: { balance: s.owner_balance } },
    { ...base(), max_reasoning_effort: s.owner_subscriptions },
    { ...base(), source: s.raw_service_error },
    { ...base(), availability: s.raw_service_error },
    { ...base(), group_id: numericPart(s.owner_subscriptions ?? '') },
    { ...base(), chat_models: [s.owner_balance, s.owner_balance] },
    JSON.stringify({ ...base(), notes: s.raw_service_error })
  ]
  for (const [i, input] of inputs.entries()) {
    const result = parseCatalogue(input, context(b))
    assert.equal(result.ok, false, `input ${i} accepted`)
    assert.deepEqual(leaks(result), [], `input ${i}`)
  }
})

test('boundary (documented residual risk): model IDs are exact server strings and pass through', () => {
  // The wire freezes model IDs as arbitrary authorised aliases. The desktop cannot tell a
  // private string from an alias, so the server must never author aliases from private data.
  const b = binding()
  const s = secrets()
  const parsed = parseCatalogue({ ...section('model_example'), image_models: [s.owner_raw_key] }, context(b))
  assert.equal(parsed.ok, true)
})

test('error outputs: sentinel-laden error bodies map to fixed copy only', () => {
  const s = secrets()
  const raw = s.raw_service_error ?? ''
  const bodies: ReadonlyArray<readonly [number, unknown]> = [
    [503, { code: 'MANAGED_ACCESS_UNAVAILABLE', message: raw }], // owner_funding_failure
    [402, { code: 'MANAGED_ACCESS_UNAVAILABLE', message: raw, balance: s.owner_balance }],
    [502, { error: { code: 'MANAGED_ACCESS_UNAVAILABLE', type: 'upstream_error', message: raw } }], // provider_error
    [429, { code: 429, message: raw, reason: 'RATE_LIMITED', metadata: { balance: s.owner_balance } }],
    [403, { code: raw, message: raw }],
    [500, `<html>${raw} ${s.owner_raw_key}</html>`],
    [
      403,
      JSON.stringify({
        code: 'MANAGED_EMPLOYEE_PAUSED',
        message: raw,
        other_employees: [s.other_employee_usage]
      })
    ],
    [401, { error: { code: 'invalid_api_key', message: s.owner_raw_key } }],
    [200, { ...s }],
    [403, { code: 'MANAGED_DEVICE_REVOKED', message: s.owner_subscriptions }], // revoked
    [403, { code: 'MANAGED_REAUTHORIZE_REQUIRED', message: raw }], // key_replaced
    [401, { code: 'MANAGED_SESSION_EXPIRED', message: raw }], // expired
    [429, { code: 'MANAGED_LIMIT_REACHED', message: s.owner_balance }] // quota_exhausted
  ]
  for (const [i, [status, body]] of bodies.entries()) {
    const issue = managedIssue(status, body)
    assert.deepEqual(leaks(issue), [], `body ${i}`)
    for (const locale of ['en', 'zh'] as const) {
      const view = issueView(issue, locale)
      assert.deepEqual(leaks(view), [], `body ${i} ${locale}`)
      assert.deepEqual(uiWordHits(view.title + ' ' + view.body), [], `body ${i} ${locale}`)
    }
  }
})

test('module sources are portable, do no I/O and never name employee-forbidden paths or sentinels', () => {
  const forbiddenPaths = strings('employee_forbidden_paths')
  const fileNeedles = sentinelNeedles(false)
  for (const file of ['strict-json.ts', 'contract.ts', 'quota.ts', 'catalogue.ts', 'errors.ts', 'index.ts']) {
    const text = readFileSync(join(here, '../../../src/main/managed/quota', file), 'utf8')
    assert.ok(!/from ['"]node:|\brequire\(/.test(text), file + ' imports a platform module')
    assert.ok(
      !/\b(fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|process|Buffer|console)\b/.test(
        text
      ),
      file + ' uses I/O or platform globals'
    )
    for (const path of forbiddenPaths)
      assert.ok(!text.includes(path), file + ' names a forbidden employee path')
    assert.deepEqual(sentinelHits(text, fileNeedles), [], file)
  }
})

// Every fixture privacy scenario is either exercised by this module's tests or
// explicitly owned elsewhere, so fixture drift fails loudly.
const COVERED: Record<string, string> = {
  limited: 'quota.test fixture quota_limited',
  unlimited: 'quota.test fixture quota_unlimited',
  window_only: 'quota.test fixture quota_window_only',
  quota_exhausted: 'quota.test limit-reached view; errors MANAGED_LIMIT_REACHED',
  owner_funding_failure: 'privacy.test error outputs',
  provider_error: 'privacy.test error outputs',
  stale_cache: 'quota.test stale view',
  delayed_old_account_response: 'stale_binding before read',
  mode_transition: 'no current session -> stale_binding / unavailable view',
  paused: 'MANAGED_EMPLOYEE_PAUSED blocks work, keeps data',
  expired: 'MANAGED_SESSION_EXPIRED renews, never wipes',
  revoked: 'MANAGED_DEVICE_REVOKED removes installation',
  key_replaced: 'MANAGED_REAUTHORIZE_REQUIRED clears session, keeps installation'
}
const ELSEWHERE = ['reset_pending', 'fragmented_sse_error', 'pin_reset_approved_requires_new_signin']

test('every fixture privacy scenario is covered here or explicitly owned elsewhere', () => {
  const scenarios = strings('privacy_scenarios')
  for (const s of scenarios)
    assert.ok(Object.hasOwn(COVERED, s) || ELSEWHERE.includes(s), 'unclassified: ' + s)
  assert.equal(scenarios.length, Object.keys(COVERED).length + ELSEWHERE.length)
  const lifecycle = section('lifecycle_assertions') as Json
  assert.equal(lifecycle.same_key_quota_is_not_duplicated, true)
  assert.equal(lifecycle.pause_employee_stops_both, true)
  assert.equal(ISSUES.MANAGED_EMPLOYEE_PAUSED.blocksNewWork, true)
  assert.equal(lifecycle.key_replacement_reauthorises_both, true)
  assert.equal(ISSUES.MANAGED_REAUTHORIZE_REQUIRED.action, 'reapprove')
  assert.equal(lifecycle.disconnect_requires_pairing, true)
  assert.equal(ISSUES.MANAGED_DEVICE_REVOKED.removesInstallation, true)
})
