import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { LocalStore, type CryptoStore } from '../../src/main/storage.ts'
import { ClientState } from '../../src/main/client-state.ts'
import { checksum } from '../../src/main/files.ts'
import { createManagedClient } from '../../src/main/managed/client.ts'
import { EmployeeBench, employeeNamespace } from '../../src/main/managed/bench.ts'
import { ManagedLifecycle } from '../../src/main/managed/controller.ts'
import { ManagedDesktop } from '../../src/main/managed/desktop.ts'
import type { Turn } from '../../src/shared.ts'
import { scratch } from '../fixture.ts'
import { PIN, device, enrolAndSignIn, settle, world } from './sim/composed-rig.ts'

// A deterministic stand-in for a retained OS key. No real key or Electron process.
const codec: CryptoStore = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async text => Buffer.from(text).reverse(),
  decryptStringAsync: async bytes => ({
    result: Buffer.from(bytes).reverse().toString(),
    shouldReEncrypt: false
  })
}

test('first start maps a retired installation before cleanup, including interruption and folder-only history', async t => {
  const home = await scratch(t)
  const w = world()
  const employee = w.server.addEmployee()
  const first = device(w, 'desk')
  await enrolAndSignIn(w, first, employee)
  const prior = first.controller.binding()!
  const legacy = employeeNamespace(prior)
  first.controller.dispose()
  const before = first.store.value
  const root = join(home, 'managed')
  const open = (crypto: CryptoStore) => {
    const store = new LocalStore(root, first.origin, crypto)
    return new ManagedDesktop({
      store,
      create: hooks =>
        createManagedClient({
          ...hooks,
          origin: first.origin,
          testLoopback: true,
          clock: w.clock,
          store: first.store
        }),
      installation: { os: 'windows', hostname: '', alias: 'Desk', appVersion: '1' },
      publish() {},
      choose: async () => undefined,
      hide() {},
      close: async () => {},
      show: async () => assert.fail('retired registration opened a workspace')
    })
  }
  const local = new LocalStore(root, first.origin, codec)
  const stable = await local.employeeHistory(employee)
  const project = join(home, 'retained')
  await local.folder(legacy, project)
  w.server.revokeDevice(prior.deviceId)
  const calls = w.net.log.length
  const interrupted = open({
    ...codec,
    encryptStringAsync: async () => {
      throw Error('interrupted')
    }
  })
  await interrupted.start()
  assert.equal(interrupted.snapshot().status.phase, 'unavailable')
  assert.equal(interrupted.snapshot().problem, 'history')
  assert.equal(interrupted.lifecycle.binding(), null)
  assert.equal(w.net.log.length, calls)
  assert.equal(first.store.value, before)
  assert.equal(await local.employeeHistory(employee), stable)
  await assert.rejects(interrupted.dispose(), /Managed shutdown failed/)

  const retry = open(codec)
  const mapping = join(root, 'local', checksum(first.origin), 'employee-' + stable)
  // Check the actual published record at the first write after old authority.
  const write = first.store.write.bind(first.store)
  let entering!: (data: string) => void
  const entered = new Promise<string>(resolve => {
    entering = resolve
  })
  let resume!: () => void
  const gate = new Promise<void>(resolve => {
    resume = resolve
  })
  first.store.write = async value => {
    entering((await codec.decryptStringAsync(await readFile(mapping))).result)
    await gate
    await write(value)
  }
  const start = retry.start()
  const captured = await Promise.race([entered, start.then(() => '')])
  assert.equal(retry.lifecycle.binding(), null)
  assert.deepEqual(retry.snapshot().models, [])
  assert.equal(retry.snapshot().folder, false)
  assert.deepEqual(JSON.parse(captured), { key: 'employee-' + stable, data: legacy })
  resume()
  await start
  assert.equal(retry.snapshot().status.phase, 'revoked')
  assert.equal(first.store.value, null)
  assert.equal(await local.employeeHistory(employee), legacy)
  assert.equal(await local.last(legacy), project)
  assert.equal(
    w.net.log.slice(calls).some(entry => entry.op === 'gateway'),
    false
  )
  await retry.dispose()
})

for (const op of ['lock', 'signOut', 'disconnect'] as const) {
  test(`upgraded registration has its own recoverable home before ${op}`, async t => {
    const home = await scratch(t)
    const w = world()
    const employee = w.server.addEmployee()
    const first = device(w, 'desk')
    await enrolAndSignIn(w, first, employee)
    const prior = first.controller.binding()!
    const legacy = employeeNamespace(prior)
    first.controller.dispose()
    const storage = () => new LocalStore(join(home, 'managed'), first.origin, codec)
    const dir = join(home, 'employees', legacy, 'harness', 'employee')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.fixture'), 'preserve me')
    const app = new ManagedDesktop({
      store: storage(),
      create: hooks =>
        createManagedClient({
          ...hooks,
          origin: first.origin,
          testLoopback: true,
          clock: w.clock,
          store: first.store
        }),
      installation: { os: 'macos', hostname: '', alias: 'Desk', appVersion: '1' },
      publish() {},
      choose: async () => undefined,
      hide() {},
      close: async () => {},
      show: async () => assert.fail('workspace opened before requested')
    })
    await app.start()
    assert.equal(app.snapshot().status.phase, 'active')
    assert.equal(await storage().employeeHistory(employee), legacy)
    assert.ok((await app.lifecycle[op]()).ok)
    assert.equal(app.lifecycle.binding(), null)
    await settle()
    await app.dispose()
    assert.equal(await storage().employeeHistory(employee), legacy)
    assert.equal(await readFile(join(dir, 'session.fixture'), 'utf8'), 'preserve me')
  })
}

test('a locator proves only the exact local, readable predecessor and never replaces an existing profile', async t => {
  const root = await scratch(t)
  const employee = '00000000-0000-4000-8000-000000000001'
  const old = employeeNamespace({
    deviceId: '0123456789abcdef0123456789abcdef',
    employeeId: employee,
    groupId: 31,
    epoch: 1
  })
  assert.equal(old, 'c0f2fef2ebe401bfb6f15dbf1a258059d35d5c69443df59bc10f9010a9264887')
  const origin = 'https://service.invalid'
  const local = (crypto = codec) => new LocalStore(join(root, 'managed'), origin, crypto)
  const stable = await local().employeeHistory(employee)
  const recover = (id = old) => ({
    current: () => true,
    locator: async () => id,
    conflict: () => assert.fail('unexpected history conflict')
  })
  // A truly empty installation can use the new profile. An unprotected
  // directory alone is neither an authenticated owner nor an OS key.
  assert.equal(await local().employeeHistory(employee, undefined, recover()), stable)
  await mkdir(join(root, 'employees', old, 'harness', 'employee'), { recursive: true })
  await assert.rejects(local().employeeHistory(employee, undefined, recover()))
  await assert.rejects(local().employeeHistory(employee, undefined, recover('../' + old)))
  await local().folder(old, root)
  const osUnavailable = local({
    ...codec,
    decryptStringAsync: async () => {
      throw Error('not the original OS key')
    }
  })
  await assert.rejects(osUnavailable.employeeHistory(employee, undefined, recover()))
  assert.equal(await local().employeeHistory(employee), stable)
  assert.equal(await local().last(old), root)
  // Losing the active session after reading the old record but before the
  // atomic pointer publish must preserve both the old files and the new key.
  let current = true
  const cancelled = local({
    ...codec,
    encryptStringAsync: async text => {
      current = false
      return codec.encryptStringAsync(text)
    }
  })
  await assert.rejects(
    cancelled.employeeHistory(employee, undefined, { ...recover(), current: () => current })
  )
  assert.equal(await local().employeeHistory(employee), stable)
  const other = '1'.repeat(64)
  await local().folder(other, join(root, 'alternate'))
  assert.equal(await local().employeeHistory(employee, undefined, recover()), old)
  let notice!: () => void
  const conflict = new Promise<void>(resolve => {
    notice = resolve
  })
  assert.equal(
    await local().employeeHistory(employee, undefined, { ...recover(other), conflict: notice }),
    old
  )
  await conflict
  assert.equal(await local().last(old), root)
  assert.equal(await local().last(other), join(root, 'alternate'))
  assert.equal(await local().employeeHistory(employee), old)
})

test('a stable profile wins over replacement hints, including a late response after sign-out', async t => {
  const root = await scratch(t)
  const employee = '00000000-0000-4000-8000-000000000002'
  const store = new LocalStore(join(root, 'managed'), 'https://service.invalid', codec)
  const current = await store.employeeHistory(employee)
  const old = 'f'.repeat(64)
  await store.folder(current, join(root, 'new'))
  await store.folder(old, join(root, 'old'))
  let live = true
  let release!: (id: string) => void
  const late = new Promise<string>(resolve => {
    release = resolve
  })
  let conflicts = 0
  const result = await store.employeeHistory(employee, undefined, {
    current: () => live,
    locator: () => late,
    conflict: () => {
      conflicts++
    }
  })
  assert.equal(result, current)
  live = false
  release(old)
  await settle()
  assert.equal(conflicts, 0)
  assert.equal(await store.employeeHistory(employee), current)
  assert.equal(await store.last(old), join(root, 'old'))
  assert.equal(await store.last(current), join(root, 'new'))
})

test('a late device allowance cannot map files after the signing session has ended', async t => {
  const root = await scratch(t)
  const w = world()
  const employee = w.server.addEmployee()
  const first = device(w, 'desk')
  await enrolAndSignIn(w, first, employee)
  const prior = first.controller.binding()!
  const legacy = employeeNamespace(prior)
  first.controller.dispose()
  const store = () => new LocalStore(join(root, 'managed'), first.origin, codec)
  await store().folder(legacy, root)
  const stable = await store().employeeHistory(employee)
  const fresh = device(w, 'desk')
  fresh.controller.dispose()
  const app = new ManagedDesktop({
    store: store(),
    create: hooks =>
      createManagedClient({
        ...hooks,
        origin: first.origin,
        testLoopback: true,
        clock: w.clock,
        store: fresh.store
      }),
    installation: { os: 'macos', hostname: '', alias: 'Desk', appVersion: '1' },
    publish: view => assert.ok(!view.folder && !JSON.stringify(view).includes(legacy)),
    choose: async () => undefined,
    hide() {},
    close: async () => {},
    show: async () => assert.fail('previous installation was opened')
  })
  await app.start()
  const start = await app.lifecycle.startPairing({
    invitation: w.server.invite(employee, prior.deviceId),
    os: 'macos',
    hostname: '',
    alias: 'Desk',
    appVersion: '1'
  })
  assert.ok(start.ok)
  w.server.approve(w.server.requestByCode(start.matchingCode).id)
  await w.clock.advance(5_000)
  const gate = w.net.hold('allowance', 'response')
  assert.deepEqual(await app.lifecycle.signIn(PIN), { ok: true })
  await settle()
  assert.equal(w.net.ops('desk').at(-1), 'allowance')
  await app.lifecycle.signOut()
  gate.release()
  await settle()
  await app.dispose()
  assert.equal(await store().employeeHistory(employee), stable)
  assert.equal(await store().last(legacy), root)
  assert.equal(app.lifecycle.binding(), null)
})

test('a replacement without a signed locator cannot discover an unmapped legacy path', async t => {
  const home = await scratch(t)
  const w = world()
  const employee = w.server.addEmployee()
  const old = device(w, 'desk')
  await enrolAndSignIn(w, old, employee)
  const binding = old.controller.binding()!
  const legacy = employeeNamespace(binding)
  const store = new LocalStore(join(home, 'managed'), old.origin, codec)
  await store.folder(legacy, home)
  old.controller.dispose()
  const fresh = device(w, 'desk')
  await fresh.controller.start()
  const pairing = await fresh.controller.startPairing({
    invitation: w.server.invite(employee, binding.deviceId),
    os: 'macos',
    hostname: '',
    alias: 'Desk',
    appVersion: '1'
  })
  assert.ok(pairing.ok)
  w.server.approve(w.server.requestByCode(pairing.matchingCode).id)
  await w.clock.advance(5_000)
  w.server.mutateNext('allowance', v => {
    delete v.history_locator_v1
    return v
  })
  assert.deepEqual(await fresh.controller.signIn(PIN), { ok: true })
  const now = fresh.controller.binding()!
  assert.equal(now.employeeId, binding.employeeId)
  assert.notEqual(now.deviceId, binding.deviceId)
  const read = await fresh.controller.readDevice('allowance')
  assert.ok(read.ok)
  assert.equal(Object.hasOwn(read.json as object, 'history_locator_v1'), false)
  const key = await store.employeeHistory(now.employeeId, undefined, {
    locator: async () => undefined,
    current: () => true,
    conflict: () => assert.fail()
  })
  assert.notEqual(key, legacy)
  assert.equal(await store.last(key), undefined)
  assert.equal(await store.last(legacy), home)
  fresh.controller.dispose()
})

for (const mapped of [false, true])
  test(
    'preserve v1 data across retirement and owner-approved replacement with ' +
      (mapped ? 'prior protected mapping' : 'only the authenticated locator'),
    async t => {
      const home = await scratch(t)
      const project = join(home, 'project')
      const w = world()
      const employee = w.server.addEmployee('Same display')
      const other = w.server.addEmployee('Same display')
      const first = device(w, 'desk')
      await enrolAndSignIn(w, first, employee)
      const prior = first.controller.binding()!
      const legacy = employeeNamespace(prior)
      const storage = () => new LocalStore(join(home, 'managed'), first.origin, codec)
      const old = storage()
      const draft = { 'dsh.conversation.s1': JSON.stringify({ draft: 'Unsent draft' }) }
      const mirror = new ClientState()
      mirror.apply(draft)
      await old.saveClientState(legacy, mirror.record())
      const model = 'fixture-chat-alias'
      const trace: Turn = {
        id: 't',
        model,
        input: 'Question',
        files: ['ref.txt'],
        answer: 'Saved answer',
        phase: 'done',
        drafts: [],
        steps: 2,
        at: w.clock.now()
      }
      await old.saveTrace(legacy, 's1', trace)
      await old.saveModelMemory(
        legacy,
        {
          selected: model,
          models: [{ id: model }],
          known: [model],
          preferences: [{ id: model, effort: null }],
          images: [],
          favourites: [model]
        },
        () => true
      )
      const dir = join(home, 'employees', legacy, 'harness', 'employee')
      await mkdir(dir, { recursive: true })
      await mkdir(project)
      await old.folder(legacy, project)
      const files = [
        [join(dir, 'session.fixture'), JSON.stringify({ turns: [trace], project })],
        [join(project, 'ref.txt'), 'Reference bytes'],
        [join(project, 'AG-result.png'), 'Synthetic image bytes']
      ]
      for (const [name, bytes] of files) await writeFile(name, bytes)
      await first.controller.signOut()
      await settle()
      first.controller.dispose()
      const open = (install = device(w, 'desk')) => {
        install.controller.dispose()
        const store = storage()
        const shown: EmployeeBench[] = []
        const app = new ManagedDesktop({
          store,
          create: hooks => ({
            wire: install.wire,
            lifecycle: new ManagedLifecycle({
              ...hooks,
              wire: install.wire,
              store: install.store,
              clock: w.clock
            })
          }),
          installation: { os: 'windows', hostname: '', alias: 'Desk', appVersion: '1.0.0' },
          publish() {},
          choose: async () => project,
          hide() {},
          close: async () => {},
          show: async (route, binding, path, name, exit) => {
            shown.push(
              new EmployeeBench(
                route,
                binding,
                store,
                { node: '', worker: '', scratch: '' },
                path,
                name,
                exit,
                () => {}
              )
            )
          }
        })
        return { app, shown, install }
      }
      // First updated start binds only the opaque legacy address. Old credentials
      // are not needed to read history after a new, independently approved sign-in.
      if (mapped) {
        const upgraded = open(first)
        await upgraded.app.start()
        assert.equal(upgraded.app.snapshot().status.phase, 'signed_out')
        assert.equal(upgraded.app.snapshot().folder, false)
        assert.equal(await storage().employeeHistory(employee), legacy)
        await upgraded.app.dispose()
      } else assert.notEqual(await storage().employeeHistory(employee), legacy)
      const replaced = open()
      const { app, shown } = replaced
      await app.start()
      assert.equal(app.snapshot().status.phase, 'unpaired')
      const request = await app.lifecycle.startPairing({
        invitation: w.server.invite(employee, prior.deviceId),
        os: 'windows',
        hostname: '',
        alias: 'New',
        appVersion: '1'
      })
      assert.ok(request.ok)
      assert.equal(w.server.devices.get(prior.deviceId)?.status, 'active')
      const ticket = w.server.requestByCode(request.matchingCode)
      assert.notEqual(ticket.deviceId, prior.deviceId)
      w.server.approve(ticket.id)
      w.net.drop('pair-redeem', 'response', 'desk')
      await w.clock.advance(10000)
      assert.equal(w.server.devices.get(prior.deviceId)?.status, 'revoked')
      assert.equal(w.server.issued.filter(i => i.kind === 'device').length, 2)
      assert.equal(app.snapshot().status.phase, 'signed_out')
      assert.deepEqual(app.snapshot().models, [])
      assert.equal(app.snapshot().folder, false)
      assert.equal((await storage().employeeHistory(employee)) === legacy, mapped)
      const initialReads = w.net.ops('desk').filter(op => op === 'allowance').length
      assert.deepEqual(await app.lifecycle.signIn(PIN), { ok: true })
      await app.refreshViews()
      assert.equal(w.net.ops('desk').filter(op => op === 'allowance').length, initialReads + 1)
      assert.equal(await storage().employeeHistory(employee), legacy)
      assert.ok(!JSON.stringify(app.snapshot()).includes(legacy))
      assert.equal(app.snapshot().folder, true)
      assert.equal(app.snapshot().selected, model)
      await app.action(app.snapshot().generation, 'workspace', model)
      assert.equal(shown.length, 1)
      const bench = shown[0]
      assert.equal(bench.harness(home, () => {}).directory, join(home, 'employees', legacy))
      assert.deepEqual((await bench.clientState()).seed(), draft)
      assert.deepEqual(await bench.nativeTrace('s1'), trace)
      assert.deepEqual(bench.product().modelMemory[prior.groupId]?.favourites, [model])
      assert.ok(!JSON.stringify(bench.product()).includes(legacy))
      for (const [name, bytes] of files) assert.equal(await readFile(name, 'utf8'), bytes)
      assert.notEqual(await storage().employeeHistory(other), legacy)
      const foreign = new LocalStore(join(home, 'managed'), 'https://other.invalid', codec)
      assert.notEqual(await foreign.employeeHistory(employee), legacy)
      await app.lifecycle.lock()
      await assert.rejects(bench.nativeTrace('s1'))
      await assert.rejects(bench.clientState())
      await app.dispose()
      // An old independent process cannot be reactivated by restoring its session.
      const stale = open(first)
      await stale.app.start()
      assert.equal(stale.app.snapshot().status.phase, 'revoked')
      assert.equal(stale.shown.length, 0)
      assert.equal(first.store.value, null)
      assert.deepEqual(await storage().trace(legacy, 's1'), trace)
      await stale.app.dispose()
      const different = open()
      await enrolAndSignIn(
        w,
        {
          ...different.install,
          controller: different.app.lifecycle,
          phase: () => different.app.snapshot().status.phase
        },
        other
      )
      await different.app.refreshViews()
      assert.equal(different.app.snapshot().folder, false)
      await different.app.action(different.app.snapshot().generation, 'choose')
      await different.app.action(different.app.snapshot().generation, 'workspace', model)
      const isolated = different.shown[0]
      assert.deepEqual((await isolated.clientState()).seed(), {})
      assert.equal(await isolated.nativeTrace('s1'), undefined)
      assert.deepEqual(isolated.product().modelMemory[prior.groupId]?.favourites, [])
      assert.notEqual(isolated.harness(home, () => {}).directory, join(home, 'employees', legacy))
      await different.app.dispose()
      assert.ok(w.server.gatewayCalls.every(call => call.path === '/v1/models'))
    }
  )
