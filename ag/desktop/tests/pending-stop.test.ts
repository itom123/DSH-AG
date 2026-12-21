import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { tr } from '../src/i18n.ts'

// Run the actual Pending handlers and bounded dispatch with manual renders.
// The session, connection and request projection are in-memory ports.
const source = new URL('../src/native/recovery.jsx', import.meta.url)
const recovery = '../src/native/recovery.mjs'
const imports: Record<string, unknown> = {
  '../i18n.ts': { tr },
  './recovery.mjs': await import(recovery),
  './admission.mjs': { realmAdmissions: () => ({}) }
}
const code = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: 'recovery.jsx',
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    jsxFactory: 'h',
    jsxFragmentFactory: 'React.Fragment'
  }
}).outputText
const controls = runInNewContext(
  code + '\nexports.recoveryControls',
  {
    exports: {},
    require: (name: string) => imports[name] ?? {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {}
  },
  { timeout: 1000 }
)

function reply() {
  let resolve!: (value: { ok: boolean }) => void
  let reject!: (error: Error) => void
  const promise = new Promise<{ ok: boolean }>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const question = () => ({ kind: 'question' })
const normal = [tr('回答'), tr('停止')]
const failed = [tr('重新连接'), tr('回答'), tr('停止未确认')]

function fixture() {
  const id = 'chat'
  const calls: ReturnType<typeof reply>[] = []
  const live = { running: true, connected: 'connected', reconnects: 0 }
  const port = (getSnapshot: () => unknown) => ({ getSnapshot, subscribe: () => () => {} })
  const binding = {
    session: {
      ...port(() => live),
      cancel(...args: unknown[]) {
        assert.equal(args.length, 0)
        const ack = reply()
        calls.push(ack)
        return ack.promise
      }
    }
  }
  const pending = new Map<string, object>([[id, question()]])
  const scope = {
    uiSession: { pendingInteractions: port(() => pending) },
    sessions: { binding: (key: string) => (key === id ? binding : undefined) },
    get: () => ({ state: port(() => live.connected), reconnect: () => live.reconnects++ })
  }
  let cursor = 0
  let updates = 0
  const slots: any[] = []
  function effect(fn: () => unknown, deps: unknown[]) {
    const at = cursor++
    const prior = slots[at]
    if (!prior || deps.some((v, i) => v !== prior.deps[i])) {
      prior?.dispose?.()
      slots[at] = { deps, dispose: fn() }
    }
  }
  const { Pending } = controls(
    {
      Fragment: 'fragment',
      createElement: (type: unknown, props: object, ...children: unknown[]) => ({ type, props, children }),
      useEffect: effect,
      useLayoutEffect: effect,
      useRef: (current: unknown) => (slots[cursor++] ??= { current }),
      useCallback: (fn: unknown) => fn,
      useSyncExternalStore(subscribe: (fn: () => void) => () => void, read: () => unknown) {
        effect(() => subscribe(() => updates++), [subscribe])
        return read()
      }
    },
    scope
  )
  function render(graph = false) {
    cursor = 0
    const node = Pending({ id, graph })
    const buttons = node?.children.filter((b: any) => b?.type === 'button') ?? []
    const labels = buttons.map((b: any) => b.children.at(-1))
    const stop = buttons.find((b: any) => b.props['aria-label'] === tr('停止当前回合'))?.props
    return { labels, stop, first: buttons[0]?.props }
  }
  function unmount() {
    for (const slot of slots.splice(0)) slot?.dispose?.()
  }
  function show(q?: object) {
    if (q) pending.set(id, q)
    else pending.delete(id)
  }
  return { render, unmount, calls, live, binding, updates: () => updates, show }
}

for (const outcome of ['success', 'refusal', 'rejection']) {
  test(`late Stop ${outcome} cannot release or label the replacement's in-flight Stop`, async () => {
    const f = fixture()
    const old = f.render().stop.onClick
    const first = old()
    await old()
    assert.equal(f.calls.length, 1)
    f.show(question()) // same session and kind, no intervening idle render
    const next = f.render()
    assert.deepEqual(next.labels, normal)
    assert.equal(next.stop.disabled, false)
    const second = next.stop.onClick()
    await next.stop.onClick()
    await old()
    assert.equal(f.calls.length, 2)
    if (outcome === 'rejection') f.calls[0].reject(Error('dropped'))
    else f.calls[0].resolve({ ok: outcome === 'success' })
    await first
    assert.deepEqual(f.render().labels, normal)
    assert.equal(f.render().stop.disabled, true)
    await next.stop.onClick()
    await f.render().stop.onClick()
    assert.equal(f.calls.length, 2)
    f.calls[1].resolve({ ok: false })
    await second
    assert.deepEqual(f.render().labels, failed)
    assert.equal(f.render().stop.disabled, false)
    f.render().first.onClick()
    assert.equal(f.live.reconnects, 1)
    f.unmount()
  })
}

test('a new failure survives old success across a gap and a third request starts clean', async () => {
  const f = fixture()
  const first = f.render().stop.onClick()
  await Promise.resolve()
  f.live.running = false
  f.show()
  assert.deepEqual(f.render().labels, [])
  f.live.running = true
  f.show(question())
  const second = f.render().stop.onClick()
  await Promise.resolve()
  f.calls[1].reject(Error('lost'))
  await second
  f.calls[0].resolve({ ok: true })
  await first
  assert.deepEqual(f.render().labels, failed)
  const again = f.render().stop.onClick()
  await Promise.resolve()
  assert.deepEqual(f.render().labels, normal)
  f.show({ kind: 'approval' })
  assert.equal(f.render().stop.disabled, false)
  f.calls[2].reject(Error('lost'))
  await again
  assert.deepEqual(f.render().labels, [tr('停止')])
  assert.equal(f.calls.length, 3)
  f.unmount()
})

test('returning to the same projected question keeps one Stop, even after unmount', async () => {
  const f = fixture()
  const ask = question()
  f.show(ask)
  const old = f.render().stop.onClick
  const operation = old()
  await Promise.resolve()
  f.show(question())
  assert.equal(f.render().stop.disabled, false)
  f.unmount()
  f.show(ask)
  const back = f.render().stop
  assert.equal(back.disabled, true)
  await back.onClick()
  const before = f.updates()
  f.calls[0].resolve({ ok: true })
  await operation
  assert.equal(f.updates(), before + 1)
  assert.equal(f.render().stop.disabled, false)
  await old()
  assert.equal(f.calls.length, 1)
  f.unmount()
})

test('a dropped reply while unmounted leaves a replacement untouched', async () => {
  const f = fixture()
  const operation = f.render().stop.onClick()
  await Promise.resolve()
  f.unmount()
  f.show(question())
  const before = f.updates()
  f.calls[0].reject(Error('lost'))
  await operation
  assert.equal(f.updates(), before)
  assert.deepEqual(f.render().labels, normal)
  assert.equal(f.render().stop.disabled, false)
  f.unmount()
})

test('replacing the session instance keeps the new cancel even for the same request object', async () => {
  const f = fixture()
  const old = f.render().stop.onClick()
  await Promise.resolve()
  f.binding.session = { ...f.binding.session }
  const next = f.render().stop
  assert.equal(next.disabled, false)
  const current = next.onClick()
  await Promise.resolve()
  f.calls[0].reject(Error('lost'))
  await old
  assert.equal(f.render().stop.disabled, true)
  assert.deepEqual(f.render().labels, normal)
  f.calls[1].resolve({ ok: true })
  await current
  assert.equal(f.render().stop.disabled, false)
  assert.equal(f.calls.length, 2)
  f.unmount()
})

test('stale projection, stopped session, swapped session and hidden controls cannot dispatch', async () => {
  const f = fixture()
  const stale = f.render().stop.onClick
  f.show(question())
  await stale()
  const queued = f.render().stop.onClick()
  f.show(question()) // bounded has yet to enter its dispatch microtask
  await queued
  const rebound = f.render().stop.onClick
  f.binding.session = { ...f.binding.session }
  await rebound()
  const idle = f.render().stop.onClick
  f.live.running = false
  await idle()
  assert.deepEqual(f.render().labels, [])
  f.live.running = true
  f.live.connected = 'disconnected'
  const hidden = f.render().stop.onClick
  assert.deepEqual(f.render(true).labels, [tr('重新连接'), tr('回答')])
  await hidden()
  f.show({ ...question(), review: true })
  assert.deepEqual(f.render().labels, [])
  assert.equal(f.calls.length, 0)
  f.unmount()
})
