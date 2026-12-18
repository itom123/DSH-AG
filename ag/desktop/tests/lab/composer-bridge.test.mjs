// Run directly in a single restricted Node process. The negative product
// probes live separately in composer-adverse.mjs and have a strict exit code.
import test from 'node:test'
import assert from 'node:assert/strict'
import { profileHash, screenWitness } from '../../scripts/qa-customer.mjs'
import { screenChecks, screenFrames } from '../../scripts/qa-screens.mjs'
import { composerMatrix } from './composer-matrix.mjs'
import { driveComposer, meters, zero } from './composer-dsh.mjs'
import { createComposerFixture } from './composer-bridge.mjs'

const routes = ['win32', 'darwin'].flatMap(p =>
  ['en', 'zh'].map(l => composerMatrix(p, p === 'win32' ? 'x64' : 'arm64', l))
)
const [en, zh] = routes
const fixture = p => createComposerFixture(p.platform, p.arch, p.locale)
const base = p => p.trials.find(t => t.id === '02')
const effects = s => s.events.filter(([k]) => meters.indexOf(k) >= 6).map(([k, v]) => [k, v])
const selected = s => s.state.rows.find(r => r.selected)
const ids = s => s.state.occurrences.map(o => o.occurrenceId)

async function exercise(plan, trial, body) {
  const f = fixture(plan)
  const totals = zero()
  let sequence = 0
  async function sample() {
    const s = await f.settle()
    assert.equal(s.sequence, ++sequence)
    assert.equal(s.fixtureSHA, profileHash(JSON.stringify([plan.catalog, trial.setup])))
    assert.ok(s.synthetic && !s.nativeCredit && Object.isFrozen(s) && Object.isFrozen(s.state.references))
    for (const [k, , scope] of s.events) {
      assert.deepEqual(scope, s.scope)
      totals[k]++
    }
    assert.deepEqual(s.totals, totals)
    assert.equal(s.attempts.length, Object.values(totals).reduce((a, b) => a + b) - totals.denials)
    return s
  }
  try {
    f.prepare(trial.index, plan.catalog, trial.setup)
    const start = await sample()
    assert.deepEqual(start.totals, { ...zero(), skills: 1, commandsList: 1, permissions: 1 })
    assert.deepEqual([start.state.draft, start.state.menu, start.settled], ['', 'closed', true])
    async function step(method, value, extra) {
      if (extra === undefined) f[method](value)
      else f[method](value, extra)
      return sample()
    }
    await body({
      input: text => step('input', text),
      key: k => step('press', k),
      change: name => step('change', name),
      gesture: (op, value) => step('gesture', op, value)
    })
    assert.deepEqual(await f.drain(), { sequence: sequence + 1, settled: true, events: [], totals })
    assert.throws(() => f.input('after'), /HOLD/)
  } finally {
    f.dispose()
  }
}

for (const plan of routes) {
  const route = plan.side + '/' + plan.locale
  test(route + ' · quoted file, drill, keyboard pick and separate prompt', async () => {
    await exercise(plan, base(plan), async ({ input, key }) => {
      const first = await input('@')
      assert.equal(selected(first).name, '参考 资料/')
      assert.deepEqual(
        first.events.map(e => e[0]),
        ['files', 'sessions']
      )
      const folder = await key('Tab')
      assert.equal(folder.state.draft, '@"参考 资料/')
      assert.equal(folder.edit.event, 'slash/input-insert-text')
      assert.equal(folder.edit.accepted, true)
      assert.equal(folder.totals.prompts, 0)
      const list = await input('报')
      assert.deepEqual(
        list.state.rows.map(r => r.name),
        ['报告 甲.md', '报告 乙.md']
      )
      assert.equal(selected(await key('ArrowDown')).name, '报告 乙.md')
      const picked = await key('Enter')
      const ref = '@"' + plan.catalog.path + '参考 资料/报告 乙.md"'
      const reference = {
        source: 'reference',
        ref,
        clipboardText: ref,
        label: '报告 乙.md',
        appearance: 'file'
      }
      assert.deepEqual(picked.edit, { event: 'slash/input-insert-reference', accepted: true, reference })
      assert.deepEqual(picked.state.references, [reference])
      assert.equal(picked.state.detectText, '\ufffc ')
      assert.deepEqual(picked.totals, { ...first.totals, files: 3 })
      assert.deepEqual(effects(await key('Enter')), [['prompts', ref]])
    })
  })

  test(route + ' · real customer case 09 mixed reference sequence', async () => {
    const trial = plan.trials.find(t => t.id === '09' && t.steps[0].value === '$brief')
    await exercise(plan, trial, async ({ input, key }) => {
      let s
      for (const { op, value, expect, events } of trial.steps) {
        if (op === 'type') s = await input(value)
        else {
          assert.equal(op, 'pick')
          assert.deepEqual([selected(s).source, selected(s).name], [value.source, value.name])
          s = await key(value.via)
          assert.deepEqual(s.edit, {
            event: 'slash/input-insert-reference',
            accepted: true,
            reference: expect.references.at(-1)
          })
          assert.deepEqual(s.state.references, expect.references)
          assert.equal(s.edits[0].occurrenceId, ids(s).at(-1))
        }
        assert.ok(s.settled)
        if (expect.menu) assert.equal(s.state.menu, expect.menu)
        assert.deepEqual(effects(s), events)
      }
      assert.equal(new Set(ids(s)).size, 3)
      const sent = await key('Enter')
      assert.deepEqual(effects(sent), [['prompts', '/brief  @"' + plan.catalog.path + 'abc.md"  /compare']])
      assert.equal(sent.state.draft, '')
      assert.deepEqual(sent.state.references, [])
    })
  })

  test(route + ' · customer case 12 needs a second Enter to execute compact', async () => {
    const trial = plan.trials.find(
      t =>
        t.id === '12' &&
        t.steps[0].value === '/compact' &&
        t.steps[1].value.via === 'Enter' &&
        t.steps[2].op === 'submit'
    )
    await exercise(plan, trial, async ({ input, key }) => {
      const [open, pick, submit] = trial.steps
      const list = await input(open.value)
      assert.equal(selected(list).source, 'command')
      assert.equal(selected(list).name, pick.value.name)
      const edited = await key(pick.value.via)
      assert.deepEqual(effects(edited), pick.events)
      assert.equal(edited.state.draft, pick.expect.draft)
      assert.equal(edited.state.claim, null)
      assert.equal(edited.edit.event, 'slash/input-insert-text')
      const sent = await key(submit.value)
      assert.deepEqual(effects(sent), submit.events)
      assert.equal(sent.state.draft, submit.expect.draft)
      assert.equal(sent.attempts.at(-1).method, 'commands.execute')
      assert.equal(sent.totals.prompts, 0)
    })
  })
}

test('claim, retained claim on epoch change, stale slash and separate permission ports', async () => {
  for (const change of ['refresh-commands', 'reconnect', 'preset', null]) {
    await exercise(en, base(en), async ({ input, key, change: apply }) => {
      await input('/ag')
      const pick = await key('Tab')
      assert.equal(pick.edit.event, 'slash/input-begin-command')
      assert.equal(pick.state.claim, 'ag')
      assert.equal(pick.state.savedClaim, 'ag')
      assert.deepEqual(effects(pick), [])
      await input('review')
      if (change) await apply(change)
      const submit = await key('Enter')
      assert.deepEqual(
        effects(submit),
        change ? [['denials', 'reselect-command']] : [['commands', '/ag review']]
      )
      assert.equal(submit.state.draft, change ? '/ag review' : '')
      assert.equal(submit.state.savedClaim, change ? 'ag' : null)
      assert.equal(submit.totals.prompts, 0)
    })
  }
  await exercise(en, base(en), async ({ input, key, change }) => {
    await input('/compact')
    await change('refresh-commands')
    const stale = await key('Enter')
    assert.equal(stale.edit, null)
    assert.equal(stale.state.draft, '/compact')
    assert.deepEqual(effects(stale), [])
  })
  for (const change of ['invalidate-permissions', 'reconnect', null]) {
    await exercise(en, base(en), async ({ input, key, change: apply }) => {
      await input('/permission')
      const open = await key('Enter')
      assert.equal(open.state.menu, 'permission')
      assert.deepEqual(effects(open), [])
      assert.equal(selected(open).id, 'always-ask')
      assert.equal(selected(await key('ArrowUp')).id, 'workspace-write')
      assert.equal(selected(await key('ArrowUp')).id, 'read-only')
      const target = selected(await key('ArrowDown'))
      assert.equal(target.id, 'workspace-write')
      assert.equal(target.name, 'Workspace Write')
      if (change) {
        const retired = await apply(change)
        assert.equal(retired.state.menu, 'closed')
        assert.equal(retired.totals.choices, 0)
        assert.equal(retired.totals.commands, 0)
        assert.equal(retired.totals.prompts, 0)
      } else {
        await apply('refuse-permission')
        const attempt = await key('Enter')
        assert.equal(attempt.attempts.at(-1).method, 'commands.execute')
        assert.equal(attempt.attempts.at(-1).status, 'refused')
        assert.equal(attempt.totals.commands, 0)
        assert.equal(attempt.attempts.at(-1).line, '/permission workspace-write')
        assert.deepEqual(effects(attempt), [
          ['choices', 'workspace-write'],
          ['denials', 'permission-refused']
        ])
        assert.equal(
          attempt.state.popupError,
          'Couldn’t confirm the permission change. Check current permissions and choose again with /permission.'
        )
        assert.equal(attempt.state.permission, 'always-ask')
        assert.equal(attempt.state.draft, '/permission')
        assert.equal(attempt.state.menu, 'permission')
        assert.equal(attempt.edit, null)
        assert.equal(attempt.totals.prompts, 0)
      }
    })
  }
})

for (const plan of [en, zh]) {
  const word = plan.locale === 'zh' ? '/权限' : '/permission'
  const label = plan.locale + ' · ' + word + ' '
  const unconfirmed =
    plan.locale === 'zh'
      ? '未能确认权限更改。请核对当前权限，再用 /权限 重新选择。'
      : 'Couldn’t confirm the permission change. Check current permissions and choose again with /permission.'
  const failed =
    plan.locale === 'zh'
      ? '权限更改失败。请核对当前权限，再用 /权限 重新选择。'
      : 'Permission change failed. Check current permissions and choose again with /permission.'

  const prefix = plan.locale === 'zh' ? '/权' : '/per'
  const suffix = plan.locale === 'zh' ? '利' : 'haps'
  const actions = ['Enter', 'Tab', 'different', 'Escape', 'omit-permission-id', 'extra text']
  const picks = [
    ...actions.map(action => [action, word]),
    ['prefix', prefix],
    ['fuzzy match', '/prm'],
    ['inside word', prefix, word.slice(prefix.length)],
    ['unknown suffix', prefix, suffix]
  ]
  for (const [action, head, rest = ''] of picks) {
    test(label + 'picker before a trailing argument · ' + action, async () => {
      await exercise(plan, base(plan), async ({ input, key, change, gesture }) => {
        const extra = action === 'extra text' || action === 'unknown suffix'
        const tail = rest + (action === 'extra text' ? ' read-only body' : ' read-only')
        // Put the caret before existing words. A paste of the complete line
        // exercises the typed command path instead of the menu's token span.
        await input(tail)
        await gesture('caret', 'start')
        const list = await input(head)
        assert.equal(list.state.draft, head + tail)
        assert.equal(selected(list).source, 'command')
        assert.equal(selected(list).name, 'permission')
        const open = await key('Enter')
        assert.equal(open.state.menu, 'permission')
        assert.equal(open.state.draft, head + tail)
        assert.equal(open.state.draftRev, list.state.draftRev)
        assert.equal(open.state.permission, 'always-ask')
        assert.deepEqual(
          open.state.rows.filter(row => row.current).map(row => row.id),
          ['always-ask']
        )
        assert.equal(selected(open).id, extra ? 'always-ask' : 'read-only')
        assert.equal(open.totals.choices + open.totals.commands + open.totals.prompts, 0)
        assert.equal(open.edit, null)
        if (action === 'Escape') {
          const cancel = await key('Escape')
          assert.deepEqual(effects(cancel), [])
          assert.equal(cancel.state.menu, 'closed')
          assert.equal(cancel.state.draft, head + tail)
          assert.equal(cancel.state.draftRev, list.state.draftRev)
          assert.equal(cancel.state.permission, 'always-ask')
          assert.equal(cancel.edit, null)
          return
        }
        const target = extra || action === 'different' ? 'workspace-write' : 'read-only'
        if (target === 'workspace-write')
          assert.equal(selected(await key(extra ? 'ArrowUp' : 'ArrowDown')).id, target)
        const missing = action === 'omit-permission-id'
        if (missing) await change(action)
        const result = await key(action === 'Tab' ? 'Tab' : 'Enter')
        const calls = result.attempts.filter(a => a.method === 'commands.execute')
        assert.equal(calls.length, 1)
        const [call] = calls
        assert.equal(call.line, '/permission ' + target)
        assert.equal(call.projected, target)
        assert.equal(call.result, 'success')
        assert.equal(result.state.permission, target)
        assert.equal(result.totals.choices, 1)
        assert.equal(result.totals.commands + result.totals.prompts, 0)
        assert.equal(result.state.menu, 'closed')
        if (missing) {
          // A successful write alone cannot authorize consumption. The
          // retiring popup transfers its error strip to the composer.
          assert.equal(call.commandId, undefined)
          assert.deepEqual(effects(result), [
            ['choices', target],
            ['denials', 'permission-refused'],
            ['denials', 'permission-refused']
          ])
          assert.equal(result.state.notice, unconfirmed)
          assert.equal(result.state.draft, head + tail)
          assert.equal(result.state.draftRev, list.state.draftRev)
          assert.equal(result.edit, null)
          return
        }
        assert.match(call.commandId, /^cmd-[a-f0-9]+-1$/u)
        assert.deepEqual(effects(result), [['choices', target]])
        assert.deepEqual(result.edit, {
          event: 'slash/input-consume-token',
          accepted: true,
          revision: list.state.draftRev,
          start: 0,
          end: extra ? head.length : (head + tail).length
        })
        assert.equal(result.state.draft, extra ? tail : '')
        if (!extra) {
          const again = await key('Enter')
          assert.deepEqual(again.attempts, result.attempts)
          assert.deepEqual(again.events, [])
          assert.equal(again.state.draft, '')
        }
      })
    })
  }

  for (const action of ['read-only', 'next', 'lose-permission-projection', 'drop-permission-before-reply']) {
    test(label + 'submitted line · ' + action, async () => {
      await exercise(plan, base(plan), async ({ key, change, gesture }) => {
        const lost = action === 'lose-permission-projection'
        const dropped = action === 'drop-permission-before-reply'
        const target = lost || dropped ? 'read-only' : action
        const line = word + ' ' + target
        const paste = await gesture('paste', line)
        assert.equal(paste.state.draft, line)
        assert.deepEqual(effects(paste), [])
        if (lost || dropped) await change(action)
        const result = await key('Enter')
        assert.equal(result.totals.prompts + result.totals.choices, 0)
        assert.equal(result.totals.commands, lost ? 0 : 1)
        const canonical = '/permission ' + target
        const rejected = target === 'next'
        const projected = rejected ? 'always-ask' : target
        assert.equal(result.state.permission, lost || dropped ? null : projected)
        assert.equal(result.state.draft, lost || dropped || rejected ? line : '')
        assert.equal(result.state.notice, lost || dropped ? unconfirmed : rejected ? failed : null)
        if (lost) {
          assert.deepEqual(effects(result), [['denials', 'permission-refused']])
          assert.deepEqual(result.attempts, paste.attempts)
        } else {
          const call = result.attempts.at(-1)
          assert.equal(call.method, 'commands.execute')
          assert.match(call.commandId, /^cmd-[a-f0-9]+-1$/u)
          assert.equal(call.line, canonical)
          assert.equal(call.result, rejected ? 'error' : 'success')
          assert.equal(call.projected, projected)
          assert.deepEqual(effects(result), [
            ['commands', canonical],
            ...(dropped ? [['denials', 'permission-refused']] : []),
            ...(rejected ? [['denials', 'permission-error']] : [])
          ])
        }
      })
    })
  }

  test(plan.locale + ' · ordinary @, $ and slash picks only send on separate Enter', async () => {
    await exercise(plan, base(plan), async ({ input, key }) => {
      const file = '@"' + plan.catalog.path + 'abc.md"'
      const refs = []
      for (const [text, source, name, ref] of [
        ['@abc', 'reference', 'abc.md', file],
        ['$brief', 'skill', 'brief', '/brief'],
        ['/compare', 'skill', 'compare', '/compare']
      ]) {
        const menu = await input(text)
        assert.deepEqual([selected(menu).source, selected(menu).name], [source, name])
        const pick = await key('Tab')
        refs.push(ref)
        assert.deepEqual(
          pick.state.references.map(item => item.ref),
          refs
        )
        assert.equal(pick.state.claim, null)
        assert.equal(pick.edit.event, 'slash/input-insert-reference')
        assert.equal(pick.edit.accepted, true)
        assert.equal(pick.totals.commands + pick.totals.prompts + pick.totals.choices, 0)
      }
      const sent = await key('Enter')
      assert.deepEqual(effects(sent), [['prompts', file + ' /brief /compare']])
      assert.equal(sent.state.draft, '')
      assert.deepEqual(sent.state.references, [])
      assert.equal(sent.state.permission, 'always-ask')
    })
  })
}

test('same-name slash owner and dollar chip remain distinct, including Space', async () => {
  for (const order of ['skill-first', 'command-first']) {
    const trial = en.trials.find(t => t.id === '08' && t.setup.collision === 'ag' && t.setup.order === order)
    await exercise(en, trial, async ({ input }) => {
      const s = await input('/ag')
      assert.deepEqual(
        s.state.rows.filter(r => r.name === 'ag').map(r => r.source),
        ['command']
      )
    })
    await exercise(en, trial, async ({ input, key }) => {
      assert.equal(selected(await input('$ag')).source, 'skill')
      const picked = await key('Space')
      assert.deepEqual(picked.state.references, [
        { source: 'skill', label: '$ag', ref: '/ag', clipboardText: '$ag' }
      ])
      assert.equal(picked.state.claim, null)
      assert.deepEqual(effects(picked), [])
      await input('review')
      const sent = await key('Enter')
      assert.deepEqual(effects(sent), [['prompts', '/ag review']])
      assert.equal(sent.totals.commands, 0)
    })
  }
})

test('undo and redo preserve chip identity, fresh duplicates serialize independently', async () => {
  await exercise(en, base(en), async ({ input, key, gesture }) => {
    await input('/refra')
    const a = await key('Enter')
    assert.equal(a.state.draft, '$reframe ')
    assert.deepEqual(ids(await gesture('undo', 'once')), [])
    assert.deepEqual(ids(await gesture('redo', 'once')), ids(a))
    await input('first $refra')
    const b = await key('Tab')
    assert.equal(ids(a)[0], ids(b)[0])
    assert.notEqual(ids(b)[0], ids(b)[1])
    assert.equal(b.edits[0].occurrenceId, ids(b)[1])
    await input('second')
    const sent = await key('Enter')
    assert.deepEqual(effects(sent), [['prompts', '/reframe first /reframe second']])
    assert.equal(sent.state.draft, '')
  })
})

test('literal paste stays literal and a refused attempt stays counted before retry', async () => {
  await exercise(en, base(en), async ({ key, gesture, change }) => {
    const literal = await gesture('paste', '$reframe review')
    assert.equal(literal.edit, null)
    assert.deepEqual(literal.state.references, [])
    await change('refuse-prompt')
    const refused = await key('Enter')
    assert.deepEqual(effects(refused), [
      ['prompts', '$reframe review'],
      ['denials', 'fixture']
    ])
    assert.equal(refused.attempts.at(-1).status, 'refused')
    assert.equal(refused.state.draft, literal.state.draft)
    const retry = await key('Enter')
    assert.deepEqual(effects(retry), [['prompts', '$reframe review']])
    assert.equal(retry.state.draft, '')
    assert.equal(retry.totals.prompts, 2)
    assert.equal(retry.totals.denials, 1)
  })
})

test('different-name replacement does not revalidate the old chip', async () => {
  await exercise(zh, base(zh), async ({ input, key, change }) => {
    await input('$refra')
    const old = await key('Tab')
    await input('first')
    await change('plugin')
    await input(' $brief')
    const both = await key('Enter')
    assert.equal(ids(both)[0], ids(old)[0])
    const denied = await key('Enter')
    assert.deepEqual(effects(denied), [['denials', 'reselect-skill']])
    assert.deepEqual(denied.state.occurrences, both.state.occurrences)
    assert.equal(denied.state.draft, both.state.draft)
    assert.match(denied.state.notice, /技能列表已更改/)
  })
})

test('pending refinement, stale slot, held Enter and late reply across directories', async () => {
  await exercise(en, base(en), async ({ input, key, change, gesture }) => {
    await input('@ab')
    await change('hold-files')
    const pending = await input('c')
    assert.equal(pending.settled, false)
    assert.equal(selected(pending).status, 'pending')
    for (const s of [
      await key('Enter'),
      await gesture('stale-slot', 'previous'),
      await gesture('hold', 'Enter')
    ]) {
      assert.equal(s.settled, false)
      assert.deepEqual(s.events, [])
      assert.equal(s.edit, null)
      assert.equal(s.state.draft, '@abc')
    }
    await change('workspace')
    const late = await change('release-old-list')
    assert.equal(late.scope.workspace, 'B')
    assert.equal(late.settled, true)
    assert.equal(late.state.menu, 'closed')
    assert.deepEqual(late.state.rows, [])
    const request = late.attempts.filter(a => a.method === 'fileReferences.list').at(-1)
    assert.equal(request.scope.workspace, 'A')
    assert.equal(request.aborted, true)
    const fresh = await input(' @')
    assert.equal(selected(fresh).name, 'B only.md')
    assert.ok(!fresh.state.rows.some(r => r.name === 'abc.md'))
  })
})

test('held skill reply cannot populate the next connection, rejected measurements end the trial', async () => {
  await exercise(en, base(en), async ({ input, change, gesture }) => {
    await change('hold-skills')
    await change('plugin')
    const request = await input('$refra')
    assert.equal(request.settled, false)
    assert.equal(request.attempts.at(-1).status, 'pending')
    const held = await gesture('hold', 'Enter')
    assert.equal(held.edit, null)
    assert.deepEqual(held.events, [])
    const reset = await change('reconnect')
    assert.equal(reset.settled, false)
    assert.equal(reset.scope.connection, 2)
    const released = await change('release-old-list')
    assert.equal(released.state.menu, 'closed')
    assert.equal(released.settled, true)
    const original = released.attempts[request.attempts.length - 1]
    assert.equal(original.aborted, true)
    assert.equal(original.scope.connection, 1)
    const replacement = await input(' $refra')
    assert.equal(replacement.attempts.at(-1).scope.connection, 2)
    assert.equal(selected(replacement).name, 'reframe')
    assert.equal(replacement.totals.prompts, 0)
  })
  const f = fixture(en),
    trial = base(en)
  try {
    f.prepare(trial.index, en.catalog, trial.setup)
    await f.settle()
    f.gesture('paste', '/goal status')
    await f.settle()
    f.press('Enter')
    await assert.rejects(f.settle(), /Incomplete peer observations/)
    await assert.rejects(f.drain(), /HOLD/)
  } finally {
    f.dispose()
  }
})

for (const trigger of ['@', '$', '/', 'permission']) {
  test('synthetic preedit, 229 and closing Enter preserve ' + trigger + ' selection', async () => {
    const trial = zh.trials.find(
      t => t.id === '19' && t.steps[0].value === (trigger === 'permission' ? '/permission' : trigger)
    )
    await exercise(zh, trial, async ({ input, key, gesture }) => {
      const start = await input(trial.steps[0].value)
      const opened = trigger === 'permission' ? await key('Enter') : start
      assert.ok(selected(opened))
      for (const stroke of [
        'Enter',
        'Space',
        'ArrowUp',
        'ArrowDown',
        'Tab',
        'Escape',
        '229+Enter',
        'compositionend+Enter'
      ]) {
        const s = await gesture('ime', stroke)
        assert.equal(s.composition.trusted, false)
        assert.equal(s.composition.target, trigger === 'permission' ? 'search' : 'editor')
        const trace = s.composition.trace.map(e => e.type)
        if (stroke === '229+Enter') {
          assert.equal(s.composition.keyCode, 229)
          assert.deepEqual(trace, ['keydown'])
        } else if (stroke === 'compositionend+Enter') {
          assert.deepEqual(trace, ['compositionstart', 'compositionend', 'keydown'])
          assert.equal(s.composition.elapsedMs, 5)
          assert.equal(s.composition.composing, false)
        } else {
          assert.deepEqual(trace, ['compositionstart', 'keydown', 'compositionend'])
          assert.equal(s.composition.composing, true)
          assert.equal(s.composition.key, stroke)
        }
        assert.equal(s.edit, null)
        assert.deepEqual(s.state, opened.state)
        assert.deepEqual(s.events, [])
      }
      const moved = await key('ArrowDown')
      assert.notDeepEqual(selected(moved), selected(opened))
    })
  })
}

test('HOLD rejects product evaluation, synthetic native credit, unsupported operations and wrong owners', async () => {
  assert.equal(screenChecks.length, 11)
  assert.equal(new Set(screenChecks.flatMap(screenFrames)).size, 111)
  for (const owner of [
    { pins: { name: 'mark' } },
    { pins: { mode: 'customer-composer/1', full: true, customer: true } }
  ])
    screenWitness.run(Object.freeze(owner), () => assert.throws(() => fixture(en), /HOLD/))
  const f = fixture(en),
    trial = base(en)
  try {
    assert.throws(() => f.prepare(trial.index, { ...en.catalog, billing: true }, trial.setup), /HOLD/)
    const unsupported = en.trials.find(t => t.setup.rich)
    assert.throws(() => f.prepare(unsupported.index, en.catalog, unsupported.setup), /HOLD/)
    f.prepare(trial.index, en.catalog, trial.setup)
    assert.throws(() => f.input('before'), /HOLD/)
    await f.settle()
    assert.throws(() => f.prepare(trial.index, en.catalog, trial.setup), /HOLD/)
    let invoked = false
    const script = () => {
      invoked = true
    }
    for (const op of [
      () => f.product(script),
      () => f.click(script),
      () => f.input(script),
      () => f.gesture('paste-file', 'abc.md'),
      () => f.gesture('ime', 'unknown'),
      () => f.gesture('risk', 'full'),
      () => f.frame('composer.png'),
      () => f.press('Enter', ['control'])
    ])
      assert.throws(op, /HOLD/)
    assert.equal(invoked, false)
    screenWitness.run({}, () => assert.throws(() => f.input('@ab'), /HOLD/))
    assert.deepEqual((await f.settle()).events, [])
    await f.drain()
  } finally {
    f.dispose()
  }
  const isolated = fixture(en)
  try {
    await assert.rejects(driveComposer(en, isolated, trial.index), /step 0 failed, unavailable control/)
  } finally {
    isolated.dispose()
  }
})

test('drain refuses outstanding reads, unseen attempts and unseen editor edits', async () => {
  for (const mode of ['pending', 'attempt', 'edit', 'ime']) {
    const f = fixture(en)
    try {
      const trial = base(en)
      f.prepare(trial.index, en.catalog, trial.setup)
      await f.settle()
      if (mode === 'pending') f.change('hold-files')
      if (mode === 'ime') f.gesture('ime', 'Enter')
      else f.input(mode === 'edit' ? 'literal' : '@ab')
      if (mode === 'pending') assert.equal((await f.settle()).settled, false)
      await assert.rejects(f.drain(), /HOLD|Late/)
    } finally {
      f.dispose()
    }
  }
})
