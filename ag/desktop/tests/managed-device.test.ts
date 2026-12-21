import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { errorLabel, translate } from '../src/ui/managed/copy.ts'
import { deviceView, type DeviceStatus, type Phase, type QuotaSnapshot } from '../src/ui/managed/view.ts'
import { mount } from './managed-device/host.ts'

const now = Date.UTC(2026, 11, 14, 9)
const binding = {
  employeeId: 'fixture-employee-a',
  deviceId: 'fixture-windows-desktop',
  groupId: 3,
  epoch: 1
}
const installed = {
  employee: { id: binding.employeeId, name: 'River 林' },
  device: { id: binding.deviceId, alias: 'Studio 2' },
  group: { id: binding.groupId }
}
function status(phase: Phase, patch: Partial<DeviceStatus> = {}): DeviceStatus {
  const empty = [
    'starting',
    'unavailable',
    'unpaired',
    'pairing',
    'revoked',
    'reauthorize_required',
    'disconnect_pending'
  ].includes(phase)
  return {
    phase,
    ...(empty ? { employee: null, device: null, group: null } : installed),
    pinSet: !empty && phase !== 'pin_setup',
    pinLocked: phase === 'reset_approved',
    request:
      phase === 'pairing' || phase === 'reset_pending' || phase === 'reset_approved'
        ? {
            kind: phase === 'pairing' ? 'pairing' : 'pin_reset',
            matchingCode: '08B-21',
            expiresAt: new Date(now + 65_000).toISOString(),
            approved: phase === 'reset_approved'
          }
        : null,
    retirement: null,
    revocation: phase === 'disconnect_pending' ? 'pending' : 'none',
    lastError: null,
    ...patch
  }
}
const active = status('active')
const quota: QuotaSnapshot = {
  current: binding,
  fetchedAt: now,
  value: {
    kind: 'limited',
    binding,
    employeeId: binding.employeeId,
    currency: 'USD',
    used: 3.5,
    limit: 20,
    remaining: 16.5,
    windows: []
  }
}
const snapshot = (value: Partial<QuotaSnapshot['value']>): QuotaSnapshot => ({
  ...quota,
  value: { ...quota.value, ...value }
})
const windowLimit = { span: 1, unit: 'day', used: 3.5, limit: 10, remaining: 6.5 } as const
const windows = snapshot({ kind: 'window_only', limit: null, remaining: null, windows: [windowLimit] })
const unlimited = snapshot({ kind: 'unlimited', limit: null, remaining: null })
const noEntry = [
  'starting',
  'unavailable',
  'pairing',
  'reset_pending',
  'offline',
  'paused',
  'active',
  'disconnect_pending'
] as const

test('all 15 phases in both languages, one installation, no cross-phase identity or quota', async () => {
  const entries = {
    unpaired: 'startPairing',
    revoked: 'startPairing',
    reauthorize_required: 'startPairing',
    pin_setup: 'setInitialPin',
    signed_out: 'signIn',
    locked: 'signIn',
    reset_approved: 'setResetPin'
  }
  for (const locale of ['en', 'zh'] as const) {
    const ui = mount({ status: active, locale, now, quota })
    for (const phase of [...noEntry, ...(Object.keys(entries) as (keyof typeof entries)[])]) {
      const s = status(phase)
      await ui.update({ status: s })
      const view = deviceView(s, locale, now, quota)
      assert.equal(view.step, phase)
      assert.equal(view.entry, Object.hasOwn(entries, phase) ? entries[phase as keyof typeof entries] : null)
      assert.equal(
        ui.fields.length,
        !view.entry ? 0 : ['pin_setup', 'reset_approved'].includes(phase) ? 2 : 1
      )
      assert.equal(ui.text.includes('River 林'), phase === 'active')
      assert.equal(ui.text.includes('$16.50'), phase === 'active')
      assert.equal(ui.text.includes('08B-21'), !!s.request)
      assert.ok(ui.text.includes(translate(locale)(phase)))
      assert.equal(ui.all('select').length, 0)
      assert.doesNotMatch(
        ui.dom,
        /fixture-employee|fixture-windows|https?:|[a-z]+@|subscription|balance|billing|余额|订阅/i
      )
    }
    assert.deepEqual(ui.events, [])
    ui.unmount()
  }
})

test('mismatched enrolment, request or approval cannot expose a PIN entry, pairing or quota', () => {
  const reset = status('reset_approved')
  for (const s of [
    status('unpaired', installed),
    status('revoked', installed),
    status('signed_out', { device: null }),
    status('locked', { pinSet: false }),
    status('pin_setup', { pinSet: true }),
    status('active', { pinLocked: true }),
    status('active', { revocation: 'pending' }),
    status('active', { request: reset.request }),
    status('reset_approved', { request: null }),
    status('reset_approved', { request: status('pairing').request }),
    status('reset_approved', { request: status('reset_pending').request }),
    ...['', 'not a code', 'http://test.invalid', 'x'.repeat(21)].map(matchingCode =>
      status('reset_approved', { request: { ...reset.request!, matchingCode } })
    )
  ]) {
    const v = deviceView(s, 'en', now, quota)
    assert.equal(v.entry, null)
    assert.equal(v.quota, null)
    assert.equal(v.identity, '')
  }
  assert.equal(deviceView(reset, 'en', NaN).entry, null)
  assert.equal(deviceView(reset, 'en', now - 301_000).entry, null)
})

test('company invitation accepts only the invitation namespace and never emits the value', async () => {
  const invite = 'hgi1.' + 'a'.repeat(43)
  let accepted = false
  const ui = mount({
    status: status('unpaired'),
    locale: 'en',
    now,
    submitSecret(op, value) {
      accepted = op === 'startPairing' && value === invite && !ui.fields[0].value
    }
  })
  for (const value of ['00001234', 'hgp1.' + 'a'.repeat(43), invite + 'b', invite.slice(1)]) {
    ui.fields[0].value = value
    await ui.submit()
    assert.equal(accepted, false)
    assert.equal(ui.fields[0].value, '')
    assert.match(ui.text, /full invitation/)
  }
  ui.fields[0].value = ' ' + invite + ' '
  await ui.submit()
  assert.ok(accepted)
  assert.deepEqual(ui.events, [])
  assert.ok(!ui.dom.includes(invite))
  await ui.update({ status: status('pairing') })
  assert.match(ui.text, /1:05/)
  await ui.escape()
  assert.deepEqual(ui.events, ['cancelPairing'])
  ui.unmount()
})

test('initial setup, unlock, sign-in and approved reset have distinct masked, single-use entry', async () => {
  for (const phase of ['pin_setup', 'locked', 'signed_out', 'reset_approved'] as const) {
    let accepted = false
    const pin = '00001234'
    const ui = mount({
      status: status(phase),
      locale: 'en',
      now,
      submitSecret(op, value) {
        const expected =
          phase === 'pin_setup' ? 'setInitialPin' : phase === 'reset_approved' ? 'setResetPin' : 'signIn'
        accepted = op === expected && value === pin && ui.fields.every(f => !f.value)
      }
    })
    for (const f of ui.fields) {
      assert.equal(f.props.autocomplete, 'off')
      assert.equal(f.props.inputmode, 'numeric')
      assert.ok(!('name' in f.props || 'value' in f.props || 'maxlength' in f.props))
    }
    for (const bad of ['1234567', '123456789', '１２３４５６７８', ' 12345678', '٠١٢٣٤٥٦٧', '1234567e']) {
      ui.fields[0].value = bad
      await ui.submit()
      assert.equal(accepted, false)
      assert.equal(ui.fields[0].value, '')
      assert.ok(ui.doc.activeElement === ui.fields[0])
    }
    if (ui.fields.length === 2) {
      ui.fields[0].value = pin
      ui.fields[1].value = '12345678'
      await ui.submit()
      assert.ok(!accepted && ui.fields.every(f => !f.value))
      assert.match(ui.text, /don’t match/)
    }
    for (const f of ui.fields) f.value = pin
    await ui.submit()
    assert.ok(accepted)
    assert.ok(!ui.dom.includes(pin))
    assert.deepEqual(ui.events, [])
    ui.unmount()
  }
})

test('reset requires an explicit request and approval, retains focus across ticks and clears at expiry', async () => {
  const ui = mount({ status: status('locked', { pinLocked: true }), locale: 'en', now })
  assert.equal(ui.fields.length, 0)
  ui.button('Request PIN Reset').fire('onClick')
  await ui.tick()
  assert.deepEqual(ui.events, [])
  assert.ok(ui.doc.activeElement === ui.button('Cancel'))
  ui.button('Request PIN Reset').fire('onClick')
  await ui.tick()
  assert.deepEqual(ui.events, ['requestPinReset'])
  await ui.update({ status: status('reset_pending') })
  assert.equal(ui.fields.length, 0)
  ui.button('Cancel Reset').focus()
  await ui.update({ status: status('reset_approved') })
  const [first, second] = ui.fields
  assert.ok(ui.doc.activeElement === first)
  second.focus()
  second.value = '1234'
  await ui.update({ status: status('reset_approved'), locale: 'zh', now: now + 64_999 })
  assert.ok(ui.doc.activeElement === second)
  assert.equal(second.value, '1234')
  assert.match(ui.text, /0:01/)
  await ui.update({ now: now + 65_000 })
  assert.equal(ui.fields.length, 0)
  assert.equal(second.value, '')
  assert.ok(!ui.text.includes('08B-21'))
  assert.match(ui.text, /已过期/)
  await ui.escape()
  assert.deepEqual(ui.events, ['requestPinReset', 'cancelPinReset'])
  ui.unmount()
})

test('an in-flight sign-in can be cancelled, never duplicated or revived by a late failure', async () => {
  let reject!: () => void
  const pending = new Promise<void>((_, fail) => {
    reject = () => fail(new Error('synthetic private failure'))
  })
  let calls = 0
  const ui = mount({
    status: status('signed_out'),
    locale: 'en',
    now,
    submitSecret() {
      calls++
      return pending
    }
  })
  ui.fields[0].value = '00001234'
  await ui.submit()
  await ui.submit()
  assert.equal(calls, 1)
  await ui.update({ busy: 'signIn' })
  await ui.escape()
  assert.deepEqual(ui.events, ['cancelSignIn'])
  await ui.update({ busy: null, status: status('locked', { retirement: { kind: 'lock' } }) })
  reject()
  await ui.tick()
  assert.equal(ui.fields.length, 0)
  assert.doesNotMatch(ui.dom, /private failure/)
  await ui.update({ now: now + 999_999 })
  assert.equal(ui.fields.length, 0)
  ui.button('Retry Confirmation').fire('onClick')
  assert.deepEqual(ui.events, ['cancelSignIn', 'flushRetirement'])
  await ui.update({ status: status('signed_out', { retirement: { kind: 'signout' } }) })
  assert.equal(ui.fields.length, 0)
  await ui.update({ status: status('signed_out') })
  assert.equal(ui.fields.length, 1)
  ui.unmount()
})

test('secret fields clear on identity replacement, confirmation, rejected input port, Escape and unmount', async () => {
  const ui = mount({
    status: status('signed_out'),
    locale: 'en',
    now,
    submitSecret() {
      throw Error('synthetic private error')
    }
  })
  const old = ui.fields[0]
  old.value = '00001234'
  await ui.update({ status: status('signed_out', { device: { id: 'replacement', alias: '' } }) })
  assert.equal(old.value, '')
  assert.ok(old !== ui.fields[0])
  const next = ui.fields[0]
  next.value = '00001234'
  await ui.submit()
  assert.equal(next.value, '')
  assert.doesNotMatch(ui.dom, /synthetic private error/)
  next.value = '123'
  ui.all('form')[0].fire('onKeydown', 'Escape')
  assert.equal(next.value, '')
  next.value = '123'
  ui.button('Disconnect Device').fire('onClick')
  await ui.tick()
  assert.equal(next.value, '')
  await ui.escape()
  const final = ui.fields[0]
  final.value = '123'
  ui.unmount()
  assert.equal(final.value, '')
})

test('local controls are distinct, disconnect is reversible until confirmed and acknowledgement remains separate', async () => {
  const ui = mount({ status: active, locale: 'en', now, lockOnSleep: false })
  ui.all('input')[0].fire('onChange')
  ui.button('Lock').fire('onClick')
  ui.button('Sign Out').fire('onClick')
  ui.button('Refresh Quota').fire('onClick')
  ui.button('Disconnect Device').fire('onClick')
  await ui.tick()
  assert.match(ui.text, /other devices stay paired/)
  await ui.escape()
  assert.ok(ui.doc.activeElement === ui.button('Disconnect Device'))
  assert.deepEqual(ui.events, [true, 'lock', 'signOut', 'refreshQuota'])
  ui.button('Disconnect Device').fire('onClick')
  await ui.tick()
  ui.button('Disconnect Device').fire('onClick')
  await ui.tick()
  assert.equal(ui.events.at(-1), 'disconnect')
  await ui.update({ status: status('disconnect_pending') })
  assert.doesNotMatch(ui.text, /Device disconnected/)
  assert.equal(ui.fields.length, 0)
  await ui.update({ status: status('unpaired', { revocation: 'unconfirmed' }) })
  assert.match(ui.text, /not confirmed/)
  await ui.update({ status: status('unpaired', { revocation: 'confirmed' }) })
  assert.match(ui.text, /Device disconnected/)
  ui.unmount()
})

test('one quota, explicit Unlimited, window-only, exhausted and sub-cent amounts in both languages', async () => {
  const ui = mount({ status: active, locale: 'en', now, quota })
  assert.match(ui.text, /\$3\.50 \/ \$20\.00 · Left \$16\.50/)
  await ui.update({ quota: windows })
  assert.match(ui.text, /1d/)
  assert.match(ui.text, /Left \$6\.50/)
  assert.doesNotMatch(ui.text, /Unlimited/)
  await ui.update({ quota: unlimited })
  assert.match(ui.text, /Unlimited/)
  await ui.update({ locale: 'zh' })
  assert.match(ui.text, /不限额/)
  await ui.update({ quota: windows })
  assert.match(ui.text, /1天/)
  assert.doesNotMatch(ui.text, /不限额/)
  await ui.update({ quota: snapshot({ used: 20, remaining: 0, windows: [windowLimit] }) })
  assert.match(ui.text, /达到额度上限/)
  assert.match(ui.text, /剩余 \$0\.00/)
  await ui.update({ quota: snapshot({ used: 0.001, remaining: 19.999 }) })
  assert.match(ui.text, /<\$0\.01/)
  ui.unmount()
})

test('failed, malformed, old, future or differently bound observations show no figures', () => {
  const invalid = [
    null,
    { ...quota, current: null },
    { ...quota, fetchedAt: now + 1 },
    { ...quota, fetchedAt: now - 180001 },
    ...[{ epoch: 2 }, { employeeId: 'other' }, { groupId: 2 }, { deviceId: 'other' }].map(change =>
      snapshot({ binding: { ...binding, ...change } })
    ),
    snapshot({ employeeId: 'other' }),
    snapshot({ remaining: 5 }),
    snapshot({ used: NaN }),
    snapshot({ kind: 'unlimited' }),
    snapshot({ kind: 'window_only', limit: null, remaining: null }),
    snapshot({ windows: [windowLimit, windowLimit] }),
    snapshot({ windows: [{ ...windowLimit, span: 0 }] }),
    {
      ...quota,
      current: { ...binding, deviceId: 'other' },
      value: { ...quota.value, binding: { ...binding, deviceId: 'other' } }
    }
  ]
  for (const q of invalid) {
    const view = deviceView(active, 'en', now, q)
    assert.deepEqual(view.quota?.rows, [])
    assert.doesNotMatch(JSON.stringify(view), /\$|Unlimited/)
  }
})

test('only local error copy and allowlisted fields survive the frozen privacy sentinels', async () => {
  const errors = [
    'INVALID_REQUEST',
    'NOT_AVAILABLE',
    'OWNER_DENIED',
    'PAIRING_PENDING',
    'PAIRING_DENIED',
    'REQUEST_EXPIRED',
    'REQUEST_USED',
    'REVISION_CONFLICT',
    'DEVICE_REVOKED',
    'EMPLOYEE_PAUSED',
    'REAUTHORIZE_REQUIRED',
    'PIN_REQUIRED',
    'PIN_INVALID',
    'PIN_LOCKED',
    'PROOF_INVALID',
    'SESSION_EXPIRED',
    'LIMIT_REACHED',
    'ACCESS_UNAVAILABLE',
    'MODEL_UNAVAILABLE'
  ].map(s => 'MANAGED_' + s)
  const privateFields = {
    owner_balance: 'PRIVATE_OWNER_BALANCE_9137.42',
    owner_subscriptions: 'PRIVATE_OWNER_SUBSCRIPTION_7281',
    other_employee_usage: 'PRIVATE_OTHER_EMPLOYEE_6254.91',
    raw_service_error: 'PRIVATE_OWNER_FUNDING_ERROR_5043.22',
    owner_raw_key: 'PRIVATE_RAW_KEY_SENTINEL_NOT_A_CREDENTIAL'
  }
  const dirty = {
    ...active,
    ...privateFields,
    employee: { ...installed.employee, name: privateFields.owner_balance },
    device: { ...installed.device, alias: 'https://test.invalid' }
  }
  const contaminated = { ...quota, value: { ...quota.value, ...privateFields } }
  for (const locale of ['zh', 'en'] as const) {
    const ui = mount({ status: dirty, locale, now, quota: contaminated, ...privateFields })
    for (const code of [
      ...errors,
      ...Object.values(privateFields),
      '__proto__',
      'constructor',
      'https://test.invalid'
    ]) {
      const s = { ...dirty, lastError: code }
      await ui.update({ status: s })
      assert.ok(errorLabel(code))
      assert.doesNotMatch(
        ui.dom + JSON.stringify(deviceView(s, locale, now, contaminated)),
        /PRIVATE_|MANAGED_|9137|7281|6254|5043|test\.invalid|owner_|constructor|__proto__/i
      )
    }
    for (const phase of ['unpaired', 'revoked', 'reset_pending', 'locked', 'paused', 'offline'] as const) {
      await ui.update({
        status: { ...status(phase), ...privateFields, lastError: privateFields.raw_service_error }
      })
      assert.doesNotMatch(ui.dom, /PRIVATE_|5043|owner_|\$/i)
    }
    ui.unmount()
  }
})

test('scoped allowance shows configured zeroes, resets and time, hides on lock or stale receipt', async () => {
  const allowance = {
    keyMode: 'dedicated',
    currency: 'USD',
    used: 2,
    remaining: 0,
    limit: 2,
    issuedAtMs: now - 31 * 86400000,
    observedAtMs: now,
    expiresAtMs: now + 129600000,
    windows: [{ name: '7d', used: 2, limit: 2, remaining: 0, resetsAtMs: now + 123456 }]
  } satisfies NonNullable<Parameters<typeof deviceView>[4]>
  const ui = mount({ status: active, locale: 'en', now, quota, allowance })
  assert.match(ui.text, /Left \$0\.00/)
  assert.match(ui.text, /7 days · Resets/)
  assert.match(ui.text, /Expires/)
  assert.match(ui.text, /over 30 days/)
  assert.doesNotMatch(ui.text, /16\.50|Unlimited/)
  await ui.update({ locale: 'zh' })
  assert.match(ui.text, /7 天 · 重置时间/)
  await ui.update({ now: now + 180000 })
  assert.doesNotMatch(ui.text, /\$|30 天/)
  await ui.update({
    now,
    allowance: { keyMode: 'legacy', currency: 'USD', used: 0, windows: [], observedAtMs: now }
  })
  assert.match(ui.text, /已用 \$0\.00/)
  assert.doesNotMatch(ui.text, /剩余|到期时间|重置时间|30 天|不限额/)
  await ui.update({ status: status('locked') })
  assert.doesNotMatch(ui.text, /\$|已用/)
  ui.unmount()
})

test('approved replacement invitation uses the existing input channel without disconnecting', async () => {
  assert.equal(errorLabel('MANAGED_DEVICE_KEY_UPGRADE_REQUIRED'), 'keyUpgrade')
  for (const phase of ['signed_out', 'locked'] as const) {
    const sent: string[] = []
    const ui = mount({
      status: status(phase),
      canReplace: true,
      locale: 'en',
      now,
      submitSecret(op) {
        sent.push(op)
      }
    })
    const label = 'Use a replacement invitation'
    ui.button(label).fire('onClick')
    await ui.update({})
    assert.match(ui.text, /existing pairing stays/)
    assert.doesNotMatch(ui.text, /Disconnect/)
    await ui.escape()
    assert.deepEqual(sent, [])
    ui.button(label).fire('onClick')
    await ui.update({})
    ui.fields[0].value = 'hgi1.' + 'x'.repeat(43)
    await ui.submit()
    assert.deepEqual(sent, ['startPairing'])
    assert.deepEqual(ui.events, [])
    await ui.update({ canReplace: false })
    assert.doesNotMatch(ui.text, /replacement invitation/)
    ui.unmount()
  }
})

test('isolated, responsive AG styles and native inputs without storage, logging or direct transport', () => {
  const load = (file: string) => readFileSync(new URL('../src/ui/managed/' + file, import.meta.url), 'utf8')
  const css = load('device.css')
  assert.match(css, /container: managed \/ inline-size/)
  assert.match(css, /@container managed \(max-width: 29\.375rem\)/)
  assert.match(css, /prefers-reduced-motion: reduce/)
  assert.match(css, /:focus-visible/)
  assert.match(css, /var\(--ag-ink\)/)
  assert.match(css, /var\(--ag-paper\)/)
  assert.doesNotMatch(css, /url\(|#[a-f\d]{3,6}\b/i)
  for (const file of ['ManagedDevice.vue', 'ManagedEntry.vue', 'view.ts', 'copy.ts']) {
    assert.doesNotMatch(
      load(file),
      /localStorage|sessionStorage|indexedDB|console\.|fetch\(|window\.|document\.|v-html|v-model=|ipcRenderer|from ['"]electron/
    )
  }
})
