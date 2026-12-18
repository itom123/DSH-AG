import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ISSUES,
  MANAGED_ERROR_CODES,
  issueFor,
  issueView,
  managedIssue,
  statusFallback,
  type ManagedErrorCode
} from '../../../src/main/managed/quota/index.ts'
import { strings, uiWordHits } from './fixture-adapter.ts'

const ACCESS = 'MANAGED_ACCESS_UNAVAILABLE'

test('the 19 frozen codes and pairing upgrade have balanced semantics and distinct EN/ZH copy', () => {
  assert.equal(MANAGED_ERROR_CODES.length, 20)
  assert.deepEqual(
    strings('errors'),
    MANAGED_ERROR_CODES.filter(c => c !== 'MANAGED_DEVICE_KEY_UPGRADE_REQUIRED')
  )
  assert.equal(ISSUES.MANAGED_DEVICE_KEY_UPGRADE_REQUIRED.status, 409)
  assert.deepEqual(Object.keys(ISSUES).sort(), [...MANAGED_ERROR_CODES].sort())
  for (const code of MANAGED_ERROR_CODES) {
    const s = ISSUES[code]
    for (const locale of ['en', 'zh'] as const) {
      const { title, body } = s[locale]
      assert.ok(title.length > 0 && body.length > 0, code)
      assert.deepEqual(uiWordHits(title + ' ' + body), [], `${code} ${locale}`)
      assert.ok(!(title + body).includes('MANAGED_'), code)
    }
    // Destructive effects nest; nothing destructive is also "just retry".
    if (s.removesInstallation) assert.ok(s.clearsSession, code)
    if (s.clearsSession) assert.ok(s.blocksNewWork && !s.retryable, code)
  }
  assert.deepEqual(
    MANAGED_ERROR_CODES.filter(c => ISSUES[c].removesInstallation),
    ['MANAGED_DEVICE_REVOKED']
  )
  assert.deepEqual(
    MANAGED_ERROR_CODES.filter(c => ISSUES[c].clearsSession),
    ['MANAGED_DEVICE_REVOKED', 'MANAGED_REAUTHORIZE_REQUIRED', 'MANAGED_PIN_LOCKED']
  )
  assert.deepEqual(
    MANAGED_ERROR_CODES.filter(c => ISSUES[c].blocksNewWork),
    [
      'MANAGED_NOT_AVAILABLE',
      'MANAGED_DEVICE_REVOKED',
      'MANAGED_EMPLOYEE_PAUSED',
      'MANAGED_REAUTHORIZE_REQUIRED',
      'MANAGED_PIN_REQUIRED',
      'MANAGED_PIN_INVALID',
      'MANAGED_PIN_LOCKED',
      'MANAGED_SESSION_EXPIRED',
      'MANAGED_LIMIT_REACHED'
    ]
  )
  assert.equal(new Set(MANAGED_ERROR_CODES.map(c => ISSUES[c].en.title)).size, 20)
  assert.equal(new Set(MANAGED_ERROR_CODES.map(c => ISSUES[c].zh.title)).size, 20)
  // Lifecycle actions that must stay distinct (wire: lock/sign-out/disconnect, pause vs revoke, re-approval).
  assert.equal(ISSUES.MANAGED_SESSION_EXPIRED.action, 'renew_session') // never a personal logout
  assert.equal(ISSUES.MANAGED_NOT_AVAILABLE.clearsSession, false) // capability gone is not a sign-out
  assert.equal(ISSUES.MANAGED_PROOF_INVALID.action, 'retry_with_new_proof') // fresh nonce, no wipe
  assert.equal(ISSUES.MANAGED_EMPLOYEE_PAUSED.removesInstallation, false)
  assert.equal(ISSUES.MANAGED_REAUTHORIZE_REQUIRED.removesInstallation, false)
  assert.equal(ISSUES.MANAGED_LIMIT_REACHED.clearsSession, false)
})

test('managed envelope {code,message} at C statuses is honoured and conforming', () => {
  for (const code of MANAGED_ERROR_CODES) {
    const issue = managedIssue(ISSUES[code].status, { code, message: code })
    assert.deepEqual(issue, issueFor(code, 'managed', true), code)
    assert.deepEqual(managedIssue(ISSUES[code].status, JSON.stringify({ code, message: code })), issue, code)
  }
  // C answers pair-redeem with 202 + MANAGED_PAIRING_PENDING: a 2xx can carry a managed error.
  assert.equal(
    managedIssue(202, '{"code":"MANAGED_PAIRING_PENDING","message":"MANAGED_PAIRING_PENDING"}').code,
    'MANAGED_PAIRING_PENDING'
  )
})

test('gateway envelope (C privateError) at any status; pre-auth gateway refusals use the managed shape', () => {
  const body = { error: { code: ACCESS, type: 'permission_error', message: ACCESS } }
  for (const status of [400, 401, 402, 403, 429, 500, 502])
    assert.deepEqual(managedIssue(status, body), issueFor(ACCESS, 'gateway', true), String(status))
  assert.equal(
    managedIssue(403, { code: 'MANAGED_OWNER_DENIED', message: 'MANAGED_OWNER_DENIED' }).code,
    'MANAGED_OWNER_DENIED'
  )
})

test('AG normal envelope and unknown codes: allowlist only, never message text', () => {
  assert.deepEqual(
    managedIssue(429, { code: 429, message: 'too many requests', reason: 'RATE_LIMITED' }),
    issueFor(ACCESS, 'status', false)
  )
  assert.deepEqual(
    managedIssue(429, { code: 429, message: 'x', reason: 'MANAGED_PIN_LOCKED' }),
    issueFor('MANAGED_PIN_LOCKED', 'envelope', false)
  )
  for (const code of [
    'MANAGED_SOMETHING_NEW',
    'managed_device_revoked',
    'insufficient_balance',
    'MANAGED_DEVICE_REVOKED ',
    ' MANAGED_DEVICE_REVOKED'
  ])
    assert.deepEqual(managedIssue(403, { code, message: code }), issueFor(ACCESS, 'status', false), code)
  assert.equal(managedIssue(403, { message: 'MANAGED_DEVICE_REVOKED' }).code, ACCESS)
  assert.equal(managedIssue(403, { error: { message: 'MANAGED_DEVICE_REVOKED' } }).code, ACCESS)
  assert.equal(managedIssue(403, { detail: { code: 'MANAGED_DEVICE_REVOKED' } }).code, ACCESS)
})

test('status fallback is balanced: a bare 403 never revokes or pauses; 429 is not the key limit', () => {
  const table: ReadonlyArray<readonly [number, ManagedErrorCode]> = [
    [0, ACCESS],
    [200, ACCESS],
    [302, ACCESS],
    [400, 'MANAGED_INVALID_REQUEST'],
    [401, 'MANAGED_SESSION_EXPIRED'],
    [402, ACCESS],
    [403, ACCESS],
    [404, 'MANAGED_NOT_AVAILABLE'],
    [405, 'MANAGED_NOT_AVAILABLE'],
    [409, ACCESS],
    [410, ACCESS],
    [413, 'MANAGED_INVALID_REQUEST'],
    [422, 'MANAGED_INVALID_REQUEST'],
    [429, ACCESS],
    [500, ACCESS],
    [501, 'MANAGED_NOT_AVAILABLE'],
    [502, ACCESS],
    [503, ACCESS],
    [504, ACCESS]
  ]
  for (const [status, code] of table) {
    assert.equal(statusFallback(status), code, String(status))
    for (const body of ['<html>bad gateway</html>', '', undefined, null, 42, []]) {
      const issue = managedIssue(status, body)
      assert.deepEqual(issue, issueFor(code, 'status', false), String(status))
      assert.equal(issue.removesInstallation || issue.clearsSession, false)
    }
  }
})

test('ambiguous bodies trigger nothing destructive', () => {
  assert.equal(
    managedIssue(403, '{"code":"MANAGED_DEVICE_REVOKED","code":"MANAGED_LIMIT_REACHED","message":"x"}').code,
    ACCESS
  )
  assert.deepEqual(
    managedIssue(403, {
      code: 'MANAGED_DEVICE_REVOKED',
      message: 'MANAGED_DEVICE_REVOKED',
      error: { code: 'MANAGED_EMPLOYEE_PAUSED', type: 'x', message: 'MANAGED_EMPLOYEE_PAUSED' }
    }),
    issueFor(ACCESS, 'managed', false)
  )
  assert.deepEqual(
    managedIssue(403, { code: 'MANAGED_EMPLOYEE_PAUSED', message: 'free text' }),
    issueFor('MANAGED_EMPLOYEE_PAUSED', 'managed', false)
  )
  assert.deepEqual(
    managedIssue(403, { code: 'MANAGED_EMPLOYEE_PAUSED', message: 'MANAGED_EMPLOYEE_PAUSED', detail: 'x' }),
    issueFor('MANAGED_EMPLOYEE_PAUSED', 'managed', false)
  )
  const oversized = JSON.stringify({
    code: 'MANAGED_DEVICE_REVOKED',
    message: 'MANAGED_DEVICE_REVOKED',
    pad: 'x'.repeat(20000)
  })
  assert.equal(managedIssue(403, oversized).code, ACCESS)
})

test('issue and view carry only the code, flags and fixed copy', () => {
  const issue = managedIssue(503, { code: ACCESS, message: 'text that must never be shown' })
  assert.deepEqual(Object.keys(issue).sort(), [
    'action',
    'blocksNewWork',
    'clearsSession',
    'code',
    'conforming',
    'removesInstallation',
    'retryable',
    'source'
  ])
  assert.deepEqual(issueView(issue, 'en'), {
    code: ACCESS,
    title: 'Temporarily unavailable',
    body: 'This is not available right now. Try again later; if it continues, contact your administrator.',
    action: 'retry_later',
    retryable: true
  })
  assert.deepEqual(
    issueView(managedIssue(429, { code: 'MANAGED_LIMIT_REACHED', message: 'MANAGED_LIMIT_REACHED' }), 'zh'),
    {
      code: 'MANAGED_LIMIT_REACHED',
      title: '已达到用量上限',
      body: '分配给你的密钥已达到用量上限，请联系管理员。',
      action: 'stop_metered_work',
      retryable: false
    }
  )
})
