// The two pinned DSH client factories, synthetic stores and a recording
// commands.execute port. A rejected attempt still counts as an attempt.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'

const approvals = '../scripts/approval-ui.mjs'
const workbench = '../scripts/workbench-ui.mjs'
const { approvalUI, permissionCommand } = await import(approvals)
const { commandClient } = await import(workbench)
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
type Peer = Record<string, any>
const noop = () => {}
const ok = (value: unknown) => ({ ok: true, value })
const flush = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve()
}
function store(value: unknown) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    set(next: unknown, notify = true) {
      value = next
      if (notify) for (const listener of [...listeners]) listener()
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    listeners
  }
}
const replace = (text: string, from: string, to: string, count = 1) => {
  assert.equal(text.split(from).length - 1, count, from)
  return text.split(from).join(to)
}
function client(name: string, pin: string, stage: (src: string) => string) {
  const id = '@deepseek-ai/dsh-client-ui-' + name
  const src = readFileSync(join(stock, id, 'lib/client.js'), 'utf8')
  assert.equal(createHash('sha256').update(src).digest('hex'), pin)
  const element = (_type: unknown, props: Peer) => ({ props })
  const modules: Peer = {
    '@deepseek-ai/cordis': {
      Service: class {
        ctx: Peer
        constructor(ctx: Peer, key: string) {
          this.ctx = ctx
          ctx[key] = this
        }
      }
    },
    '@deepseek-ai/dsh-client-store': { createSnapshotStore: store },
    '@deepseek-ai/dsh-client-ui-primitives/client': { useAnchoredMaxHeight: () => 300 },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    react: {
      useRef: (current: unknown) => ({ current }),
      useMemo: (fn: () => unknown) => fn(),
      useCallback: (fn: unknown) => fn,
      useSyncExternalStore: (_: unknown, read: () => unknown) => read(),
      useState: (value: unknown) => [value, noop],
      useEffect: noop
    }
  }
  let api!: Peer
  const load = (entry: Peer) => {
    assert.equal(entry.id, id)
    api = entry.factory((key: string) => {
      assert.ok(Object.hasOwn(modules, key), key)
      return modules[key]
    })
  }
  new Function('window', 'globalThis', stage(src))({ __ModuleLoader__: { load } }, realm)
  return api
}
const realm = { document: { documentElement: { dataset: { agLocale: 'en' } } } }
const commands = client('commands', '9ec3e252edff9dd2555b740c69997752576389297683b40db33739f1e00c4e95', src =>
  commandClient(permissionCommand(src, replace), replace)
)
const permission = client(
  'permission-presets',
  '95969e6f447b45d0254f04fc30204bee85a79dee15a258ef48783c3a0a7b998a',
  src => approvalUI(src, replace)
)
const builtin = {
  name: 'permission',
  definitionId: '@deepseek-ai/dsh-permission-presets',
  input: { hint: '<preset>' }
}
const foreign = { ...builtin, definitionId: 'other' }
const options = ['always-ask', 'workspace-write', 'danger-full-access', 'auto'].map(value => ({
  value,
  name: value
}))

const success = () => ok({ commandId: 'c1', result: { kind: 'success' } })
function fixture(lang = 'en') {
  realm.document.documentElement.dataset.agLocale = lang
  const events = new EventEmitter()
  const face = store({ currentValue: 'always-ask' })
  const state = store({ openState: 'open' })
  const attempts: string[] = []
  const notices: string[] = []
  const executed: Peer[] = []
  const edits: string[] = []
  const guards: Peer[] = []
  const session: Peer = {
    sessionId: 'A',
    ...state,
    projections: { faceOf: () => face },
    command: () => assert.fail('Session.command drops the outcome')
  }
  const input = { focus: noop, notify: (_level: string, text: string) => notices.push(text) }
  const scope = {
    session,
    effect: (fn: () => unknown) => fn(),
    get: (name: string) => (name === 'conversation' ? { input: { for: () => input } } : undefined),
    bail: (_: unknown, key: string, payload: Peer) => {
      edits.push(key)
      if (key === 'slash/input-consume-token') guards.push(payload.guard)
      return true
    }
  }
  const live: Peer = { binding: { session, ctx: scope, sessionId: 'A' } }
  const peer: Peer = {
    apply: (preset: string) => {
      face.set({ currentValue: preset })
      return success()
    }
  }
  const remote: Peer = {
    $on: events.on.bind(events),
    commands: {
      list: async () => ok([builtin]),
      execute: async (id: string, line: string, attachments: unknown[]) => {
        attempts.push(line)
        assert.equal(id, 'A')
        assert.deepEqual(attachments, [])
        return peer.apply(line.slice('/permission '.length))
      }
    },
    permissionPresets: { catalog: async () => ok({ options }) }
  }
  const ctx: Peer = {
    effect: scope.effect,
    plugin: (Service: new (ctx: Peer) => Peer) => new Service(ctx),
    inject: (_: string[], setup: (scope: Peer) => void) => setup(ctx),
    get: (key: string) => ctx[key],
    remote,
    events: { dispatch: () => [(_id: string, _name: string, result: Peer) => executed.push(result)] },
    on: events.on.bind(events),
    connection: { generation: store({ id: 1 }) },
    inputTriggers: { registerSource: () => noop },
    sessions: {
      binding: () => live.binding,
      sessionOf: (owner: Peer) => owner.session,
      scope: () => live.binding?.ctx,
      subagentAddress: noop,
      using: async (_: string, _opts: Peer, run: (ref: Peer) => unknown) => run(live)
    },
    locale: { bind: () => (key: string) => key, register: () => noop },
    configForms: { describe: () => ({}) },
    slots: {
      inject: (slot: string, setup: () => void) => {
        if (slot === 'conversation.input.overlay') setup()
      },
      register: (spec: Peer, component: unknown) => {
        if (spec.id === 'command-popup') ctx.card = component
      }
    }
  }
  commands.apply(ctx)
  const runtime = ctx.commandUi
  permission.apply(ctx)
  const popup = runtime.popupFor(scope)
  const snapshot = () => popup.state.getSnapshot()
  const open = async (line = '/permission', attachments = 0) => {
    const signal = new AbortController().signal
    const action = await runtime.matchEnter({ sessionId: 'A' }, line, signal, { attachments })
    await flush()
    return action
  }
  const view = () => {
    const props: Peer[] = []
    function visit(node: Peer): void {
      if (Array.isArray(node)) return node.forEach(visit)
      if (node?.props) {
        props.push(node.props)
        visit(node.props.children)
      }
    }
    visit(ctx.card({ popup, t: ctx.locale.bind() }))
    return {
      card: props.find(p => p.onKeyDown)!,
      alert: props.find(p => p.role === 'alert'),
      rows: props.filter(p => p.role === 'option'),
      risk: props.find(p => p.onConfirm)!
    }
  }
  function closed() {
    assert.equal(snapshot().open, false)
    assert.equal(snapshot().acknowledged, false)
    assert.equal(snapshot().confirming, null)
    assert.equal(face.listeners.size, 0)
    assert.equal(state.listeners.size, 0)
    assert.equal(popup.state.listeners.size, 0)
  }
  return {
    face,
    state,
    session,
    remote,
    live,
    events,
    runtime,
    attempts,
    notices,
    executed,
    peer,
    edits,
    guards,
    input,
    popup,
    snapshot,
    open,
    view,
    closed
  }
}

type Fixture = ReturnType<typeof fixture>
const retire: Record<string, (f: Fixture) => void> = {
  'same descriptor after refresh': f => f.events.emit('commands/change'),
  'preset changed': f => f.events.emit('agent-preset/selected', 'A'),
  'catalog invalidated': f => f.events.emit('permission-presets/catalog-changed'),
  'projection withdrawn': f => f.face.set(undefined),
  'effective value changed': f => f.face.set({ currentValue: 'workspace-write' }),
  'session removed': f => f.state.set({ openState: 'open', removed: true }),
  'contribution takes over': f => f.runtime.register({ name: 'permission', available: () => true })
}
for (const [reason, invalidate] of Object.entries(retire)) {
  test('dismiss and clear acknowledged Full Access on ' + reason, async () => {
    const f = fixture()
    await f.open()
    await f.popup.select(2)
    f.popup.acknowledge(true)
    assert.equal(f.snapshot().acknowledged, true)
    invalidate(f)
    f.closed()
    await f.popup.confirm()
    assert.deepEqual(f.attempts, [])
    assert.deepEqual(f.edits, [])
  })
}

// Mutate without notification, as when a projection is already readable
// before its batched subscriber runs. Exercise the action checks separately.
const silent: Record<string, (f: Fixture) => void> = {
  pending: f => (f.runtime.directory.entry('A').state = 'pending'),
  failed: f => (f.runtime.directory.entry('A').state = 'failed'),
  withdrawn: f => (f.runtime.directory.entry('A').commands = []),
  replaced: f => (f.runtime.directory.entry('A').commands = [{ ...builtin }]),
  shadowed: f => (f.runtime.directory.entry('A').commands = [foreign]),
  rebound: f => (f.live.binding = { ...f.live.binding }),
  session: f => (f.live.binding.session = { ...f.session }),
  address: f => (f.session.sessionId = 'B'),
  scope: f => (f.live.binding.ctx = { ...f.live.binding.ctx }),
  connection: f => f.runtime.ctx.connection.generation.set({ id: 2 }, false),
  subagent: f => (f.runtime.sessions().subagentAddress = () => ({})),
  projection: f => f.face.set({ currentValue: 'workspace-write' }, false),
  decoration: f => f.runtime.live.decorations.delete('permission')
}
for (const [reason, invalidate] of Object.entries(silent)) {
  test('revalidate a silent change at selection and confirmation — ' + reason, async () => {
    for (const gesture of ['Enter', 'pointer', 'risk', 'confirm']) {
      const f = fixture()
      await f.open()
      assert.equal(f.snapshot().status, 'ready')
      f.popup.move(1)
      const { card, rows } = f.view()
      if (gesture === 'confirm') {
        await f.popup.select(2)
        f.popup.acknowledge(true)
        assert.equal(f.snapshot().acknowledged, true)
      }
      invalidate(f)
      if (gesture === 'Enter') card.onKeyDown({ key: 'Enter', preventDefault: noop })
      if (gesture === 'pointer') rows[1].onClick()
      if (gesture === 'risk') await f.popup.select(2)
      if (gesture === 'confirm') await f.popup.confirm()
      await flush()
      assert.deepEqual(f.attempts, [], gesture)
      assert.deepEqual(f.edits, [], gesture)
      f.closed()
    }
  })
}

test('a same-name foreign command cannot open the built-in permission picker', async () => {
  for (const descriptor of [foreign, { name: 'permission' }]) {
    const f = fixture()
    f.remote.commands.list = async () => ok([descriptor])
    await f.open()
    f.closed()
    assert.deepEqual(f.attempts, [])
    assert.deepEqual(f.edits, [])
  }
})

test('a late options reply cannot reinstate an invalidated picker', async () => {
  const f = fixture()
  let resolve!: (result: unknown) => void
  const pending = new Promise(done => {
    resolve = done
  })
  f.remote.permissionPresets.catalog = () => pending
  f.events.emit('permission-presets/catalog-changed')
  await f.open()
  assert.equal(f.snapshot().open, true)
  assert.equal(f.snapshot().status, 'pending')
  f.face.set({ currentValue: 'workspace-write' })
  f.closed()
  resolve(ok({ options }))
  await flush()
  f.closed()
  assert.deepEqual(f.attempts, [])
})

test('equal projections, other presets and a double click preserve a valid switch', async () => {
  const f = fixture()
  await f.open('/权限')
  f.face.set({ currentValue: 'always-ask' })
  f.events.emit('agent-preset/selected', 'B')
  await Promise.all([f.popup.select(1), f.popup.select(1)])
  assert.deepEqual(f.attempts, ['/permission workspace-write'])
  assert.deepEqual(f.edits, ['slash/input-consume-token'])
  f.closed()
})

test('recheck after synchronous submitting observers, before the command call', async () => {
  const f = fixture()
  await f.open()
  const off = f.popup.state.subscribe(() => {
    if (f.snapshot().submitting) f.live.binding = { ...f.live.binding }
  })
  await f.popup.select(1)
  off()
  f.closed()
  assert.deepEqual(f.attempts, [])
  assert.deepEqual(f.edits, [])
})

test('old key, row, checkbox and confirm callbacks never act on a fresh opening', async () => {
  const f = fixture()
  await f.open()
  f.popup.move(1)
  const { card, rows } = f.view()
  await f.popup.select(2)
  const previous = f.view().risk
  previous.onAcknowledgedChange(true)
  assert.equal(f.snapshot().acknowledged, true)
  f.events.emit('commands/change')
  f.closed()
  await f.open()
  rows[1].onClick()
  card.onKeyDown({ key: 'Enter', preventDefault: noop })
  await f.popup.select(2)
  previous.onAcknowledgedChange(true)
  assert.equal(f.snapshot().acknowledged, false)
  await f.popup.confirm()
  f.view().risk.onAcknowledgedChange(true)
  previous.onConfirm()
  await flush()
  assert.equal(f.snapshot().acknowledged, true)
  assert.deepEqual(f.attempts, [])
  f.view().risk.onCancel()
  assert.equal(f.snapshot().acknowledged, false)
  await f.popup.select(3)
  await f.popup.confirm()
  assert.deepEqual(f.attempts, [])
  f.view().risk.onAcknowledgedChange(true)
  f.view().risk.onConfirm()
  await flush()
  assert.deepEqual(f.attempts, ['/permission auto'])
  assert.deepEqual(f.edits, ['slash/input-consume-token'])
  f.closed()
})

const denied = () => ok({ commandId: 'c1', result: { kind: 'error', text: 'raw-private-detail' } })

async function menuChoice(head: string, tail: string, end = head.length, menu?: string) {
  const f = fixture()
  const draft = head + tail
  const span = { start: 0, end, draftRev: 7 }
  const state = store({ draft, draftRev: 7, phase: 'plain', occurrences: [], attachmentIds: [] })
  Object.assign(f.input, { state, draftSnapshot: { text: draft } })
  const session = { sessionId: 'A' }
  const [candidate] = await f.runtime.candidates(session, {
    position: 'leading',
    query: '',
    signal: new AbortController().signal
  })
  if (menu) {
    const hit = { span: menu === 'stale' ? { ...span } : span, query: head.slice(1, end) }
    const items = menu === 'missing' ? [] : [candidate]
    const groups = [{ source: 'command', status: menu === 'pending' ? 'pending' : 'ready', items }]
    const controller = { hit, menu: store({ open: menu !== 'closed', groups }) }
    const { ctx } = f.live.binding
    const get = ctx.get
    ctx.get = (key: string) => (key === 'inputTriggers' ? { sessionOf: () => controller } : get(key))
  }
  f.runtime.dispatch({ session, candidate, position: 'leading', span })
  await flush()
  assert.equal(f.snapshot().status, 'ready')
  assert.deepEqual(f.attempts, [])
  return { f, draft, span, state }
}

test('only the selected permission menu row can own a prefix and its single live preset', async () => {
  for (const head of ['/', '/per', '/权', '/PeRm', '/PERMISSION', '/权限']) {
    const { f, draft, span } = await menuChoice(head, ' workspace-write')
    assert.equal(f.snapshot().active, 1, head)
    assert.equal(f.snapshot().options[0].active, true)
    const apply = f.peer.apply
    f.peer.apply = denied
    await f.popup.select(f.snapshot().active)
    assert.deepEqual(f.guards, [])
    assert.ok(f.snapshot().error)
    f.peer.apply = apply
    f.view().card.onKeyDown({ key: 'Enter', preventDefault: noop })
    await flush()
    f.closed()
    assert.deepEqual(f.attempts, ['/permission workspace-write', '/permission workspace-write'])
    assert.equal(span.end, head.length)
    assert.deepEqual(f.guards, [{ kind: 'span', span: { ...span, end: draft.length } }])
  }
})

test('a live permission hit can own a fuzzy query or finish a known word beyond the caret', async () => {
  for (const [head, end] of [
    ['/prm', 4],
    ['/perMission', 4],
    ['/权限', 2],
    ['/per', 2]
  ] as const) {
    const { f, draft, span } = await menuChoice(head, ' workspace-write', end, 'ready')
    assert.equal(f.snapshot().active, 1)
    await f.popup.select(1)
    assert.equal(span.end, end)
    assert.deepEqual(f.guards, [{ kind: 'span', span: { ...span, end: draft.length } }])
  }
})

test('a live row cannot consume unknown suffixes and a stale row cannot authorize a fuzzy hit', async () => {
  for (const [head, end, menu] of [
    ['/perhaps', 4, 'ready'],
    ['/权利', 2, 'ready'],
    ['/prm', 3, 'ready'],
    ['/prm', 4, 'stale'],
    ['/prm', 4, 'closed'],
    ['/prm', 4, 'pending'],
    ['/prm', 4, 'missing'],
    ['/per', 0, 'ready'],
    ['/per', 5, 'ready']
  ] as const) {
    const { f, span } = await menuChoice(head, ' workspace-write', end, menu)
    assert.equal(f.snapshot().active, 0)
    await f.popup.select(1)
    assert.deepEqual(f.guards, [{ kind: 'span', span }])
  }
})

test('unverified hits, prose and unknown presets keep native token ownership', async () => {
  for (const [head, tail, end] of [
    ['/prm', ' workspace-write'],
    ['/per', ' workspace-write', 2],
    ['/', ' workspace-write now'],
    ['/权', ' workspace-write\n'],
    ['/P', ' unknown'],
    ['/pe', ' WORKSPACE-WRITE']
  ] as const) {
    const { f, span } = await menuChoice(head, tail, end)
    assert.equal(f.snapshot().active, 0)
    await f.popup.select(1)
    assert.deepEqual(f.guards, [{ kind: 'span', span }])
  }
})

test('a changed draft revokes a pending selection even if the text matches again', async () => {
  const { f, draft, state } = await menuChoice('/', ' workspace-write')
  state.set({ draft, draftRev: 9, phase: 'plain', occurrences: [], attachmentIds: [] })
  await f.popup.select(1)
  f.closed()
  assert.deepEqual(f.attempts, [])
  assert.deepEqual(f.guards, [])
})

test('cancelled risk callbacks cannot acknowledge, cancel or confirm a later card in the same picker', async () => {
  for (const next of [2, 3]) {
    const f = fixture()
    await f.open()
    await f.popup.select(3)
    const old = f.view().risk
    old.onAcknowledgedChange(true)
    const checked = f.view().risk
    checked.onCancel()
    await f.popup.select(next)
    old.onAcknowledgedChange(true)
    assert.equal(f.snapshot().acknowledged, false)
    checked.onCancel()
    assert.equal(f.snapshot().confirming.id, options[next].value)
    f.view().risk.onAcknowledgedChange(true)
    checked.onConfirm()
    await flush()
    assert.deepEqual(f.attempts, [])
    f.view().risk.onConfirm()
    await flush()
    assert.deepEqual(f.attempts, ['/permission ' + options[next].value])
  }
})

for (const [token, language, advice] of [
  ['/permission', 'en', /Check current permissions.*\/permission/],
  ['/权限', 'zh', /核对当前权限.*\/权限/]
] as const) {
  test(token + ' keeps a refused choice, search and active mark, requiring fresh confirmation', async () => {
    const f = fixture(language)
    await f.open(token)
    f.peer.apply = denied
    f.popup.setSearch('auto')
    await f.popup.select(0)
    f.popup.acknowledge(true)
    await f.popup.confirm()
    assert.deepEqual(f.attempts, ['/permission auto'])
    assert.deepEqual(f.edits, [])
    assert.equal(f.snapshot().search, 'auto')
    assert.equal(f.snapshot().submitting, false)
    assert.equal(f.snapshot().acknowledged, false)
    assert.equal(f.snapshot().confirming, null)
    assert.equal(f.snapshot().options.find((o: Peer) => o.active).id, 'always-ask')
    assert.match(f.snapshot().error, advice)
    assert.doesNotMatch(f.snapshot().error, /raw-private-detail/)
    assert.ok(f.view().alert)
    await f.popup.select(0)
    await f.popup.confirm()
    f.popup.cancelConfirmation()
    f.view().card.onKeyDown({ key: 'Escape', preventDefault: noop })
    f.closed()
    assert.deepEqual(f.attempts, ['/permission auto'])
    assert.deepEqual(f.notices, [])
    assert.deepEqual(f.edits, [])
  })

  test(token + ' retires a partially applied choice and routes safe feedback to its composer', async () => {
    const f = fixture(language)
    f.face.set({ currentValue: 'danger-full-access' })
    await f.open(token)
    const row = f.view().rows[1]
    f.peer.apply = () => {
      f.face.set({ currentValue: 'custom' })
      return denied()
    }
    await f.popup.select(1)
    f.closed()
    assert.deepEqual(f.edits, [])
    assert.equal(f.notices.length, 1)
    assert.match(f.notices[0], advice)
    assert.doesNotMatch(f.notices[0], /raw-private-detail/)
    await f.open(token)
    row.onClick()
    await flush()
    assert.equal(
      f.snapshot().options.some((o: Peer) => o.active),
      false
    )
    assert.deepEqual(f.attempts, ['/permission workspace-write'])
  })

  test(token + ' typed claims preserve refusal, respect attachments and confirm success', async () => {
    const f = fixture(language)
    await assert.rejects(f.open(token, 1), /attachmentsUnsupported/)
    await assert.rejects(f.open(token + ' auto', 1), /attachmentsUnsupported/)
    assert.deepEqual(f.attempts, [])
    const { claim } = await f.open(token + ' auto')
    const apply = f.peer.apply
    f.peer.apply = denied
    const failed = await claim.submit('auto', {}, [])
    assert.equal(failed.kind, 'error')
    assert.match(failed.text, advice)
    assert.doesNotMatch(failed.text, /raw-private-detail/)
    assert.deepEqual(f.executed, [failed])
    f.peer.apply = apply
    assert.deepEqual(await claim.submit('workspace-write', {}, []), { kind: 'success' })
    assert.deepEqual(f.attempts, ['/permission auto', '/permission workspace-write'])
    assert.deepEqual(
      f.executed.map(x => x.kind),
      ['error', 'success']
    )
  })
}

test('a match, missing receipt, handler or transport failure cannot confirm even the current choice', async () => {
  for (const reply of [
    () => ok(undefined),
    () => ok({ matched: true }),
    () => ok({ commandId: 'c1' }),
    () => ok({ result: { kind: 'success' } }),
    denied,
    () => ({ ok: false, error: { code: 'raw-private-code', message: 'raw-private-detail' } }),
    () => Promise.reject(new Error('raw-private-detail'))
  ]) {
    const f = fixture()
    f.peer.apply = reply
    await f.open()
    await f.popup.select(0)
    assert.match(f.snapshot().error, /Check current permissions/)
    assert.doesNotMatch(f.snapshot().error, /raw-private/)
    assert.equal(f.snapshot().open, true)
    assert.deepEqual(f.attempts, ['/permission always-ask'])
    assert.deepEqual(f.edits, [])
  }
})

test('only an explicit new selection can succeed after a refusal', async () => {
  const f = fixture()
  await f.open()
  const apply = f.peer.apply
  f.peer.apply = denied
  await f.popup.select(1)
  f.peer.apply = apply
  f.face.set({ currentValue: 'always-ask' })
  await flush()
  assert.deepEqual(f.attempts, ['/permission workspace-write'])
  assert.deepEqual(f.edits, [])
  f.view().rows[1].onClick()
  await flush()
  assert.deepEqual(f.attempts, ['/permission workspace-write', '/permission workspace-write'])
  assert.deepEqual(f.edits, ['slash/input-consume-token'])
  f.closed()
})

test('IME Enter is inert and a delayed projection confirms just one deliberately selected option', async () => {
  const f = fixture('zh')
  await f.open('/权限')
  f.popup.move(1)
  f.peer.apply = success
  const { card } = f.view()
  card.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } })
  card.onKeyDown({ key: 'Enter', keyCode: 229 })
  assert.deepEqual(f.attempts, [])
  card.onKeyDown({ key: 'Enter', preventDefault: noop })
  await flush()
  assert.equal(f.snapshot().submitting, true)
  assert.deepEqual(f.edits, [])
  await f.popup.select(1)
  f.face.set({ currentValue: 'workspace-write' })
  await flush()
  assert.deepEqual(f.attempts, ['/permission workspace-write'])
  assert.deepEqual(f.edits, ['slash/input-consume-token'])
  f.closed()
})

test('a success without the requested effective preset expires without a replay', async () => {
  const f = fixture()
  await f.open()
  f.peer.apply = success
  await f.popup.select(1)
  assert.match(f.snapshot().error, /Check current permissions/)
  assert.deepEqual(f.attempts, ['/permission workspace-write'])
  assert.deepEqual(f.edits, [])
  f.face.set({ currentValue: 'workspace-write' })
  f.closed()
  assert.match(f.notices[0], /Couldn’t confirm/)
  assert.deepEqual(f.edits, [])
})

test('a lost or late partial projection keeps the failure visible without leaving stale choices', async () => {
  for (const next of [undefined, { currentValue: 'custom' }]) {
    const f = fixture()
    await f.open()
    f.peer.apply = denied
    await f.popup.select(1)
    const message = f.snapshot().error
    assert.match(message, /Permission change failed/)
    f.face.set(next)
    f.closed()
    assert.deepEqual(f.notices, [message])
    assert.deepEqual(f.edits, [])
    assert.deepEqual(f.attempts, ['/permission workspace-write'])
  }
})

test('dismissal while waiting for the native projection releases the listener without feedback', async () => {
  const f = fixture()
  await f.open()
  f.peer.apply = success
  const pending = f.popup.select(1)
  await flush()
  assert.equal(f.snapshot().submitting, true)
  f.popup.dismiss()
  await pending
  f.closed()
  assert.deepEqual(f.notices, [])
  assert.deepEqual(f.edits, [])
})

test('cancel, reconnect, rebinding and a newer picker revoke late success and late failure', async () => {
  for (const mode of ['dismiss', 'reset', 'rebind', 'reopen']) {
    for (const reply of [success, denied]) {
      const f = fixture()
      let resolve!: (value: unknown) => void
      f.peer.apply = () =>
        new Promise(done => {
          resolve = done
        })
      await f.open()
      const pending = f.popup.select(0)
      if (mode === 'dismiss') f.popup.dismiss()
      if (mode === 'reset') f.events.emit('connection/reset')
      if (mode === 'rebind') f.live.binding = { ...f.live.binding }
      if (mode === 'reopen') await f.open()
      resolve(reply())
      await pending
      assert.deepEqual(f.attempts, ['/permission always-ask'])
      assert.deepEqual(f.edits, [])
      assert.deepEqual(f.notices, [])
      assert.equal(f.snapshot().error, null)
      if (mode === 'reopen') assert.equal(f.snapshot().open, true)
      else f.closed()
    }
  }
})
