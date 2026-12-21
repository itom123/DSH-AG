// Pinned DSH browser factories and the submit state machine, in memory.
// The slot host, observable store, remote peers and editor mutations are inert.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { ClientState } from '../src/main/client-state.ts'

const workbench = '../scripts/workbench-ui.mjs'
const approvals = '../scripts/approval-ui.mjs'
const admission = '../src/native/admission.mjs'
const { supportEntries, commandClient } = await import(workbench)
const { permissionCommand } = await import(approvals)
const { admissionLedger, reconcileAdmissions } = await import(admission)
const workflows = '../runtime/ag-ui/workflows.mjs'
const { workflowSkills } = await import(workflows)
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
const replace = (s: string, from: string, to: string, count = 1) => {
  assert.equal(s.split(from).length - 1, count, from)
  return s.split(from).join(to)
}
function pinned(pkg: string, hash: string, file = 'client.js') {
  const s = readFileSync(join(stock, '@deepseek-ai', 'dsh-' + pkg, 'lib', file), 'utf8')
  assert.equal(createHash('sha256').update(s).digest('hex'), hash, pkg)
  return s
}
function stage(name: string): string {
  const pkg = 'dsh-client-ui-' + name
  const [, hash, render] = supportEntries(replace).find(([id]: string[]) => id === pkg)
  return render(pinned('client-ui-' + name, hash))
}
const triggers = stage('input-trigger')
const skills = stage('skill')
const reference = pinned(
  'client-ui-reference',
  'f708a14cb6fb5b6d857fe6a8012e385b36d25f186ac221a92f7892565b3563b9'
)
const commands = pinned(
  'client-ui-commands',
  '9ec3e252edff9dd2555b740c69997752576389297683b40db33739f1e00c4e95'
)
const staged = commandClient(permissionCommand(commands, replace), replace)
const conversation = stage('conversation')
const goal = pinned(
  'command-goal',
  '54dc9af6940f64c59545b1208f9d0cb1f2b4e98d82b0642ea71c9e99c969c310',
  'index.js'
)

function segment(text: string, start: string, end: string) {
  const a = text.indexOf(start)
  const b = text.indexOf(end, a)
  assert.ok(a >= 0 && b > a, start)
  return text.slice(a, b)
}
const { SubmitMachine, serializeDraftPrompt } = new Function(
  segment(conversation, 'const QUOTE_SEPARATOR=', 'function t(t,...e)') +
    'return {SubmitMachine,serializeDraftPrompt}'
)()
const noop = () => {}
type Peer = Record<string, any>
function snapshot(value: unknown) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    set: (next: unknown) => {
      value = next
      for (const callback of listeners) callback()
    },
    subscribe: (callback: () => void) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }
  }
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve))
const signal = () => new AbortController().signal
const unconfirmed = { requestId: 'r0', digest: 'd0', mode: 'queue', deduped: true }

function fixture(english = true, original = false) {
  const window = new EventTarget()
  const local = new EventEmitter()
  const remote = new EventEmitter()
  const ledger = admissionLedger()
  let time = 500
  const element = (type: string, props: Peer) => ({ type, props })
  const refs: Peer[] = []
  let hook = 0
  const useRef = (current: unknown) => (refs[hook++] ??= { current })
  const modules: Peer = {
    'react/jsx-runtime': { jsx: element, jsxs: element },
    react: {
      useSyncExternalStore: (_: unknown, read: () => unknown) => read(),
      useMemo: (fn: () => unknown) => fn(),
      useCallback: (fn: unknown) => fn,
      useRef,
      useState(value: unknown) {
        const cell = useRef(value)
        return [cell.current, (next: unknown) => (cell.current = next)]
      },
      useEffect: noop
    },
    '@deepseek-ai/dsh-client-ui-primitives/client': { useAnchoredMaxHeight: () => 300 },
    '@deepseek-ai/cordis': {
      Service: class {
        ctx: Peer
        constructor(ctx: Peer, name: string) {
          this.ctx = ctx
          ctx[name] = this
        }
      }
    },
    '@deepseek-ai/dsh-client-store': { createSnapshotStore: snapshot }
  }
  function load(code: string) {
    let result!: Peer
    const loader = {
      load: ({ factory }: Peer) => {
        result = factory((id: string) => modules[id] ?? {})
      }
    }
    new Function('window', 'globalThis', 'Date', code)(
      Object.assign(window, { __ModuleLoader__: loader }),
      {
        __agAdmissions: ledger,
        document: { documentElement: { dataset: { agLocale: english ? 'en' : 'zh' } } }
      },
      { now: () => time }
    )
    return result
  }
  const calls: string[] = []
  const lookups: string[] = []
  const edits: Peer[] = []
  const sessions = new Map<string, Peer>()
  const overlay = new Map<string, Peer>()
  const locales = new Map<string, Peer>()
  const providers = {
    skills: ['diagram', 'goal', 'ag', 'tools', 'review-2'],
    commands: ['ag', 'ag-auto', 'export', 'compact', 'plan', 'permission', 'feedback']
  }
  const getGoal = { current: undefined as Peer | undefined, changes: [] as string[] }
  let definition!: Peer
  // Execute the pinned parser/handler against a minimal goal domain. Any
  // attempted followup, edit or unimplemented operation fails this fixture.
  const register = new Function(
    'brandString',
    'GoalError',
    segment(goal, 'const name = "command-goal"', '//#endregion') + 'return apply'
  )((s: string) => s, Error)
  register({
    commands: {
      register: (value: Peer) => {
        definition = value
      }
    },
    goals: {
      get: () => getGoal.current,
      create: (_agent: unknown, { objective }: Peer) => {
        getGoal.changes.push(objective)
        return { objective, activation: 'armed', phase: 'active', roundsStarted: 0, maxGoalRounds: 256 }
      }
    }
  })
  const descriptors = [
    ...providers.commands.map(name => ({
      name,
      description: name,
      ...(['compact', 'export'].includes(name) ? {} : { input: { hint: name } })
    })),
    definition
  ]
  let removeCommands!: () => void
  const ctx: Peer = {
    effect: (fn: () => void | (() => void), label: string) => {
      const dispose = fn()
      if (label === 'command: slash source' && dispose) removeCommands = dispose
      return dispose
    },
    inject: (names: string[], fn: (ctx: Peer) => void) => {
      if (names.every(name => ctx[name])) fn(ctx)
    },
    plugin: (Service: new (ctx: Peer) => Peer) => new Service(ctx),
    on: local.on.bind(local),
    events: { dispatch: () => [] },
    get: (key: string) => ctx[key],
    slots: {
      inject: (name: string, fn: () => void) => {
        if (name === 'conversation.input.overlay') fn()
      },
      register: (value: Peer, component: unknown) => overlay.set(value.id, { ...value, component })
    },
    uiConversation: { userText: { register: noop } },
    locale: {
      register: (name: string, values: Peer) => locales.set(name, english ? values.en : values.zh),
      bind: (ns: string) => (key: string) => locales.get(ns)?.[key] ?? key
    },
    sessions: {
      binding: (id: string) => sessions.get(id),
      scope: (id: string) => sessions.get(id)?.ctx,
      sessionOf: (scope: Peer) => scope.session,
      subagentAddress: (id: string) => (id === 'child' ? {} : undefined),
      list: snapshot({ byId: {} }),
      using: async (id: string, _options: unknown, fn: (x: Peer) => unknown) =>
        fn({ binding: sessions.get(id) })
    },
    remote: {
      $host: { home: '/synthetic' },
      $on: remote.on.bind(remote),
      commands: {
        list: async (id: string) => {
          lookups.push('commands:' + id)
          return { ok: true, value: descriptors }
        },
        execute: async (id: string, line: string, attachments: unknown[]) => {
          calls.push(id + ':' + line)
          const result = /^\/goal(?:\s|$)/u.test(line)
            ? definition.handler({ agent: {}, rawInput: line.slice(5).trim(), attachments })
            : { kind: 'success' }
          return { ok: true, value: { result } }
        }
      },
      skills: {
        list: async ({ sessionId }: Peer) => {
          lookups.push('skills:' + sessionId)
          const names = sessionId === 'B' ? ['other'] : providers.skills
          return {
            ok: true,
            value: { skills: names.map(name => ({ name, description: name, modelInvocable: false })) }
          }
        }
      },
      fileReferences: {
        list: async (id: string, query: string) => {
          lookups.push('files:' + id + ':' + query)
          return {
            ok: true,
            value:
              query === 'dir'
                ? [{ kind: 'directory', path: 'dir' }]
                : [{ kind: 'file', path: 'dir/笔 记.md' }]
          }
        }
      },
      sessionReferenceResolver: {
        candidates: async (id: string) => {
          lookups.push('sessions:' + id)
          return { ok: true, value: [] }
        }
      }
    }
  }
  for (const code of [triggers, original ? commands : staged, reference, skills]) load(code).apply(ctx)
  // AG's real non-JSX source registration and its live set of management rows.
  const tools = readFileSync(join(import.meta.dirname, '../src/native/tools.jsx'), 'utf8')
  new Function(
    'ctx',
    'tr',
    'window',
    segment(tools, 'const toolsMenu =', 'const message =') +
      segment(tools, 'function open(name)', '// Fresh image consent')
  )(ctx, (s: string) => s, window)
  function session(id = 'A') {
    const cwd = snapshot('/work/' + id)
    const teardown: Array<() => void> = []
    const session = {
      sessionId: id,
      getSnapshot: () => ({ openState: 'open' }),
      projections: { faceOf: () => cwd }
    }
    const scope = {
      session,
      get: () => undefined,
      effect: (fn: () => () => void) => teardown.push(fn()),
      bail: (_: unknown, event: string, edit: Peer) => {
        edits.push({ event, ...edit })
        return true
      }
    }
    sessions.set(id, { session, sessionId: id, ctx: scope })
    const slot = overlay.get('slash-menu')!.inject(id)
    const controller = ctx.inputTriggers.sessionOf(scope)
    assert.equal(controller.menu, slot.menu)
    let revision = 0
    const track = (draft: string, tier = 'plain') =>
      controller.track(draft, draft.length, { tier }, ++revision)
    const groups = (): Peer[] => slot.menu.getSnapshot().groups
    const names = (source: string) =>
      (groups().find(g => g.source === source)?.items ?? []).map((v: Peer) => v.name)
    function popupView() {
      const entry = overlay.get('command-popup')!
      const { popup } = entry.inject(id)
      const props: Peer[] = []
      function visit(node: Peer) {
        if (Array.isArray(node)) return node.forEach(visit)
        if (!node?.props) return
        props.push(node.props)
        visit(node.props.children)
      }
      hook = 0
      visit(entry.component({ popup, t: ctx.locale.bind(entry.locale) }))
      return {
        popup,
        card: props.find(p => p.onKeyDown)!,
        input: props.find(p => p.type === 'text')!,
        options: props.filter(p => p.role === 'option')
      }
    }
    return {
      slot,
      controller,
      popupView,
      advance: () => (time += 20),
      track,
      names,
      cwd,
      dispose: () => teardown.forEach(fn => fn()),
      open: () => slot.menu.getSnapshot().open
    }
  }
  return {
    ctx,
    remote,
    window,
    local,
    ledger,
    calls,
    lookups,
    edits,
    session,
    getGoal,
    providers,
    removeCommands,
    descriptors
  }
}

test('native overlay scopes @ to the retained workspace, drills and serializes the selected path', async () => {
  const f = fixture()
  const { track, slot, controller, names } = f.session()
  await settle()
  assert.deepEqual(f.lookups.sort(), ['commands:A', 'skills:A'])
  track('read\n@dir')
  assert.equal(controller.arbitrate('enter', false), 'consumed')
  await settle()
  assert.deepEqual(names('reference'), ['dir/'])
  assert.equal(controller.arbitrate('tab', false), 'consumed')
  assert.equal(f.edits[0].continue, true)
  track('read\n@"dir/笔')
  await settle()
  assert.deepEqual(names('reference'), ['笔 记.md'])
  slot.onPick('reference', 0)
  const { reference: ref, span } = f.edits[1]
  assert.equal(span.start, 5)
  assert.equal(ref.ref, '@"/work/A/dir/笔 记.md"')
  assert.equal(await controller.serializeReference(ref.source, ref.ref, signal()), ref.clipboardText)
  assert.deepEqual(f.lookups.slice(2), ['files:A:dir', 'sessions:A', 'files:A:dir/笔'])
  assert.deepEqual(f.calls, [])
})

test('workspace changes retire ready rows, pending reads and only that binding’s catalog', async () => {
  const f = fixture()
  const a = f.session()
  const b = f.session('B')
  a.track('@a')
  b.track('$')
  await settle()
  f.providers.skills = ['replacement']
  a.cwd.set('/other')
  a.slot.onPick('reference', 0)
  assert.equal(a.open(), false)
  assert.equal(b.open(), true)
  assert.deepEqual(f.edits, [])
  assert.equal(f.lookups.length, 6)
  a.track('$')
  await settle()
  assert.deepEqual(a.names('skill'), ['replacement'])
  let finish!: (value: Peer) => void
  const pending = new Promise<Peer>(resolve => {
    finish = resolve
  })
  let lookup!: AbortSignal
  f.ctx.remote.fileReferences.list = (_: string, _query: string, signal: AbortSignal) => {
    lookup = signal
    return pending
  }
  a.track('@late')
  a.cwd.set('/after')
  assert.equal(lookup.aborted, true)
  finish({ ok: true, value: [{ kind: 'file', path: 'before.md' }] })
  await settle()
  assert.equal(a.open(), false)
  a.dispose()
  f.providers.skills = ['fresh']
  const next = f.session()
  next.track('$')
  await settle()
  assert.deepEqual(next.names('skill'), ['fresh'])
  assert.deepEqual(b.names('skill'), ['other'])
})

const skillPick = Symbol.for('ag.skill.pick')
function pickedSkill(edit: Peer, name: string) {
  assert.equal(edit.event, 'slash/input-insert-reference')
  const { [skillPick]: receipt, ...fields } = edit.reference
  assert.ok(receipt)
  assert.deepEqual(fields, {
    source: 'skill',
    ref: '/' + name,
    label: '$' + name,
    clipboardText: '$' + name
  })
  return { ...edit.reference, offset: 0, length: name.length + 1 }
}

test('real skill catalog is shared, filtered, invalidated and bound to one session', async () => {
  const f = fixture(false)
  const { track, slot, controller, names, open } = f.session()
  track('$rev')
  await settle()
  assert.deepEqual(names('skill'), ['review-2'])
  assert.equal(controller.arbitrate('enter', true), 'pass')
  assert.equal(controller.arbitrate('escape', false), 'consumed')
  assert.equal(open(), false)
  track('第一行\n$diag')
  await settle()
  slot.onPick('skill', 0)
  pickedSkill(f.edits[0], 'diagram')
  assert.equal(f.edits[0].span.start, 4)
  track('$diagram')
  assert.equal(controller.onSpace(), true)
  pickedSkill(f.edits[1], 'diagram')
  track('$')
  await settle()
  assert.equal(f.lookups.filter(v => v === 'skills:A').length, 1)
  f.providers.skills = ['new']
  f.window.dispatchEvent(new Event('ag-tools-changed'))
  slot.onPick('skill', 0)
  assert.equal(f.edits.length, 2)
  track('$n')
  await settle()
  assert.deepEqual(names('skill'), ['new'])
  f.providers.skills = ['paused-replacement']
  f.remote.emit('plugin-manager/changed')
  await settle()
  assert.deepEqual(names('skill'), ['paused-replacement'])
  const b = f.session('B')
  b.track('$')
  await settle()
  assert.deepEqual(b.names('skill'), ['other'])
  f.local.emit('connection/reset')
  assert.equal(open(), false)
  assert.equal(b.open(), false)
  assert.deepEqual(f.calls, [])
})

// Keep the native snapshot, serializer, refusal and settlement paths. The
// prompt endpoint records only what passed serialization, never a sink intent.
const skillDraft = new Function(
  'serializeDraftPrompt',
  segment(conversation, 'function resolveDraftInput(', 'const CONVERSATION_STORE_KEY=') +
    segment(conversation, 'function errorText(error){', 'const EMPTY_QUEUE$1=') +
    'return {snapshotDraft,resolveDraftInput,Sink:class {' +
    segment(conversation, 'sinkSerialized(attempt,draft,mode){', 'adjudicate(attempt,draft){') +
    '}}'
)(serializeDraftPrompt)

async function submitSkill(controller: Peer, saved: Peer) {
  const { text, references } = skillDraft.resolveDraftInput(saved)
  const core = new SubmitMachine()
  const files = ['file-1']
  const effects: Peer[] = []
  const prompts: string[] = []
  const sink = Object.assign(new skillDraft.Sink(), {
    core,
    rev: 1,
    dead: () => false,
    attachmentIds: files,
    deps: {
      inputTriggers: () => controller,
      defaultSink: async (wire: string, ids: string[]) => {
        assert.deepEqual(ids, files)
        prompts.push(wire)
        return { kind: 'success' }
      }
    },
    dispatchRun: (event: Peer) => effects.push(...core.dispatch(event))
  })
  const [fx] = core.dispatch({
    type: 'enter',
    mode: 'queue',
    draft: text,
    occurrences: references,
    quotes: [],
    attachmentIds: files
  })
  assert.equal(fx.type, 'default-sink')
  assert.deepEqual(core.dispatch({ type: 'enter', draft: text }), [])
  sink.sinkSerialized(fx.attempt, fx.draft, 'queue')
  await settle()
  assert.equal(core.state.phase, 'plain')
  return { prompts, effects, remaining: sink.attachmentIds }
}

test('a skill remains a reference through command refresh, edits and one deliberate submission', async () => {
  for (const name of ['goal', 'ag', 'reframe']) {
    for (const key of ['enter', 'tab', 'pointer', 'space']) {
      const f = fixture()
      f.providers.skills.push('reframe')
      const original = f.descriptors.find(d => d.name === name) ?? { name, input: { hint: 'new' } }
      f.descriptors.length = 0
      const a = f.session()
      a.track((key === 'tab' ? '/' : '$') + name)
      await settle()
      assert.equal(a.names('skill')[0], name)
      let publish!: () => void
      const pending = new Promise<void>(resolve => {
        publish = resolve
      })
      f.ctx.remote.commands.list = async () => {
        await pending
        return { ok: true, value: [original] }
      }
      if (key === 'enter' || key === 'pointer') f.remote.emit('commands/change')
      if (key === 'pointer') a.slot.onPick('skill', 0)
      else if (key === 'space') assert.equal(a.controller.onSpace(), true)
      else assert.equal(a.controller.arbitrate(key, false), 'pick-highlighted')
      const ref = pickedSkill(f.edits[0], name)
      if (key === 'tab' || key === 'space') f.remote.emit('commands/change')
      assert.equal(f.ctx.commandUi.directory.status('A'), 'pending')
      publish()
      await settle()
      assert.equal(f.ctx.commandUi.directory.resolve('A', name), original)
      assert.equal(f.edits.length, 1)
      assert.deepEqual(f.calls, [])
      const suffix = ' review\n保留我的修改'
      const draft = skillDraft.snapshotDraft(ref.clipboardText + suffix, [ref])
      const result = await submitSkill(a.controller, draft)
      assert.deepEqual(result.prompts, ['/' + name + suffix])
      assert.deepEqual(result.effects, [{ type: 'commit-draft', retainSuffixOf: null }])
      assert.deepEqual(result.remaining, [])
      assert.deepEqual(f.getGoal.changes, [])
      assert.deepEqual(f.calls, [])
      // Deleting the chip and typing an actual command is a separate intent.
      a.track('')
      a.track('/' + name + ' explicit')
      await enter(a.controller, '/' + name + ' explicit')
      assert.deepEqual(f.calls, ['A:/' + name + ' explicit'])
    }
  }
})

test('changed skill evidence preserves rich drafts and files until explicit reselection', async () => {
  const { ClientState } = await import('../src/main/client-state.ts')
  for (const change of ['reset', 'cwd', 'plugin', 'preset', 'remount', 'restart', 'removed']) {
    let f = fixture(change !== 'restart')
    let a = f.session()
    a.track('notes $goal')
    await settle()
    a.slot.onPick('skill', 0)
    const ref = pickedSkill(f.edits[0], 'goal')
    // Remove the prefix. The skill moves to the first position.
    const draft = skillDraft.snapshotDraft('$goal review\nmy edits', [ref])
    const mirror = new ClientState()
    mirror.apply({ 'dsh.conversation.A': JSON.stringify({ draft }) })
    const restored = JSON.parse(new ClientState(mirror.record()).seed()['dsh.conversation.A']).draft
    const { [skillPick]: receipt, ...fields } = ref
    assert.equal(draft.references[0][skillPick], receipt)
    const saved = { text: draft.text, references: [fields] }
    assert.deepEqual(restored, saved)
    if (change === 'cwd') a.cwd.set('/other')
    if (change === 'preset') f.remote.emit('agent-preset/selected', 'A')
    if (change === 'removed') f.providers.skills = []
    if (change === 'removed' || change === 'plugin') f.remote.emit('plugin-manager/changed')
    if (change === 'reset') f.local.emit('connection/reset')
    if (change === 'remount' || change === 'restart') {
      a.dispose()
      if (change === 'restart') f = fixture(false)
      a = f.session()
    }
    a.track('$goal')
    await settle()
    const result = await submitSkill(a.controller, restored)
    assert.deepEqual(result.prompts, [])
    assert.deepEqual(result.remaining, ['file-1'])
    assert.equal(result.effects.length, 1)
    assert.equal(result.effects[0].type, 'notice')
    assert.match(result.effects[0].text, change === 'restart' ? /重新选择技能/ : /Select the skill again/)
    assert.deepEqual(restored, saved)
    assert.deepEqual(f.calls, [])
    if (change !== 'removed') {
      a.slot.onPick('skill', 0)
      const next = pickedSkill(f.edits.at(-1)!, 'goal')
      const confirmed = await submitSkill(a.controller, skillDraft.snapshotDraft(draft.text, [next]))
      assert.deepEqual(confirmed.prompts, ['/goal review\nmy edits'])
    }
  }
})

async function enter(controller: Peer, draft: string, claim?: Peer, attachments: unknown[] = []) {
  const machine = new SubmitMachine()
  if (claim) machine.dispatch({ type: 'claim', claim })
  let [effect] = machine.dispatch({
    type: 'enter',
    draft,
    occurrences: [],
    quotes: [],
    attachmentIds: attachments.map((_, i) => String(i))
  })
  if (effect.type === 'adjudicate') {
    const outcome = await controller.adjudicate(draft.trim(), effect.attempt.signal, {
      attachments: attachments.length
    })
    ;[effect] = machine.dispatch({ type: 'adjudicated', attempt: effect.attempt, outcome })
  }
  assert.equal(effect.type, 'begin-submit')
  return effect.claim.submit(effect.args, {}, attachments)
}

test('a late skill prompt receipt settles only that send and preserves the edited chip', async () => {
  const { admitOnce } = await import(workbench)
  const { reconcileAdmissions } = await import(admission)
  const f = fixture()
  const a = f.session()
  a.track('$goal')
  await settle()
  a.controller.arbitrate('enter', false)
  const ref = pickedSkill(f.edits[0], 'goal')
  const draft = skillDraft.snapshotDraft('$goal review', [ref])
  const text = await serializeDraftPrompt(draft, (source: string, value: Peer) =>
    a.controller.serializeReference(source, value, signal())
  )
  assert.equal(text, '/goal review')
  const content = [{ type: 'text', text }]
  const eventSource = snapshot({ sessionId: 'A', entries: [] })
  const active = { draft: draft.text, draftRev: 1, occurrences: [ref], phase: 'plain', attachmentIds: [] }
  const state = snapshot(active)
  const input = { state, setDraft: (value: string) => state.set({ ...active, draft: value }) }
  const requests: string[] = []
  const session = {
    sessionId: 'A',
    eventSource,
    getSnapshot: () => ({}),
    prompt: async (_: unknown, _mode: string, _signal: AbortSignal, id: string) => {
      requests.push(id)
      return { ok: false, error: { code: 'gateway/carrier-lost' } }
    }
  }
  const submission = { requestId: 'skill-1', abandon: noop }
  await admitOnce(session, content, 'queue', signal(), submission, undefined, () => input, f.ledger)
  assert.equal(f.ledger.snapshot('A').records.length, 1)
  const edited = { ...active, draft: '$goal revised', draftRev: 2 }
  input.state.set(edited)
  const event = (rpcId: string) => ({
    event: {
      type: 'user/message',
      sessionId: 'A',
      seq: 1,
      data: { source: { kind: 'user', rpcId }, content }
    }
  })
  eventSource.set({ sessionId: 'A', entries: [event('other')] })
  const notice = await new Promise<string>(resolve => {
    const off = reconcileAdmissions({
      ledger: f.ledger,
      id: 'A',
      input,
      eventSource,
      notify: (value: string) => {
        off()
        resolve(value)
      }
    })
    assert.equal(f.ledger.snapshot('A').records.length, 1)
    eventSource.set({ sessionId: 'A', entries: [event('skill-1')] })
  })
  assert.equal(notice, 'late')
  assert.deepEqual(f.ledger.snapshot('A').records, [])
  assert.equal(input.state.getSnapshot(), edited)
  assert.deepEqual(requests, ['skill-1'])
  assert.deepEqual(f.calls, [])
})

test('a rejected insertion cannot authorize a stale skill, and Escape keeps Space literal', async () => {
  const f = fixture()
  const a = f.session()
  a.track('$goal')
  await settle()
  a.controller.arbitrate('escape', false)
  assert.equal(a.controller.onSpace(), false)
  assert.deepEqual(f.edits, [])
  a.track('')
  a.track('$goal')
  await settle()
  f.ctx.sessions.scope('A').bail = () => false
  assert.equal(a.controller.onSpace(), false)
  await assert.rejects(a.controller.serializeReference('skill', '/goal', signal()), /Select the skill again/)
  assert.deepEqual(f.calls, [])
})

test('directory refresh, reconnect and session replacement retire old executable claims', async () => {
  for (const change of ['refresh', 'reset', 'remount', 'preset']) {
    const f = fixture()
    let a = f.session()
    const old = await a.controller.resolveClaim('/ag', signal())
    if (change === 'refresh') f.remote.emit('commands/change')
    if (change === 'reset') f.local.emit('connection/reset')
    if (change === 'preset') f.remote.emit('agent-preset/selected', 'A')
    if (change === 'remount') {
      a.dispose()
      a = f.session()
    }
    await settle()
    await assert.rejects(enter(a.controller, '/ag review', old), /Select the command again/)
    assert.deepEqual(f.calls, [])
    const fresh = await a.controller.resolveClaim('/ag', signal())
    await enter(a.controller, '/ag review', fresh)
    assert.deepEqual(f.calls, ['A:/ag review'])
  }
})

test('Enter waiting for a directory cannot cross a reset with identical commands', async () => {
  const f = fixture()
  let publish!: () => void
  const pending = new Promise<void>(resolve => {
    publish = resolve
  })
  const list = f.ctx.remote.commands.list
  f.ctx.remote.commands.list = async () => {
    await pending
    return { ok: true, value: [] }
  }
  const a = f.session()
  const submission = enter(a.controller, '/ag review')
  f.ctx.remote.commands.list = list
  f.local.emit('connection/reset')
  await assert.rejects(submission, /Select the command again/)
  publish()
  await settle()
  assert.deepEqual(f.calls, [])
  await enter(a.controller, '/ag review')
  assert.deepEqual(f.calls, ['A:/ag review'])
})

test('a stale settings pick cannot preempt an incoming command or a replacement owner', async () => {
  for (const pending of [true, false]) {
    const f = fixture()
    const a = f.session()
    a.track('/connectors')
    await settle()
    const opened: string[] = []
    f.window.addEventListener('ag-show-tools', () => opened.push('settings'))
    assert.deepEqual(a.names('ag-settings'), ['connectors'])
    let publish!: () => void
    const ready = new Promise<void>(resolve => {
      publish = resolve
    })
    f.ctx.remote.commands.list = async () => {
      await ready
      return { ok: true, value: [{ name: 'connectors', input: { hint: 'new' } }] }
    }
    f.remote.emit('commands/change')
    if (pending) a.slot.onPick('ag-settings', 0)
    publish()
    await settle()
    if (!pending) a.slot.onPick('ag-settings', 0)
    await settle()
    assert.deepEqual(opened, [])
    assert.deepEqual(f.edits, [])
    assert.deepEqual(f.calls, [])
  }
})

test('a stale command row cannot select its same-name replacement', async () => {
  const f = fixture()
  const a = f.session()
  a.track('/ag')
  await settle()
  const index = a.names('command').indexOf('ag')
  assert.ok(index >= 0)
  f.ctx.remote.commands.list = async () => ({
    ok: true,
    value: [{ name: 'ag', definitionId: 'another', input: { hint: 'replacement' } }]
  })
  f.remote.emit('commands/change')
  await settle()
  a.slot.onPick('command', index)
  assert.equal(f.edits.length, 0)
  assert.deepEqual(f.calls, [])
  a.track('')
  a.track('/ag')
  await settle()
  a.slot.onPick('command', 0)
  assert.equal(f.edits.at(-1)!.claim.hint, 'replacement')
})

test('native popup keys respect IME composition, committed text and deliberate selection', async () => {
  for (const name of ['model', 'permission']) {
    for (const finish of ['Enter', 'Tab', 'pointer', 'reset', 'Escape', 'back-tab']) {
      const f = fixture()
      const choices: string[] = []
      const spec = {
        name,
        available: () => true,
        ui: {
          kind: 'popupSelect',
          options: async () => [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' }
          ],
          onSelect: (row: Peer) => choices.push(row.id)
        }
      }
      if (name === 'model') f.ctx.commandUi.register(spec)
      else f.ctx.commandUi.decorate(spec)
      const a = f.session()
      a.track('/' + name)
      await settle()
      a.slot.onPick('command', a.names('command').indexOf(name))
      await settle()
      const { popup } = a.popupView()
      const state = () => popup.state.getSnapshot()
      function press(key: string, props: Peer = {}) {
        let prevented = false
        a.popupView().card.onKeyDown({ key, preventDefault: () => (prevented = true), ...props })
        return prevented
      }
      assert.equal(press('ArrowDown'), true)
      const before = state()
      assert.equal(before.active, 1)
      const imeKeys = (props: Peer) => {
        for (const key of ['ArrowUp', 'ArrowDown', 'Escape', 'Tab', 'Enter', ' ']) {
          assert.equal(press(key, props), false)
          assert.equal(state(), before)
        }
        assert.equal(press('Tab', { ...props, shiftKey: true }), false)
        assert.equal(state(), before)
      }
      for (const flag of [{ isComposing: true }, { keyCode: 229 }]) {
        imeKeys(flag)
        imeKeys({ nativeEvent: flag })
      }
      const { input } = a.popupView()
      input.onCompositionStart()
      input.onChange({ currentTarget: { value: '输入' } })
      assert.equal(a.popupView().input.value, '输入')
      imeKeys({})
      input.onCompositionEnd({ currentTarget: { value: '' } })
      imeKeys({})
      a.advance()
      assert.equal(f.edits.length, 0)
      assert.deepEqual(choices, [])
      if (finish === 'Enter') {
        input.onCompositionStart()
        input.onCompositionEnd({ currentTarget: { value: 'B' } })
        assert.equal(state().search, 'B')
        assert.equal(press('Enter'), false)
        assert.deepEqual(choices, [])
        a.advance()
      }
      if (finish === 'reset') f.local.emit('connection/reset')
      else if (finish === 'pointer') a.popupView().options[1].onClick()
      else if (finish === 'back-tab') assert.equal(press('Tab', { shiftKey: true }), true)
      else assert.equal(press(finish), true)
      await settle()
      const apply = ['Enter', 'Tab', 'pointer'].includes(finish)
      assert.equal(state().open, false)
      assert.deepEqual(choices, apply ? ['b'] : [])
      assert.deepEqual(
        f.edits.map(e => e.event),
        apply ? ['slash/input-consume-token'] : []
      )
      assert.deepEqual(f.calls, [])
    }
  }
})

test('bare Host commands wait for a second gesture, claims retain AG admission', async () => {
  const stock = fixture(true, true)
  const raw = stock.session()
  raw.track('/compact')
  await settle()
  raw.controller.arbitrate('enter', false)
  assert.deepEqual(stock.calls, ['A:/compact'])
  const f = fixture()
  const { controller, track, names, slot } = f.session()
  for (const name of ['compact', 'export']) {
    track('/' + name)
    await settle()
    const before = f.calls.length
    if (name === 'compact') controller.arbitrate('enter', false)
    else slot.onPick('command', names('command').indexOf(name))
    assert.equal(f.calls.length, before)
    const line = f.edits.at(-1)!.text
    assert.equal(line, '/' + name + ' ')
    track(line)
    assert.equal(controller.arbitrate('enter', false), 'pass')
    await assert.rejects(controller.adjudicate(line.trim(), signal(), { attachments: 1 }), /attachments/)
    assert.equal(f.calls.length, before)
    assert.equal(await controller.adjudicate(line.trim(), signal(), { attachments: 0 }), 'handled')
    assert.equal(f.calls.length, before + 1)
    assert.equal(f.calls.at(-1), 'A:/' + name)
  }
  for (const name of ['ag', 'ag-auto']) {
    track('/' + name)
    await settle()
    slot.onPick('command', names('command').indexOf(name))
    const { claim } = f.edits.at(-1)!
    assert.equal(claim.name, name)
    assert.equal((await enter(controller, claim.token + 'draft\nA', claim)).kind, 'success')
    assert.equal(f.calls.at(-1), 'A:/' + name + ' draft\nA')
  }
  f.ledger.settle('A', unconfirmed, 'unknown')
  const count = f.calls.length
  for (const line of ['/ag task', '/ag-auto task', '/goal status review']) {
    assert.equal((await enter(controller, line)).kind, 'error')
  }
  assert.equal(f.calls.length, count)
})

test('status is a read-only goal query from paste, space, menu, restore and localized claims', async () => {
  const baseline = fixture(true, true)
  const raw = baseline.session()
  await enter(raw.controller, '/goal status')
  assert.deepEqual(baseline.getGoal.changes, ['status'])
  for (const english of [true, false]) {
    const f = fixture(english)
    const { controller, track, slot, names } = f.session()
    await enter(controller, '  /goal   status  ')
    assert.deepEqual(f.calls, ['A:/goal'])
    f.getGoal.current = {
      id: 'goal',
      phase: 'paused',
      objective: 'Keep this',
      activation: 'disarmed',
      revision: 4,
      roundsStarted: 0,
      maxGoalRounds: 256
    }
    track('/goal')
    await settle()
    slot.onPick('command', names('command').indexOf('goal'))
    const { claim } = f.edits.at(-1)!
    assert.equal(claim.token, english ? '/goal ' : '/目标 ')
    assert.equal(f.calls.length, 1)
    await enter(controller, claim.token + 'status', claim)
    track('/goal')
    assert.equal(controller.onSpace(), true)
    await enter(controller, '/goal status', f.edits.at(-1)!.claim)
    await enter(controller, '/goal status', await controller.resolveClaim('/goal', signal()))
    f.ledger.settle('A', unconfirmed, 'unknown')
    await enter(controller, '/goal\tstatus')
    assert.deepEqual(f.calls, Array(5).fill('A:/goal'))
    assert.deepEqual(f.getGoal.changes, [])
    assert.equal(f.getGoal.current.revision, 4)
    assert.equal(f.getGoal.current.phase, 'paused')
    assert.equal((await enter(controller, '/goal status', undefined, [{}])).kind, 'error')
    assert.equal(f.calls.length, 5)
  }
})

test('missing or shadowed goal cannot fall through to a prompt, longer objectives stay intact', async () => {
  const f = fixture()
  const { controller } = f.session()
  for (const text of ['status report', 'report\nstatus', 'Status', 'status.', 'stop and review', 'stop.']) {
    await enter(controller, '/goal ' + text)
    assert.equal(f.getGoal.changes.at(-1), text)
  }
  // Check canonical outbound text for the native controls, including a literal
  // objective named status, without mutating a real or simulated active goal.
  f.ctx.remote.commands.execute = async (_: string, line: string) => {
    f.calls.push(line)
    return { ok: true, value: { result: { kind: 'success' } } }
  }
  for (const args of ['edit status', 'pause', 'resume', 'clear']) {
    await enter(controller, '/goal ' + args)
    assert.equal(f.calls.at(-1), '/goal ' + args)
  }
  const count = f.calls.length
  const old = await controller.resolveClaim('/goal', signal())
  const desc = f.descriptors.pop()!
  f.remote.emit('agent-preset/selected', 'A')
  await assert.rejects(enter(controller, '/goal status'), /unavailable/)
  await assert.rejects(enter(controller, '/goal stop'), /goal pause/)
  await assert.rejects(enter(controller, '/goal status', old), /unavailable/)
  f.descriptors.push({ ...desc, definitionId: 'unrelated' })
  f.remote.emit('agent-preset/selected', 'A')
  await assert.rejects(enter(controller, '/goal status'), /unavailable/)
  assert.equal(f.calls.length, count)
})

test('both DSH goal spellings refuse missing and shadowed handlers in either locale', async () => {
  for (const english of [true, false]) {
    for (const mode of ['absent', 'shadow', 'removed source']) {
      const f = fixture(english)
      const { controller } = f.session()
      const claim = await controller.resolveClaim('/目标', signal())
      if (mode === 'removed source') f.removeCommands()
      else {
        const goal = f.descriptors.pop()!
        if (mode === 'shadow') f.descriptors.push({ ...goal, definitionId: 'fixture/other' })
        f.remote.emit('agent-preset/selected', 'A')
      }
      const unavailable = english ? /unavailable/ : /无法查询目标/
      const pause = english ? /Goal unchanged.*\/goal pause/ : /目标未更改.*\/goal pause/
      for (const token of ['/goal', '/目标']) {
        await assert.rejects(enter(controller, '  ' + token + '\tstatus  '), unavailable)
        await assert.rejects(enter(controller, token + '\nstop'), pause)
      }
      await assert.rejects(enter(controller, claim.token + 'status', claim), unavailable)
      await assert.rejects(enter(controller, claim.token + 'stop', claim), pause)
      assert.deepEqual(f.calls, [])
      assert.deepEqual(f.getGoal.changes, [])
    }
  }
})

test('the registered goal name owns the query and an exact foreign name cannot redirect it', async () => {
  const f = fixture()
  const goal = f.descriptors.pop()!
  f.descriptors.push({ ...goal, name: 'aim' }, { ...goal, definitionId: 'fixture/other' })
  const { controller } = f.session()
  await enter(controller, '/目标 status')
  await enter(controller, '/aim status')
  await assert.rejects(enter(controller, '/goal status'), /unavailable/)
  await assert.rejects(enter(controller, '/aim stop'), /goal pause/)
  await enter(controller, '/目标 status report')
  await enter(controller, '/ag status')
  assert.deepEqual(f.calls, ['A:/aim', 'A:/aim', 'A:/aim status report', 'A:/ag status'])
})

test('the optional trigger service can be absent without sending exact goal controls', async () => {
  const method = segment(conversation, 'adjudicate(attempt,draft){', 'beginSubmit(attempt,claim,args){')
  for (const agLocale of ['en', 'zh']) {
    const Shell = new Function('globalThis', 'return class {' + method + '}')({
      document: { documentElement: { dataset: { agLocale } } }
    })
    for (const token of ['/goal', '/目标']) {
      for (const text of ['status', 'stop', 'status report', 'stop the redirection', 'edit status']) {
        const draft = ' ' + token + '\t' + text + ' '
        const machine = new SubmitMachine()
        const [fx] = machine.dispatch({
          type: 'enter',
          draft,
          occurrences: [],
          quotes: [],
          attachmentIds: ['attachment']
        })
        const shell = new Shell()
        const effects: Peer[] = []
        shell.deps = { inputTriggers: () => undefined }
        shell.dispatchRun = (event: Peer) => effects.push(...machine.dispatch(event))
        shell.adjudicate(fx.attempt, fx.draft)
        assert.equal(effects.length, 1)
        if (text === 'status' || text === 'stop') {
          assert.equal(effects[0].type, 'notice')
          assert.match(
            effects[0].text,
            text === 'stop' ? /\/goal pause/ : agLocale === 'zh' ? /无法查询目标/ : /unavailable/
          )
          assert.equal(machine.state.phase, 'plain')
        } else {
          assert.equal(effects[0].type, 'default-sink')
          assert.equal(effects[0].draft, draft)
        }
      }
    }
  }
})

test('the exact stop request preserves the claim and points to pause, without dispatch', async () => {
  for (const en of [true, false]) {
    const f = fixture(en)
    const { controller, track } = f.session()
    track('/goal')
    await settle()
    assert.equal(controller.onSpace(), true)
    const { claim } = f.edits[0]
    const error = en ? /Goal unchanged.*\/goal pause/ : /目标未更改.*\/goal pause/
    await assert.rejects(enter(controller, '/goal stop'), error)
    const machine = new SubmitMachine()
    machine.dispatch({ type: 'claim', claim })
    const [fx] = machine.dispatch({
      type: 'enter',
      draft: '/goal stop',
      occurrences: [],
      quotes: [],
      attachmentIds: []
    })
    const failure = await fx.claim.submit(fx.args, {}, []).catch((e: Error) => e.message)
    assert.match(failure, error)
    const effects = machine.dispatch({
      type: 'submit-settled',
      attempt: fx.attempt,
      ok: false,
      command: claim,
      message: failure
    })
    assert.deepEqual(effects, [{ type: 'notice', level: 'error', text: failure }])
    assert.equal(machine.state.phase, 'claimed')
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.getGoal.changes, [])
  }
})

test('DSH ranks bilingual keywords on the original skill only. Project shadows and reframe keep their identity', async () => {
  for (const en of [true, false]) {
    const f = fixture(en)
    const catalog = workflowSkills(en).map(({ name, description, whenToUse }: Peer) => ({
      name,
      description,
      whenToUse,
      modelInvocable: false
    }))
    catalog.push({
      name: 'reframe',
      path: '/project/reframe/SKILL.md',
      description: 'Project',
      modelInvocable: true
    })
    f.ctx.remote.skills.list = async () => ({ ok: true, value: { skills: catalog } })
    const { track, names, controller } = f.session()
    for (const [word, expected] of [
      ['$复述意图', 'brief'],
      ['/复述目标', 'brief'],
      ['$restate', 'brief'],
      ['/intent', 'brief'],
      ['$verify', 'check-work'],
      ['/验证结果', 'check-work'],
      ['$核对工作', 'check-work'],
      ['$reframe', 'reframe']
    ]) {
      track(word)
      await settle()
      assert.deepEqual(names('skill'), [expected])
      assert.deepEqual(names('command'), [])
      assert.equal(controller.arbitrate('enter', false), 'pick-highlighted')
      pickedSkill(f.edits.at(-1)!, expected)
    }
    catalog.splice(
      catalog.findIndex((row: Peer) => row.name === 'brief'),
      1,
      { name: 'brief', path: '/project/brief/SKILL.md', description: 'Project', modelInvocable: false }
    )
    f.remote.emit('plugin-manager/changed')
    track('$restate')
    await settle()
    assert.deepEqual(names('skill'), [])
    track('$brief')
    await settle()
    assert.deepEqual(names('skill'), ['brief'])
    assert.deepEqual(f.calls, [])
  }
})

test('client actions remain conditional, command ownership wins over settings and skills', async () => {
  const f = fixture()
  const picked: string[] = []
  // The actual /file registration. No picker, path or upload service exists.
  new Function(
    'commands',
    'inputHub',
    't',
    '_deepseek_ai_dsh_client_ui_primitives_client',
    segment(conversation, 'commands.register({name:`file`', ',`ui-conversation: File action`')
  )(
    f.ctx.commandUi,
    {
      canPickFiles: (id: string) => id === 'A',
      pickFiles: (id: string) => picked.push(id)
    },
    (s: string) => s,
    {}
  )
  f.providers.skills.push('file')
  f.descriptors.push({ name: 'tools', input: { hint: 'custom' }, description: 'custom' })
  const a = f.session()
  const b = f.session('B')
  a.track('/')
  b.track('/')
  await settle()
  assert.ok(a.names('command').includes('file'))
  assert.ok(!b.names('command').includes('file'))
  assert.ok(!a.names('skill').includes('file'))
  assert.ok(a.names('command').includes('tools'))
  assert.ok(!a.names('ag-settings').includes('tools'))
  a.slot.onPick('command', a.names('command').indexOf('file'))
  assert.deepEqual(picked, ['A'])
  assert.deepEqual(f.calls, [])
  await enter(a.controller, '/tools')
  assert.deepEqual(f.calls, ['A:/tools '])
})

test('pending, IME, ordinary text and guarded phases never select or submit a candidate', async () => {
  const f = fixture()
  const { track, open, controller, slot } = f.session()
  for (const text of ['$HOME', '$50', 'cost$', 'https://example.invalid', 'a@b', 'notes\n$env:PATH']) {
    track(text)
    assert.equal(open(), false, text)
  }
  track('$', 'claimed')
  assert.equal(open(), false)
  track('@', 'frozen')
  assert.equal(open(), false)
  track('/')
  assert.equal(controller.arbitrate('enter', false), 'consumed')
  await settle()
  assert.equal(controller.arbitrate('down', false), 'consumed')
  assert.equal(controller.arbitrate('up', false), 'consumed')
  assert.equal(controller.arbitrate('tabBack', false), 'consumed')
  slot.onPick('command', 0)
  assert.deepEqual(f.edits, [])
  assert.deepEqual(f.calls, [])
  assert.match(
    conversation,
    /if\(event\?\.shiftKey===true\)return false;if\(event!==null&&isComposingEvent\(event,recentlyComposing\)\)return true;if\(handlers\.arbitrate/
  )
  for (const hint of ['/ commands  ·  $ skills  ·  @ files & sessions', '/ 命令  ·  $ 技能  ·  @ 文件与会话'])
    assert.equal(conversation.split(hint).length, 3)
})

test('one slash owner, dollar still selects the same-named project skill with no command', async () => {
  const f = fixture()
  const { track, slot, controller, names } = f.session()
  track('/')
  await settle()
  assert.deepEqual(names('skill'), ['diagram', 'review-2'])
  assert.deepEqual(names('ag-settings'), ['tools', 'skills', 'mcp', 'connectors', 'visuals'])
  for (const name of ['ag', 'goal', 'tools']) {
    track('$' + name)
    await settle()
    slot.onPick('skill', names('skill').indexOf(name))
    const { reference: ref } = f.edits.at(-1)!
    const draft = ref.clipboardText + ' test'
    const references = [{ ...ref, offset: 0, length: ref.clipboardText.length }]
    const [effect] = new SubmitMachine().dispatch({
      type: 'enter',
      draft,
      occurrences: references,
      quotes: [],
      attachmentIds: []
    })
    assert.equal(effect.type, 'default-sink')
    const sent = await serializeDraftPrompt({ text: draft, references }, (s: string, r: Peer) =>
      controller.serializeReference(s, r, signal())
    )
    assert.equal(sent, '/' + name + ' test')
    track('')
    track('$' + name)
    assert.equal(controller.onSpace(), true)
    const second = pickedSkill(f.edits.at(-1)!, name)
    assert.notEqual(second[skillPick], ref[skillPick])
  }
  assert.deepEqual(f.calls, [])
})

// A shell reads the rich draft before the view binds its writer. Use DSH's
// actual restore, revision, submit and publish logic over an inert editor.
const projection = (text: string, command?: Peer) => ({
  clipboardText: text,
  detectText: text,
  command,
  occurrences: [],
  quotes: [],
  caret: null
})
class Editor {
  projection = projection('')
  previous = this.projection
  update: () => void
  constructor({ onUpdate }: Peer) {
    this.update = onUpdate
  }
  register = () => noop
  refreshProjection = () => this.previous
  restoreDraft = (text: string) => this.setDraft(text)
  setDraft(text: string, command?: Peer) {
    this.previous = this.projection
    this.projection = projection(text, command)
    this.update()
  }
  insertCommand(_: unknown, command: Peer) {
    this.setDraft(this.projection.clipboardText, command)
    return true
  }
}
const SessionInputShell = new Function(
  'DraftEditorRuntime',
  'SubmitMachine',
  'serializeDraftPrompt',
  '_deepseek_ai_dsh_client_store',
  segment(conversation, 'function resolveDraftInput(', 'const CONVERSATION_STORE_KEY=') +
    segment(conversation, 'function guardOf(phase)', 'function analyticsPreset(') +
    'return SessionInputShell'
)(Editor, SubmitMachine, serializeDraftPrompt, { createSnapshotStore: snapshot })

const plain = { text: '/ag next', references: [] }
const claimed = { ...plain, command: { token: '/ag ' } }
function bind(shell: Peer, write: (draft: Peer) => void) {
  const off = shell.bindDraftPersistence(write)
  shell.persistCurrentDraft()
  return off
}

for (const timing of ['lookup pending', 'catalogue late']) {
  test('earlier plain receipt preserves an unsent command at first write with ' + timing, async t => {
    const f = fixture()
    let ready!: () => void
    const pending = new Promise<void>(resolve => {
      ready = resolve
    })
    f.ctx.remote.commands.list = async () => {
      await pending
      return { ok: true, value: f.descriptors }
    }
    const source = f.session()
    const other = f.session('B')
    let controller = timing === 'catalogue late' ? undefined : source.controller
    const a = new SessionInputShell({ inputTriggers: () => controller })
    const b = new SessionInputShell({ inputTriggers: () => other.controller })
    const data = new Map<string, string>()
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, value: string) => data.set(k, value)
    }
    const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    t.after(() => {
      if (before) Object.defineProperty(globalThis, 'localStorage', before)
      else Reflect.deleteProperty(globalThis, 'localStorage')
    })
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
    const content = [{ type: 'text', text: plain.text }]
    const sha = (s: string) => createHash('sha256').update(s).digest('hex')
    const digest = sha(JSON.stringify(['queue', content]))
    const receipt = async (id: string, shell: Peer) => {
      const row = { requestId: id, digest, draft: sha(plain.text), mode: 'queue', floor: 0 }
      f.ledger.restore([[id, [row]]])
      const data = { source: { kind: 'user', rpcId: id }, content }
      const event = { type: 'user/message', sessionId: id, seq: 1, data }
      const result = await new Promise<string>(resolve => {
        const off = reconcileAdmissions({
          ledger: f.ledger,
          id,
          input: shell,
          eventSource: snapshot({ sessionId: id, entries: [{ event }] }),
          notify: (notice: string) => {
            off()
            resolve(notice)
          }
        })
      })
      assert.deepEqual(f.ledger.snapshot(id).records, [])
      return result
    }
    const writer = (id: string) => (draft: Peer) =>
      storage.setItem('dsh.conversation.' + id, JSON.stringify({ draft }))
    a.setDraft(claimed)
    b.setDraft(plain)
    bind(a, writer('A'))
    bind(b, writer('B'))
    assert.equal(a.snapshot.phase, 'plain')
    const mirror = new ClientState()
    mirror.apply(Object.fromEntries(data))
    const restart = new ClientState(mirror.record()).seed()
    assert.deepEqual(JSON.parse(restart['dsh.conversation.A']).draft, claimed)
    assert.deepEqual(JSON.parse(restart['dsh.conversation.B']).draft, plain)
    assert.equal(await receipt('A', a), 'late')
    assert.equal(b.snapshot.draft, plain.text)
    assert.equal(await receipt('B', b), 'delivered')
    assert.equal(b.snapshot.draft, '')
    assert.equal(a.snapshot.phase, 'plain')
    ready()
    controller = source.controller
    a.restoreCommand()
    await settle()
    assert.equal(a.snapshot.phase, 'plain')
    a.submit()
    await settle()
    assert.match(a.notices.getSnapshot().text, /Select the command again/)
    assert.deepEqual(a.draftSnapshot, claimed)
    assert.equal(a.snapshot.draft, plain.text)
    assert.deepEqual(f.calls, [])
  })
}

test('failed or missing claims keep only the saved identity across remounts', async () => {
  for (const failure of [true, false]) {
    const f = fixture()
    f.ctx.remote.commands.list = async () => {
      if (failure) throw Error('catalogue unavailable')
      return { ok: true, value: [] }
    }
    const { controller } = f.session()
    const prompts: string[] = []
    const shell = new SessionInputShell({
      inputTriggers: () => controller,
      defaultSink: async (text: string) => {
        prompts.push(text)
        return { kind: 'error' } // lost reply
      }
    })
    const writes: Peer[] = []
    shell.setDraft(claimed)
    const off = bind(shell, draft => writes.push(draft))
    await settle()
    off()
    bind(shell, draft => writes.push(draft))
    assert.equal(shell.commandRestore, undefined)
    assert.equal(shell.snapshot.phase, 'plain')
    assert.deepEqual(writes, [claimed, claimed])
    assert.deepEqual(prompts, [])
    // A removed command must not turn the next Enter into a prompt.
    shell.submit()
    await settle()
    assert.deepEqual(prompts, [])
    assert.deepEqual(writes.at(-1), claimed)
    assert.match(shell.notices.getSnapshot().text, /Select the command again/)
    shell.draftEditor.setDraft('/ag edited')
    assert.deepEqual(writes.at(-1), { ...claimed, text: '/ag edited' })
    shell.submit()
    await settle()
    assert.deepEqual(prompts, [])
    assert.deepEqual(f.calls, [])
  }
})

test('same text and argument changes cannot turn a restored command into a new choice', async () => {
  for (const action of ['replace', 'edit', 'reopen']) {
    const f = fixture()
    const { controller } = f.session()
    const shell = new SessionInputShell({ inputTriggers: () => controller })
    const writes: Peer[] = []
    shell.setDraft(claimed)
    bind(shell, draft => writes.push(draft))
    if (action === 'replace') shell.setDraft(plain.text)
    else if (action === 'edit') {
      shell.draftEditor.setDraft('/ag changed')
      shell.draftEditor.setDraft(plain.text)
    } else shell.setDraft(JSON.parse(JSON.stringify(writes.at(-1))))
    await settle()
    shell.persistCurrentDraft()
    assert.equal(shell.snapshot.phase, 'plain')
    assert.deepEqual(writes.at(-1), claimed)
    shell.submit()
    await settle()
    assert.match(shell.notices.getSnapshot().text, /Select the command again/)
    assert.deepEqual(f.calls, [])
    shell.setDraft('')
    assert.deepEqual(writes.at(-1), { text: '', references: [] })
  }
})
