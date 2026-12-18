// Real managed desktop and ClientMirror. Only the page, IPC, store and peer are in memory.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test, type TestContext } from 'node:test'
import { ClientMirror, clientStateChannel, type ClientRecord } from '../../src/main/client-state.ts'
import { EmployeeBench } from '../../src/main/managed/bench.ts'
import { ManagedLifecycle } from '../../src/main/managed/controller.ts'
import { ManagedDesktop } from '../../src/main/managed/desktop.ts'
import { admissionKey } from '../../src/native/admission-store.mjs'
import { PIN, assertNoLeaks, device, enrolAndSignIn, settle, world } from './sim/composed-rig.ts'

const key = 'dsh.conversation.abc'
const draft = (text: string) => ({ [key]: JSON.stringify({ draft: text }) })

async function setup(t: TestContext, expectShutdownFailure = false) {
  const w = world()
  const rig = device(w, 'desk')
  rig.controller.dispose()
  const records = new Map<string, ClientRecord>()
  const shown: EmployeeBench[] = []
  const io = {
    close: async () => {},
    beforeSave: async () => {},
    writes: 0
  }
  const app = new ManagedDesktop({
    create: hooks => ({
      wire: rig.wire,
      lifecycle: new ManagedLifecycle({ ...hooks, wire: rig.wire, store: rig.store, clock: w.clock })
    }),
    installation: { os: 'windows', hostname: '', alias: 'Desk', appVersion: '0.8.0' },
    publish: v => rig.statuses.push(v.status),
    choose: async () => '/synthetic',
    hide() {},
    close: () => io.close(),
    show: async (route, binding, folder, model, exit) => {
      const store = {
        clientState: async (id: string) => records.get(id),
        saveClientState: async (id: string, value: ClientRecord) => {
          io.writes++
          await io.beforeSave()
          records.set(id, structuredClone(value))
        }
      } as ConstructorParameters<typeof EmployeeBench>[2]
      const runtime = { node: '', worker: '', scratch: '' }
      shown.push(new EmployeeBench(route, binding, store, runtime, folder, model, exit, () => {}))
    }
  })
  t.after(async () => {
    if (expectShutdownFailure) await assert.rejects(app.dispose(), /Managed shutdown failed/)
    else await app.dispose()
    assertNoLeaks(w, [rig], [PIN])
  })
  const read = () => app.snapshot()
  const act = (op: 'lock' | 'signOut' | 'choose' | 'workspace', model?: string) =>
    app.action(read().generation, op, model)
  const open = async () => {
    await app.refreshViews()
    await act('choose')
    await act('workspace', read().models[0])
    assert.ok(read().workspace)
    return shown.at(-1)!.clientState()
  }
  const login = async () => {
    await app.secret(read().generation, 'signIn', PIN)
    await settle()
    assert.equal(read().status.phase, 'active')
  }
  const desk = { ...rig, controller: app.lifecycle, phase: () => read().status.phase }
  await enrolAndSignIn(w, desk, w.server.addEmployee())
  return { w, rig, io, shown, read, act, open, login, app }
}

for (const op of ['signOut', 'lock'] as const) {
  const change = op === 'lock' ? 'clear' : 'edit'
  test(`${op} collects a final ${change} after gating and drains a retry before remount`, async t => {
    const { io, shown, read, act, open, login } = await setup(t)
    const old = await open()
    const unmounted = await shown[0]!.clientState()
    const ipc = new EventEmitter()
    let ack = 0
    const page = {
      isDestroyed: () => false,
      isCrashed: () => false,
      send(_channel: string, message: { type: string; id: number }) {
        if (message.type === 'collect') ack = message.id
      }
    }
    const mirror = new ClientMirror(old, page, () => true, ipc)
    const event = { sender: page, returnValue: null }
    const report = (entries: Record<string, string>) =>
      ipc.emit(clientStateChannel, event, { type: 'state', entries, ack })
    ipc.emit(clientStateChannel, event, { type: 'seed' })
    assert.deepEqual(event.returnValue, {})
    report(draft('before'))
    await mirror.flush()
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    io.beforeSave = async () => {
      if (io.writes === 2) throw Error('transient failure')
      await held
    }
    io.close = async () => {
      await mirror.collect()
      await mirror.flush()
    }
    try {
      const retiring = act(op)
      assert.equal(old.seed(), null)
      assert.equal(read().workspace, false)
      assert.ok(ack > 0)
      unmounted.watch(() => {})
      unmounted.apply(draft('not the mirror'))
      assert.equal(io.writes, 1)
      const last: Record<string, string> = op === 'lock' ? {} : draft('final')
      report({ ...last, [admissionKey]: 'withhold' })
      await retiring
      await settle()
      assert.equal(ipc.listenerCount(clientStateChannel), 0)
      assert.equal(report(draft('late IPC')), false)
      old.apply(draft('detached'))
      assert.equal(io.writes, 3)
      await login()
      const mounting = open()
      await settle()
      assert.equal(shown.length, 1)
      release()
      const fresh = await mounting
      assert.deepEqual(fresh.seed(), last)
      assert.equal(await fresh.save!(null), 'withheld')
      fresh.apply(draft('new'))
      await fresh.flush()
      old.apply(draft('stale'))
      await old.flush()
      assert.equal(io.writes, 4)
      assert.deepEqual((await shown.at(-1)!.clientState()).seed(), draft('new'))
    } finally {
      release()
      mirror.dispose()
      io.close = async () => {}
    }
  })

  test(`${op} rejects an old writer and failed retry after exact retirement and delayed delivery`, async t => {
    const { w, rig, io, shown, read, act, open, login, app } = await setup(t)
    const old = await open()
    io.beforeSave = async () => {
      throw Error('unavailable')
    }
    old.apply(draft('failed'))
    await settle()
    io.beforeSave = async () => {}
    const kind = op === 'lock' ? 'lock' : 'signout'
    const held = w.net.hold(kind, 'request', 'desk')
    await act(op)
    await w.clock.advance(31_000)
    assert.equal(rig.store.record?.retirement?.kind, kind)
    assert.equal(read().status.phase, op === 'lock' ? 'locked' : 'signed_out')
    const blocked = await app.lifecycle.signIn(PIN)
    assert.ok(!blocked.ok && blocked.code === 'RETIREMENT_PENDING' && blocked.retryAfterMs)
    assert.equal(blocked.retryAfterMs, 59_000) // 30 s timeout + 60 s quiet window, 31 s elapsed
    assert.equal(rig.used['pin-signin'], 1)
    await w.clock.advance(blocked.retryAfterMs - 1)
    assert.equal(rig.used[kind], 1)
    await w.clock.advance(1)
    assert.equal(rig.used[kind], 2)
    assert.equal(rig.store.record?.retirement, undefined)
    await login()
    const id = read().status.device!.id
    const session = w.server.liveSessions(id)[0]!.id
    const fresh = await open()
    fresh.apply(draft('new'))
    await fresh.flush()
    held.release()
    await settle()
    assert.equal(w.server.log.filter(entry => entry.op === kind).at(-1)?.code, 'MANAGED_PROOF_INVALID')
    assert.equal(w.server.liveSessions(id).length, 1)
    assert.equal(w.server.liveSessions(id)[0]!.id, session)
    assert.equal(read().status.phase, 'active')
    assert.equal(old.seed(), null)
    await old.flush()
    assert.equal(io.writes, 2)
    old.apply({})
    await old.flush()
    assert.equal(io.writes, 2)
    assert.deepEqual((await shown.at(-1)!.clientState()).seed(), draft('new'))
  })
}

test('shutdown reports a failed protected-store drain even when the Host closed', async t => {
  const { rig, act, open, app } = await setup(t, true)
  await open()
  rig.store.write = async () => {
    throw Error('synthetic write failure')
  }
  await act('lock')
  assert.equal(await app.lifecycle.storageSettled(), false)
})

test('a rejected close releases the old writer even with a listener still attached', async t => {
  const { io, act, open, read } = await setup(t, true)
  const old = await open()
  const detach = old.watch(() => {})
  io.close = async () => {
    throw Error('synthetic close failure')
  }
  await act('signOut')
  await settle()
  assert.equal(read().status.phase, 'signed_out')
  old.apply(draft('late'))
  await old.flush()
  assert.equal(io.writes, 0)
  detach()
})
