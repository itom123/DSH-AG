import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { workspaceAccessGuard } from '../runtime/native-safeguards/workspace.mjs'
import { apply } from '../runtime/native-safeguards/index.mjs'
import { requireNativeRuntimeAdmission } from '../runtime/native-safeguards/admission.mjs'
import { requestCancellation } from '../src/native/cancellation-boundary.mjs'

// Future supervised synthetic suite only. No product runtime or stock code is
// imported. Filesystem cases require newly assigned isolated temporary scratch.
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-native-boundary-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = join(root, 'store'), work = join(root, 'work'), sibling = join(root, 'store-copy')
  for (const path of [store, work, sibling, join(store, 'private')]) await mkdir(path)
  return { root, store, work, sibling, signal: new AbortController().signal }
}
function listener(f, { current = f.work, host, roots = [f.store] } = {}) {
  let handler, calls = 0
  const agent = { session: {} }
  const services = new Map()
  apply({
    get: key => services.get(key),
    provide: (key, value) => services.set(key, value),
    workingDirectory: { get: () => current, host: () => host },
    on: (event, fn) => {
      assert.ok(['working-directory/access', 'agent/pre-step', 'dispose'].includes(event))
      if (event === 'working-directory/access') handler = fn
    }
  }, { protectedRoots: roots })
  return {
    call: (path = null, selected) => handler({ agent, path, signal: f.signal, host: selected }, () => { calls++; return f.work }),
    calls: () => calls
  }
}

test('native-boundary: equal descendant and ancestor stores are refused while lexical sibling is allowed', async t => {
  const f = await fixture(t), guard = workspaceAccessGuard([f.store])
  for (const path of [f.store, join(f.store, 'private'), f.root])
    await assert.rejects(guard(path, f.signal), { code: 'AG_WORKSPACE_HELD' })
  assert.equal(await guard(f.sibling, f.signal), f.sibling)
})
test('native-boundary: missing target and missing policy root remain closed without creation', async t => {
  const f = await fixture(t)
  await assert.rejects(workspaceAccessGuard([f.store])(join(f.root, 'absent'), f.signal))
  await assert.rejects(workspaceAccessGuard([join(f.root, 'absent')])(f.work, f.signal))
})
test('native-boundary: empty policy relative network drive root and traversal inputs are refused', async t => {
  const f = await fixture(t)
  assert.throws(() => workspaceAccessGuard([]), { code: 'AG_WORKSPACE_HELD' })
  const guard = workspaceAccessGuard([f.store])
  for (const path of ['relative', '//server/share', parse(f.root).root, f.work + '/../work'])
    await assert.rejects(guard(path, f.signal), { code: 'AG_WORKSPACE_HELD' })
})
test('native-boundary: public access listener delegates once only for allowed local access', async t => {
  const f = await fixture(t), port = listener(f)
  assert.equal(await port.call(), f.work)
  assert.equal(port.calls(), 1)
  await assert.rejects(port.call(f.store), { code: 'AG_WORKSPACE_HELD' })
  assert.equal(port.calls(), 1)
})
test('native-boundary: ensure fallback and selected or existing remote hosts never reach continuation', async t => {
  const f = await fixture(t)
  const missing = listener(f, { current: join(f.root, 'missing') })
  await assert.rejects(missing.call())
  assert.equal(missing.calls(), 0)
  const selected = listener(f), existing = listener(f, { host: { id: 'remote', cwd: '/work' } })
  await assert.rejects(selected.call(f.work, { id: 'remote', cwd: '/work' }), { code: 'AG_WORKSPACE_HELD' })
  await assert.rejects(existing.call(), { code: 'AG_WORKSPACE_HELD' })
  assert.equal(selected.calls() + existing.calls(), 0)
})
test('native-boundary: cancelled access cannot reach the public continuation', async t => {
  const f = await fixture(t), control = new AbortController()
  control.abort(new Error('cancelled fixture'))
  f.signal = control.signal
  const port = listener(f)
  await assert.rejects(port.call(), /cancelled fixture/)
  assert.equal(port.calls(), 0)
})
test('native-boundary: both editions and every historical runtime operation remain held without callbacks', () => {
  for (const edition of ['personal', 'managed'])
    for (const operation of ['sdk-turn', 'native-workbench', 'host-launch', 'worker-turn']) {
      let called = false
      assert.throws(() => requireNativeRuntimeAdmission(operation, { edition, approved: true, run: () => { called = true } }),
        { code: 'AG_NATIVE_BOUNDARY_HELD', operation })
      assert.equal(called, false)
    }
})
test('native-boundary: cancellation reports only requested and preserves unrelated decisions and output', async () => {
  let calls = 0
  const pending = Object.freeze({ approval: 'pending', output: 'completed', recovery: 'undecided' })
  const session = { cancel: async () => { calls++; return { ok: true, value: { accepted: true } } }, pending }
  assert.equal(await requestCancellation(session, () => true, new AbortController().signal), 'requested')
  assert.equal(calls, 1)
  assert.equal(session.pending, pending)
})
test('native-boundary: malformed refused and failed cancellation receipts are unconfirmed with no retry', async () => {
  for (const cancel of [async () => ({ ok: true }), async () => ({ ok: false }), async () => { throw Error('lost') }]) {
    let calls = 0
    const session = { cancel: () => { calls++; return cancel() } }
    assert.equal(await requestCancellation(session, () => true, new AbortController().signal), 'unconfirmed')
    assert.equal(calls, 1)
  }
})
test('native-boundary: stale owner before dispatch sends no cancellation', async () => {
  let calls = 0
  assert.equal(await requestCancellation({ cancel: () => { calls++ } }, () => false, new AbortController().signal), 'unconfirmed')
  assert.equal(calls, 0)
})
test('native-boundary: binding change after dispatch cannot confirm cancellation or replay it', async () => {
  let current = true, calls = 0, resolve
  const receipt = new Promise(done => { resolve = done })
  const task = requestCancellation({ cancel: () => { calls++; return receipt } }, () => current, new AbortController().signal)
  await Promise.resolve()
  current = false
  resolve({ ok: true, value: { accepted: true } })
  assert.equal(await task, 'unconfirmed')
  assert.equal(calls, 1)
})
test('native-boundary: aborted wait stays unconfirmed when a successful cancellation receipt arrives late', async () => {
  let calls = 0, resolve
  const receipt = new Promise(done => { resolve = done }), control = new AbortController()
  const task = requestCancellation({ cancel: () => { calls++; return receipt } }, () => true, control.signal)
  await Promise.resolve()
  control.abort()
  assert.equal(await task, 'unconfirmed')
  resolve({ ok: true, value: { accepted: true } })
  await Promise.resolve()
  assert.equal(calls, 1)
})
