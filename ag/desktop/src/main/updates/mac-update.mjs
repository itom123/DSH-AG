// Offline macOS policy. Inputs must be immutable, plain snapshots from trusted
// host code. Never take host or evidence from the feed or an IPC caller.
// The shared updater authenticates the envelope and checks time, replay,
// withdrawals and user consent. These functions perform no I/O or installation.
const EDITIONS = Object.freeze({
  personal: Object.freeze({ name: 'AG Desktop', id: 'org.getag.desktop', entry: 'ag-desktop' }),
  managed: Object.freeze({
    name: 'AG Desktop Managed',
    id: 'org.getag.desktop.managed',
    entry: 'ag-desktop-managed'
  })
})

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const positive = x => Number.isSafeInteger(x) && x > 0
const hex = (s, n) => typeof s === 'string' && s.length === n && /^[0-9a-f]+$/.test(s)
const result = (ok, code) => ({ ok, code })

function parts(value, os = false) {
  if (typeof value !== 'string' || value.length > 50) return null
  const s = value.split('.')
  if (os && s.length === 2) s.push('0')
  if (s.length !== 3 || !s.every(x => /^(0|[1-9][0-9]*)$/.test(x) && Number.isSafeInteger(Number(x))))
    return null
  return s.map(Number)
}

function atLeast(a, b) {
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

function publisher(v, teamId, role) {
  return (
    v.teamId === teamId &&
    v.signer === role &&
    v.signatureValid === true &&
    v.notarized === true &&
    v.systemAccepted === true
  )
}

// path is the validated final destination for expanded payloads and the
// physical application path for current / relaunched apps. The adapter reads
// release identifiers inside the signed app, independently of the manifest.
function appFailure(app, spec, team, version, build, installId, os) {
  if (
    !object(app) ||
    app.path !== '/Applications/' + spec.name + '.app' ||
    app.bundleId !== spec.id ||
    app.entry !== spec.entry ||
    app.channel !== 'stable' ||
    app.arch !== 'arm64' ||
    app.canonical !== true ||
    app.version !== version ||
    app.build !== build ||
    app.installId !== installId ||
    !hex(app.treeSha256, 64) ||
    !atLeast(parts(app.minOS, true), [15, 0, 0]) ||
    !atLeast(os, parts(app.minOS, true))
  )
    return 'identity'
  if (
    !publisher(app, team, 'Developer ID Application') ||
    app.deepStrict !== true ||
    app.hardenedRuntime !== true
  )
    return 'trust'
  return null
}

function check(input, restart) {
  if (!object(input)) return result(false, 'invalid-input')
  const { host: h, target: t, evidence: e } = input
  if (!object(h) || !object(t) || !object(e)) return result(false, 'invalid-input')
  const os = parts(h.osVersion, true)
  if (
    h.platform !== 'darwin' ||
    h.arch !== 'arm64' ||
    h.channel !== 'stable' ||
    (h.edition !== 'personal' && h.edition !== 'managed') ||
    !atLeast(os, [15, 0, 0])
  )
    return result(false, 'unsupported-host')
  const spec = EDITIONS[h.edition]
  const team = h.trust?.teamId
  if (typeof team !== 'string' || !/^[A-Z0-9]{10}$/.test(team)) return result(false, 'publisher-policy')
  if (
    !positive(h.build) ||
    !hex(h.installId, 32) ||
    !parts(h.version) ||
    appFailure(h.current, spec, team, h.version, h.build, h.installId, os)
  )
    return result(false, 'unverified-current')
  if (
    t.schema !== 1 ||
    t.product !== 'ag-desktop' ||
    t.state !== 'available' ||
    t.channel !== h.channel ||
    t.target !== 'darwin-arm64' ||
    t.edition !== h.edition ||
    t.kind !== 'pkg' ||
    !positive(t.serial)
  )
    return result(false, 'wrong-target')
  if (
    !atLeast(parts(t.version), parts(h.version)) ||
    !atLeast(parts(h.version), parts(t.min_version)) ||
    !positive(t.build) ||
    !positive(t.min_build) ||
    h.build < t.min_build ||
    t.build <= h.build ||
    !hex(t.install_id, 32) ||
    t.install_id === h.installId
  )
    return result(false, 'incompatible-release')

  const { pkg: p, app } = e
  if (
    !object(p) ||
    !hex(t.sha256, 64) ||
    !positive(t.size) ||
    p.sha256 !== t.sha256 ||
    p.bytes !== t.size ||
    p.sameArtifact !== true
  )
    return result(false, 'package-bytes')
  if (!publisher(p, team, 'Developer ID Installer')) return result(false, 'installer-trust')
  if (
    p.productId !== spec.id ||
    p.receiptId !== spec.id + '.pkg' ||
    p.version !== t.version ||
    p.arch !== 'arm64' ||
    p.location !== '/Applications' ||
    p.mustClose !== spec.id ||
    p.systemOnly !== true ||
    p.requiresAuthorization !== true ||
    p.componentCount !== 1 ||
    p.scriptFree !== true ||
    p.onlyTargetBundle !== true ||
    p.relocatable !== false ||
    p.strictIdentifier !== true ||
    p.versionChecked !== true ||
    p.overwrite !== 'upgrade' ||
    !atLeast(parts(p.minOS, true), [15, 0, 0]) ||
    !atLeast(os, parts(p.minOS, true))
  )
    return result(false, 'package-layout')
  const reason = appFailure(app, spec, team, t.version, t.build, t.install_id, os)
  if (reason) return result(false, 'payload-' + reason)
  if (app.minOS !== p.minOS || app.treeSha256 === h.current.treeSha256)
    return result(false, 'payload-mismatch')
  if (!restart) return result(true, 'package-verified')

  // Only a new process, a matching system receipt AND a fresh installed-tree
  // measurement can finish this phase. Installer's exit code alone is insufficient.
  const r = e.restart
  if (!object(r) || r.pkgSha256 !== t.sha256 || r.authorization !== 'granted' || r.installer !== 'completed')
    return result(false, 'install-incomplete')
  if (r.receiptId !== p.receiptId || r.receiptVersion !== p.version) return result(false, 'receipt-mismatch')
  if (r.previousProcessEnded !== true || r.newProcessReady !== true) return result(false, 'restart-pending')
  const after = appFailure(r.app, spec, team, t.version, t.build, t.install_id, os)
  if (after) return result(false, 'installed-' + after)
  if (r.app.treeSha256 !== app.treeSha256 || r.app.minOS !== app.minOS)
    return result(false, 'installed-mismatch')
  return result(true, 'restart-verified')
}

export function verifyMacPackage(input) {
  return check(input, false)
}

export function verifyMacRestart(input) {
  return check(input, true)
}
