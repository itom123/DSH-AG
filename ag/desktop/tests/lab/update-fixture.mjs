// Offline only. This fixture is the entire synthetic host. All four bodies
// are short, non-executable strings. All "platform observations" are data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { DesktopUpdate } from '../../src/main/updates/update.mjs'
import { initialRecord, laneOf, sha256, signedManifest } from '../../src/main/updates/protocol.mjs'

const assets = new URL('./update-assets/', import.meta.url)
function pinned(name, hash) {
  const data = readFileSync(new URL(name, assets))
  assert.equal(sha256(data), hash)
  return data
}
export const vectors = JSON.parse(
  pinned('vectors.json', '2d58e5bca0e56d0c2aa27c98624170a4a5bc10801389e77b10d783ea5730a1b5')
)
const samples = JSON.parse(
  pinned('cases.json', '176fc5b9b41b24cb11b8888f96e74792bc1e0e1afa73c15b20dce2d90842a49b')
).samples
pinned('mac-update.mjs', '65e1a1f7ed825736c31bdc140161454538fa6f753bc94450e391edeaa7cc80bf')
export const mac = await import(new URL('mac-update.mjs', assets))
export const origin = 'https://updates.invalid'
export const now = Date.parse(vectors.now)
const key = createPublicKey({
  key: Buffer.from(vectors.public_key_spki_der_b64url, 'base64url'),
  format: 'der',
  type: 'spki'
})

// Synthetic adversarial documents use a fresh memory-only Ed25519 key pair.
// Only a public KeyObject is handed to the test client. No key is exported.
const ephemeral = generateKeyPairSync('ed25519')
export const policy = {
  origin,
  keys: new Map([
    [vectors.key_id, key],
    ['test', ephemeral.publicKey]
  ])
}
export function signed(document, id = 'test') {
  const payload = Buffer.from(typeof document === 'string' ? document : JSON.stringify(document))
  const signature = sign(
    null,
    Buffer.concat([Buffer.from('AG Desktop Update v1\n' + id + '\n'), payload]),
    ephemeral.privateKey
  )
  return JSON.stringify({
    key_id: id,
    payload: payload.toString('base64url'),
    signature: signature.toString('base64url')
  })
}

export const activity = Object.freeze({
  activeTasks: 0,
  pendingWrites: 0,
  unsaved: false,
  operations: 0,
  quitting: false,
  systemShutdown: false
})
export const exit = Object.freeze({
  normalExit: true,
  trayExited: true,
  allProcessesEnded: true,
  writesFlushed: true,
  shutdownFailed: false,
  sessionEnding: false
})
export const space = Object.freeze({
  stageFree: 4000,
  stageBytes: 2000,
  rollbackBytes: 1000,
  sharedVolume: true
})
export const response = (request, text = '') => ({
  request,
  url: request.url,
  status: 200,
  redirected: false,
  tlsVerified: true,
  setCookie: false,
  contentType: 'application/json',
  cacheControl: 'private, no-store',
  body: Buffer.from(text)
})

export function journalFor(host) {
  return {
    record: initialRecord(laneOf(host)),
    held: null,
    outcomes: [],
    consumed: new Set(),
    read(route) {
      return this.record?.route === route ? this.record : undefined
    },
    compareExchange(old, next) {
      if (old !== this.record || this.held) return false
      this.record = next
      return true
    },
    claim(checkpoint, attempt) {
      if (this.record !== checkpoint || this.held || this.consumed.has(attempt.leaseId)) return false
      this.consumed.add(attempt.leaseId)
      this.held = attempt
      return true
    },
    finish(attempt, result) {
      if (!this.held || this.held !== attempt) return false
      this.outcomes.push(result)
      this.held = null
      return true
    }
  }
}

function windows(host, target) {
  const managed = host.edition === 'managed'
  const name = managed ? 'AG Desktop Managed' : 'AG Desktop'
  const appId = managed ? 'org.getag.desktop.managed' : 'org.getag.desktop'
  const trust = { publisherSpkiSha256: sha256('mock-local-publisher') }
  const signedFile = { ...trust, authenticode: 'valid', codeSigning: true, revocationChecked: true }
  function app(version, build, installId) {
    const digest = n => sha256(appId + '/' + build + '/' + n)
    return {
      ...signedFile,
      version,
      build,
      installId,
      appId,
      arch: 'x64',
      edition: host.edition,
      channel: 'stable',
      exe: name + '.exe',
      root: 'LocalAppData/Programs/' + name,
      arp: managed ? 'HKCU64/AGDesktopManaged' : 'HKCU64/AGDesktop',
      canonical: true,
      shellMatches: true,
      currentUser: true,
      metadataAuthenticated: true,
      fullInventoryVerified: true,
      treeSha256: digest('tree'),
      exeSha256: digest('exe'),
      asarSha256: digest('asar'),
      recoverySha256: digest('recovery')
    }
  }
  const current = app(host.version, host.build, host.installId)
  const next = app(target.version, target.build, target.install_id)
  const setup = {
    ...signedFile,
    format: 'nsis',
    scope: 'currentUser',
    arch: 'x64',
    osSupported: true,
    sha256: target.sha256,
    bytes: target.size,
    sameArtifact: true,
    targetName: name,
    catalog: managed ? 'employee' : 'personal',
    appId,
    version: target.version,
    exchangeVerified: true,
    ntfsTransactions: true,
    onlyTargetEdition: true,
    previous: { ...current },
    next: { ...next }
  }
  const restart = {
    setupSha256: target.sha256,
    exitCode: 0,
    previousProcessEnded: true,
    newProcessReady: true,
    uiReady: true,
    hostReady: true,
    peerUnchanged: true,
    protectedDataPreserved: true,
    app: { ...next }
  }
  return {
    host: { ...host, current, trust },
    target,
    evidence: { observed: { ...current }, setup, app: next, restart }
  }
}

export function sample(lane = vectors.lanes[0]) {
  const [platform, arch] = lane.target.split('-')
  const { installed, edition } = lane
  const base = {
    platform,
    arch,
    edition,
    channel: 'stable',
    version: installed.version,
    build: installed.build,
    installId: installed.install_id
  }
  const target = signedManifest(Buffer.from(lane.available), policy.keys, laneOf(base), now).payload
  const input = platform === 'win32' ? windows(base, target) : structuredClone(samples[edition])
  assert.deepEqual(input.target, target)
  for (const k in base) assert.equal(input.host[k], base[k])
  const host = { ...input.host, authenticated: true }
  const journal = journalFor(host)
  const evidence = input.evidence
  const body = Buffer.from(lane.artifact_b64url, 'base64url')
  assert.equal(body.length, target.size)
  assert.equal(sha256(body), target.sha256)
  const lease = {
    id: sha256('test-lease:' + lane.path).slice(0, 32),
    sha256: target.sha256,
    bytes: body.length,
    private: true,
    noReplace: true,
    held: true
  }
  const report =
    platform === 'win32'
      ? { setupSha256: target.sha256, exitCode: 0, terminal: true, committed: true }
      : { pkgSha256: target.sha256, authorization: 'granted', installer: 'completed' }
  // Synthetic broker metadata, local only. B1/Mac fixtures remain unchanged.
  report.leaseId = evidence.restart.leaseId = lease.id
  const options = { host, journal, mac, policy, clock: () => now }
  return {
    host,
    target,
    evidence,
    lane,
    body,
    report,
    lease,
    journal,
    options,
    exitInput: { userInitiated: true, activity, space, lease, evidence },
    finalInput: { exit, space, lease, evidence },
    client: new DesktopUpdate(options)
  }
}

export function offer(f, raw = f.lane.available, reason = 'manual') {
  const { request } = f.client.check(reason, reason === 'background')
  assert.equal(request.url, origin + f.lane.path)
  return f.client.checked(request, response(request, raw))
}
export function start(f) {
  const { client } = f
  assert.equal(client.confirm(offer(f).offer).phase, 'confirmed')
  const { request } = client.download(activity, space)
  assert.equal(client.connected(request, response(request)).phase, 'downloading')
  return request
}
export function ready(f) {
  const request = start(f)
  assert.equal(f.client.chunk(request, f.body).received, f.target.size)
  assert.equal(f.client.downloaded(request, f.lease, f.evidence).phase, 'ready')
}
export function lastCheck(f) {
  ready(f)
  assert.equal(f.client.requestExit(f.exitInput).phase, 'await-exit')
  return f.client.afterExit(exit).request
}
export function deliver(f) {
  const r = lastCheck(f)
  const result = f.client.rechecked(r, response(r, f.lane.available), f.finalInput)
  assert.equal(result.phase, 'delivered')
  return result.handoff
}
