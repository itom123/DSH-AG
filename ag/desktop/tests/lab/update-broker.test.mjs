// Synthetic native observations only. No network, fork, install or production trust.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { UpdateBroker } from '../../src/main/updates/broker.mjs'
import { readManifest, requestStream } from '../../src/main/updates/transport.mjs'
import { publicView } from '../../src/main/updates/status.mjs'
import { validateInputs, origin } from '../../src/main/updates/inputs.mjs'
import { releaseInputs } from '../../src/main/updates/release-inputs.mjs'
import { createNativeHost } from '../../src/main/updates/native-host.mjs'
import { protectedJournal } from '../../src/main/updates/journal.mjs'
import { protectedReceipts } from '../../src/main/updates/receipts.mjs'
import { sample, vectors, policy, activity, exit, space, response, now } from './update-fixture.mjs'

function harness(lane = vectors.lanes[0], options = {}) {
  const f = sample(lane),
    states = [],
    receipts = [],
    writes = [],
    counts = { installs: 0, cleanup: 0, opens: 0 }
  const native = {
    host: f.host,
    clock: () => now,
    journal: f.journal,
    readReceipt: async () => options.recovered,
    activity: async () => (options.busy ? { ...activity, activeTasks: 1 } : activity),
    reserve: async () => space,
    openDownload: async () => {
      ++counts.opens
      return {
        id: f.lease.id,
        path: 'SYNTHETIC-NONEXECUTABLE',
        handle: {
          stat: async () => ({ isFile: () => true, nlink: 1, size: 0 }),
          write: async (chunk, offset, size) => {
            // Exercise partial writes as well as streaming.
            const length = Math.min(size, 3)
            writes.push(Buffer.from(chunk.subarray(offset, offset + length)))
            return { bytesWritten: length }
          },
          sync: async () => {}
        }
      }
    },
    inspect: async () => ({ lease: f.lease, evidence: f.evidence, space }),
    armExit: async () => {},
    waitForDeliberateExit: async () => options.exit ?? exit,
    writeReceipt: async view => {
      receipts.push(view)
      if (options.receiptError) throw Error('disk')
    },
    install: async () => {
      ++counts.installs
      if (options.installError) throw Error('uncertain')
      return options.report ?? f.report
    },
    restart: async () => f.evidence.restart,
    cleanup: async () => {
      ++counts.cleanup
    }
  }
  let manifests = 0
  const transport = async (request, signal, manifest) => {
    assert.equal(new URL(request.url).origin, origin)
    assert.equal(request.credentials, 'omit')
    if (options.networkError) throw Error('offline')
    const body = manifest ? (++manifests === 2 && options.withdraw ? lane.withdrawn : lane.available) : f.body
    return { response: response(request), stream: Readable.from([Buffer.from(body)]) }
  }
  const broker = new UpdateBroker({
    native,
    policy: { ...policy, origin },
    transport,
    publish: view => states.push(view)
  })
  return { f, broker, native, states, receipts, writes, counts }
}

for (const lane of vectors.lanes) {
  test(
    lane.edition +
      '/' +
      lane.target +
      ' broker checks automatically, waits for consent/normal exit and verifies restart',
    async () => {
      const h = harness(lane),
        { broker } = h
      await broker.check()
      assert.equal(broker.view.phase, 'offered')
      assert.equal(h.counts.opens, 0)
      assert.equal(broker.consent('0'.repeat(32)).phase, 'offered')
      const token = broker.view.token
      broker.consent(token)
      assert.notEqual(broker.view.phase, 'offered')
      // A deliberate full quit is an independent main-process action.
      broker.armExit({ orderly: true, sessionEnding: false, shutdownFailed: false })
      await broker.settled()
      assert.equal(broker.view.phase, 'updated')
      assert.equal(h.counts.installs, 1)
      assert.equal(h.counts.cleanup, 1)
      assert.equal(Buffer.concat(h.writes).equals(h.f.body), true)
      assert.deepEqual(
        h.receipts.map(x => x.phase),
        ['delivered', 'restart-required', 'updated']
      )
      broker.consent(token)
      assert.equal(h.counts.installs, 1)
    }
  )
}

test('publication withdrawn after normal exit blocks native install', async () => {
  const h = harness(undefined, { withdraw: true })
  await h.broker.check()
  h.broker.consent(h.broker.view.token)
  h.broker.armExit({ orderly: true, sessionEnding: false, shutdownFailed: false })
  await h.broker.settled()
  assert.equal(h.broker.view.code, 'withdrawn')
  assert.equal(h.counts.installs, 0)
  assert.equal(h.counts.cleanup, 1)
})

test('OS shutdown, failed exit and crash cannot turn consent into installation', async () => {
  for (const intent of [
    undefined,
    { orderly: false, sessionEnding: false, shutdownFailed: false },
    { orderly: true, sessionEnding: true, shutdownFailed: false },
    { orderly: true, sessionEnding: false, shutdownFailed: true }
  ]) {
    const h = harness()
    await h.broker.check()
    h.broker.consent(h.broker.view.token)
    if (intent) h.broker.armExit(intent)
    else h.broker.parentDisconnected()
    await h.broker.settled()
    assert.equal(h.counts.installs, 0)
  }
  const h = harness(undefined, { exit: { ...exit, writesFlushed: false } })
  await h.broker.check()
  h.broker.consent(h.broker.view.token)
  h.broker.armExit({ orderly: true, sessionEnding: false, shutdownFailed: false })
  await h.broker.settled()
  assert.equal(h.counts.installs, 0)
  assert.equal(h.broker.view.code, 'exit-incomplete')
})

test('busy consent can be cancelled without a download or quit', async () => {
  const h = harness(undefined, { busy: true })
  await h.broker.check()
  h.broker.consent(h.broker.view.token)
  h.broker.cancel()
  await h.broker.settled()
  assert.equal(h.broker.view.phase, 'cancelled')
  assert.equal(h.counts.opens, 0)
})

test('fresh discovery invalidates an older consent token', async () => {
  const h = harness()
  await h.broker.check()
  const old = h.broker.view.token
  await h.broker.check()
  assert.notEqual(old, h.broker.view.token)
  assert.equal(h.broker.consent(old).phase, 'offered')
  assert.equal(h.counts.opens, 0)
})

test('uncertain native handoff or receipt failure retains artifact and blocks retry', async () => {
  for (const options of [{ installError: true }, { receiptError: true }, { report: {} }]) {
    const h = harness(undefined, options)
    await h.broker.check()
    h.broker.consent(h.broker.view.token)
    h.broker.armExit({ orderly: true, sessionEnding: false, shutdownFailed: false })
    await h.broker.settled()
    assert.equal(h.broker.view.phase, 'recovery-required')
    assert.equal(h.counts.cleanup, 0)
    await h.broker.check()
    assert.equal(h.broker.view.phase, 'recovery-required')
  }
})

test('offline discovery fails closed; pending receipt recovery prevents another attempt', async () => {
  const offline = harness(undefined, { networkError: true })
  await offline.broker.check()
  assert.equal(offline.broker.view.phase, 'stopped')
  assert.equal(offline.counts.opens, 0)
  const h = harness(undefined, { recovered: { phase: 'recovery-required', code: 'verify-installation' } })
  await h.broker.recover()
  await h.broker.check()
  assert.equal(h.broker.view.phase, 'recovery-required')
})

test('armed normal quit can outlive parent IPC; corrupted receipt cannot restart discovery', async () => {
  const h = harness()
  await h.broker.check()
  h.broker.consent(h.broker.view.token)
  h.broker.armExit({ orderly: true, sessionEnding: false, shutdownFailed: false })
  h.broker.parentDisconnected()
  await h.broker.settled()
  assert.equal(h.broker.view.phase, 'updated')
  const broken = harness()
  broken.native.readReceipt = async () => {
    throw Error('corrupt')
  }
  await broken.broker.recover()
  await broken.broker.check()
  assert.equal(broken.broker.view.phase, 'recovery-required')
  assert.equal(broken.counts.opens, 0)
})

test('public projection is idempotent and strips platform, manifest and host capabilities', () => {
  const view = publicView(
    {
      phase: 'offered',
      code: 'available',
      token: '1'.repeat(32),
      offer: sample().target,
      request: { url: 'SECRET' },
      handoff: { path: 'SECRET' }
    },
    sample().host
  )
  assert.deepEqual(publicView(view), view)
  assert.equal(JSON.stringify(view).includes('SECRET'), false)
  assert.equal('sha256' in view, false)
  assert.equal('install_id' in view, false)
})

test('unapproved compiler fixture and shipped native adapter remain disabled', async () => {
  assert.equal(releaseInputs.enabled, false)
  assert.throws(() => validateInputs(releaseInputs, {}), /release-inputs-required/)
  await assert.rejects(createNativeHost(), /native-broker-required/)
})

test('manifest reading is bounded while streaming; forbidden origins fail before I/O', async () => {
  await assert.rejects(
    readManifest({ maxBytes: 4 }, undefined, async () => ({
      response: {},
      stream: Readable.from([Buffer.from('123'), Buffer.from('45')])
    })),
    /size/
  )
  for (const url of [
    'http://api.getag.org/x',
    'https://example.invalid/x',
    origin + '/api/v1/desktop/updates/v1/stable/personal/win32-x64?user=x'
  ])
    assert.throws(() => requestStream({ url }, undefined), /transport/)
})

test('journal adapter preserves CAS identity, refuses insecure stores and never initializes missing records', () => {
  assert.throws(() => protectedJournal({}, '/lane'), /checkpoint/)
  let value = { route: '/lane', serial: 1 }
  const store = {
    protected: true,
    rollbackResistant: true,
    recovered: true,
    read: () => structuredClone(value),
    compareExchange: (_route, old, next) => {
      value = structuredClone(next)
      return true
    },
    claim: () => true,
    finish: () => true
  }
  const j = protectedJournal(store, '/lane'),
    first = j.read('/lane'),
    next = { ...first, serial: 2 }
  assert.equal(j.compareExchange(first, next), true)
  assert.equal(j.read('/lane'), next)
  const handoff = { leaseId: 'test' }
  assert.equal(j.claim(next, handoff), true)
  assert.equal(j.finish(handoff, 'updated'), true)
  value = undefined
  assert.throws(() => j.read('/lane'), /checkpoint/)
})

test('receipt requires authenticated lane, anchor and independent reconciliation', async () => {
  const store = {
    protected: true,
    rollbackResistant: true,
    recovered: true,
    readReceipt: async () => ({ route: '/wrong' }),
    authenticateReceipt: async () => true
  }
  const book = protectedReceipts(store, '/lane')
  await assert.rejects(book.readReceipt(), /checkpoint/)
  store.readReceipt = async () => ({ route: '/lane' })
  store.reconcileReceipt = async () => ({ phase: 'recovery-required', code: 'verify-installation' })
  assert.equal((await book.readReceipt()).phase, 'recovery-required')
})
