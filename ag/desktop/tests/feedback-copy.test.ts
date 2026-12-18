// Staged DSH factories with in-memory stores, JSX and recording RPC ports.
// No renderer, live session, persistence, transport or exporter.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { Script } from 'node:vm'

const workbench = '../scripts/workbench-ui.mjs'
const approvals = '../scripts/approval-ui.mjs'
const { commandClient } = await import(workbench)
const { permissionCommand } = await import(approvals)
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
const noop = () => {}
type Port = Record<string, any>
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const copy = readFileSync(new URL('../scripts/ui-copy.mjs', import.meta.url), 'utf8')
// Use the shipping locale guard and receipt renderers. Unrelated clients aren't loaded.
const guard = copy.match(/function replace\([\s\S]+?\n\}/)?.[0]
assert.ok(guard)
const table = copy.slice(copy.indexOf('const receipts = ['), copy.indexOf('export function uiCopy('))
const receipts: [string, string, (s: string) => string][] = new Script(
  guard + '\n' + table + ';receipts'
).runInNewContext({
  assert,
  commandClient,
  permissionCommand,
  chatClient: noop,
  webSettings: noop,
  supportEntries: () => []
})

function client(name: string) {
  const id = 'dsh-client-ui-' + name
  const receipt = receipts.find(([pkg]) => pkg === id)
  assert.ok(receipt)
  const [, pin, render] = receipt
  const source = readFileSync(join(stock, '@deepseek-ai', id, 'lib/client.js'), 'utf8')
  assert.equal(sha(source), pin)
  const staged = render(source)
  return { source, staged, render, script: new Script(staged, { filename: id }) }
}
const feedback = client('message-feedback')
const commands = client('commands')
const labels = {
  en: {
    token: 'feedback',
    oldHint: 'Add details to help us improve. Your submission will include the current conversation log.',
    hint: 'Feedback goes in the session log. Submitting won’t upload the log. A manual export may include this and earlier feedback.',
    oldMenu: 'Record feedback about this session',
    menu: 'Add feedback to the session log'
  },
  zh: {
    token: '反馈',
    oldHint: '填写详情以帮助我们改进体验，提交内容会包括当前对话的日志',
    hint: '反馈记入会话日志。提交时不会上传日志。手动导出的日志可能包含本次和之前的反馈。',
    oldMenu: '发送关于当前会话的反馈',
    menu: '在会话日志中记录反馈'
  }
}

test('only the two dialog hints change and both clients reject missing or repeated labels', () => {
  let restored = feedback.staged
  for (const { oldHint, hint, oldMenu, menu } of Object.values(labels)) {
    for (const [bundle, field, before, after] of [
      [feedback, 'dialog.hint', oldHint, hint],
      [commands, 'description.feedback', oldMenu, menu]
    ] as const) {
      const original = '"' + field + '":`' + before + '`'
      const updated = '"' + field + '":`' + after + '`'
      assert.equal(bundle.staged.split(updated).length, 2)
      assert.ok(!bundle.staged.includes(original))
      assert.throws(() => bundle.render(bundle.source.replace(original, '')), /Check native client label/)
      assert.throws(() => bundle.render(bundle.source + original), /Check native client label/)
    }
    restored = restored.replace(hint, oldHint)
  }
  assert.equal(sha(restored), sha(feedback.source))
})

function fixture(lang: keyof typeof labels) {
  const calls: unknown[] = []
  const views: Port = {}
  const translations: Port = {}
  const ok = (value: unknown) => ({ ok: true, value })
  const session = { sessionId: 'A', getSnapshot: () => ({ openState: 'open' }) }
  const scope = { bail: noop }
  const descriptor = {
    name: 'feedback',
    definitionId: '@deepseek-ai/dsh-command-feedback',
    input: { hint: '<text>' }
  }
  const ctx: Port = {
    get: (key: string) => ctx[key],
    plugin: (Service: new (c: Port) => Port) => new Service(ctx),
    effect: (fn: Function) => fn(),
    inject: (_: unknown, fn: Function) => fn(ctx),
    provide: noop,
    on: noop,
    events: { dispatch: () => [] },
    inputTriggers: { registerSource: (api: Port) => (ctx.slash = api) },
    sessions: {
      subagentAddress: noop,
      binding: () => ({ session }),
      scope: () => scope,
      using: (_: string, _opts: unknown, run: Function) => run({ binding: { session } })
    },
    locale: {
      register: (id: string, dict: Port) => (translations[id] = dict),
      bind: (id: string) => (key: string) => translations[id][lang][key]
    },
    slots: {
      inject: (_: string, run: Function) => run(),
      register: (spec: Port, view: Function) => {
        if (spec.locale === 'feedback') views[spec.id] = { ...spec.inject('A'), view }
      }
    },
    remote: {
      $on: noop,
      commands: {
        list: async () => ok([descriptor]),
        execute: async (...args: unknown[]) => {
          calls.push(args)
          return ok({ result: { kind: 'success' } })
        }
      },
      sessionFeedback: {
        record: async (entry: Port) => {
          calls.push(entry)
          return ok(ok({ recorded: true }))
        }
      },
      messageFeedback: {
        list: async () => ok(ok({ items: [] })),
        put: async (entry: Port) => {
          calls.push(entry)
          return ok(ok({ ...entry, version: 1 }))
        }
      }
    }
  }
  const element = (type: unknown, props: Port) => ({ type, props })
  const modules: Port = {
    '@deepseek-ai/cordis': {
      Service: class {
        ctx: Port
        constructor(context: Port, key: string) {
          this.ctx = context
          context[key] = this
        }
      }
    },
    '@deepseek-ai/dsh-client-store': {
      createSnapshotStore: (s: unknown) => ({ getSnapshot: () => s, set: (next: unknown) => (s = next) })
    },
    '@deepseek-ai/dsh-client-ui-primitives/client': {},
    'react/jsx-runtime': { jsx: element, jsxs: element },
    react: {
      useCallback: (fn: Function) => fn,
      useState: (v: unknown) => [v, noop],
      useRef: (current: unknown) => ({ current }),
      useEffect: noop,
      useLayoutEffect: noop
    }
  }
  const load = ({ factory }: Port) => factory((key: string) => modules[key]).apply(ctx)
  for (const { script } of [commands, feedback])
    script.runInNewContext(
      { window: { __ModuleLoader__: { load } }, AbortController, __agAdmissions: { promptException: noop } },
      { contextCodeGeneration: { strings: false, wasm: false } }
    )
  const dialog = views['feedback-dialog']
  const state = dialog.hooks.dialog.getSnapshot
  const t = ctx.locale.bind('feedback')
  const render = () => dialog.view({ ...dialog, useDialog: (fn: Function) => fn(state()), t }).props.children
  const modal = () => render().find((node: Port) => node?.props?.footer).props
  const signal = new AbortController().signal
  const enter = (line: string, attachments = 0) =>
    ctx.slash.matchEnter(session, line, signal, { attachments })
  return { session, calls, ctx, dialog, state, render, modal, t, actions: views.feedback, signal, enter }
}

for (const lang of ['zh', 'en'] as const) {
  const { token, menu, hint } = labels[lang]
  test(lang + ' menu, bare and typed feedback keep their respective routes', async () => {
    const { session, calls, ctx, dialog, state, modal, signal, enter } = fixture(lang)
    const [row] = await ctx.slash.candidates(session, { signal, position: 'leading', query: '' })
    assert.equal(row.description, menu)
    assert.equal(ctx.slash.onPick({ session, candidate: row, position: 'leading', span: [0, 1] }), 'handled')
    assert.equal(state().target.kind, 'session')
    dialog.dismiss()
    for (const alias of new Set(['feedback', token])) {
      assert.equal(await enter('/' + alias), 'handled')
      assert.equal(modal().children[1].props.placeholder, hint)
      assert.equal(state().target.kind, 'session')
      dialog.dismiss()
    }
    assert.equal(await enter('/' + token), 'handled')
    assert.deepEqual(calls, [])
    dialog.edit({ text: ' note ', category: 'other' })
    await dialog.submit()
    assert.equal(state().target, null)
    await assert.rejects(enter('/feedback note', 1))
    assert.deepEqual(structuredClone(calls), [{ sessionId: 'A', text: 'note', category: 'other' }])
    for (const alias of new Set(['feedback', token])) {
      const count: number = calls.length
      const { claim } = await enter('/' + alias + ' note')
      assert.equal(claim.name, 'feedback')
      assert.equal(state().target, null)
      assert.equal(calls.length, count)
      await claim.submit('note', {}, [])
      assert.deepEqual(structuredClone(calls.slice(count)), [['A', '/feedback note', []]])
    }
  })

  test(lang + ' a rejected submission keeps the draft, native error and retry controls', async () => {
    const { ctx, dialog, state, render, modal, t, enter } = fixture(lang)
    ctx.remote.sessionFeedback.record = async () => ({ ok: false, error: { code: 'unavailable' } })
    await enter('/feedback')
    dialog.edit({ text: 'retain me' })
    const pending = dialog.submit()
    assert.equal(modal().footer.props.disabled, true)
    assert.equal(modal().children[1].props.readOnly, true)
    await pending
    assert.equal(state().toast, 0)
    assert.equal(state().text, 'retain me')
    assert.equal(modal().footer.props.disabled, false)
    assert.ok(render().some((node: Port) => node?.props?.text === t('error.generic')))
  })

  test(lang + ' both vote buttons use the same hint and retain the selected rating', async () => {
    const { actions, calls, dialog, modal, state, t } = fixture(lang)
    const props = {
      ...actions,
      t,
      messageId: 'M',
      useAccess: () => true,
      useFeedback: (fn: Function) => fn(actions.hooks.feedback.getSnapshot())
    }
    assert.equal(actions.view({ ...props, useAccess: () => false }), null)
    for (const [i, rating] of ['positive', 'negative'].entries()) {
      const view = actions.view(props)
      const button = view.type(view.props).props.children[i].props.children
      button.props.onClick()
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(state().target.rating, rating)
      assert.equal(modal().children[1].props.placeholder, hint)
      dialog.edit({ text: ' detail ' })
      await dialog.submit()
      assert.equal(state().target, null)
      assert.deepEqual(structuredClone(calls[i]), {
        sessionId: 'A',
        messageId: 'M',
        rating,
        note: 'detail',
        ifVersion: i || null
      })
    }
    assert.equal(calls.length, 2)
  })
}
