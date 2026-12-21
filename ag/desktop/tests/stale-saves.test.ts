import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { checksum } from '../src/main/files.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import type { Task } from '../src/shared.ts'
import { rejects, scratch, session } from './fixture.ts'

const origin = 'http://127.0.0.1:1'
const owner = '100'
const entry = 'dsh.conversation.first'
const draft = (text: string) => JSON.stringify({ draft: text })
const client = (text: string) => ({ seq: 1, entries: { [entry]: { v: draft(text), at: 1 } } })
function gate() {
  let open!: () => void
  const promise = new Promise<void>(resolve => (open = resolve))
  return { open, promise }
}

const task = (count: number): Task => ({
  id: 'task',
  title: 'History',
  updated: count,
  turns: Array.from({ length: count }, (_, i) => ({
    id: 'turn-' + i,
    model: 'A',
    input: 'question',
    answer: 'answer',
    phase: 'done' as const,
    steps: 1,
    files: [],
    drafts: [],
    at: i
  }))
})

// Distinct ciphertext on every write, even for the same value.
async function fixture(t: TestContext) {
  const root = await scratch(t)
  const path = (name: string) => join(root, 'local', checksum(origin), name)
  const fault: { before?: (key: string) => Promise<void>; rotate?: boolean } = {}
  const codec: CryptoStore = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => {
      await fault.before?.(JSON.parse(text).key)
      return Buffer.concat([randomBytes(16), Buffer.from(text).reverse()])
    },
    decryptStringAsync: async bytes => ({
      result: Buffer.from(bytes.subarray(16)).reverse().toString(),
      shouldReEncrypt: !!fault.rotate
    })
  }
  const fresh = () => new LocalStore(root, origin, codec)
  const seed = fresh()
  await seed.write({ session: session() })
  await seed.folder(owner, root)
  await seed.save(owner, root, { tasks: [task(1)] })
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  globalThis.fetch = async url => {
    if (url === origin + '/v1/models') return Response.json({ data: [{ id: 'A' }, { id: 'B' }] })
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 4 })
    throw Error('Unexpected request')
  }
  const start = async (store = fresh()) => {
    const host: Host = {
      origin,
      store,
      runtime: { node: 'unreachable', worker: 'unreachable', scratch: root },
      theme: () => false,
      folder: async () => root,
      files: async () => [],
      exportPath: async () => undefined,
      renderPDF: async () => assert.fail(),
      reveal: async () => assert.fail(),
      open: async () => assert.fail(),
      notify() {}
    }
    const bench = new Workbench(host)
    await bench.init()
    assert.equal(bench.state.issue, undefined)
    return bench
  }
  return { root, path, fault, fresh, start }
}

test('a restored turn and new draft survive stale saves, inspection, retry and close', async t => {
  const { root, path, fresh, start } = await fixture(t)
  const store = fresh()
  const bench = await start(store)
  const link = await bench.clientState(bench.harness(root, () => {}).connection)
  assert.deepEqual(link.seed(), {})
  assert.equal(bench.state.tasks[0].turns.length, 1)
  const peer = fresh()
  await peer.save(owner, root, { tasks: [task(2)] })
  await peer.saveClientState(owner, client('restored'))
  const bytes = () =>
    Promise.all(
      ['device', 'client-' + checksum(owner), 'tasks-' + checksum(owner + '\n' + root)].map(key =>
        readFile(path(key))
      )
    )
  const before = await bytes()
  const heard: string[][] = []
  link.watch(ids => heard.push(ids))
  link.apply({ [entry]: draft('stale') })
  await link.flush()
  assert.equal(bench.state.issue, 'storage')
  assert.deepEqual(heard.at(-1), ['first'])
  assert.equal((await bench.action({ type: 'model', id: 'B' })).issue, 'storage')
  assert.equal(bench.state.model, 'A')
  assert.deepEqual(await store.clientState(owner), client('restored'))
  assert.deepEqual((await store.history(owner, root)).tasks, [task(2)])
  await link.flush()
  assert.equal((await bench.action({ type: 'model', id: 'B' })).issue, 'storage')
  await assert.rejects(bench.close(), rejects('storage'))
  assert.deepEqual(await bytes(), before)
  const reopened = await start(store)
  assert.equal(reopened.state.tasks[0].turns.length, 2)
  const saved = await reopened.clientState(reopened.harness(root, () => {}).connection)
  assert.equal(saved.seed()?.[entry], draft('restored'))
  assert.equal((await reopened.action({ type: 'model', id: 'B' })).issue, undefined)
  await reopened.close()
})

test('profile and folder conflicts stay independent of unchanged records', async t => {
  const { root, fresh, start } = await fixture(t)
  const store = fresh()
  const bench = await start(store)
  // A detached writer on this very store cannot advance the live view.
  await store.saveProfile(owner, { pins: ['other'] })
  await store.folder(owner, join(root, 'elsewhere'))
  await assert.rejects(bench.changeLinks('first', true, undefined), rejects('storage'))
  assert.equal((await bench.action({ type: 'workspace' })).issue, 'storage')
  assert.deepEqual(await fresh().profile(owner), { pins: ['other'] })
  assert.equal(await fresh().last(owner), join(root, 'elsewhere'))
  const link = await bench.clientState(bench.harness(root, () => {}).connection)
  link.apply({ [entry]: draft('local') })
  await link.flush()
  await bench.close()
  assert.deepEqual(await fresh().clientState(owner), client('local'))
})

test('a change during encryption blocks retirement until the original bytes return', async t => {
  const { root, path, fresh, start, fault } = await fixture(t)
  const bench = await start()
  await bench.unsent(root, 'first', 'legacy')
  const link = await bench.clientState(bench.harness(root, () => {}).connection)
  fault.before = async key => {
    if (!key.startsWith('client-')) return
    fault.before = undefined
    await fresh().saveClientState(owner, client('external'))
  }
  link.apply({ [entry]: draft('local') })
  await link.flush()
  assert.equal(bench.state.issue, 'storage')
  assert.equal(await bench.unsent(root, 'first'), 'legacy')
  assert.deepEqual(await fresh().clientState(owner), client('external'))
  await unlink(path('client-' + checksum(owner)))
  await link.flush()
  assert.equal(await bench.unsent(root, 'first'), '')
  assert.deepEqual(await fresh().clientState(owner), client('local'))
  await bench.close()
})

test('the opened device stamp advances only on its own successful publication', async t => {
  const { fresh, path, fault } = await fixture(t)
  const store = fresh()
  const { device } = await store.restore()
  const original = await readFile(path('device'))
  assert.equal(store.deviceRevision(device), checksum(original))
  assert.equal(store.deviceRevision({ ...device }), undefined)
  await store.profile(owner, device)
  const other = await store.read()
  await store.write({ ...other, theme: 'light' })
  await store.restore('inspect')
  await assert.rejects(store.saveProfile(owner, { pins: ['first'] }, device), rejects('storage'))
  await assert.rejects(store.write(device), rejects('storage'))
  assert.equal(store.deviceRevision(device), checksum(original))
  await writeFile(path('device'), original)
  fault.before = async () => {
    throw Error('unavailable')
  }
  await assert.rejects(store.write(device), rejects('storage'))
  assert.equal(store.deviceRevision(device), checksum(original))
  fault.before = undefined
  device.theme = 'dark'
  await Promise.all([
    store.saveProfile(owner, { pins: ['first'] }, device),
    store.write(device),
    store.saveProfile(owner, { pins: ['second'] }, device)
  ])
  assert.deepEqual(await fresh().profile(owner), { pins: ['second'] })
  const published = await readFile(path('device'))
  assert.notDeepEqual(published, original)
  assert.equal(store.deviceRevision(device), checksum(published))
})

test('restoring the device alone cannot authorize overwriting a newer client file', async t => {
  const { root, fresh, start, path } = await fixture(t)
  const store = fresh()
  const bench = await start(store)
  const link = await bench.clientState(bench.harness(root, () => {}).connection)
  const original = await readFile(path('device'))
  const peer = fresh()
  await peer.write({ ...(await peer.read()), theme: 'light' })
  await peer.saveClientState(owner, client('elsewhere'))
  link.apply({ [entry]: draft('stale') })
  await link.flush()
  assert.equal(bench.state.issue, 'storage')
  await store.restore()
  await store.clientState(owner)
  await writeFile(path('device'), original)
  await link.flush()
  await assert.rejects(bench.close(), rejects('storage'))
  assert.deepEqual(await fresh().clientState(owner), client('elsewhere'))
})

test('queued client edits follow successful saves and recover from a transient write failure', async t => {
  const { root, fresh, start, fault } = await fixture(t)
  const bench = await start()
  const connection = bench.harness(root, () => {}).connection
  const [first, second] = await Promise.all([bench.clientState(connection), bench.clientState(connection)])
  first.apply({ [entry]: draft('one') })
  const saving = first.flush()
  second.apply({ [entry]: draft('two') })
  await Promise.all([saving, second.flush()])
  assert.deepEqual(first.seed(), { [entry]: draft('two') })
  fault.before = async () => {
    throw Error('unavailable')
  }
  first.apply({ [entry]: draft('three') })
  await first.flush()
  assert.equal(bench.state.issue, 'storage')
  fault.before = undefined
  await second.flush()
  await bench.close()
  const reopened = await start(fresh())
  const link = await reopened.clientState(reopened.harness(root, () => {}).connection)
  assert.equal(link.seed()?.[entry], draft('three'))
  await reopened.close()
})

test('local rotation permits edits, but a missing or separately rotated record does not', async t => {
  const { root, path, fresh, fault } = await fixture(t)
  const file = path('tasks-' + checksum(owner + '\n' + root))
  const store = fresh()
  const { device } = await store.restore()
  const old = await readFile(file)
  fault.rotate = true
  const data = await store.history(owner, root, device)
  fault.rotate = false
  assert.notDeepEqual(await readFile(file), old)
  await store.save(owner, root, data, device)
  const saved = await readFile(file)
  await unlink(file)
  const save = () => store.save(owner, root, data, device)
  await assert.rejects(save(), rejects('storage'))
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  await fresh().save(owner, root, data)
  await assert.rejects(save(), rejects('storage'))
  await writeFile(file, saved)
  await writeFile(path('installation'), 'changed')
  await assert.rejects(save(), rejects('storage'))
  await unlink(path('installation'))
  await save()
})

test('quit joins a final client copy arriving during an earlier flush', async t => {
  const { root, fresh, start, fault } = await fixture(t)
  const bench = await start()
  const link = await bench.clientState(bench.harness(root, () => {}).connection)
  const started = gate()
  const release = gate()
  fault.before = async () => {
    started.open()
    await release.promise
  }
  link.apply({ [entry]: draft('first') })
  const closing = bench.close()
  await started.promise
  fault.before = async () => {
    throw Error('unavailable')
  }
  link.apply({ [entry]: draft('last') })
  const final = link.flush()
  release.open()
  await assert.rejects(closing, rejects('storage'))
  await final
  assert.deepEqual(await fresh().clientState(owner), client('first'))
})

test('quit reports a failed draft still waiting for its timer', async t => {
  const { root, fresh, start, fault } = await fixture(t)
  const bench = await start()
  await bench.unsent(root, 'first', 'edit')
  fault.before = async () => {
    throw Error('unavailable')
  }
  await assert.rejects(bench.close(), rejects('storage'))
  assert.equal((await fresh().read()).unsent, undefined)
})

for (const fail of [false, true]) {
  test('quit joins an already encrypting draft, failure = ' + fail, async t => {
    const { root, fresh, start, fault } = await fixture(t)
    const bench = await start()
    const started = gate()
    const release = gate()
    fault.before = async key => {
      if (key !== 'device') return
      started.open()
      await release.promise
      if (fail) throw Error('save failed')
    }
    await bench.unsent(root, 'first', 'edit')
    await started.promise
    const closing = bench.close()
    release.open()
    if (fail) await assert.rejects(closing, rejects('storage'))
    else await closing
    assert.deepEqual(Object.values((await fresh().read()).unsent ?? {}), fail ? [] : ['edit'])
  })
}
