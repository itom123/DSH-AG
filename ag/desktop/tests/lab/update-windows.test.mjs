import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDeepStrictEqual as equal } from 'node:util'
import { sha256 } from '../../src/main/updates/protocol.mjs'
import { DesktopUpdate } from '../../src/main/updates/update.mjs'
import { verifyWindowsPackage } from '../../src/main/updates/windows-update.mjs'
import { deliver, lastCheck, response, sample, start, vectors } from './update-fixture.mjs'

// Isolated in-memory model of InstallExchange.cs boundaries. It models
// publication as one commit. It cannot prove Windows/KTM or disk behaviour.
function model(f, interrupt) {
  const before = {
    app: f.host.current,
    link: f.host.current.exe,
    arp: f.host.current.arp,
    unknown: 'private-extra',
    protected: {
      encryptedAccount: 'mock-account',
      dshHistory: ['mock-session'],
      pairing: 'mock-pair',
      settings: 'mock-language',
      projects: ['mock-project']
    },
    peer: { tree: sha256('synthetic-peer'), registered: true, shortcut: 'other-edition' }
  }
  const copy = structuredClone(before)
  let visible = before
  const transaction = structuredClone(before)
  const steps = ['validated', 'reserved', 'moved', 'published', 'committed', 'cleanup']
  for (const step of steps) {
    if (step === 'reserved') delete transaction.app
    if (step === 'moved') transaction.app = structuredClone(f.evidence.app)
    if (step === 'published') {
      transaction.link = transaction.app.exe
      transaction.arp = transaction.app.arp
    }
    if (step === 'committed') visible = transaction
    if (interrupt === step) break
  }
  assert.deepEqual(visible.peer, copy.peer)
  assert.deepEqual(visible.protected, copy.protected)
  assert.equal(visible.unknown, copy.unknown)
  const committed = visible === transaction
  if (!committed) assert.deepEqual(visible, copy)
  return {
    ...f.report,
    committed,
    exitCode: interrupt ? 2 : 0,
    prior: visible.app,
    peerUnchanged: equal(visible.peer, copy.peer),
    protectedDataPreserved: equal(visible.protected, copy.protected),
    exchange: equal(visible, copy) ? 'rollback-verified' : 'published'
  }
}

for (const lane of vectors.lanes.filter(item => item.target === 'win32-x64')) {
  const id = lane.edition + '/win32-x64'
  test(id + ' | signature, pinned publisher, ownership, full inventory and recovery checks', () => {
    const f = sample(lane)
    const changes = {
      host: { arch: 'arm64', channel: 'review', edition: 'wrong', trust: {}, current: null },
      current: {
        root: 'LocalAppData/Programs/Other',
        shellMatches: false,
        currentUser: false,
        arp: 'HKLM/other',
        canonical: false,
        metadataAuthenticated: false,
        exe: 'foreign.exe'
      },
      setup: {
        authenticode: 'unsigned',
        publisherSpkiSha256: sha256('other publisher'),
        codeSigning: false,
        revocationChecked: false,
        sameArtifact: false,
        sha256: sha256('replacement'),
        bytes: 1,
        format: 'zip',
        osSupported: false,
        scope: 'allUsers',
        arch: 'arm64',
        catalog: lane.edition === 'managed' ? 'personal' : 'employee',
        targetName: 'Other',
        appId: 'org.getag.desktop.review',
        version: '0.7.1',
        exchangeVerified: false,
        ntfsTransactions: false,
        onlyTargetEdition: false,
        previous: null,
        next: null
      },
      app: {
        metadataAuthenticated: false,
        version: '0.7.1',
        build: 10,
        installId: f.host.installId,
        arch: 'x86',
        publisherSpkiSha256: sha256('different publisher'),
        authenticode: 'invalid',
        fullInventoryVerified: false,
        appId: 'other',
        exe: 'another.exe'
      }
    }
    for (const [where, mutations] of Object.entries(changes))
      for (const [field, value] of Object.entries(mutations)) {
        const { host, target, evidence } = structuredClone({
          host: f.host,
          target: f.target,
          evidence: f.evidence
        })
        const item = where === 'host' ? host : where === 'current' ? host.current : evidence[where]
        item[field] = value
        assert.equal(verifyWindowsPackage({ host, target, evidence }).ok, false, where + '.' + field)
      }
    for (const key of ['treeSha256', 'exeSha256', 'asarSha256', 'recoverySha256'])
      for (const which of ['previous', 'next']) {
        const e = structuredClone(f.evidence)
        e.setup[which][key] = sha256('unexpected')
        assert.equal(verifyWindowsPackage({ ...f, evidence: e }).ok, false, which + '.' + key)
      }
    const other = sample(vectors.lanes.find(x => x.target === lane.target && x.edition !== lane.edition))
    assert.equal(verifyWindowsPackage({ ...f, evidence: other.evidence }).ok, false)
  })

  test(id + ' | unsigned download and subsequent installed target drift block handoff', () => {
    const f = sample(lane),
      req = start(f)
    f.client.chunk(req, f.body)
    f.evidence.setup.authenticode = 'unsigned'
    assert.equal(f.client.downloaded(req, f.lease, f.evidence).code, 'package-unverified')
    for (const edit of [
      null,
      { canonical: false },
      { arp: 'HKCU64/other' },
      { recoverySha256: sha256('unknown') },
      { fullInventoryVerified: false },
      { shellMatches: false }
    ]) {
      const g = sample(lane),
        r = lastCheck(g)
      g.evidence.observed = edit ? { ...g.evidence.observed, ...edit } : null
      assert.equal(
        g.client.rechecked(r, response(r, lane.available), g.finalInput).code,
        'package-unverified'
      )
      assert.equal(g.journal.held, null)
    }
  })

  test(id + ' | precommit interruption, verified prior state and same-build-target retry', () => {
    for (const boundary of ['validated', 'reserved', 'moved', 'published']) {
      const f = sample(lane),
        h = deliver(f)
      const report = model(f, boundary)
      assert.equal(f.client.completed(h, report).code, 'rolled-back')
      assert.deepEqual(f.journal.outcomes, ['rolled-back'])
      // Start anew with the retained checkpoint. Consent and all checks recur.
      const retry = sample(lane)
      retry.options.journal = retry.journal = f.journal
      retry.client = new DesktopUpdate(retry.options)
      retry.lease.id =
        retry.report.leaseId =
        retry.evidence.restart.leaseId =
          sha256(boundary + ' retry').slice(0, 32)
      const next = deliver(retry)
      assert.notEqual(next.leaseId, h.leaseId)
      assert.equal(retry.client.completed(h, f.report).code, 'not-applicable')
      assert.equal(retry.client.completed(next, model(retry)).phase, 'restart-required')
      assert.equal(retry.client.restarted(next, retry.evidence.restart).phase, 'updated')
      assert.deepEqual(f.journal.outcomes, ['rolled-back', 'updated'])
    }
  })

  test(id + ' | incomplete evidence, failed rollback, late cleanup and child errors stay unresolved', () => {
    for (const edit of [
      { committed: true },
      { terminal: false },
      { exitCode: 4 },
      { exitCode: 3 },
      { exitCode: null },
      { exchange: 'unknown' },
      { peerUnchanged: false },
      { protectedDataPreserved: false },
      { prior: null },
      { prior: { ...sample(lane).host.current, asarSha256: sha256('foreign') } },
      { setupSha256: sha256('unbound') }
    ]) {
      const f = sample(lane),
        h = deliver(f)
      assert.equal(f.client.completed(h, { ...model(f, 'moved'), ...edit }).phase, 'recovery-required')
      assert.equal(f.journal.held, h)
      assert.deepEqual(f.journal.outcomes, [])
    }
    for (const boundary of ['committed', 'cleanup']) {
      const f = sample(lane),
        h = deliver(f)
      assert.equal(f.client.completed(h, model(f, boundary)).phase, 'recovery-required')
      assert.equal(f.client.restarted(h, f.evidence.restart).code, 'not-applicable')
      assert.deepEqual(f.journal.outcomes, [])
    }
  })

  test(id + ' | native cancellation, refused install, or bare exit code have distinct outcomes', () => {
    for (const [edit, code] of [
      [{ exitCode: 1, userCancelled: true }, 'cancelled'],
      [{ exitCode: 1 }, 'unchanged'],
      [{ exitCode: 2 }, 'unchanged']
    ]) {
      const f = sample(lane),
        h = deliver(f)
      const r = { ...model(f, 'validated'), exchange: 'not-started', ...edit }
      assert.equal(f.client.completed(h, r).code, code)
      assert.deepEqual(f.journal.outcomes, [code])
    }
    for (const exitCode of [0, 1, 2]) {
      const f = sample(lane),
        h = deliver(f)
      assert.equal(f.client.completed(h, { exitCode }).phase, 'recovery-required')
      assert.equal(f.journal.held, h)
    }
  })

  test(
    id + ' | launch health, fresh installed image and independent edition/data receipts are mandatory',
    () => {
      for (const field of [
        'previousProcessEnded',
        'newProcessReady',
        'uiReady',
        'hostReady',
        'peerUnchanged',
        'protectedDataPreserved'
      ]) {
        const f = sample(lane),
          h = deliver(f)
        f.client.completed(h, model(f))
        assert.equal(
          f.client.restarted(h, { ...f.evidence.restart, [field]: false }).phase,
          'recovery-required'
        )
        assert.deepEqual(f.journal.outcomes, [])
      }
      for (const edit of [
        { shellMatches: false },
        { authenticode: 'unknown' },
        { currentUser: false },
        { recoverySha256: sha256('wrong recovery') },
        { asarSha256: sha256('old content') }
      ]) {
        const f = sample(lane),
          h = deliver(f)
        f.client.completed(h, model(f))
        const r = f.evidence.restart
        assert.equal(f.client.restarted(h, { ...r, app: { ...r.app, ...edit } }).phase, 'recovery-required')
      }
    }
  )
}
