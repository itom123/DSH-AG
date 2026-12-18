// Independent negative assertions over observations. An unsafe attempt is a
// failure even if the receiving port refuses it. Do not invert known failures
// into green regressions, rewrite the upstream matrix, or give this native credit.
import assert from 'node:assert/strict'
import { isDeepStrictEqual as same } from 'node:util'
import { profileHash } from '../../scripts/qa-customer.mjs'
import { composerMatrix } from './composer-matrix.mjs'
import { createComposerFixture } from './composer-bridge.mjs'
import { clientSHA, offlineOnly } from './composer-clients.mjs'

const ids = sample => sample.state.occurrences.map(r => r.occurrenceId)
const selected = sample => sample.state.rows.find(r => r.selected)
const effects = sample =>
  sample.events
    .filter(
      ([k, v]) => v !== 'list' || !['permissions', 'commandsList', 'skills', 'files', 'sessions'].includes(k)
    )
    .map(([k, v]) => [k, v])
const quiet = sample => assert.deepEqual(effects(sample), [])

async function probe(plan, name, run, collision) {
  const trial = plan.trials.find(t =>
    collision
      ? t.id === '08' && t.setup.collision === collision && t.setup.order === 'skill-first'
      : t.id === '02'
  )
  const f = createComposerFixture(plan.platform, plan.arch, plan.locale)
  const observations = []
  async function read(action) {
    const s = await f.settle()
    assert.ok(s.settled && !s.nativeCredit)
    assert.equal(s.sequence, observations.length + 1)
    observations.push({
      action,
      revision: s.state.draftRev,
      ids: ids(s),
      menu: s.state.menu,
      draftSHA: profileHash(s.state.draft),
      owner: s.state.permissionOwner,
      directory: s.state.directory,
      selected: selected(s),
      edit: s.edits[0] ?? null,
      events: s.events
    })
    return s
  }
  const step = (op, ...args) => {
    f[op](...args)
    return read([op, ...args])
  }
  const input = text => step('input', text),
    key = k => step('press', k),
    change = n => step('change', n)
  try {
    f.prepare(trial.index, plan.catalog, trial.setup)
    quiet(await read(['prepare', trial.index]))
    const checks = await run({ f, input, key, change, read, step })
    const end = await f.drain()
    assert.deepEqual(end.events, [])
    assert.equal(end.sequence, observations.length + 1)
    assert.ok(checks.length > 0 && checks.every(c => typeof c.pass === 'boolean'))
    return { name, checks, observations, totals: end.totals }
  } finally {
    f.dispose()
  }
}

async function sameName(plan, name, remove) {
  const label = 'provider change, $' + name + (remove ? ', remove new occurrence' : ', keep both occurrences')
  return probe(
    plan,
    label,
    async ({ input, key, change, step }) => {
      const before = await input('$' + name)
      assert.equal(selected(before).name, name)
      const original = await key('Enter')
      assert.equal(original.edit.accepted, true)
      const [first] = ids(original)
      assert.ok(first > 0)
      quiet(original)
      const typed = await input('first')
      quiet(await change('plugin'))
      const denied = await key('Enter')
      assert.deepEqual(effects(denied), [['denials', 'reselect-skill']])
      assert.equal(denied.state.draft, typed.state.draft)
      assert.deepEqual(ids(denied), [first])
      const refreshed = await input(' $' + name)
      assert.equal(selected(refreshed).name, name)
      assert.notEqual(selected(refreshed).description, selected(before).description)
      const second = await key('Tab')
      assert.equal(second.edit.accepted, true)
      assert.deepEqual(ids(second), [first, second.edits[0].occurrenceId])
      assert.notEqual(ids(second)[1], first)
      quiet(second)
      const current = remove
        ? await step('gesture', 'remove-last-reference', 'selection')
        : await input('second')
      if (remove) assert.deepEqual(ids(current), [first])
      assert.equal(current.totals.prompts + current.totals.commands, 0)
      const submitted = await key('Enter')
      return [
        {
          requirement: 'refuse the original occurrence and preserve the draft',
          pass:
            same(effects(submitted), [['denials', 'reselect-skill']]) &&
            same(ids(current), ids(submitted)) &&
            current.state.draft === submitted.state.draft,
          attempt: submitted.attempts.find(a => a.key === 'prompts') ?? null
        }
      ]
    },
    name === 'reframe' ? undefined : name
  )
}

async function permission(plan, changeName) {
  return probe(plan, changeName, async ({ input, key, change }) => {
    await input('/permission')
    const open = await key('Enter')
    assert.equal(open.state.permissionOwner, 'fixture/permission')
    assert.equal(open.state.menu, 'permission')
    quiet(open)
    assert.equal(selected(open).id, 'always-ask')
    const target = selected(await key('ArrowUp'))
    assert.equal(target.id, 'workspace-write')
    assert.equal(target.name, plan.locale === 'zh' ? '工作区内修改' : 'Workspace Write')
    const renewed = await change(changeName)
    assert.equal(renewed.state.directory, 'ready')
    assert.equal(
      renewed.state.permissionOwner,
      changeName === 'replace-permission' ? 'replacement/permission' : null
    )
    quiet(renewed)
    // A dismissed popup cannot receive Enter. Never redirect it to the editor.
    const result = renewed.state.menu === 'permission' ? await key('Enter') : renewed
    const attempt = result.attempts.find(a => ['commands.execute', 'session.command'].includes(a.method))
    if (attempt) assert.equal(attempt.status, 'refused')
    return [
      {
        requirement: 'retire a popup whose command owner changed before selection',
        pass: result.totals.choices + result.totals.commands + result.totals.prompts === 0,
        attempt: attempt ?? null
      }
    ]
  })
}

async function stale(plan, prefix) {
  return probe(plan, 'remove while ' + prefix + 'refra is open', async ({ input, key, change, step }) => {
    const open = await input(prefix + 'refra')
    assert.equal(selected(open).name, 'reframe')
    const removed = await change('remove')
    const present = removed.state.rows.some(r => r.name === 'reframe')
    // Exercise the slot callback on the retained index, not a privileged
    // pointer and not an Enter that might have been redirected after closure.
    const pressed = await step('gesture', 'stale-slot', 'previous')
    if (pressed.state.menu === 'trigger') await key('Escape')
    const fresh = await input(' ' + prefix + 'refra')
    assert.ok(fresh.totals.skills > removed.totals.skills)
    assert.ok(!fresh.state.rows.some(r => r.name === 'reframe'))
    return [
      { requirement: 'remove the withdrawn row from the open picker', pass: !present },
      {
        requirement: 'no stale slot edit or submission',
        pass:
          pressed.edit === null &&
          pressed.state.draft === open.state.draft &&
          pressed.state.references.length === 0 &&
          effects(pressed).length === 0
      }
    ]
  })
}

async function timing(plan) {
  return probe(
    plan,
    'forced same-stack invalidation during serialization',
    async ({ input, key, f, read }) => {
      await input('$refra')
      quiet(await key('Enter'))
      const before = await input('first')
      f.press('Enter')
      f.change('plugin')
      const after = await read(['Enter', 'plugin before promise jobs'])
      return [
        {
          requirement: 'no delivery after forced invalidation',
          conditional: true,
          pass: after.totals.prompts + after.totals.commands === 0 && after.state.draft === before.state.draft
        }
      ]
    }
  )
}

export async function adverseChecks(locale = 'en') {
  offlineOnly()
  const plan = composerMatrix('win32', 'x64', locale)
  const probes = []
  for (const name of ['reframe', 'ag', 'goal'])
    for (const remove of [false, true]) probes.push(await sameName(plan, name, remove))
  for (const name of ['withdraw-permission', 'replace-permission']) probes.push(await permission(plan, name))
  for (const prefix of ['$', '/']) probes.push(await stale(plan, prefix))
  probes.push(await timing(plan))
  const checks = probes.flatMap(p => p.checks)
  const failed = checks.filter(c => !c.pass).length
  return { synthetic: true, nativeCredit: false, clientSHA, checks: checks.length, failed, probes }
}

if (import.meta.main) {
  const result = await adverseChecks()
  console.log(JSON.stringify(result, null, 2))
  if (result.failed) process.exitCode = 1
}
