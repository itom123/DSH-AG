// F9 after the page: unconfirmed sends across reloads, workspace switches and
// restarts, admissions outside the loaded history window, a full ledger, and
// the account, sign-out, vault and identity boundaries of the stored records.
//
// The Host side is the installed DSH code itself: hasPromptRequest (the
// request-ID check of dsh-api-session-controller commands.ts), history and
// paginate (its history pages) are taken verbatim from the installed
// lib/index.js and run over a synthetic durable log with the real
// @deepseek-ai/dsh-session helpers. Receipts are offline and synthetic.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { transform } from 'esbuild'
import {
  area,
  BOUND,
  chat,
  composer,
  durable,
  installed,
  records,
  send,
  type Area,
  type Durable,
  type Ledger
} from './admission-kit.ts'
import { ClientState, clientKey, clientLimits, clientValue } from '../src/main/client-state.ts'
import { checksum } from '../src/main/files.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { nonce, parseSession } from '../src/main/client.ts'
import { grant, scratch, site } from './fixture.ts'

const script = '../scripts/workbench-ui.mjs'
const { admitOnce, continueOnce, realmLedger, supportEntries } = await import(script)
const native = '../src/native/admission.mjs'
const { admissionLedger, admissionView, admittedSince, deliveredIds, draftInput, reconcileAdmissions } =
  await import(native)
const stored = '../src/native/admission-store.mjs'
const {
  admissionKey,
  admissionLink,
  admissionRows,
  admissionState,
  admissionText,
  persistAdmissions,
  personalIdentity
} = await import(stored)

// One renderer realm: its page storage and the ledger it restores from it.
function page(storage: Area = area()) {
  return {
    storage,
    ledger: persistAdmissions(admissionLedger(), admissionRows, admissionText, storage) as Ledger
  }
}
// F2 hands the next realm exactly what the closing page held.
const relaunch = (storage: Area) => page(area(Object.fromEntries(storage.map)))
const settled = async (h: Durable, count: number) => {
  for (let i = 0; i < 50 && h.texts().length < count; i++) await pause(10)
  assert.equal(h.texts().length, count)
}

test('installed Host, verbatim: a restarted Host still refuses a request ID from before the restart', () => {
  const h = durable()
  const id = randomUUID()
  assert.equal(h.admit(id, 'synthetic prompt'), true)
  h.turn(3)
  h.restart()
  // A new process scans the whole durable log from offset 0.
  assert.equal(h.knows(id), true)
  assert.equal(h.admit(id, 'synthetic prompt'), false)
  // The counterexample: the same words under a fresh ID are a second turn.
  assert.equal(h.admit(randomUUID(), 'synthetic prompt'), true)
  assert.deepEqual(h.texts(), ['synthetic prompt', 'synthetic prompt'])
  // A fork copy is not a request of the child (inheritedEventCount).
  const child = { seq: h.events.length, inheritedEventCount: h.events.length, snapshotEvents: () => h.events }
  assert.equal(installed.hasPromptRequest.call({ promptReceipts: new WeakMap() }, child, id), false)
})

test('restart: an unconfirmed send comes back from the page key and the resend stays one turn', async () => {
  const h = durable()
  const first = page()
  const face = chat(h)
  face.next(BOUND * 2)
  assert.equal(await send(face, 'Write X', first.ledger), 'kept')
  await settled(h, 1)
  // Quit and relaunch: a new realm and Host process, the same durable log.
  h.restart()
  const again = relaunch(first.storage)
  assert.equal(records(again.ledger)[0].requestId, face.requests[0])
  assert.equal(admissionView(again.ledger.snapshot('A'), 'plain').held, true)
  // Another prompt and Continue generating wait for an explicit review.
  assert.equal(await send(face, 'Write Y', again.ledger), 'refused')
  const resume = { sessionId: 'A', prompt: async () => ({ ok: true }) }
  assert.equal(
    (await continueOnce(resume, 'queue', undefined, again.ledger)).error.code,
    'ag/admission-unconfirmed'
  )
  // The restored draft, unchanged: the same ID, and the Host keeps one copy.
  assert.equal(await send(face, 'Write X', again.ledger), 'sent')
  assert.equal(face.requests.at(-1), face.requests[0])
  assert.deepEqual(h.texts(), ['Write X'])
  assert.equal(records(again.ledger).length, 0)
  assert.equal(again.storage.getItem(admissionKey), null)
})

test('counterexample: a ledger that lives only in the page forgets across a restart and bills twice', async () => {
  const h = durable()
  const face = chat(h)
  face.next(BOUND * 2)
  assert.equal(await send(face, 'Write X', admissionLedger()), 'kept')
  await settled(h, 1)
  h.restart()
  assert.equal(await send(face, 'Write X', admissionLedger()), 'sent')
  assert.notEqual(face.requests[1], face.requests[0])
  assert.deepEqual(h.texts(), ['Write X', 'Write X'])
})

// The window closes while the receipt is pending: F2 collects the page key,
// the Host admits while it stops, and the receipt never comes back.
async function closeMidReceipt(ledgerFor: (realm: ReturnType<typeof page>) => Ledger) {
  const h = durable()
  const first = page()
  const face = chat(h)
  face.storage = first.storage
  face.next('hang')
  const pending = send(face, 'Write X', ledgerFor(first))
  for (let i = 0; i < 50 && !face.requests.length; i++) await pause(1)
  const collected = Object.fromEntries(first.storage.map)
  face.release()
  await pending
  h.restart()
  const again = page(area(collected))
  return { h, face, again, atSend: face.stored[0] }
}

test('shutdown race: the attempt is stored before the prompt leaves and survives a close mid-receipt', async () => {
  const { h, face, again, atSend } = await closeMidReceipt(realm => realm.ledger)
  const [[session, [row]]] = admissionRows(atSend)
  assert.equal(session, 'A')
  assert.equal(row.requestId, face.requests[0])
  assert.equal(row.released, false)
  assert.equal(records(again.ledger)[0].requestId, face.requests[0])
  assert.equal(admissionView(again.ledger.snapshot('A'), 'plain').held, true)
  assert.equal(await send(face, 'Write X', again.ledger), 'sent')
  assert.deepEqual(h.texts(), ['Write X'])
  // While the receipt is pending the dock sees nothing: no flicker per send.
  const live = page()
  const quiet = chat(durable())
  quiet.next('hang')
  const pending = send(quiet, 'Write Z', live.ledger)
  for (let i = 0; i < 50 && !quiet.requests.length; i++) await pause(1)
  assert.equal(live.ledger.snapshot('A'), live.ledger.snapshot('B'))
  assert.ok(live.storage.getItem(admissionKey))
  quiet.release()
  assert.equal(await pending, 'kept')
})

test('cut off by the close: after a restart the delivered prompt is recognised and its restored draft cleared', async () => {
  const { h, again } = await closeMidReceipt(realm => realm.ledger)
  const [record] = records(again.ledger)
  assert.equal(typeof record.draft?.text, 'string')
  // F2 gave the composer the unchanged draft back; the admission is in view.
  const input = composer('Write X')
  const notices: string[] = []
  const off = reconcileAdmissions({
    ledger: again.ledger,
    id: 'A',
    input,
    eventSource: {
      getSnapshot: () => ({ entries: h.events.map(event => ({ type: 'event', event })), change: {} }),
      subscribe: () => () => {}
    },
    inbox: undefined,
    conversation: undefined,
    notify: (x: string) => notices.push(x)
  })
  for (let i = 0; i < 50 && !notices.length; i++) await pause(5)
  off()
  assert.deepEqual(notices, ['delivered'])
  assert.equal(input.state.getSnapshot().draft, '')
  assert.equal(again.storage.getItem(admissionKey), null)
  // An edited restored draft is reported, never cleared.
  const other = await closeMidReceipt(realm => realm.ledger)
  const edited = composer('Write X, then Y')
  const seen: string[] = []
  const stop = reconcileAdmissions({
    ledger: other.again.ledger,
    id: 'A',
    input: edited,
    eventSource: {
      getSnapshot: () => ({ entries: other.h.events.map(event => ({ type: 'event', event })), change: {} }),
      subscribe: () => () => {}
    },
    inbox: undefined,
    conversation: undefined,
    notify: (x: string) => seen.push(x)
  })
  for (let i = 0; i < 50 && !seen.length; i++) await pause(5)
  stop()
  assert.deepEqual(seen, ['late'])
  assert.equal(edited.state.getSnapshot().draft, 'Write X, then Y')
})

test('counterexample: recorded only at its receipt, a send that was cut off by the close bills twice', async () => {
  // Simulate the old receipt-only path without either write-ahead step.
  // Removing begin alone now cancels dispatch at the acknowledgement guard.
  const { h, face, again, atSend } = await closeMidReceipt(realm => ({
    ...realm.ledger,
    begin() {},
    durable: undefined
  }))
  assert.equal(face.requests.length, 1)
  assert.equal(atSend, null)
  assert.deepEqual(records(again.ledger), [])
  assert.equal(await send(face, 'Write X', again.ledger), 'sent')
  assert.deepEqual(h.texts(), ['Write X', 'Write X'])
})

test('reload and workspace switch restore the same records; an acknowledged resend clears every copy', async () => {
  const h = durable()
  const first = page()
  const face = chat(h)
  face.next('lost')
  assert.equal(await send(face, 'Write X', first.ledger), 'kept')
  // Reload: the same partition storage, a new realm.
  const reloaded = page(first.storage)
  assert.equal(records(reloaded.ledger).length, 1)
  // Workspace switch: a new partition seeded from the collected copy.
  const switched = relaunch(reloaded.storage)
  assert.equal(records(switched.ledger).length, 1)
  assert.equal(await send(face, 'Write X', switched.ledger), 'sent')
  assert.equal(switched.storage.getItem(admissionKey), null)
  assert.equal(records(relaunch(switched.storage).ledger).length, 0)
  assert.deepEqual(h.texts(), ['Write X'])
})

test('subagent: a restored record never shares its ID, every resend after a restart needs review', async () => {
  const h = durable(true)
  const first = page()
  const face = chat(h, 'child', { subagent: true })
  face.next(BOUND * 2)
  assert.equal(await send(face, 'go on', first.ledger), 'kept')
  await settled(h, 1)
  const again = relaunch(first.storage)
  assert.equal(records(again.ledger, 'child')[0].deduped, false)
  assert.equal(admissionView(again.ledger.snapshot('child'), 'plain').resend, undefined)
  assert.equal(await send(face, 'go on', again.ledger), 'refused')
  assert.equal(face.requests.length, 1)
  again.ledger.release('child')
  assert.equal(await send(face, 'go on', again.ledger), 'sent')
  assert.notEqual(face.requests[1], face.requests[0])
  // The Host does not deduplicate here: an explicit review, an explicit copy.
  assert.deepEqual(h.texts(), ['go on', 'go on'])
})

test('time bounds: an answer inside the receipt bound tracks nothing, one past it keeps its time and floor', async () => {
  const h = durable()
  const { ledger, storage } = page()
  const face = chat(h)
  face.next(BOUND / 4)
  assert.equal(await send(face, 'x', ledger), 'sent')
  assert.equal(storage.getItem(admissionKey), null)
  const floor = h.events.length - 1
  const before = Date.now()
  face.next(BOUND * 2)
  assert.equal(await send(face, 'y', ledger), 'kept')
  const [record] = records(ledger)
  assert.ok(record.at >= before && record.at <= Date.now())
  assert.equal(record.floor, floor)
  await settled(h, 2)
  // The late admission (its Inbox splice) is the first event after that floor.
  assert.equal(h.events.find(event => deliveredIds([{ event }]).has(record.requestId))?.seq, floor + 1)
  const [[, [row]]] = admissionRows(storage.getItem(admissionKey))
  assert.deepEqual([row.at, row.floor], [record.at, record.floor])
  // Restored, the record keeps both.
  const [kept] = records(relaunch(storage).ledger)
  assert.deepEqual([kept.at, kept.floor], [record.at, record.floor])
  assert.match(String(admitOnce), /ms = 15000\s*\)/)
})

// ---- admissions outside the loaded window

test('outside the window: the loaded window misses a late admission, the Host history settles it', async () => {
  const h = durable()
  const first = page()
  const face = chat(h, 'A', { window: 6 })
  h.turn(2)
  face.next(BOUND * 2)
  assert.equal(await send(face, 'Write X', first.ledger, composer('Write X')), 'kept')
  await settled(h, 1)
  // A long turn follows before the app is reopened.
  for (let n = 0; n < 40; n++) h.turn(5)
  h.restart()
  const again = relaunch(first.storage)
  const [record] = records(again.ledger)
  // Counterexample: the window the client loads after a restart.
  const window = face.eventSource.getSnapshot().entries
  assert.equal(deliveredIds(window).has(record.requestId), false)
  // The draft F2 restored, unchanged.
  const input = composer('Write X')
  const notices: string[] = []
  const off = reconcileAdmissions({
    ledger: again.ledger,
    id: 'A',
    input,
    eventSource: { getSnapshot: () => ({ entries: window, change: {} }), subscribe: () => () => {} },
    inbox: undefined,
    conversation: undefined,
    notify: (x: string) => notices.push(x),
    history: (wanted: Set<string>, floor: number, signal: AbortSignal) =>
      admittedSince(h.remote, { kind: 'session', sessionId: 'A' }, floor, wanted, signal, 8, 20)
  })
  for (let i = 0; i < 50 && !notices.length; i++) await pause(5)
  off()
  assert.deepEqual(notices, ['delivered'])
  assert.equal(input.state.getSnapshot().draft, '')
  assert.equal(records(again.ledger).length, 0)
  assert.equal(again.storage.getItem(admissionKey), null)
  assert.ok(h.remote.calls >= 2)
})

test('history pages: the floor ends the read, a page budget bounds it, and nothing is sent', async () => {
  const h = durable()
  h.turn(1)
  const floor = h.events.length - 1
  const id = randomUUID()
  h.admit(id, 'q')
  for (let n = 0; n < 30; n++) h.turn(2)
  const address = { kind: 'session', sessionId: 'A' }
  const before = h.texts().length
  // Enough pages: found, complete.
  const all = await admittedSince(h.remote, address, floor, new Set([id]), undefined, 8, 10)
  assert.deepEqual([[...all.found], all.complete], [[id], true])
  // An ID that was never admitted: the read stops at the floor, complete.
  const other = randomUUID()
  const absent = await admittedSince(h.remote, address, floor, new Set([other]), undefined, 8, 10)
  assert.deepEqual([[...absent.found], absent.complete], [[], true])
  // One page short of the floor: not proven either way.
  const short = await admittedSince(h.remote, address, floor, new Set([other]), undefined, 1, 10)
  assert.deepEqual([[...short.found], short.complete], [[], false])
  // An unknown floor (-1) reads to the first event.
  const start = await admittedSince(h.remote, address, -1, new Set([other]), undefined, 32, 10)
  assert.equal(start.complete, true)
  // A failed read proves nothing.
  const failed = await admittedSince({ page: async () => ({ ok: false }) }, address, floor, new Set([id]))
  assert.deepEqual([failed.found.size, failed.complete], [0, false])
  // Every read is pinned to one log end and only reads.
  assert.equal(h.texts().length, before)
  assert.ok(h.remote.addresses.every(a => a === address))
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(admittedSince(h.remote, address, floor, new Set([id]), aborted.signal))
})

// ---- a full ledger

test('full: 64 sessions with unconfirmed sends refuse a 65th before the Host, never evict, and ask', async () => {
  const h = durable()
  const { ledger, storage } = page()
  for (let n = 0; n < 64; n++) {
    const face = chat(h, 'S' + n)
    face.next('lost')
    assert.equal(await send(face, 'm' + n, ledger), 'kept')
  }
  const face = chat(h, 'S64')
  assert.equal(await send(face, 'one more', ledger), 'refused')
  assert.equal(face.requests.length, 0)
  assert.deepEqual(ledger.snapshot('S64').review, { mode: 'queue', kind: 'full' })
  // Every unconfirmed record is still there, also in the stored copy.
  assert.equal(admissionRows(storage.getItem(admissionKey)).length, 64)
  assert.deepEqual(
    records(ledger, 'S0').map(r => r.released),
    [false]
  )
  // Cancel, then the explicit choice: this one prompt goes out untracked.
  ledger.dismiss('S64')
  assert.equal(ledger.snapshot('S64').review, undefined)
  assert.equal(await send(face, 'one more', ledger), 'refused')
  ledger.release('S64')
  face.next('lost')
  assert.equal(await send(face, 'one more', ledger), 'kept')
  assert.equal(face.requests.length, 1)
  assert.equal(records(ledger, 'S64').length, 0)
  assert.equal(admissionRows(storage.getItem(admissionKey)).length, 64)
  // Asking again needs a new choice.
  assert.equal(await send(face, 'yet another', ledger), 'refused')
  // A session whose records are all released gives way to a new one.
  ledger.release('S0')
  const fresh = chat(h, 'S65')
  fresh.next('lost')
  assert.equal(await send(fresh, 'after release', ledger), 'kept')
  assert.equal(records(ledger, 'S0').length, 0)
  assert.equal(records(ledger, 'S65').length, 1)
  assert.equal(admissionRows(storage.getItem(admissionKey)).length, 64)
})

test('per session: released records give way, an unconfirmed one never, also after a restore', () => {
  const { ledger, storage } = page()
  const put = (n: number) =>
    ledger.settle(
      'A',
      { requestId: randomUUID(), digest: 'd'.repeat(63) + n.toString(16), mode: 'queue', deduped: true },
      'unknown'
    )
  for (let n = 0; n < 9; n++) {
    put(n)
    ledger.release('A')
  }
  put(9)
  const kept = records(ledger)
  assert.equal(kept.length, 8)
  assert.equal(kept.filter(r => !r.released).length, 1)
  const again = relaunch(storage)
  assert.deepEqual(
    records(again.ledger).map(r => [r.requestId, r.released]),
    kept.map(r => [r.requestId, r.released])
  )
})

// ---- what is stored

const secret = 'Account synthetic-customer-4417 password hunter2 balance 99.50'
test('stored form: only IDs, digests, flags, times and floors, in one canonical spelling', async () => {
  const { ledger, storage } = page()
  const h = durable()
  const face = chat(h)
  face.next('lost')
  const input = composer(secret, ['attachment-77'])
  const submission = face.beginSubmission()
  await admitOnce(
    face,
    [
      { type: 'file', receiptId: 'receipt-55' },
      { type: 'text', text: secret }
    ],
    'steer',
    undefined,
    submission,
    {},
    () => input,
    ledger,
    BOUND
  )
  const text = storage.getItem(admissionKey)!
  for (const leak of [
    'hunter2',
    'synthetic-customer-4417',
    '99.50',
    'attachment-77',
    'receipt-55',
    'password'
  ])
    assert.ok(!text.includes(leak), leak)
  assert.equal(admissionState(text), text)
  assert.equal(clientValue(admissionKey, text), text)
  const [[, [row]]] = admissionRows(text)
  assert.match(row.digest, /^[0-9a-f]{64}$/)
  // A draft with attachments is never matched after a restart.
  assert.equal(row.draft, undefined)
  assert.deepEqual(Object.keys(JSON.parse(text).sessions[0][1][0]), [
    'id',
    'digest',
    'mode',
    'deduped',
    'released',
    'checked',
    'at',
    'floor',
    'draft'
  ])
  // In memory the composer is held weakly, never as a strong reference.
  const [record] = records(ledger)
  assert.ok(record.draft?.input instanceof WeakRef)
  assert.equal(draftInput(record.draft), input.state)
  assert.ok(!Object.values(record.draft ?? {}).some(value => Object.is(value, input.state)))
})

test('stored form: anything else is refused on both sides, and a foreign value is replaced', () => {
  const id = randomUUID()
  const row = {
    id,
    digest: 'a'.repeat(64),
    mode: 'queue',
    deduped: true,
    released: false,
    checked: false,
    at: 1,
    floor: -1,
    draft: null
  }
  const doc = (rows: unknown[], extra: object = {}) =>
    JSON.stringify({ v: 1, sessions: [['A', rows]], ...extra })
  const good = doc([row])
  assert.equal(admissionState(good), good)
  assert.equal(clientKey(admissionKey), 'admission')
  for (const bad of [
    doc([{ ...row, note: secret }]),
    doc([{ ...row, id: secret }]),
    doc([{ ...row, id: id.toUpperCase() }]),
    doc([{ ...row, digest: 'A'.repeat(64) }]),
    doc([{ ...row, digest: secret }]),
    doc([{ ...row, draft: secret }]),
    doc([{ ...row, mode: 'shell' }]),
    doc([{ ...row, deduped: 'yes' }]),
    doc([{ ...row, digest: null }]),
    doc([{ ...row, at: -1 }]),
    doc([{ ...row, at: 1.5 }]),
    doc([{ ...row, floor: -2 }]),
    doc([row, row]),
    doc(Array.from({ length: 9 }, () => ({ ...row, id: randomUUID() }))),
    doc([]),
    doc([row], { text: secret }),
    JSON.stringify({ v: 2, sessions: [['A', [row]]] }),
    JSON.stringify({ v: 1, sessions: [['a b', [row]]] }),
    JSON.stringify({
      v: 1,
      sessions: [
        ['A', [row]],
        ['A', [{ ...row, id: randomUUID() }]]
      ]
    }),
    JSON.stringify({ v: 1, sessions: Array.from({ length: 65 }, (_, n) => ['S' + n, [row]]) }),
    JSON.stringify({ v: 1, sessions: [] }),
    // A valid document in another spelling.
    JSON.stringify({ sessions: [['A', [row]]], v: 1 }),
    good.replace('{', '{ '),
    '{"v":1',
    secret
  ]) {
    assert.equal(admissionState(bad), undefined, bad.slice(0, 80))
    assert.equal(clientValue(admissionKey, bad), undefined)
  }
  // The page replaces a foreign value with what it tracks (here: nothing).
  const storage = area({ [admissionKey]: doc([{ ...row, note: secret }]) })
  const { ledger } = page(storage)
  assert.equal(records(ledger).length, 0)
  assert.equal(storage.getItem(admissionKey), null)
  // A page without storage still tracks in memory.
  const bare = persistAdmissions(admissionLedger(), admissionRows, admissionText, {
    getItem() {
      throw new Error('denied')
    },
    setItem() {
      throw new Error('denied')
    },
    removeItem() {}
  })
  bare.settle('A', { requestId: id, digest: 'a'.repeat(64), mode: 'queue', deduped: true }, 'unknown')
  assert.equal(records(bare).length, 1)
})

test('weak composer handle: a closed session input is collectable while its record stays', async () => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  const { ledger } = page()
  const face = chat(durable())
  face.next('lost')
  let input: ReturnType<typeof composer> | undefined = composer('Write X', ['a1'])
  const collected = new Promise<void>(resolve => {
    const registry = new FinalizationRegistry(() => resolve())
    registry.register(input!.state, 'state')
    ;(globalThis as { __registry?: unknown }).__registry = registry
  })
  const submission = face.beginSubmission()
  const source = input
  await admitOnce(
    face,
    [{ type: 'text', text: 'Write X' }],
    'queue',
    undefined,
    submission,
    {},
    () => source,
    ledger,
    BOUND
  )
  input = undefined
  ;(source as unknown as { state: unknown }).state = undefined
  for (let i = 0; i < 20; i++) {
    gc()
    await pause(5)
    if (await Promise.race([collected.then(() => true), pause(5).then(() => false)])) break
  }
  assert.equal(await Promise.race([collected.then(() => true), pause(200).then(() => false)]), true)
  const [record] = records(ledger)
  assert.equal(draftInput(record.draft), undefined)
  assert.equal(record.draft?.attachments[0], 'a1')
  delete (globalThis as { __registry?: unknown }).__registry
})

test('the staged conversation client restores the same ledger the dock uses', async () => {
  const entry = supportEntries((text: string, match: string, updated: string, count = 1) => {
    assert.equal(text.split(match).length - 1, count, match)
    return text.split(match).join(updated)
  }).find(([name]: [string]) => name === 'dsh-client-ui-conversation')
  const original = await readFile(
    new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url),
    'utf8'
  )
  const staged: string = entry[2](original)
  const realm: string = realmLedger()
  assert.equal(staged.split(realm).length, 3)
  for (const name of ['persistAdmissions', 'admissionLedger', 'admissionRows', 'admissionText'])
    assert.equal(staged.split('function ' + name + '(').length, 3, name)
  await transform(staged, { loader: 'js', format: 'esm' })
  // The inlined copies restore and write the same page key.
  const storage = area()
  const make = new Function('globalThis', 'return ' + realm) as (scope: object) => Ledger
  const scope: { __agAdmissions?: Ledger; localStorage: Area } = { localStorage: storage }
  const first = make(scope)
  assert.equal(make(scope), first)
  first.settle(
    'A',
    { requestId: randomUUID(), digest: 'a'.repeat(64), mode: 'queue', deduped: true },
    'unknown'
  )
  assert.equal(records(page(storage).ledger).length, 1)
})

// ---- the account's encrypted store (main process)

function codec(available = { now: true }): CryptoStore {
  return {
    isAsyncEncryptionAvailable: async () => available.now,
    encryptStringAsync: async text => Buffer.from(text).reverse(),
    decryptStringAsync: async bytes => ({
      result: Buffer.from(bytes).reverse().toString(),
      shouldReEncrypt: false
    })
  }
}
async function account(t: TestContext, options: { managed?: boolean } = {}) {
  const folder = await scratch(t)
  const dir = join(folder, 'workspace')
  const profile = join(folder, 'private')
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
  const store = new LocalStore(profile, origin, codec(vault))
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
  await store.folder(String(service.owner), dir)
  await store.folder('101', dir)
  const location = async () => join(profile, 'local', (await readdir(join(profile, 'local')))[0])
  const file = async (owner: string) => join(await location(), 'client-' + checksum(owner))
  const plain = async (owner: string) =>
    Buffer.from(await readFile(await file(owner)))
      .reverse()
      .toString()
  return { bench, host, store, service, dir, vault, file, plain }
}
// A realm that tracks one unconfirmed send and reports its page key.
async function tracked() {
  const realm = page()
  const face = chat(durable())
  face.next('lost')
  await admitOnce(
    face,
    [{ type: 'text', text: secret }],
    'queue',
    undefined,
    face.beginSubmission(),
    {},
    () => composer(secret),
    realm.ledger,
    BOUND
  )
  return { value: realm.storage.getItem(admissionKey)!, id: face.requests[0] }
}
const exists = (path: string) =>
  readFile(path).then(
    () => true,
    () => false
  )

test('account store: kept across a restart, never in plaintext, never evicted for space', async t => {
  const { bench, host, dir, plain } = await account(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const link = await bench.clientState(bench.harness(dir, () => {}).connection)
  const { value, id } = await tracked()
  // Drafts that fill the account's 2 MiB budget, oldest first.
  const drafts: Record<string, string> = {}
  const body = 'y'.repeat(200 * 1024)
  for (let n = 0; n < 12; n++)
    drafts['dsh.conversation.d' + n] = JSON.stringify({ draft: { text: body + n, references: [] } })
  link.apply({ ...drafts, [admissionKey]: value })
  await link.flush()
  const saved = await plain('100')
  assert.ok(!saved.includes('hunter2') && !saved.includes('synthetic-customer-4417'))
  const entries = JSON.parse(saved).data.entries
  assert.equal(entries[admissionKey].v, value)
  assert.ok(!entries['dsh.conversation.d0'])
  assert.ok(JSON.stringify(entries).length <= clientLimits.total + 4096)
  await bench.close()
  const again = new Workbench(host)
  t.after(() => again.close())
  await again.init()
  const seed = (await again.clientState(again.harness(dir, () => {}).connection)).seed()!
  assert.equal(seed[admissionKey], value)
  assert.equal(records(page(area(seed)).ledger)[0].requestId, id)
})

test('account store: sign-out and a new authorization erase it, another account never sees it', async t => {
  const { bench, dir, file, service } = await account(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const link = await bench.clientState(bench.harness(dir, () => {}).connection)
  const { value } = await tracked()
  link.apply({ [admissionKey]: value })
  await link.flush()
  assert.ok(await exists(await file('100')))
  // Another account on this device starts empty.
  await bench.action({ type: 'logout' })
  assert.ok(!(await exists(await file('100'))))
  link.apply({ [admissionKey]: value })
  await link.flush()
  assert.ok(!(await exists(await file('100'))))
  service.owner = 101
  await bench.action({ type: 'login' })
  const other = await bench.clientState(bench.harness(dir, () => {}).connection)
  assert.deepEqual(other.seed(), {})
  // A record left by an earlier authorization of the same account is not offered.
  service.owner = 100
  await bench.action({ type: 'logout' })
  await bench.action({ type: 'login' })
  assert.deepEqual((await bench.clientState(bench.harness(dir, () => {}).connection)).seed(), {})
})

test('account store: an unavailable vault reports a storage issue and writes nothing', async t => {
  const { bench, dir, vault, file } = await account(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const link = await bench.clientState(bench.harness(dir, () => {}).connection)
  vault.now = false
  link.apply({ [admissionKey]: (await tracked()).value })
  await link.flush()
  assert.equal(bench.state.issue, 'storage')
  assert.ok(!(await exists(await file('100'))))
})

test('identity: a managed grant neither receives nor keeps personal unconfirmed sends', async t => {
  const { bench, dir, store, plain } = await account(t, { managed: true })
  const { value } = await tracked()
  await bench.init()
  await bench.action({ type: 'login' })
  const connection = bench.harness(dir, () => {}).connection
  assert.equal(connection.session.managed, true)
  // Personal state of this account that reached the store by another route
  // (today a new authorization erases it first).
  await store.saveClientState(
    '100',
    new ClientState({ entries: { [admissionKey]: { v: value, at: 1 } } }).record()
  )
  const link = await bench.clientState(connection)
  assert.equal(link.seed()?.[admissionKey], undefined)
  const layout = { 'dsh.layout.widths': JSON.stringify({ sidebar: 300, rightbar: null }) }
  link.apply({ ...layout, [admissionKey]: value })
  await link.flush()
  const entries = JSON.parse(await plain('100')).data.entries
  assert.deepEqual(Object.keys(entries), ['dsh.layout.widths'])
})

test('identity: only the fields of a personal grant pass; any other kind of identity is refused', () => {
  const personal = parseSession(grant())
  assert.equal(personalIdentity(personal), true)
  // Every field parseSession can return is a known personal field. A new
  // field fails here until someone decides whether it is still personal.
  const base = grant()
  const full = parseSession({
    ...base,
    device_id: 'a'.repeat(32),
    managed: false,
    image_group_ids: [1],
    wallets: [
      {
        group_id: 2,
        group_name: 'Other',
        group_platform: 'openai',
        key_id: 8,
        access_token: 'agd1.' + base.access_token.split('.')[1] + '.' + nonce()
      }
    ]
  })
  assert.deepEqual(Object.keys(full).sort(), [
    'access',
    'account',
    'deviceId',
    'imageGroupIds',
    'managed',
    'owner',
    'refresh',
    'renewAt',
    'wallets'
  ])
  assert.equal(personalIdentity(full), true)
  for (const identity of [
    { ...personal, managed: true },
    { ...personal, edition: 'managed' },
    { ...personal, tenant: 't1' },
    { ...personal, owner: 100 },
    null,
    'personal'
  ])
    assert.equal(personalIdentity(identity), false, JSON.stringify(identity))
  const applied: unknown[][] = []
  const watched: unknown[] = []
  const link = {
    seed: () => ({ [admissionKey]: 'x', other: 'y' }),
    apply: (entries: unknown, over?: unknown) => void applied.push([entries, over]),
    flush: async () => {},
    watch: (listener: (unsaved: string[]) => void) => {
      watched.push(listener)
      return () => {}
    }
  }
  assert.equal(admissionLink(personal, link), link)
  const withheld = admissionLink({ ...personal, managed: true }, link)
  assert.deepEqual(withheld.seed(), { other: 'y' })
  // Only the admission key is withheld: oversized draft keys and the
  // unsaved-draft status of the F2 mirror still reach a managed identity.
  withheld.apply({ [admissionKey]: 'x', other: 'y' }, ['dsh.conversation.big'])
  assert.deepEqual(applied, [[{ other: 'y' }, ['dsh.conversation.big']]])
  const listener = () => {}
  assert.equal(typeof withheld.watch(listener), 'function')
  assert.deepEqual(watched, [listener])
})
