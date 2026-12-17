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

test('a new unconfirmed send is urgent for the account record; settling or releasing it is not', () => {
  const state = new ClientState()
  const draft = JSON.stringify({ draft: { text: 'Write X', references: [] } })
  const key = (ledger: Ledger) => admissionText(ledger.export()) as string
  const { ledger } = realm()
  const attempt = (requestId: string) => ({ requestId, digest: 'a'.repeat(64), mode: 'queue', deduped: true })
  state.apply({ 'dsh.conversation.T': draft })
  assert.equal(state.urgent, false)
  const first = randomUUID()
  ledger.begin('T', { ...attempt(first), floor: 3 })
  state.apply({ 'dsh.conversation.T': draft, [admissionKey]: key(ledger) })
  assert.equal(state.urgent, true)
  // The receipt was lost: same request ID, now a record. Not new.
  ledger.settle('T', attempt(first), 'unknown')
  state.apply({ 'dsh.conversation.T': draft, [admissionKey]: key(ledger) })
  assert.equal(state.urgent, false)
  ledger.check('T')
  state.apply({ 'dsh.conversation.T': draft, [admissionKey]: key(ledger) })
  assert.equal(state.urgent, false)
  ledger.release('T')
  state.apply({ 'dsh.conversation.T': draft, [admissionKey]: key(ledger) })
  assert.equal(state.urgent, false)
  // Another send after the release is new again.
  ledger.begin('T', { ...attempt(randomUUID()), floor: 9 })
  state.apply({ 'dsh.conversation.T': draft, [admissionKey]: key(ledger) })
  assert.equal(state.urgent, true)
  // Settled away: the key goes, lazily. A sent draft is still urgent (F2).
  ledger.forget('T')
  assert.equal(admissionText(ledger.export()), null)
  state.apply({ 'dsh.conversation.T': draft })
  assert.equal(state.urgent, false)
  state.apply({})
  assert.equal(state.urgent, true)
})

test('the account record stays within its 2 MiB encrypted bound with the largest admission key, which is never evicted', () => {
  // The largest page key the grammar allows: 64 sessions of 8 rows, every
  // field at its longest.
  const largest = admissionText(
    Array.from({ length: 64 }, (_, n) => [
      String(n).padStart(2, '0') + 'x'.repeat(158),
      Array.from({ length: 8 }, () => ({
        requestId: randomUUID(),
        digest: 'f'.repeat(64),
        mode: 'steer',
        deduped: false,
        released: false,
        checked: false,
        at: Number.MAX_SAFE_INTEGER,
        floor: Number.MAX_SAFE_INTEGER,
        draft: 'e'.repeat(64)
      }))
    ])
  ) as string
  assert.equal(admissionState(largest), largest)
  assert.ok(largest.length < clientLimits.entry, String(largest.length))
  // Drafts whose escapes double in the encrypted record fill the rest.
  const state = new ClientState()
  const set: Record<string, string> = { [admissionKey]: largest }
  for (let n = 0; n < 12; n++)
    set['dsh.conversation.d' + n] = JSON.stringify({
      draft: { text: '"\\'.repeat(60 * 1024) + n, references: [] }
    })
  state.apply(set)
  const size = utf8Length(JSON.stringify({ key: 'client-' + 'f'.repeat(64), data: state.record() }))
  assert.ok(size <= clientLimits.total + 1024, String(size))
  assert.equal(state.seed()[admissionKey], largest)
  // The drafts that gave way are reported, by Session only.
  assert.ok(state.unsaved().length > 0)
  assert.ok(state.unsaved().every(id => /^d\d+$/.test(id)))
})

test("after a restart every entry holds the restored send; only the identical handoff goes, under its ID", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:264 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("after a restart a handoff cut off mid-receipt is tracked, held, and settles from the Host history", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:308 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("target versus source: a handoff is held by the target ledger only, and confirming releases only the target", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:363 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("after a restart whichever entry runs first restores the one persisted ledger the others then share", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:415 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("the handoff panel asks before sending untracked from a full ledger, and that choice evicts nothing", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:449 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("held-record removal: a delivered record frees every gate, clears only its unchanged draft, and resends nothing", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:475 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("held-record resend: while held only the same ID goes out; after a removal a resend is a new message", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:517 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("no entry keeps prompt text, attachment receipts or file names; composer handles never leave memory", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:530 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("no implied permission: restart, Check session, cancel and another session never release a send", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:596 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("no implied permission: each explicit choice permits one separate charge and never a second copy", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:640 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("no implied permission: sending untracked from a full ledger covers one prompt and never outlives the page", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:683 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("no implied permission: a handoff confirmation answers only the refusal it was shown for", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:721 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("the page key asks the mirror to read at once when it changes, before the prompt leaves", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:767 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("the handoff panel offers one explicit fallback for a failed write and resets it on edit", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:999 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("pending handoff blocks charged commands and compaction, and loss of target cancels dispatch", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:1022 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("an identical new edit during restored history lookup survives reconciliation", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:1055 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("handoff and compaction cannot release a replacement hold, even under the same ID", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:1076 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("a late receipt cannot adopt a replacement composer as the draft that was sent", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:1101 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})

test("a late receipt after unmount clears only the unchanged plain page copy and preserves view state", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-join.test.ts:1130 | Narrowed admission-kit omits real composer/Host bundle and command staging. Needs public composer/Host plus durable encrypted account mirror and cross-entry ledger.")
})
