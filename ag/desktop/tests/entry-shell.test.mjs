/** Synthetic only. Execute solely in a separately authorized supervised Node job. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readiness, shellIdentity, upstreamCommit, requireRuntimeAdmission, RuntimeHeldError } from '../entry-shell/index.mjs'
import { ownsReadinessRequest } from '../entry-shell/sender.mjs'
import * as theme from '../runtime/ag-entry-theme/client.mjs'

test('entry/readiness cannot enable runtime or offer a fixture model', () => {
  for (const edition of ['personal', 'managed']) {
    const report = readiness(edition)
    assert.equal(report.runtime, 'held')
    assert.equal(report.authenticated, false)
    assert.equal(report.upstreamCommit, upstreamCommit)
    assert.deepEqual(report.models, [])
    assert.throws(() => report.holds.pop(), TypeError)
    assert.throws(() => { report.holds[0].id = 'approved' }, TypeError)
    assert.throws(() => { report.runtime = 'ready' }, TypeError)
  }
})

test('entry/identity separates editions and rejects unrecognized identity', () => {
  const personal = shellIdentity('personal')
  const managed = shellIdentity('managed')
  for (const key of ['id', 'directory', 'partition']) assert.notEqual(personal[key], managed[key])
  assert.notEqual(personal.id, 'org.getag.desktop')
  assert.notEqual(managed.id, 'org.getag.desktop.managed')
  for (const value of [undefined, null, '', 'review', '../personal', 'employee']) {
    assert.throws(() => shellIdentity(value), TypeError)
  }
})

test('entry/admission refuses without invoking caller supplied runtime functions', () => {
  let called = false
  assert.throws(() => requireRuntimeAdmission({ start() { called = true }, approved: true }), error => {
    assert.ok(error instanceof RuntimeHeldError)
    assert.equal(error.code, 'AG_RUNTIME_HELD')
    assert.ok(error.holdIds.includes('workspace-ingress'))
    assert.ok(error.holdIds.includes('recovery-decisions'))
    return true
  })
  assert.equal(called, false)
})

test('entry/readiness sender rejects other frame origin contents and arguments', () => {
  const frame = { url: 'file:///ag-entry/index.html' }
  const contents = { mainFrame: frame, isDestroyed: () => false }
  const window = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents, senderFrame: frame }
  const check = (candidate, count = 0) => ownsReadinessRequest(candidate, window, frame.url, count)
  assert.equal(check(event), true)
  assert.equal(check(event, 1), false)
  assert.equal(check({ ...event, sender: {} }), false)
  assert.equal(check({ ...event, senderFrame: { url: frame.url } }), false)
  assert.equal(check({ ...event, senderFrame: null }), false)
  assert.equal(check({ ...event, senderFrame: undefined }), false)
  assert.equal(ownsReadinessRequest(event, window, 'https://example.invalid/', 0), false)
  assert.equal(ownsReadinessRequest(event, { ...window, isDestroyed: () => true }, frame.url, 0), false)
  assert.equal(ownsReadinessRequest(event, { ...window, webContents: { ...contents, isDestroyed: () => true } }, frame.url, 0), false)
})

test('entry/theme uses scoped public registrations without selecting preferences', () => {
  const registered = new Map()
  const disposers = []
  theme.apply({
    theme: {
      register(value) {
        assert.equal(registered.has(value.id), false)
        registered.set(value.id, value)
        return () => registered.delete(value.id)
      }
    },
    effect(register) { disposers.push(register()) }
  })
  assert.equal(registered.size, 2)
  assert.equal(registered.get('ag-entry-ink').colorScheme, 'dark')
  assert.equal(registered.get('ag-entry-paper').colorScheme, 'light')
  for (const dispose of disposers.reverse()) dispose()
  assert.equal(registered.size, 0)
})

test('entry/theme registration errors remain visible to the owning loader', () => {
  const failure = new Error('duplicate theme')
  assert.throws(() => theme.apply({
    theme: { register() { throw failure } }, effect(register) { register() }
  }), error => error === failure)
})
