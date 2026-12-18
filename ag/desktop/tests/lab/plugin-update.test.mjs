// Same detached DSH methods, stock and projected, with identical memory ports.
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, git, primary, backup, name, old, next, clone } from './plugin-manager.mjs'
import { wire } from './plugin-wire.mjs'

const requestId = 'fixture'
const target = name + '@' + next
const ok = result => {
  assert.equal(result.ok, true, result.error?.message)
  return result.value
}
async function paired(options, play) {
  const run = async variant => {
    const { manager, trace, state } = fixture(options, variant)
    const answer = await play(wire(manager), manager)
    assert.equal(manager.installs.size, 0)
    assert.equal(manager.packageOperations.size, 0)
    return clone({ answer, trace, ...state() })
  }
  const actual = await run('staged')
  assert.deepEqual(actual, await run('stock'))
  return actual
}
const update = options =>
  paired(options, async remote =>
    ok(await remote.updateBundle(name, next, { requestId, ...(options.git && { spec: git('b') }) }))
  )
const actions = result => result.trace.args.map(args => args[0] + ' ' + args[1])

for (const spec of [name + '@^2', git('b'), primary + 'archive.tgz', 'link:/fixture']) {
  test('inspect, install off, load and deselect ' + spec, async () => {
    const result = await paired({ fresh: true, git: spec === git('b') }, async (remote, manager) => {
      const info = ok(await remote.inspect(spec, {}))
      assert.equal(info.status, 'accepted')
      const added = ok(
        await remote.installBundle(spec, { requestId, enabled: false, registry: info.registry })
      )
      assert.equal(added.application, 'applied')
      const on = await manager.setBundleEnabled(name, true)
      const off = await manager.setBundleEnabled(name, false)
      assert.deepEqual([on.application, off.application], ['applied', 'applied'])
      return added
    })
    assert.equal(result.version, next)
    assert.equal(result.active, false)
    assert.deepEqual(result.trace.reloads, [[], ['fixture'], []])
    assert.ok(result.trace.loads.includes('/fixture/patch'))
    assert.deepEqual(actions(result), ['add ' + spec])
  })
}

test('private implicit default, scoped registry and independent explicit choice preserve native argv', async () => {
  const privateFeed = primary + 'private/'
  for (const [options, registry] of [
    [{ implicit: true }, null],
    [{}, primary],
    [{}, privateFeed]
  ]) {
    const r = await paired({ ...options, fresh: true, fallback: [backup] }, async remote =>
      ok(await remote.installBundle(target, { registry, requestId }))
    )
    assert.deepEqual(r.trace.args, [['add', target, ...(registry ? ['--registry=' + registry] : [])]])
    assert.equal(r.active, true)
  }
})

test('lookup fallback, install fallback and native failure attribution', async () => {
  const r = await paired(
    { fresh: true, lookupMiss: true, fallback: [backup], failure: 'ERR_PNPM_FETCH_404', retry: true },
    async remote => {
      assert.equal(ok(await remote.inspect(target, {})).registry, backup)
      return ok(await remote.installBundle(target, { registry: primary, requestId }))
    }
  )
  assert.deepEqual(r.trace.views, [
    [target, primary],
    [target, backup]
  ])
  assert.deepEqual(r.answer.registries, [primary, backup])
  assert.equal(r.answer.application, 'applied')
})

test('stock version listing, approval-required failure and explicit retry', async () => {
  const r = await paired({ failure: 'Ignored build scripts: sample-build', retry: true }, async remote => {
    const list = ok(await remote.listVersions(name, {}))
    assert.equal(list.versions[0].version, next)
    const first = ok(await remote.updateBundle(name, next, { requestId }))
    assert.equal(first.restore.application, 'applied')
    assert.deepEqual(first.result.pendingBuilds, ['sample-build'])
    return ok(
      await remote.updateBundle(name, next, { requestId, approvedBuilds: first.result.pendingBuilds })
    )
  })
  assert.equal(r.answer.result.application, 'applied')
  assert.equal(r.trace.approvals['sample-build'], true)
  assert.deepEqual(r.answer.result.approvedBuilds, ['sample-build'])
})

for (const isGit of [false, true]) {
  const label = isGit ? 'Git' : 'registry'
  const add = 'add ' + (isGit ? git('b') : target)
  const restore = 'add ' + (isGit ? git('a') : name + '@' + old)
  test(label + ' hot update, no lockfile, enabled and disabled', async () => {
    for (const disabled of [true, false]) {
      const r = await update({ git: isGit, disabled })
      assert.equal(r.answer.result.application, 'applied')
      assert.deepEqual(actions(r), ['remove ' + name, add])
      assert.equal(r.active, !disabled)
      assert.equal(r.selected, !disabled)
      assert.equal(r.version, next)
    }
  })
  test(label + ' failed replacement restores via DSH and reports failed recovery separately', async () => {
    for (const restoreFailure of [undefined, 'restore failed']) {
      const r = await update({ git: isGit, failure: 'installation failed', restoreFailure })
      assert.deepEqual(actions(r), ['remove ' + name, add, restore])
      assert.equal(r.answer.result.application, 'failed')
      assert.equal(r.answer.restore.application, restoreFailure ? 'failed' : 'applied')
      assert.equal(r.version, restoreFailure ? undefined : old)
      assert.equal(r.active, !restoreFailure)
    }
  })
}

test('load failure removes the failed copy before reinstalling the previous selection', async () => {
  const r = await update({ loadFailure: true })
  assert.equal(r.answer.result.stage, 'enable')
  assert.equal(r.answer.result.application, 'failed')
  assert.equal(r.answer.restore.application, 'applied')
  assert.deepEqual(actions(r), [
    'remove ' + name,
    'add ' + target,
    'remove ' + name,
    'add ' + name + '@' + old
  ])
  assert.equal(r.active, true)
  assert.equal(r.version, old)
})

test('no HMR, deferred activation, refused removal and unrelated Git origin', async () => {
  const cold = await update({ noHmr: true })
  assert.equal(cold.answer.result.application, 'restart-required')
  assert.deepEqual(actions(cold), ['add ' + target])
  assert.equal((await update({ pending: true })).answer.result.application, 'restart-required')
  const failed = await update({ removeFailure: true })
  assert.equal(failed.answer.step, 'remove')
  assert.deepEqual(actions(failed), ['remove ' + name])
  const mismatch = await paired({ git: true }, async remote =>
    ok(await remote.updateBundle(name, next, { spec: git('b').replace('/team/', '/other/') }))
  )
  assert.equal(mismatch.answer.step, 'check')
  assert.deepEqual(mismatch.trace.args, [])
})

test('native cancellation and wait agree on the active install, then forget the request', async () => {
  for (const variant of ['stock', 'staged']) {
    let ready
    const entered = new Promise(resolve => {
      ready = resolve
    })
    const wait = signal =>
      new Promise(resolve => {
        signal.addEventListener('abort', () => resolve())
        ready()
      })
    const { manager, state } = fixture({ fresh: true, wait }, variant)
    const remote = wire(manager)
    const install = remote.installBundle(target, { requestId })
    await entered
    const waiting = remote.waitForInstall(requestId)
    assert.equal(ok(await remote.cancelInstall(requestId)).status, 'cancelled')
    assert.deepEqual(ok(await waiting), ok(await install))
    assert.equal(ok(await install).application, 'cancelled')
    assert.equal(ok(await remote.waitForInstall(requestId)), null)
    assert.equal(state().version, undefined)
  }
})

test('upstream counterexample: no-HMR partial unlink can outlive native text restoration', async () => {
  const r = await update({ noHmr: true, failure: 'partial add', unlink: true })
  assert.equal(r.answer.result.application, 'failed')
  assert.equal(r.answer.result.changed, false)
  assert.equal(r.answer.restore, undefined)
  assert.equal(r.manifest.dependencies[name], old)
  assert.equal(r.version, undefined)
})
