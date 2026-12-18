// F9, the first 0.75 s after a prompt leaves: a hard crash (power loss, a
// killed or crashed app: no pagehide, no collect) before the account store
// has caught up with the page.
//
// DSH writes the composer draft to its page storage on every edit
// (dsh-client-store defineStore persist) and clears it only when the Host
// accepts the prompt (SubmitMachine sink-settled ok, commit-draft). The F2
// preload mirror copies the page's allowlisted keys to the main process every
// 400 ms and the account store saves 350 ms after a change. A draft typed
// before the send is therefore already in the encrypted store when the prompt
// leaves, while the write-ahead attempt (ag.admissions.v1) reaches it only
// with the next poll and save, and usually never: a fast receipt removes it
// from the page first. After such a crash F2 restores the draft without its
// attempt, nothing holds the composer, and sending what it shows bills a
// second turn.
//
// Everything on the AG side is the real code: the preload wiring is cut
// verbatim from src/main/harness.ts, the main side is the real ClientMirror,
// ClientState, Workbench link and LocalStore (ephemeral AES-GCM in place of
// the OS vault). The Host is the installed DSH request-ID check
// (hasPromptRequest, verbatim from dsh-api-session-controller) over a
// synthetic durable log. Synthetic text, loopback only, a temporary profile.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mount, session } from './draft-leave-kit.ts'
import { resumeDraft } from '../src/native/drafts.ts'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { composer, durable, type Durable } from './admission-kit.ts'
import {
  ClientMirror,
  clientStateChannel,
  mirrorClientState,
  type ClientLink,
  type ClientRecord
} from '../src/main/client-state.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { nonce } from '../src/main/client.ts'
import { grant, site } from './fixture.ts'

const script = '../scripts/workbench-ui.mjs'
const { admitOnce } = await import(script)
const native = '../src/native/admission.mjs'
const { admissionLedger, admissionView, reconcileAdmissions, handoffOnce } = await import(native)
const stored = '../src/native/admission-store.mjs'
const { admissionKey, admissionRows, admissionText, persistAdmissions } = await import(stored)

const take = (source: string, start: string, end: string) => {
  const i = source.indexOf(start)
  const j = source.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, start)
  return source.slice(i, j)
}
// The native client session over that Host: it admits `after` ms after the
// prompt leaves and answers at once.
function hostSession(h: Durable, after: number, options: { subagent?: boolean } = {}) {
  const face = {
    sessionId: 'A',
    requests: [] as string[],
    leftAt: [] as number[],
    keyAtLeave: [] as (string | null)[],
    storage: undefined as undefined | { getItem: (key: string) => string | null },
    getSnapshot: () => ({
      subagent: options.subagent
        ? { address: { parentSessionId: 'P', childSessionId: 'A', mode: 'continuable' } }
        : null
    }),
    eventSource: { getSnapshot: () => ({ entries: h.events.map(event => ({ type: 'event', event })) }) },
    beginSubmission: () => ({ requestId: randomUUID(), abandon() {} }),
    async prompt(content: { text?: string }[], mode: string, _signal: AbortSignal, requestId: string) {
      face.requests.push(requestId)
      face.leftAt.push(performance.now())
      face.keyAtLeave.push(face.storage?.getItem(admissionKey) ?? null)
      await pause(after)
      h.admit(requestId, content.find(part => part.text)?.text ?? '', mode)
      return { ok: true }
    }
  }
  return face
}

// ---- the page: DSH's draft writes, the preload mirror and the realm ledger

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
// published draft snapshot is written synchronously; a sent draft is written
// back empty only after the Host accepted it.
const draftKey = 'dsh.conversation.A'
const persistDraft = (storage: Area, text: string) =>
  storage.setItem(
    draftKey,
    JSON.stringify({ draft: { text, references: [] }, view: null, viewRequest: null })
  )
// What DSH's readConversationDraft hands the composer after a restart.
const restoredDraft = (storage: Area) => {
  const raw = storage.getItem(draftKey)
  return raw === null ? '' : ((JSON.parse(raw).draft?.text as string | undefined) ?? '')
}
// The preload, cut verbatim from src/main/harness.ts. A page bridge, when the
// harness exposes one to the hosted page, is cut from the same file.
const harness = await readFile(new URL('../src/main/harness.ts', import.meta.url), 'utf8')
const wiring = take(harness, '  const drafts = mirrorClientState({', '  // As in upstream')
const preload = new Function(
  'mirrorClientState',
  'clientStateChannel',
  'ipcRenderer',
  'localStorage',
  'document',
  'addEventListener',
  'setInterval',
  wiring + '\nreturn drafts'
)
const bridgeLine = /\n {4}admissionSaved: (.+),\n/.exec(harness)?.[1]
const bridgeFor = bridgeLine
  ? (new Function('drafts', 'return ' + bridgeLine) as (drafts: unknown) => () => Promise<unknown>)
  : undefined

// Electron's IPC between this page's preload and its ClientMirror: messages
// are copied and delivered on a later turn, sendSync answers at once.
function wire() {
  const main = new Set<(event: { sender: unknown; returnValue: unknown }, message: unknown) => void>()
  const renderer = new Set<(event: unknown, message: unknown) => void>()
  const contents = {
    destroyed: false,
    send(channel: string, message: unknown) {
      if (channel !== clientStateChannel) return
      const copy = structuredClone(message)
      setImmediate(() => {
        if (!contents.destroyed) for (const fn of [...renderer]) fn({}, copy)
      })
    },
    isDestroyed: () => contents.destroyed,
    isCrashed: () => false
  }
  const ipcMain = {
    on: (_channel: string, fn: typeof main extends Set<infer F> ? F : never) => void main.add(fn),
    off: (_channel: string, fn: typeof main extends Set<infer F> ? F : never) => void main.delete(fn)
  }
  const ipcRenderer = {
    sendSync(_channel: string, message: unknown) {
      const event = { sender: contents, returnValue: undefined as unknown }
      for (const fn of [...main]) fn(event, structuredClone(message))
      return event.returnValue
    },
    send(_channel: string, message: unknown) {
      const copy = structuredClone(message)
      setImmediate(() => {
        for (const fn of [...main]) fn({ sender: contents, returnValue: undefined }, copy)
      })
    },
    on: (_channel: string, fn: (event: unknown, message: unknown) => void) => void renderer.add(fn)
  }
  // A message from some other page's renderer.
  const foreign = (message: unknown) => {
    for (const fn of [...main]) fn({ sender: {}, returnValue: undefined }, structuredClone(message))
  }
  return { contents, ipcMain, ipcRenderer, foreign }
}
const turns = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve))
}

// One native page of the account behind `link`, from its first document.
function boot(link: ClientLink, onCleanup: (dispose: () => void) => void) {
  const { contents, ipcMain, ipcRenderer } = wire()
  const mirror = new ClientMirror(link, contents, () => true, ipcMain as never)
  const storage = storageArea()
  const timers: NodeJS.Timeout[] = []
  // The process dies: no pagehide, no collect, no last save.
  const crash = () => {
    for (const id of timers) clearInterval(id)
    contents.destroyed = true
    mirror.dispose()
  }
  onCleanup(crash)
  const booted = performance.now()
  const drafts = preload(
    mirrorClientState,
    clientStateChannel,
    ipcRenderer,
    storage,
    { visibilityState: 'visible', addEventListener() {} },
    () => {},
    (fn: () => void, ms: number) => {
      const id = setInterval(fn, ms)
      timers.push(id)
      return id
    }
  )
  assert.ok(bridgeFor)
  const bridge = { admissionSaved: bridgeFor(drafts), draftSettled: () => drafts.settle() }
  const ledger = persistAdmissions(admissionLedger(), admissionRows, admissionText, storage, bridge)
  return { storage, ledger, booted, contents, crash, bridge, collect: () => mirror.collect() }
}

// ---- the account's encrypted store (main process), with a write log

// `held`: a gate inside the store's serialized write chain (fault injection;
// the order of writes is kept).
function codec(
  vault = { now: true },
  held = { gate: undefined as Promise<void> | undefined, waiting: 0 }
): CryptoStore {
  const key = randomBytes(32)
  return {
    isAsyncEncryptionAvailable: async () => vault.now,
    encryptStringAsync: async text => {
      if (held.gate) {
        held.waiting++
        await held.gate
      }
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      return Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()])
    },
    decryptStringAsync: async bytes => {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(-16))
      const result = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString()
      return { result, shouldReEncrypt: false }
    }
  }
}
type Written = { at: number; record: ClientRecord }
async function account(t: TestContext, options: { managed?: boolean } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'ag-test-'))
  const pages: (() => void)[] = []
  const benches: Workbench[] = []
  t.after(async () => {
    try {
      for (const dispose of pages) dispose()
    } finally {
      try {
        for (const bench of benches.toReversed()) await bench.close()
      } finally {
        await rm(folder, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  })
  const dir = join(folder, 'workspace')
  await mkdir(dir)
  const service = { owner: 100, device: '' }
  const origin = await site(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/v1/desktop/capabilities')
      res.end(JSON.stringify({ version: 1, pkce: 'S256', ...(options.managed ? { device_keys: true } : {}) }))
    else if (req.url === '/api/v1/desktop/token')
      res.end(
        JSON.stringify({
          ...grant(service.owner, 7),
          ...(options.managed ? { device_id: service.device, managed: true } : {})
        })
      )
    else if (req.url === '/api/v1/desktop/revoke') res.writeHead(204).end()
    else if (req.url === '/v1/models') res.end('{"data":[{"id":"A"}]}')
    else if (req.url === '/v1/usage') res.end('{"mode":"unrestricted","remaining":4,"balance":4}')
    else res.writeHead(500).end('{}')
  })
  const vault = { now: true }
  const held = { gate: undefined as Promise<void> | undefined, waiting: 0 }
  const store = new LocalStore(join(folder, 'private'), origin, codec(vault, held))
  // Hold the store's next writes until the returned function runs.
  const hold = () => {
    let open!: () => void
    held.gate = new Promise(resolve => (open = resolve))
    return () => {
      held.gate = undefined
      open()
    }
  }
  service.device = (await store.identity()).id
  // Completed client-state writes, in order: what the disk holds at any time.
  const writes: Written[] = []
  const save = store.saveClientState.bind(store)
  store.saveClientState = (owner: string, record: ClientRecord) => {
    const copy = structuredClone(record)
    const write = save(owner, record)
    write.then(
      () => writes.push({ at: performance.now(), record: copy }),
      () => {}
    )
    return write
  }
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
  await store.folder(String(service.owner), dir)
  await store.folder('101', dir)
  const start = async () => {
    const bench = new Workbench(host)
    benches.push(bench)
    await bench.init()
    return { bench, link: () => bench.clientState(bench.harness(dir, () => {}).connection) }
  }
  return {
    host,
    store,
    service,
    dir,
    vault,
    writes,
    start,
    hold,
    held,
    page: (link: ClientLink) => boot(link, dispose => pages.push(dispose))
  }
}

const TEXT = 'Write the synthetic quarterly summary, section X'
const draftOf = (record?: ClientRecord) => {
  const raw = record?.entries[draftKey]?.v
  return raw === undefined ? '' : ((JSON.parse(raw).draft?.text as string) ?? '')
}
const attemptOf = (record: ClientRecord | undefined, requestId: string) =>
  !!admissionRows(record?.entries[admissionKey]?.v)?.some(
    ([id, rows]: [string, { requestId: string }[]]) =>
      id === 'A' && rows.some(row => row.requestId === requestId)
  )
// The disk at time `at`: the last completed write.
const diskAt = (writes: Written[], at: number) => writes.filter(w => w.at <= at).at(-1)?.record
// How long after the prompt left the disk held the sent draft without its
// attempt: the crash window. 0 when the attempt was stored before it left.
function exposure(writes: Written[], leave: number, requestId: string) {
  const unsafe = (record?: ClientRecord) => draftOf(record) === TEXT && !attemptOf(record, requestId)
  if (!unsafe(diskAt(writes, leave)))
    return { window: 0, attemptStored: attemptOf(diskAt(writes, leave), requestId) }
  const next = writes.find(w => w.at > leave && !unsafe(w.record))
  return {
    window: next ? next.at - leave : Infinity,
    attemptStored: writes.some(w => w.at > leave && attemptOf(w.record, requestId))
  }
}

// Type the prompt, let F2 save it, send it at `phase` ms into the preload's
// 400 ms poll cycle, and keep running `observe` ms after it left.
async function sendAndWatch(
  t: TestContext,
  options: { phase?: number; after?: number; observe?: number; managed?: boolean; subagent?: boolean } = {}
) {
  const { phase = 30, after = 15, observe = 1500 } = options
  const acct = await account(t, options)
  const first = await acct.start()
  await first.bench.action({ type: 'login' })
  const page = acct.page(await first.link())
  const h = durable(options.subagent)
  const face = hostSession(h, after, options)
  face.storage = page.storage
  for (let i = 1; i <= TEXT.length; i += 4) {
    persistDraft(page.storage, TEXT.slice(0, i))
    await pause(30)
  }
  persistDraft(page.storage, TEXT)
  await pause(1000)
  assert.equal(draftOf(acct.writes.at(-1)?.record), TEXT, 'F2 saved the typed draft before the send')
  const into = (performance.now() - page.booted) % 400
  await pause((phase - into + 800) % 400)
  const pressed = performance.now()
  const result = await admitOnce(
    face,
    [{ type: 'text', text: TEXT }],
    'queue',
    undefined,
    face.beginSubmission(),
    {},
    () => composer(TEXT),
    page.ledger,
    15000
  )
  // DSH clears the sent draft once the Host accepted it.
  if (result.ok) persistDraft(page.storage, '')
  await pause(observe)
  page.crash()
  return { acct, first, h, face, page, result, pressed, leave: face.leftAt[0], requestId: face.requests[0] }
}

// After the crash: the account store as it was `delta` ms after the prompt
// left, a new app and Host process, and the restored page.
async function restartAt(t: TestContext, run: Awaited<ReturnType<typeof sendAndWatch>>, delta: number) {
  const { acct, first, h } = run
  const left = diskAt(acct.writes, run.leave + delta)
  await first.bench.close()
  await acct.store.saveClientState(String(acct.service.owner), left!)
  const again = await acct.start()
  const page = acct.page(await again.link())
  h.restart()
  return { page, left }
}

test('simulated process loss right after dispatch restores the acknowledged attempt and the Host keeps one turn', async t => {
  const run = await sendAndWatch(t, { phase: 30, after: 15 })
  assert.equal(run.result.ok, true)
  const { window, attemptStored } = exposure(run.acct.writes, run.leave, run.requestId)
  t.diagnostic(
    `crash window after the prompt left: ${window.toFixed(1)} ms; attempt ever stored: ${attemptStored}; ` +
      `handshake ${(run.leave - run.pressed).toFixed(1)} ms`
  )
  // Crash just after the prompt left (the Host has it; its receipt may be lost).
  const { page, left } = await restartAt(t, run, 1)
  const restored = restoredDraft(page.storage)
  const view = admissionView(page.ledger.snapshot('A'), 'plain')
  t.diagnostic(
    `restored: draft ${JSON.stringify(restored.slice(0, 18))}…, attempt ${attemptOf(left, run.requestId)}, held ${view.held}`
  )
  // The dock reads the Host's history before the user can act on the draft.
  const input = composer(restored)
  const notices: string[] = []
  const off = reconcileAdmissions({
    ledger: page.ledger,
    id: 'A',
    input,
    eventSource: {
      getSnapshot: () => ({ entries: run.h.events.map(event => ({ type: 'event', event })), change: {} }),
      subscribe: () => () => {}
    },
    inbox: undefined,
    conversation: undefined,
    notify: (value: string) => notices.push(value)
  })
  for (let i = 0; i < 40 && !notices.length; i++) await pause(5)
  off()
  // The user sends whatever the composer still shows.
  const shown = input.state.getSnapshot().draft
  const face = hostSession(run.h, 15)
  if (shown)
    await admitOnce(
      face,
      [{ type: 'text', text: shown }],
      'queue',
      undefined,
      face.beginSubmission(),
      {},
      () => input,
      page.ledger,
      15000
    )
  page.crash()
  t.diagnostic(`Host turns: ${JSON.stringify(run.h.texts().map(text => text.slice(0, 18) + '…'))}`)
  assert.equal(window, 0, 'the prompt left before the account store held its attempt')
  assert.equal(attemptOf(left, run.requestId), true)
  assert.equal(view.held, true)
  assert.deepEqual(notices, ['delivered'])
  assert.equal(shown, '')
  assert.deepEqual(run.h.texts(), [TEXT])
})

const sendNow = (
  face: ReturnType<typeof hostSession>,
  ledger: unknown,
  text: string,
  options: { mode?: string; signal?: AbortSignal; content?: unknown[] } = {}
) =>
  admitOnce(
    face,
    options.content ?? [{ type: 'text', text }],
    options.mode ?? 'queue',
    options.signal,
    face.beginSubmission(),
    {},
    () => composer(text),
    ledger,
    15000
  ) as Promise<{ ok: boolean; error?: { code: string } }>

test('vault unavailable: refused before the Host with a clear review; one explicit send goes out, still tracked; nothing blocks for good', async t => {
  const acct = await account(t)
  const first = await acct.start()
  await first.bench.action({ type: 'login' })
  const page = acct.page(await first.link())
  const h = durable()
  const face = hostSession(h, 5)
  persistDraft(page.storage, TEXT)
  acct.vault.now = false
  const refused = await sendNow(face, page.ledger, TEXT)
  assert.equal(refused.error?.code, 'ag/admission-unsaved')
  assert.deepEqual(face.requests, [])
  assert.equal(page.ledger.snapshot('A').review?.kind, 'storage')
  assert.equal(page.storage.getItem(admissionKey), null)
  // The draft stays where it was; F2 reports the vault too.
  assert.equal(restoredDraft(page.storage), TEXT)
  assert.equal(first.bench.state.issue, 'storage')
  // Cancel: the next send asks the store again.
  page.ledger.dismiss('A')
  assert.equal((await sendNow(face, page.ledger, TEXT)).error?.code, 'ag/admission-unsaved')
  // Explicit "send without the record": this one prompt, tracked in this realm.
  page.ledger.release('A')
  assert.equal((await sendNow(face, page.ledger, TEXT)).ok, true)
  assert.deepEqual(h.texts(), [TEXT])
  assert.equal((await sendNow(face, page.ledger, 'Synthetic follow-up')).error?.code, 'ag/admission-unsaved')
  // The vault is back: confirmed, and it goes out.
  acct.vault.now = true
  page.ledger.dismiss('A')
  assert.equal((await sendNow(face, page.ledger, 'Synthetic follow-up')).ok, true)
  assert.deepEqual(h.texts(), [TEXT, 'Synthetic follow-up'])
  page.crash()
})

test('managed identity: the send neither writes nor waits for a store write, and no attempt is ever kept', async t => {
  const acct = await account(t, { managed: true })
  const first = await acct.start()
  await first.bench.action({ type: 'login' })
  const page = acct.page(await first.link())
  const h = durable()
  const face = hostSession(h, 5)
  face.storage = page.storage
  persistDraft(page.storage, TEXT)
  await pause(900)
  const pressed = performance.now()
  assert.equal((await sendNow(face, page.ledger, TEXT)).ok, true)
  assert.equal(acct.writes.filter(w => w.at > pressed && w.at <= face.leftAt[0]).length, 0)
  assert.ok(face.keyAtLeave[0]?.includes(face.requests[0]))
  await pause(900)
  page.crash()
  assert.ok(acct.writes.length > 0)
  assert.ok(acct.writes.every(w => !Object.hasOwn(w.record.entries, admissionKey)))
})

test('sign-out during the handshake: refused, nothing leaves, and the next account never sees the attempt', async t => {
  const acct = await account(t)
  const first = await acct.start()
  await first.bench.action({ type: 'login' })
  const page = acct.page(await first.link())
  const face = hostSession(durable(), 5)
  const release = acct.hold()
  const sending = sendNow(face, page.ledger, TEXT)
  for (let i = 0; i < 200 && !acct.held.waiting; i++) await pause(2)
  assert.ok(acct.held.waiting > 0)
  // Sign-out ends this account's client state at once, mid-write.
  const out = first.bench.action({ type: 'logout' })
  release()
  await out
  const result = await sending
  assert.equal(result.error?.code, 'ag/admission-unsaved')
  assert.deepEqual(face.requests, [])
  acct.service.owner = 101
  await first.bench.action({ type: 'login' })
  assert.equal((await first.link()).seed()?.[admissionKey], undefined)
  page.crash()
})

test('fail closed: a foreign, malformed, thrown or late answer, or a page key that misses the attempt, never lets the prompt leave', async () => {
  const answers: [string, () => Promise<unknown>][] = [
    ['another value', async () => ({ state: 'saved', value: '{"v":1}' })],
    ['an unknown state', async () => ({ state: 'ok', value: null })],
    ['not an object', async () => 'saved'],
    ['nothing', async () => undefined],
    ['a throw', async () => Promise.reject(Error('synthetic'))],
    ['no answer', () => new Promise(() => {})]
  ]
  for (const [name, admissionSaved] of answers) {
    const storage = storageArea()
    const ledger = persistAdmissions(
      admissionLedger(),
      admissionRows,
      admissionText,
      storage,
      { admissionSaved },
      40
    )
    const face = hostSession(durable(), 1)
    const result = await sendNow(face, ledger, 'Synthetic ' + name)
    assert.equal(result.error?.code, 'ag/admission-unsaved', name)
    assert.deepEqual(face.requests, [], name)
    assert.equal(storage.getItem(admissionKey), null, name)
    assert.equal(ledger.snapshot('A').review?.kind, 'storage', name)
  }
  // The page key could not be written: the store is not even asked.
  let asked = 0
  const full = { ...storageArea(), setItem: () => assert.fail('quota') }
  const ledger = persistAdmissions(admissionLedger(), admissionRows, admissionText, full, {
    admissionSaved: async () => (asked++, { state: 'saved', value: null })
  })
  const face = hostSession(durable(), 1)
  assert.equal((await sendNow(face, ledger, 'Synthetic quota')).error?.code, 'ag/admission-unsaved')
  assert.deepEqual([asked, face.requests.length], [0, 0])
  // Without the AG preload there is no account mirror: nothing changes.
  const plain = persistAdmissions(admissionLedger(), admissionRows, admissionText, storageArea())
  assert.equal(await plain.durable(), 'none')
  assert.equal((await sendNow(hostSession(durable(), 1), plain, 'Synthetic plain page')).ok, true)
})

test('every tracked send waits for the store: plain text, an attachment, queue and steer, a subagent continuation', async () => {
  const flows: [string, unknown[], string, boolean][] = [
    ['plain', [{ type: 'text', text: 'Synthetic plain' }], 'queue', false],
    ['steer', [{ type: 'text', text: 'Synthetic steer' }], 'steer', false],
    [
      'attachment',
      [
        { type: 'file', receiptId: 'r1' },
        { type: 'text', text: 'Synthetic with a file' }
      ],
      'queue',
      false
    ],
    ['subagent', [{ type: 'text', text: 'Synthetic child' }], 'queue', true]
  ]
  for (const [name, content, mode, subagent] of flows) {
    const storage = storageArea()
    const order: string[] = []
    const ledger = persistAdmissions(admissionLedger(), admissionRows, admissionText, storage, {
      admissionSaved: async () => (
        order.push('saved'),
        { state: 'saved', value: storage.getItem(admissionKey) }
      )
    })
    const face = hostSession(durable(subagent), 1, { subagent })
    face.storage = storage
    const prompt = face.prompt
    face.prompt = (...args) => (order.push('left'), prompt(...args))
    assert.equal((await sendNow(face, ledger, name, { mode, content })).ok, true, name)
    assert.deepEqual(order, ['saved', 'left'], name)
    assert.ok(face.keyAtLeave[0]?.includes(face.requests[0]), name)
  }
})

test('released while the store confirms: nothing leaves, nothing stays tracked, no review', async () => {
  const storage = storageArea()
  const stop = new AbortController()
  const ledger = persistAdmissions(admissionLedger(), admissionRows, admissionText, storage, {
    admissionSaved: async () => (stop.abort(), { state: 'saved', value: storage.getItem(admissionKey) })
  })
  const face = hostSession(durable(), 1)
  const result = await sendNow(face, ledger, 'Synthetic released', { signal: stop.signal })
  assert.equal(result.error?.code, 'ag/admission-cancelled')
  assert.deepEqual(face.requests, [])
  assert.equal(storage.getItem(admissionKey), null)
  assert.deepEqual(ledger.snapshot('A'), { records: [], review: undefined })
})

test('main side: only the page own seeded mirror answers, and "saved" only for the exact value its report carried', async () => {
  const asked: (string | null)[] = []
  const link: ClientLink = {
    seed: () => ({}),
    apply() {},
    watch: () => () => {},
    flush: async () => {},
    save: async value => (asked.push(value), 'saved')
  }
  const { contents, ipcMain, ipcRenderer, foreign } = wire()
  new ClientMirror(link, contents, () => true, ipcMain as never)
  const replies: unknown[] = []
  ipcRenderer.on(clientStateChannel, (_event, message) => replies.push(message))
  const ask = async (message: Record<string, unknown>) => {
    replies.length = 0
    ipcRenderer.send(clientStateChannel, { type: 'state', ...message })
    await turns()
    return replies
  }
  assert.deepEqual(await ask({ entries: {}, save: 1 }), [{ type: 'saved', id: 1, state: 'failed' }])
  ipcRenderer.sendSync(clientStateChannel, { type: 'seed' })
  assert.deepEqual(await ask({ save: 2 }), [{ type: 'saved', id: 2, state: 'failed' }])
  assert.deepEqual(await ask({ entries: { [admissionKey]: 5 }, save: 3 }), [
    { type: 'saved', id: 3, state: 'failed' }
  ])
  assert.deepEqual(await ask({ entries: { [admissionKey]: 'x' }, save: 4 }), [
    { type: 'saved', id: 4, state: 'saved' }
  ])
  assert.deepEqual(await ask({ entries: {}, save: 5 }), [{ type: 'saved', id: 5, state: 'saved' }])
  assert.deepEqual(asked, ['x', null])
  // Another page's report is not this mirror's to answer.
  replies.length = 0
  foreign({ type: 'state', entries: { [admissionKey]: 'y' }, save: 6 })
  await turns()
  assert.deepEqual([replies, asked.length], [[], 2])
  // A link without the handshake never confirms anything.
  const old = wire()
  new ClientMirror(
    { seed: () => ({}), apply() {}, watch: () => () => {}, flush: async () => {} },
    old.contents,
    () => true,
    old.ipcMain as never
  )
  const seen: unknown[] = []
  old.ipcRenderer.on(clientStateChannel, (_event, message) => seen.push(message))
  old.ipcRenderer.sendSync(clientStateChannel, { type: 'seed' })
  old.ipcRenderer.send(clientStateChannel, { type: 'state', entries: {}, save: 7 })
  await turns()
  assert.deepEqual(seen, [{ type: 'saved', id: 7, state: 'failed' }])
})

test('preload side: unknown, late or malformed answers fail, and a page without the account entries confirms nothing', async () => {
  const sent: unknown[] = []
  let receive: (message: unknown) => void = () => {}
  const mirror = mirrorClientState({
    storage: storageArea({ [admissionKey]: 'v' }),
    seed: () => ({}),
    send: message => sent.push(message),
    listen: fn => (receive = fn),
    watch: () => {}
  })
  const first = mirror.save(30)
  const { save: id } = sent.at(-1) as { save: number }
  receive({ type: 'saved', id: id + 1, state: 'saved' })
  receive({ type: 'saved', id, state: 'bogus' })
  assert.deepEqual(await first, { state: 'failed', value: 'v' })
  assert.deepEqual(await mirror.save(30), { state: 'failed', value: 'v' })
  const second = mirror.save(30)
  receive({ type: 'saved', id: (sent.at(-1) as { save: number }).save, state: 'saved' })
  assert.deepEqual(await second, { state: 'saved', value: 'v' })
  const unseeded = mirrorClientState({
    storage: storageArea(),
    seed: () => null,
    send: () => assert.fail('an unseeded page reports nothing'),
    listen: () => {},
    watch: () => {}
  })
  assert.deepEqual(await unseeded.save(), { state: 'failed', value: null })
})

test('no cost per keystroke: typing never asks the store; drafts are saved by the 400 ms poll as before', async t => {
  const acct = await account(t)
  const first = await acct.start()
  await first.bench.action({ type: 'login' })
  const link = await first.link()
  let asked = 0
  const save = link.save!
  link.save = value => (asked++, save(value))
  const page = acct.page(link)
  const start = performance.now()
  for (let i = 1; i <= 60; i++) {
    persistDraft(page.storage, TEXT.slice(0, (i % TEXT.length) + 1))
    await pause(30)
  }
  const typed = performance.now() - start
  await pause(800)
  page.crash()
  assert.equal(asked, 0)
  assert.ok(acct.writes.length <= Math.ceil((typed + 800) / 400) + 1, String(acct.writes.length))
})

test('a handoff waits for encrypted storage and reuses the same ID after simulated process loss', async t => {
  const acct = await account(t)
  const first = await acct.start()
  await first.bench.action({ type: 'login' })
  const page = acct.page(await first.link())
  const h = durable()
  const target = hostSession(h, 1)
  const release = acct.hold()
  const handoff = handoffOnce(target, TEXT, page.ledger)
  try {
    for (let i = 0; i < 200 && !acct.held.waiting; i++) await pause(2)
    assert.ok(acct.held.waiting)
    assert.deepEqual(target.requests, [])
    assert.equal((await handoffOnce(target, TEXT, page.ledger)).error.code, 'ag/admission-pending')
  } finally {
    release()
  }
  assert.equal((await handoff).ok, true)
  const [id] = target.requests
  const saved = diskAt(acct.writes, target.leftAt[0])
  assert.ok(attemptOf(saved, id))
  // Restart from precisely the durable state at dispatch, without a receipt.
  page.crash()
  await first.bench.close()
  await acct.store.saveClientState('100', saved!)
  h.restart()
  const second = await acct.start()
  const again = acct.page(await second.link())
  assert.equal((await handoffOnce(target, TEXT, again.ledger)).ok, true)
  assert.deepEqual(target.requests, [id, id])
  assert.deepEqual(h.texts(), [TEXT])
})

for (const close of ['collect', 'process loss']) {
  test(
    'leaving before acceptance clears the encrypted draft on ' + close + ' and preserves the other session',
    async t => {
      const acct = await account(t)
      const first = await acct.start()
      await first.bench.action({ type: 'login' })
      const page = acct.page(await first.link())
      const shell = session()
      const leave = mount(shell, draft => persistDraft(page.storage, draft.text))
      const unrelated = JSON.stringify({ draft: { text: 'Keep this edit', references: [] } })
      page.storage.setItem('dsh.conversation.B', unrelated)
      shell.edit(TEXT)
      const detach = resumeDraft(
        { state: shell.state, setDraft: text => shell.edit(text) },
        async () => '',
        async () => {},
        () => assert.fail('unexpected draft warning'),
        { id: 'A', settled: page.bridge.draftSettled }
      )
      await turns()
      shell.enter()
      const h = durable()
      const face = hostSession(h, 1)
      const prompt = face.prompt
      face.prompt = (...args) => {
        // The request has left. The user switches views before acceptance.
        leave()
        detach()
        return prompt(...args)
      }
      const result = await sendNow(face, page.ledger, TEXT)
      assert.equal(result.ok, true)
      const onSend = diskAt(acct.writes, face.leftAt[0])
      assert.equal(draftOf(onSend), TEXT)
      assert.ok(attemptOf(onSend, face.requests[0]))
      shell.accept()
      if (close === 'collect') {
        await page.collect()
        await first.bench.close()
      } else {
        // No collect or final flush. Reopen the state of the first completed
        // encrypted write after acceptance.
        for (let i = 0; i < 200 && acct.writes.length < 2; i++) await pause(2)
        page.crash()
      }
      const left = acct.writes.find(w => w.at > face.leftAt[0])?.record
      assert.ok(left)
      assert.equal(draftOf(left), '')
      assert.equal(left.entries[admissionKey], undefined)
      if (close === 'process loss') {
        await first.bench.close()
        await acct.store.saveClientState('100', left)
      }
      const next = await acct.start()
      const again = acct.page(await next.link())
      assert.equal(restoredDraft(again.storage), '')
      assert.equal(again.storage.getItem('dsh.conversation.B'), unrelated)
      assert.deepEqual(h.texts(), [TEXT])
    }
  )
}

test('failed writes cannot approve a different send, mode or a later attempt', async () => {
  const ledger = persistAdmissions(admissionLedger(), admissionRows, admissionText, storageArea(), {
    admissionSaved: async () => ({ state: 'failed' })
  })
  const face = hostSession(durable(), 1)
  const refuse = async (text: string, mode = 'queue') => {
    assert.equal((await sendNow(face, ledger, text, { mode })).error?.code, 'ag/admission-unsaved')
  }
  await refuse(TEXT)
  ledger.release('A')
  await refuse('edited')
  ledger.release('A')
  await refuse('edited', 'steer')
  const revoke = ledger.release('A')
  revoke()
  await refuse('edited', 'steer')
  assert.deepEqual(face.requests, [])
  ledger.release('A')
  assert.ok((await sendNow(face, ledger, 'edited', { mode: 'steer' })).ok)
  await refuse('edited', 'steer')
  assert.equal(face.requests.length, 1)
})
