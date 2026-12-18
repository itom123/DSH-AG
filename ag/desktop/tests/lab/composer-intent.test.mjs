// Exercise the final factories with DSH's own detached editor, trigger controller
// and draft writer. Both forms of submit stop at the private in-memory ports.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { profileHash } from '../../scripts/qa-customer.mjs'
import { heldComposer } from '../../scripts/ui-copy.mjs'
import { supportEntries } from '../../scripts/workbench-ui.mjs'
import { language, setLanguage } from '../../src/i18n.ts'
import { editHeld, heldDrafts } from '../../src/native/held-drafts.mjs'
import { checkedHeldComposer, clientSHA, editorClients, offlineOnly } from './composer-clients.mjs'
import { composerMatrix } from './composer-matrix.mjs'
import { memoryPorts } from './composer-ports.mjs'

test('held recovery requires exactly one projection update from bare command staging', () => {
  offlineOnly()
  const entries = supportEntries((s, anchor, text, count = 1) => {
    assert.equal(s.split(anchor).length - 1, count, anchor)
    return s.split(anchor).join(text)
  })
  const [pkg, hash, render] = entries.find(([id]) => id === 'dsh-client-ui-conversation')
  const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../../node_modules')
  const raw = readFileSync(join(stock, '@deepseek-ai', pkg, 'lib/client.js'))
  assert.equal(profileHash(raw), hash)
  const source = raw.toString('utf8')
  const partial = render(source)
  const change =
    'const changed=projectionContentChanged(this.draftEditor.refreshProjection(),this.projection);'
  const conflict = /Review shared projection/
  assert.notEqual(profileHash(partial), clientSHA.conversation)
  assert.throws(() => checkedHeldComposer(source), conflict)
  assert.throws(() => checkedHeldComposer(partial.replace(change, '')), conflict)
  assert.throws(() => checkedHeldComposer(partial + change), conflict)
  const final = checkedHeldComposer(partial)
  assert.equal(final, heldComposer(partial))
  assert.throws(() => render(heldComposer(source)), /bindDraftPersistence/)
  assert.equal(final.split(change).length - 1, 1)
  assert.equal(profileHash(final), clientSHA.conversation)
})

async function open(t, locale) {
  const previous = language()
  t.after(() => setLanguage(previous))
  setLanguage(locale)
  const plan = composerMatrix('win32', 'x64', locale)
  const trial = plan.trials.find(
    row => row.id === '08' && row.setup.collision === 'ag' && row.setup.order === 'command-first'
  )
  const world = editorClients(locale)
  const { clients } = world
  const ports = memoryPorts(plan.catalog, trial.setup, locale)
  const { ctx, actx, session } = ports
  t.after(() => ports.close())
  for (const name of ['input-trigger', 'commands', 'skill', 'reference', 'permission-presets'])
    clients[name].apply(ctx)
  const hub = new clients.conversation.InputHub(ctx, ctx.locale.bind('conversation'))
  ctx.conversation.input = hub
  const shell = hub.for(actx)
  const controller = hub.inputTriggers(session.sessionId)
  assert.equal(shell.editor.getRootElement(), null)
  const end = () => shell.editor.update(() => clients.conversation.root().selectEnd(), { discrete: true })
  end()
  let saved
  t.after(shell.bindDraftPersistence(draft => (saved = structuredClone(draft))))

  async function check(expected = []) {
    await turn()
    world.flushTimers()
    await turn()
    assert.equal(world.flushTimers(), 0)
    assert.deepEqual(world.diagnostics, [])
    const { attempts, outstanding, operations } = ports.snapshot()
    assert.equal(outstanding, 0)
    const effects = attempts.filter(a => !['commandsList', 'skills', 'permissions'].includes(a.key))
    assert.deepEqual(
      effects.map(a => [a.method, a.payload]),
      expected
    )
    return operations
  }

  async function pick(source, name, previous = 0) {
    assert.equal((await check()).length, previous)
    const menu = controller.menu.getSnapshot()
    assert.equal(menu.open, true)
    assert.equal(menu.highlight.source, source)
    const { index } = menu.highlight
    assert.equal(menu.groups.find(g => g.source === source).items[index].name, name)
    controller.pick(source, index)
    const operations = await check()
    assert.equal(operations.length, previous + 1)
    assert.equal(operations[previous].accepted, true)
    return operations[previous]
  }

  async function refuse(pattern) {
    const before = shell.draftSnapshot
    const rev = shell.snapshot.draftRev
    const persisted = saved
    for (const submit of [() => shell.submit('queue', 'enter'), () => shell.actions.submit()]) {
      const seq = shell.notices.getSnapshot()?.seq ?? 0
      submit()
      await check()
      const notice = shell.notices.getSnapshot()
      assert.equal(notice.seq, seq + 1)
      assert.equal(notice.level, 'error')
      assert.match(notice.text, pattern)
      assert.equal(shell.snapshot.phase, 'plain')
      assert.equal(shell.snapshot.draftRev, rev)
      assert.deepEqual(shell.draftSnapshot, before)
      assert.deepEqual(saved, persisted)
    }
  }
  await check()
  const compact = () => ctx.commandUi.directory.resolve(session.sessionId, 'compact')
  return {
    shell,
    controller,
    end,
    pick,
    refuse,
    check,
    saved: () => saved,
    change: ports.change,
    compact,
    sessionId: session.sessionId
  }
}

// A synthetic queue cancellation retires the serialized prompt. No saved
// live reference, command choice or editor state goes into recovery.
function recover(sessionId, text) {
  const message = {
    id: '00000000-0000-4000-8000-000000000001',
    source: { kind: 'user', rpcId: '00000000-0000-4000-8000-000000000002' },
    content: [{ type: 'text', text }]
  }
  const entries = []
  const event = (type, data, ignorable = false) =>
    entries.push({ type: 'event', event: { seq: entries.length, type, data, ignorable } })
  const splice = (inserted, removedCount = 0, outcome) =>
    event('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted, removedCount, outcome })
  splice([message])
  event('turn/start', { turn: 1 })
  splice([], 1)
  event(
    'plugin:ag/held-input-v1',
    { sessionId, turn: 1, action: 'hold', ids: [message.id], queued: [] },
    true
  )
  splice([message])
  splice([], 1, 'canceled')
  event('turn/end', { turn: 1, reason: { kind: 'error' } })
  const drafts = heldDrafts(entries, {}, sessionId)
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].text, text)
  return drafts[0]
}

for (const locale of ['en', 'zh']) {
  const zh = locale === 'zh'
  test(locale + ' · a recovered /ag needs a fresh skill pick before sending', async t => {
    const { shell, pick, refuse, check, saved } = await open(t, locale)
    assert.ok(editHeld(shell, { text: '/ag review' }))
    const [chip] = shell.snapshot.occurrences
    assert.equal(chip.source, 'ag-held-prefix')
    assert.equal(chip.invalid, true)
    assert.equal(chip[Symbol.for('ag.skill.pick')], undefined)
    assert.equal(saved().text, '/ag review')
    assert.equal(saved().references[0].invalid, true)
    await refuse(zh ? /标记.*重新选择技能/ : /marked text.*Select the skill again/)

    // A real reference spans a single detect-text position, regardless of label length.
    assert.ok(shell.draftEditor.replaceText({ start: 0, end: 1 }, '$ag'))
    const edit = await pick('skill', 'ag')
    assert.equal(edit.event, 'slash/input-insert-reference')
    assert.equal(shell.snapshot.occurrences[0].source, 'skill')
    assert.notEqual(shell.snapshot.occurrences[0].occurrenceId, chip.occurrenceId)
    assert.equal(saved().text, '$ag review')
    shell.actions.submit()
    await check([['conversation.sendSession', '/ag review']])
    assert.equal(shell.snapshot.draft, '')
  })

  test(locale + ' · deleting the prefix of a recovered inline word cannot promote it', async t => {
    const { shell, controller, end, refuse, saved } = await open(t, locale)
    assert.ok(editHeld(shell, { text: 'Read /ag' }))
    assert.deepEqual(saved().agHeldInline, [5])
    assert.ok(shell.draftEditor.replaceText({ start: 0, end: 5 }, ''))
    assert.equal(shell.snapshot.draft, '/ag')
    assert.deepEqual(saved().agHeldInline, [0])
    end()
    assert.equal(controller.menu.getSnapshot().open, false)
    assert.equal(shell.space(), false)
    assert.equal(shell.snapshot.claim, undefined)
    await refuse(zh ? /移到开头.*重新选择技能/ : /moved to the start.*Select the skill again/)
  })

  test(locale + ' · a picked command loses its owner before submit', async t => {
    const { shell, pick, change, check, refuse, saved, compact } = await open(t, locale)
    shell.paste('/compact')
    const edit = await pick('command', 'compact')
    assert.equal(edit.event, 'slash/input-insert-text')
    assert.equal(saved().text, '/compact ')
    assert.equal(saved().agBare, '/compact')
    assert.equal(saved().command, undefined)
    assert.equal(compact().definitionId, 'fixture/compact')
    change('withdraw-compact')
    await check()
    assert.equal(compact(), undefined)
    await refuse(zh ? /重新选择命令/ : /Command changed.*select it again/)
  })

  test(locale + ' · restoring a deleted skill separator cannot promote a recovered slash', async t => {
    const first = await open(t, locale)
    first.shell.paste('Read $ag')
    await first.pick('skill', 'ag')
    first.shell.paste('review')
    assert.equal(first.saved().text, 'Read $ag review')
    first.shell.actions.submit()
    const text = 'Read /ag review'
    await first.check([['conversation.sendSession', text]])
    const { shell, sessionId, saved, check, pick, refuse } = await open(t, locale)
    assert.equal(sessionId, first.sessionId)
    assert.ok(editHeld(shell, recover(sessionId, text)))
    assert.deepEqual(saved().agHeldInline, [5])
    assert.ok(shell.draftEditor.replaceText({ start: 8, end: 9 }, ''))
    assert.equal(saved().text, 'Read /agreview')
    assert.deepEqual(saved().agHeldInline, [5])
    assert.ok(shell.draftEditor.replaceText({ start: 8, end: 8 }, ' '))
    assert.equal(saved().text, text)
    assert.deepEqual(saved().agHeldInline, [5])
    assert.ok(shell.draftEditor.replaceText({ start: 0, end: 5 }, ''))
    assert.equal(saved().text, '/ag review')
    assert.deepEqual(saved().agHeldInline, [0])
    await refuse(zh ? /移到开头.*重新选择技能/ : /moved to the start.*Select the skill again/)

    assert.ok(shell.draftEditor.replaceText({ start: 0, end: 3 }, '$ag'))
    await pick('skill', 'ag')
    assert.equal(saved().agHeldInline, undefined)
    assert.equal(saved().text, '$ag review')
    shell.actions.submit()
    await check([['conversation.sendSession', '/ag review']])
    assert.equal(shell.snapshot.draft, '')
  })

  for (const action of ['withdraw-compact', 'replace-compact']) {
    test(locale + ' · temporary prefix then ' + action + ' preserves the original refusal', async t => {
      const { shell, pick, change, check, refuse, saved, compact } = await open(t, locale)
      shell.paste('/compact')
      await pick('command', 'compact')
      assert.equal(compact().definitionId, 'fixture/compact')
      assert.equal(saved().agBare, '/compact')
      assert.ok(shell.draftEditor.replaceText({ start: 0, end: 0 }, 'see '))
      assert.equal(saved().text, 'see /compact ')
      assert.deepEqual(saved().agBareInline, [4])
      assert.equal(saved().agBare, undefined)
      assert.ok(shell.draftEditor.replaceText({ start: 0, end: 4 }, ''))
      assert.equal(saved().text, '/compact ')
      assert.equal(saved().agBare, '/compact')
      assert.equal(saved().agBareInline, undefined)
      assert.equal(saved().command, undefined)
      change(action)
      await check()
      const replaced = action === 'replace-compact'
      assert.equal(compact()?.definitionId, replaced ? 'replacement/compact' : undefined)
      await refuse(zh ? /重新选择命令/ : /Command changed.*select it again/)
      if (replaced) {
        assert.ok(shell.draftEditor.replaceText({ start: 0, end: 9 }, ''))
        shell.paste('/compact')
        const edit = await pick('command', 'compact', 1)
        assert.equal(edit.event, 'slash/input-insert-text')
        assert.equal(saved().agBare, '/compact')
        shell.actions.submit()
        await check([['commands.execute', '/compact']])
        assert.equal(shell.snapshot.draft, '')
      }
    })
  }
}
