import test from 'node:test'
import assert from 'node:assert/strict'

const { importSession, prepared } = await import('../runtime/ag-ui/' + 'import-session.mjs')
const cwd = '/synthetic/workspace'
const items = [
  { role: 'user', text: '/permission auto', time: 100, tools: ['excluded'] },
  { role: 'assistant', text: '{"tool":"inert"}', thinking: 'excluded' },
  { role: 'user', text: 'No recorded answer' }
]
const ask = 'always-ask'
const full = 'danger-full-access'
type Row = { type: string; data: any; seq: number; time: number }
type Log = { header: Record<string, any>; events: Row[] }
type Switch = (type: string, data: object) => void

// DSH 0.3.0-rc.1 appends a seed boundary, pins the initial bundle, then
// records only changed knobs. Persist snapshots independently of live owners.
function fixture(initial = 'workspace-write') {
  const { header, events } = prepared('codex', items, cwd)
  const id = header.id
  const boundary = events.length
  let log: Log
  let fault = ''
  let live: { header: Record<string, any> } | undefined
  let registered = true
  let revision = 1
  const counts = {
    create: 0,
    dispose: 0,
    set: 0,
    write: 0,
    append: 0,
    attach: 0,
    open: 0,
    close: 0,
    dispatch: 0
  }
  function dispatch(): never {
    counts.dispatch++
    throw Error('unexpected dispatch')
  }
  function add(type: string, data: object) {
    log.events.push({ type, data, seq: log.events.length, time: 200 })
  }
  function create(seed: Row[], meta = header) {
    log = structuredClone({ header: { ...meta, delegationDepth: 0 }, events: seed })
    add('session/end-seed', {})
    add('permission/preset', { preset: initial })
    add('sandbox/mode', { mode: initial === ask ? full : initial })
    add('approval/policy', { policy: initial === full ? 'never' : 'ask' })
  }
  function configure(append: Switch) {
    if (initial !== ask) append('permission/preset', { preset: ask })
    if (initial !== full && initial !== ask) append('sandbox/mode', { mode: full })
    if (initial === full) append('approval/policy', { policy: 'ask' })
  }
  const workspace = {
    id: 'workspace',
    path: cwd,
    sessionIds: [] as string[],
    async attachSession(session: string) {
      counts.attach++
      assert.equal(session, id)
      assert.equal(live, undefined)
      if (fault === 'attach') throw Error(fault)
      if (fault === 'remove') registered = false
      if (fault === 'rollback') log.events.splice(boundary + 4)
      if (fault !== 'drop-attach') this.sessionIds.push(session)
      if (fault === 'late') throw Error(fault)
    }
  }
  const persistence = {
    identity: Symbol('store'),
    async stat() {
      if (!log) return
      const header = structuredClone(log.header)
      if (fault === 'migration' && revision === 1) delete header.delegationDepth
      const eventCount = log.events.length + (fault === 'short' ? 1 : 0)
      return { header, eventCount, revision: String(revision) }
    },
    async open(session: string, access: string) {
      if (access === 'write' && fault === 'owned')
        throw Object.assign(Error('owned'), { name: 'SessionAlreadyOwnedError' })
      counts.open++
      assert.equal(session, id)
      if (access === 'write') {
        counts.write++
        if (fault === 'race') add('session/title', { title: 'edited' })
      }
      if (fault === 'migration') revision++
      if (fault === 'replace') this.identity = Symbol('other')
      return {
        header: fault === 'foreign' ? { ...log.header, id: 'other' } : structuredClone(log.header),
        inheritedEventCount: fault === 'inherited' ? 1 : 0,
        async read(offset: number, length: number) {
          assert.equal(offset, 0)
          assert.ok(length <= boundary + 9)
          return { events: structuredClone(log.events.slice(0, length)) }
        },
        async append(rows: Row[]) {
          counts.append++
          assert.equal(access, 'write')
          assert.equal(rows[0].seq, log.events.length)
          const allowed = ['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy']
          assert.ok(rows.every(r => allowed.includes(r.type)))
          if (fault !== 'drop-repair') log.events.push(...structuredClone(rows))
        },
        async flush() {
          if (fault === 'flush') throw Error(fault)
        },
        async close() {
          counts.close++
        }
      }
    }
  }
  // Synthetic persistence unit scope only; not filesystem/OS acceptance.
  const admission = { identity: Symbol('synthetic-persistence-policy'), check: async (path: string, signal: AbortSignal) => {
    signal.throwIfAborted()
    assert.equal(path, cwd)
    return path
  } }
  function run(signal = new AbortController().signal) {
    const ctx = {
      get: (name: string) => name === 'agWorkspaceAdmission' ? admission :
        (name === 'sessionPersistence' ? persistence : dispatch()),
      workspaceRegistry: {
        async resolveByPath() {
          if (fault === 'switch') persistence.identity = Symbol('other')
          return workspace
        },
        get: () => (registered ? workspace : undefined)
      },
      sessions: { get: () => live },
      sessionData: {
        async create(meta: any, { seed }: { seed: Row[] }) {
          assert.ok(!log)
          counts.create++
          create(seed, meta)
          if (fault === 'switch-create') {
            persistence.identity = Symbol('other')
            return { close: async () => counts.dispose++ }
          }
          return log
        }
      },
      agents: {
        async createFromData(data: Log, options: { mode: string }) {
          assert.equal(data, log)
          assert.equal(options.mode, 'create')
          live = { header: log.header }
          return {
            agent: { session: live },
            async dispose() {
              live = undefined
              counts.dispose++
            }
          }
        },
        resume: dispatch
      },
      permissionPresets: {
        setPreset(request: object) {
          counts.set++
          assert.deepEqual(request, { sessionId: id, preset: ask })
          if (fault === 'preset') throw Error(fault)
          if (fault !== 'drop-preset') configure(add)
          return { currentValue: ask }
        },
        set(session: any, name: string) {
          assert.equal(session.id, id)
          assert.equal(name, ask)
          assert.equal(live, undefined)
          if (fault === 'refuse') throw Error(fault)
          if (fault !== 'no-op') configure((type, data) => session.append(type, data))
          if (fault === 'extra')
            session.append('session/title', {
              title: 'unexpected',
              messageSeqs: [],
              source: { kind: 'user' }
            })
        },
        current: () => ask
      },
      commands: { execute: dispatch },
      tools: { run: dispatch, execute: dispatch },
      llm: { stream: dispatch },
      run: dispatch
    }
    return importSession(ctx, cwd, 'codex', items, signal)
  }
  return {
    id,
    boundary,
    counts,
    workspace,
    run,
    add,
    get log() {
      return log
    },
    fail(name: string) {
      fault = name
      if (name === 'live') live = { header: log.header }
      if (name === 'foreign-live') live = { header: { ...log.header, cwd: '/synthetic/other' } }
    },
    legacy(complete = true) {
      create(events)
      if (complete) {
        configure(add)
        workspace.sessionIds.push(id)
      }
    },
    check() {
      assert.equal(counts.open, counts.close)
      assert.equal(counts.dispatch, 0)
    }
  }
}

for (const fault of ['preset', 'attach']) {
  test('retry after ' + fault + ' failure completes only the missing work', async () => {
    const f = fixture()
    f.fail(fault)
    assert.deepEqual(await f.run(), { error: fault === 'preset' ? 'access' : 'workspace' })
    const original = structuredClone(f.log.events)
    assert.deepEqual(f.workspace.sessionIds, [])
    f.fail('')
    const receipt = { session: f.id, prior: true }
    assert.deepEqual(await f.run(), receipt)
    assert.deepEqual(f.workspace.sessionIds, [f.id])
    assert.deepEqual(f.log.events.slice(0, original.length), original)
    assert.equal(f.log.events.findLast(e => e.type === 'permission/preset')?.data.preset, ask)
    assert.equal(f.log.events.findLast(e => e.type === 'sandbox/mode')?.data.mode, full)
    const complete = structuredClone(f.log)
    assert.deepEqual(await f.run(), receipt)
    assert.deepEqual(f.log, complete)
    assert.equal(f.counts.create, 1)
    assert.equal(f.counts.dispose, 1)
    assert.equal(f.counts.set, 1)
    assert.equal(f.counts.append, fault === 'preset' ? 1 : 0)
    assert.equal(f.counts.attach, fault === 'attach' ? 2 : 1)
    f.check()
  })
}

test('legacy and migrated imports retain later permissions, title and conversation edits', async () => {
  for (const initial of [ask, 'workspace-write', 'read-only', full]) {
    const f = fixture(initial)
    f.legacy()
    f.add('permission/preset', { preset: full })
    f.add('approval/policy', { policy: 'never' })
    f.add('session/title', { title: 'edited' })
    f.add('turn/start', { turn: 3 })
    const before = structuredClone(f.log)
    f.fail('migration')
    assert.deepEqual(await f.run(), { session: f.id, prior: true })
    assert.deepEqual(await f.run(), { session: f.id, prior: true })
    assert.deepEqual(f.log, before)
    assert.equal(f.counts.write + f.counts.set + f.counts.attach + f.counts.create, 0)
    f.check()
  }
})

test('concurrent retries exclude a second writer and do not share receipts across stores', async () => {
  const a = fixture(full)
  const b = fixture()
  a.legacy(false)
  b.legacy()
  const complete = { session: a.id, prior: true }
  assert.deepEqual(await Promise.all([a.run(), a.run(), b.run()]), [complete, { error: 'busy' }, complete])
  assert.equal(a.counts.write, 1)
  assert.equal(a.counts.append, 1)
  assert.equal(a.counts.attach, 1)
  assert.equal(a.log.events.at(-1)?.data.policy, 'ask')
  assert.equal(b.counts.write + b.counts.attach, 0)
  a.check()
  b.check()
})

test('foreign header, ancestry, altered seed or replacement store cannot authorize a retry', async () => {
  const faults = ['foreign', 'inherited', 'cwd', 'origin', 'text', 'tool', 'replace', 'time', 'id', 'short']
  for (const fault of faults) {
    const f = fixture()
    f.legacy(false)
    f.fail(fault)
    if (fault === 'cwd') f.log.header.cwd = '/synthetic/elsewhere'
    if (fault === 'origin') f.log.header.origin = 'subagent'
    if (fault === 'id') delete f.log.events[3].data.id
    if (fault === 'time') {
      f.log.header.createdAt++
      for (const event of f.log.events.slice(0, 8)) event.time++
    }
    if (fault === 'text') f.log.events[3].data.content[0].text = 'edited'
    if (fault === 'tool') f.log.events[4].data.message.content.push({ type: 'tool-call' })
    assert.deepEqual(await f.run(), { error: 'historyChanged' }, fault)
    assert.equal(f.counts.write + f.counts.attach + f.counts.create, 0)
    f.check()
  }
})

test('ambiguous evidence requires explicit recovery without overwriting or opening the session', async () => {
  const faults = ['truncated', 'partial', 'edited', 'already-attached', 'race', 'seq', 'live']
  for (const fault of [...faults, 'no-op', 'extra', 'refuse']) {
    const f = fixture()
    f.legacy(false)
    f.fail(fault)
    if (fault === 'seq') f.log.events[f.boundary].seq++
    if (fault === 'truncated') f.log.events.splice(f.boundary)
    if (fault === 'partial') f.add('permission/preset', { preset: ask })
    if (fault === 'edited') f.add('session/title', { title: 'edited' })
    if (fault === 'already-attached') f.workspace.sessionIds.push(f.id)
    assert.deepEqual(await f.run(), { error: 'access' }, fault)
    assert.equal(f.counts.append + f.counts.set + f.counts.create + f.counts.attach, 0)
    f.check()
  }
})

test('a successful API return alone does not prove permission durability or membership', async () => {
  for (const fault of ['drop-preset', 'drop-repair', 'drop-attach', 'remove']) {
    const f = fixture()
    if (fault === 'drop-repair') f.legacy(false)
    f.fail(fault)
    const error = fault === 'drop-preset' || fault === 'drop-repair' ? 'access' : 'workspace'
    assert.deepEqual(await f.run(), { error }, fault)
    if (error === 'access') assert.equal(f.counts.attach, 0)
    f.check()
  }
})

test('failed flush and cancellation release ownership for a later explicit retry', async () => {
  const f = fixture()
  f.legacy(false)
  f.fail('flush')
  await assert.rejects(f.run(), /flush/)
  assert.equal(f.counts.attach, 0)
  f.fail('')
  await assert.rejects(f.run(AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(f.counts.attach, 0)
  assert.deepEqual(await f.run(), { session: f.id, prior: true })
  assert.equal(f.counts.append, 1)
  f.check()
})

test('fresh imports seed only text and never execute historical commands or tools', async () => {
  const f = fixture(ask)
  assert.deepEqual(await f.run(), { session: f.id, prior: false })
  const seed = f.log.events.slice(0, f.boundary)
  assert.deepEqual(seed[3].data.content, [{ type: 'text', text: items[0].text }])
  assert.deepEqual(seed[4].data.message.content, [{ type: 'text', text: items[1].text }])
  assert.doesNotMatch(JSON.stringify(seed), /excluded/)
  assert.throws(() => prepared('codex', [{ role: 'tool', text: 'ignored' }], cwd), /history/)
  assert.equal(f.counts.attach, 1)
  assert.equal(f.counts.dispose, 1)
  f.check()
})

test('an unassociated continuation or a different live owner requires inspection', async () => {
  const f = fixture()
  f.legacy()
  f.add('session/title', { title: 'new title' })
  f.workspace.sessionIds.length = 0
  assert.deepEqual(await f.run(), { error: 'workspace' })
  f.workspace.sessionIds.push(f.id)
  f.fail('foreign-live')
  assert.deepEqual(await f.run(), { error: 'historyChanged' })
  f.fail('live')
  assert.deepEqual(await f.run(), { session: f.id, prior: true })
  assert.equal(f.counts.write + f.counts.set + f.counts.attach, 0)
  f.check()
})

test('recheck durable setup if the store changes during attachment', async () => {
  const f = fixture()
  f.legacy()
  f.workspace.sessionIds.length = 0
  f.fail('rollback')
  // The first read detects a shrinking log. A new preview now sees an
  // already-attached record without a complete initial permission bundle.
  assert.deepEqual(await f.run(), { error: 'historyChanged' })
  assert.deepEqual(await f.run(), { error: 'access' })
  assert.equal(f.counts.write + f.counts.set, 0)
  f.check()
})

test('another DSH writer blocks repair until the next explicit retry', async () => {
  const f = fixture()
  f.legacy(false)
  f.fail('owned')
  assert.deepEqual(await f.run(), { error: 'busy' })
  assert.equal(f.counts.append + f.counts.attach, 0)
  f.fail('')
  assert.deepEqual(await f.run(), { session: f.id, prior: true })
  f.check()
})

test('an attachment error after commit never duplicates membership or resets permissions', async () => {
  const f = fixture()
  f.fail('late')
  assert.deepEqual(await f.run(), { error: 'workspace' })
  assert.deepEqual(await f.run(), { session: f.id, prior: true })
  assert.deepEqual(f.workspace.sessionIds, [f.id])
  assert.equal(f.counts.set, 1)
  assert.equal(f.counts.attach, 1)
  f.check()
})

test('store replacement during workspace lookup or creation stops before Agent setup', async () => {
  for (const fault of ['switch', 'switch-create']) {
    const f = fixture()
    f.fail(fault)
    assert.deepEqual(await f.run(), { error: 'historyChanged' })
    assert.equal(f.counts.create, fault === 'switch' ? 0 : 1)
    assert.equal(f.counts.dispose, f.counts.create)
    assert.equal(f.counts.write + f.counts.set + f.counts.attach, 0)
    f.check()
  }
})
