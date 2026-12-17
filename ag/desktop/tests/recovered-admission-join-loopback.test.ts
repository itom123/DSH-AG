// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { ClientState, clientLimits, utf8Length } from '../src/main/client-state.ts'
import { admissionLedger } from '../src/native/admission.mjs'
import { admissionKey, admissionRows, admissionState, admissionText, persistAdmissions } from '../src/native/admission-store.mjs'
type Ledger = ReturnType<typeof admissionLedger>
function storageArea(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get length() {
      return map.size
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, String(value)),
    removeItem: (key: string) => void map.delete(key)
  }
}
type Area = ReturnType<typeof storageArea>
// DSH's conversation store (dsh-client-store defineStore persist): every

// Only in-memory storage inputs. Production exports own every ledger transition.
const realm = () => {
  const storage = storageArea()
  return { ledger: persistAdmissions(admissionLedger(), admissionRows, admissionText, storage, {
    admissionSaved: async () => ({ state: 'saved', value: storage.getItem(admissionKey) })
  }) }
}
import type { TestContext } from 'node:test'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { checksum } from '../src/main/files.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { nonce } from '../src/main/client.ts'
import { grant, scratch, site } from './fixture.ts'
function codec(): CryptoStore {
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => Buffer.from(text).reverse(),
    decryptStringAsync: async bytes => ({
      result: Buffer.from(bytes).reverse().toString(),
      shouldReEncrypt: false
    })
  }
}
async function account(t: TestContext, managed = false) {
  const folder = await scratch(t)
  const dir = join(folder, 'workspace')
  const profile = join(folder, 'private')
  await mkdir(dir)
  const service = { device: '' }
  const origin = await site(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/v1/desktop/capabilities')
      res.end(JSON.stringify({ version: 1, pkce: 'S256', ...(managed ? { device_keys: true } : {}) }))
    else if (req.url === '/api/v1/desktop/token')
      res.end(
        JSON.stringify({ ...grant(100, 7), ...(managed ? { device_id: service.device, managed: true } : {}) })
      )
    else if (req.url === '/api/v1/desktop/revoke') res.writeHead(204).end()
    else if (req.url === '/v1/models') res.end('{"data":[{"id":"A"}]}')
    else if (req.url === '/v1/usage') res.end('{"mode":"unrestricted","remaining":4,"balance":4}')
    else res.writeHead(500).end('{}')
  })
  const store = new LocalStore(profile, origin, codec())
  service.device = (await store.identity()).id
  const host: Host = {
    origin,
    runtime: { node: 'unreachable', worker: 'unreachable', scratch: dir },
    store,
    theme: () => false,
    notify() {},
    folder: async () => dir,
    files: async () => [],
    exportPath: async () => undefined,
    renderPDF: async () => {
      throw Error('Unexpected PDF')
    },
    reveal: async () => {},
    open: async target => {
      const q = new URL(target).searchParams
      const res = await fetch(q.get('redirect_uri') + '?state=' + q.get('state') + '&code=' + nonce())
      await res.text()
    }
  }
  const bench = new Workbench(host)
  t.after(() => bench.close())
  await store.folder('100', dir)
  await bench.init()
  await bench.action({ type: 'login' })
  const file = async () =>
    join(profile, 'local', (await readdir(join(profile, 'local')))[0], 'client-' + checksum('100'))
  const saved = async () => {
    try {
      return JSON.parse(
        Buffer.from(await readFile(await file()))
          .reverse()
          .toString()
      ).data.entries
    } catch {
      return undefined
    }
  }
  return { bench, dir, saved }
}

test('the workbench saves a written-ahead send at once, and a release only after its debounce', async t => {
  const { bench, dir, saved } = await account(t)
  const link = await bench.clientState(bench.harness(dir, () => {}).connection)
  const { ledger } = realm()
  const id = randomUUID()
  ledger.begin('T', { requestId: id, digest: 'a'.repeat(64), mode: 'queue', deduped: true, floor: 1 })
  const value = admissionText(ledger.export()) as string
  const started = Date.now()
  link.apply({ [admissionKey]: value })
  for (let i = 0; i < 60 && (await saved())?.[admissionKey]?.v !== value; i++) await pause(5)
  assert.equal((await saved())?.[admissionKey]?.v, value)
  assert.ok(Date.now() - started < 300, 'saved before the 350 ms debounce')
  ledger.release('T')
  const released = admissionText(ledger.export()) as string
  link.apply({ [admissionKey]: released })
  await pause(100)
  assert.equal((await saved())?.[admissionKey]?.v, value)
  await link.flush()
  assert.equal((await saved())?.[admissionKey]?.v, released)
})

test('a managed grant keeps no admission key yet still hears which drafts are unsaved', async t => {
  const { bench, dir, saved } = await account(t, true)
  const connection = bench.harness(dir, () => {}).connection
  assert.equal(connection.session.managed, true)
  const link = await bench.clientState(connection)
  const heard: string[][] = []
  const off = link.watch(unsaved => heard.push(unsaved))
  const { ledger } = realm()
  ledger.begin('T', {
    requestId: randomUUID(),
    digest: 'a'.repeat(64),
    mode: 'queue',
    deduped: true,
    floor: 1
  })
  link.apply(
    {
      [admissionKey]: admissionText(ledger.export()),
      'dsh.layout.widths': JSON.stringify({ sidebar: 300, rightbar: null })
    },
    ['dsh.conversation.big']
  )
  await link.flush()
  off()
  assert.deepEqual(Object.keys((await saved()) ?? {}), ['dsh.layout.widths'])
  assert.deepEqual(heard.at(-1), ['big'])
})
