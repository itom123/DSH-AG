import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ClientMirror,
  ClientState,
  clientKey,
  clientLimits,
  clientStateChannel,
  clientValue,
  mirrorClientState,
  unsentRequest,
  utf8Length,
  type ClientLink,
  type ClientRecord,
  type DraftStatus
} from '../src/main/client-state.ts'
import { sessionRef } from '../src/activity.ts'
import { checksum } from '../src/main/files.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { resumeDraft, watchDraftHolds } from '../src/native/drafts.ts'
import { nonce } from '../src/main/client.ts'
import { grant, rejects, scratch, site } from './fixture.ts'

// DSH writes these exact shapes: Conversation store, Sidebar envelope,
// layout widths, schedule zones and task tab bindings.
const draft = (text: string, references: unknown[] = []) =>
  JSON.stringify({ draft: { text, references }, view: null, viewRequest: null })
const withReference = JSON.stringify({
  draft: {
    text: 'Compare @plan.md with the notes',
    references: [
      {
        source: 'file',
        ref: 'plan.md',
        offset: 8,
        length: 8,
        label: 'plan.md',
        clipboardText: '@plan.md',
        appearance: 'file'
      }
    ],
    quotes: []
  },
  view: 'conversation',
  viewRequest: null
})
const dock = (session: string) =>
  JSON.stringify({
    bySession: {
      [session]: {
        layout: {
          nodes: { pane1: { kind: 'pane', id: 'pane1', host: 'dock', tabs: ['tab1'], activeTabId: 'tab1' } },
          tabs: {
            tab1: { id: 'tab1', kind: 'terminal', contentId: 'sidebar://terminal', title: 'Terminal' }
          },
          rootId: 'pane1',
          floats: [],
          activePaneId: 'pane1',
          expanded: true,
          mode: 'push'
        },
        minted: 1
      }
    }
  })
const entries = {
  'dsh.conversation.ses_1': withReference,
  'dsh.sidebar-right.v1.ses_1': dock('ses_1'),
  'dsh.layout.widths': JSON.stringify({ sidebar: 300, rightbar: null }),
  'dsh.workspace.view.v5': JSON.stringify({ groupBy: 'workspace', orderBy: 'manual', groupExpansion: {} }),
  'dsh.sessionPanel.pinned': 'false',
  'dsh.sessionPanel.sectionOrder': JSON.stringify(['plan', 'files']),
  'dsh.conversation.contentWidth': '760',
  'dsh.schedule.recent-time-zones.v1': JSON.stringify(['Europe/London', 'UTC']),
  'dsh.schedule.task-tab.v1.ses_1': JSON.stringify({
    tab2: { kind: 'task', contentId: 'sidebar://task', sessionId: 'ses_1', id: 'sch_1' }
  })
}
// Present in the same page storage but never kept.
const foreign = {
  'dsh-desktop-session': 'synthetic-cookie-like-value',
  'ag.wallet.balance': '{"remaining":4}',
  'dsh.sidebar-browser.v1.ses_1': JSON.stringify({
    byTab: { tab3: { entries: [{ url: 'https://x.invalid/?code=1' }] } }
  }),
  'dsh.user-questions.drafts.v1.ses_1': JSON.stringify({ progressByRequest: {} }),
  'dsh.keybindings.v1': '{}',
  'dsh.terminal.binding.ses_1': '"term_1"',
  'dsh.conversation.../escape': withReference,
  'dsh.sidebar-right.v1.': dock('')
}

test('only DSH layout, schedule and draft keys are recognised, with the same Session grammar as AG', () => {
  for (const key of Object.keys(entries)) assert.ok(clientKey(key), key)
  assert.equal(clientKey('dsh.composer-draft-attachments-unloaded.ses_1'), 'held')
  assert.equal(clientKey('dsh.conversation.contentWidth'), 'layout')
  assert.equal(clientKey('dsh.conversation.ses_1'), 'draft')
  for (const key of [
    ...Object.keys(foreign),
    '',
    '__proto__',
    'dsh.conversation. space',
    'dsh.layout.widths.x'
  ])
    assert.equal(clientKey(key), undefined, key)
  // DSH mints `session-<uuid>` for root and child Sessions.
  const minted = 'session-' + crypto.randomUUID()
  for (const id of [
    minted,
    'ses_1',
    'a',
    'A.b:c-d_e',
    'x'.repeat(160),
    'x'.repeat(161),
    '-a',
    'a/b',
    'a b',
    '中文'
  ])
    assert.equal(!!clientKey('dsh.conversation.' + id), sessionRef(id), id)
  assert.equal(clientKey('dsh.sidebar-right.v1.' + minted), 'layout')
})

test('values are kept verbatim only in the shapes DSH writes, and blank drafts are not kept', () => {
  for (const [key, value] of Object.entries(entries)) assert.equal(clientValue(key, value), value, key)
  assert.equal(clientValue('dsh.composer-draft-attachments-unloaded.s', '1'), '1')
  assert.equal(
    clientValue('dsh.conversation.s', JSON.stringify({ draft: 'legacy text' })),
    '{"draft":"legacy text"}'
  )
  for (const [key, value] of [
    ['dsh.conversation.s', draft('')],
    ['dsh.conversation.s', JSON.stringify({ draft: '', view: null, viewRequest: null })],
    ['dsh.conversation.s', JSON.stringify({ draft: draft('x'), extra: 1 })],
    ['dsh.conversation.s', JSON.stringify({ draft: { text: 1, references: [] } })],
    ['dsh.conversation.s', '{"draft":'],
    ['dsh.conversation.s', 42],
    ['dsh.composer-draft-attachments-unloaded.s', 'true'],
    ['dsh.sidebar-right.v1.s', dock('other')],
    ['dsh.sidebar-right.v1.s', JSON.stringify({ bySession: { s: {}, t: {} } })],
    ['dsh.layout.widths', JSON.stringify({ sidebar: 'wide' })],
    ['dsh.sessionPanel.pinned', '"yes"'],
    ['dsh.sessionPanel.sectionOrder', JSON.stringify([1])],
    ['dsh.schedule.recent-time-zones.v1', JSON.stringify('UTC')],
    ['dsh.conversation.contentWidth', 'wide'],
    ['dsh.conversation.contentWidth', '-1'],
    ['dsh.workspace.view.v5', '[]'],
    ['probe.secret', '{}']
  ] as [string, unknown][])
    assert.equal(clientValue(key, value), undefined, key + ' ' + String(value))
  // An empty draft with a chosen view or a command chip is still state.
  assert.ok(
    clientValue('dsh.conversation.s', JSON.stringify({ draft: '', view: 'files', viewRequest: null }))
  )
  assert.ok(
    clientValue(
      'dsh.conversation.s',
      JSON.stringify({ draft: { text: '', references: [], command: { token: '/x' } } })
    )
  )
  const big = 'x'.repeat(clientLimits.entry)
  assert.equal(clientValue('dsh.conversation.s', JSON.stringify({ draft: big })), undefined)
  assert.equal(utf8Length('aé中😀'), 1 + 2 + 3 + 4)
  assert.equal(utf8Length('\ud800x'), 4)
})

// DSH binds each right-sidebar terminal page to its terminal (bindings.ts in
// dsh-api-terminal-controller). A page restored with its layout but without
// that record counts as new and starts a shell by itself; with it, DSH reports
// the terminal as gone (tests/lab/terminal-focus.mjs, restart launches).
test('a restored terminal page keeps the terminal DSH bound it to, in exactly the shape DSH writes', () => {
  const session = 'session-' + crypto.randomUUID()
  const page = 'sidebar://terminal/' + crypto.randomUUID()
  const key = 'dsh.terminal.binding.v1.' + JSON.stringify([session, page])
  const id = JSON.stringify(crypto.randomUUID())
  assert.equal(clientKey(key), 'layout')
  assert.equal(clientValue(key, id), id)
  for (const other of [
    'dsh.terminal.binding.v1.' + JSON.stringify([session]),
    'dsh.terminal.binding.v1.' + JSON.stringify([session, page, 'x']),
    'dsh.terminal.binding.v1.' + JSON.stringify(['a b', page]),
    'dsh.terminal.binding.v1.' + JSON.stringify([session, 'https://x.invalid/']),
    'dsh.terminal.binding.v1.' + JSON.stringify([session, page]).replace(',', ', '),
    'dsh.terminal.binding.v1.' + session,
    'dsh.terminal.binding.v1.{',
    'dsh.terminal.shell',
    'dsh.terminal.close.v1.' + crypto.randomUUID()
  ])
    assert.equal(clientKey(other), undefined, other)
  for (const value of ['"a b"', JSON.stringify('x'.repeat(129)), '{}', '42', 'term', '""'])
    assert.equal(clientValue(key, value), undefined, value)
  // Kept and seeded back with the page layout that names it.
  const layout = 'dsh.sidebar-right.v1.' + session
  const state = new ClientState()
  assert.ok(state.apply({ [key]: id, [layout]: dock(session), 'dsh.terminal.shell': 'C:\\x\\cmd.exe' }))
  assert.deepEqual(new ClientState(state.record()).seed(), { [key]: id, [layout]: dock(session) })
})

test('the saved set follows DSH removals and sent drafts, keeps unchanged entries and evicts old Session data first', () => {
  const state = new ClientState()
  assert.equal(
    state.apply({ ...entries, ...foreign, 'dsh.composer-draft-attachments-unloaded.ses_2': '1' }),
    true
  )
  const saved = state.record()
  assert.deepEqual(
    Object.keys(saved.entries).sort(),
    [...Object.keys(entries), 'dsh.composer-draft-attachments-unloaded.ses_2'].sort()
  )
  assert.ok(!JSON.stringify(saved).includes('synthetic-cookie-like-value'))
  assert.equal(
    state.apply({ ...entries, ...foreign, 'dsh.composer-draft-attachments-unloaded.ses_2': '1' }),
    false
  )
  // Restart: the stored record seeds the same values. Invalid stored rows are skipped.
  const stored = structuredClone(saved) as { seq: number; entries: Record<string, unknown> }
  stored.entries['probe.secret'] = { v: '{}', at: 1 }
  stored.entries['dsh.layout.widths'] = { v: '{"sidebar":"x"}', at: 2 }
  stored.entries['dsh.sessionPanel.pinned'] = { v: 'true', at: -1 }
  const restarted = new ClientState(stored)
  const seed = restarted.seed()
  assert.equal(seed['dsh.conversation.ses_1'], withReference)
  assert.equal(seed['dsh.sidebar-right.v1.ses_1'], entries['dsh.sidebar-right.v1.ses_1'])
  assert.ok(
    !('probe.secret' in seed) && !('dsh.layout.widths' in seed) && !('dsh.sessionPanel.pinned' in seed)
  )
  // Sending stores an empty draft. DSH consuming its mark removes the key.
  const sent: Record<string, string> = { ...seed, 'dsh.conversation.ses_1': draft('') }
  delete sent['dsh.composer-draft-attachments-unloaded.ses_2']
  assert.equal(restarted.apply(sent), true)
  assert.ok(!('dsh.conversation.ses_1' in restarted.seed()))
  assert.ok(!('dsh.composer-draft-attachments-unloaded.ses_2' in restarted.seed()))
  assert.equal(restarted.seed()['dsh.sidebar-right.v1.ses_1'], entries['dsh.sidebar-right.v1.ses_1'])
  // Recency continues from the stored sequence; removals do not advance it.
  assert.equal(restarted.record().seq, saved.seq)
  assert.equal(restarted.apply({ ...sent, 'dsh.layout.widths': '{"sidebar":280}' }), true)
  assert.equal(restarted.record().entries['dsh.layout.widths'].at, saved.seq + 1)
  assert.equal(new ClientState('corrupt').apply({}), false)

  // Over the count limit: old Session layouts go before drafts, and the
  // window-wide preferences stay. Re-reporting the same set does not churn.
  const crowded = new ClientState()
  const many: Record<string, string> = { 'dsh.layout.widths': entries['dsh.layout.widths'] }
  crowded.apply(many)
  for (let n = 0; n < clientLimits.count; n++) {
    many['dsh.sidebar-right.v1.old' + n] = dock('old' + n)
    crowded.apply(many)
  }
  many['dsh.conversation.new'] = draft('keep me')
  crowded.apply(many)
  const kept = crowded.record().entries
  assert.equal(Object.keys(kept).length, clientLimits.count)
  assert.ok(kept['dsh.conversation.new'] && kept['dsh.layout.widths'])
  assert.ok(!kept['dsh.sidebar-right.v1.old0'] && !kept['dsh.sidebar-right.v1.old1'])
  assert.ok(kept['dsh.sidebar-right.v1.old' + (clientLimits.count - 1)])
  assert.equal(crowded.apply(many), false)
  // Over the byte limit with drafts only: the oldest draft goes first.
  const heavy = new ClientState()
  const large: Record<string, string> = {}
  const body = 'y'.repeat(200 * 1024)
  for (let n = 0; n < 11; n++) {
    large['dsh.conversation.d' + n] = draft(body + n)
    heavy.apply(large)
  }
  const drafts = Object.keys(heavy.record().entries)
  assert.ok(!drafts.includes('dsh.conversation.d0') && drafts.includes('dsh.conversation.d10'))
  assert.ok(utf8Length(JSON.stringify(heavy.record())) <= clientLimits.total + 4096)
})

// Electron-like IPC: the first returnValue wins and an unanswered sync message blocks.
function ipc() {
  const listeners = new Set<(event: FakeEvent, message: unknown) => void>()
  return {
    on: (_channel: string, fn: (event: FakeEvent, message: unknown) => void) => listeners.add(fn),
    off: (_channel: string, fn: (event: FakeEvent, message: unknown) => void) => listeners.delete(fn),
    emit(event: FakeEvent, message: unknown) {
      for (const fn of [...listeners]) fn(event, message)
    },
    size: () => listeners.size
  }
}
type FakeEvent = { sender: unknown; frame: string; returnValue: unknown; replies: number }
function storage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get length() {
      return map.size
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key)
  }
}
type Contents = {
  crashed: boolean
  deaf: boolean
  receive?: (message: unknown) => void
  send: (channel: string, message: unknown) => void
  isDestroyed: () => boolean
  isCrashed: () => boolean
}
function view() {
  const contents: Contents = {
    crashed: false,
    deaf: false,
    send: (channel, message) => {
      assert.equal(channel, clientStateChannel)
      queueMicrotask(() => {
        if (!contents.deaf) contents.receive?.(message)
      })
    },
    isDestroyed: () => false,
    isCrashed: () => contents.crashed
  }
  return contents
}
// One renderer document with the preload wiring of harness.ts.
function page(
  main: ReturnType<typeof ipc>,
  initial: Record<string, string> = {},
  frame = 'main',
  contents = view()
) {
  const area = storage(initial)
  const replies: number[] = []
  let tick: (() => void) | undefined
  const load = () =>
    mirrorClientState({
      storage: area,
      seed: () => {
        let value: unknown
        let count = 0
        const event: FakeEvent = {
          sender: contents,
          frame,
          get returnValue() {
            return value
          },
          set returnValue(next) {
            if (!count++) value = next
          },
          replies: 0
        }
        main.emit(event, { type: 'seed' })
        replies.push(count)
        if (!count) throw Error('renderer blocked')
        return value
      },
      send: message =>
        queueMicrotask(() =>
          main.emit({ sender: contents, frame, returnValue: undefined, replies: 0 }, message)
        ),
      listen: fn => {
        contents.receive = fn
      },
      watch: capture => {
        tick = capture
      }
    })
  return { area, contents, load, replies, poll: () => tick?.() }
}
function account(state = new ClientState()) {
  const applied: Record<string, string>[] = []
  const listeners = new Set<(unsaved: string[]) => void>()
  let flushed = 0
  const link: ClientLink = {
    seed: () => state.seed(),
    apply: (value, over) => {
      applied.push(value as Record<string, string>)
      state.apply(value, over)
      for (const listener of listeners) listener(state.unsaved())
    },
    flush: async () => {
      flushed++
    },
    watch: listener => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    }
  }
  return { state, link, applied, flushed: () => flushed, listeners }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('the preload restores only missing DSH entries before boot and reports nothing else', async () => {
  const main = ipc()
  const saved = account()
  saved.state.apply({ ...entries, 'dsh.composer-draft-attachments-unloaded.ses_9': '1' })
  const doc = page(main, { 'dsh.layout.widths': '{"sidebar":200,"rightbar":null}', ...foreign })
  const mirror = new ClientMirror(
    saved.link,
    doc.contents,
    (event: FakeEvent) => event.frame === 'main',
    main
  )
  const drafts = doc.load()
  assert.equal(drafts.active, true)
  // The newer value already in this page is not replaced.
  assert.equal(doc.area.getItem('dsh.layout.widths'), '{"sidebar":200,"rightbar":null}')
  assert.equal(doc.area.getItem('dsh.conversation.ses_1'), withReference)
  assert.equal(doc.area.getItem('dsh.composer-draft-attachments-unloaded.ses_9'), '1')
  await settle()
  doc.area.setItem('dsh.conversation.ses_1', draft('Edited after restore'))
  doc.poll()
  doc.poll()
  drafts.holds(['ses_4', '../x', 7])
  await settle()
  const reports = saved.applied
  assert.equal(reports.length, 3)
  for (const report of reports) for (const key of Object.keys(report)) assert.ok(clientKey(key), key)
  assert.equal(saved.state.seed()['dsh.conversation.ses_1'], draft('Edited after restore'))
  assert.equal(saved.state.seed()['dsh.layout.widths'], '{"sidebar":200,"rightbar":null}')
  assert.equal(saved.state.seed()['dsh.composer-draft-attachments-unloaded.ses_4'], '1')
  assert.ok(!doc.area.getItem('dsh.composer-draft-attachments-unloaded.ses_4'))
  // Closing asks for a last copy; the attachments flag disappears with the hold.
  drafts.holds([])
  doc.area.setItem('dsh.sessionPanel.pinned', 'true')
  await mirror.collect()
  assert.equal(saved.state.seed()['dsh.sessionPanel.pinned'], 'true')
  assert.ok(!('dsh.composer-draft-attachments-unloaded.ses_4' in saved.state.seed()))
  assert.equal(main.size(), 0)
  await mirror.flush()
  assert.equal(saved.flushed(), 1)
})

test('a page that was not seeded, or belongs to another view, cannot erase or read the saved set', async () => {
  const main = ipc()
  const saved = account()
  saved.state.apply(entries)
  const owned = page(main)
  const mirror = new ClientMirror(
    saved.link,
    owned.contents,
    (event: FakeEvent) => event.frame === 'main',
    main
  )
  // Two views: each page is answered exactly once, by its own mirror.
  const other = page(main)
  const second = account()
  const secondMirror = new ClientMirror(second.link, other.contents, () => true, main)
  other.load()
  assert.deepEqual(other.replies, [1])
  assert.equal(other.area.length, 0)
  // A child frame of the owned view gets null and never reports.
  const child = page(main, {}, 'child', owned.contents)
  child.load()
  assert.deepEqual(child.replies, [1])
  assert.equal(child.area.length, 0)
  child.area.setItem('dsh.conversation.x', draft('x'))
  child.poll()
  main.emit(
    { sender: owned.contents, frame: 'child', returnValue: undefined, replies: 0 },
    { type: 'state', entries: {} }
  )
  // Unseeded pages never report, so nothing replaces the saved set.
  await settle()
  assert.equal(Object.keys(saved.state.seed()).length, Object.keys(entries).length)
  assert.equal(saved.applied.length, 0)
  // The main frame is seeded once. Its next document gets {} and mirrors its storage.
  owned.load()
  assert.equal(owned.area.length, Object.keys(entries).length)
  owned.area.removeItem('dsh.sidebar-right.v1.ses_1')
  owned.load()
  assert.deepEqual(owned.replies, [1, 1])
  await settle()
  assert.ok(!('dsh.sidebar-right.v1.ses_1' in saved.state.seed()))
  assert.ok(!owned.area.getItem('dsh.sidebar-right.v1.ses_1'))
  // A crashed or silent page does not hold up closing.
  owned.contents.crashed = true
  let start = Date.now()
  await mirror.collect()
  assert.ok(Date.now() - start < 200)
  other.contents.deaf = true
  start = Date.now()
  await secondMirror.collect(150)
  assert.ok(Date.now() - start >= 140)
  assert.equal(main.size(), 0)
})

test('watchDraftHolds reports Sessions whose drafts hold attachments, once per change', () => {
  let rows: Record<string, { retainedBy?: { draft?: number } }> = {
    a: { retainedBy: { draft: 1 } },
    b: { retainedBy: {} },
    c: {}
  }
  const listeners = new Set<() => void>()
  const list = {
    getSnapshot: () => ({ byId: rows }),
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
  }
  const reports: string[][] = []
  const stop = watchDraftHolds(list, ids => reports.push(ids))
  rows = { ...rows, c: { retainedBy: { draft: 2 } } }
  for (const fn of listeners) fn()
  for (const fn of listeners) fn()
  rows = { a: {}, b: {}, c: {} }
  for (const fn of listeners) fn()
  stop()
  assert.equal(listeners.size, 0)
  assert.deepEqual(reports, [['a'], ['a', 'c'], []])
  assert.doesNotThrow(() => watchDraftHolds(undefined, () => {})())
  assert.doesNotThrow(() => watchDraftHolds(list, undefined)())
})

// A reversible codec. The Windows application test exercises safeStorage.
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
async function create(t: TestContext) {
  // Hooks run in the order they are added: close the bench, and finish its
  // last writes, before the scratch folder is removed.
  const benches: Workbench[] = []
  t.after(() => Promise.all(benches.map(bench => bench.close())))
  const folder = await scratch(t)
  const dir = join(folder, 'workspace')
  const profile = join(folder, 'private')
  await mkdir(dir)
  const service = { owner: 100, revoked: 0, calls: 0 }
  const origin = await site(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/v1/desktop/capabilities') res.end('{"version":1,"pkce":"S256"}')
    else if (req.url === '/api/v1/desktop/token') res.end(JSON.stringify(grant(service.owner, 7)))
    else if (req.url === '/api/v1/desktop/revoke') {
      service.revoked++
      res.writeHead(204).end()
    } else if (req.url === '/v1/models') res.end('{"data":[{"id":"A"}]}')
    else if (req.url === '/v1/usage') res.end('{"mode":"unrestricted","remaining":4,"balance":4}')
    else {
      service.calls++
      res.writeHead(500).end('{}')
    }
  })
  const vault = { now: true }
  const store = new LocalStore(profile, origin, codec(vault))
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
  benches.push(bench)
  await store.folder(String(service.owner), dir)
  const location = async () => join(profile, 'local', (await readdir(join(profile, 'local')))[0])
  const record = async (owner: string) => join(await location(), 'client-' + checksum(owner))
  return { bench, benches, host, store, service, dir, profile, vault, origin, record }
}
const exists = (path: string) =>
  readFile(path).then(
    () => true,
    () => false
  )

test('native entries survive a restart in the encrypted store, and the closing copy still lands', async t => {
  const { bench, benches, host, store, dir, record } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const config = bench.harness(dir, () => {})
  const link = await bench.clientState(config.connection)
  assert.deepEqual(link.seed(), {})
  link.apply({ ...entries, ...foreign })
  await link.flush()
  const raw = await readFile(await record('100'))
  for (const text of [
    'Compare @plan.md',
    'sidebar://terminal',
    'Europe/London',
    'synthetic-cookie-like-value'
  ])
    assert.ok(!raw.includes(text), text)
  assert.ok(!JSON.stringify(bench.product()).includes('plan.md'))
  assert.ok(!JSON.stringify(bench.state).includes('plan.md'))
  // The window closes first; DSH's last copy arrives while the bench closes.
  const closing = bench.close()
  link.apply({ ...entries, 'dsh.conversation.ses_1': draft('Typed just before closing') })
  await Promise.all([closing, link.flush()])
  const again = new Workbench(host)
  benches.push(again)
  await again.init()
  const restored = await again.clientState(again.harness(dir, () => {}).connection)
  const seed = restored.seed()!
  assert.equal(seed['dsh.conversation.ses_1'], draft('Typed just before closing'))
  assert.equal(seed['dsh.sidebar-right.v1.ses_1'], entries['dsh.sidebar-right.v1.ses_1'])
  assert.equal(seed['dsh.schedule.recent-time-zones.v1'], entries['dsh.schedule.recent-time-zones.v1'])
  assert.deepEqual(Object.keys(seed).sort(), Object.keys(entries).sort())
  // Another site or a swapped owner file never reads this record.
  assert.equal(
    await new LocalStore(join(dir, '..', 'private'), host.origin + '/x', codec()).clientState('100'),
    undefined
  )
  await copyFile(await record('100'), await record('101'))
  await assert.rejects(store.clientState('101'), rejects('storage'))
})

test('sign-out erases drafts and layouts, a late copy cannot bring them back, and sign-in starts clean', async t => {
  const { bench, store, dir, record, service } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const config = bench.harness(dir, () => {})
  const link = await bench.clientState(config.connection)
  link.apply(entries)
  await link.flush()
  assert.ok(await exists(await record('100')))
  await bench.action({ type: 'logout' })
  assert.ok(!(await exists(await record('100'))))
  link.apply({ ...entries, 'dsh.conversation.ses_1': draft('Late copy') })
  await link.flush()
  assert.equal(link.seed(), null)
  assert.ok(!(await exists(await record('100'))))
  await assert.rejects(bench.clientState(config.connection), rejects('expired'))
  // A record left by an earlier authorization is not offered to a new one.
  await store.saveClientState('100', new ClientState(entries).record())
  await bench.action({ type: 'login' })
  const fresh = await bench.clientState(bench.harness(dir, () => {}).connection)
  assert.deepEqual(fresh.seed(), {})
  assert.ok(!(await exists(await record('100'))))
  assert.equal(service.calls, 0)
})

test('an unavailable OS vault reports a storage issue and writes no plaintext', async t => {
  const { bench, dir, vault, record } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const link = await bench.clientState(bench.harness(dir, () => {}).connection)
  vault.now = false
  link.apply(entries)
  await link.flush()
  assert.equal(bench.state.issue, 'storage')
  assert.ok(!(await exists(await record('100'))))
  vault.now = true
  await link.flush()
  assert.ok(await exists(await record('100')))
})

test('a transient client read preserves the encrypted file and a retry seeds the original ID', async t => {
  const { bench, store, vault, dir, record } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const connection = bench.harness(dir, () => {}).connection
  const key = 'ag.admissions.v1'
  const row = {
    id: '00000000-0000-4000-8000-000000000001',
    digest: 'a'.repeat(64),
    mode: 'queue',
    deduped: true,
    released: false,
    checked: false,
    at: 1,
    floor: 2,
    draft: 'b'.repeat(64)
  }
  const pending = JSON.stringify({ v: 1, sessions: [['A', [row]]] })
  const state = new ClientState()
  state.apply({ [key]: pending, 'ag.held-input.A': '[12,0]' })
  await store.saveClientState('100', state.record())
  const path = await record('100')
  const before = await readFile(path)
  vault.now = false
  await assert.rejects(bench.clientState(connection), rejects('storage'))
  assert.deepEqual(await readFile(path), before)
  vault.now = true
  const link = await bench.clientState(connection)
  assert.equal(link.seed()?.[key], pending)
  assert.equal(link.seed()?.['ag.held-input.A'], '[12,0]')
  assert.equal(await link.save?.(pending), 'saved')
  assert.deepEqual(await readFile(path), before)
})

test('damaged records and missing OS keys are not first use, and failed mounting permits sign-out', async t => {
  const { bench, store, dir, profile, origin, record, service } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const connection = bench.harness(dir, () => {}).connection
  assert.equal(await store.clientState('100'), undefined)
  const key = 'client-' + checksum('100')
  const path = await record('100')
  const missingKey = new LocalStore(profile, origin, {
    ...codec(),
    decryptStringAsync: async () => {
      throw Object.assign(Error('key unavailable'), { code: 'ENOENT' })
    }
  })
  for (const data of [
    undefined,
    null,
    {},
    { seq: 1, entries: [] },
    { seq: 1, entries: { 'ag.admissions.v1': { v: '{}', at: 1 } } }
  ]) {
    const bytes = await codec().encryptStringAsync(JSON.stringify({ key, data }))
    await writeFile(path, bytes)
    await assert.rejects(missingKey.clientState('100'), rejects('storage'))
    await assert.rejects(bench.clientState(connection), rejects('storage'))
    assert.deepEqual(await readFile(path), bytes)
  }
  await bench.action({ type: 'logout' })
  assert.equal(bench.state.account, undefined)
  assert.equal(service.revoked, 1)
  assert.equal(await exists(path), false)
  await assert.rejects(bench.clientState(connection), rejects('expired'))
})

// A DSH draft with an @reference chip and a quote, padded to a given size.
const referenced = (filler: string) =>
  JSON.stringify({
    draft: {
      text: 'See @plan.md\n> quoted line\n' + filler,
      references: [
        {
          source: 'file',
          ref: 'plan.md',
          offset: 4,
          length: 8,
          label: 'plan.md',
          clipboardText: '@plan.md',
          appearance: 'file'
        }
      ],
      quotes: [{ offset: 13, length: 13, text: 'quoted line' }]
    },
    view: 'conversation',
    viewRequest: null
  })
const big = draft('B'.repeat(clientLimits.entry))

test('a kept draft is never reported unsaved at any size it may have; a larger or evicted one is, by Session only', () => {
  const state = new ClientState()
  // Above the plain-text record's 64 KiB, below one entry's 256 KiB.
  const plain = draft('p'.repeat(100 * 1024))
  const chips = referenced('c'.repeat(150 * 1024))
  state.apply(
    {
      'dsh.conversation.plain': plain,
      'dsh.conversation.chips': chips,
      'dsh.conversation.blank': draft(''),
      'dsh.layout.widths': entries['dsh.layout.widths']
    },
    ['dsh.conversation.huge', 'dsh.layout.widths', 'probe.secret', 'dsh.conversation.plain']
  )
  assert.deepEqual(state.unsaved(), ['huge'])
  // Kept exactly as DSH wrote it: chip offsets and quotes still match the text.
  assert.equal(state.seed()['dsh.conversation.chips'], chips)
  assert.equal(state.seed()['dsh.conversation.plain'], plain)
  assert.ok(!JSON.stringify(state.record()).includes('huge'))
  // A draft that grows past the limit is not kept in an older, shorter form.
  const grown = new ClientState()
  grown.apply({ 'dsh.conversation.s': draft('short') })
  grown.apply({}, ['dsh.conversation.s'])
  assert.deepEqual(grown.unsaved(), ['s'])
  assert.deepEqual(grown.seed(), {})
  assert.equal(grown.urgent, false)
  // Over the record limit, the oldest draft is left out and named.
  const full = new ClientState()
  const many: Record<string, string> = {}
  for (let n = 0; n < 11; n++) {
    many['dsh.conversation.d' + n] = draft('y'.repeat(200 * 1024) + n)
    full.apply(many)
  }
  assert.deepEqual(full.unsaved(), ['d0'])
  assert.equal(full.unsaved(true).length, 11)
  assert.deepEqual(new ClientState(full.record()).unsaved(), [])
})

test('the record limit counts what is encrypted, so escaped drafts cannot overrun it', () => {
  const state = new ClientState()
  // Quotes, backslashes and line breaks are escaped twice: in DSH's JSON and in the record.
  const escaped = '"\\\n'.repeat(40 * 1024)
  const set: Record<string, string> = {}
  for (let n = 0; n < 8; n++) {
    set['dsh.conversation.q' + n] = draft(escaped + n)
    assert.ok(clientValue('dsh.conversation.q' + n, set['dsh.conversation.q' + n]))
    state.apply(set)
  }
  const size = utf8Length(JSON.stringify({ key: 'client-' + 'f'.repeat(64), data: state.record() }))
  assert.ok(size <= clientLimits.total + 1024, String(size))
  assert.deepEqual(state.unsaved(), ['q0', 'q1', 'q2', 'q3'])
})

test('attachment marks outlast drafts and layouts under pressure; only clearing a saved one is urgent', () => {
  const held = new ClientState()
  const set: Record<string, string> = {
    'dsh.composer-draft-attachments-unloaded.h0': '1',
    'dsh.sidebar-right.v1.ses_1': entries['dsh.sidebar-right.v1.ses_1']
  }
  held.apply(set)
  for (let n = 0; n < 11; n++) {
    set['dsh.conversation.d' + n] = draft('z'.repeat(200 * 1024) + n)
    held.apply(set)
  }
  const kept = held.seed()
  assert.equal(kept['dsh.composer-draft-attachments-unloaded.h0'], '1')
  assert.ok(
    !kept['dsh.sidebar-right.v1.ses_1'] && !kept['dsh.conversation.d0'] && kept['dsh.conversation.d10']
  )

  const state = new ClientState()
  const mark = { 'dsh.composer-draft-attachments-unloaded.b': '1' }
  state.apply({ 'dsh.conversation.a': draft('Send me'), ...mark })
  state.apply({ 'dsh.conversation.a': draft('Send me now'), ...mark })
  assert.equal(state.urgent, false)
  // Sent: DSH keeps the chosen view and an empty draft.
  const sent = JSON.stringify({ draft: { text: '', references: [] }, view: 'files', viewRequest: null })
  assert.equal(state.apply({ 'dsh.conversation.a': sent, ...mark }), true)
  assert.equal(state.urgent, true)
  state.apply({ 'dsh.conversation.a': sent, ...mark })
  assert.equal(state.urgent, false)
  // DSH showed its "attachments unavailable" notice and removed the mark.
  state.apply({ 'dsh.conversation.a': sent })
  assert.equal(state.urgent, true)
  assert.deepEqual(state.known(), ['a'])
})

test('the page names oversized drafts without sending them, hears only valid status and settles at once', async () => {
  const sent: Record<string, unknown>[] = []
  let receive: (message: unknown) => void = () => {}
  const later: (() => void)[] = []
  const area = storage({ 'dsh.conversation.big': big, 'dsh.conversation.small': draft('fits') })
  const mirror = mirrorClientState({
    storage: area,
    seed: () => ({}),
    send: message => sent.push(message as Record<string, unknown>),
    listen: fn => {
      receive = fn
    },
    watch: () => {},
    defer: run => later.push(run)
  })
  assert.equal(mirror.active, true)
  assert.deepEqual(sent[0].over, ['dsh.conversation.big'])
  assert.deepEqual(Object.keys(sent[0].entries as object), ['dsh.conversation.small'])
  assert.ok(!JSON.stringify(sent).includes('BBBB'))
  const heard: DraftStatus[] = []
  const stop = mirror.status((status: DraftStatus) => heard.push(status))
  receive({ type: 'status', unsaved: ['big'] })
  receive({ type: 'status', unsaved: ['big'] })
  receive({ type: 'status', unsaved: [7] })
  receive({ type: 'status', unsaved: 'big' })
  receive({ type: 'status', unsaved: ['../x', 'ok'] })
  stop()
  receive({ type: 'status', unsaved: [] })
  assert.deepEqual(heard, [
    { active: true, unsaved: [] },
    { active: true, unsaved: ['big'] },
    { active: true, unsaved: ['ok'] }
  ])
  // After a send settles, the emptied draft is read without waiting for a poll.
  area.setItem('dsh.conversation.small', draft(''))
  mirror.settle()
  assert.equal(sent.length, 1)
  later.shift()!()
  assert.equal(sent.length, 2)
  assert.equal((sent[1].entries as Record<string, string>)['dsh.conversation.small'], draft(''))

  // While the mirror keeps drafts, the plain-text record is never written,
  // so it has no 64 KiB limit to report. Reads and clears still reach it.
  const calls: unknown[] = []
  const request = async (operation: string, arg: unknown) => {
    calls.push([operation, arg])
    return { result: 'old' }
  }
  assert.deepEqual(await unsentRequest(mirror, request, 's', 'x'.repeat(100 * 1024)), { result: undefined })
  await unsentRequest(mirror, request, 's', '')
  await unsentRequest(mirror, request, 's', undefined)
  assert.deepEqual(calls, [
    ['unsent', { id: 's', text: '' }],
    ['unsent', { id: 's', text: undefined }]
  ])
  // Nothing restored: the plain-text record stays in charge.
  const off = mirrorClientState({
    storage: storage(),
    seed: () => null,
    send: () => assert.fail('An unseeded page must not report'),
    listen: () => {},
    watch: () => {}
  })
  assert.equal(off.active, false)
  await unsentRequest(off, request, 's', 'legacy')
  assert.deepEqual(calls.at(-1), ['unsent', { id: 's', text: 'legacy' }])
  const quiet: DraftStatus[] = []
  off.status((status: DraftStatus) => quiet.push(status))
  assert.deepEqual(quiet, [{ active: false, unsaved: [] }])
})

test('the main process tells only its own page which of its drafts are not saved', async () => {
  const main = ipc()
  const mine = account()
  const theirs = account()
  const doc = page(main)
  const other = page(main)
  const mirror = new ClientMirror(mine.link, doc.contents, (event: FakeEvent) => event.frame === 'main', main)
  const otherMirror = new ClientMirror(theirs.link, other.contents, () => true, main)
  const heard: DraftStatus[] = [],
    overheard: DraftStatus[] = []
  doc.load().status((status: DraftStatus) => heard.push(status))
  other.load().status((status: DraftStatus) => overheard.push(status))
  doc.area.setItem('dsh.conversation.big', big)
  doc.area.setItem('dsh.conversation.ok', referenced('fits'))
  doc.poll()
  await settle()
  await settle()
  assert.deepEqual(heard.at(-1), { active: true, unsaved: ['big'] })
  assert.ok(mine.state.seed()['dsh.conversation.ok'])
  doc.area.removeItem('dsh.conversation.big')
  doc.poll()
  await settle()
  await settle()
  assert.deepEqual(heard, [
    { active: true, unsaved: [] },
    { active: true, unsaved: ['big'] },
    { active: true, unsaved: [] }
  ])
  assert.deepEqual(overheard, [{ active: true, unsaved: [] }])
  await mirror.collect()
  await otherMirror.collect()
  assert.equal(mine.listeners.size + theirs.listeners.size + main.size(), 0)
})

test('the composer warns exactly when its draft is not saved, and reads again once a send settles', async () => {
  for (const active of [true, false]) {
    let state = {
      draft: '',
      draftRev: 0,
      phase: 'plain',
      attachmentIds: [] as string[],
      occurrences: [] as unknown[]
    }
    const listeners = new Set<() => void>()
    const update = (part: Partial<typeof state>) => {
      state = { ...state, ...part, draftRev: state.draftRev + 1 }
      for (const listener of [...listeners]) listener()
    }
    let tell: (status: DraftStatus) => void = () => {}
    let settled = 0,
      unwatched = 0
    const warnings: string[] = []
    const stop = resumeDraft(
      {
        state: {
          getSnapshot: () => state,
          subscribe(fn) {
            listeners.add(fn)
            return () => void listeners.delete(fn)
          }
        },
        setDraft: text => update({ draft: text })
      },
      async () => '',
      // The plain-text record refuses more than 64 KiB.
      async text => {
        if (text.length > 65536) throw Error('limit')
      },
      () => warnings.push('warn'),
      {
        id: 'ses_1',
        status: listener => {
          tell = listener
          listener({ active, unsaved: [] })
          return () => void unwatched++
        },
        settled: () => void settled++
      }
    )
    await settle()
    update({ draft: 'x'.repeat(100 * 1024) })
    await settle()
    if (!active) {
      // Without the mirror, the old record is the only copy: its limit is real.
      assert.deepEqual(warnings, ['warn'])
      stop()
      continue
    }
    assert.deepEqual(warnings, [])
    tell({ active: true, unsaved: ['ses_1', 'other'] })
    tell({ active: true, unsaved: ['ses_1'] })
    tell({ active: true, unsaved: ['other'] })
    tell({ active: true, unsaved: ['ses_1'] })
    assert.deepEqual(warnings, ['warn', 'warn'])
    // Nothing is read or cleared before the Host answers.
    update({ phase: 'adjudicating' })
    update({ phase: 'sending' })
    assert.equal(settled, 0)
    update({ phase: 'plain', draft: '' })
    assert.equal(settled, 1)
    update({ draft: 'next' })
    assert.equal(settled, 1)
    stop()
    assert.equal(unwatched, 1)
    tell({ active: true, unsaved: [] })
    tell({ active: true, unsaved: ['ses_1'] })
    assert.deepEqual(warnings, ['warn', 'warn'])
  }
})

test('each change reports unsaved drafts, including while the OS vault refuses the record', async t => {
  const { bench, dir, vault } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const link = await bench.clientState(bench.harness(dir, () => {}).connection)
  const heard: string[][] = []
  const stop = link.watch(unsaved => heard.push(unsaved))
  link.apply({ 'dsh.conversation.a': draft('kept') }, ['dsh.conversation.big'])
  link.apply({ 'dsh.conversation.a': draft('kept') }, [])
  await link.flush()
  vault.now = false
  link.apply({ 'dsh.conversation.a': draft('kept until the vault went away') })
  await link.flush()
  assert.equal(bench.state.issue, 'storage')
  vault.now = true
  await link.flush()
  stop()
  assert.deepEqual(heard, [['big'], [], [], ['a'], []])
})

test('a draft DSH emptied after the Host accepted it leaves the saved record at once', async t => {
  const { bench, dir, store } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const link = await bench.clientState(bench.harness(dir, () => {}).connection)
  link.apply(entries)
  await link.flush()
  const saved = async () => ((await store.clientState('100')) as ClientRecord).entries
  // Typing waits for the short debounce.
  link.apply({ ...entries, 'dsh.conversation.ses_1': draft('Edited') })
  assert.equal((await saved())['dsh.conversation.ses_1'].v, withReference)
  // A sent draft is written now, so a crash cannot restore it.
  link.apply({ ...entries, 'dsh.conversation.ses_1': draft('') })
  const after = await saved()
  assert.ok(!('dsh.conversation.ses_1' in after))
  assert.equal(after['dsh.sidebar-right.v1.ses_1'].v, entries['dsh.sidebar-right.v1.ses_1'])
})

test('a plain-text copy is retired once the saved record holds its Session, so sent text cannot return', async t => {
  const { bench, dir, store } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const config = bench.harness(dir, () => {})
  const workspace = bench.state.workspace!
  // Copies written before the mirror existed, or while it was unavailable.
  await bench.unsent(workspace, 'ses_1', 'Old plain copy')
  await bench.unsent(workspace, 'ses_9', 'Not opened since')
  const link = await bench.clientState(config.connection)
  link.apply({ 'dsh.conversation.ses_1': draft('Old plain copy, now longer') })
  await link.flush()
  await new Promise(resolve => setTimeout(resolve, 450))
  assert.equal(await bench.unsent(workspace, 'ses_1'), '')
  assert.equal(await bench.unsent(workspace, 'ses_9'), 'Not opened since')
  const device = await store.read()
  assert.equal(Object.keys(device.unsent ?? {}).length, 1)
  assert.ok(!JSON.stringify(device).includes('Old plain copy'))
})

test('a save started by a sent draft cannot outlive sign-out, and the next account hears nothing of it', async t => {
  const { bench, dir, record, service, store } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const link = await bench.clientState(bench.harness(dir, () => {}).connection)
  const heard: string[][] = []
  link.watch(unsaved => heard.push(unsaved))
  link.apply(entries)
  await link.flush()
  // The sent draft's immediate save is queued; sign-out is ordered after it.
  link.apply({ ...entries, 'dsh.conversation.ses_1': draft('') })
  await bench.action({ type: 'logout' })
  assert.ok(!(await exists(await record('100'))))
  const count = heard.length
  link.apply({ 'dsh.conversation.late': draft('Late') }, ['dsh.conversation.big'])
  await link.flush()
  assert.equal(heard.length, count)
  assert.ok(!(await exists(await record('100'))))
  service.owner = 200
  await store.folder('200', dir)
  await bench.action({ type: 'login' })
  const next = await bench.clientState(bench.harness(dir, () => {}).connection)
  assert.deepEqual(next.seed(), {})
  const told: string[][] = []
  next.watch(unsaved => told.push(unsaved))
  next.apply({ 'dsh.conversation.b': draft('Second account') })
  assert.deepEqual(told, [[]])
  assert.ok(!(await exists(await record('100'))))
})
