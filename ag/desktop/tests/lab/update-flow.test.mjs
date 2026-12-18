import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DesktopUpdate } from '../../src/main/updates/update.mjs'
import { sha256 } from '../../src/main/updates/protocol.mjs'
import {
  activity,
  deliver,
  exit,
  lastCheck,
  now,
  offer,
  ready,
  response,
  sample,
  signed,
  space,
  start,
  vectors
} from './update-fixture.mjs'

function confirmed(f) {
  assert.equal(f.client.confirm(offer(f).offer).phase, 'confirmed')
}
function untouched(f) {
  assert.equal(f.journal.held, null)
  assert.deepEqual(f.journal.outcomes, [])
}
function failClosed(f, actual, code) {
  assert.deepEqual(actual, { phase: 'stopped', code })
  untouched(f)
}

test('each busy or unknown activity state prevents advancing without losing the confirmed choice', () => {
  const f = sample()
  confirmed(f)
  for (const edit of [
    { activeTasks: 1 },
    { operations: 1 },
    { pendingWrites: 1 },
    { unsaved: true },
    { activeTasks: undefined },
    { quitting: true },
    { systemShutdown: true }
  ])
    assert.equal(f.client.download({ ...activity, ...edit }, space).phase, 'deferred')
  assert.equal(f.client.download(null, space).phase, 'deferred')
  assert.equal(f.client.download(activity, space).phase, 'connecting')
  untouched(f)
})

test('insufficient download, staging or rollback space and unsafe integer sums reject before transfer', () => {
  for (const edit of [
    { stageFree: 3000 },
    { stageFree: 0 },
    { stageFree: undefined },
    { rollbackBytes: 0 },
    { stageBytes: Number.MAX_SAFE_INTEGER },
    { stageBytes: 0 },
    { sharedVolume: undefined },
    { sharedVolume: false, downloadFree: 1 },
    { sharedVolume: false, downloadFree: 800, stageFree: 2999 }
  ]) {
    const f = sample()
    confirmed(f)
    failClosed(f, f.client.download(activity, { ...space, ...edit }), 'disk')
  }
  const f = sample()
  confirmed(f)
  assert.equal(
    f.client.download(activity, {
      ...space,
      sharedVolume: false,
      stageFree: 3000,
      downloadFree: f.body.length
    }).phase,
    'connecting'
  )
})

test('stale confirmation, expired after a busy deferral or invalid clock cannot start the transfer', () => {
  for (const deferred of [false, true]) {
    const f = sample()
    let at = now
    const c = (f.client = new DesktopUpdate({ ...f.options, clock: () => at }))
    const { offer: candidate } = offer(f)
    if (deferred) {
      c.confirm(candidate)
      c.download(null, space)
    }
    at = Date.parse(candidate.expires_at)
    failClosed(f, deferred ? c.download(activity, space) : c.confirm(candidate), 'expired-or-future')
  }
})

test('a newer pause observed locally prevents confirmation, download or an unnecessary quit', () => {
  for (const phase of ['offer', 'deferred', 'ready']) {
    const f = sample()
    let candidate
    if (phase === 'offer') candidate = offer(f).offer
    if (phase === 'deferred') {
      confirmed(f)
      f.client.download(null, space)
    }
    if (phase === 'ready') ready(f)
    assert.equal(offer({ ...f, client: new DesktopUpdate(f.options) }, f.lane.stopped).code, 'stopped')
    const result =
      phase === 'offer'
        ? f.client.confirm(candidate)
        : phase === 'deferred'
          ? f.client.download(activity, space)
          : f.client.requestExit(f.exitInput)
    failClosed(f, result, 'superseded')
  }
})

test('the first anonymous response cannot serve as the final network observation', () => {
  const f = sample(),
    c = f.client,
    r = c.check('manual').request
  const first = response(r, f.lane.available)
  c.confirm(c.checked(r, first).offer)
  const download = c.download(activity, space).request
  c.connected(download, response(download))
  c.chunk(download, f.body)
  c.downloaded(download, f.lease, f.evidence)
  c.requestExit(f.exitInput)
  const fresh = c.afterExit(exit).request
  failClosed(f, c.rechecked(fresh, first, f.finalInput), 'transport')
})

for (const lane of vectors.lanes) {
  const id = lane.edition + '/' + lane.target
  test(id + ' | cancellation is terminal before native ownership, stale callbacks stay inert', () => {
    for (const phase of [
      'checking',
      'offered',
      'confirmed',
      'deferred',
      'connecting',
      'downloading',
      'ready',
      'await-exit',
      'rechecking'
    ]) {
      const f = sample(lane),
        c = f.client
      let request
      switch (phase) {
        case 'checking':
          request = c.check('manual').request
          break
        case 'offered':
          offer(f)
          break
        case 'confirmed':
          confirmed(f)
          break
        case 'deferred':
          confirmed(f)
          c.download(null, space)
          break
        case 'connecting':
          confirmed(f)
          request = c.download(activity, space).request
          break
        case 'downloading':
          request = start(f)
          c.chunk(request, f.body.subarray(0, 1))
          break
        case 'ready':
          ready(f)
          break
        case 'await-exit':
          ready(f)
          c.requestExit(f.exitInput)
          break
        case 'rechecking':
          request = lastCheck(f)
          break
      }
      assert.equal(c.phase, phase)
      assert.equal(c.cancel().phase, 'cancelled')
      assert.equal(c.checked(request, {}).code, 'not-applicable')
      assert.equal(c.connected(request, {}).code, 'not-applicable')
      assert.equal(c.chunk(request, f.body).code, 'not-applicable')
      assert.equal(c.downloaded(request, f.lease, f.evidence).code, 'not-applicable')
      assert.equal(c.rechecked(request, {}, f.finalInput).code, 'not-applicable')
      assert.equal(c.afterExit(exit).code, 'not-applicable')
      assert.equal(c.phase, 'cancelled')
      untouched(f)
    }
  })

  test(id + ' | interrupted check, interrupted object, interrupted final check and redirect stop', () => {
    for (const which of ['check', 'partial', 'recheck']) {
      const f = sample(lane),
        c = f.client
      const r = which === 'check' ? c.check('manual').request : which === 'partial' ? start(f) : lastCheck(f)
      if (which === 'partial') c.chunk(r, f.body.subarray(0, 1))
      assert.equal(c.interrupted({ ...r }).code, 'not-applicable')
      failClosed(f, c.interrupted(r), 'interrupted')
      assert.equal(c.downloaded(r, f.lease, f.evidence).code, 'not-applicable')
    }
    const f = sample(lane)
    confirmed(f)
    const d = f.client.download(activity, space).request
    failClosed(f, f.client.connected(d, { ...response(d), redirected: true }), 'transport')
  })

  test(id + ' | payload truncation, overflow and same-length corruption fail before handoff', () => {
    for (const kind of ['truncated', 'overflow', 'substituted']) {
      const f = sample(lane),
        c = f.client,
        r = start(f)
      if (kind === 'overflow') {
        failClosed(f, c.chunk(r, Buffer.alloc(f.body.length + 1)), 'size')
        continue
      }
      const bytes = Buffer.from(f.body)
      if (kind === 'substituted') bytes[0] ^= 1
      c.chunk(r, kind === 'truncated' ? bytes.subarray(1) : bytes)
      failClosed(f, c.downloaded(r, f.lease, f.evidence), kind === 'truncated' ? 'size' : 'sha256')
    }
  })

  test(id + ' | tray, veto, live helper, unflushed writes or OS sign-out never count as full exit', () => {
    for (const k of Object.keys(exit)) {
      const f = sample(lane)
      ready(f)
      f.client.requestExit(f.exitInput)
      failClosed(f, f.client.afterExit({ ...exit, [k]: !exit[k] }), 'exit-incomplete')
    }
    const f = sample(lane),
      r = lastCheck(f)
    failClosed(
      f,
      f.client.rechecked(r, response(r, lane.available), {
        ...f.finalInput,
        exit: { ...exit, allProcessesEnded: false }
      }),
      'exit-incomplete'
    )
  })

  test(
    id + ' | stop, withdrawal, no offer, expired, replacement and a distinct new release after consent',
    () => {
      for (const [state, code] of [
        ['none', 'none'],
        ['stopped', 'stopped'],
        ['withdrawn', 'withdrawn'],
        ['expired', 'expired-or-future'],
        ['replacement', 'replaced'],
        ['new', 'offer-changed']
      ]) {
        const f = sample(lane),
          r = lastCheck(f)
        const doc = { ...f.target, serial: 10 }
        if (state === 'expired') doc.expires_at = vectors.now
        if (state === 'replacement') doc.sha256 = sha256('changed')
        if (state === 'new')
          Object.assign(doc, { build: 12, install_id: 'a'.repeat(32), sha256: sha256('next') })
        failClosed(f, f.client.rechecked(r, response(r, lane[state] ?? signed(doc)), f.finalInput), code)
      }
      const f = sample(lane),
        r = lastCheck(f)
      const same = signed({ ...f.target, serial: 2, issued_at: '2026-12-16T04:29:59Z' })
      assert.equal(f.client.rechecked(r, response(r, same), f.finalInput).phase, 'delivered')
      assert.equal(f.journal.record.serial, 2)
    }
  )

  test(id + ' | replaced, unlocked or newly inaccessible staged file never reaches the native owner', () => {
    for (const change of [
      { id: '1'.repeat(32) },
      { bytes: 0 },
      { sha256: sha256('other') },
      { private: false },
      { noReplace: false },
      { held: false }
    ]) {
      const f = sample(lane),
        r = lastCheck(f)
      failClosed(
        f,
        f.client.rechecked(r, response(r, lane.available), {
          ...f.finalInput,
          lease: { ...f.lease, ...change }
        }),
        'changed-artifact'
      )
    }
    const f = sample(lane),
      r = lastCheck(f)
    failClosed(
      f,
      f.client.rechecked(r, response(r, lane.available), {
        ...f.finalInput,
        space: { ...space, stageFree: 2999 }
      }),
      'disk'
    )
    const g = sample(lane)
    ready(g)
    failClosed(g, g.client.requestExit({ ...g.exitInput, space: { ...space, stageFree: 2999 } }), 'disk')
  })

  test(id + ' | losing the compare-and-exchange or journal receipt is terminal, never success', () => {
    const f = sample(lane),
      r = lastCheck(f)
    f.journal.claim = () => false
    const rejected = f.client.rechecked(r, response(r, lane.available), f.finalInput)
    assert.equal(rejected.handoff, undefined)
    assert.equal(rejected.code, 'handoff-unavailable')
    untouched(f)
    const g = sample(lane),
      h = deliver(g)
    g.journal.finish = () => false
    assert.equal(g.client.completed(h, g.report).phase, 'restart-required')
    assert.equal(g.client.restarted(h, g.evidence.restart).phase, 'recovery-required')
    assert.deepEqual(g.journal.outcomes, [])
    assert.equal(g.journal.held, h)
  })

  test(
    id + ' | an old attempt cannot supply a matching package receipt or restart to the new attempt',
    () => {
      const a = sample(lane),
        h = deliver(a)
      assert.equal(a.client.completed(h, { ...a.report, leaseId: '0'.repeat(32) }).code, 'unbound-completion')
      assert.deepEqual(a.journal.outcomes, [])
      const b = sample(lane),
        j = deliver(b)
      b.client.completed(j, b.report)
      assert.equal(
        b.client.restarted(j, { ...b.evidence.restart, leaseId: '0'.repeat(32) }).code,
        'unbound-restart'
      )
      assert.deepEqual(b.journal.outcomes, [])
    }
  )

  test(id + ' | a fresh restart with wrong identity or mismatched tree never earns success', () => {
    for (const change of [
      { build: 10 },
      { installId: 'b'.repeat(32) },
      { treeSha256: sha256('wrong tree') }
    ]) {
      const f = sample(lane),
        h = deliver(f)
      const r = f.evidence.restart
      assert.equal(f.client.completed(h, f.report).phase, 'restart-required')
      assert.equal(f.client.restarted(h, { ...r, app: { ...r.app, ...change } }).phase, 'recovery-required')
      assert.equal(f.client.restarted(h, r).code, 'not-applicable')
      assert.deepEqual(f.journal.outcomes, [])
    }
  })

  if (lane.target === 'darwin-arm64') {
    test(
      id + ' | absent Mac adapter, untrusted installer, denied authorisation and missing PKG receipt',
      () => {
        const f = sample(lane)
        f.client = new DesktopUpdate({ ...f.options, mac: null })
        const req = start(f)
        f.client.chunk(req, f.body)
        failClosed(f, f.client.downloaded(req, f.lease, f.evidence), 'package-unverified')
        const g = sample(lane),
          r = lastCheck(g)
        g.evidence.pkg.notarized = false
        failClosed(g, g.client.rechecked(r, response(r, lane.available), g.finalInput), 'package-unverified')
        const a = sample(lane),
          h = deliver(a)
        assert.equal(
          a.client.completed(h, { ...a.report, authorization: 'denied' }).phase,
          'recovery-required'
        )
        const b = sample(lane),
          j = deliver(b)
        b.client.completed(j, b.report)
        assert.equal(
          b.client.restarted(j, { ...b.evidence.restart, receiptId: '' }).phase,
          'recovery-required'
        )
      }
    )
  }
}
