// The real bundled Lexical history, draft schema, InputHub, trigger and
// command clients. No DOM, Host, approval, download or prompt transport.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'

const ui = '../scripts/workbench-ui.mjs'
const overlays = '../scripts/ui-copy.mjs'
const approval = '../scripts/approval-ui.mjs'
const { commandClient, supportEntries } = await import(ui)
const { heldComposer } = await import(overlays)
const { permissionCommand } = await import(approval)
const native = '../src/native/admission.mjs'
const { admissionLedger } = await import(native)
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
const zod = createRequire(import.meta.url)(join(stock, 'zod'))
type Port = Record<string, any>
const noop = () => {}
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

function replace(s: string, from: string, to: string, count = 1) {
  assert.equal(s.split(from).length - 1, count, from)
  return s.split(from).join(to)
}
function stage(name: string) {
  const pkg = 'dsh-client-ui-' + name
  const [, hash, transform] =
    name === 'commands'
      ? [
          pkg,
          '9ec3e252edff9dd2555b740c69997752576389297683b40db33739f1e00c4e95',
          (s: string) => commandClient(permissionCommand(s, replace), replace)
        ]
      : supportEntries(replace).find(([id]: string[]) => id === pkg)
  const raw = readFileSync(join(stock, '@deepseek-ai', pkg, 'lib/client.js'), 'utf8')
  assert.equal(createHash('sha256').update(raw).digest('hex'), hash)
  const code = name === 'conversation' ? heldComposer(transform(raw)) : transform(raw)
  return new Function(
    'window',
    'globalThis',
    'localStorage',
    name === 'conversation'
      ? replace(code, 'return module.exports}', 'return {InputHub,undo:Qe$2,redo:Ze$2,root:nl}}')
      : code
  )
}
const clients = ['input-trigger', 'commands', 'conversation'].map(stage)
function store(value?: unknown) {
  const events = new EventEmitter()
  return {
    getSnapshot: () => value,
    set: (next: unknown) => {
      value = next
      events.emit('change')
    },
    subscribe: (fn: () => void) => {
      events.on('change', fn)
      return () => events.off('change', fn)
    }
  }
}
const compact = { name: 'compact', definitionId: '@deepseek-ai/dsh-command-compact' }
const download = { name: 'export', definitionId: '@deepseek-ai/dsh-session-log-export' }
type Row = { name: string; definitionId?: string; input?: { hint: string } }
function fixture(row: Row = compact, lang = 'en', saved?: unknown) {
  const events = new EventEmitter()
  const calls: string[] = []
  const edits = new Map()
  const translations: Port = {}
  let rows = [row]
  const on = (k: string, f: (...args: any[]) => void) => {
    events.on(k, f)
    return () => events.off(k, f)
  }
  const effect = (fn: () => void) => fn()
  const session = {
    sessionId: 'A',
    getSnapshot: () => ({ openState: 'open' }),
    subscribe: () => noop,
    projections: { faceOf: () => store() },
    eventSource: store({ entries: [] })
  }
  const actx: Port = {
    session,
    effect,
    inject: noop,
    get: (name: string) => ctx[name],
    on: (name: string, fn: Function) => {
      edits.set(name, fn)
      return noop
    },
    bail: (_: unknown, name: string, req: Port) => edits.get(name)(req)
  }
  const binding = { ctx: actx, session, sessionId: 'A', eventSource: session.eventSource }
  const ctx: Port = {
    effect,
    on,
    inject: noop,
    get: (name: string) => ctx[name],
    plugin: (Svc: new (c: Port) => Port) => new Svc(ctx),
    slots: { inject: noop },
    locale: {
      register: (id: string, dict: Port) => {
        translations[id] = dict
        return noop
      },
      bind: (id: string) => (key: string) => translations[id]?.[lang]?.[key] ?? key
    },
    events: { dispatch: () => [] },
    sessions: {
      list: store({ byId: { A: {} } }),
      subagentAddress: noop,
      retain: () => ({ release: noop }),
      binding: () => binding,
      scope: () => actx,
      sessionOf: () => session,
      using: (_id: string, _opts: unknown, fn: Function) => fn({ binding })
    },
    remote: {
      $on: on,
      commands: {
        list: async () => ({ ok: true, value: rows }),
        execute: async (id: string, line: string) => {
          calls.push(id + line)
          return { ok: true, value: { result: { kind: 'success' } } }
        }
      }
    }
  }
  const imports: Port = {
    '@deepseek-ai/cordis': {
      Service: class {
        ctx: Port
        constructor(context: Port, key: string) {
          this.ctx = context
          context[key] = this
        }
      }
    },
    '@deepseek-ai/dsh-client-store': { createSnapshotStore: store },
    react: { memo: (x: unknown) => x },
    zod
  }
  const ledger = admissionLedger()
  const scope = { __agAdmissions: ledger, document: { documentElement: { dataset: { agLocale: lang } } } }
  const storage = {
    getItem: (k: string) => (k === 'dsh.conversation.A' && saved ? JSON.stringify({ draft: saved }) : null),
    removeItem: noop
  }
  let runtime!: Port
  const loader = {
    load: ({ factory }: Port) => {
      const client = factory((key: string) => imports[key] ?? {})
      if (client.InputHub) runtime = client
      else client.apply(ctx)
    }
  }
  const window = Object.assign(new EventTarget(), { __ModuleLoader__: loader })
  for (const load of clients) load(window, scope, storage)
  const input = new runtime.InputHub(ctx, (key: string) => key)
  ctx.conversation = { input, blocks: { storeFor: () => store() }, fileUploads: store({}) }
  const shell = input.for(actx)
  shell.deps.defaultSink = async (text: string) => {
    calls.push('prompt ' + text)
    return { kind: 'success' }
  }
  const controller = ctx.inputTriggers.sessionOf(actx)
  const pick = async () => {
    shell.paste('/' + row.name)
    await settle()
    const menu = controller.menu.getSnapshot()
    assert.equal(menu.groups.find((g: Port) => g.source === 'command').items[0].name, row.name)
    controller.pick('command', 0)
    await settle()
    assert.equal(shell.snapshot.draft, '/' + row.name + ' ')
    assert.equal(shell.snapshot.phase, 'plain')
    assert.deepEqual(calls, [])
  }
  const refresh = (next: Row[]) => {
    rows = next
    events.emit('commands/change')
  }
  const send = async (during = noop) => {
    shell.submit('queue', 'enter')
    during()
    await settle()
  }
  const blocked = async (during = noop) => {
    const before = shell.draftSnapshot
    const ids = shell.snapshot.attachmentIds
    await send(during)
    assert.deepEqual(calls, [])
    assert.equal(shell.snapshot.phase, 'plain')
    assert.deepEqual(shell.draftSnapshot, before)
    assert.deepEqual(shell.snapshot.attachmentIds, ids)
    assert.match(shell.notices.getSnapshot()?.text, lang === 'zh' ? /重新选择命令/ : /select it again/)
  }
  return { calls, ctx, events, shell, binding, runtime, controller, pick, refresh, send, blocked, ledger }
}

test('F9 review keeps a selected command bare and requires a separate send', async () => {
  const f = fixture()
  f.ledger.bindEditor('A', f.shell.state, () => true)
  f.ledger.restore([
    [
      'A',
      [
        {
          requestId: 'prior',
          digest: 'synthetic',
          mode: 'queue',
          deduped: true,
          released: false,
          checked: true
        }
      ]
    ]
  ])
  await f.pick()
  await f.send()
  assert.deepEqual(f.calls, [])
  assert.equal(f.shell.snapshot.draft, '/compact ')
  assert.equal(f.shell.snapshot.phase, 'plain')
  assert.equal(f.ledger.snapshot('A').review?.kind, 'command')
  assert.equal(f.ledger.reviewMatches('A', f.shell), true)
  f.ledger.release('A')
  await settle()
  assert.deepEqual(f.calls, [])
  await f.send()
  assert.deepEqual(f.calls, ['A/compact'])
})

for (const lang of ['en', 'zh'])
  for (const row of [compact, download]) {
    test(lang + ' /' + row.name + ' survives a refresh only with the same DSH definition', async () => {
      for (const next of [
        [],
        [{ ...row, definitionId: 'other' }],
        [{ ...row, input: { hint: 'different' } }],
        [{ ...row }]
      ]) {
        const f = fixture(row, lang)
        await f.pick()
        f.refresh(next)
        await settle()
        if (next[0]?.definitionId !== row.definitionId || 'input' in next[0]) {
          await f.blocked()
          f.shell.setDraft('')
          f.refresh([row])
          await f.pick()
        }
        await f.send()
        assert.deepEqual(f.calls, ['A/' + row.name])
        assert.equal(f.shell.snapshot.draft, '')
      }
    })
  }

test('scope, controller, source and action owners are checked again after Enter', async () => {
  for (const change of [
    (f: Port) => f.events.emit('connection/reset'),
    (f: Port) => {
      f.ctx.connection = { generation: store({ id: 2 }) }
    },
    (f: Port) => f.events.emit('agent-preset/selected', 'A'),
    (f: Port) => {
      f.ctx.sessions.binding = () => ({ ...f.binding })
    },
    (f: Port) => {
      f.ctx.sessions.scope = () => ({})
    },
    (f: Port) => {
      f.ctx.inputTriggers = undefined
    },
    (f: Port) => {
      f.controller.dispose()
    },
    (f: Port) => {
      f.ctx.inputTriggers.live.sources.length = 0
    },
    (f: Port) => {
      const sources = f.ctx.inputTriggers.live.sources
      sources[0] = { ...sources[0] }
    },
    (f: Port) => {
      f.ctx.commandUi = undefined
    },
    (f: Port) =>
      f.ctx.commandUi.decorate({
        name: 'compact',
        available: () => true,
        ui: { kind: 'action', run: () => f.calls.push('action') }
      }),
    (f: Port) =>
      f.ctx.commandUi.register({
        name: 'compact',
        available: () => {
          f.refresh([compact])
          return false
        }
      })
  ]) {
    for (const during of [false, true]) {
      const f = fixture()
      await f.pick()
      if (!during) {
        change(f)
        await settle()
      }
      await f.blocked(() => {
        if (during) change(f)
      })
    }
  }
})

test('a pending list or admission observer cannot redirect a selected command', async () => {
  const f = fixture()
  await f.pick()
  let resolve!: (result: unknown) => void
  f.ctx.remote.commands.list = () =>
    new Promise(done => {
      resolve = done
    })
  f.refresh([])
  await f.blocked(() => resolve({ ok: true, value: [{ ...compact, definitionId: 'other' }] }))
  const g = fixture()
  await g.pick()
  const plan = g.ledger.plan
  g.ledger.plan = (...args: unknown[]) => {
    const result = plan.apply(g.ledger, args)
    g.refresh([])
    return result
  }
  await g.blocked()
})

test('a rejected menu edit never binds a later draft with identical text', async () => {
  const f = fixture()
  f.shell.paste('/compact')
  await settle()
  const before = f.shell.snapshot.draftRev
  f.shell.setDraft('/compact ')
  assert.equal(
    f.shell.insertText('/compact ', { start: 0, end: 8, draftRev: before, agBare: { token: '/compact' } }),
    false
  )
  f.refresh([])
  await f.send()
  assert.deepEqual(f.calls, ['prompt /compact'])
})

test('an edit while the list is pending preserves the newer draft', async () => {
  const f = fixture()
  await f.pick()
  let resolve!: (result: unknown) => void
  f.ctx.remote.commands.list = () =>
    new Promise(done => {
      resolve = done
    })
  f.refresh([])
  await f.send(() => {
    f.shell.setDraft('new draft')
    resolve({ ok: true, value: [compact] })
  })
  assert.deepEqual(f.calls, [])
  assert.equal(f.shell.snapshot.draft, 'new draft')
})

test('a late export receipt cannot use a replacement binding for its download', async () => {
  const f = fixture(download)
  await f.pick()
  const downloads: string[] = []
  f.ctx.events.dispatch = () => [(id: string) => downloads.push(id)]
  let finish!: (result: unknown) => void
  f.ctx.remote.commands.execute = () =>
    new Promise(resolve => {
      finish = resolve
    })
  f.shell.submit()
  await settle()
  f.ctx.sessions.binding = () => ({ ...f.binding })
  finish({ ok: true, value: { result: { kind: 'success' } } })
  await settle()
  assert.deepEqual(downloads, [])
  assert.equal(f.shell.snapshot.draft, '/export ')
})

test('changing the separator cannot claim a replacement input or send the picked text as a prompt', async () => {
  const f = fixture()
  await f.pick()
  f.refresh([{ ...compact, definitionId: 'replacement', input: { hint: 'different' } }])
  f.shell.setDraft('/compact')
  await settle()
  assert.equal(f.shell.space(), false)
  f.shell.paste(' ')
  await f.blocked()
})

test('an undo restores its own selection, deleting and retyping makes a new draft', async () => {
  const f = fixture()
  await f.pick()
  const original = f.shell.draftSnapshot
  f.shell.editor.update(
    () => {
      f.runtime.root().selectStart().insertText('mention ')
    },
    { discrete: true, tag: 'history-push' }
  )
  assert.equal(f.shell.snapshot.draft, 'mention /compact ')
  f.refresh([])
  await settle()
  f.shell.editor.dispatchCommand(f.runtime.undo)
  await settle()
  assert.deepEqual(f.shell.draftSnapshot, original)
  await f.blocked()
  f.shell.editor.dispatchCommand(f.runtime.redo)
  await settle()
  await f.send()
  assert.deepEqual(f.calls, ['prompt mention /compact'])
  const g = fixture()
  await g.pick()
  g.shell.setDraft('')
  g.shell.paste('/compact ')
  g.refresh([{ ...compact, definitionId: 'other' }])
  await g.send()
  assert.deepEqual(g.calls, ['A/compact'])
})

test('resident rebind keeps the choice, storage and same-shell JSON import require reselection', async () => {
  const f = fixture(download)
  let saved!: Port
  const off = f.shell.bindDraftPersistence((d: Port) => {
    saved = JSON.parse(JSON.stringify(d))
  })
  await f.pick()
  off()
  assert.deepEqual(saved, { text: '/export ', references: [], agBare: '/export' })
  const g = fixture(download, 'zh', saved)
  await g.blocked()
  g.shell.setDraft('')
  await g.pick()
  g.shell.setDraft(saved)
  await g.blocked()
  f.shell.bindDraftPersistence(noop)
  await f.send()
  assert.deepEqual(f.calls, ['A/export'])
})

for (const [lang, row] of [
  ['en', compact],
  ['zh', download]
] as const)
  test(lang + ' a picked slash survives a temporary prefix and cannot change owner', async () => {
    for (const reload of ['never', 'inside', 'leading']) {
      let f = fixture(row, lang)
      await f.pick()
      const text = f.shell.snapshot.draft
      f.shell.editor.update(() => f.runtime.root().selectStart(), { discrete: true })
      f.shell.paste('see ')
      assert.equal(f.shell.snapshot.draft, 'see ' + text)
      assert.deepEqual(f.shell.draftSnapshot.agBareInline, [4])
      if (reload === 'inside') f = fixture(row, lang, JSON.parse(JSON.stringify(f.shell.draftSnapshot)))
      assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: 4 }, ''))
      assert.equal(f.shell.snapshot.draft, text)
      if (reload === 'leading') f = fixture(row, lang, JSON.parse(JSON.stringify(f.shell.draftSnapshot)))
      f.refresh(row === compact ? [] : [{ ...row, definitionId: 'new' }])
      await settle()
      await f.blocked()
      f.shell.addAttachments(['image'])
      await f.blocked()
      assert.deepEqual(f.shell.snapshot.attachmentIds, ['image'])
      assert.equal(f.ledger.pending('A'), false)
    }
  })

test('rewriting around the same slash cannot manufacture a pick, undo restores its own live check', async () => {
  const f = fixture()
  await f.pick()
  const selected = f.shell.snapshot.draft
  const edit = (start: number, end: number, text: string) =>
    assert.ok(f.shell.draftEditor.insertAsyncText({ start, end }, text))
  edit(1, 8, 'other')
  edit(1, 6, 'compact')
  assert.equal(f.shell.snapshot.draft, selected)
  await f.blocked()
  for (let i = 0; i < 2; i++) {
    f.shell.editor.dispatchCommand(f.runtime.undo)
    await settle()
  }
  assert.equal(f.shell.snapshot.draft, selected)
  await f.send()
  assert.deepEqual(f.calls, ['A/compact'])
})

test('whole writes and duplicate spellings keep the old refusal local to the surviving slash', async () => {
  const f = fixture()
  await f.pick()
  f.shell.setDraft('see /compact')
  f.shell.setDraft('/compact ')
  await f.blocked()
  assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: 0 }, '/compact '))
  assert.deepEqual(f.shell.draftSnapshot.agBareInline, [9])
  assert.ok(f.shell.draftEditor.replaceText({ start: 9, end: 18 }, ''))
  await f.send()
  assert.deepEqual(f.calls, ['A/compact'])
})

test('a new menu choice after removing the protected slash can submit again', async () => {
  const f = fixture(download)
  await f.pick()
  assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: 0 }, 'see '))
  assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: 4 }, ''))
  await f.blocked()
  assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: 8 }, ''))
  await f.pick()
  await f.send()
  assert.deepEqual(f.calls, ['A/export'])
})

test('a bare extension without an ID requires its original row and rejects attachments', async () => {
  const row = { name: 'extra' }
  const f = fixture(row)
  await f.pick()
  f.shell.addAttachments(['image'])
  await f.send()
  assert.deepEqual(f.shell.snapshot.attachmentIds, ['image'])
  assert.equal(f.shell.snapshot.draft, '/extra ')
  assert.deepEqual(f.calls, [])
  f.shell.removeAttachment('image')
  f.refresh([{ ...row }])
  await f.blocked()
  f.shell.setDraft('')
  await f.pick()
  await f.send()
  assert.deepEqual(f.calls, ['A/extra'])
})

test('an unavailable command catalog retains both the selection and image', async () => {
  const f = fixture(download, 'zh')
  await f.pick()
  f.ctx.remote.commands.list = async () => ({ ok: false, error: { code: 'offline', message: 'unavailable' } })
  f.refresh([])
  await f.blocked()
  f.shell.addAttachments(['image'])
  await f.send()
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.shell.snapshot.attachmentIds, ['image'])
  assert.equal(f.shell.snapshot.draft, '/export ')
})

const goal = { name: 'goal', definitionId: '@deepseek-ai/dsh-command-goal', input: { hint: 'task' } }
type EditorFixture = ReturnType<typeof fixture>
async function recall(f: EditorFixture, ...texts: string[]) {
  f.binding.eventSource.set({
    entries: texts.map((text, seq) => ({
      type: 'event',
      event: {
        type: 'user/message',
        seq,
        data: { source: { kind: 'user' }, content: [{ type: 'text', text }] }
      }
    }))
  })
  assert.ok(f.shell.recallHistory('older'))
  await settle()
  assert.equal(f.shell.snapshot.draft, texts.at(-1))
  assert.deepEqual(f.calls, [])
}

function savedDraft(f: EditorFixture) {
  let saved!: Port
  const off = f.shell.bindDraftPersistence((draft: Port) => {
    saved = JSON.parse(JSON.stringify(draft))
  })
  f.shell.persistCurrentDraft()
  off()
  return saved
}

async function retained(f: EditorFixture, guidance: RegExp) {
  const before = savedDraft(f)
  const ids = f.shell.snapshot.attachmentIds
  assert.equal(f.shell.snapshot.phase, 'plain')
  await f.send()
  assert.deepEqual(f.calls, [])
  assert.deepEqual(savedDraft(f), before)
  assert.deepEqual(f.shell.snapshot.attachmentIds, ids)
  assert.equal(f.shell.snapshot.phase, 'plain')
  assert.match(f.shell.notices.getSnapshot().text, guidance)
}

async function pickGoal(f: EditorFixture) {
  f.shell.paste('/goal')
  await settle()
  f.controller.pick('command', 0)
  await settle()
  assert.equal(f.shell.snapshot.phase, 'claimed')
  f.shell.paste('review')
}

for (const [lang, token, guidance] of [
  ['en', '/goal', /Select the command again/],
  ['zh', '/目标', /重新选择命令/]
] as const) {
  test(lang + ' first write and redo record the displaced slash', async () => {
    const f = fixture(goal, lang)
    await pickGoal(f)
    const original = savedDraft(f)
    const writes: Port[] = []
    f.shell.bindDraftPersistence((draft: Port) => writes.push(draft))
    f.shell.editor.update(() => f.runtime.root().selectStart(), { discrete: true })
    assert.equal(f.shell.space(), false)
    f.shell.paste(' ')
    const released = { text: ' ' + token + ' review', references: [], agRecovered: [1] }
    assert.deepEqual(writes, [released])
    f.shell.editor.dispatchCommand(f.runtime.undo)
    await settle()
    assert.equal(f.shell.snapshot.phase, 'claimed')
    f.shell.editor.dispatchCommand(f.runtime.redo)
    await settle()
    assert.deepEqual(writes, [released, original, released])
    f.refresh([{ ...goal, definitionId: 'other' }])
    await settle()
    await retained(f, guidance)
    const g = fixture(goal, lang, savedDraft(f))
    g.refresh([])
    await settle()
    await retained(g, guidance)
  })

  test(lang + ' a temporary prefix protects only the displaced slash until a new pick', async () => {
    const f = fixture(goal, lang)
    await pickGoal(f)
    const prefix = '🗒 ' + token + ' '
    f.shell.editor.update(() => f.runtime.root().selectStart(), { discrete: true })
    f.shell.paste(prefix)
    const saved = savedDraft(f)
    assert.deepEqual(saved.agRecovered, [prefix.length])
    await f.send()
    assert.deepEqual(f.calls, ['prompt ' + prefix + token + ' review'])
    const g = fixture(goal, lang, saved)
    const replace = (start: number, end: number, text = '') =>
      assert.ok(g.shell.draftEditor.replaceText({ start, end }, text))
    replace(0, prefix.length)
    replace(1, token.length, 'ag')
    replace(3, g.shell.snapshot.draft.length, ' changed')
    assert.deepEqual(savedDraft(g), { text: '/ag changed', references: [], agRecovered: [0] })
    g.shell.addAttachments(['keep'])
    await retained(g, guidance)
    g.shell.removeAttachment('keep')
    replace(0, g.shell.snapshot.draft.length)
    await pickGoal(g)
    await g.send()
    assert.deepEqual(g.calls, ['A/goal review'])
  })

  test(lang + ' whole writes retain a possible chip, explicit range replacement removes it', async () => {
    const f = fixture(goal, lang)
    await pickGoal(f)
    f.shell.setDraft('Read ' + f.shell.snapshot.draft)
    assert.deepEqual(savedDraft(f).agRecovered, [5])
    f.shell.setDraft(token + ' review')
    await retained(f, guidance)
    const g = fixture(goal, lang)
    await pickGoal(g)
    g.shell.setDraft({ text: token + ' ' + token + ' edited', references: [] })
    assert.ok(g.shell.draftEditor.replaceText({ start: 0, end: token.length + 1 }, ''))
    await retained(g, guidance)
    const h = fixture(goal, lang)
    await pickGoal(h)
    const end = h.shell.projection.detectText.length
    assert.ok(h.shell.draftEditor.replaceText({ start: 0, end }, token + ' review'))
    assert.equal(savedDraft(h).agRecovered, undefined)
    await h.send()
    assert.deepEqual(h.calls, ['A/goal review'])
  })

  test(lang + ' prompt history protects the slash through edits, reload, undo and redo', async () => {
    const f = fixture(goal, lang)
    await recall(f, 'Read ' + token + ' review')
    assert.ok(f.shell.draftEditor.replaceText({ start: 4, end: 5 }, ''))
    const g = fixture(goal, lang, savedDraft(f))
    assert.ok(g.shell.draftEditor.replaceText({ start: 0, end: 4 }, ''))
    assert.ok(g.shell.draftEditor.replaceText({ start: token.length, end: token.length + 7 }, ''))
    await settle()
    assert.equal(g.controller.menu.getSnapshot().open, false)
    assert.equal(g.shell.space(), false)
    await retained(g, guidance)
    g.shell.editor.dispatchCommand(g.runtime.undo)
    await settle()
    assert.equal(g.shell.snapshot.draft, token + ' review')
    await retained(g, guidance)
    g.shell.editor.dispatchCommand(g.runtime.redo)
    await settle()
    assert.equal(g.shell.snapshot.draft, token)
    await retained(g, guidance)
    assert.ok(g.shell.draftEditor.replaceText({ start: 0, end: token.length }, ''))
    g.shell.paste('/goal review')
    await g.send()
    assert.deepEqual(g.calls, ['A/goal review'])
  })

  test(lang + ' redo of history recall never publishes the line without its refusal', async () => {
    const f = fixture(goal, lang)
    const writes: Port[] = []
    f.shell.bindDraftPersistence((draft: Port) => writes.push(draft))
    const text = token + ' review'
    await recall(f, text)
    f.shell.editor.dispatchCommand(f.runtime.undo)
    await settle()
    assert.equal(f.shell.snapshot.draft, '')
    f.shell.editor.dispatchCommand(f.runtime.redo)
    await settle()
    assert.deepEqual(
      writes.map(d => [d.text, d.agRecovered]),
      [
        [text, [0]],
        ['', undefined],
        [text, [0]]
      ]
    )
    await retained(f, guidance)
  })

  test(lang + ' only the current built-in receives an exact recovered goal read', async () => {
    const f = fixture(goal, lang)
    await recall(f, token + ' status')
    await f.send()
    assert.deepEqual(f.calls, ['A/goal'])
    for (const suffix of [' status', ' stop', ' status now']) {
      const g = fixture(goal, lang, { text: token + suffix, command: { token: token + ' ' }, references: [] })
      g.refresh([{ ...goal, definitionId: 'other' }])
      await settle()
      await retained(
        g,
        suffix === ' stop' ? /goal pause/ : suffix === ' status' ? /status|查询目标/ : guidance
      )
    }
  })

  test(lang + ' live command survives remount, no saved spelling can select an owner', async () => {
    const f = fixture(goal, lang)
    f.shell.paste('/goal')
    await settle()
    f.controller.pick('command', 0)
    await settle()
    assert.equal(f.shell.snapshot.phase, 'claimed')
    f.shell.paste('review')
    const saved = savedDraft(f)
    assert.deepEqual(saved.command, { token: token + ' ' })
    f.shell.bindDraftPersistence(noop)
    assert.deepEqual(f.calls, [])
    await f.send()
    assert.deepEqual(f.calls, ['A/goal review'])
    for (const rows of [[], [download, goal], [{ ...goal, definitionId: 'other' }]]) {
      const g = fixture(goal, lang, saved)
      g.refresh(rows)
      await settle()
      g.shell.addAttachments(['keep'])
      await retained(g, guidance)
      assert.ok(g.shell.draftEditor.replaceText({ start: 1, end: saved.command.token.length - 1 }, 'ag'))
      await retained(g, guidance)
    }
    const h = fixture(goal, lang, saved)
    h.shell.setDraft('')
    h.shell.paste('/goal')
    await settle()
    h.controller.pick('command', 0)
    await settle()
    assert.deepEqual(h.calls, [])
    h.shell.paste('new')
    await h.send()
    assert.deepEqual(h.calls, ['A/goal new'])
  })
}

test('history keeps inline words literal, and navigation cannot mark unrelated drafts', async () => {
  const f = fixture(download)
  await recall(f, 'older text', 'read /export')
  assert.equal(f.controller.menu.getSnapshot().open, false)
  await f.send()
  assert.deepEqual(f.calls, ['prompt read /export'])
  const g = fixture(download)
  await recall(g, '/usr/bin/tool', '/export')
  assert.ok(g.shell.recallHistory('older'))
  await settle()
  assert.deepEqual(savedDraft(g), { text: '/usr/bin/tool', references: [] })
  assert.ok(g.shell.recallHistory('newer'))
  await settle()
  await retained(g, /Select the command again/)
  assert.ok(g.shell.recallHistory('newer'))
  await settle()
  assert.deepEqual(savedDraft(g), { text: '', references: [] })
  g.shell.paste('/export')
  await g.send()
  assert.deepEqual(g.calls, ['A/export'])
})

// Exercise the real menu span, draft history and popup. Only the preset
// rows, RPC and projection are doubles (the native risk UI has its own suite).
async function permissionPicker(lang: string, tail: string, restore = false) {
  const word = lang === 'zh' ? '/权限' : '/permission'
  const row = {
    name: 'permission',
    definitionId: '@deepseek-ai/dsh-permission-presets',
    input: { hint: '<preset>' }
  }
  const text = word + tail
  const saved = restore ? { text, references: [], command: { token: word + ' ' } } : undefined
  const f = fixture(row, lang, saved)
  const face = store({ currentValue: 'workspace-write' })
  f.binding.session.projections.faceOf = (key?: string) => (key === 'permissions' ? face : store())
  f.ctx.commandUi.decorate({
    name: 'permission',
    available: () => true,
    ui: {
      kind: 'popupSelect',
      agPermissionEpoch: () => 1,
      options: async () =>
        ['workspace-write', 'read-only', 'always-ask'].map(id => ({
          id,
          label: id,
          active: id === 'workspace-write'
        }))
    }
  })
  const popup = f.ctx.commandUi.popupFor(f.binding.ctx)
  const state = () => popup.state.getSnapshot()
  const project = (currentValue: string) => face.set({ currentValue })
  f.ctx.remote.commands.execute = async (id: string, line: string, attachments: unknown[]) => {
    assert.equal(id, 'A')
    assert.deepEqual(attachments, [])
    f.calls.push(line)
    return { ok: true, value: { commandId: 'c1', result: { kind: 'success' } } }
  }
  if (restore) {
    await retained(f, lang === 'zh' ? /重新选择命令/ : /Select the command again/)
    assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: word.length }, ''))
  } else f.shell.setDraft(tail)
  f.shell.editor.update(() => f.runtime.root().selectStart(), { discrete: true })
  f.shell.paste(word)
  await settle()
  f.controller.pick('command', 0)
  await settle()
  assert.equal(state().status, 'ready')
  assert.equal(f.shell.snapshot.draft, text)
  assert.deepEqual(f.calls, [])
  return { ...f, text, popup, state, project }
}

for (const lang of ['en', 'zh']) {
  test(
    lang + ' reselecting permission highlights the sole preset and consumes it only after confirmation',
    async () => {
      for (const restore of [false, true]) {
        for (const target of ['read-only', 'always-ask']) {
          const f = await permissionPicker(lang, ' read-only', restore)
          assert.equal(f.state().options[f.state().active].id, 'read-only')
          assert.equal(f.state().options.find((row: Port) => row.active).id, 'workspace-write')
          if (target === 'always-ask') f.popup.move(1)
          const pending = f.popup.select(f.state().active)
          await settle()
          assert.equal(f.shell.snapshot.draft, f.text)
          assert.deepEqual(f.calls, ['/permission ' + target])
          f.project(target)
          await pending
          assert.equal(f.state().open, false)
          assert.equal(f.shell.snapshot.draft, '')
          await f.send()
          assert.deepEqual(f.calls, ['/permission ' + target])
          f.shell.editor.dispatchCommand(f.runtime.undo)
          await settle()
          assert.equal(f.shell.snapshot.draft, f.text)
        }
      }
    }
  )
}

test('permission does not expand the menu span over arbitrary text or across paragraphs', async () => {
  for (const tail of [' unknown', ' read-onlyx', ' read-only notes', '\nread-only', ' read-only\n']) {
    const f = await permissionPicker('en', tail)
    assert.equal(f.state().active, 0)
    await f.popup.select(0)
    assert.deepEqual(f.calls, ['/permission workspace-write'])
    assert.equal(f.shell.snapshot.draft, tail)
  }
})

test('permission never consumes a cancelled, edited, undone or reattached draft on late success', async () => {
  for (const change of ['close', 'edit', 'undo', 'attachment']) {
    const f = await permissionPicker('zh', ' read-only', true)
    const pending = f.popup.select(f.state().active)
    await settle()
    if (change === 'close') f.popup.dismiss()
    if (change === 'attachment') {
      f.shell.addAttachments(['image'])
      f.shell.removeAttachment('image')
    }
    if (change === 'edit' || change === 'undo') {
      f.shell.paste(' edit')
      await settle()
      if (change === 'undo') f.shell.editor.dispatchCommand(f.runtime.undo)
      await settle()
    }
    const draft = savedDraft(f)
    if (change === 'undo') assert.equal(draft.text, f.text)
    f.project('read-only')
    await pending
    assert.deepEqual(savedDraft(f), draft)
    assert.deepEqual(f.calls, ['/permission read-only'])
    assert.equal(f.state().open, false)
  }
})

// Use DSH's registry, popup controller and token consumption with two inert options.
function modelFixture(lang = 'en') {
  const f = fixture(compact, lang)
  const popup = f.ctx.commandUi.popupFor(f.binding.ctx)
  const state = () => popup.state.getSnapshot()
  const loads: AbortSignal[] = []
  const unregister = f.ctx.commandUi.register({
    name: 'model',
    available: () => true,
    ui: {
      kind: 'popupSelect',
      options: async (_: unknown, signal: AbortSignal) => {
        loads.push(signal)
        return [
          { id: 'new', label: 'New' },
          { id: 'current', label: 'Current', active: true }
        ]
      },
      onSelect: async (row: Port) => f.calls.push('select ' + row.id)
    }
  })
  return { ...f, popup, state, loads, unregister }
}

test('/model keeps a single native picker through Send, trailing space and dismissed completion', async () => {
  for (const via of ['click', 'space', 'escape', 'highlight']) {
    const f = modelFixture()
    const draft = via === 'space' ? '/model ' : '/model'
    f.shell.paste(draft)
    await settle()
    if (via === 'escape') assert.equal(f.shell.arbitrate('escape', false), 'consumed')
    if (via === 'click') f.shell.submit('queue', 'click')
    else if (via === 'highlight') assert.equal(f.shell.arbitrate('enter', false), 'pick-highlighted')
    else {
      assert.equal(f.shell.arbitrate('enter', false), 'pass')
      await f.send()
    }
    await settle()
    assert.equal(f.loads.length, 1)
    assert.equal(f.loads[0].aborted, false)
    assert.equal(f.state().command, 'model')
    assert.equal(f.state().status, 'ready')
    assert.equal(f.state().active, 1)
    assert.equal(f.shell.snapshot.draft, draft)
    assert.deepEqual(f.calls, [])
    await Promise.all([f.popup.select(0), f.popup.select(0)])
    assert.deepEqual(f.calls, ['select new'])
    assert.equal(f.state().open, false)
    assert.equal(f.shell.snapshot.draft, '')
  }
})

test('/model respects cancellation during loading, then requires a fresh submit', async () => {
  const f = modelFixture()
  f.shell.paste('/model')
  await settle()
  await f.send(() => {
    assert.equal(f.state().open, true)
    assert.equal(f.state().status, 'pending')
    f.shell.dismissPopup()
  })
  assert.equal(f.state().open, false)
  assert.equal(f.loads[0].aborted, true)
  assert.deepEqual(f.calls, [])
  assert.equal(f.shell.snapshot.draft, '/model')
  await f.send()
  assert.equal(f.loads.length, 2)
  assert.equal(f.state().status, 'ready')
  f.events.emit('connection/reset')
  assert.equal(f.state().open, false)
  assert.deepEqual(f.calls, [])
})

test('/model cannot turn a missing picker, history or a held slash into a send', async () => {
  for (const mode of ['absent', 'unregistered', 'history', 'held', 'attachment']) {
    const f = modelFixture('zh')
    if (mode === 'history') await recall(f, '/model')
    else if (mode === 'held') f.shell.setDraft({ text: '/model', references: [], agHeldInline: [0] })
    else f.shell.paste('/model')
    await settle()
    if (mode === 'absent') f.ctx.inputTriggers = undefined
    if (mode === 'unregistered') f.unregister()
    if (mode === 'attachment') f.shell.addAttachments(['image'])
    await f.send()
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.loads, [])
    assert.equal(f.shell.snapshot.draft, '/model')
    assert.ok(f.shell.notices.getSnapshot()?.text)
    if (mode === 'attachment') assert.deepEqual(f.shell.snapshot.attachmentIds, ['image'])
  }
})
