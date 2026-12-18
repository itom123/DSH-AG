// Exercise the library's navigation and delivery actions without mounting JSX
// or opening real sessions. All waits resolve from fixed, in-memory values.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { language, setLanguage, tr } from '../src/i18n.ts'
import { unsentRequest, type DraftMirror } from '../src/main/client-state.ts'
import { handoffText, lastText, mainThread, threadTree, type Directory } from '../src/native/threads.ts'

const library = readFileSync(new URL('../src/native/library.jsx', import.meta.url), 'utf8').replaceAll(
  '\r',
  ''
)
function section(start: string, end: string) {
  const at = library.indexOf(start)
  const until = library.indexOf(end, at)
  assert.ok(at >= 0 && until > at, start)
  return library.slice(at, until)
}

const actions = [
  section('const listeners = new Set()', 'const forkWarnings ='),
  section('function target(id)', 'async function loadBranch('),
  section('function excerpt(id)', 'function Preview('),
  section('function close() {', '    return ('),
  'const onClose = close',
  'return { view, present, close, current: () => request, pick() {',
  'const initial = request, list = state()',
  'let selected',
  'const useState = () => [undefined, value => selected = value]',
  section('const source = initial.id', 'const [pending, loading]'),
  'choose("T")',
  'return { source, selected, error: initial.error, quote: source && excerpt(source) }',
  '}, deliver(draft, note, quote, source, sourceView, sourceGeneration, placed, choice) {',
  section('const p = useProfile()', 'async function prepare(binding)'),
  section('const invalid =', '    return (\n      <section className="ag-transfer">'),
  'return deliver(draft, choice)',
  '} }'
].join('\n')

function fixture(mode: 'seeded' | 'inactive' | 'missing' | 'silent' | 'throws' = 'inactive') {
  const list: Directory = {
    byId: {
      B: { id: 'B', displayTitle: 'Current', retainedBy: { mainView: 1 } },
      P: { id: 'P', displayTitle: 'Parent' },
      N: { id: 'N', displayTitle: 'Child', origin: 'subagent', parentId: 'P' },
      T: { id: 'T', displayTitle: 'Target' }
    },
    projectionsBySession: {}
  }
  const f = {
    list,
    generation: {},
    error: '',
    saved: '',
    reads: 0,
    subscriptions: 0,
    removals: 0,
    draft: '',
    rev: 1,
    phase: 'plain',
    placed: false,
    detached: false,
    attachmentIds: [] as string[],
    occurrences: [] as string[],
    writes: [] as string[],
    sends: [] as string[],
    replies: [] as string[][],
    admitted: 0,
    accepted: true,
    opened: [] as string[],
    onPrepare() {},
    onRead() {},
    onWrite(): void | Promise<void> {},
    onAdmit() {},
    onReceipt(): void | Promise<void> {},
    onReply(): void | Promise<void> {},
    onOpen() {},
    onAccepted() {}
  }
  const mirror: DraftMirror = {
    active: mode === 'seeded',
    holds() {},
    settle() {},
    save: async () => assert.fail('No forced save'),
    status(listener) {
      f.subscriptions++
      if (mode === 'throws') throw Error('status unavailable')
      if (mode !== 'silent' && typeof listener === 'function')
        listener({ active: mode === 'seeded', unsaved: [] })
      return () => {
        f.removals++
      }
    }
  }
  async function legacy(operation: string, { id, text }: { id: unknown; text: unknown }) {
    assert.equal(operation, 'unsent')
    assert.equal(id, 'T')
    if (text === undefined) {
      f.reads++
      f.onRead()
      return f.saved
    }
    assert.ok(typeof text === 'string')
    f.writes.push('mirror')
    await f.onWrite()
    if (Buffer.byteLength(text, 'utf8') > 65536) throw Error('limit')
    f.saved = text
  }
  const input = {
    state: {
      getSnapshot: () => ({
        draft: f.draft,
        draftRev: f.rev,
        phase: f.phase,
        attachmentIds: f.attachmentIds,
        occurrences: f.occurrences
      })
    },
    setDraft(text: string) {
      f.writes.push('set')
      f.draft = text
      f.rev++
    },
    persistDraft: () => f.writes.push('persist')
  }
  const session = { sessionId: 'T', getSnapshot: () => ({ openState: 'open' }) }
  const binding = { session, ctx: {} }
  const ref: { current: { binding: typeof binding } | null } = { current: { binding } }
  const info = { selection: { provider: 'ag-1', model: 'M' } }
  const records = [{}]
  const deps = {
    tr,
    mainThread,
    handoffText,
    lastText,
    state: () => list,
    sessions: {
      subagentAddress: () => undefined,
      refreshProjections: () => {},
      refresh: () => {},
      binding(id: string) {
        if (id === 'T') return f.detached ? undefined : binding
        const message = { content: [{ type: 'text', text: 'Answer ' + id }] }
        const event = { type: 'assistant/message', data: { message } }
        return { eventSource: { getSnapshot: () => ({ entries: [{ type: 'event', event }] }) } }
      }
    },
    uiWorkspace: {
      openSession(id: string) {
        f.opened.push(id)
        f.onOpen()
      }
    },
    ctx: {
      get: () => ({ generation: { getSnapshot: () => f.generation } }),
      conversation: { input: { for: () => input } }
    },
    ref,
    item: { id: 'T' },
    info,
    prepare() {
      f.onPrepare()
      return info
    },
    busy: false,
    error: '',
    markPlaced: (value: boolean) => (f.placed = value),
    progress: undefined,
    lock: { current: false },
    useProfile: () => ({}),
    fail: (error: string) => (f.error = error),
    wait() {},
    review() {},
    read: (x: unknown) => x,
    api: {
      draftStatus: mode === 'missing' ? undefined : mirror.status,
      unsent: (id: string, text?: string) => unsentRequest(mirror, legacy, id, text),
      replyTo(...args: string[]) {
        f.replies.push(args)
        return Promise.resolve(f.onReply())
      }
    },
    realmAdmissions: () => ({ snapshot: () => ({ records }) }),
    async handoffOnce(
      target: unknown,
      text: string,
      _: unknown,
      confirmed: boolean,
      guard: { active: () => boolean; prior: unknown }
    ) {
      assert.equal(target, session)
      assert.equal(confirmed, false)
      assert.equal(guard.prior, records)
      f.onAdmit()
      if (!guard.active()) return { error: { code: 'ag/admission-cancelled' } }
      f.sends.push(text)
      await f.onReceipt()
      if (!f.accepted) return { ok: false }
      f.admitted++
      f.onAccepted()
      return { ok: true }
    }
  }
  const panel = new Function(...Object.keys(deps), actions)(...Object.values(deps))
  panel.present()
  const startView = mainThread(list)
  const startGeneration = f.generation
  return Object.assign(f, {
    panel,
    unmount() {
      ref.current = null
    },
    deliver: (draft = true, note = 'Review', quote = '', source = 'B'): Promise<void> =>
      panel.deliver(draft, note, quote, source, startView, startGeneration, f.placed),
    switchView() {
      delete list.byId.B.retainedBy
      list.byId.P.retainedBy = { mainView: 1 }
    }
  })
}

test('a failed child or graph open never selects the projection parent as the source', async () => {
  const f = fixture()
  await f.panel.view('N', 'P')
  const pick = f.panel.pick()
  assert.equal(pick.error, tr('子会话尚未载入，请刷新父会话。'))
  assert.equal(pick.source, 'B')
  assert.equal(pick.quote, 'Answer B')
  assert.deepEqual(
    threadTree(f.list, [], '', pick.source).map(r => r.id),
    ['B']
  )
  assert.deepEqual(f.opened, [])
  await f.deliver(false, 'Review', pick.quote, pick.source)
  assert.deepEqual(f.replies, [['T', 'B']])
})

test('a missing graph session with no main view offers no source', async () => {
  const f = fixture()
  delete f.list.byId.B.retainedBy
  await f.panel.view('missing', 'P')
  assert.equal(f.panel.pick().source, undefined)
})

test('the destination choice keeps the original source, view and generation across refreshes', () => {
  const f = fixture()
  f.panel.present()
  const { selected } = f.panel.pick()
  f.switchView()
  assert.equal(f.panel.pick().source, 'P')
  assert.deepEqual(selected, { id: 'T', source: 'B', view: 'B', generation: f.generation })
  assert.equal(selected.generation, f.generation)
})

test('an explicitly chosen source can be different from the main view', async () => {
  const f = fixture()
  f.panel.present('P')
  const { source, quote } = f.panel.pick()
  assert.equal(source, 'P')
  assert.equal(quote, 'Answer P')
  await f.deliver(false, 'Review', quote, source)
  assert.deepEqual(f.sends, [handoffText('Review', quote)])
  assert.deepEqual(f.replies, [['T', 'P']])
})

for (const when of ['before', 'onPrepare', 'onRead', 'onAdmit'] as const) {
  test('reject a change of main view at ' + when, async () => {
    const f = fixture()
    if (when === 'before') f.switchView()
    else f[when] = f.switchView
    await f.deliver(when === 'onRead')
    assert.deepEqual([f.writes, f.sends, f.replies, f.opened], [[], [], [], []])
    assert.match(f.error, /会话已切换/)
  })
}

test('a replacement connection during the draft read cannot receive the text', async () => {
  const f = fixture()
  f.onRead = () => (f.generation = {})
  await f.deliver()
  assert.deepEqual(f.writes, [])
  assert.match(f.error, /会话已切换/)
})

test('a replaced target binding during the draft read cannot receive the text', async () => {
  const f = fixture()
  f.onRead = () => (f.detached = true)
  await f.deliver()
  assert.deepEqual(f.writes, [])
  assert.equal(f.error, tr('目标会话尚未就绪或只读。'))
})

test('a new connection cannot inherit a reply edge or navigation after acceptance', async () => {
  const f = fixture()
  f.onAccepted = () => (f.generation = {})
  await f.deliver(false)
  assert.deepEqual(f.sends, ['Review'])
  assert.deepEqual([f.replies, f.opened], [[], []])
  assert.equal(f.error, '')
})

test('saved, busy, live, attached and revised drafts are left alone', async () => {
  for (const change of [
    { saved: 'kept' },
    { phase: 'sending' },
    { draft: 'kept' },
    { attachmentIds: ['A'] },
    { occurrences: ['reference'] },
    { rev: 2 }
  ]) {
    const f = fixture()
    f.onRead = () => Object.assign(f, change)
    await f.deliver()
    assert.deepEqual(f.writes, [])
    assert.equal(f.error, tr('目标已有草稿，已保留。请先处理原草稿。'))
  }
})

const near = '文'.repeat(21845)
test('a seeded mirror accepts larger drafts, reads old copies and never forces a plain write', async () => {
  for (const note of [near + '文', '文'.repeat(24000)]) {
    const f = fixture('seeded')
    await f.deliver(true, note)
    assert.ok(f.draft === note)
    assert.deepEqual([f.subscriptions, f.removals, f.reads], [1, 1, 1])
    assert.deepEqual(f.writes, ['set', 'persist'])
    assert.deepEqual(f.opened, ['T'])
  }
  const over = fixture('seeded')
  await over.deliver(true, '文'.repeat(24001))
  assert.deepEqual([over.subscriptions, over.reads, over.writes, over.sends], [0, 0, [], []])
})

test('seeded oversized drafts still respect an older plain copy or a concurrent edit', async () => {
  for (const changed of [false, true]) {
    const f = fixture('seeded')
    if (changed) f.onRead = () => f.rev++
    else f.saved = 'Older copy'
    await f.deliver(true, near + '文')
    assert.equal(f.error, tr('目标已有草稿，已保留。请先处理原草稿。'))
    assert.deepEqual([f.reads, f.writes, f.opened], [1, [], []])
    assert.equal(f.saved, changed ? '' : 'Older copy')
  }
})

test('inactive or unavailable status keeps the framed limit and disposes synchronous listeners', async () => {
  for (const mode of ['inactive', 'missing', 'silent', 'throws'] as const) {
    const f = fixture(mode)
    await f.deliver(true, near + '文')
    assert.match(f.error, /65,536/)
    assert.deepEqual([f.reads, f.writes, f.sends], [0, [], []])
    assert.equal(f.subscriptions, mode === 'missing' ? 0 : 1)
    assert.equal(f.removals, mode === 'inactive' || mode === 'silent' ? 1 : 0)
  }
})

test('65,535 and 65,536 bytes fit exactly, 65,537 and 65,538 fail before mutation', async () => {
  for (const note of [near, near + 'a', near + '文', near + 'ab']) {
    const f = fixture()
    await f.deliver(true, note)
    if (Buffer.byteLength(note) <= 65536) {
      assert.equal(f.subscriptions, 0)
      assert.ok(f.draft === note && f.saved === note)
      assert.deepEqual(f.opened, ['T'])
    } else {
      assert.deepEqual(f.writes, [])
      assert.match(f.error, /65,536/)
    }
    assert.deepEqual([f.sends, f.replies], [[], []])
  }
})

for (const locale of ['zh', 'en'] as const) {
  test(locale + ' counts quote framing, line prefixes and surrogate pairs only for drafts', async t => {
    const previous = language()
    t.after(() => setLanguage(previous))
    setLanguage(locale)
    const quote = 'first\n😀\nlast'
    const base = '文'.repeat(21780)
    const note = base + 'a'.repeat(65536 - Buffer.byteLength(handoffText(base, quote)))
    const ok = fixture()
    await ok.deliver(true, note, quote)
    assert.equal(Buffer.byteLength(ok.draft), 65536)
    assert.ok(ok.draft.endsWith('> first\n> 😀\n> last') && ok.saved === ok.draft)
    const large = fixture()
    await large.deliver(true, note + 'a', quote)
    assert.deepEqual(large.writes, [])
    assert.match(large.error, locale === 'en' ? /shorten/i : /缩短/)
    await large.deliver(false, note + 'a', quote)
    assert.ok(large.sends.length === 1 && large.sends[0] === handoffText(note + 'a', quote))
    assert.deepEqual(large.writes, [])
    assert.deepEqual(large.replies, [['T', 'B']])
    assert.equal(large.subscriptions, 1)
    const seeded = fixture('seeded')
    await seeded.deliver(true, note + 'a', quote)
    assert.ok(seeded.draft === large.sends[0])
    assert.deepEqual(seeded.writes, ['set', 'persist'])
  })

  test(locale + ' distinguishes a failed device copy after placement from a rejected draft', async t => {
    const previous = language()
    t.after(() => setLanguage(previous))
    setLanguage(locale)
    const f = fixture()
    f.onWrite = () => {
      throw Error('limit')
    }
    await f.deliver()
    assert.equal(f.draft, 'Review')
    assert.deepEqual(f.writes, ['set', 'persist', 'mirror'])
    assert.deepEqual([f.sends, f.replies, f.opened], [[], [], []])
    assert.match(f.error, locale === 'en' ? /destination.*not sent.*check/i : /目标输入框.*未发送.*核对/)
    assert.equal(f.placed, true)
    await f.deliver(false)
    assert.deepEqual(f.sends, [])
  })
}

test('a mirror refusal never rolls back a newer composer edit', async () => {
  const f = fixture()
  f.onWrite = () => {
    f.draft = 'Newer edit'
    throw Error('limit')
  }
  await f.deliver()
  assert.equal(f.draft, 'Newer edit')
  assert.deepEqual(f.writes, ['set', 'persist', 'mirror'])
  assert.equal(f.placed, true)
})

// Resolve a single receipt or acknowledgement explicitly, without clocks or polling.
function hold() {
  let enter!: () => void
  let release!: () => void
  const reached = new Promise<void>(resolve => (enter = resolve))
  const pending = new Promise<void>(resolve => (release = resolve))
  return {
    reached,
    release,
    wait() {
      enter()
      return pending
    }
  }
}

for (const step of ['onReceipt', 'onReply', 'onWrite'] as const) {
  test('closing and reopening during ' + step + ' leaves the new preview alone', async () => {
    const f = fixture()
    const gate = hold()
    f[step] = gate.wait
    const draft = step === 'onWrite'
    const done = f.deliver(draft)
    await gate.reached
    f.panel.close()
    f.unmount()
    f.switchView()
    f.panel.present('P')
    const next = f.panel.current()
    gate.release()
    await done
    assert.equal(f.panel.current(), next)
    assert.deepEqual(f.opened, [])
    assert.equal(f.admitted, draft ? 0 : 1)
    assert.deepEqual(f.sends, draft ? [] : ['Review'])
    assert.deepEqual(f.replies, draft ? [] : [['T', 'B']])
    if (draft) assert.equal(f.saved, 'Review')
  })
}

test('a late acceptance needs the original request, retained preview and view for UI effects', async () => {
  for (const loss of ['close', 'replace', 'unmount', 'switch']) {
    const f = fixture()
    f.onAccepted = () => {
      if (loss === 'close') f.panel.close()
      if (loss === 'replace') f.panel.present('B')
      if (loss === 'unmount') f.unmount()
      if (loss === 'switch') f.switchView()
    }
    const first = f.panel.current()
    await f.deliver(false)
    assert.deepEqual(f.replies, [['T', 'B']])
    assert.deepEqual(f.opened, [], loss)
    if (loss === 'replace') assert.equal(f.panel.current()?.id, 'B')
    else assert.equal(f.panel.current(), loss === 'close' ? undefined : first)
  }
})

test('accepted sends stay locked and open once even if saving the reply shortcut fails', async () => {
  const f = fixture()
  f.onReply = () => {
    throw Error('shortcut unavailable')
  }
  await f.deliver(false)
  await f.deliver(false)
  assert.deepEqual([f.admitted, f.sends, f.replies, f.opened], [1, ['Review'], [['T', 'B']], ['T']])
  assert.equal(f.panel.current(), undefined)
  assert.equal(f.error, '')
})

test('a refused send reports only to its own preview and never navigates', async () => {
  for (const replaced of [false, true]) {
    const f = fixture()
    f.accepted = false
    if (replaced) f.onReceipt = () => f.panel.present('P')
    await f.deliver(false)
    assert.equal(f.error, replaced ? '' : tr('目标未确认收到。请检查原会话后再试。'))
    assert.deepEqual([f.admitted, f.replies, f.opened], [0, [], []])
    assert.ok(f.panel.current())
  }
})

test('a failed post-send open cannot replace a newer request with its error', async () => {
  const f = fixture()
  f.onOpen = () => {
    f.panel.present('P')
    throw Error('open failed')
  }
  await f.deliver(false)
  assert.equal(f.panel.current()?.id, 'P')
  assert.deepEqual([f.admitted, f.sends, f.replies, f.opened], [1, ['Review'], [['T', 'B']], ['T']])
})

test('a failed open still reports to the original user without enabling another send', async () => {
  const f = fixture()
  f.onOpen = () => {
    throw Error('open failed')
  }
  await f.deliver(false)
  assert.equal(f.panel.current()?.error, 'open failed')
  await f.deliver(false)
  assert.deepEqual([f.admitted, f.sends, f.replies, f.opened], [1, ['Review'], [['T', 'B']], ['T']])
})
