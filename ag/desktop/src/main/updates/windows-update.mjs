// Decision adapter for the existing per-user NSIS exchange. These are
// measurements from the trusted, non-elevated host broker,
// never claims from a manifest, installer path, child command or renderer.
// This module never launches an executable, removes files or edits HKCU.
import { hex, positive } from './protocol.mjs'

const specs = {
  personal: { name: 'AG Desktop', appId: 'org.getag.desktop', catalog: 'personal', arp: 'AGDesktop' },
  managed: {
    name: 'AG Desktop Managed',
    appId: 'org.getag.desktop.managed',
    catalog: 'employee',
    arp: 'AGDesktopManaged'
  }
}
const result = (ok, code) => Object.freeze({ ok, code })
const hashes = ['treeSha256', 'exeSha256', 'asarSha256', 'recoverySha256']
const sameBytes = (a, b) => hashes.every(name => hex(a?.[name], 64) && a[name] === b?.[name])

function trusted(file, host) {
  const pin = host.trust?.publisherSpkiSha256
  return (
    hex(pin, 64) &&
    file?.publisherSpkiSha256 === pin &&
    file.authenticode === 'valid' &&
    file.codeSigning === true &&
    file.revocationChecked === true
  )
}

// The host resolves the known folder independently. Only relative, fixed
// names cross the policy boundary. The new build ID is inside signed content.
function identity(app, spec, host, release) {
  return (
    trusted(app, host) &&
    app.appId === spec.appId &&
    app.exe === spec.name + '.exe' &&
    app.edition === host.edition &&
    app.channel === host.channel &&
    app.arch === 'x64' &&
    app.version === release.version &&
    app.build === release.build &&
    app.installId === release.installId &&
    app.metadataAuthenticated === true &&
    app.fullInventoryVerified === true &&
    hashes.every(k => hex(app[k], 64))
  )
}

function location(app, spec) {
  return (
    app?.root === 'LocalAppData/Programs/' + spec.name &&
    app.arp === 'HKCU64/' + spec.arp &&
    app.canonical === true &&
    app.shellMatches === true &&
    app.currentUser === true
  )
}

export function verifyWindowsPackage({ host: h, target: t, evidence: e } = {}) {
  if (
    h?.platform !== 'win32' ||
    h.arch !== 'x64' ||
    h.channel !== 'stable' ||
    !Object.hasOwn(specs, h.edition) ||
    !positive(h.build) ||
    !hex(h.installId, 32)
  )
    return result(false, 'unsupported-host')
  const spec = specs[h.edition]
  if (!location(h.current, spec) || !identity(h.current, spec, h, h))
    return result(false, 'unverified-current')
  // Also remeasure the live target before handoff. A disappeared root must
  // not silently send the update down the fresh-install branch.
  if (!location(e?.observed, spec) || !identity(e.observed, spec, h, h) || !sameBytes(e.observed, h.current))
    return result(false, 'changed-current')
  if (
    t?.target !== 'win32-x64' ||
    t.kind !== 'exe' ||
    t.state !== 'available' ||
    t.channel !== h.channel ||
    t.edition !== h.edition ||
    !positive(t.build) ||
    t.build <= h.build ||
    !hex(t.install_id, 32) ||
    t.install_id === h.installId
  )
    return result(false, 'wrong-target')
  const s = e?.setup
  if (
    !trusted(s, h) ||
    !hex(t.sha256, 64) ||
    !positive(t.size) ||
    s.sha256 !== t.sha256 ||
    s.bytes !== t.size ||
    s.sameArtifact !== true
  )
    return result(false, 'installer-trust')
  if (
    s.format !== 'nsis' ||
    s.scope !== 'currentUser' ||
    s.arch !== 'x64' ||
    s.osSupported !== true ||
    s.catalog !== spec.catalog ||
    s.appId !== spec.appId ||
    s.version !== t.version ||
    s.targetName !== spec.name ||
    s.exchangeVerified !== true ||
    s.ntfsTransactions !== true ||
    s.onlyTargetEdition !== true ||
    s.previous?.version !== h.version ||
    !sameBytes(h.current, s.previous)
  )
    return result(false, 'not-an-owned-upgrade')
  const app = e.app
  if (
    !identity(app, spec, h, { ...t, installId: t.install_id }) ||
    app.treeSha256 === h.current.treeSha256 ||
    !sameBytes(app, s.next)
  )
    return result(false, 'payload')
  return result(true, 'package-verified')
}

// setup.nsi rejects silent replacement. Pass no /S, /D, helper arguments,
// registry command or URL. The host retains the exact leased object.
export const windowsPlan = Object.freeze({
  mode: 'interactive-nsis',
  args: Object.freeze([]),
  elevation: false,
  shell: false
})

export function verifyWindowsRestart(input) {
  const checked = verifyWindowsPackage(input)
  if (!checked.ok) return checked
  const { host: h, target: t, evidence: e } = input
  const spec = specs[h.edition],
    r = e.restart
  if (
    r?.setupSha256 !== t.sha256 ||
    r.exitCode !== 0 ||
    r.previousProcessEnded !== true ||
    r.newProcessReady !== true ||
    r.hostReady !== true ||
    r.uiReady !== true ||
    r.peerUnchanged !== true ||
    r.protectedDataPreserved !== true ||
    !location(r.app, spec) ||
    !identity(r.app, spec, h, { ...t, installId: t.install_id }) ||
    !sameBytes(r.app, e.app)
  )
    return result(false, 'restart-unverified')
  return result(true, 'restart-verified')
}

// The outer installer coalesces many errors into exit 2. In particular, an
// exit code is never a rollback receipt. Do not attempt a second transaction.
export function windowsDisposition({ host, target, report }) {
  if (report?.setupSha256 !== target.sha256 || report.terminal !== true) return 'uncertain'
  if (report.exitCode === 0 && report.committed === true) return 'restart-required'
  const spec = specs[host.edition]
  if (
    ![1, 2].includes(report.exitCode) ||
    report.committed !== false ||
    report.peerUnchanged !== true ||
    report.protectedDataPreserved !== true ||
    !location(report.prior, spec) ||
    !identity(report.prior, spec, host, host) ||
    !sameBytes(report.prior, host.current)
  )
    return 'uncertain'
  if (report.exitCode === 1 && report.exchange === 'not-started' && report.userCancelled === true)
    return 'cancelled'
  if (report.exchange === 'rollback-verified') return 'rolled-back'
  return report.exchange === 'not-started' ? 'unchanged' : 'uncertain'
}
