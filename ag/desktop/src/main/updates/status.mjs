const phases = new Set([
  'disabled',
  'idle',
  'checking',
  'offered',
  'confirmed',
  'deferred',
  'connecting',
  'downloading',
  'ready',
  'await-exit',
  'rechecking',
  'delivered',
  'restart-required',
  'recovery-required',
  'updated',
  'stopped',
  'cancelled'
])
const codes = new Set([
  'release-inputs-required',
  'native-broker-required',
  'release-keys-required',
  'broker-unavailable',
  'verification-unavailable',
  'interrupted',
  'busy',
  'await-user-exit',
  'available',
  'native-confirmation',
  'verify-installation',
  'trusted-bootstrap-required',
  'current',
  'none',
  'stopped',
  'withdrawn',
  'regression',
  'downgrade',
  'conflict',
  'minimum',
  'replaced',
  'replay',
  'checkpoint',
  'disk',
  'expired-or-future',
  'untrusted-clock',
  'superseded',
  'signature',
  'unknown-key',
  'size',
  'sha256',
  'transport',
  'manifest-headers',
  'changed-artifact',
  'package-unverified',
  'exit-incomplete',
  'offer-changed',
  'handoff-unavailable',
  'restart-unverified',
  'rolled-back',
  'failed',
  'cancelled',
  'updated'
])
export function publicView(value = {}, installed = {}) {
  installed = { version: value.installedVersion, build: value.installedBuild, ...installed }
  const phase = phases.has(value.phase) ? value.phase : 'stopped'
  const out = {
    phase,
    code: codes.has(value.code) || value.code === phase ? value.code : 'verification-unavailable',
    canCheck: ['idle', 'stopped', 'cancelled', 'updated'].includes(phase),
    canConsent: phase === 'offered',
    canCancel: [
      'checking',
      'offered',
      'confirmed',
      'deferred',
      'connecting',
      'downloading',
      'ready',
      'await-exit'
    ].includes(phase)
  }
  if (typeof installed.version === 'string' && /^\d+\.\d+\.\d+$/.test(installed.version))
    out.installedVersion = installed.version
  if (Number.isSafeInteger(installed.build) && installed.build > 0) out.installedBuild = installed.build
  const offer = value.offer ?? value
  if (
    typeof offer.version === 'string' &&
    /^\d+\.\d+\.\d+$/.test(offer.version) &&
    Number.isSafeInteger(offer.build) &&
    offer.build > 0
  ) {
    out.version = offer.version
    out.build = offer.build
    if (typeof value.token === 'string' && /^[0-9a-f]{32}$/.test(value.token)) out.token = value.token
  }
  if (
    Number.isSafeInteger(value.received) &&
    Number.isSafeInteger(value.total) &&
    value.received >= 0 &&
    value.total >= value.received
  ) {
    out.received = value.received
    out.total = value.total
  }
  return Object.freeze(out)
}
export const disabledView = () => publicView({ phase: 'disabled', code: 'release-inputs-required' })
