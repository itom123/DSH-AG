import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, readdir, lstat } from 'node:fs/promises'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { EmployeeBench } from '../src/main/managed/bench.ts'
import { desktopIdentity } from '../src/branding.ts'
import { checksum } from '../src/main/files.ts'
import { grant } from './fixture.ts'
import { parseSession } from '../src/main/client.ts'

// All bytes and account identities below are synthetic. Each case gets a folder
// inside the checkout; no OS home, key store, listener or network is used.
const base =
  process.env.AG_CONTINUITY_FIXTURES ?? resolve(import.meta.dirname, '..', '.tmp-native', 'continuity')
const within = relative(resolve(import.meta.dirname, '..', '..', '..'), resolve(base))
if (!within || isAbsolute(within) || within === '..' || within.startsWith('..' + sep))
  throw Error('AG_CONTINUITY_FIXTURES must be inside the checkout')
const codec: CryptoStore = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async text => Buffer.from(text).reverse(),
  decryptStringAsync: async bytes => ({
    result: Buffer.from(bytes).reverse().toString(),
    shouldReEncrypt: false
  })
}
const origin = 'https://service.invalid'
const prefs = {
  graph: { retired: 'opaque Graph bytes', future: { untouched: true } },
  memory: { enabled: true, instructions: 'saved', entries: [] },
  unknownP91: ['retain']
}
async function fixture() {
  await mkdir(base, { recursive: true })
  return mkdtemp(join(base, 'case-'))
}
const gate = () => {
  let release!: () => void
  const waiting = new Promise<void>(r => {
    release = r
  })
  return { release, waiting }
}

test('P91 Windows and Mac Personal/Employee identities remain exact and distinct', () => {
  for (const platform of ['win32', 'darwin']) {
    assert.deepEqual(
      desktopIdentity(false),
      { internal: 'AG Desktop', display: 'AG_>', id: 'org.getag.desktop' },
      platform
    )
    assert.deepEqual(
      desktopIdentity(false, true),
      {
        internal: 'AG Desktop Managed',
        display: 'AG_>',
        id: 'org.getag.desktop.managed'
      },
      platform
    )
  }
})

test('stale decryption neither returns settings nor rotates their ciphertext', async () => {
  const root = await fixture()
  const original = new LocalStore(root, origin, codec)
  await original.saveNative('100', 's1', prefs as never)
  const file = join(root, 'local', checksum(origin), 'native-' + checksum('100\ns1'))
  const before = await readFile(file)
  let current = true,
    writes = 0
  const began = gate(),
    resume = gate()
  const store = new LocalStore(root, origin, {
    ...codec,
    encryptStringAsync: async text => {
      writes++
      return codec.encryptStringAsync(text)
    },
    decryptStringAsync: async bytes => {
      began.release()
      await resume.waiting
      return { ...(await codec.decryptStringAsync(bytes)), shouldReEncrypt: true }
    }
  })
  const pending = store.native('100', 's1', () => current)
  await began.waiting
  current = false
  resume.release()
  await assert.rejects(pending)
  assert.equal(writes, 0)
  assert.deepEqual(await readFile(file), before)
})

test('account invalidated during encryption cannot publish; legacy unscoped reader sees original record', async () => {
  const root = await fixture()
  const old = new LocalStore(root, origin, codec)
  await old.saveNative('100', 's1', prefs as never)
  const file = join(root, 'local', checksum(origin), 'native-' + checksum('100\ns1'))
  const before = await readFile(file)
  let current = true
  const began = gate(),
    resume = gate()
  const next = new LocalStore(root, origin, {
    ...codec,
    encryptStringAsync: async text => {
      began.release()
      await resume.waiting
      return codec.encryptStringAsync(text)
    }
  })
  const pending = next.saveNative(
    '100',
    's1',
    { memory: { enabled: true, instructions: 'new', entries: [] } },
    () => current
  )
  await began.waiting
  current = false
  resume.release()
  await assert.rejects(pending)
  assert.deepEqual(await readFile(file), before)
  assert.deepEqual(await old.native('100', 's1'), prefs)
  assert.deepEqual(await readdir(join(root, 'local', checksum(origin))), [file.split(/[\\/]/).at(-1)])
})

test('failed encryption is retryable and keeps peer site, owner, settings and unknown Graph fields', async () => {
  const root = await fixture()
  const old = new LocalStore(root, origin, codec)
  const peer = new LocalStore(root, 'https://peer.invalid', codec)
  await old.saveNative('100', 's1', prefs as never)
  await old.saveNative('200', 's1', { memory: { enabled: false, instructions: 'peer owner', entries: [] } })
  await peer.saveNative('100', 's1', {
    memory: { enabled: false, instructions: 'peer service', entries: [] }
  })
  const failed = new LocalStore(root, origin, {
    ...codec,
    encryptStringAsync: async () => {
      throw Error('interrupted')
    }
  })
  await assert.rejects(failed.saveNative('100', 's1', {}))
  assert.deepEqual(await old.native('100', 's1'), prefs)
  const retained = await old.native('100', 's1')
  retained.memory = { enabled: true, instructions: 'new memory', entries: [] }
  await old.saveNative('100', 's1', retained, () => true)
  assert.deepEqual(await old.native('100', 's1'), { ...prefs, memory: retained.memory })
  assert.equal((await old.native('200', 's1')).memory?.instructions, 'peer owner')
  assert.equal((await peer.native('100', 's1')).memory?.instructions, 'peer service')
})

async function personal(root: string) {
  const store = new LocalStore(root, origin, codec)
  const session = parseSession(grant())
  await store.write({ session })
  await store.saveNative(session.owner, 's1', prefs as never)
  // Init loads a synthetic saved grant. Every HTTP call is rejected in memory;
  // no socket is created and no live service or credential participates.
  const bench = new Workbench({
    origin,
    store,
    runtime: { node: 'unused', worker: 'unused', scratch: root },
    notify() {},
    theme: () => false,
    open: async () => {
      throw Error('unexpected browser')
    },
    folder: async () => undefined,
    files: async () => [],
    exportPath: async () => undefined,
    renderPDF: async () => Buffer.alloc(0),
    reveal: async () => {}
  } satisfies Host)
  await bench.init()
  return { store, bench, session }
}

test('Personal keeps Graph inert on read and edit; memory update preserves opaque saved layout', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 503 }))
  const { store, bench, session } = await personal(await fixture())
  t.after(() => bench.close())
  assert.deepEqual(await bench.nativeSettings('s1'), { memory: prefs.memory })
  await assert.rejects(bench.nativeSettings('s1', { graph: undefined }))
  const memory = { enabled: true, instructions: 'changed memory', entries: [] }
  await bench.nativeSettings('s1', { memory })
  assert.deepEqual(await store.native(session.owner, 's1'), { ...prefs, memory })
})

test('Personal close while native settings decrypt denies old view', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 503 }))
  const { store, bench } = await personal(await fixture())
  const began = gate(),
    resume = gate()
  const read = store.native.bind(store)
  store.native = async (...args) => {
    const data = await read(...args)
    began.release()
    await resume.waiting
    return data
  }
  const pending = bench.nativeSettings('s1')
  await began.waiting
  const closing = bench.close()
  resume.release()
  await assert.rejects(pending)
  await closing
})

test('Employee denies retired Graph before reading and rechecks current grant after a delayed read', async () => {
  let live = true,
    reads = 0
  const began = gate(),
    resume = gate()
  const route = {
    groupId: 31,
    signal: new AbortController().signal,
    history: () => 'fixture-history',
    check: () => {
      if (!live) throw Error('expired')
    }
  }
  const store = {
    native: async () => {
      reads++
      began.release()
      await resume.waiting
      return prefs
    }
  }
  const bench = new EmployeeBench(
    route as never,
    {} as never,
    store as never,
    { node: '', worker: '', scratch: '' },
    '',
    '',
    () => {},
    () => {}
  )
  await assert.rejects(bench.nativeSettings('s1', { graph: undefined }))
  assert.equal(reads, 0)
  const pending = bench.nativeSettings('s1')
  await began.waiting
  live = false
  resume.release()
  await assert.rejects(pending)
})

test('Employee history maps to an exact legacy home in place; unknown DSH files retain identity and bytes', async () => {
  const root = await fixture()
  const store = new LocalStore(join(root, 'managed'), origin, codec)
  const employee = '00000000-0000-4000-8000-000000000001'
  const previous = { deviceId: '0123456789abcdef0123456789abcdef', groupId: 31 }
  const legacy = checksum(JSON.stringify(['employee-v1', previous.deviceId, employee, previous.groupId]))
  const home = join(root, 'employees', legacy, 'harness', 'employee')
  await mkdir(home, { recursive: true })
  // Category sentinels are opaque, not representations of DSH schemas.
  const names = [
    'sessions-context-forks',
    'projects-drafts-attachments',
    'permissions-credential-refs',
    'settings-models',
    'plugins-skills-connectors-mcp',
    'memory-pending-tasks',
    'retired-graph'
  ]
  const before = []
  for (const name of names) {
    const file = join(home, name + '.fixture')
    await writeFile(file, 'opaque synthetic ' + name)
    before.push({ file, bytes: await readFile(file), ino: (await lstat(file)).ino })
  }
  await store.folder(legacy, root)
  assert.equal(await store.employeeHistory(employee, previous), legacy)
  assert.equal(await new LocalStore(join(root, 'managed'), origin, codec).employeeHistory(employee), legacy)
  for (const { file, bytes, ino } of before) {
    assert.deepEqual(await readFile(file), bytes)
    assert.equal((await lstat(file)).ino, ino)
  }
  assert.deepEqual(await readdir(join(root, 'employees')), [legacy])
})
