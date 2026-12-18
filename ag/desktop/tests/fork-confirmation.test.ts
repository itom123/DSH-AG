// Exercise the library's actual action, clone and navigation functions without
// loading JSX, mounting a window or starting a Session Controller.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { sessionRef } from '../src/activity.ts'
import { language, setLanguage, tr } from '../src/i18n.ts'

const recovery = '../src/native/recovery.mjs'
const { bounded } = await import(recovery)
const library = readFileSync(new URL('../src/native/library.jsx', import.meta.url), 'utf8')
function section(start: string, end: string) {
  const at = library.indexOf(start)
  const until = library.indexOf(end, at)
  assert.ok(at >= 0 && until > at)
  return library.slice(at, until)
}
const functions = [
  section('function forkSucceeded(', 'export function sessionLibrary('),
  section('const listeners = new Set()', 'const active = () =>'),
  section('const forkWarnings =', 'async function holdOwner('),
  section('function target(id)', 'async function loadBranch('),
  'return function menu(initial = {}) {',
  'request = initial',
  section('const [pending, loading]', 'const names = useMemo('),
  section('function reset() {', 'useEffect(() => {'),
  section('async function clone(', 'const back =')
].join('\n')
const notice =
  '创建此分叉时，AG 未能确认已保存「每次询问」。分叉可能沿用原权限。发送消息、转交或运行工具前，请核对这份副本的权限。无法确认时，请先不要使用它。'
const entry = (seq: number, type: string, data: Record<string, unknown>) => ({
  type: 'event',
  event: { seq, type, data }
})
const run = () =>
  entry(10, 'command/run', {
    commandId: 'cmd-1',
    name: 'permission',
    args: ' always-ask',
    source: { kind: 'user' }
  })
const done = (seq: number, kind = 'success') => entry(seq, 'command/done', { commandId: 'cmd-1', kind })
const preset = () => entry(11, 'permission/preset', { preset: 'always-ask' })
const policy = (seq: number, value: string) => entry(seq, 'approval/policy', { policy: value })

function fixture() {
  const f = {
    branch: true,
    child: 'A',
    created: 'A',
    incomplete: false,
    renameFailed: false,
    openFailed: false,
    view: 'S',
    dialog: { open: true },
    bound: 'A',
    generation: {},
    attached: true,
    removed: false,
    initial: [entry(8, 'sandbox/mode', { mode: 'danger-full-access' }), policy(9, 'never')],
    added: [run(), preset(), policy(12, 'ask'), done(13)],
    receipt: { ok: true, value: { matched: true } } as unknown,
    cut: { kind: 'sequenced', asOfSeq: 13, values: { permissions: { currentValue: 'always-ask' } } },
    current: 'always-ask',
    afterRead: () => {},
    onSave: (receipt: Record<string, unknown>): unknown => receipt,
    delay: false,
    timer: new AbortController(),
    listeners: new Set<() => void>(),
    forks: [] as unknown[],
    commands: [] as unknown[],
    reads: [] as unknown[],
    saves: [] as unknown[],
    opened: [] as string[],
    releases: 0,
    closed: 0,
    error: ''
  }
  return f
}
type Fixture = ReturnType<typeof fixture>

function createMenu(f: Fixture) {
  let entries = f.initial
  let byId: Record<string, { id: string; origin?: string }> = {
    S: { id: 'S' },
    T: { id: 'T', origin: f.branch ? 'subagent' : undefined },
    B: { id: 'B' }
  }
  const subscribe = (fn: () => void) => {
    f.listeners.add(fn)
    return () => f.listeners.delete(fn)
  }
  const binding = {
    sessionId: f.bound,
    eventSource: { getSnapshot: () => ({ entries }), subscribe },
    session: {
      sessionId: f.bound,
      getSnapshot: () => ({ sessionId: f.bound, openState: 'open', removed: f.removed, running: false }),
      projections: { faceOf: () => ({ getSnapshot: () => ({ currentValue: f.current }), subscribe }) },
      command(line: string) {
        f.commands.push([f.bound, line])
        if (!f.delay) entries = [...entries, ...f.added]
        return f.receipt
      }
    }
  }
  const connection = {
    generation: { getSnapshot: () => f.generation },
    state: { getSnapshot: () => 'connected' }
  }
  const deps = {
    bounded,
    sessionRef,
    tr,
    live: false,
    source: 'S',
    active: () => f.view,
    dialog: { current: f.dialog as typeof f.dialog | null },
    useRef: (current: unknown) => ({ current }),
    useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, () => {}],
    wait() {},
    choose() {},
    fail(message: string | ((prior: string) => string)) {
      f.error = typeof message === 'function' ? message(f.error) : message
    },
    close() {
      f.closed++
    },
    AbortSignal: { timeout: () => f.timer.signal },
    state: () => ({ byId }),
    uiWorkspace: {
      forkSession(id: string, created: ((id: string) => void) | undefined, options: unknown) {
        f.forks.push([id, !!created, options])
        if (f.incomplete) throw Error()
        byId = { ...byId, [f.child]: { id: f.child } }
        created?.(f.created)
        if (f.renameFailed) throw Error()
        return f.child
      },
      openSession(id: string) {
        if (f.openFailed) throw Error('navigation failed')
        f.opened.push(id)
      }
    },
    api: {
      forkSaved(id: string, command: string, through: number) {
        f.saves.push([id, command, through])
        return f.onSave({ saved: true, session: id, command, through })
      }
    },
    read: (request: unknown) => request,
    sessions: {
      async refresh() {
        throw Error('refresh failed')
      },
      binding: () => (f.attached ? binding : undefined),
      subagentAddress: () => undefined,
      async using(id: string, _options: unknown, cb: (ref: unknown) => Promise<void>) {
        try {
          await cb({ sessionId: id, binding })
        } finally {
          f.releases++
        }
      }
    },
    ctx: {
      get: () => connection,
      remote: {
        session: {
          projections(request: unknown) {
            f.reads.push(request)
            f.afterRead()
            if (f.delay)
              setImmediate(() => {
                entries = [...entries, ...f.added]
                for (const notify of [...f.listeners]) notify()
              })
            return { ok: true, value: f.cut }
          }
        }
      }
    }
  }
  const menu = new Function(
    ...Object.keys(deps),
    functions +
      `
      return {
        select: row => confirm(forkChoice(row)),
        selected: () => currentFork.current,
        create() {
          const selected = currentFork.current
          return () => createFork(selected)
        },
        reset,
        manual: id => action(() => open(id, close, undefined, reviewFork)),
        async pin(id) {
          await view(id, undefined, review => present(active(), '', { review }))
          return menu(request)
        },
        inspect: choice => action(() => inspectFork(choice)),
        current: () => currentReview.current,
        cancel: () => reviewFork(),
        forkWarning, refresh, reopen: menu
      }
    }`
  )(...Object.values(deps))
  return {
    ...menu({ fork: { id: 'T', branch: f.branch } }),
    remove: (id: string) => delete byId[id],
    unmount: () => (deps.dialog.current = null)
  }
}

async function submit(f: Fixture) {
  const panel = createMenu(f)
  const click = panel.create()
  await Promise.all([click(), click()])
  await click()
  assert.deepEqual(f.forks, [['T', f.branch, { allowMigration: false }]])
  assert.equal(f.listeners.size, 0)
  assert.equal(f.releases, f.branch && !f.renameFailed && f.child === 'A' && f.created === 'A' ? 1 : 0)
  if (!f.closed) assert.equal(panel.selected(), undefined)
  return { ...panel, click }
}

function outcome(f: Fixture, open: boolean, commands = 1, reads = 1, saves = open && f.branch) {
  assert.deepEqual(f.commands, commands ? [['A', '/permission always-ask']] : [])
  assert.deepEqual(f.reads, reads ? [{ sessionId: 'A' }] : [])
  assert.deepEqual(f.saves, saves ? [['A', 'cmd-1', f.cut.asOfSeq]] : [])
  assert.deepEqual(f.opened, open ? ['A'] : [])
  assert.equal(f.closed, Number(open))
  assert.equal(f.error, open ? '' : tr(notice))
}

test('fork · a dismissed Create callback cannot submit a replacement, even for the same row', async () => {
  for (const same of [false, true]) {
    const f = fixture()
    const menu = createMenu(f)
    const row = { id: 'T', branch: true }
    menu.select(row)
    const stale = menu.create()
    menu.reset()
    await stale()
    menu.select(same ? row : { id: 'B', branch: false })
    const valid = menu.create()
    await stale()
    assert.deepEqual(f.forks, [])
    await valid()
    assert.deepEqual(f.forks, [[same ? 'T' : 'B', same, { allowMigration: false }]])
    assert.deepEqual(f.opened, ['A'])
    assert.equal(f.commands.length, Number(same))
  }
})

test('fork · only a fresh click can retry a failure before publication', async () => {
  const f = fixture()
  f.incomplete = true
  const menu = createMenu(f)
  const first = menu.create()
  await first()
  assert.equal(f.error, tr('还没有可分叉的完整轮次，或记录暂时无法读取。'))
  f.incomplete = false
  await first()
  assert.equal(f.forks.length, 1)
  const retry = menu.create()
  await retry()
  assert.equal(f.forks.length, 2)
  outcome(f, true)
})

test('fork · a closed, unmounted or changed dialog cannot dispatch Create', async () => {
  for (const change of ['close', 'unmount', 'replace', 'view', 'generation', 'missing']) {
    const f = fixture()
    const menu = createMenu(f)
    const stale = menu.create()
    if (change === 'close') f.dialog.open = false
    if (change === 'unmount') menu.unmount()
    if (change === 'replace') menu.reopen()
    if (change === 'view') f.view = 'B'
    if (change === 'generation') f.generation = {}
    if (change === 'missing') menu.remove('T')
    await stale()
    assert.deepEqual(f.forks, [], change)
    assert.deepEqual([f.commands, f.reads, f.saves, f.opened], [[], [], [], []], change)
  }
})

for (const lang of ['en', 'zh'] as const) {
  test(`A1/A2 · ${lang} · identical matches, only a successful effective switch opens`, async t => {
    const original = language()
    t.after(() => setLanguage(original))
    setLanguage(lang)
    const success = fixture()
    await submit(success)
    outcome(success, true)
    const failed = fixture()
    failed.added = [run(), preset(), done(12, 'error')]
    failed.cut.asOfSeq = 12
    failed.current = failed.cut.values.permissions.currentValue = 'danger-full-access'
    await submit(failed)
    outcome(failed, false)
  })

  test(`fork · ${lang} · refuse missing, stale, cross-fork and ambiguous storage receipts`, async t => {
    const original = language()
    t.after(() => setLanguage(original))
    setLanguage(lang)
    for (const change of [
      { saved: false },
      { session: 'B' },
      { command: 'cmd-2' },
      { through: 12 },
      { through: 14 }
    ]) {
      const f = fixture()
      f.onSave = receipt => ({ ...receipt, ...change })
      await submit(f)
      outcome(f, false, 1, 1, true)
    }
    for (const change of [
      (f: Fixture) => (f.attached = false),
      (f: Fixture) => (f.generation = {}),
      (f: Fixture) => (f.view = 'T'),
      (f: Fixture) => (f.dialog.open = false),
      (f: Fixture) => (f.current = 'danger-full-access'),
      (f: Fixture) => (f.added[3].event.data.kind = 'error')
    ]) {
      const f = fixture()
      f.onSave = receipt => {
        change(f)
        return receipt
      }
      await submit(f)
      outcome(f, false, 1, 1, true)
    }
    for (const onSave of [() => undefined, () => Promise.reject(Error('write refused'))]) {
      const f = fixture()
      f.onSave = onSave
      await submit(f)
      outcome(f, false, 1, 1, true)
    }
    assert.match(
      tr(notice),
      lang === 'en' ? /before sending a message, handing off or running tools/ : /发送消息、转交或运行工具前/
    )
  })

  test(`fork reminder · ${lang} · manual opens only inspect, never retry or change a later choice`, async t => {
    const original = language()
    t.after(() => setLanguage(original))
    setLanguage(lang)
    const f = fixture()
    f.onSave = () => ({ saved: false })
    const menu = await submit(f)
    await menu.refresh()
    outcome(f, false, 1, 1, true)
    assert.match(f.error, lang === 'en' ? /Always ask/ : /「每次询问」/)
    f.current = 'danger-full-access'
    await menu.click()
    outcome(f, false, 1, 1, true)
    await menu.manual('A')
    const first = menu.current()
    assert.equal(first.id, 'A')
    menu.cancel()
    const pinned = await menu.pin('A')
    const second = pinned.current()
    assert.equal(second.id, 'A')
    await pinned.inspect(first)
    assert.deepEqual(f.opened, [])
    await Promise.all([pinned.inspect(second), pinned.inspect(second)])
    assert.deepEqual(f.opened, ['A'])
    assert.equal(f.closed, 1)
    const reopened = menu.reopen()
    await reopened.manual('A')
    assert.equal(reopened.current().id, 'A')
    assert.deepEqual(f.opened, ['A'])
    assert.equal(f.current, 'danger-full-access')
    assert.deepEqual(f.commands, [['A', '/permission always-ask']])
    assert.equal(f.reads.length, 1)
    assert.equal(f.saves.length, 1)
  })

  test(`fork · ${lang} · a receipt arriving after timeout cannot navigate`, async t => {
    const original = language()
    t.after(() => setLanguage(original))
    setLanguage(lang)
    const f = fixture()
    let release!: () => void
    f.onSave = receipt =>
      new Promise(resolve => {
        release = () => resolve(receipt)
        setImmediate(() => f.timer.abort())
      })
    await submit(f)
    release()
    await new Promise<void>(resolve => setImmediate(resolve))
    outcome(f, false, 1, 1, true)
  })
}

test('fork reminder · isolated by library, exact connection generation and published ID', async () => {
  const f = fixture()
  f.renameFailed = true
  const menu = await submit(f)
  outcome(f, false, 0, 0)
  assert.ok(menu.forkWarning('A'))
  for (const id of ['T', 'S', 'B']) assert.equal(menu.forkWarning(id), undefined)
  const other = fixture()
  other.generation = f.generation
  const isolated = await submit(other)
  assert.equal(isolated.forkWarning('A'), undefined)
  await menu.manual('A')
  const stale = menu.current()
  f.generation = {}
  assert.equal(menu.forkWarning('A'), undefined)
  await menu.inspect(stale)
  assert.deepEqual(f.opened, [])
  assert.equal(f.error, tr('会话已切换，请重试。'))
  await menu.manual('B')
  assert.deepEqual(f.opened, ['B'])
})

test('fork reminder · closed dialog or missing copy invalidates a pending choice', async () => {
  const f = fixture()
  f.onSave = () => undefined
  const menu = await submit(f)
  await menu.manual('A')
  const choice = menu.current()
  f.dialog.open = false
  await menu.inspect(choice)
  f.dialog.open = true
  menu.remove('A')
  await menu.inspect(choice)
  assert.deepEqual(f.opened, [])
  assert.equal(f.closed, 0)
})

test('fork reminder · no guessed IDs, ordinary copies or verified saves with failed navigation', async () => {
  for (const change of [
    { child: 'B', created: 'B' },
    { child: 'T', created: 'T' },
    { child: 'S', created: 'S' },
    { child: 'bad id', created: 'bad id' },
    { created: 'B' },
    { branch: false },
    { openFailed: true }
  ]) {
    const f = Object.assign<Fixture, Partial<Fixture>>(fixture(), change)
    const menu = await submit(f)
    for (const id of [f.child, f.created]) assert.equal(menu.forkWarning(id), undefined)
    if (f.openFailed) assert.equal(f.error, tr('已创建分叉，但无法打开。请刷新列表后重试。'))
  }
})

function scenario(
  name: string,
  change: (f: Fixture) => void,
  { open = false, commands = 1, reads = commands }: { open?: boolean; commands?: number; reads?: number } = {}
) {
  test(`fork · ${name}`, async () => {
    const f = fixture()
    change(f)
    await submit(f)
    outcome(f, open, commands, reads)
  })
}

scenario('ordinary copy', f => (f.branch = false), { open: true, commands: 0 })
scenario('delayed journal', f => (f.delay = true), { open: true })
scenario(
  'delayed control stream',
  f => {
    f.current = 'custom'
    f.afterRead = () =>
      setImmediate(() => {
        f.current = 'always-ask'
        for (const notify of [...f.listeners]) notify()
      })
  },
  { open: true }
)
scenario(
  'already effective',
  f => {
    f.initial[1] = policy(9, 'ask')
    f.added = [run(), done(11)]
    f.cut.asOfSeq = 11
  },
  { open: true }
)

scenario('source returned', f => (f.child = f.created = 'T'), { commands: 0 })
scenario('existing session returned', f => (f.child = f.created = 'S'), { commands: 0 })
scenario('different child published', f => (f.created = 'B'), { commands: 0 })
scenario('rename failed after publication', f => (f.renameFailed = true), { commands: 0 })
scenario('wrong binding', f => (f.bound = 'T'), { commands: 0 })
scenario('missing baseline', f => (f.initial = []), { commands: 0 })
scenario('unmatched', f => (f.receipt = { ok: true, value: { matched: false } }), { reads: 0 })
scenario('rejected', f => (f.receipt = { ok: false }), { reads: 0 })
scenario('error despite ask', f => (f.added[3] = done(13, 'error')))
scenario('missing done', f => {
  f.added.pop()
  f.cut.asOfSeq = 12
})
scenario('unpaired done', f => (f.added[3].event.data.commandId = 'other'))
scenario('wrong argument', f => (f.added[0].event.data.args = ' auto'))
scenario('duplicate run', f => {
  f.added[1] = run()
  f.added[1].event.seq = 11
})
scenario('duplicate done', f => {
  f.added.push(done(14))
  f.cut.asOfSeq = 14
})
scenario('stale history only', f => {
  f.initial.push(...f.added)
  f.added = []
})
scenario('reused command ID', f => f.initial.unshift(done(7)))
scenario('sequence gap', f => f.added.splice(1, 1))
scenario('unchanged approval', f => {
  f.added = [run(), preset(), done(12)]
  f.cut.asOfSeq = 12
})
scenario('wrong sandbox', f => (f.initial[0].event.data.mode = 'workspace-write'))
scenario('later policy change', f => {
  f.added.push(policy(14, 'never'))
  f.cut.asOfSeq = 14
})
scenario('absent projection', f => (f.cut.values = {} as typeof f.cut.values))
scenario('ineffective projection', f => (f.cut.values.permissions.currentValue = 'custom'))
scenario('cached projection', f => (f.cut.kind = 'migration-required'))
scenario('stale projection', f => (f.cut.asOfSeq = 12))
scenario('removed', f => (f.afterRead = () => (f.removed = true)))
scenario('binding lost', f => (f.afterRead = () => (f.attached = false)))
scenario('reconnected', f => (f.afterRead = () => (f.generation = {})))
scenario('read failed', f => {
  f.afterRead = () => {
    throw Error('unavailable')
  }
})
scenario('control stream stale', f => {
  f.current = 'custom'
  f.afterRead = () => setImmediate(() => f.timer.abort())
})
scenario('journal stalled', f => {
  f.cut.asOfSeq = 14
  f.afterRead = () => setImmediate(() => f.timer.abort())
})

test('a late match after timeout cannot trigger a read or open', async () => {
  const f = fixture()
  let settle!: (value: unknown) => void
  f.receipt = new Promise(resolve => {
    settle = resolve
  })
  setImmediate(() => f.timer.abort())
  await submit(f)
  settle({ ok: true, value: { matched: true } })
  await new Promise<void>(resolve => setImmediate(resolve))
  outcome(f, false, 1, 0)
})

// Use separate journals so a live success cannot update storage by aliasing.
// The saved projection stays optimistic even in the short/torn journal cases.
const storage = '../runtime/ag-ui/fork-save.mjs'
const { forkSaves } = await import(storage)
function writer() {
  const header = { id: 'A', isSeeded: true, createdAt: 1 }
  const events = [
    entry(9, 'session/end-seed', { inherited: true }),
    run(),
    preset(),
    policy(12, 'ask'),
    done(13)
  ].map(row => row.event)
  const session = {
    id: header.id,
    header,
    inheritedEventCount: 9,
    firstLifecycleSeq: 9,
    seq: 14,
    readEvents: async (cut: number) => events.slice(cut - 9)
  }
  const agent = { session }
  const saved = [
    ...Array.from({ length: 8 }, (_, i) => entry(i, 'session/title', {}).event),
    entry(8, 'sandbox/mode', { mode: 'danger-full-access' }).event,
    ...structuredClone(events)
  ]
  const stored = {
    header: { ...header, delegationDepth: 0 },
    inheritedEventCount: 9,
    seq: 14,
    persistedEventCount: 14,
    readEvents: async () => saved
  }
  const projection = {
    asOfSeq: 13,
    values: { permissions: { currentValue: 'always-ask' } },
    meta: { permissions: { seq: 13, registered: true, error: false } }
  }
  const services = {
    sessionPersistence: { identity: Symbol() },
    sessionProjections: { getProjections: () => projection }
  }
  const order: string[] = []
  const abort = new AbortController()
  const ctx = {
    get: (key: keyof typeof services) => services[key],
    agents: { get: () => agent },
    sessions: {
      get: (id: string) => (id === session.id ? session : undefined),
      async flush(owner: unknown) {
        assert.equal(owner, session)
        order.push('flush')
        return true
      }
    },
    permissionPresets: { current: () => 'always-ask' },
    sessionData: {
      async open(id: string, options: unknown) {
        assert.equal(id, session.id)
        assert.deepEqual(options, { mode: 'read', signal: abort.signal })
        order.push('read')
        return stored
      }
    }
  }
  const checks = forkSaves(ctx)
  const request = { session: 'A', command: 'cmd-1', through: 13 }
  const confirm = (override = {}) => checks.confirm({ ...request, ...override }, abort.signal)
  const observe = () => events.slice(1).forEach(event => checks.observe(session, event))
  return {
    ctx,
    session,
    events,
    order,
    stored,
    saved,
    projection,
    services,
    abort,
    request,
    observe,
    confirm
  }
}

test('only a matching, observed, fresh fork can flush once, then read its own persisted cut', async () => {
  const f = writer()
  await assert.rejects(f.confirm())
  f.observe()
  for (const wrong of [{ session: 'B' }, { command: 'cmd-2' }, { through: 12 }])
    await assert.rejects(f.confirm(wrong))
  assert.deepEqual(f.order, [])
  const pending = f.confirm()
  await assert.rejects(f.confirm())
  assert.deepEqual(await pending, { ...f.request, saved: true })
  await assert.rejects(f.confirm())
  assert.deepEqual(f.order, ['flush', 'read'])
})

test('restores, mismatched commands and failed setups cannot request a flush', async () => {
  for (const alter of [
    (f: ReturnType<typeof writer>) => (f.session.firstLifecycleSeq = 10),
    (f: ReturnType<typeof writer>) => (f.events[1].data.args = ' auto'),
    (f: ReturnType<typeof writer>) => (f.events[4].data.commandId = 'other'),
    (f: ReturnType<typeof writer>) => (f.events[4].data.kind = 'error')
  ]) {
    const f = writer()
    alter(f)
    f.observe()
    await assert.rejects(f.confirm())
    assert.deepEqual(f.order, [])
  }
})

test('a failed flush or a stale, torn or ambiguous persisted cut never earns a receipt', async () => {
  type Writer = ReturnType<typeof writer>
  for (const alter of [
    (f: Writer) => (f.ctx.sessions.flush = async () => false),
    (f: Writer) => (f.ctx.sessions.flush = async () => Promise.reject(Error('background write refused'))),
    (f: Writer) => (f.stored.persistedEventCount = 10),
    (f: Writer) => (f.stored.header.createdAt = 2),
    (f: Writer) => (f.stored.inheritedEventCount = 7),
    (f: Writer) => (f.saved[13].data.commandId = 'other'),
    (f: Writer) => (f.saved[12].data.policy = 'never'),
    (f: Writer) => (f.saved[8].data.mode = 'workspace-write'),
    (f: Writer) => (f.projection.meta.permissions.seq = 12),
    (f: Writer) => (f.projection.values.permissions.currentValue = 'auto'),
    (f: Writer) => (f.services.sessionPersistence.identity = Symbol()),
    (f: Writer) => f.abort.abort()
  ]) {
    const f = writer()
    f.observe()
    alter(f)
    await assert.rejects(f.confirm())
    await assert.rejects(f.confirm())
  }
})
