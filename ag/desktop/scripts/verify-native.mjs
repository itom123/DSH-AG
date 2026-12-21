// Read only. No app login, network connection, npm plugin import or evaluation of YAML expressions.
import { profileInventory } from './profile-inventory.mjs'
import { policy, verifyManagedBuild, verifyReviewBridge } from './parity/runtime-inputs.mjs'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { screenRuns } from './qa-screens.mjs'
import { toolRuns } from './qa-tools.mjs'
import { managedWindows, verifyBundles } from './verify-bundles.mjs'
import { writeReport } from './native-report.mjs'
import { extractFile, getRawHeader } from '@electron/asar'
import { FuseV1Options as F, getCurrentFuseWire, FuseState } from '@electron/fuses'
import { root, output, sha, packageInfo } from './runtime.mjs'
import {
  compiled,
  digest,
  evidence,
  featurePaths,
  fingerprint,
  frameScales,
  native,
  readJson,
  resources,
  runtime,
  windows
} from './native-evidence.mjs'
import { verifyShared } from './qa-native.mjs'
import pin from './dsh-sources.json' with { type: 'json' }

const version = packageInfo.version

// No personal fingerprint, review executable, QA, installation or receipt writes.
// Read the packaged PE resources back independently of the ASAR and its filename.
async function verifyManagedWindows() {
  assert.equal(process.platform, 'win32')
  assert.equal(process.arch, 'x64')
  const { verifyEntry, verifyFuses } = await import('./package-core.mjs')
  const { NtExecutable, NtExecutableResource, Resource } = await import('resedit')
  const folder = managedWindows()
  const files = join(folder, 'resources')
  const engine = join(files, 'runtime')
  const exe = join(folder, 'AG Desktop Managed.exe')
  const archive = join(files, 'app.asar')
  for (const path of [exe, archive]) assert.equal(realpathSync(path), path)
  for (const path of [
    'AG Desktop.exe',
    'AG Desktop Review.exe',
    'resources/default_app.asar',
    'resources/app'
  ])
    assert.ok(!existsSync(join(folder, path)), path)
  verifyEntry(archive, false, true)
  const read = path => extractFile(archive, join(...path.split('/')))
  const header = getRawHeader(archive).headerString
  verifyManagedBuild(JSON.parse(read('package.json')), read, root, header)
  verifyReviewBridge(read('main/index.mjs'), read('main/harness.cjs'), true, read('main/preload.cjs'))
  await verifyFuses(exe)
  const bytes = readFileSync(exe)
  const pe = bytes.readUInt32LE(0x3c)
  assert.equal(bytes.readUInt32LE(pe), 0x4550)
  assert.equal(bytes.readUInt16LE(pe + 4), 0x8664)
  const { entries } = NtExecutableResource.from(NtExecutable.from(bytes, { ignoreCert: true }))
  const records = Resource.VersionInfo.fromEntries(entries).flatMap(info =>
    info.getAvailableLanguages().map(locale => info.getStringValues(locale))
  )
  assert.ok(records.length)
  for (const record of records) {
    assert.equal(record.ProductName, 'AG_>')
    assert.equal(record.InternalName, 'AG Desktop Managed')
    assert.equal(record.OriginalFilename, 'AG Desktop Managed.exe')
  }
  const integrity = entries.filter(item => item.type === 'INTEGRITY' && item.id === 'ELECTRONASAR')
  assert.equal(integrity.length, 1)
  assert.deepEqual(JSON.parse(Buffer.from(integrity[0].bin).toString()), [
    { file: 'resources\\app.asar', alg: 'sha256', value: sha(header) }
  ])
  for (const file of ['ag.ico', 'ag-dark.ico'])
    assert.equal(digest(join(files, file)), digest(join(root, 'dist/managed/main', file)), file)
  assert.ok(!existsSync(join(engine, 'permissions.mjs')))
  // Keep the pinned feature inventory without loading the personal suite
  // fingerprint, which includes the separate review executable.
  for (const file of featurePaths(policy)) assert.equal(realpathSync(join(engine, file)), join(engine, file))
  for (const file of compiled)
    assert.equal(digest(join(engine, file)), digest(join(root, 'runtime', file)), file)
  assert.equal(digest(join(engine, 'node.exe')), digest(join(root, 'node_modules/node-win-x64/bin/node.exe')))
  const mount = join(files, 'lib/native/win32-x64')
  assert.equal(readJson(join(mount, 'source.json')).ref, pin.ref)
  for (const name of ['frame-forwarding', 'shared-texture-ingress', 'shared-texture-hop']) {
    const metadata = readJson(join(mount, name + '.json'))
    assert.equal(metadata.platform, 'win32-x64')
    assert.equal(digest(join(mount, name + '.node')), metadata.sha256)
    assert.equal(metadata.sha256, digest(join(root, 'lib/native/win32-x64', name + '.node')))
  }
  // profileInventory also enforces verifyRuntimeInputs, including all stock and reviewed pins.
  const { summary } = profileInventory(engine)
  const features = await verifyBundles(true)
  assert.equal(features.localSpeechBytes, 241357257)
  assert.equal(features.guides, 15)
  console.log(
    'Managed Windows package components only. No review, installer, activation, receipt or native acceptance.',
    summary
  )
}

const args = process.argv.slice(2)
if (args.includes('--managed')) {
  assert.deepEqual(args, ['--managed', '--components-only'])
  await verifyManagedWindows()
} else {
  const record = (name, value) =>
    writeFileSync(join(evidence, name + '.json'), JSON.stringify(value, null, 2) + '\n')
  const actual = fingerprint()
  const asar = join(resources, 'app.asar')
  verifyReviewBridge(extractFile(asar, 'main/index.mjs'), extractFile(asar, 'main/harness.cjs'))
  const entry = JSON.parse(extractFile(asar, 'package.json'))
  assert.equal(entry.version, version)
  assert.equal(entry.name, packageInfo.name)
  assert.equal(entry.productName, packageInfo.productName)
  assert.equal(entry.displayName, packageInfo.displayName)
  for (const path of [
    'main/index.mjs',
    'main/preload.cjs',
    'main/harness.cjs',
    'main/decision.cjs',
    'main/ag.png',
    'main/ag-dark.png',
    'ui/index.html'
  ]) {
    const bytes = extractFile(asar, path)
    assert.equal(sha(bytes), digest(join(root, 'dist', path)), path)
    if (path === 'main/index.mjs') {
      assert.ok(bytes.includes('https://api.getag.org'))
      assert.doesNotMatch(bytes.toString(), /AG_REVIEW_ORIGIN|AG_SHIPPED|process\.send\(/)
    }
  }
  for (const file of ['ag.ico', 'ag-dark.ico']) {
    assert.equal(digest(join(resources, file)), digest(join(root, 'dist/main', file)), file)
  }
  const wire = await getCurrentFuseWire(join(windows, 'AG Desktop.exe'))
  for (const key of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments'])
    assert.equal(wire[F[key]], FuseState.DISABLE, key)
  for (const key of [
    'OnlyLoadAppFromAsar',
    'EnableCookieEncryption',
    'EnableEmbeddedAsarIntegrityValidation'
  ])
    assert.equal(wire[F[key]], FuseState.ENABLE, key)
  assert.ok(!existsSync(join(runtime, 'permissions.mjs')))
  for (const file of compiled) assert.equal(digest(join(root, 'runtime', file)), actual.adapter[file], file)
  assert.equal(actual.node, digest(join(root, 'node_modules/node-win-x64/bin/node.exe')))
  const mount = join(resources, 'lib/native/win32-x64')
  assert.equal(readJson(join(mount, 'source.json')).ref, pin.ref)
  const addons = Object.fromEntries(
    ['frame-forwarding', 'shared-texture-ingress', 'shared-texture-hop'].map(name => [
      name,
      digest(join(mount, name + '.node'))
    ])
  )
  const { summary, bundles, hostModules, office, list, presets, presentation } = profileInventory(runtime)
  const features = await verifyBundles()
  assert.equal(features.localSpeechBytes, 241357257)
  assert.equal(features.guides, 15)
  record('native-components', {
    features,
    ...summary,
    scope:
      'Static resolution of all official base + web declarations in the Windows runtime. Conditional features and agent presets are evaluated only by Harness. See native/suite.json for exercised features.',
    bundles,
    presets,
    presentation,
    hostModules,
    addons,
    office,
    list
  })
  console.log('Static inventory', summary)

  if (!process.argv.includes('--components-only')) {
    const report = name => readJson(join(native, name + '.json'))
    const suite = report('suite')
    assert.equal(suite.version, version)
    assert.deepEqual(suite.build, actual)
    assert.equal(suite.runs.length, screenRuns + toolRuns + 15 + frameScales.length)
    for (const [file, hash] of Object.entries(suite.files)) {
      assert.match(file, /^(?:[a-z0-9-]+\.(?:png|json)|ag-motion\.mp4)$/)
      assert.equal(digest(join(native, file)), hash, file)
    }
    const check = name => {
      assert.ok(suite.files[name + '.json'])
      return report(name)
    }
    const startup = check('customer')
    assert.ok(
      startup.productionEntry &&
        startup.pendingRevocationChecked &&
        startup.calls === 0 &&
        startup.revoked &&
        startup.first.shown &&
        startup.restored.shown &&
        startup.restored.model
    )
    assert.equal(startup.requests.filter(path => path.endsWith('/token')).length, 1)
    for (const percent of [null, ...frameScales]) {
      const sample = percent === null ? startup : check('scale-' + percent)
      assert.ok(
        sample.productionEntry &&
          sample.first.isolated &&
          sample.pendingRevocationChecked &&
          sample.revoked &&
          sample.calls === 0
      )
      const frames = sample.frames
      assert.ok(
        frames.every(m =>
          m.surface === 'native'
            ? m.mark === 2 && !m.animated && m.editionVisible
            : m.mark === 0 && m.animated
        )
      )
      for (const m of frames.filter(m => m.surface === 'native')) {
        assert.ok(
          m.view.fills &&
            m.view.starts === m.bar &&
            m.view.width === m.view.extent.width &&
            m.view.height + m.view.starts === m.view.extent.height
        )
        const { left, right } = m.view.panes
        assert.ok(left.y === right.y && left.y === 25 && Math.min(left.w, left.h, right.w, right.h) >= 28)
        if (percent !== null) assert.equal(m.view.rendered.css, percent / 100)
      }
      assert.equal(frames.length, 10)
      assert.ok(
        frames.every(
          m =>
            m.visible &&
            m.inset > 0 &&
            m.clearance >= 0 &&
            m.fits &&
            m.drag &&
            m.separate &&
            m.alignment &&
            m.heightDelta <= 2
        )
      )
      assert.ok(frames.some(m => m.state === 'maximized') && frames.some(m => m.state === 'restored'))
      for (const surface of ['native', 'history']) {
        const sizes = frames.filter(m => m.surface === surface && m.state === 'normal')
        assert.ok(
          sizes.length === 4 &&
            Math.min(...sizes.map(m => m.width)) < 720 &&
            Math.max(...sizes.map(m => m.width)) > 1200
        )
        assert.ok(sizes.every(m => (surface === 'native' ? m.view?.fills : !m.view && m.count > 0)))
      }
    }
    const { editor, speech } = verifyShared({
      suite,
      check,
      speechBytes: features.localSpeechBytes,
      mac: false
    })
    const proof = name => readJson(join(evidence, name + '.json'))
    const pressure = proof('pressure'),
      mixed = proof('topology-mixed')
    assert.equal(pressure.html, digest(join(root, 'dist/ui/index.html')))
    assert.ok(pressure.dispatch.length === 6 && pressure.external === 0 && pressure.modelRequests === 0)
    assert.ok(
      mixed.modelRequests === 0 &&
        mixed.nodeCount === 65536 &&
        mixed.comparisons === 524288 &&
        mixed.blockedCycles === 128
    )
    for (const [path, value] of Object.entries(mixed.sources))
      assert.equal(digest(join(root, path)), value, path)
    const setup = proof('setup')
    assert.ok(
      setup.version === version &&
        setup.installed &&
        setup.coldStart &&
        setup.presented === 'login' &&
        setup.removed &&
        setup.diagnosticsRemoved &&
        setup.reinstalled &&
        setup.nonemptyBlocked &&
        setup.unmanagedFilePreserved
    )
    assert.ok(setup.publicCapabilityStatus === 200 && setup.capabilities?.pkce === 'S256')
    const installer = 'Windows/AG-Desktop-' + version + '-win-x64-setup.exe'
    assert.equal(setup.installerSHA256, digest(join(output, installer)))
    const receipts = [
      'setup',
      'native-components',
      'native/suite',
      'native/customer',
      'native/customer-packaged',
      'native/diagram',
      ...frameScales.map(percent => 'native/scale-' + percent),
      'native/studio-icons',
      'native/direct-approval',
      'native/voice',
      'native/editor-pressure',
      'pressure',
      'topology-mixed'
    ]
    let devices
    if (process.argv.includes('--with-devices')) {
      devices = proof('device-supervision')
      assert.ok(
        devices.database === 'PostgreSQL' && devices.grants === 'Redis' && devices.distinctProfiles === 3
      )
      assert.ok(devices.officialDesktopClient && devices.existingGrantEnrolled && devices.signedRotation)
      assert.ok(
        devices.pauseAndResume &&
          devices.noteRoundTrip &&
          devices.autoKeyRenameStillExcluded &&
          devices.legacyAndCurrentNamesReserved &&
          devices.staleUpdateBlocked
      )
      assert.ok(
        devices.foreignKeyBlocked &&
          devices.supervisedGrantUsesExistingKey &&
          devices.pendingInstallationBlocked
      )
      assert.ok(
        devices.legacyBlocked &&
          devices.refreshAndCatalog &&
          devices.staleProofAfterRestoreBlocked &&
          devices.revokePreservedOwnerKey
      )
      assert.ok(!devices.upstreamStarted && devices.modelCalls === 0)
      const groups = devices.groups
      const { anthropic, openai, composite } = groups.catalogs
      assert.ok(anthropic > 0 && openai > 0 && composite === anthropic + openai)
      assert.ok(
        groups.sharedBalance &&
          groups.separateKeyLimit &&
          groups.primaryMustMatch &&
          groups.restrictedConsent &&
          groups.oneKeyOnConcurrentSelection
      )
      assert.ok(
        groups.hiddenGroupPausePreserved &&
          groups.siblingDeviceUnaffected &&
          groups.releaseClearedAllAssignments &&
          groups.ownerKeysPreserved === 3
      )
      const enrolled = groups.desktop
      assert.ok(enrolled.pending && enrolled.codeMatched && enrolled.managedGroups === 3)
      assert.ok(enrolled.copy.copied && enrolled.copy.manual && enrolled.sameColumn)
      assert.ok(
        enrolled.waitingLayout.length === 3 &&
          enrolled.waitingLayout.every(item => item.fit && item.sameHeight && item.readonly)
      )
      assert.ok(enrolled.noteInAdmin && enrolled.restoredWithoutPairing && enrolled.pausedAfterRestart)
      assert.ok(enrolled.resumed && enrolled.revoked && enrolled.removed && enrolled.modelCalls === 0)
      const admin = devices.adminUI
      assert.ok(
        admin.desktopWidth === 1420 &&
          admin.phoneWidth === 390 &&
          admin.reviewRequired &&
          admin.oneVersionedUpdate &&
          admin.noKeyFetchByDialog &&
          admin.noUserKeyFetch
      )
      receipts.push('device-supervision')
    }
    let live
    if (process.argv.includes('--with-live')) {
      // Verify existing redacted records only. These predate the plugin and have
      // their own scope. Never try to repeat or authorize a live model request.
      const claude = proof('production-claude')
      const graph = proof('production-native')
      assert.ok(claude.approvalMatched && claude.nativeToolRead && claude.nativeResult)
      assert.ok(graph.graphMatched && graph.graph.length === 3 && graph.graph.every(v => v.state === 'done'))
      for (const r of [claude, graph])
        assert.ok(
          r.ledger.requestsMatch &&
            r.ledger.deltaMatches &&
            r.revocationAccepted &&
            r.retiredDeviceStatus === 401
        )
      assert.ok(claude.finished?.startsWith('2026-12-12') && graph.finished?.startsWith('2026-12-12'))
      live = {
        requests: claude.ledger.requests + graph.ledger.requests,
        tokens: claude.ledger.tokens + graph.ledger.tokens,
        cost: claude.ledger.cost + graph.ledger.cost
      }
      receipts.push('production-claude', 'production-native')
    }
    writeReport({ version, setup, summary, suite, editor, mixed, receipts, live, devices, speech })
    const hashes = {
      [installer]: setup.installerSHA256,
      'report.html': digest(join(output, 'report.html')),
      ...Object.fromEntries(
        Object.entries(suite.files).map(([name, hash]) => ['evidence/native/' + name, hash])
      ),
      'evidence/11-site-login.png': digest(join(evidence, '11-site-login.png')),
      ...(devices
        ? Object.fromEntries(
            ['device-admin', 'device-admin-mobile', 'device-waiting', 'device-supervised'].map(name => [
              'evidence/' + name + '.png',
              digest(join(evidence, name + '.png'))
            ])
          )
        : {}),
      ...(live ? { 'evidence/native-live.png': digest(join(evidence, 'native-live.png')) } : {}),
      'Windows/AG Desktop/AG Desktop.exe': actual.executable,
      'Windows/AG Desktop/resources/app.asar': actual.asar,
      ...Object.fromEntries(
        receipts.map(n => ['evidence/' + n + '.json', digest(join(evidence, n + '.json'))])
      )
    }
    writeFileSync(
      join(output, 'SHA256SUMS'),
      Object.entries(hashes)
        .map(([name, hash]) => hash + '  ' + name)
        .join('\n') + '\n'
    )
    console.log(
      'Verified production entry, installer, runtime and evidence',
      Object.keys(suite.files).length,
      receipts
    )
  }
}
