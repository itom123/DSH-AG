// Exercise the staged DSH submit boundary and real detached Lexical editor.
// Command adjudication and the prompt sink are in-process call recorders.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { setLanguage } from '../src/i18n.ts'

const overlays = '../scripts/ui-copy.mjs'
const workbench = '../scripts/workbench-ui.mjs'
const held = '../src/native/held-drafts.mjs'
const { heldComposer } = await import(overlays)
const { supportEntries } = await import(workbench)
const { editHeld, heldPrefix } = await import(held)
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
const zod = await import(pathToFileURL(join(stock, 'zod/index.js')).href)
const entries = supportEntries((source: string, anchor: string, replacement: string, count = 1) => {
  assert.equal(source.split(anchor).length - 1, count, anchor)
  return source.split(anchor).join(replacement)
})
const [pkg, pin, render] = entries.find(([id]: string[]) => id === 'dsh-client-ui-conversation')
const source = readFileSync(join(stock, '@deepseek-ai', pkg, 'lib/client.js'), 'utf8')
assert.equal(createHash('sha256').update(source).digest('hex'), pin)
const staged = heldComposer(render(source))
function part(start: string, end: string) {
  const i = staged.indexOf(start)
  const j = staged.indexOf(end, i)
  assert.ok(i >= 0 && j > i, start)
  return staged.slice(i, j)
}
const runtime = new Function(
  'globalThis',
  '_deepseek_ai_dsh_client_store',
  'zod',
  part('const referenceSchema=', 'const CONVERSATION_STORE_KEY=') +
    part('const QUOTE_SEPARATOR=', 'function reportMessageSubmission(') +
    // Pinned Lexical's $getRoot and UNDO_COMMAND, without any DOM events.
    'return {SessionInputShell,parseStoredDraft,end:()=>nl().selectEnd(),undo:Qe$2}'
)
const noop = () => {}
function createSnapshotStore(value: unknown) {
  return { getSnapshot: () => value, set: (next: unknown) => (value = next), subscribe: () => noop }
}
function fixture(agLocale = 'en') {
  const dataset = { agLocale }
  const { SessionInputShell, parseStoredDraft, end, undo } = runtime(
    { document: { documentElement: { dataset } } },
    { createSnapshotStore },
    zod
  )
  const calls: string[] = []
  const triggers = {
    lexicon: createSnapshotStore(new Map()),
    track: noop,
    onSpace: () => {
      calls.push('space claim')
      return true
    },
    adjudicate: async (line: string) => {
      calls.push('adjudicate ' + line)
      return 'handled'
    }
  }
  const shell = new SessionInputShell({
    inputTriggers: () => triggers,
    defaultSink: async (text: string) => {
      calls.push('prompt ' + text)
      return { kind: 'success' }
    }
  })
  const edit = (text: string) => {
    setLanguage(agLocale)
    assert.equal(editHeld(shell, { text }), true)
    assert.equal(shell.snapshot.draft, text)
  }
  function blocked() {
    const before = shell.draftSnapshot
    shell.submit('queue', 'enter')
    shell.actions.submit()
    assert.equal(shell.snapshot.phase, 'plain')
    assert.equal(shell.draftSnapshot, before)
    assert.deepEqual(calls, [])
    const note = shell.notices.getSnapshot().text
    assert.match(note, dataset.agLocale === 'zh' ? /重新选择技能.*命令/u : /Select the skill again.*command/u)
  }
  return { shell, calls, dataset, edit, blocked, parseStoredDraft, end, undo }
}

for (const text of [
  '/goal review',
  '/ag 甲',
  '/compact',
  '/export',
  ' \n/GoAL\u3000x',
  '\t/目标\u00a0status',
  '/not-yet'
])
  test('an ambiguous held prefix survives native storage and fresh Send ' + JSON.stringify(text), () => {
    const f = fixture()
    let saved = ''
    f.shell.bindDraftPersistence((value: unknown) => {
      saved = JSON.stringify(value)
    })
    f.edit(text)
    assert.match(f.shell.notices.getSnapshot().text, /Select the skill again/)
    const [chip] = f.shell.snapshot.occurrences
    assert.equal(chip.source, heldPrefix)
    assert.equal(chip.invalid, true)
    assert.equal(chip.clipboardText, text.trimStart().split(/\s/u)[0])
    assert.equal(chip.offset, text.indexOf('/'))
    assert.equal(chip[Symbol.for('ag.skill.pick')], undefined)
    f.blocked()
    const next = fixture('zh')
    const parsed = next.parseStoredDraft(JSON.parse(saved))
    assert.deepEqual(parsed, f.shell.draftSnapshot)
    next.shell.setDraft(parsed)
    next.shell.refreshLexiconSubscription()
    next.blocked()
    next.dataset.agLocale = 'en'
    next.blocked()
  })

test('argument, case, spacing and no-op rewrites retain the marker until intentional replacement', () => {
  const { shell, calls, edit, blocked } = fixture('zh')
  edit('/goal review')
  assert.match(shell.notices.getSnapshot().text, /重新选择技能/)
  shell.addAttachments(['new'])
  shell.paste(' now')
  blocked()
  for (const text of ['/goal review now', '/GOAL next', '  /goal\t替换']) {
    shell.setDraft(text)
    assert.equal(shell.snapshot.draft, text)
    assert.deepEqual(shell.snapshot.attachmentIds, ['new'])
    blocked()
  }
  assert.ok(shell.draftEditor.replaceText({ start: 2, end: 3 }, '/ag'))
  shell.submit('queue', 'click')
  assert.deepEqual(calls, ['adjudicate /ag\t替换'])
})

test('a held inline word can move to the start across edits and remounts without becoming a command', () => {
  const f = fixture()
  let saved = ''
  f.shell.bindDraftPersistence((draft: unknown) => {
    saved = JSON.stringify(draft)
  })
  f.edit('Read /goal review')
  assert.deepEqual(f.shell.draftSnapshot, { text: 'Read /goal review', references: [] })
  assert.deepEqual(JSON.parse(saved).agHeldInline, [5])
  // Backspace through the space first, then remove the preceding word.
  assert.ok(f.shell.draftEditor.replaceText({ start: 4, end: 5 }, ''))
  assert.deepEqual(JSON.parse(saved).agHeldInline, [4])
  const next = fixture('zh')
  next.shell.setDraft(next.parseStoredDraft(JSON.parse(saved)))
  next.shell.bindDraftPersistence((draft: unknown) => {
    saved = JSON.stringify(draft)
  })
  assert.ok(next.shell.draftEditor.replaceText({ start: 0, end: 4 }, ''))
  assert.equal(next.shell.snapshot.draft, '/goal review')
  next.blocked()
  assert.deepEqual(JSON.parse(saved).agHeldInline, [0])
  const exposed = fixture()
  exposed.shell.setDraft(exposed.parseStoredDraft(JSON.parse(saved)))
  exposed.blocked()
  exposed.shell.setDraft(exposed.parseStoredDraft(JSON.parse(saved)))
  exposed.blocked()
  assert.ok(exposed.shell.draftEditor.replaceText({ start: 0, end: 5 }, ''))
  exposed.shell.paste('/goal')
  exposed.shell.actions.submit()
  assert.deepEqual(exposed.calls, ['adjudicate /goal review'])
})

test('deleting a leading marker cannot promote a second held slash word', () => {
  const f = fixture()
  f.edit('/goal /export')
  assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: 2 }, ''))
  assert.equal(f.shell.snapshot.draft, '/export')
  f.blocked()
})

for (const name of ['goal', 'ag', 'ag-auto', 'export', 'compact', '0-day', '9', 'a_b', '目标'])
  test('the held slash survives name and separator edits through reload /' + name, () => {
    const prefix = 'Read '
    const word = '/' + name
    const f = fixture()
    let saved = ''
    f.shell.bindDraftPersistence((draft: unknown) => {
      saved = JSON.stringify(draft)
    })
    f.edit(prefix + word + ' review')
    const at = prefix.length + word.length
    assert.ok(f.shell.draftEditor.replaceText({ start: at, end: at + 1 }, ''))
    assert.deepEqual(JSON.parse(saved).agHeldInline, [5])
    const g = fixture('zh')
    g.shell.setDraft(g.parseStoredDraft(JSON.parse(saved)))
    const edit = (start: number, end: number, value: string) =>
      assert.ok(g.shell.draftEditor.replaceText({ start, end }, value))
    edit(at, at, ' ')
    edit(0, 5, '')
    assert.equal(g.shell.snapshot.draft, word + ' review')
    g.shell.addAttachments(['image'])
    g.blocked()
    edit(1, word.length, '')
    g.blocked()
    const suffix = 'other-name/x'
    edit(1, 1, suffix)
    g.blocked()
    edit(1, 1 + suffix.length, 'goal')
    assert.equal(g.shell.snapshot.draft, '/goal review')
    assert.equal(g.shell.space(), false)
    g.blocked()
    assert.deepEqual(g.shell.snapshot.attachmentIds, ['image'])
    edit(0, 5, 'read')
    assert.equal(g.shell.snapshot.draft, 'read review')
    assert.deepEqual(g.shell.snapshot.attachmentIds, ['image'])
    assert.equal(g.shell.space(), true)
  })

test('a leading path stays unmarked and cannot confer authority on another slash in a whole write', () => {
  const f = fixture()
  f.edit('/usr/bin/tool /goal review')
  f.shell.actions.submit()
  assert.deepEqual(f.calls, ['adjudicate /usr/bin/tool /goal review'])
  for (const [before, after] of [
    ['/tmp/file /goal review', '/goal next'],
    ['/goal/task /goal review', '/goal']
  ]) {
    const g = fixture()
    g.edit(before)
    g.shell.setDraft(after)
    assert.equal(g.shell.snapshot.draft, after)
    g.blocked()
  }
})

test('a new identical slash does not inherit the old refusal, removing the new one exposes it', () => {
  for (const removeFirst of [true, false]) {
    const f = fixture()
    f.edit('Read /goal')
    const edit = (start: number, end: number, value: string) =>
      assert.ok(f.shell.draftEditor.replaceText({ start, end }, value))
    edit(0, 5, '/goal ')
    assert.equal(f.shell.snapshot.draft, '/goal /goal')
    if (removeFirst) {
      edit(0, 6, '')
      f.blocked()
    } else {
      edit(5, 11, '')
      f.shell.actions.submit()
      assert.deepEqual(f.calls, ['adjudicate /goal'])
    }
  }
})

test('a chip ahead of the slash counts once through storage, caret motion and removal', () => {
  const f = fixture()
  f.edit('📁 看 /goal review')
  const prefix = f.shell.projection.detectText.indexOf('/')
  assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: prefix }, ''))
  assert.ok(
    f.shell.addReferences([{ source: 'reference', ref: '@notes', label: 'notes', clipboardText: '@notes' }])
  )
  f.shell.editor.update(f.end, { discrete: true })
  let saved = ''
  f.shell.bindDraftPersistence((draft: unknown) => {
    saved = JSON.stringify(draft)
  })
  f.shell.persistCurrentDraft()
  assert.deepEqual(JSON.parse(saved).agHeldInline, [2])
  const g = fixture()
  g.shell.setDraft(g.parseStoredDraft(JSON.parse(saved)))
  assert.equal(g.shell.snapshot.draft, '@notes /goal review')
  assert.ok(g.shell.draftEditor.replaceText({ start: 0, end: 2 }, ''))
  g.blocked()
})

test('Undo after a caret move cannot promote held text to a command', async () => {
  const f = fixture()
  f.edit('Read /goal review')
  assert.ok(f.shell.draftEditor.replaceText({ start: 0, end: 5 }, ''))
  f.shell.editor.update(f.end, { discrete: true })
  f.blocked()
  assert.ok(f.shell.draftEditor.insertAsyncText({ start: 0, end: 12 }, 'new text'))
  assert.equal(f.shell.snapshot.draft, 'new text')
  f.shell.editor.dispatchCommand(f.undo, undefined)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(f.shell.snapshot.draft, '/goal review')
  f.blocked()
})

test('reserved editor placeholders cannot disappear and expose a command', () => {
  const { shell, calls } = fixture()
  for (const text of ['\ufffc/goal review', '/ag\ue100', '/compact\ue11d']) {
    assert.equal(editHeld(shell, { text }), false)
    assert.equal(shell.snapshot.draft, '')
  }
  assert.deepEqual(calls, [])
})

test('unrelated text, paths, typed commands and fresh paste retain DSH routing', () => {
  for (const text of ['read /goal review', '$goal review', '5/8', '@"notes a.md"']) {
    const f = fixture()
    f.edit(text)
    assert.deepEqual(f.shell.snapshot.occurrences, [])
    f.shell.actions.submit()
    assert.deepEqual(f.calls, ['prompt ' + text])
  }
  const f = fixture()
  f.edit('/usr/bin/tool')
  assert.deepEqual(f.shell.snapshot.occurrences, [])
  f.shell.setDraft('')
  f.edit('/export')
  f.blocked()
  f.shell.setDraft('')
  f.shell.paste('/export')
  f.shell.actions.submit()
  assert.deepEqual(f.calls, ['adjudicate /export'])
})
