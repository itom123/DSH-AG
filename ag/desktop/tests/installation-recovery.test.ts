import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { parseSession } from '../src/main/client.ts'
import { checksum } from '../src/main/files.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { grant, rejects, scratch } from './fixture.ts'

const origin = 'https://desktop.invalid'
const draftKey = 'dsh.conversation.session-3'
const draft = JSON.stringify({ draft: { text: 'private third draft', references: [] } })

// Ordinary local files, an ephemeral key and in-process replies only.
async function fixture(t: TestContext) {
  const root = await scratch(t)
  const folder = join(root, 'workspace')
  await mkdir(folder)
  const local = join(root, 'local', checksum(origin))
  const key = randomBytes(32)
  const counts = { writes: 0, requests: 0, revoke: 0, open: 0 }
  const fault = { locked: false, rotate: false, missingKey: '' }
  const codec: CryptoStore = {
    isAsyncEncryptionAvailable: async () => !fault.locked,
    encryptStringAsync: async text => {
      counts.writes++
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(text), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    decryptStringAsync: async bytes => {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(12, 28))
      const result = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString()
      if (fault.missingKey === JSON.parse(result).key)
        throw Object.assign(Error('key unavailable'), { code: 'ENOENT' })
      return { result, shouldReEncrypt: fault.rotate }
    }
  }
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  globalThis.fetch = async url => {
    counts.requests++
    if (url === origin + '/api/v1/desktop/revoke') {
      counts.revoke++
      return new Response(null, { status: 204 })
    }
    if (url === origin + '/v1/models') return Response.json({ data: [{ id: 'A' }] })
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 4 })
    throw Error('unexpected request')
  }
  const open = () => new LocalStore(root, origin, codec)
  const start = async (store = open()) => {
    const host: Host = {
      origin,
      store,
      runtime: { node: 'unreachable', worker: 'unreachable', scratch: root },
      theme: mode => mode === 'dark',
      notify() {},
      folder: async () => folder,
      files: async () => [],
      exportPath: async () => undefined,
      renderPDF: async () => assert.fail(),
      reveal: async () => assert.fail(),
      open: async () => {
        counts.open++
      }
    }
    const bench = new Workbench(host)
    await bench.init()
    return bench
  }
  const seed = async (bound: boolean, queued = false) => {
    const id = bound ? (await open().identity()).id : undefined
    // Use the old device format without a separate installation ID.
    const session = parseSession({ ...grant(), device_id: id })
    const store = open()
    const unsent = Object.fromEntries(
      ['one', 'two'].map(name => [checksum(JSON.stringify(['100', folder, name])), 'private ' + name])
    )
    await store.write({
      session,
      unsent,
      ...(queued ? { retiring: [grant().refresh_token], pending: grant().refresh_token } : {})
    })
    await store.folder('100', folder)
    await store.saveClientState('100', { seq: 1, entries: { [draftKey]: { at: 1, v: draft } } })
    return session
  }
  const seal = async () => {
    const names = (await readdir(local)).sort()
    return Promise.all(names.map(async name => name + checksum(await readFile(join(local, name)))))
  }
  const path = join(local, 'installation')
  return { open, start, seed, path, local, seal, folder, fault, counts, codec }
}

for (const reason of ['missing', 'swapped', 'corrupt', 'locked', 'device', 'installation', 'malformed']) {
  test('unverified local identity stays read-only through quit: ' + reason, async t => {
    const f = await fixture(t)
    const session = await f.seed(true, true)
    if (reason === 'missing') await unlink(f.path)
    if (reason === 'swapped') {
      const other = new LocalStore(f.folder, origin, f.codec)
      await other.identity()
      await writeFile(f.path, await readFile(join(f.folder, 'local', checksum(origin), 'installation')))
    }
    if (reason === 'corrupt') await writeFile(f.path, 'broken')
    if (reason === 'locked') f.fault.locked = true
    if (reason === 'device' || reason === 'installation') f.fault.missingKey = reason
    if (reason === 'malformed') await f.open().write({ session: { ...session, deviceId: '' } })
    const expected = reason === 'missing' || reason === 'swapped' ? 'installation' : 'storage'
    const before = await f.seal()
    f.counts.writes = 0
    f.fault.rotate = true
    const bench = await f.start()
    for (const type of ['state', 'login', 'retryRevoke', 'logout', 'sync'] as const) {
      const state = await bench.action({ type })
      assert.equal(state.issue, expected)
      assert.equal(state.restoreBlocked, true)
      assert.ok(!state.account && !state.workspace && !state.installation && !state.offlineRevoke)
      assert.ok(!JSON.stringify(state).includes('private'))
    }
    assert.throws(() => bench.product(), rejects('expired'))
    await assert.rejects(bench.unsent(f.folder, 'one'), rejects('expired'))
    await assert.rejects(bench.renewImages(), rejects('busy'))
    await bench.close()
    await assert.rejects(f.open().identity(), rejects(expected))
    assert.deepEqual(f.counts, { writes: 0, requests: 0, revoke: 0, open: 0 })
    assert.deepEqual(await f.seal(), before)
  })
}

test('only the restored signing key reopens the original grant and drafts, then sign-out erases them', async t => {
  const f = await fixture(t)
  const session = await f.seed(true)
  const original = await readFile(f.path)
  const store = f.open()
  await store.identity()
  await unlink(f.path)
  const blocked = await f.start(store)
  assert.equal(blocked.state.issue, 'installation')
  await blocked.close()
  await writeFile(f.path, original, { flag: 'wx' })
  const bench = await f.start(store)
  const connection = bench.harness(f.folder, () => {}).connection
  assert.ok(connection.session.refresh === session.refresh)
  assert.equal(await bench.unsent(f.folder, 'one'), 'private one')
  assert.equal(await bench.unsent(f.folder, 'two'), 'private two')
  const client = await bench.clientState(connection)
  assert.equal(client.seed()?.[draftKey], draft)
  assert.equal(f.counts.revoke, 0)
  await bench.action({ type: 'logout' })
  assert.equal(f.counts.revoke, 1)
  assert.equal(client.seed(), null)
  assert.equal(await store.clientState('100'), undefined)
  const saved = await store.read()
  assert.ok(!saved.unsent && !saved.session)
  assert.equal(saved.installationId, session.deviceId)
  assert.ok((await readFile(f.path)).equals(original))
  await bench.close()
  await unlink(f.path)
  await assert.rejects(f.open().identity(), rejects('installation'))
})

test('a compatible unsigned session reopens without creating a signing key', async t => {
  const f = await fixture(t)
  const session = await f.seed(false)
  const bench = await f.start()
  const connection = bench.harness(f.folder, () => {}).connection
  assert.ok(connection.session.refresh === session.refresh)
  assert.equal(await bench.unsent(f.folder, 'one'), 'private one')
  assert.equal(f.counts.open + f.counts.revoke, 0)
  await bench.close()
  await assert.rejects(readFile(f.path), { code: 'ENOENT' })
})

test('an orphaned client draft is not an empty installation', async t => {
  const f = await fixture(t)
  await f.open().saveClientState('100', { seq: 1, entries: { [draftKey]: { at: 1, v: draft } } })
  const before = await f.seal()
  const bench = await f.start()
  assert.equal((await bench.action({ type: 'login' })).issue, 'installation')
  await bench.close()
  assert.deepEqual(await f.seal(), before)
  assert.equal(f.counts.requests, 0)
})

test('fresh startup is passive and a competing first key cannot be overwritten', async t => {
  const f = await fixture(t)
  const bench = await f.start()
  assert.ok(!bench.state.issue && !bench.state.account)
  await bench.close()
  await assert.rejects(readdir(f.local), { code: 'ENOENT' })
  const encrypt = f.codec.encryptStringAsync
  let winner = ''
  f.codec.encryptStringAsync = async text => {
    f.codec.encryptStringAsync = encrypt
    winner = (await f.open().identity()).id
    return encrypt(text)
  }
  await assert.rejects(f.open().identity(), rejects('storage'))
  assert.equal((await f.open().identity()).id, winner)
  assert.deepEqual(await readdir(f.local), ['installation'])
})

test('an unsigned authorization with a remembered installation cannot lose its key silently', async t => {
  const f = await fixture(t)
  const store = f.open()
  await store.identity()
  await store.write({ session: parseSession(grant()) })
  await unlink(f.path)
  const before = await f.seal()
  const blocked = await f.start()
  assert.equal(blocked.state.issue, 'installation')
  await blocked.close()
  assert.equal(f.counts.requests, 0)
  assert.deepEqual(await f.seal(), before)
})

test('a signed-out window cannot replace a profile restored behind it', async t => {
  const f = await fixture(t)
  const login = await f.start()
  const retry = await f.start()
  await f.seed(true)
  const before = await f.seal()
  f.counts.writes = 0
  f.fault.rotate = true
  assert.ok((await login.action({ type: 'login' })).restoreBlocked)
  assert.ok((await retry.action({ type: 'retryRevoke' })).restoreBlocked)
  await login.close()
  await retry.close()
  assert.deepEqual(f.counts, { writes: 0, requests: 0, revoke: 0, open: 0 })
  assert.deepEqual(await f.seal(), before)
})

test('a due signed refresh uses the same proof once and reopens without another rotation', async t => {
  const f = await fixture(t)
  const session = await f.seed(true)
  const store = f.open()
  const identity = await store.identity()
  await store.write({ ...(await store.read()), session: { ...session, renewAt: 0 } })
  const challenge = createHash('sha256')
    .update('AG Desktop refresh v1\n' + session.refresh)
    .digest('base64url')
  const next = { ...grant(100, 7, session.refresh.split('.')[1]), device_id: identity.id }
  const reply = globalThis.fetch
  let rotations = 0
  let matched = false
  globalThis.fetch = async (url, options) => {
    if (url !== origin + '/api/v1/desktop/token') return reply(url, options)
    rotations++
    const body = JSON.parse(String(options?.body))
    matched =
      body.refresh_token === session.refresh &&
      JSON.stringify(body.device) === JSON.stringify(identity.proof(challenge))
    return Response.json(next)
  }
  for (let i = 0; i < 2; i++) {
    const bench = await f.start()
    assert.ok(bench.state.account && !bench.state.issue)
    assert.equal(await bench.unsent(f.folder, 'two'), 'private two')
    await bench.close()
  }
  assert.ok(matched && (await store.read()).session?.refresh === next.refresh_token)
  assert.equal(rotations, 1)
  assert.equal(f.counts.revoke + f.counts.open, 0)
})
