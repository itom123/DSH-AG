// AG editor operations only. Real Host claim/return/restart coverage stays held.
import assert from 'node:assert/strict'
import test from 'node:test'
import { editHeld, heldPrefix, markHeldPrefix } from '../src/native/held-drafts.mjs'

function editor(overrides = {}) {
  const state = { phase: 'plain', draft: '', attachmentIds: [], occurrences: [], ...overrides }
  const writes: Array<string | { text: string; references: Array<{ source: string }> }> = []
  const notices: string[] = []
  let focuses = 0
  const input = {
    state: { getSnapshot: () => state },
    canInsertReferences: () => true,
    setDraft(value: string | { text: string; references: Array<{ source: string }> }) {
      writes.push(value)
      // A recording editor acknowledges writes; it makes no admission decisions.
      state.draft = typeof value === 'string' ? value : value.text
    },
    notify(_kind: string, message: string) { notices.push(message) },
    focus() { focuses++ }
  }
  return { state, input, writes, notices, focused: () => focuses }
}

test('AG held edit writes ordinary text only to an empty editable composer', () => {
  const f = editor()
  assert.equal(editHeld(f.input, { text: 'review these words' }), true)
  assert.deepEqual(f.writes, ['review these words'])
  assert.equal(f.focused(), 1)
  assert.deepEqual(f.notices, [])
})

test('AG held edit preserves occupied, claimed and attachment-bearing editors', () => {
  for (const state of [
    { draft: 'keep me' }, { phase: 'claimed' }, { claim: {} },
    { attachmentIds: ['image'] }, { occurrences: [{ source: 'skill' }] }
  ]) {
    const f = editor(state)
    assert.equal(editHeld(f.input, { text: 'held' }), false)
    assert.deepEqual(f.writes, [])
    assert.equal(f.focused(), 0)
  }
})

test('AG held edit rejects reserved placeholder characters before any editor write', () => {
  for (const text of ['/goal\uE100', '/compact\uE11D', 'a\uFFFCb']) {
    const f = editor()
    assert.equal(editHeld(f.input, { text }), false)
    assert.deepEqual(f.writes, [])
  }
})

test('AG held prefix remains unresolved and cannot claim an overlapping reference', () => {
  const draft = { text: '/goal review', references: [] }
  markHeldPrefix(draft, heldPrefix)
  assert.deepEqual(draft.references, [{
    source: heldPrefix, ref: 'unresolved', offset: 0, length: 5,
    label: '/goal', clipboardText: '/goal', invalid: true
  }])
  const existing = { text: '/goal review', references: [{ offset: 0, source: 'existing' }] }
  markHeldPrefix(existing, heldPrefix)
  assert.deepEqual(existing.references, [{ offset: 0, source: 'existing' }])
})
