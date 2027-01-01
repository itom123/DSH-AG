import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import test from 'node:test'
import { language, setLanguage } from '../src/i18n.ts'
import { errorFor, rejectResponse } from '../src/main/client.ts'
import { exhausted, reject, retryHint } from '../src/main/native.ts'
import { issue, issues } from '../src/shared.ts'

const retry = '../runtime/ag-ui/retry.mjs'
const { plainRefusals, refusedBeforeAcceptance } = await import(retry)

// Use the real client and bridge serializer with an in-memory response. Model
// pi-ai's status-first AUTH result here, without starting a Host or a server.
async function refusal(body: object, status = 403) {
  const reason = await rejectResponse(Response.json(body, { status })).catch(error => issue(error))
  let message = ''
  const res = {
    writeHead(actual: number, headers: object) {
      assert.equal(actual, status)
      assert.ok(!('Retry-After' in headers))
    },
    end(json: string) {
      message = status + ': ' + JSON.stringify(JSON.parse(json).error)
    }
  }
  reject(
    res as unknown as ServerResponse,
    status,
    issues[reason],
    retryHint(status, reason, '1'),
    exhausted[reason]
  )
  return { code: 'AUTH', status, message, requestId: 'fixture' }
}

async function project(failure: object, provider = 'ag-9', before: object[] = [], kind = 'error') {
  const end = { type: 'finish', reason: { kind, failure } }
  const seen = []
  for await (const chunk of plainRefusals()({ provider }, () => [...before, end])) seen.push(chunk)
  assert.deepEqual(seen.slice(0, -1), before)
  assert.equal(seen.at(-1).reason.kind, kind)
  return seen.at(-1).reason.failure
}

for (const lang of ['zh', 'en'] as const) {
  test(`AG Chat keeps HTTP 403 but reports a bridge-confirmed balance refusal as QUOTA (${lang})`, async t => {
    const previous = language()
    t.after(() => setLanguage(previous))
    setLanguage(lang)
    for (const body of [
      { code: 'INSUFFICIENT_BALANCE', message: 'Insufficient account balance' },
      { error: { code: 'insufficient_balance', message: 'private diagnostic' } },
      { error: { code: 'insufficient_quota' } },
      { error: { type: 'insufficient_quota' } },
      { code: 403, reason: 'INSUFFICIENT_BALANCE' },
      { error: { type: 'billing_error', code: 'insufficient_quota' } },
      { code: 'API_KEY_QUOTA_EXHAUSTED' },
      { code: 'USER_PLATFORM_WEEKLY_QUOTA_EXHAUSTED' },
      { error: { type: 'billing_error', message: 'insufficient balance' } }
    ]) {
      const failure = await refusal(body)
      const saved = await project(failure)
      assert.deepEqual(saved, { ...failure, code: 'QUOTA', message: issues.quota })
      assert.equal(refusedBeforeAcceptance(saved), false)
    }
  })

  test(`AG Chat keeps permission denials terminal and redacted despite budget words (${lang})`, async t => {
    const previous = language()
    t.after(() => setLanguage(previous))
    setLanguage(lang)
    for (const body of [
      { error: { code: 'missing_scope', message: 'You have insufficient permissions for this operation.' } },
      { error: { type: 'api_error', message: 'Insufficient permissions' } },
      { code: 'ACCESS_DENIED', message: 'Insufficient permissions' },
      { code: 'ACCESS_DENIED', message: 'Load balancer permission denied' },
      { code: 'GROUP_NOT_ALLOWED', message: 'Not a quota issue' },
      { code: 'GROUP_NOT_ALLOWED', message: '无权查看余额' },
      { error: { type: 'billing_error', message: '无权查看额度' } },
      { error: { code: 'insufficient_quota_extra' } },
      { error: { code: ['insufficient_quota'] } },
      { error: { code: 'missing_scope', message: 'insufficient_quota' } },
      { code: 'ACCESS_DENIED', error: { type: 'insufficient_quota' } },
      { code: 'SUBSCRIPTION_INVALID', message: 'Permission to view the limit denied' }
    ]) {
      const failure = await refusal(body)
      assert.deepEqual(JSON.parse(failure.message.slice('403: '.length)), {
        type: 'gateway_error',
        message: issues.modelForbidden
      })
      const saved = await project(failure)
      assert.deepEqual(saved, { ...failure, code: 'AG_ACCESS', message: issues.modelForbidden })
      assert.equal(refusedBeforeAcceptance(saved), false)
    }
  })

  for (const window of ['daily', 'weekly', 'monthly']) {
    test(`AG Chat treats the ${window} subscription billing refusal as terminal QUOTA (${lang})`, async t => {
      const previous = language()
      t.after(() => setLanguage(previous))
      setLanguage(lang)
      const body = { error: { type: 'billing_error', message: window + ' usage limit exceeded' } }
      const failure = await refusal(body)
      const saved = await project(failure)
      assert.deepEqual(saved, { ...failure, code: 'QUOTA', message: issues.quota })
      assert.equal(refusedBeforeAcceptance(saved), false)
      assert.equal(errorFor(403, body), 'modelForbidden') // Account and image requests.
    })
  }
}

test('403 completion classification preserves subscription expiry and the request and rate paths', () => {
  for (const body of [
    { error: { type: 'billing_error', message: 'subscription is invalid or expired' } },
    { code: 'SUBSCRIPTION_INVALID', message: 'subscription has expired' },
    {
      code: 'SUBSCRIPTION_INVALID',
      message:
        'error: code=403 reason="SUBSCRIPTION_EXPIRED" message="subscription has expired" metadata=map[]'
    }
  ])
    assert.equal(errorFor(403, body, 'completion'), 'quota')
  const suspended = { code: 'SUBSCRIPTION_INVALID', message: 'subscription is suspended' }
  assert.equal(errorFor(403, suspended, 'completion'), 'modelForbidden')
  const body = { message: 'Insufficient permissions' }
  assert.equal(errorFor(403, body), 'quota')
  assert.equal(errorFor(429, body, 'completion'), 'quota')
  assert.equal(errorFor(401, body, 'completion'), 'expired')
  assert.equal(errorFor(403, { ...body, code: 'DESKTOP_KEY_LOCKED' }, 'completion'), 'keyPaused')
})

test('only the exact uncoded completion billing envelope identifies a 403 subscription cap', () => {
  const error = { type: 'billing_error', message: 'daily usage limit exceeded' }
  for (const body of [
    error,
    { error: { message: error.message } },
    { error: { ...error, type: 'api_error' } },
    { error: { ...error, message: 'hourly usage limit exceeded' } },
    { error: { ...error, message: error.message + ' for this model' } },
    { error: { ...error, message: [error.message] } },
    { error: { ...error, code: 'model_forbidden' } },
    { error, code: 'INVALID_ACCOUNT' },
    { error, reason: 'UNKNOWN' }
  ])
    assert.equal(errorFor(403, body, 'completion'), 'modelForbidden')
  assert.equal(errorFor(403, { error, code: 'DESKTOP_KEY_LOCKED' }, 'completion'), 'keyPaused')
  assert.equal(errorFor(401, { error }, 'completion'), 'expired')
  assert.equal(errorFor(429, { error }, 'completion'), 'usageLimit')
  assert.equal(errorFor(503, { error }, 'completion'), 'service')
})

// DSH's chat shows "API key is invalid" for AUTH, so AG uses a code of its own.
test('ordinary 403, paused or denied groups, and 401 show the AG reason, never the API key label', async () => {
  for (const [code, expected] of [
    ['UNKNOWN', issues.modelForbidden],
    ['DESKTOP_KEY_LOCKED', issues.keyPaused],
    ['DESKTOP_GROUP_DENIED', issues.noGroup],
    ['DESKTOP_APPROVAL_REQUIRED', issues.deviceApproval],
    ['API_KEY_EXPIRED', issues.expired]
  ] as const) {
    const failure = await refusal({ code, message: 'private diagnostic' })
    assert.deepEqual(await project(failure), { ...failure, code: 'AG_ACCESS', message: expected })
  }
  const expired = await refusal({ code: 'INSUFFICIENT_BALANCE' }, 401)
  assert.deepEqual(await project(expired), { ...expired, code: 'AG_ACCESS', message: issues.expired })
  // A refusal the bridge did not word is replaced, not shown.
  const foreign = await project({ ...expired, message: 'sk-private diagnostic' })
  assert.equal(foreign.code, 'AG_ACCESS')
  assert.match(foreign.message, /AG_>/)
  assert.doesNotMatch(foreign.message, /sk-private|API key|API 密钥/)
})

test('only the exact bridge quota code on a matching AG refusal can override AUTH', async () => {
  const failure = await refusal({ code: 'INSUFFICIENT_BALANCE' })
  const body = { type: 'gateway_error', message: issues.quota }
  const render = (fields: object) => '403: ' + JSON.stringify({ ...body, ...fields })
  for (const message of [
    render({}),
    render({ message: 'insufficient_quota' }),
    render({ code: 'usage_limit_reached' }),
    render({ code: 'insufficient_quota_extra' }),
    render({ code: ['insufficient_quota'] }),
    render({ code: 'insufficient_quota', type: 'upstream_error' }),
    render({ code: 'insufficient_quota', extra: 'private diagnostic' }),
    failure.message.slice(0, -1)
  ]) {
    const saved = await project({ ...failure, message })
    assert.equal(saved.code, 'AG_ACCESS')
    assert.doesNotMatch(saved.message, /private diagnostic/)
  }
  for (const status of [undefined, 200, 401, 402, 429])
    assert.equal((await project({ ...failure, status })).code, 'AG_ACCESS')
  const unauthorized = { ...failure, status: 401, message: failure.message.replace(/^403:/, '401:') }
  assert.equal((await project(unauthorized)).code, 'AG_ACCESS')
  assert.deepEqual(await project(failure, 'other'), failure)
  assert.equal((await project({ ...failure, code: 'SERVER' })).code, 'SERVER')
  assert.equal((await project(failure, 'ag-9', [], 'aborted')).code, 'AUTH')
  for (const type of ['text-delta', 'reasoning-delta', 'tool-call-delta']) {
    assert.equal((await project(failure, 'ag-9', [{ type }])).code, 'AG_ACCESS')
    // A lookalike in an accepted stream has no matching HTTP failure.
    const inBand = { ...failure, status: undefined }
    assert.deepEqual(await project(inBand, 'ag-9', [{ type }]), {
      ...inBand,
      code: 'AG_ACCESS',
      message: issues.partial
    })
  }
})
