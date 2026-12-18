import { createPublicKey } from 'node:crypto'
import { checkInstalled, laneOf, hex, requireThat } from './protocol.mjs'

export const origin = 'https://api.getag.org'
export function validateInputs(input, runtime) {
  requireThat(input?.enabled === true, 'release-inputs-required')
  requireThat(
    input.schema === 1 &&
      input.origin === origin &&
      input.channel === 'stable' &&
      input.edition === runtime.edition &&
      input.platform === runtime.platform &&
      input.arch === runtime.arch &&
      input.version === runtime.version &&
      hex(input.approvalSha256, 64) &&
      hex(input.nativeHostSha256, 64),
    'release-inputs-required'
  )
  checkInstalled({ ...input, authenticated: true })
  const lane = laneOf(input)
  requireThat(
    Array.isArray(input.keys) && input.keys.length > 0 && input.keys.length <= 8,
    'release-keys-required'
  )
  const keys = new Map()
  for (const row of input.keys) {
    requireThat(
      row &&
        /^[a-z0-9_-]{1,32}$/.test(row.id) &&
        !keys.has(row.id) &&
        typeof row.spki === 'string' &&
        /^[A-Za-z0-9_-]+$/.test(row.spki),
      'release-keys-required'
    )
    const bytes = Buffer.from(row.spki, 'base64url')
    requireThat(bytes.toString('base64url') === row.spki, 'release-keys-required')
    const key = createPublicKey({ key: bytes, format: 'der', type: 'spki' })
    requireThat(key.type === 'public' && key.asymmetricKeyType === 'ed25519', 'release-keys-required')
    keys.set(row.id, key)
  }
  return { lane, policy: { origin, keys } }
}

// Electron reports its ASAR here. The macOS collector verifies the enclosing
// signed .app bundle. The native host independently authenticates the peer.
export function nativeContext(inputs, runtime, platform) {
  const { parentPid, edition, appPath, executable, dataRoot } = runtime
  requireThat(
    edition === inputs.edition &&
      platform === inputs.platform &&
      Number.isSafeInteger(parentPid) &&
      parentPid > 0 &&
      [appPath, executable, dataRoot].every(s => typeof s === 'string' && s.length > 0),
    'bootstrap'
  )
  const context = { inputs, parentPid, edition, appPath, executable, dataRoot }
  if (platform === 'darwin') {
    const name = edition === 'personal' ? 'AG Desktop' : 'AG Desktop Managed'
    const bundle = '/Applications/' + name + '.app'
    requireThat(
      appPath === bundle + '/Contents/Resources/app.asar' &&
        executable === bundle + '/Contents/MacOS/' + name,
      'bootstrap'
    )
    context.appPath = bundle
  }
  return context
}
