// Full staged clients, including Lexical, the DSH keymap, InputHub and its
// storage reader. The session event log, storage and remote ports are synthetic.
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { language, setLanguage } from '../../src/i18n.ts'
import { profileHash } from '../../scripts/qa-customer.mjs'
import { admissionLedger, reconcileAdmissions } from '../../src/native/admission.mjs'
import { coldEditorClients, editorClients, store } from './composer-clients.mjs'
import { composerMatrix } from './composer-matrix.mjs'
import { goalBuiltin, memoryPorts } from './composer-ports.mjs'

// DSH checks a collapsed browser selection independently from the editor's
// range. Map just the empty root or paragraph during the synchronous Up dispatch.
// Restore the detached editor before the recall microtask commits any nodes.
function withEmptyCaret(editor, paragraph, dispatch) {
  assert.equal(editor.getRootElement(), null)
  assert.ok(['paragraph', 'root'].includes(paragraph.getType()))
  assert.equal(paragraph.getChildrenSize(), 0)
  const key = paragraph.getKey()
  assert.equal(editor._keyToDOMMap.has(key), false)
  const doc = { nodeType: 9, activeElement: null }
  const root = {
    __lexicalEditor: editor,
    ownerDocument: doc,
    nodeType: 1,
    getRootNode: () => doc,
    contains: n => n === root || n === point
  }
  const point = {
    ...root,
    ['__lexicalKey_' + editor._key]: key,
    nodeName: 'P',
    parentNode: root,
    childNodes: [],
    firstChild: null,
    lastChild: null,
    contains: n => n === point
  }
  doc.getSelection = () => ({
    isCollapsed: true,
    rangeCount: 1,
    anchorNode: point,
    focusNode: point,
    anchorOffset: 0,
    focusOffset: 0
  })
  const previous = editor._window
  try {
    editor._window = {}
    editor._rootElement = root
    editor._keyToDOMMap.set(key, point)
    return dispatch()
  } finally {
    editor._keyToDOMMap.delete(key)
    editor._rootElement = null
    editor._window = previous
  }
}

async function open(t, locale, name, draft, change) {
  const previous = language()
  if (previous !== locale) {
    setLanguage(locale)
    t.after(() => setLanguage(previous))
  }
  const plan = composerMatrix('win32', 'x64', locale)
  const trial = plan.trials.find(row => row.id === '08' && row.setup.order === 'command-first')
  const world =
    draft === undefined ? editorClients(locale) : await coldEditorClients(locale, JSON.stringify({ draft }))
  const { clients } = world
  const ports = memoryPorts(plan.catalog, { ...trial.setup, collision: name }, locale)
  const { ctx, actx, session } = ports
  ctx.sessions.retain = (target, options) => {
    assert.equal(target, session.sessionId)
    assert.deepEqual(structuredClone(options), { source: 'draft', connection: false })
    return { release() {} }
  }
  const id = session.sessionId
  assert.equal(id, 'A')
  ports.change('builtin-goal')
  if (change && change !== 'no-source') ports.change(change)
  for (const plugin of ['input-trigger', 'commands', 'skill', 'reference']) {
    if (plugin === 'commands' && change === 'no-source') continue
    clients[plugin].apply(ctx)
  }
  const { InputHub, installDraftKeymap, root } = clients.conversation
  const hub = new InputHub(ctx, ctx.locale.bind('conversation'))
  ctx.conversation.input = hub
  const shell = hub.for(actx)
  const { editor } = shell
  const controller = hub.inputTriggers(id)
  const menu = () => controller.menu.getSnapshot()
  const owner = () => ctx.commandUi.directory.resolve(id, name)?.definitionId
  const end = () => editor.update(() => root().selectEnd(), { discrete: true })
  const expected = []
  const writes = []
  let off, unbind
  function mount() {
    const resident = hub.for(actx)
    assert.equal(resident, shell)
    assert.equal(resident.editor.getRootElement(), null)
    off = installDraftKeymap(resident.editor, hub.keyboard(id), {
      current: {
        locked: false,
        running: false,
        busyEnter: 'queue',
        intakeFiles: ports.unsupported,
        get machineBusy() {
          return !['plain', 'claimed'].includes(resident.snapshot.phase)
        }
      }
    })
    // Same order as DefaultConversationViews, including the first write.
    const log = []
    writes.push(log)
    unbind = resident.bindDraftPersistence(value => log.push(structuredClone(value)))
    resident.actions.persistDraft()
    assert.equal(log.length, 1)
    end()
  }
  mount()
  t.after(() => {
    off()
    unbind()
    ports.close()
  })
  const saved = () => writes.at(-1).at(-1)
  async function check() {
    let quiet = 0
    for (let i = 0; i < 8 && quiet < 2; i++) {
      await turn()
      quiet = world.flushTimers() ? 0 : quiet + 1
    }
    assert.equal(quiet, 2)
    assert.deepEqual(world.diagnostics, [])
    const { attempts, outstanding, operations } = ports.snapshot()
    assert.equal(outstanding, 0)
    assert.ok(attempts.every(a => a.status === 'returned'))
    const effects = attempts.filter(a => !['commandsList', 'skills'].includes(a.key))
    assert.deepEqual(
      effects.map(a => [a.method, a.payload]),
      expected
    )
    assert.equal(editor.getRootElement(), null)
    assert.equal(shell.pendingCommand, undefined)
    assert.equal(shell.commandRestore, undefined)
    return operations
  }
  function dispatch(type, event) {
    const matches = [...editor._commands.keys()].filter(c => c.type === type + '_COMMAND')
    assert.equal(matches.length, 1, type)
    return editor.dispatchCommand(matches[0], event)
  }
  function key(key) {
    const event = {
      key,
      getModifierState: () => false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    const names = { ArrowUp: 'ARROW_UP', Enter: 'ENTER', Tab: 'TAB', ' ': 'SPACE' }
    const press = () => dispatch('KEY_' + names[key], event)
    const up = key === 'ArrowUp'
    let handled, error
    editor.update(
      () => {
        try {
          handled = up ? withEmptyCaret(editor, root().getFirstChild() ?? root(), press) : press()
        } catch (e) {
          error = e
        }
      },
      { discrete: true }
    )
    if (error) throw error
    assert.equal(handled, key !== ' ')
    assert.deepEqual(world.diagnostics, [])
    assert.equal(!!event.defaultPrevented, key !== ' ')
  }
  async function pick(source) {
    const before = await check()
    const { open, highlight, groups } = menu()
    assert.ok(open)
    assert.equal(highlight.source, source)
    assert.equal(groups.find(g => g.source === source).items[highlight.index].name, name)
    key('Tab')
    const ops = await check()
    assert.equal(ops.length, before.length + 1)
    assert.equal(ops.at(-1).accepted, true)
    assert.equal(
      ops.at(-1).event,
      source === 'skill' ? 'slash/input-insert-reference' : 'slash/input-begin-command'
    )
    assert.equal(menu().open, false)
  }
  async function recall(text) {
    assert.equal(shell.snapshot.draft, '')
    ctx.sessions.binding(id).eventSource.set({
      sessionId: id,
      entries: [
        {
          type: 'event',
          event: {
            seq: 1,
            type: 'user/message',
            data: { source: { kind: 'user', rpcId: 'synthetic' }, content: [{ type: 'text', text }] }
          }
        }
      ]
    })
    end()
    await check()
    key('ArrowUp')
    await check()
    assert.equal(shell.snapshot.draft, text)
    assert.equal(shell.snapshot.occurrences.length, 0)
    assert.equal(menu().open, false)
  }
  function submit(via) {
    if (via === 'Enter') key('Enter')
    else shell.actions.submit()
  }
  const snapshot = () =>
    structuredClone({
      draft: shell.draftSnapshot,
      attachments: shell.snapshot.attachmentIds,
      revision: shell.snapshot.draftRev,
      writes,
      phase: shell.snapshot.phase
    })
  async function refuse(pattern, phase = 'plain') {
    const ops = await check()
    assert.equal(menu().open, false)
    assert.equal(shell.snapshot.phase, phase)
    const before = snapshot()
    assert.ok(before.draft.text)
    if (phase === 'plain') assert.equal(shell.snapshot.claim, undefined)
    for (const via of ['Enter', 'Send']) {
      const seq = shell.notices.getSnapshot()?.seq ?? 0
      submit(via)
      assert.deepEqual(await check(), ops)
      assert.deepEqual(snapshot(), before)
      const notice = shell.notices.getSnapshot()
      assert.equal(notice.seq, seq + 1)
      assert.equal(notice.level, 'error')
      assert.match(notice.text, pattern)
    }
  }
  async function success(method, text, via = 'Enter') {
    await check()
    expected.push([method, text])
    submit(via)
    await check()
    assert.equal(shell.snapshot.draft, '')
    assert.equal(saved().text, '')
    assert.equal(saved().command, undefined)
    return ports.snapshot().attempts.findLast(a => a.method === method).payload
  }
  await check()
  return {
    shell,
    key,
    dispatch,
    owner,
    saved,
    pick,
    check,
    success,
    refuse,
    recall,
    first: writes[0][0],
    change: ports.change,
    remount() {
      const before = saved()
      const count = writes[0].length
      off()
      unbind()
      mount()
      assert.deepEqual(saved(), before)
      t.after(() => assert.equal(writes[0].length, count))
    },
    replace(start, end, text) {
      assert.ok(shell.draftEditor.replaceText({ start, end }, text))
    }
  }
}

// The old receipt is real admission code on a synthetic ledger. Give it
// the first writer's JSON, exactly as an independently mounted consumer sees it.
async function earlierReceipt(f) {
  const text = f.saved().text
  const id = 'A'
  const requestId = 'earlier'
  const content = [{ type: 'text', text }]
  const ledger = admissionLedger()
  ledger.restore([
    [
      id,
      [
        {
          requestId,
          digest: profileHash(JSON.stringify(['queue', content])),
          draft: profileHash(text),
          mode: 'queue',
          floor: 0
        }
      ]
    ]
  ])
  const event = {
    type: 'user/message',
    sessionId: id,
    seq: 1,
    data: { source: { kind: 'user', rpcId: requestId }, content }
  }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const notices = []
  let off
  try {
    const storage = {
      getItem: key => (key === 'dsh.conversation.A' ? JSON.stringify({ draft: f.saved() }) : null)
    }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
    off = reconcileAdmissions({
      ledger,
      id,
      input: f.shell,
      eventSource: store({ sessionId: id, entries: [{ event }] }),
      notify: (state, rid, details) => notices.push([state, rid, details.cleared])
    })
    for (let i = 0; i < 32 && !notices.length; i++) await turn()
    await f.check()
    assert.deepEqual(ledger.snapshot(id).records, [])
    assert.equal(notices.length, 1)
    return notices[0]
  } finally {
    off?.()
    if (before) Object.defineProperty(globalThis, 'localStorage', before)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

const prompt = 'conversation.sendSession'
const command = 'commands.execute'
async function picked(t, lang, name, source, argument = 'review', prefix = '') {
  const f = await open(t, lang, name)
  f.shell.paste(prefix + (source === 'command' ? '/' : '$') + name)
  await f.pick(source)
  if (argument) f.shell.paste(argument)
  await f.check()
  if (source === 'command') {
    const token = lang === 'zh' && name === 'goal' ? '/目标 ' : '/' + name + ' '
    assert.equal(f.shell.snapshot.phase, 'claimed')
    assert.deepEqual(f.saved().command, { token })
    assert.equal(f.saved().text, token + argument)
  } else {
    assert.equal(f.saved().references[0].source, 'skill')
    const text = (prefix + '/' + name + ' ' + argument).trim()
    const emitted = await f.success(prompt, text)
    await f.recall(emitted)
  }
  return f
}

for (const lang of ['en', 'zh']) {
  const zh = lang === 'zh'
  const guidance = zh
    ? /删除斜杠.*重新选择命令.*重新选择技能/
    : /Delete it, including the slash.*command again.*skill/
  const unavailable = zh ? /此会话无法查询目标/ : /Goal status is unavailable/
  for (const name of ['ag', 'goal']) {
    const label = lang + ' · ' + name + ' · '
    test(label + 'skill prompt recalled with Up stays unclaimed across undo and redo', async t => {
      const f = await picked(t, lang, name, 'skill')
      assert.deepEqual(f.saved().agRecovered, [0])
      assert.ok(f.dispatch('UNDO'))
      await f.check()
      assert.equal(f.saved().text, '')
      assert.ok(f.dispatch('REDO'))
      await f.check()
      assert.equal(f.saved().text, '/' + name + ' review')
      assert.deepEqual(f.saved().agRecovered, [0])
      await f.refuse(guidance)
    })
    test(label + 'a recalled skill cannot run a command before or after its owner changes', async t => {
      const f = await picked(t, lang, name, 'skill')
      assert.ok(f.owner())
      await f.refuse(guidance)
      f.change('replace-' + name)
      await f.check()
      assert.equal(f.owner(), 'replacement/' + name)
      await f.refuse(guidance)
    })
    test(label + 'same-name JSON restore keeps the first rich write, without a claim', async t => {
      const live = await picked(t, lang, name, 'command')
      const cold = await open(t, lang, name, live.saved())
      assert.equal(cold.owner(), live.owner())
      assert.ok(cold.owner())
      assert.deepEqual(cold.first, live.saved())
      assert.deepEqual(await earlierReceipt(cold), ['late', 'earlier', false])
      assert.deepEqual(cold.saved(), live.saved())
      await cold.refuse(guidance)
    })
    test(label + 'resident writer and keyboard remount keeps the live command', async t => {
      const f = await picked(t, lang, name, 'command')
      const claim = f.shell.snapshot.claim
      assert.ok(claim)
      f.remount()
      assert.equal(f.shell.snapshot.claim, claim)
      await f.success(command, '/' + name + ' review')
    })

    for (const action of ['replace-', 'withdraw-']) {
      test(label + 'cold ' + action + name + ' cannot claim or fall through to prompt', async t => {
        const live = await picked(t, lang, name, 'command')
        const saved = live.saved()
        const copied = { ...saved, command: { ...saved.command, definitionId: live.owner(), live: true } }
        const f = await open(t, lang, name, copied, action + name)
        assert.equal(f.owner(), action === 'replace-' ? 'replacement/' + name : undefined)
        assert.deepEqual(f.first, saved)
        await f.refuse(guidance)
      })
    }
    test(
      label + 'history prefix deletion, space, provider change and reload still require a skill pick',
      async t => {
        const f = await picked(t, lang, name, 'skill', 'review', 'Read ')
        assert.deepEqual(f.saved().agRecovered, [5])
        f.replace(0, 5, '')
        const end = name.length + 1
        f.replace(end, end + 1, '')
        f.key(' ')
        f.replace(end, end, ' ')
        assert.equal(f.saved().text, '/' + name + ' review')
        assert.deepEqual(f.saved().agRecovered, [0])
        f.change('plugin')
        await f.refuse(guidance)
        const cold = await open(t, lang, name, f.saved(), 'replace-' + name)
        assert.equal(cold.owner(), 'replacement/' + name)
        assert.deepEqual(cold.first, f.saved())
        await cold.refuse(guidance)
        cold.replace(0, end, '$' + name)
        await cold.pick('skill')
        assert.equal(cold.saved().agRecovered, undefined)
        assert.equal(cold.saved().references[0].source, 'skill')
        await cold.success(prompt, '/' + name + ' review', 'Send')
      }
    )
    test(label + 'cold command after an epoch change requires removal and explicit reselection', async t => {
      const live = await picked(t, lang, name, 'command')
      const f = await open(t, lang, name, live.saved())
      f.change('refresh-commands')
      await f.refuse(guidance)
      assert.equal(f.owner(), live.owner())
      f.replace(0, f.first.command.token.trimEnd().length, '')
      assert.equal(f.saved().command, undefined)
      assert.equal(f.saved().text, ' review')
      f.shell.paste('/' + name)
      await f.pick('command')
      assert.equal(f.shell.snapshot.phase, 'claimed')
      await f.success(command, '/' + name + ' review', 'Send')
    })
    test(label + 'an ordinary unmarked draft keeps its original submit behavior', async t => {
      const line = '/' + name + ' review'
      const f = await open(t, lang, name, { text: line, references: [] })
      assert.equal(f.saved().agRecovered, undefined)
      await f.success(command, line)
    })
    test(label + 'a cold command renamed while its slash survives remains protected', async t => {
      const live = await picked(t, lang, name, 'command')
      const f = await open(t, lang, name, live.saved())
      const other = name === 'goal' ? 'ag' : 'goal'
      f.replace(1, f.first.command.token.trimEnd().length, other)
      assert.equal(f.saved().command, undefined)
      assert.deepEqual(f.saved().agRecovered, [0])
      assert.equal(f.saved().text, '/' + other + ' review')
      const reopened = await open(t, lang, other, f.saved())
      assert.ok(reopened.owner())
      await reopened.refuse(guidance)
    })
    test(label + 'a live remount cannot transfer a claim to a replacement', async t => {
      const f = await picked(t, lang, name, 'command')
      f.remount()
      f.change('replace-' + name)
      await f.check()
      assert.equal(f.owner(), 'replacement/' + name)
      await f.refuse(zh ? /会话或命令已更改/ : /session or command changed/, 'claimed')
    })
  }

  test(lang + ' · a matching plain receipt still clears an unchanged plain draft', async t => {
    const f = await open(t, lang, 'ag', { text: '/ag review', references: [] })
    assert.equal(f.saved().text, '/ag review')
    assert.deepEqual(await earlierReceipt(f), ['delivered', 'earlier', true])
    assert.equal(f.saved().text, '')
  })

  test(lang + ' · a bare recalled skill never opens a hot choice or executes on Space', async t => {
    const f = await picked(t, lang, 'compact', 'skill', '')
    assert.ok(f.owner())
    f.key(' ')
    await f.refuse(guidance)
  })

  test(lang + ' · a slash in recalled prose remains ordinary text', async t => {
    const f = await open(t, lang, 'ag')
    await f.recall('Read /ag')
    await f.success(prompt, 'Read /ag')
  })

  for (const token of ['/goal', '/目标']) {
    const label = lang + ' · ' + token + ' · '
    const stored = arg => ({ text: token + ' ' + arg, command: { token: token + ' ' }, references: [] })
    test(label + 'exact history status queries the built-in without an argument', async t => {
      const f = await open(t, lang, 'goal')
      await f.recall(token + ' status')
      assert.equal(f.owner(), goalBuiltin)
      await f.success(command, '/goal')
    })
    test(label + 'cold status needs the built-in again on every submit', async t => {
      const f = await open(t, lang, 'goal', stored('status'))
      assert.equal(f.owner(), goalBuiltin)
      f.change('replace-goal')
      await f.check()
      assert.equal(f.owner(), 'replacement/goal')
      await f.refuse(unavailable)
      f.change('builtin-goal')
      await f.check()
      assert.equal(f.owner(), goalBuiltin)
      await f.success(command, '/goal', 'Send')
    })
    test(label + 'no command source leaves the exact read unsent', async t => {
      const f = await open(t, lang, 'goal', stored('status'), 'no-source')
      await f.refuse(unavailable)
    })
    test(label + 'missing goal, extra words and attachments cannot run status', async t => {
      const absent = await open(t, lang, 'goal', stored('status'), 'withdraw-goal')
      assert.equal(absent.owner(), undefined)
      await absent.refuse(unavailable)
      const extra = await open(t, lang, 'goal', stored('status extra'))
      await extra.refuse(guidance)
      const file = await open(t, lang, 'goal', stored('status'))
      assert.ok(file.shell.addAttachments(['local-file']))
      assert.deepEqual([...file.shell.snapshot.attachmentIds], ['local-file'])
      await file.refuse(unavailable)
      assert.ok(file.shell.removeAttachment('local-file'))
      await file.success(command, '/goal')
    })
    test(label + 'stop after history or cold restore is advice only', async t => {
      const history = await open(t, lang, 'goal')
      await history.recall(token + ' stop')
      const cold = await open(t, lang, 'goal', stored('stop'))
      for (const f of [history, cold])
        await f.refuse(zh ? /目标未更改.*\/goal pause/ : /Goal unchanged.*\/goal pause/)
    })
  }
}
