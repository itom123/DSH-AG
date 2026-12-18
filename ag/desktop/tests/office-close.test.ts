import assert from 'node:assert/strict'
import { test } from 'node:test'

const { fixture, finish, settle } = await import(new URL('./fixtures/office-close.mjs', import.meta.url).href)
const empty = {
  documents: 0,
  pendingOpens: 0,
  queues: 0,
  channels: 0,
  owners: 0,
  leases: 0,
  clientViews: 0,
  clientChannels: 0,
  held: 0
}

// The first six reproduce the pinned #46 observations. Assert the original outcomes separately
// so a broken open, missing operation, or a newly propagated rejection cannot pass as a reproduction.
const counterexamples = [
  ['detach', 'detach', {}],
  ['receiver-close', 'receiver', {}],
  ['editor-close', 'scratch', { documents: 1 }],
  ['lease-close', 'Office document lease', { documents: 1, channels: 1, owners: 1, clientChannels: 1 }],
  ['bad-exit', 'editor events', {}],
  ['no-eof-close', 'dispose', { documents: 1, queues: 1, clientViews: 1, clientChannels: 1 }],
  ['missing-exit', 'editor events', {}],
  ['exit-7', 'editor events', {}],
  ['service', 'services', {}],
  ['texture', 'textures', {}]
] as const

for (const [fault, reason, remaining] of counterexamples) {
  test('Office close evidence refuses ' + fault, async () => {
    const run = fixture(fault)
    const tab = run.open()
    await settle()
    const [rx] = run.forward.owners.keys()
    assert.ok(rx)
    if (fault === 'texture') run.frame(rx, 1)
    tab.abort()
    run.dispose()
    if (fault === 'receiver-close') {
      await settle()
      await run.forward.close(rx)
    }
    const { view, end, failures } = await finish(run, { frames: fault === 'texture' ? 1 : 0 })
    assert.deepEqual(view.loaded, ['v1'])
    assert.deepEqual(view.after, { ...empty, ...remaining })
    assert.deepEqual(view.calls.dispose, [fault === 'no-eof-close' ? 'pending' : 'fulfilled'])
    assert.deepEqual(
      view.ops,
      fault === 'lease-close'
        ? ['attachSurfaceTransport']
        : ['attachSurfaceTransport', 'detachSurfaceTransport']
    )
    assert.ok(failures.includes(reason), JSON.stringify(failures))
    if (['detach', 'receiver', 'scratch', 'Office document lease'].includes(reason))
      assert.deepEqual(view.calls[reason], ['rejected'])
    if (fault === 'receiver-close') assert.deepEqual(end.calls.receiver, ['rejected'])
    if (fault === 'editor-close') {
      assert.deepEqual(end.after, empty)
      assert.deepEqual(end.calls.document, ['rejected', 'rejected'])
    }
    if (fault === 'lease-close') assert.equal(view.signals[0].length, 1)
    if (fault === 'bad-exit')
      assert.deepEqual(view.signals[0].slice(2), [['close', 7, null], 'stop requested'])
    if (fault === 'no-eof-close') {
      assert.equal(view.signals[0].at(-1), 'EOF')
      assert.equal(view.pending.scratch, 1)
      assert.equal(view.calls.scratch, undefined)
    }
    if (fault === 'missing-exit') assert.deepEqual(view.signals[0].slice(2), [['close', 0, null]])
    if (fault === 'exit-7')
      assert.deepEqual(view.signals[0].slice(2), [
        ['exit', 7, null],
        ['close', 0, null]
      ])
    if (fault === 'service') assert.equal(end.services.claimed, true)
    if (fault === 'texture') assert.deepEqual(end.textures, [{ returns: 0 }])
  })
}

test('Office hides without release, drops stale and late frames, and waits for the borrowed frame', async () => {
  const run = fixture()
  const tab = run.open()
  await settle()
  const [id] = run.host.documents.keys()
  const { rx } = run.connection.frameForwardingSession(id)
  const shown: number[] = []
  const errors: unknown[] = []
  let finishDrawing!: () => void
  const drawing = new Promise<void>(resolve => {
    finishDrawing = resolve
  })
  const stop = rx.consume(
    ({ metadata }: { metadata: { frameId: number } }) => {
      shown.push(metadata.frameId)
      return drawing
    },
    (error: unknown) => errors.push(error)
  )
  await rx.setViewport({ version: 2, width: 80, height: 60, visible: true, deviceScaleFactor: 1 })
  run.frame(rx.rx, 1)
  run.frame(rx.rx, 2)
  await settle()
  assert.deepEqual(shown, [2])
  stop()
  tab.hide()
  await settle()
  assert.equal(run.views.getSnapshot()[0].attached, false)
  assert.equal(run.snapshot().after.leases, 1)
  assert.equal(run.host.documents.has(id), true)
  assert.equal(run.snapshot().calls.release, undefined)
  tab.show()
  assert.equal(run.views.getSnapshot()[0].attached, true)
  tab.abort()
  run.dispose()
  await settle()
  const draining = run.snapshot()
  assert.deepEqual(draining.calls.dispose, ['pending'])
  assert.deepEqual(draining.calls.clientReceiver, ['pending'])
  assert.deepEqual(draining.textures, [{ returns: 1 }, { returns: 0 }])
  finishDrawing()
  await settle()
  run.frame(rx.rx, 2)
  const { failures, end } = await finish(run, { frames: 3 })
  assert.deepEqual(shown, [2])
  assert.deepEqual(end.loaded, ['v1'])
  assert.deepEqual(errors, [])
  assert.deepEqual(failures, [])
})

test('Office tab cancellation during open waits for the late document without reporting it loaded', async () => {
  const run = fixture('defer')
  const tab = run.open()
  await settle()
  tab.abort()
  run.dispose()
  await settle()
  const cancelled = run.snapshot()
  assert.equal(cancelled.after.pendingOpens, 1)
  assert.equal(cancelled.after.clientViews, 1)
  assert.deepEqual(cancelled.calls.dispose, ['pending'])
  run.resume()
  const { end, failures } = await finish(run)
  assert.deepEqual(end.loaded, [])
  assert.deepEqual(failures, [])
})

test('Office tab reuse keeps each session bound to its own document and drops stale callbacks', async () => {
  const run = fixture()
  const first = run.open()
  await settle()
  const [id] = run.host.documents.keys()
  const { sid, ...request } = run.snapshot().requests[0]
  assert.equal(sid, 'A')
  const tryOpen = async (sessionId: string, path: string) => {
    const stream = run.host.open(
      { ...run.scope, sessionId },
      { ...request, path },
      new AbortController().signal
    )
    return stream.next()
  }
  await assert.rejects(tryOpen('B', request.path), /already bound/)
  await assert.rejects(tryOpen('A', '/work/A/other.docx'), /already bound/)
  assert.equal(run.host.documents.has(id), true)
  first.abort()
  await settle()
  const second = run.open('B')
  await settle()
  first.hide()
  first.unmount()
  await settle()
  const [next] = run.host.documents.keys()
  assert.notEqual(next, id)
  assert.equal(run.host.documents.get(next).sessionId, 'B')
  assert.equal(run.views.getSnapshot()[0].attached, true)
  assert.equal(run.connection.leases.has(next), true)
  second.abort()
  run.dispose()
  const { end, failures } = await finish(run, { documents: 2 })
  assert.deepEqual(end.loaded, ['v1', 'v1'])
  assert.deepEqual(
    end.released.map(([key, session]: string[]) => [key, session]),
    [
      [id, 'A'],
      [next, 'B']
    ]
  )
  assert.deepEqual(failures, [])
})

// Losing the open stream abandons delivery. It does not transfer the Host's cleanup to the client.
for (const stage of ['opening', 'awaiting orphan timeout', 'released']) {
  test('Office abandoned open checks host resources while ' + stage, async () => {
    const run = fixture('defer')
    const controller = new AbortController()
    const request = {
      address: 'dsh-resource://file/session/A//work/A/sample.docx',
      path: '/work/A/sample.docx',
      owner: 'doc-slot',
      revision: 1
    }
    const stream = run.host.open(run.scope, request, controller.signal)
    const delivery = Promise.all([stream.next(), stream.next(), stream.next()])
    await settle()
    controller.abort()
    run.dispose()
    await settle()
    const abandoned = run.snapshot()
    assert.deepEqual(abandoned.calls.dispose, ['fulfilled'])
    assert.equal(abandoned.after.pendingOpens, 1)
    assert.equal(abandoned.after.queues, 1)
    const [fonts, engine, closed] = await delivery
    assert.deepEqual([fonts.value.stage, engine.value.stage, closed.done], ['fonts', 'engine', true])
    if (stage === 'opening') {
      const { end, failures } = await finish(run, { orphan: true })
      assert.ok(failures.includes('pendingOpens') && failures.includes('queues'))
      assert.deepEqual(end.calls.unload, ['pending'])
      run.resume()
      await settle()
      assert.deepEqual(run.snapshot().calls.unload, ['fulfilled'])
      assert.deepEqual(run.snapshot().after, empty)
      return
    }
    run.resume()
    await settle()
    assert.equal(run.snapshot().after.documents, 1)
    assert.equal(run.snapshot().after.leases, 0)
    const expire = stage === 'released'
    if (expire) run.expireOrphan()
    const { view, end, failures } = await finish(run, { orphan: true })
    assert.deepEqual(end.after, empty)
    assert.deepEqual(end.calls.document, ['fulfilled'])
    assert.equal(view.after.documents, expire ? 0 : 1)
    if (expire) assert.deepEqual(failures, [])
    else assert.ok(failures.includes('documents'))
  })
}
