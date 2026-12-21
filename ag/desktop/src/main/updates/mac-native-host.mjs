// Composition adapter for BROKER.md. No fixture/CLI/environment trust inputs.
// Platform services below live in the independently signed protected helper.
// In particular, ordinary Node chmod/open do NOT implement a no-replace lease.
import assert from 'node:assert/strict'

const editions = Object.freeze({
  personal: { name: 'AG Desktop', id: 'org.getag.desktop', entry: 'ag-desktop' },
  managed: { name: 'AG Desktop Managed', id: 'org.getag.desktop.managed', entry: 'ag-desktop-managed' }
})
const methods = [
  'authenticatePeer',
  'assertCompiledInputs',
  'recover',
  'clock',
  'activity',
  'reserve',
  'openDownload',
  'assertLease',
  'collectApp',
  'collectPackage',
  'waitForDeliberateExit',
  'armExit',
  'install',
  'restart',
  'writeReceipt',
  'readReceipt',
  'cleanup',
  'osVersion'
]
const positive = n => Number.isSafeInteger(n) && n > 0
const freeze = value => {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item)
    Object.freeze(value)
  }
  return value
}

// Compiler binds services by static import. This is NOT the default native-host
// factory, and is not usable until all protected native services exist.
export async function createMacNativeHost(context, services) {
  const { inputs, parentPid, edition, appPath, executable, dataRoot } = context
  assert.equal(process.platform, 'darwin')
  assert.equal(process.arch, 'arm64')
  const spec = editions[edition]
  assert.ok(spec && positive(parentPid))
  assert.equal(appPath, '/Applications/' + spec.name + '.app')
  assert.equal(executable, appPath + '/Contents/MacOS/' + spec.name)
  assert.equal(typeof dataRoot, 'string')
  // A signed compiled policy must independently supply this AG Team, together
  // with lane feed keys and authenticated bootstrap. No upstream Team fallback.
  assert.match(inputs.macPublisherTeamId, /^[A-Z0-9]{10}$/)
  for (const method of methods) assert.equal(typeof services?.[method], 'function', 'Missing ' + method)
  for (const method of ['read', 'compareExchange', 'claim', 'finish'])
    assert.equal(typeof services.journal?.[method], 'function', 'Missing journal.' + method)
  await services.assertCompiledInputs(inputs)
  await services.authenticatePeer({ parentPid, edition, appPath, executable, dataRoot })
  await services.recover({ edition, dataRoot }) // must refuse uncertain pending claims
  const policy = freeze({ edition, teamId: inputs.macPublisherTeamId })
  const current = await services.collectApp({ path: appPath, policy, physical: true })
  assert.equal(current.path, appPath)
  assert.equal(current.canonical, true)
  assert.equal(current.bundleId, spec.id)
  assert.equal(current.entry, spec.entry)
  assert.equal(current.teamId, policy.teamId)
  assert.ok(positive(current.build) && /^[a-f0-9]{32}$/.test(current.installId))
  for (const key of ['deepStrict', 'hardenedRuntime', 'signatureValid', 'notarized', 'systemAccepted'])
    assert.equal(current[key], true, key)
  assert.equal(current.signer, 'Developer ID Application')
  const host = freeze({
    platform: 'darwin',
    arch: 'arm64',
    edition,
    channel: 'stable',
    version: current.version,
    build: current.build,
    installId: current.installId,
    osVersion: await services.osVersion(),
    trust: { teamId: policy.teamId },
    current
  })
  const clock = () => {
    const time = services.clock()
    assert.ok(positive(time), 'Untrusted clock')
    return time
  }
  clock()
  return Object.freeze({
    host,
    clock,
    journal: services.journal,
    activity: () => services.activity(),
    reserve: target => services.reserve(target),
    openDownload: target => services.openDownload(target),
    async inspect(artifact, target) {
      const before = await services.assertLease(artifact)
      assert.equal(before.id, artifact.id)
      for (const key of ['private', 'noReplace', 'held']) assert.equal(before[key], true)
      const observation = await services.collectPackage({ artifact, policy })
      const after = await services.assertLease(artifact)
      assert.deepEqual(after, before)
      assert.equal(observation.pkg.sha256, after.sha256)
      assert.equal(observation.pkg.bytes, after.bytes)
      assert.equal(after.sha256, target.sha256)
      assert.equal(after.bytes, target.size)
      return {
        lease: after,
        evidence: freeze({ ...observation, pkg: { ...observation.pkg, sameArtifact: true } }),
        space: await services.reserve(target)
      }
    },
    armExit: intent => services.armExit({ parentPid, intent }),
    waitForDeliberateExit: signal => services.waitForDeliberateExit({ parentPid, signal }),
    install: request => services.install(request),
    restart: request => services.restart(request),
    writeReceipt: view => services.writeReceipt(view),
    readReceipt: () => services.readReceipt(),
    cleanup: artifact => services.cleanup(artifact)
  })
}
