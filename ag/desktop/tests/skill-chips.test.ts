// Execute the pinned Lexical editor, controller, shell, hub and sendSession
// without a DOM. Only the service context, stores and I/O are in memory.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ui = '../scripts/workbench-ui.mjs'
const native = '../src/native/admission.mjs'
const { supportEntries } = await import(ui)
const { admissionLedger } = await import(native)
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
type Port = Record<string, any>
const noop = () => {}
const flush = () => new Promise<void>(resolve => setImmediate(resolve))
const entries = supportEntries((text: string, from: string, to: string, count = 1) => {
  assert.equal(text.split(from).length - 1, count, from)
  return text.split(from).join(to)
})
function stage(name: string): string {
  const pkg = 'dsh-client-ui-' + name
  const [, pin, render] = entries.find(([id]: string[]) => id === pkg)
  const source = readFileSync(join(stock, '@deepseek-ai', pkg, 'lib/client.js'), 'utf8')
  assert.equal(createHash('sha256').update(source).digest('hex'), pin)
  return render(source)
}
const conversation = stage('conversation')
const clients = [stage('input-trigger'), stage('skill')]
function part(start: string, end: string) {
  const i = conversation.indexOf(start)
  const j = conversation.indexOf(end, i)
  assert.ok(i >= 0 && j > i, start)
  return conversation.slice(i, j)
}
function store(value?: unknown) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    set(next: unknown) {
      value = next
      for (const listener of listeners) listener()
    },
    subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn))
  }
}
const runtime = new Function(
  'window',
  'globalThis',
  '_deepseek_ai_dsh_client_store',
  'localStorage',
  'nextPaint',
  'react_jsx_runtime',
  'crypto',
  part('function resolveDraftInput(', 'const CONVERSATION_STORE_KEY=') +
    part('function readConversationDraft(', 'function readConversationViewPreference(') +
    part('const QUOTE_SEPARATOR=', 'const EDITABLE=') +
    'return { InputHub, sendSession: class {' +
    part('async sendSession(', 'createDrafts(sessionId,files,uploadImages)') +
    '}.prototype.sendSession }'
)
function fixture() {
  const window = new EventTarget()
  const ledger = admissionLedger()
  const scope: Port = { __agAdmissions: ledger }
  const calls: string[] = []
  const hooks: Port = {}
  const events = new Map<string, Function>()
  const address = new Map<string, Function>()
  const on = (event: string, fn: Function) => (events.set(event, fn), noop)
  const effect = (fn: () => void) => fn()
  const session: Port = {
    sessionId: 'A',
    getSnapshot: () => ({ openState: 'open', subagent: null }),
    subscribe: () => noop,
    projections: { faceOf: () => store() },
    eventSource: store({ entries: [] }),
    beginSubmission: () => {
      calls.push('echo')
      return { requestId: 'one', abandon: () => calls.push('abandon') }
    },
    prompt: async (blocks: Port[]) => {
      calls.push(blocks.at(-1)!.text)
      return { ok: true }
    }
  }
  const actx = {
    session,
    effect,
    inject: noop,
    on: (event: string, fn: Function) => (address.set(event, fn), noop),
    bail: (_: unknown, event: string, edit: Port) => address.get(event)!(edit)
  }
  const binding = { ctx: actx, session, sessionId: 'A' }
  const ctx: Port = {
    effect,
    on,
    inject: noop,
    get: (name: string) => ctx[name],
    plugin: (Service: new (ctx: Port) => Port) => new Service(ctx),
    locale: { register: () => noop, bind: () => noop },
    slots: { inject: noop },
    uiConversation: { userText: { register: noop } },
    sessions: {
      sessionOf: () => session,
      binding: () => binding,
      scope: () => actx,
      subagentAddress: noop,
      retain: () => ({ release: noop }),
      using: (_: string, _options: unknown, fn: Function) => fn({ binding })
    },
    remote: {
      $on: on,
      skills: {
        list: async () => ({
          ok: true,
          value: { skills: ['ag', 'chart', 'reframe', 'goal'].map(name => ({ name, modelInvocable: true })) }
        })
      }
    }
  }
  const modules: Port = {
    'react/jsx-runtime': { jsx: noop, jsxs: noop },
    '@deepseek-ai/cordis': {
      Service: class {
        ctx: Port
        constructor(context: Port, id: string) {
          this.ctx = context
          context[id] = this
        }
      }
    },
    '@deepseek-ai/dsh-client-store': { createSnapshotStore: store }
  }
  for (const client of clients) {
    const loader = { load: ({ factory }: Port) => factory((key: string) => modules[key] ?? {}).apply(ctx) }
    new Function('window', 'globalThis', client)(Object.assign(window, { __ModuleLoader__: loader }), scope)
  }
  const { InputHub, sendSession } = runtime(
    window,
    scope,
    modules['@deepseek-ai/dsh-client-store'],
    { getItem: () => null, removeItem: noop },
    async () => hooks.paint?.(),
    modules['react/jsx-runtime'],
    {
      subtle: {
        digest: async (_: string, bytes: Uint8Array) => {
          hooks.hash?.()
          return createHash('sha256').update(bytes).digest()
        }
      }
    }
  )
  const input = new InputHub(ctx, noop)
  ctx.conversation = {
    ctx,
    input,
    sendSession,
    blocks: { storeFor: () => store() },
    resolveDraftAttachments: (ids: string[]) => ids.map(id => ({ kind: 'image', id, file: { name: '' } })),
    fileUploads: store({}),
    encodeImage: async () => {
      hooks.encode?.()
      return { mediaType: 'image/png', data: 'fixture' }
    }
  }
  ledger.durable = async () => {
    calls.push('save')
    hooks.save?.()
    return 'saved'
  }
  const shell = input.for(actx)
  const controller = ctx.inputTriggers.sessionOf(actx)
  const invalidate = () => events.get('plugin-manager/changed')!()
  const append = (text: string) => shell.paste(text)
  async function pick(nested = false, name = 'ag') {
    append('$' + name)
    await flush()
    assert.ok(controller.menu.getSnapshot().open)
    const before = shell.snapshot.occurrences.length
    if (nested) shell.editor.update(() => assert.equal(shell.space(), true), { discrete: true })
    else
      controller.pick(
        'skill',
        controller.menu
          .getSnapshot()
          .groups.find((g: Port) => g.source === 'skill')
          .items.findIndex((item: Port) => item.name === name)
      )
    assert.equal(shell.snapshot.occurrences.length, before + 1)
  }
  async function send(interleave = noop) {
    shell.submit('queue', 'enter')
    interleave()
    await flush()
    await flush()
    assert.equal(shell.snapshot.phase, 'plain')
    assert.equal(ledger.pending('A'), false)
  }
  return { shell, controller, ctx, actx, input, ledger, calls, hooks, pick, send, append, invalidate }
}

for (const [first, second] of [
  ['goal', 'chart'],
  ['ag', 'ag'],
  ['reframe', 'reframe']
])
  test('live remount and two intentional picks ' + first + ' ' + second, async () => {
    const { shell, input, actx, pick, append, calls, send } = fixture()
    await pick(true, first)
    const id = shell.snapshot.occurrences[0].occurrenceId
    shell.bindDraftPersistence(noop)()
    assert.equal(input.for(actx), shell)
    append('then ')
    await pick(false, second)
    append('review $ag')
    assert.equal(shell.snapshot.occurrences[0].occurrenceId, id)
    assert.equal(shell.snapshot.draft, '$' + first + ' then $' + second + ' review $ag')
    assert.deepEqual(calls, [])
    await send()
    assert.deepEqual(calls, ['echo', 'save', '/' + first + ' then /' + second + ' review $ag'])
    assert.equal(shell.snapshot.draft, '')
  })

for (const keep of ['both', 'old', 'new']) {
  test('same name after refresh, keeping ' + keep, async () => {
    const { shell, pick, append, calls, send, invalidate } = fixture()
    await pick()
    const original = shell.snapshot.occurrences[0].occurrenceId
    append('first ')
    shell.addAttachments(['image'])
    invalidate()
    await send()
    assert.deepEqual(calls, [])
    append('and ')
    await pick()
    assert.equal(shell.projection.detectText, '\ufffc first and \ufffc ')
    assert.equal(shell.snapshot.occurrences[0].occurrenceId, original)
    const fresh = shell.snapshot.occurrences[1].occurrenceId
    assert.notEqual(fresh, original)
    if (keep !== 'both') {
      const start = keep === 'old' ? shell.projection.detectText.lastIndexOf('\ufffc') : 0
      assert.ok(shell.draftEditor.replaceText({ start, end: start + 2 }, ''))
      assert.equal(shell.snapshot.occurrences[0].occurrenceId, keep === 'old' ? original : fresh)
    }
    const before = shell.draftSnapshot
    await send()
    if (keep === 'new') {
      assert.deepEqual(calls, ['echo', 'save', 'first and /ag'])
      assert.equal(shell.snapshot.draft, '')
    } else {
      assert.deepEqual(calls, [])
      assert.deepEqual(shell.snapshot.attachmentIds, ['image'])
      assert.equal(shell.draftSnapshot, before)
      assert.match(shell.notices.getSnapshot().text, /Select the skill again/)
    }
  })
}

test('restoring an identical rich draft never recreates an insertion receipt', async () => {
  const { shell, pick, calls, send } = fixture()
  await pick()
  const before = shell.snapshot.occurrences[0].occurrenceId
  const saved = JSON.stringify(shell.draftSnapshot)
  assert.deepEqual(JSON.parse(saved), {
    text: '$ag ',
    references: [{ source: 'skill', label: '$ag', clipboardText: '$ag', ref: '/ag', offset: 0, length: 3 }]
  })
  shell.setDraft(JSON.parse(saved))
  assert.notEqual(shell.snapshot.occurrences[0].occurrenceId, before)
  assert.equal(JSON.stringify(shell.draftSnapshot), saved)
  await send()
  assert.deepEqual(calls, [])
  assert.equal(JSON.stringify(shell.draftSnapshot), saved)
})

test('adjoining text cannot change /ag into an /ag-auto gesture', async () => {
  const { shell, pick, calls, send } = fixture()
  await pick()
  assert.ok(shell.draftEditor.replaceText({ start: 1, end: 2 }, '-auto '))
  assert.equal(shell.snapshot.draft, '$ag-auto ')
  await send()
  assert.deepEqual(calls, [])
  assert.equal(shell.snapshot.occurrences.length, 1)
  assert.ok(shell.draftEditor.replaceText({ start: 1, end: 1 }, ' '))
  await send()
  assert.deepEqual(calls, ['echo', 'save', '/ag -auto'])
})

test('a slash miss cannot submit a replaced draft with identical bytes', async () => {
  const { shell, pick, append, calls, send } = fixture()
  append('/unknown ')
  await pick()
  const before = JSON.stringify(shell.draftSnapshot)
  await send(() => {
    assert.equal(shell.snapshot.phase, 'adjudicating')
    shell.setDraft(JSON.parse(before))
  })
  assert.deepEqual(calls, [])
  assert.equal(JSON.stringify(shell.draftSnapshot), before)
  assert.match(shell.notices.getSnapshot().text, /Select the skill again/)
})

for (const boundary of ['codec', 'paint', 'encode', 'hash', 'save', 'binding', 'retire', 'revision']) {
  test('invalidate while waiting for ' + boundary, async () => {
    const { shell, controller, ctx, pick, calls, send, invalidate, hooks, ledger } = fixture()
    await pick()
    shell.addAttachments(['image'])
    const before = JSON.stringify(shell.draftSnapshot)
    if (boundary === 'binding') {
      const binding = ctx.sessions.binding()
      hooks.save = () => {
        ctx.sessions.binding = () => ({ ...binding })
      }
    } else if (boundary === 'retire') hooks.save = () => controller.dispose()
    else if (boundary === 'revision') hooks.save = () => shell.setDraft(JSON.parse(before))
    else hooks[boundary] = invalidate
    await send(hooks.codec)
    assert.deepEqual(
      calls,
      boundary === 'codec'
        ? []
        : ['paint', 'encode', 'hash'].includes(boundary)
          ? ['echo', 'abandon']
          : ['echo', 'save', 'abandon']
    )
    assert.equal(JSON.stringify(shell.draftSnapshot), before)
    assert.deepEqual(shell.snapshot.attachmentIds, ['image'])
    assert.deepEqual(ledger.snapshot('A').records, [])
    assert.match(shell.notices.getSnapshot().text, /Select the skill again/)
  })
}

test('moving a reference to a different Lexical node cannot reuse its pick', async () => {
  const { shell, pick, calls, send } = fixture()
  await pick()
  const prior = shell.snapshot.occurrences[0]
  shell.setDraft('review ')
  assert.ok(shell.addReferences([prior]))
  assert.notEqual(shell.snapshot.occurrences[0].occurrenceId, prior.occurrenceId)
  await send()
  assert.deepEqual(calls, [])
  assert.equal(shell.snapshot.draft, 'review $ag ')
})

test('an old menu row still visible as the new lexicon arrives cannot select its replacement', async () => {
  const { shell, append, controller, invalidate, calls } = fixture()
  append('$ag')
  await flush()
  const row = () => controller.menu.getSnapshot().groups.find((g: Port) => g.source === 'skill').items[0]
  const original = row()
  assert.equal(original.name, 'ag')
  let tried = false
  const off = controller.lexicon.subscribe(() => {
    if (tried || !controller.lexicon.getSnapshot().get('$')?.includes('ag')) return
    tried = row() === original
    controller.pick('skill', 0)
  })
  invalidate()
  await flush()
  off()
  assert.ok(tried)
  assert.equal(shell.snapshot.draft, '$ag')
  assert.deepEqual(shell.snapshot.occurrences, [])
  assert.deepEqual(calls, [])
})

test('refusing an invalidated retry keeps the previous unconfirmed receipt', async () => {
  const { ledger, hooks, calls, pick, invalidate, send, shell } = fixture()
  await pick()
  const digest = createHash('sha256')
    .update(JSON.stringify(['queue', [{ type: 'text', text: '/ag' }]]))
    .digest('hex')
  ledger.settle('A', { requestId: 'prior', mode: 'queue', digest, deduped: true }, 'unknown')
  hooks.save = invalidate
  await send()
  assert.deepEqual(calls, ['echo', 'abandon', 'save'])
  assert.deepEqual(
    ledger.snapshot('A').records.map((r: Port) => r.requestId),
    ['prior']
  )
  assert.equal(shell.snapshot.draft, '$ag ')
})
