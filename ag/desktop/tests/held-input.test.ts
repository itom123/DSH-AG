// In-process only. Use the installed driver's real claim, return, wake,
// error, cancellation and projection code. Expose its private classes only
// on a unique test URL. Nothing is written to the pinned dependency.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { setImmediate as tick } from 'node:timers/promises'
import { clientValue } from '../src/main/client-state.ts'
import { setLanguage } from '../src/i18n.ts'

const load = (id: string) => import(id)
async function pinned(name: string, names: string) {
  const url = import.meta.resolve('@deepseek-ai/dsh-' + name) + '?test-held-input'
  const hook = registerHooks({
    load(id, context, next) {
      const result = next(id, context)
      if (id !== url) return result
      return { ...result, source: String(result.source) + '\nexport { ' + names + ' }' }
    }
  })
  try {
    return await load(url)
  } finally {
    hook.deregister()
  }
}
const { ReactLoopAgent, inboxProjectionDefinition: fold } = await pinned(
  'agent-loop',
  'ReactLoopAgent, inboxProjectionDefinition'
)
const { SessionCommandController } = await pinned('api-session-controller', 'SessionCommandController')
const { ScheduleRuntime, ScheduleService, createEveryScheduleRecord } = await pinned(
  'schedule',
  'ScheduleRuntime'
)
const { Context } = await load('@deepseek-ai/cordis')
const { Session } = await load('@deepseek-ai/dsh-session-store')
const { ArraySessionData } = await load('@deepseek-ai/dsh-session-data')
const { createUserMessage } = await load('@deepseek-ai/dsh-llm')
const { guardInstructions, instructionBarrier, heldNotice } = await load('../runtime/ag-ui/instructions.mjs')
const { repeatWait } = await load('../runtime/ag-ui/held-input.mjs')
const { heldDraftControls, heldDrafts, editHeld } = await load('../src/native/held-drafts.mjs')
const { deliveredIds } = await load('../src/native/admission.mjs')
const { checkSession } = await load('../src/native/recovery.mjs')
const hold = { slots: [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', reason: 'damaged' }] }
const text = (value: string) => [{ type: 'text', text: value }]
const message = (kind: string, value: string) => createUserMessage({ source: { kind }, content: text(value) })

// Exercise the actual compiled Session echo observer without a DOM. A
// claim followed by an uncanceled re-insertion used to leave an accepted
// bubble masking the queue row, even after turn/end.
async function echo(events: any[], rpcId: string) {
  const source = await readFile(
    new URL('./client.js', import.meta.resolve('@deepseek-ai/dsh-api-session-controller')),
    'utf8'
  )
  const start = source.indexOf('var Session=class{')
  const end = source.indexOf('function sessionSeqCursor(', start)
  assert.ok(start >= 0 && end > start)
  const prototype = runInNewContext(source.slice(start, end) + ';Session.prototype', {
    randomUUID: () => rpcId
  })
  const client = Object.assign(Object.create(prototype), {
    options: {},
    notifier: { markDirty() {} },
    pendingSubmissions: [],
    submissionSettlements: new Map()
  })
  client.beginSubmission({ text: 'original', attachments: [], mode: 'queue' })
  for (const event of events) client.observeSubmissionEvent(event)
  return client.acceptedSubmissions.length
}

function machine(t: TestContext, english = true) {
  const ctx = new Context()
  const agents = new Map()
  const retired: string[] = []
  const service = {
    withoutInitiator: (run: () => unknown) => run(),
    get: (id: string) => agents.get(id),
    withInitiator: (_: unknown, run: () => unknown) => run()
  }
  ctx.provide('agents', service)
  ctx.provide('tools', { getAll: () => [] })
  ctx.provide('systemPrompt', { assemble: async () => ({ contexts: [] }) })
  ctx.provide('attachments', { admitPromptContent: async (content: unknown) => content })
  ctx.provide('fileUploads', {
    bindPrompt: () => ({ commit() {}, [Symbol.dispose]() {} }),
    retirePrompt: (_: unknown, id: string) => retired.push(id)
  })
  const controller = new SessionCommandController(ctx, {
    resolveAgent: async (id: string) => ({ agent: agents.get(id) })
  })
  const checks = { settle: async (_signal: AbortSignal): Promise<unknown> => hold }
  const mount = () => {
    instructionBarrier.apply(ctx, { wait: 0 })
    const off = guardInstructions(ctx, checks, () => english)
    t.after(off)
  }
  function open(id: string, log: any[] = [], lifetime = new AbortController()) {
    const data = new ArraySessionData({ header: { id }, events: [...log], inheritedEventCount: 0 })
    const session = Session.fromData(data, { mode: log.length ? 'restore' : 'create' })
    const events = (): any[] => session.snapshotEvents()
    const inbox = () => events().reduce(fold.apply, fold.init())
    const agent = new ReactLoopAgent(
      ctx,
      id,
      { provider: 'local', model: 'stub' },
      session,
      { inbox, modelSelection: () => ({ pending: null, lastUsed: null }) },
      log.filter(e => e.type === 'turn/start').length,
      lifetime.signal
    )
    agents.set(id, agent)
    t.after(() => agent.scope.dispose())
    const requests: string[][] = []
    // Replace only the model step. DSH still owns the driver and session.
    agent.step = async ({ messages }: any) => {
      requests.push(messages.map((m: any) => m.content[0]?.text))
      for (const m of messages) session.append('user/message', m, { surfaceOp: 'append' })
      return { kind: 'completed' }
    }
    const send = async (rpcId: string, value: string) => {
      await controller.prompt(
        { sessionId: id, content: text(value), mode: 'queue', requestId: rpcId },
        { kind: 'user', rpcId }
      )
      await agent.whenIdle()
    }
    const entries = () => events().map(event => ({ type: 'event', event }))
    const drafts = () => heldDrafts(entries(), inbox().queues, id)
    const cancel = () => controller.cancel({ sessionId: id })
    return { agent, events, entries, inbox, requests, drafts, send, cancel }
  }
  return { ctx, checks, mount, open, retired, controller, agents }
}

for (const english of [true, false]) {
  test(
    'pinned prompt, claim, return, cancel, check and explicit resend once ' + (english ? 'en' : 'zh'),
    async t => {
      const m = machine(t, english)
      m.mount()
      const a = m.open('a')
      m.checks.settle = async () => undefined
      await a.send('history', 'earlier')
      m.checks.settle = async () => hold
      await a.send('held', 'original')
      assert.deepEqual(a.requests, [['earlier']])
      assert.deepEqual(
        a
          .events()
          .slice(-6)
          .map(e =>
            e.type === 'agent/inbox/spliced'
              ? (e.data.outcome ?? (e.data.removedCount ? 'claim' : 'return'))
              : e.type
          ),
        ['turn/start', 'claim', 'plugin:ag/held-input-v1', 'return', 'canceled', 'turn/end']
      )
      assert.match(a.events().at(-1).data.reason.error.message, english ? /held this request/ : /暂停此请求/)
      assert.equal(a.agent.inbox.hasPending, false)
      assert.equal(await echo(a.events(), 'held'), 0)
      assert.deepEqual(m.retired, ['held'])
      assert.ok(deliveredIds(a.entries(), a.inbox().queues).has('held'))
      const generation = {}
      const binding = {
        sessionId: 'a',
        eventSource: { getSnapshot: () => ({ entries: a.entries() }) },
        session: { getSnapshot: () => ({ openState: 'open', pendingSubmissions: [] }) }
      }
      assert.equal(
        await checkSession(
          {
            get: () => ({
              generation: { getSnapshot: () => generation },
              state: { getSnapshot: () => 'connected' }
            }),
            remote: {
              session: {
                list: async () => ({ ok: true, value: { items: [{ sessionId: 'a' }] } }),
                projections: async () => ({
                  ok: true,
                  value: {
                    kind: 'sequenced',
                    values: { inbox: a.inbox().queues },
                    asOfSeq: a.events().at(-1).seq
                  }
                })
              }
            },
            sessions: { binding: () => binding },
            uiSession: { pendingInteractions: { getSnapshot: () => new Map() } }
          },
          binding,
          new AbortController().signal
        ),
        'idle'
      )
      const [draft] = a.drafts()
      assert.equal(draft.text, 'original')
      assert.deepEqual(heldDrafts([...a.entries(), { type: 'gap' }], a.inbox().queues), [draft])
      assert.deepEqual(heldDrafts([{ type: 'gap' }, a.entries().at(-1)], a.inbox().queues), [])
      let current = { draft: 'new edits', phase: 'plain', attachmentIds: [] as string[] }
      const input = {
        state: { getSnapshot: () => current },
        canInsertReferences: () => true,
        setDraft: (s: string) => {
          current.draft = s
        },
        focus() {}
      }
      assert.equal(editHeld(input, draft), false)
      assert.equal(current.draft, 'new edits')
      current = { draft: '', phase: 'plain', attachmentIds: ['current'] }
      assert.equal(editHeld(input, draft), false)
      current.attachmentIds = []
      assert.equal(editHeld(input, draft), true)
      assert.equal(current.draft, 'original')
      assert.equal(a.requests.length, 1)
      m.checks.settle = async () => undefined
      await a.send('held', 'original') // late transport retry keeps the old receipt
      assert.equal(a.requests.length, 1)
      await a.send('explicit', current.draft)
      assert.deepEqual(a.requests, [['earlier'], ['original']])
      assert.deepEqual(
        a
          .events()
          .filter(e => e.type === 'user/message')
          .map(e => e.data.source.rpcId),
        ['history', 'explicit']
      )
      // The helper alone has no right to discard a draft based on matching
      // text. The Edit action records its position (covered below).
      assert.deepEqual(a.drafts(), [draft])
    }
  )
}

test('different message after switch and restored session never carries the held input', async t => {
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  await a.send('first', 'do not send')
  m.checks.settle = async () => undefined
  const b = m.open('b')
  await b.send('second', 'another session')
  assert.deepEqual(b.requests, [['another session']])
  const restored = m.open('a', a.events())
  assert.equal(restored.drafts()[0].text, 'do not send')
  await restored.send('third', 'different')
  assert.deepEqual(restored.requests, [['different']])
  assert.equal(clientValue('ag.held-input.a', '[12,0]'), '[12,0]')
  assert.equal(clientValue('ag.held-input.a', '[12,"text"]'), undefined)
})

test('an exact copy of the notice from another handler cannot prove refusal, even on the same session', async t => {
  const m = machine(t)
  const a = m.open('old')
  const old = m.ctx.on(
    'agent/pre-step',
    async () => {
      throw heldNotice(hold, true)
    },
    { global: true }
  )
  await a.send('old', 'stale')
  assert.equal(a.agent.inbox.nextTurn.length, 1)
  assert.deepEqual(a.drafts(), [])
  const log = a.events()
  assert.equal(await echo(log, 'old'), 1)
  old()
  await a.send('resend', 'stale')
  assert.deepEqual(a.requests, [['stale'], ['stale']])
  m.mount()
  m.checks.settle = async () => undefined
  const b = m.open('old', log)
  b.agent.inbox.append('next-turn', message('user', 'independent'))
  await b.agent.dispatch.serial('agent/created', { source: 'resume' })
  assert.deepEqual(
    b.agent.inbox.nextTurn.map((r: any) => r.content[0].text),
    ['stale', 'independent']
  )
  assert.deepEqual(b.drafts(), [])
  assert.equal(await echo(b.events(), 'old'), 1)
  const c = m.open('edited', log)
  const original = c.agent.inbox.nextTurn[0]
  c.agent.inbox.replace(original.id, { ...original, content: text('person edited') })
  await c.agent.dispatch.serial('agent/created', { source: 'resume' })
  assert.equal(c.agent.inbox.nextTurn[0].content[0].text, 'person edited')
  const d = m.open('race', log)
  const read = d.agent.session.readEvents.bind(d.agent.session)
  d.agent.session.readEvents = async (start: number, end: number) => {
    const result = await read(start, end)
    const original = d.agent.inbox.nextTurn[0]
    d.agent.inbox.replace(original.id, { ...original, content: text('newer edit') })
    return result
  }
  await d.agent.dispatch.serial('agent/created', { source: 'resume' })
  assert.equal(d.agent.inbox.nextTurn[0].content[0].text, 'newer edit')
})

test('an enqueue while an empty continuation is held is not a returned claim', async t => {
  const m = machine(t)
  m.mount()
  const a = m.open('other')
  const session = a.agent.session
  session.append('turn/start', { turn: 1 })
  a.agent.inbox.append('next-turn', message('user', 'independent'))
  session.append('turn/end', {
    turn: 1,
    reason: { kind: 'error', error: { code: 'UNKNOWN', message: heldNotice(hold, true).message } }
  })
  await a.agent.dispatch.serial('agent/created', { source: 'resume' })
  assert.equal(a.agent.inbox.nextTurn[0].content[0].text, 'independent')
  assert.deepEqual(a.drafts(), [])
})

test('a mixed claim retires only personal input, preserves injected work and does not expose its text', async t => {
  const m = machine(t)
  m.mount()
  const a = m.open('mixed')
  a.agent.inject(message('internal', 'private'))
  a.agent.inject(message('user', 'steering'))
  await a.send('chat', 'human')
  assert.deepEqual(
    a.drafts().map((d: any) => d.text),
    ['steering', 'human']
  )
  assert.deepEqual(
    a.agent.inbox.nextTurn.map((r: any) => r.source.kind),
    ['internal']
  )
  assert.deepEqual(a.requests, [])
  assert.doesNotMatch(a.events().at(-1).data.reason.error.message, /private|steering|human/)
  const b = m.open('other')
  const fail = m.ctx.on(
    'agent/pre-step',
    async () => {
      throw Error('ordinary failure')
    },
    { prepend: true, global: true }
  )
  await b.send('untouched', 'unrelated')
  fail()
  assert.equal(b.agent.inbox.nextTurn.length, 1)
  assert.deepEqual(b.drafts(), [])
})

test('Stop with keepInbox during the check cancels just this claim, even with another wake', async t => {
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  let enter!: () => void
  const entered = new Promise<void>(resolve => {
    enter = resolve
  })
  m.checks.settle = async signal => {
    enter()
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  }
  const work = a.send('stop', 'stopped')
  await entered
  a.cancel()
  m.checks.settle = async () => undefined
  a.agent.followup(message('user', 'new wake'))
  await work
  assert.deepEqual(a.requests, [['new wake']])
  assert.deepEqual(
    a
      .events()
      .filter(e => e.type === 'turn/end')
      .map(e => e.data.reason.kind),
    ['aborted', 'completed']
  )
  assert.equal(a.agent.inbox.hasPending, false)
  assert.deepEqual(a.drafts(), [])
})

test('repeated overdue recovery waits, other sessions run, then the reminder and the due occurrence each run once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 14, 12) })
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  const first = message('schedule', 'earlier occurrence')
  a.agent.followup(first)
  await a.agent.whenIdle()
  assert.deepEqual(a.requests, [])
  assert.equal(a.agent.inbox.nextTurn[0].id, first.id)
  assert.match(a.events().at(-1).data.reason.error.message, /Do not resend it/)
  assert.match(heldNotice(hold, false, true).message, /请勿重复发送/)
  const when = new Date(Date.now() - 61000).toISOString()
  let task: any = {
    status: 'active',
    record: createEveryScheduleRecord('repeat', 'due occurrence', 60, Date.now() - 61000, 'Daily'),
    lastDelivery: { messageId: first.id, targetSessionId: 'a', scheduledAt: when, deliveredAt: when },
    target: { kind: 'session', sessionId: 'a' },
    involvedSessionIds: ['a'],
    deliveryHistory: { records: [] }
  }
  m.ctx.provide('sessions', { flush: async () => true })
  const runtime = new ScheduleRuntime(
    m.ctx,
    () => [task],
    undefined,
    async (next: any) => {
      task = next
    },
    () => {},
    { retention: { days: 1, records: 10 } },
    async () => a.agent
  )
  t.after(() => runtime.dispose())
  // Drive exactly the due checks under test. Never start a background scheduler.
  let drives = 0
  runtime.requestDrive = () => drives++
  const due = () => runtime.deliverDue([task], true)
  // Negative control: throw-only checking immediately rearms on every
  // recovery, even with no clock advance. Stop after three manual drives.
  const old = m.ctx.on(
    'agent/pre-step',
    async () => {
      throw heldNotice(hold, true)
    },
    { global: true, prepend: true }
  )
  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(await due(), [])
    await tick()
    assert.equal(a.agent.status, 'idle')
    assert.equal(drives, i)
    assert.deepEqual(a.requests, [])
  }
  old()
  drives = 0
  assert.deepEqual(await due(), [])
  await tick()
  assert.equal(a.agent.status, 'running')
  t.mock.timers.tick(repeatWait - 1)
  await tick()
  assert.equal(drives, 0)
  assert.deepEqual(a.requests, [])
  const b = m.open('b')
  b.agent.followup(first) // same reminder ID in a distinct session
  await tick()
  assert.equal(b.agent.status, 'idle')
  assert.deepEqual(b.requests, [])
  const c = m.open('c')
  await c.send('manual', 'manual')
  assert.equal(c.drafts()[0].text, 'manual')
  m.checks.settle = async () => undefined
  await c.send('another', 'independent')
  assert.deepEqual(c.requests, [['independent']])
  t.mock.timers.tick(1)
  await a.agent.whenIdle()
  await tick()
  assert.equal(drives, 1)
  assert.deepEqual(a.requests, [['earlier occurrence']])
  assert.deepEqual(await due(), [])
  await a.agent.whenIdle()
  assert.equal(a.requests.length, 2)
  assert.match(a.requests[1][0], /due occurrence/)
  assert.equal(task.deliveryHistory.records.length, 1)
  assert.ok(Date.parse(task.record.scheduledAt) > Date.now())
  await due()
  await a.agent.whenIdle()
  assert.equal(a.requests.length, 2)
})

test('stopping the backoff cancels the claimed reminder, with no timed request after release', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  const reminder = message('schedule', 'repeat')
  a.agent.followup(reminder)
  await a.agent.whenIdle()
  a.agent.inbox.remove(reminder.id)
  a.agent.followup(reminder)
  await tick()
  assert.equal(a.agent.status, 'running')
  a.cancel()
  await tick()
  assert.equal(a.agent.status, 'idle')
  assert.equal(a.agent.inbox.hasPending, false)
  assert.equal(a.events().at(-1).data.reason.kind, 'aborted')
  m.checks.settle = async () => undefined
  t.mock.timers.tick(repeatWait * 2)
  await a.send('after', 'person')
  assert.deepEqual(a.requests, [['person']])
})

test('a missed cancellation cannot authorize that ID after repair', async t => {
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  const inbox = a.agent.inbox
  const remove = inbox.remove
  inbox.remove = () => false
  await a.send('first', 'stale')
  assert.equal(inbox.hasPending, true)
  assert.deepEqual(a.drafts(), [])
  inbox.remove = remove
  m.checks.settle = async () => undefined
  await a.send('second', 'unrelated')
  assert.deepEqual(a.requests, [])
  assert.deepEqual(
    inbox.nextTurn.map((r: any) => r.content[0].text),
    ['unrelated']
  )
  assert.equal(a.drafts()[0].text, 'stale')
})

test('a manual wake during the reminder wait rechecks promptly without resetting unrelated work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  const reminder = message('schedule', 'repeat')
  a.agent.followup(reminder)
  await a.agent.whenIdle()
  a.agent.inbox.remove(reminder.id)
  a.agent.followup(reminder)
  await tick()
  assert.equal(a.agent.status, 'running')
  m.checks.settle = async () => undefined
  await a.send('manual', 'manual')
  assert.deepEqual(a.requests, [['repeat'], ['manual']])
  t.mock.timers.tick(repeatWait * 2)
  await tick()
  assert.equal(a.requests.length, 2)
})

test('held controls use only an empty current editor, remove survives remount, neither action submits', async t => {
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  await a.send('hold', 'draft text')
  const saved = new Map<string, string>()
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value)
    }
  })
  t.after(() => {
    setLanguage('zh')
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const editor = { draft: 'keep me', phase: 'plain', attachmentIds: [], occurrences: [] }
  const current = {
    sessionId: 'a',
    eventSource: { getSnapshot: () => ({ entries: a.entries() }) },
    session: {
      getSnapshot: () => ({ openState: 'open' }),
      projections: { faceOf: () => ({ getSnapshot: () => a.inbox().queues }) }
    }
  }
  let binding: unknown = current
  const scope = { sessions: { binding: () => binding } }
  const notices: string[] = []
  const input = {
    state: { getSnapshot: () => editor },
    canInsertReferences: () => true,
    notify: (_: string, s: string) => notices.push(s),
    setDraft: (s: string) => {
      editor.draft = s
    },
    focus() {}
  }
  // Each render is a fresh mount. The button handlers are the product code.
  const render = () =>
    heldDraftControls(
      {
        useCallback: (cb: any) => cb,
        useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
        useState: (init: () => unknown) => [init(), () => {}],
        createElement: (type: any, props: any, ...children: any[]) =>
          typeof type === 'function' ? type(props) : { type, props, children }
      },
      scope,
      () => input
    )({ agSession: 'a' }).filter(Boolean)
  setLanguage('en')
  const buttons = render()[0].children.filter((item: any) => item.type === 'button')
  assert.deepEqual(
    buttons.map((item: any) => item.children[0]),
    ['Edit draft', 'Remove draft']
  )
  buttons[0].props.onClick()
  assert.equal(editor.draft, 'keep me')
  assert.match(notices[0], /current draft/)
  binding = undefined
  buttons[1].props.onClick()
  assert.equal(saved.size, 0)
  binding = current
  setLanguage('zh')
  const remove = render()[0].children.at(-1)
  assert.equal(remove.children[0], '移除草稿')
  remove.props.onClick()
  assert.equal(editor.draft, 'keep me')
  assert.deepEqual(render(), [])
  assert.match(saved.get('ag.held-input.a')!, /^\[\d+,0\]$/)
  await a.send('other', 'edit this')
  editor.draft = ''
  render()[0].children.at(-2).props.onClick()
  assert.equal(editor.draft, 'edit this')
  assert.deepEqual(render(), [])
  const dismissals = saved.get('ag.held-input.a')!
  assert.equal(clientValue('ag.held-input.a', dismissals), dismissals)
  editor.draft = ''
  buttons[0].props.onClick()
  assert.equal(editor.draft, '', 'a stale button cannot revive a dismissed draft')
  editor.draft = 'edit this'
  assert.deepEqual(a.requests, [])
  m.checks.settle = async () => undefined
  await a.send('edited', editor.draft + ' now')
  assert.deepEqual(a.requests, [['edit this now']])
})

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => {
    release = resolve
  })
  return { release, wait }
}

const refused = (e: any) => e.type === 'plugin:ag/held-input-v1'
type Machine = ReturnType<typeof machine>
type Opened = ReturnType<Machine['open']>
const sent = (a: Opened) =>
  a
    .events()
    .filter(e => e.type === 'user/message')
    .map(e => e.data)
const post = (m: Machine, rpcId: string, value: string) =>
  m.controller.prompt(
    { sessionId: 'a', content: text(value), mode: 'queue', requestId: rpcId },
    { kind: 'user', rpcId }
  )

async function resume(m: Machine, log: any[], fail = false) {
  const a = m.open('a', structuredClone(log))
  if (fail) a.agent.inbox.remove = () => false
  if (a.inbox().claim.pending.length)
    a.agent.session.append('turn/end', {
      turn: log.findLast(e => e.type === 'turn/start').data.turn,
      reason: { kind: 'interrupted' }
    })
  a.agent.inbox.restoreInterrupted()
  await a.agent.dispatch.serial('agent/created', { source: 'resume' })
  return a
}

test('restore at either side of return and after missed cancellation fences the original ID only', async t => {
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  a.agent.inbox.remove = () => false
  await a.send('old', 'private words')
  const log = a.events()
  const marker = log.findIndex(refused)
  assert.equal(log[marker].ignorable, true)
  assert.equal(log[marker].data.sessionId, 'a')
  assert.deepEqual(log[marker].data.ids, [a.agent.inbox.nextTurn[0].id])
  assert.doesNotMatch(JSON.stringify(log[marker]), /private words/)
  m.checks.settle = async () => undefined
  for (const end of [marker + 1, marker + 2, log.length]) {
    const restored = await resume(m, log.slice(0, end))
    assert.deepEqual(
      restored.drafts().map((d: any) => d.text),
      ['private words']
    )
    await restored.send('old', 'private words')
    await restored.send('fresh', 'edited')
    await restored.send('fresh', 'edited')
    assert.deepEqual(restored.requests, [['edited']])
    const again = await resume(m, restored.events())
    await again.send('fresh', 'edited')
    assert.deepEqual(again.requests, [])
  }
  const failed = await resume(m, log, true)
  await failed.send('other', 'unrelated')
  assert.deepEqual(failed.requests, [])
  assert.deepEqual(
    failed.agent.inbox.nextTurn.map((x: any) => x.source.rpcId),
    ['old', 'other']
  )
  for (const mismatch of [{ sessionId: 'elsewhere' }, { turn: 2 }, { ids: ['unrelated'] }]) {
    const copy = structuredClone(log)
    Object.assign(copy[marker].data, mismatch)
    const untouched = await resume(m, copy)
    assert.equal(untouched.agent.inbox.nextTurn.length, 1)
    assert.deepEqual(untouched.drafts(), [])
  }
  const interrupted = await resume(m, log.slice(0, marker))
  assert.equal(interrupted.agent.inbox.nextTurn.length, 1, 'no refusal evidence')
})

test('Stop before pre-step survives an interrupted return, a later wake and a different agent', async t => {
  const m = machine(t)
  m.mount()
  const a = m.open('a')
  const entered = gate(),
    proceed = gate()
  m.ctx.systemPrompt.assemble = async () => {
    entered.release()
    await proceed.wait
    return { contexts: [] }
  }
  await post(m, 'stop', 'stopped')
  await entered.wait
  a.cancel()
  const cut = a.events()
  assert.equal(cut.at(-1).data.action, 'stop')
  m.checks.settle = async () => undefined
  await post(m, 'later', 'fresh')
  proceed.release()
  await a.agent.whenIdle()
  assert.deepEqual(a.requests, [['fresh']])
  const b = await resume(m, cut)
  await b.send('next', 'fresh')
  assert.deepEqual(b.requests, [['fresh']])
  assert.deepEqual(b.drafts(), [])
})

test('revocation during assembly and manager replacement during a check cannot inherit approval', async t => {
  const m = machine(t)
  instructionBarrier.apply(m.ctx, { wait: 0 })
  const off = guardInstructions(m.ctx, { settle: async () => undefined }, () => true)
  const a = m.open('a')
  const entered = gate(),
    proceed = gate()
  m.ctx.systemPrompt.assemble = async () => {
    entered.release()
    await proceed.wait
    return { contexts: [] }
  }
  await post(m, 'first', 'revoked')
  await entered.wait
  off()
  proceed.release()
  await a.agent.whenIdle()
  assert.deepEqual(a.requests, [])
  const check = gate(),
    done = gate()
  const replace = guardInstructions(
    m.ctx,
    {
      settle: async () => {
        check.release()
        await done.wait
      }
    },
    () => true
  )
  await post(m, 'second', 'stale')
  await check.wait
  replace()
  t.after(guardInstructions(m.ctx, m.checks, () => true))
  done.release()
  await a.agent.whenIdle()
  assert.deepEqual(a.requests, [])
  assert.deepEqual(
    a.drafts().map((d: any) => d.text),
    ['revoked', 'stale']
  )
})

// Real 0.3.0-rc.1 ScheduleService, schema, serialized operations, runtime,
// time source, controller, inbox and Session. Only the storage tables and
// model step are in memory. No replacement requestDrive or idle callback.
async function scheduledMachine(
  t: TestContext,
  options: { once?: boolean; flush?: () => boolean | Promise<boolean>; put?: () => void } = {}
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 14, 12) })
  const m = machine(t)
  const { ctx } = m
  const guard = ctx.plugin(instructionBarrier, { wait: 0 })
  await guard.await()
  t.after(() => guard.dispose())
  t.after(guardInstructions(ctx, m.checks, () => true))
  const a = m.open('a')
  const record = options.once
    ? {
        id: 'r',
        kind: 'after',
        title: 'Once',
        prompt: 'reminder',
        afterSeconds: 60,
        scheduledAt: new Date().toISOString()
      }
    : createEveryScheduleRecord('r', 'reminder', 60, Date.now() - 60000, 'Recurring')
  const tasks = new Map<string, any>([
    [
      'r',
      {
        status: 'active',
        record,
        target: { kind: 'session', sessionId: 'a' },
        involvedSessionIds: ['a'],
        deliveryHistory: { records: [], earlierRecordsUnavailable: false }
      }
    ]
  ])
  let flushes = 0
  const table = {
    entries: () => tasks.entries(),
    get: (id: string) => tasks.get(id),
    put: async (id: string, row: unknown) => {
      options.put?.()
      tasks.set(id, row)
    }
  }
  ctx.provide('sessions', {
    flush: async () => {
      if (++flushes > 16) throw Error('unexpected repeated scan')
      return options.flush?.() ?? true
    }
  })
  ctx.provide('storageDomain', { open: async () => ({ table: () => table, close: async () => {} }) })
  ctx.provide('sessionPersistence', {})
  ctx.provide('sessionController', { resolveAgent: async (id: string) => ({ agent: m.agents.get(id) }) })
  const plugin = ctx.plugin(ScheduleService, {})
  await plugin.await()
  t.after(() => plugin.dispose())
  const clock = async (ms: number) => {
    t.mock.timers.tick(ms)
    await tick()
  }
  await tick()
  return {
    m,
    a,
    clock,
    plugin,
    task: () => tasks.get('r'),
    count: () => flushes,
    unlock: () => {
      m.checks.settle = async () => undefined
    }
  }
}

test('one-shot wake retains only the manual draft, even after restart, late retry and same-body resend', async t => {
  const { m, a, task, unlock } = await scheduledMachine(t, { once: true })
  assert.equal(task().status, 'ended')
  const reminder = task().lastDelivery.messageId
  await a.send('manual', 'same')
  assert.deepEqual(
    a.drafts().map((d: any) => d.text),
    ['same']
  )
  assert.equal(await echo(a.events(), 'manual'), 0)
  assert.deepEqual(
    a.agent.inbox.nextTurn.map((x: any) => x.id),
    [reminder]
  )
  const b = await resume(m, a.events())
  unlock()
  await b.send('manual', 'same')
  await b.send('explicit', 'same')
  assert.deepEqual(
    sent(b).map(x => x.source.rpcId ?? x.id),
    [reminder, 'explicit']
  )
})

test('recurring rechecks stay in one turn, a manual wake retains a draft, each occurrence enters once', async t => {
  const { m, a, clock, task, count, unlock } = await scheduledMachine(t)
  const first = task().lastDelivery.messageId
  await clock(60000)
  await post(m, 'human', 'review me')
  await tick()
  const before = a.events().length
  for (let i = 0; i < 3; i++) await clock(repeatWait)
  assert.equal(a.events().length, before)
  assert.equal(count(), 2)
  assert.equal(a.drafts()[0].text, 'review me')
  unlock()
  await clock(repeatWait)
  const second = task().lastDelivery.messageId
  assert.notEqual(first, second)
  assert.deepEqual(
    sent(a).map(x => x.id),
    [first, second]
  )
  assert.equal(a.drafts()[0].text, 'review me')
  assert.equal(task().deliveryHistory.records.length, 2)
})

test('floor during manual assembly cannot overlap an outstanding delivery', async t => {
  const { m, a, clock, task, unlock } = await scheduledMachine(t)
  await clock(59000)
  const entered = gate(),
    release = gate()
  m.checks.settle = async () => {
    entered.release()
    await release.wait
    return hold
  }
  await post(m, 'human', 'queued')
  await entered.wait
  await clock(1000)
  assert.equal(task().deliveryHistory.records.length, 1)
  unlock()
  release.release()
  await tick()
  await clock(repeatWait)
  assert.equal(task().deliveryHistory.records.length, 2)
  assert.deepEqual(
    sent(a).map(x => x.id),
    task().deliveryHistory.records.map((r: any) => r.messageId)
  )
  assert.equal(a.drafts()[0].text, 'queued')
})

for (const cause of ['repair', 'stop', 'dispose'])
  test('relay ahead of a reminder with a queued person and ' + cause, async t => {
    const { m, a, clock, count, unlock, plugin, task } = await scheduledMachine(t)
    const old = task().lastDelivery.messageId
    const { apply } = await load('@deepseek-ai/dsh-tool-session-control')
    let tool: any
    apply({
      tools: {
        register: (t: any) => {
          tool = t
        }
      },
      sessionController: { resolveAgent: async () => ({ agent: a.agent }) },
      workspaceRegistry: { archivedSessionIds: [] }
    })
    assert.equal(tool.name, 'session_send_message')
    await tool.execute(
      { session_id: 'a', message: 'relay' },
      { agent: { id: 'sender' }, signal: new AbortController().signal }
    )
    await tick()
    await post(m, 'queued', 'manual')
    await tick()
    await clock(60000)
    const size = a.events().length
    await clock(repeatWait)
    assert.equal(a.events().length, size)
    assert.equal(count(), 2)
    assert.deepEqual(a.requests, [])
    if (cause === 'repair') {
      unlock()
      await clock(repeatWait)
      assert.deepEqual(
        sent(a).map(x => x.source.kind),
        ['agent-message', 'user', 'schedule', 'schedule']
      )
      assert.equal(new Set(sent(a).map(x => x.id)).size, 4)
    } else if (cause === 'stop') {
      a.cancel()
      await tick()
      assert.ok(!a.agent.inbox.nextTurn.some((x: any) => x.id === old))
      assert.notEqual(task().lastDelivery.messageId, old)
      unlock()
      await clock(repeatWait)
      assert.ok(!sent(a).some(x => x.id === old))
    } else {
      await plugin.dispose()
      a.agent.cancel({ kind: 'disposed' }, { keepInbox: false })
      await a.agent.whenIdle()
      unlock()
      const b = await resume(m, a.events())
      await clock(repeatWait)
      await b.send('fresh', 'independent')
      assert.deepEqual(a.requests, [])
      assert.equal(sent(b).filter(x => x.id === old).length, 1)
    }
  })

for (const failure of ['flush', 'write', 'suppressed'])
  test('orphan ' + failure + ' cannot ride along with manual work or a new receipt', async t => {
    let fail = true
    const { m, a, clock, task, unlock } = await scheduledMachine(t, {
      flush: () => !fail || failure === 'write',
      put: () => {
        if (fail && failure === 'write') throw Error('synthetic write refusal')
      }
    })
    const orphan = a.agent.inbox.nextTurn[0].id
    assert.equal(task().lastDelivery, undefined)
    assert.deepEqual(a.requests, [])
    assert.ok(!a.events().some(e => e.data.phase === 'accepted'))
    unlock()
    if (failure === 'suppressed') {
      const b = await resume(m, a.events(), true)
      await b.send('after', 'independent')
      assert.deepEqual(b.requests, [])
      assert.ok(!sent(b).some(x => x.id === orphan))
      return
    }
    const b = failure === 'flush' ? a : await resume(m, a.events())
    await b.send('after', 'independent')
    assert.deepEqual(b.requests, [['independent']])
    fail = false
    m.ctx.get('schedule').runtime.requestDrive()
    await clock(0)
    const receipt = task().lastDelivery
    assert.notEqual(receipt.messageId, orphan)
    assert.deepEqual(
      sent(b).map(x => x.source.rpcId ?? x.id),
      ['after', receipt.messageId]
    )
    assert.equal(task().deliveryHistory.records.length, 1)
  })

test('Stop during a pending receipt does not wait for the write or permit a late send', async t => {
  const block = gate()
  const { a, unlock, task } = await scheduledMachine(t, {
    flush: async () => {
      await block.wait
      return true
    }
  })
  unlock()
  const previous = a.inbox().claim.pending[0].id
  a.cancel()
  await tick()
  const status = a.agent.status
  block.release()
  await tick()
  assert.equal(status, 'idle')
  assert.equal(task().lastDelivery.messageId, previous)
  await a.send('independent', 'next')
  assert.deepEqual(a.requests, [['next']])
})

test('restore a committed delivery from the exact receipt when the log ends before local confirmation', async t => {
  const { m, a, unlock, task } = await scheduledMachine(t)
  const cut = a.events().findIndex(e => e.data.phase === 'accepted')
  assert.ok(cut > 0)
  const b = await resume(m, a.events().slice(0, cut))
  unlock()
  await b.send('independent', 'next')
  assert.deepEqual(
    sent(b).map(x => x.source.rpcId ?? x.id),
    [task().lastDelivery.messageId, 'independent']
  )
  const c = await resume(m, b.events())
  await c.send('independent', 'next')
  assert.deepEqual(c.requests, [])
})

test('same-session unconfirmed stale queue is never mistaken for a new personal wake', async t => {
  const { m, a, unlock } = await scheduledMachine(t, { once: true })
  const older = message('user', 'queued separately')
  a.agent.inbox.append('next-turn', older)
  await a.send('wake', 'just submitted')
  assert.deepEqual(
    a.drafts().map((x: any) => x.text),
    ['just submitted']
  )
  const b = await resume(m, a.events())
  unlock()
  await b.send('fresh', 'independent')
  assert.deepEqual(
    sent(b)
      .map(x => x.source.rpcId ?? x.id)
      .slice(1),
    [older.id, 'fresh']
  )
})

test('idle disposal keeps a held reminder while an explicit removal remains final', async t => {
  for (const removed of [true, false]) {
    const m = machine(t)
    m.mount()
    const life = new AbortController()
    const a = m.open('a', [], life)
    const item = message('schedule', 'held reminder')
    a.agent.followup(item)
    await a.agent.whenIdle()
    if (removed) a.agent.inbox.remove(item.id)
    life.abort()
    a.agent.cancel({ kind: 'disposed' }, { keepInbox: false })
    const b = await resume(m, a.events())
    m.checks.settle = async () => undefined
    await b.send('next', 'fresh')
    assert.equal(sent(b).filter(x => x.id === item.id).length, removed ? 0 : 1)
  }
})

test('independent hosts can cancel or release the same reminder ID without sharing a guard or timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = machine(t)
  const second = machine(t)
  first.mount()
  second.mount()
  const a = first.open('a')
  const b = second.open('a')
  const reminder = message('schedule', 'same ID')
  for (const session of [a, b]) {
    session.agent.followup(reminder)
    await session.agent.whenIdle()
    session.agent.inbox.remove(reminder.id)
    session.agent.followup(reminder)
    await tick()
  }
  second.checks.settle = async () => undefined
  a.cancel()
  await tick()
  assert.equal(a.agent.status, 'idle')
  assert.equal(b.agent.status, 'running')
  t.mock.timers.tick(repeatWait)
  await tick()
  assert.deepEqual(a.requests, [])
  assert.deepEqual(b.requests, [['same ID']])
})
