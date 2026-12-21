// F9 across its entries: the persisted ledger (unconfirmed sends outlive the
// page), the slash-command gate, the context dialog's /compact and the
// session handoff meet the same records and must agree after a restart, for
// target and source sessions, when a held record goes away, on what is kept,
// and on which explicit choice permits which one charge. The Host's request-ID
// check and history pages, and the DSH command client, are the pinned
// installed code (admission-kit.ts); receipts, pages and accounts are
// synthetic and offline.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { transform } from 'esbuild'
import {
  BOUND,
  area,
  bundle,
  chat,
  composer,
  durable,
  find,
  hooks,
  labels,
  pause,
  press,
  realm,
  records,
  relaunch,
  send,
  stage,
  textOf,
  until,
  type Composer,
  type Face,
  type Ledger,
  type Node
} from './admission-kit.ts'
import { ClientState, clientLimits, utf8Length } from '../src/main/client-state.ts'
import { checksum } from '../src/main/files.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { nonce } from '../src/main/client.ts'
import { grant, scratch, site } from './fixture.ts'

const script = '../scripts/workbench-ui.mjs'
const { admitOnce, commandClient, continueOnce } = await import(script)
const approval = '../scripts/approval-ui.mjs'
const { permissionCommand } = await import(approval)
const native = '../src/native/admission.mjs'
const { admissionLedger, admissionView, admittedSince, handoffOnce, reconcileAdmissions } = await import(
  native
)
const persisted = '../src/native/admission-store.mjs'
const { admissionKey, admissionRows, admissionState, admissionText, persistAdmissions } = await import(
  persisted
)

const unconfirmed = 'ag/admission-unconfirmed'
const replace = (text: string, match: string, updated: string, count = 1) => {
  assert.equal(text.split(match).length - 1, count, match)
  return text.split(match).join(updated)
}

// The pinned DSH command client as staged (ui-copy.mjs), its execute method
// run in one realm's globals. Only the Host's commands remote is a fixture.
const commandSource = await readFile(
  new URL('../node_modules/@deepseek-ai/dsh-client-ui-commands/lib/client.js', import.meta.url),
  'utf8'
)
assert.equal(
  createHash('sha256').update(commandSource).digest('hex'),
  '9ec3e252edff9dd2555b740c69997752576389297683b40db33739f1e00c4e95'
)
const stagedCommands: string = commandClient(permissionCommand(commandSource, replace), replace)
await transform(stagedCommands, { loader: 'js', format: 'esm' })
function commands(scope: Record<string, unknown>) {
  const start = stagedCommands.indexOf('async execute(session,line,attachments=[]){')
  const end = stagedCommands.indexOf('notifyExecuted(sessionId,name,result){', start)
  assert.ok(start > -1 && end > start)
  const calls: unknown[][] = []
  const remote = {
    async execute(...args: unknown[]) {
      calls.push(args)
      return { ok: true, value: { commandId: 'c' + calls.length, result: { kind: 'success' } } }
    }
  }
  const Client = new Function(
    'globalThis',
    'submittedCommandName',
    'return class{constructor(remote){this.ctx={remote:{commands:remote}};this.executed=[]}' +
      stagedCommands.slice(start, end) +
      'notifyExecuted(...args){this.executed.push(args)}}'
  )(scope, (line: string) => line.trim().split(/\s/u)[0].slice(1))
  const client = new Client(remote) as {
    execute: (
      session: { sessionId: string },
      line: string,
      attachments?: unknown[]
    ) => Promise<{ kind: string }>
  }
  return { client, calls }
}

const resume = (id: string) => ({ sessionId: id, prompt: async () => ({ ok: true }) })
const strip = (ledger: Ledger, id: string) =>
  records(ledger, id).map(({ draft, ...rest }) => ({
    ...rest,
    draft: draft && { ...draft, input: draft.input === undefined ? undefined : 'weak' }
  }))

// ---- the library handoff panel (library.jsx Preview), target T opened from S

async function transferPanel(t: TestContext, ledger: Ledger, target: Face, input: Composer) {
  const { sessionLibrary } = await bundle('../src/native/library.jsx', [
    'return { view, Button, Branch }',
    'return { view, Button, Branch, Preview }'
  ])
  stage(t, { __agAdmissions: ledger })
  const profile = {
    groups: [{ groupId: 1, group: 'Synthetic', linked: true }],
    defaultGroup: 1,
    selected: 1,
    catalogs: { 1: [{ id: 'model-a' }] }
  }
  const binding = { session: target, ctx: {} }
  const list = { byId: { S: { id: 'S' }, T: { id: 'T' } } }
  const replies: unknown[][] = []
  const released: string[] = []
  let closed = 0
  const ctx = {
    sessions: {
      list: { getSnapshot: () => list, subscribe: () => () => {} },
      retain: () => ({ ready: Promise.resolve(binding), binding, release() {} }),
      binding: () => undefined,
      subagentAddress: () => undefined,
      refreshProjections: async () => {},
      refresh: async () => {}
    },
    uiWorkspace: { openSession() {} },
    slots: { inject() {}, register() {} },
    modelDirectories: {
      directoryFor: () => ({
        load: async () => {},
        store: { getSnapshot: () => ({ current: { provider: 'ag-1', model: 'model-a' }, routable: true }) }
      })
    },
    conversation: {
      input: { for: () => input },
      releaseDraftAttachment: (id: string) => void released.push(id)
    }
  }
  const api = {
    profile: async () => profile,
    unsent: async () => undefined,
    replyTo: async (...args: unknown[]) => void replies.push(args)
  }
  const r = hooks()
  const library = sessionLibrary(
    r.React,
    api,
    (value: unknown) => Promise.resolve(value),
    { Icon: () => null, useProfile: () => profile },
    ctx,
    () => null,
    () => undefined
  )
  const props = {
    item: { id: 'T', branch: false, running: false, title: 'Target' },
    source: 'S',
    onClose: () => closed++,
    back: () => {},
    names: { hint: () => '', label: () => 'Source' }
  }
  t.after(() => r.unmount())
  let tree = r.mount(() => library.Preview(props))
  for (let i = 0; i < 40 && !textOf(tree).includes('model-a'); i++) {
    await pause(5)
    tree = r.render()
  }
  assert.match(textOf(tree), /model-a/)
  return {
    replies,
    released,
    closed: () => closed,
    write(text: string) {
      ;(find(tree, 'textarea')[0].props.onChange as (e: unknown) => void)({ target: { value: text } })
      tree = r.render()
    },
    async click(label: string) {
      await press(tree, label)
      for (let i = 0; i < 40; i++) {
        tree = r.render()
        if (labels(tree).length && !find(tree, 'button').some(b => b.props.disabled === true)) break
        await pause(5)
      }
      return tree
    }
  }
}

// ---- the context dialog's /compact (context.jsx Form) for session T

async function compactDialog(t: TestContext, ledger: Ledger) {
  const { contextControls } = await bundle('../src/native/context.jsx', [
    '  return function Context({ agSession: id, models }) {',
    '  contextControls.Form = Form\n  return function Context({ agSession: id, models }) {'
  ])
  stage(t, { __agAdmissions: ledger })
  const sent: string[] = []
  const session = {
    getSnapshot: () => ({ running: false, removed: false }),
    command: async (line: string) => {
      sent.push(line)
      return { ok: true, value: { matched: true } }
    }
  }
  const r = hooks()
  contextControls(
    r.React,
    {},
    (x: unknown) => x,
    { Icon: () => null, useProfile: () => undefined },
    { sessions: { binding: () => ({ session }) } }
  )
  const Form = (contextControls as unknown as { Form: (p: unknown) => Node }).Form
  const props = {
    model: { id: 'model-a', context: 128000, efforts: [] },
    group: 1,
    models: { store: { getSnapshot: () => ({ current: { provider: 'ag-1', model: 'model-a' } }) } },
    tokens: 2000,
    initial: undefined,
    onClose() {},
    locked: false,
    id: 'T',
    session
  }
  t.after(() => r.unmount())
  let tree = r.mount(() => Form(props))
  return {
    sent,
    text: () => textOf(tree),
    async click(label: string) {
      await press(tree, label)
      tree = r.render()
      return tree
    }
  }
}

// A restored target: one composer prompt of T was admitted late, after the
// receipt bound, then the app quit before anything settled it.
async function restoredTarget() {
  const h = durable()
  const first = realm()
  const face = chat(h, 'T')
  face.next(BOUND * 2)
  assert.equal(await send(face, 'Write X', first.ledger, composer('Write X')), 'kept')
  await until(() => h.texts().length === 1, 'late admission')
  h.restart()
  return { h, face, id: face.requests[0], again: relaunch(first.storage) }
}

test('after a restart every entry holds the restored send; only the identical handoff goes, under its ID', async () => {
  const { h, face, id, again } = await restoredTarget()
  assert.deepEqual(
    records(again.ledger, 'T').map(r => [r.requestId, r.released, r.checked]),
    [[id, false, false]]
  )
  // The composer: an edited prompt and Continue generating wait for review.
  assert.equal(await send(face, 'Write X, then Y', again.ledger), 'refused')
  assert.equal((await continueOnce(resume('T'), 'queue', undefined, again.ledger)).error.code, unconfirmed)
  // The pinned command client in the same realm: /ag and /compact wait, a
  // command that starts no model request runs.
  const { client, calls } = commands(again.scope)
  assert.equal((await client.execute({ sessionId: 'T' }, '/ag Compare the two options.')).kind, 'error')
  assert.equal((await client.execute({ sessionId: 'T' }, '/ag-auto Compare the two options.')).kind, 'error')
  assert.equal((await client.execute({ sessionId: 'T' }, '/compact')).kind, 'error')
  assert.deepEqual(await client.execute({ sessionId: 'T' }, '/permission always-ask'), { kind: 'success' })
  assert.deepEqual(
    calls.map(c => c[1]),
    ['/permission always-ask']
  )
  assert.equal(again.scope.__agAdmissions, again.ledger)
  again.ledger.dismiss('T')
  // A different handoff is refused before the Host and leaves T's review alone.
  const target = chat(h, 'T')
  assert.equal((await handoffOnce(target, 'Something else', again.ledger)).error.code, unconfirmed)
  assert.deepEqual([target.requests, target.echoes], [[], []])
  assert.equal(again.ledger.snapshot('T').review, undefined)
  // The identical handoff reuses the restored ID: the restarted Host keeps one
  // message, and T's unchanged restored draft cannot go out again as a new one.
  const input = composer('Write X')
  assert.deepEqual(await handoffOnce(target, 'Write X', again.ledger, false, { input }), { ok: true })
  assert.deepEqual(target.requests, [id])
  assert.deepEqual(target.retired, target.echoes)
  assert.deepEqual(h.texts(), ['Write X'])
  assert.equal(input.state.getSnapshot().draft, '')
  assert.deepEqual(records(again.ledger, 'T'), [])
  assert.equal(again.storage.getItem(admissionKey), null)
  // Nothing holds T any more.
  assert.equal(await send(face, 'Write Y', again.ledger), 'sent')
  assert.deepEqual(await client.execute({ sessionId: 'T' }, '/ag Compare the two options.'), {
    kind: 'success'
  })
})

test('after a restart a handoff cut off mid-receipt is tracked, held, and settles from the Host history', async () => {
  const h = durable()
  const first = realm()
  const target = chat(h, 'T')
  target.storage = first.storage
  h.turn(1)
  target.next('hang')
  const pending = handoffOnce(target, 'Review the summary', first.ledger, false, undefined, 300)
  await until(() => target.requests.length === 1, 'handoff left')
  // Written ahead: the page key held the attempt when the prompt left.
  const [[session, [row]]] = admissionRows(target.stored[0])
  assert.deepEqual(
    [session, row.requestId, row.released, row.draft],
    ['T', target.requests[0], false, undefined]
  )
  assert.equal(row.floor, h.events.length - 1)
  // The window closes now; the Host admits while it stops.
  const collected = area(Object.fromEntries(first.storage.map))
  target.release()
  await pending
  for (let n = 0; n < 40; n++) h.turn(5)
  h.restart()
  const again = relaunch(collected)
  assert.deepEqual(
    records(again.ledger, 'T').map(r => [r.requestId, r.released, r.draft]),
    [[target.requests[0], false, undefined]]
  )
  // Held like a composer prompt, but nothing to resend from the composer.
  const view = admissionView(again.ledger.snapshot('T'), 'plain')
  assert.deepEqual([view.held, view.resend], [true, undefined])
  assert.equal(await send(chat(h, 'T'), 'Another prompt', again.ledger), 'refused')
  again.ledger.dismiss('T')
  // The loaded window misses it; the Host's history after the floor finds it.
  const input = composer('Unrelated draft')
  const notices: string[] = []
  const off = reconcileAdmissions({
    ledger: again.ledger,
    id: 'T',
    input,
    eventSource: { getSnapshot: () => ({ entries: [], change: {} }), subscribe: () => () => {} },
    inbox: undefined,
    conversation: undefined,
    notify: (x: string) => notices.push(x),
    history: (wanted: Set<string>, floor: number, signal: AbortSignal) =>
      admittedSince(h.remote, { kind: 'session', sessionId: 'T' }, floor, wanted, signal, 8, 20)
  })
  await until(() => notices.length > 0, 'history settled the handoff')
  off()
  assert.deepEqual(notices, ['late'])
  assert.equal(input.state.getSnapshot().draft, 'Unrelated draft')
  assert.deepEqual(records(again.ledger, 'T'), [])
  assert.equal(again.storage.getItem(admissionKey), null)
  assert.deepEqual(h.texts(), ['Review the summary'])
})

test('target versus source: a handoff is held by the target ledger only, and confirming releases only the target', async t => {
  const h = durable()
  const { ledger } = realm()
  // The source composer has an unconfirmed prompt of its own.
  const source = chat(h, 'S')
  source.next('lost')
  assert.equal(await send(source, 'Source prompt', ledger, composer('Source prompt')), 'kept')
  const target = chat(h, 'T')
  const panel = await transferPanel(t, ledger, target, composer(''))
  panel.write('Please review the summary.')
  // The source's unconfirmed prompt does not hold a handoff to a clean target.
  target.next('cut')
  let tree = await panel.click('确认发送')
  assert.match(textOf(tree), /目标未确认收到。请检查原会话后再试。/)
  assert.equal(target.requests.length, 1)
  // The handoff is tracked under the target with no composer draft; the
  // source's record and review are untouched.
  assert.deepEqual(
    records(ledger, 'T').map(r => [r.requestId, r.released, r.draft]),
    [[target.requests[0], false, undefined]]
  )
  assert.deepEqual(
    records(ledger, 'S').map(r => [r.requestId, r.released, r.checked]),
    [[source.requests[0], false, false]]
  )
  assert.equal(ledger.snapshot('S').review, undefined)
  // Now the target holds: its composer, and a different handoff.
  assert.equal(admissionView(ledger.snapshot('T'), 'plain').held, true)
  panel.write('A different note.')
  tree = await panel.click('确认发送')
  assert.match(textOf(tree), /目标会话的上一条消息仍可能送达/)
  assert.deepEqual(labels(tree), ['返回会话列表', '放入目标草稿', '确认发送', '仍然转交'])
  assert.equal(target.requests.length, 1)
  // Confirming the separate handoff releases T's earlier send, never S's.
  tree = await panel.click('仍然转交')
  assert.equal(panel.closed(), 1)
  assert.deepEqual(panel.replies, [['T', 'S']])
  assert.equal(target.requests.length, 2)
  assert.notEqual(target.requests[1], target.requests[0])
  assert.deepEqual(
    records(ledger, 'T').map(r => [r.requestId, r.released]),
    [[target.requests[0], true]]
  )
  assert.deepEqual(
    records(ledger, 'S').map(r => r.released),
    [false]
  )
  assert.equal(await send(source, 'Another source prompt', ledger), 'refused')
  // A handoff to S still meets S's own unconfirmed prompt.
  assert.equal((await handoffOnce(chat(h, 'S'), 'Note for S', ledger)).error.code, unconfirmed)
})

test('after a restart whichever entry runs first restores the one persisted ledger the others then share', async t => {
  // What the previous launch left in the page key: one unconfirmed send of T.
  const { h, id, again } = await restoredTarget()
  const saved = () => area(Object.fromEntries(again.storage.map))
  // The pinned command client first, before any prompt of the new page.
  const first: Record<string, unknown> = { localStorage: saved() }
  const { client, calls } = commands(first)
  assert.equal((await client.execute({ sessionId: 'T' }, '/ag Go')).kind, 'error')
  assert.deepEqual(calls, [])
  const shared = first.__agAdmissions as Ledger
  assert.deepEqual(
    records(shared, 'T').map(r => r.requestId),
    [id]
  )
  // The conversation client's expression then finds that same ledger.
  const ui = await import(script)
  assert.equal(new Function('globalThis', 'return ' + ui.realmLedger())(first), shared)
  // AG's own panels first (no ledger yet): the context dialog warns, and the
  // handoff panel refuses a different message, both from the restored record.
  stage(t, { localStorage: saved(), __agAdmissions: undefined })
  const { realmAdmissions } = await import(native)
  const panelLedger = realmAdmissions() as Ledger
  assert.deepEqual(
    records(panelLedger, 'T').map(r => r.requestId),
    [id]
  )
  assert.equal(realmAdmissions(), panelLedger)
  const dialog = await compactDialog(t, panelLedger)
  await dialog.click('立即压缩')
  assert.match(dialog.text(), /上一条消息仍可能送达。确认后会另外发起压缩请求，可能多一次计费。/)
  assert.equal((await handoffOnce(chat(h, 'T'), 'Different', panelLedger)).error.code, unconfirmed)
  assert.deepEqual(h.texts(), ['Write X'])
})

test('the handoff panel asks before sending untracked from a full ledger, and that choice evicts nothing', async t => {
  const h = durable()
  const { ledger, storage } = realm()
  for (let n = 0; n < 64; n++)
    ledger.settle(
      'S' + n,
      { requestId: randomUUID(), digest: 'a'.repeat(63) + (n % 10), mode: 'queue', deduped: true },
      'unknown'
    )
  const target = chat(h, 'T')
  const panel = await transferPanel(t, ledger, target, composer(''))
  panel.write('Please review the summary.')
  let tree = await panel.click('确认发送')
  assert.match(textOf(tree), /太多会话的消息仍未确认送达，暂时无法再追踪新的发送。/)
  assert.deepEqual(labels(tree), ['返回会话列表', '放入目标草稿', '确认发送', '不追踪，直接发送'])
  assert.deepEqual([target.requests, target.echoes], [[], []])
  tree = await panel.click('不追踪，直接发送')
  assert.equal(panel.closed(), 1)
  assert.equal(target.requests.length, 1)
  assert.deepEqual(h.texts(), ['Please review the summary.'])
  // Untracked: nothing filed under T, nothing evicted or released elsewhere.
  assert.deepEqual(records(ledger, 'T'), [])
  assert.equal(admissionRows(storage.getItem(admissionKey))?.length, 64)
  assert.ok(records(ledger, 'S0').every(r => !r.released))
})

test('held-record removal: a delivered record frees every gate, clears only its unchanged draft, and resends nothing', async t => {
  const h = durable()
  const { ledger, storage, scope } = realm()
  // Two sessions hold unconfirmed composer prompts.
  const a = chat(h, 'T')
  a.next(BOUND * 2)
  const inputA = composer('Write X')
  assert.equal(await send(a, 'Write X', ledger, inputA), 'kept')
  const b = chat(h, 'U')
  b.next('lost')
  assert.equal(await send(b, 'Write Z', ledger, composer('Write Z')), 'kept')
  await until(() => h.texts().length === 1, 'late admission of T')
  // T's composer was edited after the failure; an identical handoff then
  // settles T's record under its ID. The edited draft is never touched.
  inputA.setDraft('Write X, then Y')
  assert.deepEqual(await handoffOnce(chat(h, 'T'), 'Write X', ledger, false, { input: inputA }), { ok: true })
  assert.deepEqual(h.texts(), ['Write X'])
  assert.equal(inputA.state.getSnapshot().draft, 'Write X, then Y')
  assert.deepEqual(records(ledger, 'T'), [])
  // T is free in every entry at once: the edited draft, a command, a compaction.
  const { client, calls } = commands(scope)
  assert.deepEqual(await client.execute({ sessionId: 'T' }, '/ag Go'), { kind: 'success' })
  const dialog = await compactDialog(t, ledger)
  await dialog.click('立即压缩')
  assert.doesNotMatch(dialog.text(), /上一条消息仍可能送达/)
  await dialog.click('确认压缩')
  assert.deepEqual(dialog.sent, ['/compact'])
  assert.equal(await send(a, 'Write X, then Y', ledger), 'sent')
  // U still holds; removing U's session drops its record from the page key,
  // and nothing was resent for it.
  assert.equal((await client.execute({ sessionId: 'U' }, '/ag Go')).kind, 'error')
  assert.equal(admissionRows(storage.getItem(admissionKey))?.length, 1)
  ledger.forget('U')
  assert.equal(storage.getItem(admissionKey), null)
  assert.deepEqual(
    calls.map(c => c[1]),
    ['/ag Go']
  )
  assert.deepEqual(b.requests.length, 1)
  assert.deepEqual(h.texts(), ['Write X', 'Write X, then Y'])
})

test('held-record resend: while held only the same ID goes out; after a removal a resend is a new message', async () => {
  const { h, face, id, again } = await restoredTarget()
  // Resend while held, from the composer: same ID, the Host keeps one copy.
  assert.equal(await send(face, 'Write X', again.ledger), 'sent')
  assert.equal(face.requests.at(-1), id)
  assert.deepEqual(h.texts(), ['Write X'])
  assert.deepEqual(records(again.ledger, 'T'), [])
  // Once the record is gone the same words are a new message, by choice only.
  assert.equal(await send(face, 'Write X', again.ledger), 'sent')
  assert.notEqual(face.requests.at(-1), id)
  assert.deepEqual(h.texts(), ['Write X', 'Write X'])
})

test('no entry keeps prompt text, attachment receipts or file names; composer handles never leave memory', async () => {
  const secret = 'Account synthetic-customer-4417 password hunter2'
  const { ledger, storage, scope } = realm()
  const h = durable()
  const face = chat(h, 'T')
  face.next('lost')
  const input = composer(secret, ['attachment-77'])
  await admitOnce(
    face,
    [
      { type: 'file', receiptId: 'receipt-55', name: 'statement-synthetic-customer-4417.pdf' },
      { type: 'text', text: secret }
    ],
    'queue',
    undefined,
    face.beginSubmission(),
    {},
    () => input,
    ledger,
    BOUND
  )
  const other = chat(h, 'U')
  other.next('lost')
  assert.equal(
    (await handoffOnce(other, secret, ledger, false, undefined, BOUND)).error.code,
    'gateway/cancelled'
  )
  const { client } = commands(scope)
  const line = '/ag ' + secret
  assert.equal(
    (await client.execute({ sessionId: 'T' }, line, [{ type: 'file', receiptId: 'receipt-56' }])).kind,
    'error'
  )
  assert.equal((await continueOnce(resume('U'), 'queue', undefined, ledger)).error.code, unconfirmed)
  // In memory: digests, flags, positions and a weak composer handle.
  const memory = JSON.stringify([
    ledger.export(),
    strip(ledger, 'T'),
    strip(ledger, 'U'),
    ledger.snapshot('T')
  ])
  // On the page and in the account's record: the same minus composer handles.
  const page = storage.getItem(admissionKey)!
  const state = new ClientState()
  state.apply({ [admissionKey]: page })
  const account = JSON.stringify(state.record())
  for (const kept of [memory, page, account])
    for (const leak of [
      'hunter2',
      'synthetic-customer-4417',
      'password',
      'receipt-55',
      'receipt-56',
      'statement'
    ])
      assert.ok(!kept.includes(leak), leak)
  for (const kept of [page, account]) assert.ok(!kept.includes('attachment-77'))
  const [record] = records(ledger, 'T')
  assert.ok(record.draft?.input instanceof WeakRef)
  assert.ok(!Object.values(record.draft ?? {}).some(value => Object.is(value, input.state)))
  assert.deepEqual(records(ledger, 'U')[0].draft, undefined)
  assert.match(records(ledger, 'U')[0].digest!, /^[0-9a-f]{64}$/)
  // The account record holds exactly the page key, nothing derived from it.
  assert.equal(state.seed()[admissionKey], page)
})

test('no implied permission: restart, Check session, cancel and another session never release a send', async t => {
  const { h, face, id, again } = await restoredTarget()
  const { client } = commands(again.scope)
  // Check session found T idle: the composer is handed back, nothing released.
  again.ledger.check('T')
  assert.equal(admissionView(again.ledger.snapshot('T'), 'plain').held, false)
  assert.deepEqual(
    records(again.ledger, 'T').map(r => [r.released, r.checked]),
    [[false, true]]
  )
  assert.equal(await send(face, 'Write Y', again.ledger), 'refused')
  assert.equal((await client.execute({ sessionId: 'T' }, '/ag Go')).kind, 'error')
  assert.equal((await handoffOnce(chat(h, 'T'), 'Note', again.ledger)).error.code, unconfirmed)
  // Cancelling a review releases nothing either.
  again.ledger.dismiss('T')
  assert.equal(await send(face, 'Write Y', again.ledger), 'refused')
  // The compaction warning, cancelled, releases nothing.
  const dialog = await compactDialog(t, again.ledger)
  await dialog.click('立即压缩')
  assert.match(dialog.text(), /上一条消息仍可能送达。确认后会另外发起压缩请求，可能多一次计费。/)
  await dialog.click('取消')
  assert.deepEqual(dialog.sent, [])
  // Another session's explicit choice does not reach T.
  const other = chat(h, 'S')
  other.next('lost')
  assert.equal(await send(other, 'Elsewhere', again.ledger), 'kept')
  assert.equal(await send(other, 'Elsewhere, edited', again.ledger), 'refused')
  again.ledger.release('S')
  assert.equal(await send(other, 'Elsewhere, edited', again.ledger), 'sent')
  assert.deepEqual(
    records(again.ledger, 'T').map(r => r.released),
    [false]
  )
  // A second launch still holds T exactly as before.
  h.restart()
  const third = relaunch(again.storage)
  assert.deepEqual(
    records(third.ledger, 'T').map(r => [r.requestId, r.released]),
    [[id, false]]
  )
  assert.equal(await send(face, 'Write Y', third.ledger), 'refused')
  assert.deepEqual(h.texts(), ['Write X', 'Elsewhere, edited'])
})

test('no implied permission: each explicit choice permits one separate charge and never a second copy', async t => {
  const { h, face, id, again } = await restoredTarget()
  const { client, calls } = commands(again.scope)
  // A confirmed /ag runs once and neither reuses nor mints a request ID.
  assert.equal((await client.execute({ sessionId: 'T' }, '/ag Go')).kind, 'error')
  assert.deepEqual(again.ledger.snapshot('T').review, { mode: 'queue', kind: 'command' })
  again.ledger.release('T')
  assert.deepEqual(await client.execute({ sessionId: 'T' }, '/ag Go'), { kind: 'success' })
  assert.equal(calls.length, 1)
  assert.deepEqual(
    records(again.ledger, 'T').map(r => [r.requestId, r.released]),
    [[id, true]]
  )
  // The released prompt itself is never billed twice: an identical resend
  // still goes under its ID, and the Host keeps one copy.
  assert.equal(await send(face, 'Write X', again.ledger), 'sent')
  assert.equal(face.requests.at(-1), id)
  assert.deepEqual(h.texts(), ['Write X'])
  // A confirmed separate handoff whose receipt is lost holds T again: the
  // earlier confirmation does not cover it.
  const target = chat(h, 'T')
  target.next('lost')
  assert.equal(
    (await handoffOnce(target, 'Handed over', again.ledger, true, undefined, BOUND)).error.code,
    'gateway/cancelled'
  )
  assert.deepEqual(
    records(again.ledger, 'T').map(r => [r.requestId, r.released]),
    [[target.requests[0], false]]
  )
  assert.equal(await send(face, 'Write Y', again.ledger), 'refused')
  assert.equal((await client.execute({ sessionId: 'T' }, '/ag Go')).kind, 'error')
  // Confirming the compaction runs /compact once; the handoff, retried as it
  // was, still keeps its own ID.
  const dialog = await compactDialog(t, again.ledger)
  await dialog.click('立即压缩')
  await dialog.click('确认压缩')
  assert.deepEqual(dialog.sent, ['/compact'])
  assert.deepEqual(await handoffOnce(target, 'Handed over', again.ledger), { ok: true })
  assert.deepEqual(target.requests, [target.requests[0], target.requests[0]])
  assert.deepEqual(h.texts(), ['Write X', 'Handed over'])
})

test('no implied permission: sending untracked from a full ledger covers one prompt and never outlives the page', async () => {
  const h = durable()
  const first = realm()
  for (let n = 0; n < 64; n++) {
    const face = chat(h, 'S' + n)
    face.next('lost')
    assert.equal(await send(face, 'm' + n, first.ledger), 'kept')
  }
  // A handoff to a 65th session is refused before the Host, never evicting.
  const extra = chat(h, 'S64')
  assert.equal((await handoffOnce(extra, 'one more', first.ledger)).error.code, 'ag/admission-full')
  assert.deepEqual([extra.requests, extra.echoes], [[], []])
  assert.equal(first.ledger.snapshot('S64').review, undefined)
  // Its explicit choice sends that one handoff untracked.
  extra.next('lost')
  assert.equal(
    (await handoffOnce(extra, 'one more', first.ledger, true, undefined, BOUND)).error.code,
    'gateway/cancelled'
  )
  assert.equal(extra.requests.length, 1)
  assert.deepEqual(records(first.ledger, 'S64'), [])
  assert.equal(admissionRows(first.storage.getItem(admissionKey))?.length, 64)
  // The composer's own choice: one prompt, then asked again.
  const face = chat(h, 'S64')
  assert.equal(await send(face, 'from the composer', first.ledger), 'refused')
  first.ledger.release('S64')
  face.next('lost')
  assert.equal(await send(face, 'from the composer', first.ledger), 'kept')
  assert.equal(await send(face, 'and again', first.ledger), 'refused')
  // Chosen, not yet used, then the app restarts: nothing untracked survives.
  first.ledger.release('S64')
  const again = relaunch(first.storage)
  assert.equal(await send(face, 'after the restart', again.ledger), 'refused')
  assert.deepEqual(again.ledger.snapshot('S64').review, { mode: 'queue', kind: 'full' })
  assert.equal(admissionRows(again.storage.getItem(admissionKey))?.length, 64)
  assert.ok(records(again.ledger, 'S0').every(r => !r.released))
})

test('no implied permission: a handoff confirmation answers only the refusal it was shown for', async () => {
  const h = durable()
  const { ledger } = realm()
  const own = chat(h, 'T')
  own.next('lost')
  assert.equal(await send(own, 'Write X', ledger), 'kept')
  // Agreeing to send untracked is not agreeing to a separate message behind
  // T's unconfirmed prompt.
  const target = chat(h, 'T')
  assert.equal((await handoffOnce(target, 'Note', ledger, 'full')).error.code, unconfirmed)
  assert.deepEqual(target.requests, [])
  assert.deepEqual(
    records(ledger, 'T').map(r => r.released),
    [false]
  )
  // With every slot unconfirmed, agreeing to a separate message is not
  // agreeing to send untracked either.
  for (let n = 1; n < 64; n++) {
    const face = chat(h, 'S' + n)
    face.next('lost')
    assert.equal(await send(face, 'm' + n, ledger), 'kept')
  }
  const extra = chat(h, 'S64')
  assert.equal((await handoffOnce(extra, 'one more', ledger, 'unconfirmed')).error.code, 'ag/admission-full')
  assert.deepEqual(extra.requests, [])
  // Each answer covers its own refusal, once.
  extra.next('lost')
  assert.equal(
    (await handoffOnce(extra, 'one more', ledger, 'full', undefined, BOUND)).error.code,
    'gateway/cancelled'
  )
  assert.deepEqual(records(ledger, 'S64'), [])
  assert.deepEqual(
    records(ledger, 'T').map(r => r.released),
    [false]
  )
  assert.deepEqual(await handoffOnce(target, 'Note', ledger, 'unconfirmed'), { ok: true })
  assert.deepEqual(
    records(ledger, 'T').map(r => [r.requestId, r.released]),
    [[own.requests[0], true]]
  )
  assert.deepEqual(h.texts(), ['Note'])
})

// ---- the account's client state (F2) and the page's read-now hook

test('the page key asks the mirror to read at once when it changes, before the prompt leaves', async () => {
  const h = durable()
  const live = realm()
  const face = chat(h, 'T')
  face.storage = live.storage
  const asked: number[] = []
  const prompt = face.prompt
  face.prompt = (...args: Parameters<typeof prompt>) => {
    asked.push(live.settled.length)
    return prompt(...args)
  }
  face.next(5)
  assert.equal(await send(face, 'Write X', live.ledger), 'sent')
  // Written ahead and announced to the preload before the prompt left, then
  // announced again when the receipt cleared it.
  assert.ok(face.stored[0]?.includes(face.requests[0]))
  assert.deepEqual(asked, [1])
  assert.equal(live.settled.length, 2)
  assert.equal(live.storage.getItem(admissionKey), null)
  // A review or a cancelled one does not change the key and asks nothing.
  face.next('cut')
  assert.equal(await send(face, 'Write Y', live.ledger), 'kept')
  const count = live.settled.length
  assert.equal(await send(face, 'Write Z', live.ledger), 'refused')
  live.ledger.dismiss('T')
  assert.equal(live.settled.length, count)
  // A page without the hook, or whose hook fails, still persists.
  const bare = persistAdmissions(admissionLedger(), admissionRows, admissionText, area(), {
    draftSettled: () => {
      throw new Error('preload gone')
    }
  }) as Ledger
  bare.settle(
    'T',
    { requestId: randomUUID(), digest: 'a'.repeat(64), mode: 'queue', deduped: true },
    'unknown'
  )
  assert.equal(records(bare, 'T').length, 1)
})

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

test('the handoff panel offers one explicit fallback for a failed write and resets it on edit', async t => {
  const h = durable()
  const target = chat(h, 'T')
  const ledger = persistAdmissions(admissionLedger(), admissionRows, admissionText, area(), {
    admissionSaved: async () => ({ state: 'failed' })
  })
  const panel = await transferPanel(t, ledger, target, composer(''))
  panel.write('First')
  let tree = await panel.click('确认发送')
  assert.match(textOf(tree), /本机加密存储/)
  assert.deepEqual(target.requests, [])
  assert.equal(ledger.snapshot('T').review, undefined)
  assert.equal(ledger.pending('T'), false)
  panel.write('Edited')
  await assert.rejects(panel.click('不保存记录，直接发送'), /不保存记录/)
  tree = await panel.click('确认发送')
  assert.match(textOf(tree), /不保存记录，直接发送/)
  await panel.click('不保存记录，直接发送')
  assert.deepEqual(h.texts(), ['Edited'])
  assert.equal((await handoffOnce(target, 'Next', ledger)).error.code, 'ag/admission-unsaved')
  assert.equal(target.requests.length, 1)
})

test('pending handoff blocks charged commands and compaction, and loss of target cancels dispatch', async t => {
  const { storage, scope, ledger } = realm()
  const { client, calls } = commands(scope)
  const dialog = await compactDialog(t, ledger)
  let resume!: () => void
  const gate = new Promise<void>(resolve => {
    resume = resolve
  })
  const product = scope.__AG_PRODUCT__ as { admissionSaved: () => Promise<unknown> }
  product.admissionSaved = async () => {
    await gate
    return { state: 'saved', value: storage.getItem(admissionKey) }
  }
  const target = chat(durable(), 'T')
  let active = true
  const sending = handoffOnce(target, 'Wait', ledger, false, { active: () => active })
  try {
    await until(() => ledger.pending('T'), 'write outstanding')
    assert.equal((await client.execute({ sessionId: 'T' }, '/ag Go')).kind, 'error')
    assert.deepEqual(calls, [])
    await dialog.click('立即压缩')
    assert.deepEqual(dialog.sent, [])
    assert.match(dialog.text(), /会话未就绪/)
    assert.equal((await client.execute({ sessionId: 'T' }, '/permission always-ask')).kind, 'success')
  } finally {
    active = false
    resume()
  }
  assert.equal((await sending).error.code, 'ag/admission-cancelled')
  assert.deepEqual(target.requests, [])
  assert.equal(storage.getItem(admissionKey), null)
})

test('an identical new edit during restored history lookup survives reconciliation', async () => {
  const { again, h } = await restoredTarget()
  const input = composer('Write X')
  const notices: string[] = []
  const off = reconcileAdmissions({
    ledger: again.ledger,
    id: 'T',
    input,
    eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} },
    notify: (value: string) => notices.push(value),
    history: (wanted: Set<string>, floor: number, signal: AbortSignal) =>
      admittedSince(h.remote, { kind: 'session', sessionId: 'T' }, floor, wanted, signal)
  })
  input.setDraft('')
  input.setDraft('Write X')
  await until(() => !!notices.length, 'receipt found')
  off()
  assert.deepEqual(notices, ['late'])
  assert.equal(input.state.getSnapshot().draft, 'Write X')
})

test('handoff and compaction cannot release a replacement hold, even under the same ID', async t => {
  const { ledger } = realm()
  const h = durable()
  const target = chat(h, 'T')
  target.next('cut', 'cut')
  assert.equal(await send(target, 'Original', ledger), 'kept')
  const first = records(ledger, 'T')[0].requestId
  const panel = await transferPanel(t, ledger, target, composer(''))
  const dialog = await compactDialog(t, ledger)
  panel.write('Distinct handoff')
  await panel.click('确认发送')
  await dialog.click('立即压缩')
  assert.equal(await send(target, 'Original', ledger), 'kept')
  await panel.click('仍然转交')
  await dialog.click('确认压缩')
  assert.deepEqual(target.requests, [first, first])
  assert.deepEqual(dialog.sent, [])
  assert.equal(records(ledger, 'T')[0].released, false)
  assert.equal(panel.closed(), 0)
  // A new, visible warning still permits one explicit choice.
  await dialog.click('确认压缩')
  assert.deepEqual(dialog.sent, ['/compact'])
  assert.equal(records(ledger, 'T')[0].released, true)
})

test('a late receipt cannot adopt a replacement composer as the draft that was sent', async () => {
  const target = chat(durable(), 'T')
  const { ledger } = realm()
  const original = composer('Original')
  const replacement = composer('Different edit')
  let visible = original
  const dispatch = target.prompt
  target.prompt = (...args) => {
    visible = replacement
    return dispatch(...args)
  }
  target.next('cut')
  await admitOnce(
    target,
    [{ type: 'text', text: 'Original' }],
    'queue',
    undefined,
    target.beginSubmission(),
    {},
    () => visible,
    ledger,
    BOUND
  )
  const [record] = records(ledger, 'T')
  const { clearDelivered } = await import(native)
  assert.equal(await clearDelivered(record, replacement), false)
  assert.equal(replacement.state.getSnapshot().draft, 'Different edit')
})

test('a late receipt after unmount clears only the unchanged plain page copy and preserves view state', async t => {
  const storage = area()
  const key = 'dsh.conversation.T'
  const view = { view: 'conversation', viewRequest: null }
  const text = 'Write X'
  const raw = (value: string, refs: unknown[] = []) =>
    JSON.stringify({ draft: { text: value, references: refs }, ...view })
  stage(t, { localStorage: storage })
  for (const changed of [undefined, raw('A new edit'), raw(text, [{ source: 'file' }])]) {
    const { h, again } = await restoredTarget()
    storage.setItem(key, raw(text))
    const input = composer(text)
    const off = reconcileAdmissions({
      ledger: again.ledger,
      id: 'T',
      input,
      eventSource: {
        getSnapshot: () => ({ entries: h.events.map(event => ({ type: 'event', event })) }),
        subscribe: () => () => {}
      },
      notify: () => assert.fail('unmounted')
    })
    off()
    if (changed) storage.setItem(key, changed)
    if (changed) {
      // Wait for the same digest work as the successful branch.
      await pause(40)
      assert.equal(input.state.getSnapshot().draft, text)
    } else await until(() => input.state.getSnapshot().draft === '', 'unchanged in-memory draft cleared')
    assert.equal(storage.getItem(key), changed ?? raw(''))
  }
})
