import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DesktopUpdate } from '../../src/main/updates/update.mjs'
import { laneOf, signedManifest } from '../../src/main/updates/protocol.mjs'
import {
  activity,
  exit,
  now,
  offer,
  origin,
  policy,
  response,
  sample,
  space,
  vectors
} from './update-fixture.mjs'

test('B1 v1 contains exactly the four stable lanes', () => {
  assert.equal(vectors.format, 1)
  assert.equal(vectors.lanes.length, 4)
  assert.deepEqual(vectors.lanes.map(x => x.edition + '/' + x.target).sort(), [
    'managed/darwin-arm64',
    'managed/win32-x64',
    'personal/darwin-arm64',
    'personal/win32-x64'
  ])
})

for (const lane of vectors.lanes) {
  const name = lane.edition + '/' + lane.target
  test(name + ' | four signed documents and twelve wrong-lane rejections', () => {
    const f = sample(lane)
    for (const state of ['available', 'none', 'stopped', 'withdrawn']) {
      const bytes = Buffer.from(lane[state])
      const { payload } = signedManifest(bytes, policy.keys, laneOf(f.host), now)
      assert.equal(payload.state, state)
      assert.equal(offer({ ...f, client: new DesktopUpdate(f.options) }, lane[state]).code, state)
      for (const other of vectors.lanes)
        if (other !== lane) {
          assert.throws(() => signedManifest(bytes, policy.keys, laneOf(sample(other).host), now), /lane/)
        }
    }
    assert.equal(f.journal.record.serial, 4)
    assert.equal(f.journal.record.through, 11)
    assert.equal(offer(f).code, 'replay')
  })

  test(
    name + ' | explicit consent, busy deferral, normal exit, refreshed release and verified restart',
    () => {
      const f = sample(lane),
        c = f.client
      assert.equal(c.check('background').code, 'not-requested')
      assert.equal(c.check('automatic', true).code, 'not-requested')
      const { request } = c.check('background', true)
      assert.deepEqual(request, {
        method: 'GET',
        url: origin + lane.path,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        maxBytes: 8192
      })
      assert.equal(c.checked({ ...request }, response(request, lane.available)).code, 'not-applicable')
      const { offer } = c.checked(request, response(request, lane.available))
      assert.equal(Object.isFrozen(offer), true)
      assert.equal(offer.version, f.host.version)
      assert.equal(offer.build, f.host.build + 1)
      assert.equal(c.download(activity, space).code, 'not-applicable')
      assert.equal(c.confirm({ ...offer }).code, 'not-applicable')
      assert.equal(c.confirm(offer).phase, 'confirmed')
      assert.equal(c.confirm(offer).code, 'not-applicable')
      assert.equal(c.download({ ...activity, operations: 1 }, space).phase, 'deferred')
      const d = c.download(activity, space).request
      assert.deepEqual(d, {
        ...request,
        url: origin + '/api/v1/desktop/updates/v1/objects/' + offer.sha256 + '.' + offer.kind,
        maxBytes: offer.size
      })
      assert.equal(c.connected(d, response(d)).phase, 'downloading')
      assert.equal(c.chunk(d, f.body.subarray(0, 4)).received, 4)
      assert.equal(c.chunk(d, f.body.subarray(4)).received, f.body.length)
      assert.equal(c.downloaded(d, f.lease, f.evidence).phase, 'ready')
      assert.equal(c.requestExit({ ...f.exitInput, userInitiated: false }).code, 'await-user-exit')
      assert.equal(c.requestExit({ ...f.exitInput, activity: { ...activity, unsaved: true } }).code, 'busy')
      assert.equal(c.requestExit(f.exitInput).phase, 'await-exit')
      const r = c.afterExit(exit).request
      assert.notEqual(r, request)
      assert.deepEqual(r, request)
      assert.equal(
        c.rechecked(request, response(request, lane.available), f.finalInput).code,
        'not-applicable'
      )
      const { handoff } = c.rechecked(r, response(r, lane.available), f.finalInput)
      assert.equal(handoff.sha256, offer.sha256)
      assert.equal(handoff.leaseId, f.lease.id)
      assert.deepEqual(
        handoff.plan,
        lane.target === 'win32-x64'
          ? { mode: 'interactive-nsis', args: [], elevation: false, shell: false }
          : { mode: 'system-pkg', requiresAuthorization: true }
      )
      assert.equal(c.cancel().code, 'native-owner')
      assert.equal(c.restarted(handoff, f.evidence.restart).code, 'not-applicable')
      assert.equal(c.completed({ ...handoff }, f.report).code, 'not-applicable')
      assert.equal(c.completed(handoff, f.report).phase, 'restart-required')
      assert.deepEqual(f.journal.outcomes, [])
      assert.equal(c.restarted(handoff, f.evidence.restart).phase, 'updated')
      assert.equal(c.restarted(handoff, f.evidence.restart).code, 'not-applicable')
      assert.deepEqual(f.journal.outcomes, ['updated'])
    }
  )
}
