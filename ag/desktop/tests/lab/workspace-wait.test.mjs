// Run with node --single-threaded --permission --no-addons and read grants
// for desktop and the pinned stock clients. No DOM, provider or real upload.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { createContext, Script } from 'node:vm'
import { supportEntries } from '../../scripts/workbench-ui.mjs'
import { heldComposer } from '../../scripts/ui-copy.mjs'

const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../../node_modules')
const zod = createRequire(import.meta.url)(join(stock, 'zod'))
// Share the existing pinned transfer fixture, VM budget and port guards.
// Only expose the UI functions and stop InputBar before its JSX return.
const file = readFileSync(new URL('../workspace-transfer.test.ts', import.meta.url), 'utf8')
const start = file.indexOf('function replace(text:')
const end = file.indexOf('// Regression cases')
assert.ok(start >= 0 && end > start)
let fixture = file.slice(start, end)
function expose(anchor, value) {
  assert.equal(fixture.split(anchor).length, 2, anchor)
  fixture = fixture.replace(anchor, () => value)
}
expose(
  "const chat = stage('conversation')",
  "const chat = replace(stage('conversation'), 'const claimActive=(input', " +
    "'return {gate,editable,primaryDisabled,onPrimary};const claimActive=(input')"
)
expose(
  'InputHub, ConversationController, createConversationStore, readConversationDraft,',
  'InputHub, ConversationController, createConversationStore, readConversationDraft,' +
    'ConversationContent, InputBar, installDraftKeymap, enter:cn$1, en, zh,'
)
expose('    hosts,', '    hosts, ports,')
const run = new Script(stripTypeScriptTypes(fixture) + '\ncheck').runInNewContext(
  {
    test,
    assert,
    stock,
    zod,
    createHash,
    readFileSync,
    join,
    createContext,
    Script,
    supportEntries,
    heldComposer,
    AbortController,
    AbortSignal
  },
  { timeout: 1500 }
)
function check(name, scenario) {
  run(name, `async f => (${scenario})(f, (${controls})(f))`)
}

// New hook state on every call deliberately models losing the local picker
// state. Send uses the real closure and Enter traverses the Lexical keymap.
function controls(f) {
  const { c, current, shell, ports, assert } = f
  f.items[0].title = 'Paper A'
  f.items[1].title = 'Paper C'
  const noop = () => {}
  const sends = []
  f.conversation.sendSession = async (session, text, ids) => {
    sends.push([session.sessionId, text, ...ids])
    return { kind: 'success' }
  }
  function view(language = 'en') {
    const id = current()
    const input = shell(id)
    const slots = {}
    let row
    const props = {
      sessionId: id,
      hero: true,
      variant: 'main',
      t: (key, vars) => (c[language][key] ?? key).replace('{workspace}', () => vars?.workspace),
      useSession: fn => fn({ ...f.list.byId[id], pendingSubmissions: [], running: false }),
      useSessions: fn => fn(f.list),
      useSessionStatus: fn => fn(new Map()),
      useInput: fn => fn(input.snapshot),
      useWorkspaces: fn => fn(f.workspaces.list.getSnapshot()),
      useComposerBlock: noop,
      useFactorySlot: (_, slot) => slot,
      renderSlot: (key, value) => {
        slots[key] = value
      },
      renderSlotChain: (_, __, { fallback }) => {
        row = fallback.props.children
        return fallback
      },
      onWorkspaceSelected: ports.openWorkspace,
      moveDraft: ports.inject(id).moveDraft
    }
    c.ConversationContent(props)
    const chip = row[1].props.children[0]
    const title = chip.type(chip.props).props.children[1].props.children
    const status = row.find(item => item?.props?.role === 'status')?.props.children
    const picker = slots['conversation.hero.workspace']
    const bar = c.InputBar({
      ...props,
      ...slots['conversation.composer.bar'],
      inputActions: input.actions,
      keyboard: input,
      useNotices: noop,
      useBusyEnter: () => 'queue',
      useStopShortcut: noop,
      useMobile: () => false,
      useDocumentPortal: noop,
      useAccess: () => true,
      useMenuLauncher: () => false,
      useProjection: noop,
      useFileUploads: () => f.conversation.fileUploads.getSnapshot(),
      resolveDraftAttachments: ids => f.conversation.resolveDraftAttachments(ids)
    })
    function enter(modifiers = {}) {
      const off = c.installDraftKeymap(input.editor, input, bar.gate)
      let prevented = false
      try {
        const taken = input.editor.dispatchCommand(c.enter, {
          key: 'Enter',
          keyCode: 13,
          preventDefault: () => {
            prevented = true
          },
          getModifierState: () => false,
          ...modifiers
        })
        assert.ok(taken && prevented)
      } finally {
        off()
      }
    }
    return { title, status, picker, bar, enter }
  }
  const hold = () => {
    const d = f.defer()
    const create = f.sessions.create
    f.sessions.create = async request => {
      const id = await create(request)
      await d.promise
      return id
    }
    return d
  }
  return { view, hold, sends }
}

check(
  'Keep C selected, block stale Send and Enter, move edits, await an explicit send on A',
  async (f, ui) => {
    f.nav.openSession('C')
    const leave = f.mount('C')
    const input = f.shell('C')
    input.paste('first')
    const stale = ui.view()
    const hold = ui.hold()
    stale.picker.onPick('WA')
    stale.bar.onPrimary()
    stale.enter()
    leave()
    f.mount('C')
    const waiting = ui.view()
    f.assert.equal(waiting.title, 'Paper C')
    f.assert.equal(waiting.picker.selectedId, 'WC')
    f.assert.equal(waiting.status, 'Switching to Paper A…')
    f.assert.equal(ui.view('zh').status, '正在切换到「Paper A」…')
    f.assert.ok(waiting.bar.editable && waiting.bar.primaryDisabled)
    input.paste(' revised')
    ui.view().enter({ ctrlKey: true })
    input.actions.submit()
    await f.drain()
    f.assert.equal(input.snapshot.phase, 'plain')
    f.assert.equal(f.read('C').text, 'first revised')
    f.assert.equal(ui.sends.length, 0)
    hold.resolve()
    await f.drain()
    f.assert.equal(f.current(), 'A')
    f.assert.equal(f.read('C').text, '')
    f.assert.equal(f.read('A').text, 'first revised')
    f.assert.equal(ui.sends.length, 0)
    const ready = ui.view()
    f.assert.equal(ready.title, 'Paper A')
    f.assert.equal(ready.picker.selectedId, 'WA')
    f.assert.equal(ready.status, undefined)
    f.assert.ok(!ready.bar.primaryDisabled)
    ready.enter()
    await f.drain()
    f.assert.deepEqual(ui.sends, [['A', 'first revised']])
  }
)

check('Abort unlocks before create settles and a late response cannot steal a new pick', async (f, ui) => {
  f.mount('A')
  f.shell('A').paste('mine')
  const first = ui.hold()
  ui.view().picker.onPick('WC')
  f.ctx.layout.selectPanel(null)
  f.assert.ok(!ui.view().bar.primaryDisabled)
  f.assert.equal(ui.view().status, undefined)
  const second = ui.hold()
  f.items.push({ workspaceId: 'WB', title: 'Paper B', path: '/B', sessionIds: ['B'] })
  f.list.byId.B.blank = true
  f.list.byId.B.cwd = '/B'
  ui.view().picker.onPick('WB')
  first.resolve()
  await f.drain()
  f.assert.equal(f.current(), 'A')
  f.assert.equal(ui.view().status, 'Switching to Paper B…')
  ui.view().enter()
  f.assert.equal(ui.sends.length, 0)
  second.reject(Error('refused'))
  await f.drain()
  f.assert.equal(f.notices.length, 1)
  f.assert.equal(ui.view().status, undefined)
  f.assert.ok(!ui.view().bar.primaryDisabled)
  f.assert.equal(f.draft('A').text, 'mine')
  ui.view().bar.onPrimary()
  await f.drain()
  f.assert.deepEqual(ui.sends, [['A', 'mine']])
})

check(
  'A second pick of the same target stays held when named reuse needs an unnamed sibling',
  async (f, ui) => {
    f.mount('A')
    f.shell('C').setDraft('protected')
    f.shell('A').paste('text')
    const named = ui.hold()
    ui.view().picker.onPick('WC')
    ui.view().picker.onPick('WC')
    const fresh = ui.hold()
    named.resolve()
    await f.drain()
    f.assert.equal(f.requests.length, 2)
    f.assert.equal(ui.view().status, 'Switching to Paper C…')
    const image = f.file('A', '')
    f.finish(0, 'source')
    await f.drain()
    ui.view().enter({ metaKey: true })
    f.assert.equal(ui.sends.length, 0)
    fresh.resolve()
    await f.drain()
    f.assert.equal(f.current(), 'D')
    f.assert.equal(f.draft('C').text, 'protected')
    f.assert.equal(f.ids('A'), '')
    f.assert.equal(f.ids('D'), image)
    f.assert.equal(f.uploads[1].id, 'D')
    f.finish(1, 'target')
    await f.drain()
    f.assert.equal(ui.sends.length, 0)
    f.assert.ok(!ui.view().bar.primaryDisabled)
    ui.view().bar.onPrimary()
    await f.drain()
    f.assert.deepEqual(ui.sends, [['D', 'text', image]])
  }
)

check(
  'Reselecting the source cancels the wait without changing its draft or uploading twice',
  async (f, ui) => {
    f.mount('A')
    const image = f.file('A', '')
    f.finish(0, 'first')
    await f.drain()
    const pending = ui.hold()
    ui.view().picker.onPick('WC')
    f.items.pop()
    f.assert.equal(ui.view().status, 'Switching workspace…')
    f.assert.equal(ui.view('zh').status, '正在切换工作区…')
    ui.view().picker.onPick('WA')
    f.assert.equal(ui.view().status, undefined)
    f.assert.ok(!ui.view().bar.primaryDisabled)
    pending.resolve()
    await f.drain()
    f.assert.equal(f.current(), 'A')
    f.assert.equal(f.ids('A'), image)
    f.assert.equal(f.uploads.length, 1)
    f.assert.equal(ui.sends.length, 0)
  }
)

check('An already posted send can settle after navigation without moving or replaying it', async (f, ui) => {
  const leave = f.mount('A')
  f.shell('A').paste('offered')
  const receipt = f.defer()
  const sent = []
  f.conversation.sendSession = (session, text) => {
    sent.push([session.sessionId, text])
    return receipt.promise
  }
  ui.view().enter()
  await f.drain()
  f.assert.equal(f.shell('A').snapshot.phase, 'sending')
  const opening = ui.hold()
  ui.view().picker.onPick('WC')
  opening.resolve()
  await f.drain()
  f.assert.equal(f.current(), 'C')
  leave()
  f.mount('C')
  f.shell('C').paste('separate')
  receipt.resolve({ kind: 'success' })
  await f.drain()
  f.assert.deepEqual(sent, [['A', 'offered']])
  f.assert.equal(f.read('A').text, '')
  f.assert.equal(f.read('C').text, 'separate')
  f.assert.ok(!ui.view().bar.primaryDisabled)
})

check('Lifetime cancellation releases the gate before the outstanding create fails', async (f, ui) => {
  f.mount('A')
  f.shell('A').paste('continue editing')
  const pending = ui.hold()
  ui.view().picker.onPick('WC')
  f.nav.lifetime.abort()
  f.assert.equal(ui.view().status, undefined)
  f.assert.ok(!ui.view().bar.primaryDisabled)
  f.shell('A').paste(' here')
  pending.reject(Error('late'))
  await f.drain()
  f.assert.equal(f.notices.length, 0)
  f.assert.equal(f.read('A').text, 'continue editing here')
  f.assert.equal(f.current(), 'A')
  f.assert.equal(ui.sends.length, 0)
})
