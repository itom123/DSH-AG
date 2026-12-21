import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readQuota, readCatalogue } from '../../src/main/managed/index.ts'
import { device, world, enrolAndSignIn, assertNoLeaks, PIN } from './sim/composed-rig.ts'

test('strict quota and catalogue checks apply to original response bytes, before projection', async t => {
  const w = world()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, w.server.addEmployee())
  const c = desk.controller
  assert.equal((await readQuota(c)).ok, true)
  assert.equal((await readCatalogue(c)).ok, true)
  const routed = globalThis.fetch
  t.after(() => {
    globalThis.fetch = routed
    c.dispose()
  })
  const secret = 'PRIVATE_SYNTHETIC_RAW_DIAGNOSTIC'
  for (const [op, field] of [
    ['quota', '"us\\u0065d":900,'],
    ['quota', '"unexpected":"' + secret + '",'],
    ['models', '"chat_models":[],'],
    ['models', '"extra":null,']
  ] as const) {
    globalThis.fetch = async (input, init) => {
      const response = await routed(input, init)
      if (!String(input).endsWith('/device/' + op)) return response
      return new Response((await response.text()).replace('{', '{' + field), { headers: response.headers })
    }
    const result = desk.keep(await (op === 'quota' ? readQuota(c) : readCatalogue(c)))
    assert.equal(result.ok, false, op)
  }
  assertNoLeaks(w, [desk], [PIN, secret])
})

test('duplicate or conflicting error codes never trigger a destructive transition', async t => {
  const w = world()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, w.server.addEmployee())
  const routed = globalThis.fetch
  t.after(() => {
    globalThis.fetch = routed
    desk.controller.dispose()
  })
  for (const raw of [
    '{"code":"MANAGED_LIMIT_REACHED","co\\u0064e":"MANAGED_DEVICE_REVOKED"}',
    '{"code":"MANAGED_DEVICE_REVOKED","error":{"code":"MANAGED_PIN_REQUIRED"}}'
  ]) {
    globalThis.fetch = async (input, init) => {
      const response = await routed(input, init)
      if (!String(input).endsWith('/device/quota')) return response
      return new Response(raw, { status: 403, headers: response.headers })
    }
    const before = desk.controller.binding()
    const result = await readQuota(desk.controller)
    assert.equal(result.ok, false)
    assert.equal(desk.phase(), 'offline')
    assert.ok(desk.store.record?.session && desk.store.record.enrolment && !desk.engine.isOpen)
    globalThis.fetch = routed
    await desk.controller.revalidate()
    assert.deepEqual(desk.controller.binding(), before)
  }
})
