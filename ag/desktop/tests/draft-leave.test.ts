// Leaving a Session between Enter and the Host's answer (review state-renew14,
// F2): the answer's draft must still reach DSH's own storage, so the client
// state mirror cannot bring an accepted message back after a close or crash.
// The DSH side runs the staged bindDraftPersistence and DSH's own publish()
// and persistCurrentDraft(), both cut from the pinned conversation client.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { transform } from 'esbuild'
import { resumeDraft } from '../src/native/drafts.ts'

import { stock, entry, staged, mount, session, tick, type Draft, type Writer } from './draft-leave-kit.ts'

test('the staged conversation client keeps a left Session’s draft writer until its send settles', async () => {
  assert.equal(createHash('sha256').update(stock).digest('hex'), entry[1])
  const upstream = 'return()=>{if(this.persistDraft===write)this.persistDraft=void 0}}'
  assert.equal(stock.split('bindDraftPersistence(write){this.persistDraft=write;' + upstream).length, 2)
  assert.equal(staged.split(upstream).length, 1)
  assert.equal(
    staged.split('bindDraftPersistence(write){return(function keepDraftWriter(shell, write) {').length,
    2
  )
  await transform(staged, { loader: 'js', format: 'esm' })
  // What the fix relies on in the pinned client: a mounted view binds the
  // store writer and unbinds it on unmount; publish() notifies the input
  // state's subscribers, then writes a changed draft; an attempt owns the
  // draft in exactly these phases; an accepted send commits (clears) the draft.
  for (const fact of [
    'const unbindDraftPersistence=bindDraftPersistence(actions.setDraft);inputActions.persistDraft();return()=>{unbindDraftPersistence()}',
    'this.state=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)(this.compose());',
    'publish(){const next=this.compose();this.state.set(next);const draft=this.draftSnapshot;if(draft!==this.lastPublishedDraft){this.lastPublishedDraft=draft;this.persistDraft?.(draft)}}',
    'function frozen(phase){return phase===`adjudicating`||phase===`submitting`||phase===`sending`}',
    'const effects=ev.ok?[{type:`commit-draft`,retainSuffixOf:null}]:[];',
    'case`commit-draft`:this.commitDraft(fx.retainSuffixOf);return}'
  ])
    assert.equal(staged.split(fact).length, 2, fact)
})

// A Conversation store writer: DSH's actions.setDraft persists every call.
function store() {
  const writes: Draft[] = []
  const write: Writer = draft => void writes.push(draft)
  return { writes, write }
}
test('a message accepted after its Session was left stores the emptied draft once, then unbinds', async () => {
  const a = session()
  const { writes, write } = store()
  const leave = mount(a, write)
  a.edit('Sent then left')
  a.enter()
  writes.length = 0
  leave()
  // Nothing is written while the Host has not answered.
  assert.equal(writes.length, 0)
  a.accept()
  assert.deepEqual(writes, [{ text: '', references: [] }])
  await tick()
  // Unmounted again: later changes wait for the view, as upstream.
  assert.equal(a.persistDraft, undefined)
  assert.equal(a.listeners.size, 0)
  a.edit('Appended while away')
  assert.equal(writes.length, 1)
})

test('a refused, failed or cancelled send leaves the stored draft as it was', async () => {
  for (const end of ['refuse', 'dispose'] as const) {
    const a = session()
    const { writes, write } = store()
    const leave = mount(a, write)
    a.edit('Kept for correction')
    a.enter()
    writes.length = 0
    leave()
    a[end]()
    assert.deepEqual(writes, [], end)
    await tick()
    assert.equal(a.persistDraft, undefined, end)
    assert.equal(a.listeners.size, 0, end)
  }
})

test('leaving with no send in flight unbinds at once, exactly as upstream', async () => {
  for (const phase of ['plain', 'claimed'] as const) {
    const a = session()
    const { writes, write } = store()
    const leave = mount(a, write)
    a.edit(phase === 'claimed' ? '/review ' : 'Typed only', phase === 'claimed' ? '/review' : undefined)
    if (phase === 'claimed') a.enter('claimed')
    writes.length = 0
    leave()
    assert.equal(a.persistDraft, undefined)
    assert.equal(a.listeners.size, 0)
    a.edit('Changed while away')
    assert.deepEqual(writes, [])
  }
})

test('returning before the answer keeps the view’s writer; edits after it are the view’s to store', async () => {
  const a = session()
  const { writes, write } = store()
  // DSH's bound actions keep one identity for the store's lifetime.
  const first = mount(a, write)
  a.edit('Same writer twice')
  a.enter()
  first()
  const second = mount(a, write)
  a.accept()
  await tick()
  // The first unmount's release did not unbind the view that is back.
  assert.equal(typeof a.persistDraft, 'function')
  a.edit('Typed after returning')
  assert.deepEqual(
    writes.map(draft => draft.text),
    ['', 'Same writer twice', 'Same writer twice', '', 'Typed after returning']
  )
  second()
  assert.equal(a.persistDraft, undefined)
})

test('leaving twice before the answer still writes the answer once and then unbinds', async () => {
  const a = session()
  const { writes, write } = store()
  const first = mount(a, write)
  a.edit('Left, back, left again')
  a.enter()
  first()
  const second = mount(a, write)
  second()
  writes.length = 0
  a.accept()
  assert.deepEqual(writes, [{ text: '', references: [] }])
  await tick()
  assert.equal(a.persistDraft, undefined)
  assert.equal(a.listeners.size, 0)
})

test('a command accepted after leaving keeps only what DSH retains, and other Sessions are untouched', async () => {
  const a = session(),
    b = session()
  const storeA = store(),
    storeB = store()
  const leaveA = mount(a, storeA.write)
  mount(b, storeB.write)
  b.edit('Unrelated draft in B')
  a.edit('/review the plan', '/review')
  a.enter('adjudicating')
  a.enter('submitting')
  storeA.writes.length = 0
  storeB.writes.length = 0
  leaveA()
  a.accept('then this')
  assert.deepEqual(storeA.writes, [{ text: 'then this', references: [] }])
  assert.deepEqual(storeB.writes, [])
  assert.equal(b.draftSnapshot.text, 'Unrelated draft in B')
  await tick()
  assert.equal(a.persistDraft, undefined)
  assert.equal(typeof b.persistDraft, 'function')
})

// ---- the AG composer's draft subscription (src/native/drafts.ts)

type State = {
  draft: string
  draftRev: number
  phase: string
  attachmentIds: string[]
  occurrences: unknown[]
}
function composer(saved = '') {
  let state: State = { draft: '', draftRev: 0, phase: 'plain', attachmentIds: [], occurrences: [] }
  const listeners = new Set<() => void>()
  const update = (part: Partial<State>) => {
    state = { ...state, ...part, draftRev: state.draftRev + 1 }
    for (const listener of [...listeners]) listener()
  }
  const writes: string[] = []
  const warnings: string[] = []
  let settled = 0,
    statusListeners = 0
  let tell: (status: { active: boolean; unsaved: string[] }) => void = () => {}
  const mount = (refuse = false) =>
    resumeDraft(
      {
        state: {
          getSnapshot: () => state,
          subscribe(fn) {
            listeners.add(fn)
            return () => void listeners.delete(fn)
          }
        },
        setDraft: text => update({ draft: text })
      },
      async () => saved,
      async text => {
        writes.push(text)
        if (refuse) throw Error('refused')
      },
      () => warnings.push('warn'),
      {
        id: 'ses_1',
        status: listener => {
          statusListeners++
          tell = listener
          listener({ active: true, unsaved: [] })
          return () => {
            statusListeners--
            if (tell === listener) tell = () => {}
          }
        },
        settled: () => void settled++
      }
    )
  return {
    update,
    mount,
    writes,
    warnings,
    listeners,
    tell: (unsaved: string[]) => tell({ active: true, unsaved }),
    get settled() {
      return settled
    },
    get statusListeners() {
      return statusListeners
    }
  }
}

test('a composer left during a send reads the settled draft at once, then stops', async () => {
  for (const outcome of ['accepted', 'refused'] as const) {
    const c = composer()
    const leave = c.mount()
    await tick()
    c.update({ draft: 'Sent then left' })
    c.update({ phase: 'sending' })
    c.writes.length = 0
    leave()
    // No notices from a composer that is gone, before or after the answer.
    assert.equal(c.statusListeners, 0)
    c.tell(['ses_1'])
    assert.equal(c.settled, 0)
    if (outcome === 'accepted') c.update({ phase: 'plain', draft: '' })
    else c.update({ phase: 'plain' })
    assert.equal(c.settled, 1, outcome)
    // An accepted send empties the plain copy; a refused one keeps it.
    assert.deepEqual(c.writes, outcome === 'accepted' ? [''] : [], outcome)
    assert.equal(c.listeners.size, 0, outcome)
    c.update({ draft: 'Not this composer’s any more' })
    assert.equal(c.settled, 1)
    assert.deepEqual(c.warnings, [])
  }
})

test('a composer left outside a send stops at once, and a returning one takes over', async () => {
  const c = composer()
  const first = c.mount()
  await tick()
  c.update({ draft: 'Typed' })
  first()
  assert.equal(c.listeners.size, 0)
  assert.equal(c.settled, 0)
  // Left during a send, then back before the answer: both read the answer once.
  const second = c.mount()
  await tick()
  c.update({ phase: 'sending' })
  second()
  const third = c.mount()
  await tick()
  c.writes.length = 0
  c.update({ phase: 'plain', draft: '' })
  assert.equal(c.settled, 2)
  assert.ok(c.writes.every(text => text === ''))
  assert.equal(c.listeners.size, 1)
  third()
  assert.equal(c.listeners.size, 0)
})

test('a composer left during a send never restores, and a failed write does not warn', async () => {
  // The plain-text read is still pending when the Session is left.
  const c = composer('Older plain-text copy')
  const leave = c.mount(true)
  c.update({ draft: 'Quick send' })
  c.update({ phase: 'sending' })
  leave()
  await tick()
  c.update({ phase: 'plain', draft: '' })
  await tick()
  assert.equal(c.settled, 1)
  assert.deepEqual(c.writes, [''])
  assert.deepEqual(c.warnings, [])
  assert.equal(c.listeners.size, 0)
})
