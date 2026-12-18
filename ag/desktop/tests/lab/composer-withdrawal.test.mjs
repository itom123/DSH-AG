// Additional negative controls. Keep the original 25 tests and the strict
// adverse program independently replayable against the exact same fixture.
import test from 'node:test'
import assert from 'node:assert/strict'
import { composerMatrix } from './composer-matrix.mjs'
import { createComposerFixture } from './composer-bridge.mjs'

const selected = s => s.state.rows.find(r => r.selected)
const journal = s => s.attempts.filter(a => ['commands', 'prompts', 'choices'].includes(a.key))
function unchanged(before, after) {
  assert.equal(after.edit, null)
  for (const key of ['draft', 'draftRev', 'occurrences', 'detectText', 'detectCaret', 'claim'])
    assert.deepEqual(after.state[key], before.state[key], key)
  assert.deepEqual(journal(after), [])
  assert.equal(after.totals.denials, 0)
}

async function run(locale, body) {
  const plan = composerMatrix('win32', 'x64', locale)
  const trial = plan.trials.find(t => t.id === '02')
  const f = createComposerFixture(plan.platform, plan.arch, locale)
  const step = async (op, ...args) => {
    f[op](...args)
    return f.settle()
  }
  try {
    f.prepare(trial.index, plan.catalog, trial.setup)
    const initial = await f.settle()
    assert.equal(initial.totals.skills, 1)
    await body(f, step)
    const end = await f.drain()
    assert.equal(end.totals.commands + end.totals.prompts + end.totals.choices, 0)
  } finally {
    f.dispose()
  }
}

for (const locale of ['en', 'zh']) {
  for (const prefix of ['$', '/']) {
    const query = prefix + 'refra'
    test(locale + ' ' + query + ' withdraw before promise jobs, no stale Enter or speculative reads', () =>
      run(locale, async (f, step) => {
        const open = await step('input', query)
        assert.equal(selected(open).name, 'reframe')
        assert.equal(f.gesture('skill-row', 'inspect').options.length, 1)
        f.change('remove')
        const immediate = f.gesture('skill-row', 'inspect')
        assert.notEqual(immediate.status, 'ready')
        assert.deepEqual(immediate.options, [])
        const removed = await f.settle()
        assert.ok(removed.settled)
        assert.deepEqual(removed.state.rows, [])
        unchanged(open, removed)
        for (const stroke of ['Enter', '229+Enter', 'compositionend+Enter']) {
          const ime = await step('gesture', 'ime', stroke)
          assert.equal(ime.composition.trusted, false)
          unchanged(open, ime)
        }
        unchanged(open, await step('gesture', 'hold', 'Enter'))
        unchanged(open, await step('press', 'Enter'))
        const idle = await step('change', 'plugin')
        assert.deepEqual(idle.totals, open.totals)
        const next = await step('input', ' ' + prefix + 'brief')
        assert.equal(next.totals.skills, 2)
        assert.equal(selected(next).name, 'brief')
        assert.equal((await step('press', 'Tab')).edit.accepted, true)
      })
    )

    test(
      locale + ' ' + query + ' retired MenuView callback cannot pick the same name at the same index',
      () =>
        run(locale, async (f, step) => {
          const original = await step('input', query)
          const row = selected(original)
          assert.equal(row.name, 'reframe')
          await step('gesture', 'skill-row', 'retain')
          await step('change', 'hold-skills')
          const changed = await step('change', 'plugin')
          unchanged(original, changed)
          assert.equal(changed.totals.skills, 1)
          const pending = await step('input', ' ' + query)
          assert.equal(pending.settled, false)
          unchanged(pending, await step('press', 'Enter'))
          const current = await step('change', 'release-old-list')
          assert.equal(current.totals.skills, 2)
          assert.equal(selected(current).name, row.name)
          assert.equal(selected(current).index, row.index)
          assert.notEqual(selected(current).description, row.description)
          const stale = await step('gesture', 'skill-row', 'previous')
          unchanged(current, stale)
          assert.deepEqual(stale.state, current.state)
          await step('gesture', 'skill-row', 'retain')
          const fresh = await step('gesture', 'skill-row', 'previous')
          assert.equal(fresh.edit.accepted, true)
          assert.equal(fresh.edit.reference.ref, '/reframe')
          assert.equal(fresh.state.occurrences.length, 1)
        })
    )

    test(locale + ' ' + query + ' delayed list cannot displace a reappearing provider', () =>
      run(locale, async (f, step) => {
        await step('change', 'hold-skills')
        await step('change', 'plugin')
        const pending = await step('input', query)
        const old = pending.attempts.at(-1)
        assert.equal(old.status, 'pending')
        assert.equal(old.key, 'skills')
        const removed = await step('change', 'remove')
        unchanged(pending, removed)
        assert.deepEqual(removed.state.rows, [])
        await step('change', 'allow-new-list')
        await step('change', 'restore-skill')
        const fresh = await step('input', ' ' + query)
        assert.equal(selected(fresh).description, 'provider 4')
        const late = await step('change', 'release-old-list')
        assert.ok(late.settled)
        assert.equal(late.attempts[old.ordinal - 1].aborted, true)
        assert.deepEqual(late.state, fresh.state)
        unchanged(fresh, late)
        assert.equal(late.totals.skills, 3)
        const pick = await step('press', 'Enter')
        assert.equal(pick.edit.accepted, true)
        assert.equal(pick.edit.reference.ref, '/reframe')
      })
    )

    test(locale + ' ' + query + ' resets do not redirect Enter to a submission', async () => {
      for (const change of ['preset', 'reconnect', 'workspace'])
        await run(locale, async (f, step) => {
          const open = await step('input', query)
          assert.equal(selected(open).source, 'skill')
          f.change(change)
          f.press('Enter')
          const interrupted = await f.settle()
          unchanged(open, interrupted)
          assert.deepEqual(interrupted.state.rows, [])
          unchanged(open, await step('press', 'Enter'))
          const next = await step('input', ' ' + prefix + (change === 'workspace' ? 'other' : 'brief'))
          assert.equal(selected(next).name, change === 'workspace' ? 'other' : 'brief')
          assert.equal(next.totals.skills, 2)
          assert.equal((await step('press', 'Enter')).edit.accepted, true)
        })
    })
  }
}

test('a withdrawn slash skill cannot redirect Enter to an adjacent command', () =>
  run('en', async (f, step) => {
    const open = await step('input', '/')
    assert.equal(selected(open).source, 'command')
    const skill = await step('press', 'ArrowUp')
    assert.equal(selected(skill).source, 'skill')
    const changed = await step('change', 'plugin')
    assert.equal(changed.state.menu, 'closed')
    unchanged(skill, await step('press', 'Enter'))
    unchanged(skill, await step('press', 'Escape'))
    const fresh = await step('input', 'compact')
    assert.equal(selected(fresh).name, 'compact')
    assert.equal((await step('press', 'Tab')).edit.event, 'slash/input-insert-text')
  }))

for (const text of ['@ab', '/compact', '/']) {
  test('skill withdrawal preserves other sources at ' + text, () =>
    run('en', async (f, step) => {
      const open = await step('input', text)
      assert.notEqual(selected(open).source, 'skill')
      const changed = await step('change', 'remove')
      unchanged(open, changed)
      assert.deepEqual(selected(changed), selected(open))
      assert.deepEqual(changed.totals, open.totals)
      assert.ok(!changed.state.rows.some(r => r.source === 'skill'))
      assert.equal((await step('press', 'Tab')).edit.accepted, true)
    })
  )
}
