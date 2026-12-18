// Pure v1 client protocol. Inputs come from a trusted host, never the renderer.
// No default distribution domain, keys, network, storage or system clock.
import { createHash, verify } from 'node:crypto'

const base = '/api/v1/desktop/updates/v1/'
const common = [
  'schema',
  'product',
  'channel',
  'edition',
  'target',
  'serial',
  'issued_at',
  'expires_at',
  'state'
]
const release = ['version', 'build', 'min_version', 'min_build', 'install_id', 'kind', 'size', 'sha256']
const keyPattern = /^[a-z0-9_-]{1,32}$/
const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
const freeze = Object.freeze
export const positive = n => Number.isSafeInteger(n) && n > 0
export const hex = (v, n) => typeof v === 'string' && v.length === n && /^[0-9a-f]+$/.test(v)
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export class Refused extends Error {}
export function requireThat(ok, reason) {
  if (!ok) throw new Refused(reason)
}

function version(v) {
  requireThat(typeof v === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v), 'version')
  const parts = v.split('.').map(Number)
  requireThat(parts.every(Number.isSafeInteger), 'version')
  return parts
}

function compare(a, b) {
  const x = version(a),
    y = version(b)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

export function laneOf(host) {
  const { platform, arch, edition, channel } = host
  requireThat(
    (platform === 'win32' && arch === 'x64') || (platform === 'darwin' && arch === 'arm64'),
    'platform'
  )
  requireThat(channel === 'stable' && ['personal', 'managed'].includes(edition), 'lane')
  const target = platform + '-' + arch
  return freeze({ channel, edition, target, route: base + channel + '/' + edition + '/' + target })
}

export function checkInstalled(host) {
  requireThat(
    host.authenticated === true && positive(host.build) && hex(host.installId, 32),
    'trusted-bootstrap-required'
  )
  version(host.version)
}

function time(value) {
  requireThat(typeof value === 'string' && utc.test(value), 'timestamp')
  const n = Date.parse(value)
  requireThat(Number.isFinite(n) && new Date(n).toISOString() === value.slice(0, -1) + '.000Z', 'timestamp')
  return n
}

export function checkTime(payload, now) {
  const start = time(payload.issued_at),
    end = time(payload.expires_at)
  requireThat(positive(now), 'untrusted-clock')
  requireThat(start <= now && now < end && end - start <= 86_400_000, 'expired-or-future')
}

function decode(value) {
  requireThat(typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value), 'base64url')
  const bytes = Buffer.from(value, 'base64url')
  requireThat(bytes.toString('base64url') === value, 'base64url')
  return bytes
}

// Exact round trip rejects BOM, malformed UTF-8, duplicate keys, whitespace,
// alternate number spelling and escapes. Both schemas are flat and closed.
function parse(bytes) {
  let obj
  try {
    obj = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Refused('json')
  }
  requireThat(
    obj && typeof obj === 'object' && !Array.isArray(obj) && Buffer.from(JSON.stringify(obj)).equals(bytes),
    'canonical-json'
  )
  return obj
}
function fields(obj, names) {
  const keys = Object.keys(obj)
  requireThat(keys.length === names.length && keys.every((k, i) => k === names[i]), 'fields')
}

function checkRelease(p) {
  requireThat(
    positive(p.build) &&
      positive(p.min_build) &&
      positive(p.size) &&
      hex(p.install_id, 32) &&
      hex(p.sha256, 64) &&
      p.kind === (p.target === 'win32-x64' ? 'exe' : 'pkg'),
    'release'
  )
  requireThat(compare(p.version, p.min_version) >= 0 && p.build > p.min_build, 'minimum')
}

export function signedManifest(raw, keys, lane, now) {
  requireThat(raw instanceof Uint8Array && raw.byteLength > 0 && raw.byteLength <= 8192, 'response-size')
  const wire = Buffer.from(raw)
  const envelope = parse(wire)
  fields(envelope, ['key_id', 'payload', 'signature'])
  const id = envelope.key_id
  requireThat(typeof id === 'string' && keyPattern.test(id), 'key-id')
  const key = keys.get(id)
  requireThat(key?.type === 'public' && key.asymmetricKeyType === 'ed25519', 'unknown-key')
  const bytes = decode(envelope.payload),
    signature = decode(envelope.signature)
  const prefix = Buffer.from('AG Desktop Update v1\n' + id + '\n')
  requireThat(
    signature.length === 64 && verify(null, Buffer.concat([prefix, bytes]), key, signature),
    'signature'
  )
  const p = parse(bytes)
  requireThat(['available', 'none', 'stopped', 'withdrawn'].includes(p.state), 'state')
  fields(
    p,
    common.concat(p.state === 'available' ? release : p.state === 'withdrawn' ? ['through_build'] : [])
  )
  requireThat(
    p.schema === 1 &&
      p.product === 'ag-desktop' &&
      positive(p.serial) &&
      p.channel === lane.channel &&
      p.edition === lane.edition &&
      p.target === lane.target,
    'lane'
  )
  checkTime(p, now)
  if (p.state === 'available') checkRelease(p)
  if (p.state === 'withdrawn') requireThat(positive(p.through_build), 'withdrawal')
  return freeze({ payload: freeze(p), digest: sha256(wire) })
}

export function sameRelease(a, b) {
  return ['target', 'channel', 'edition', ...release].every(k => a[k] === b[k])
}

// Only the host can initialise a new, protected per-lane record. Missing or
// damaged records are not an invitation to zero the replay/withdrawal floors.
export function initialRecord(lane) {
  return freeze({ route: lane.route, serial: 0, issuedAt: '', digest: '', through: 0, high: null })
}

function validateRecord(last, lane) {
  requireThat(
    last?.route === lane.route &&
      Number.isSafeInteger(last.through) &&
      last.through >= 0 &&
      ((last.serial === 0 &&
        last.digest === '' &&
        last.issuedAt === '' &&
        last.through === 0 &&
        last.high === null) ||
        (positive(last.serial) && hex(last.digest, 64) && Number.isFinite(time(last.issuedAt)))),
    'checkpoint'
  )
  if (last.high !== null) {
    const h = last.high
    requireThat(
      h?.edition === lane.edition &&
        h.target === lane.target &&
        h.channel === lane.channel &&
        h.state === 'available' &&
        positive(h.serial) &&
        h.serial <= last.serial &&
        time(h.issued_at) <= time(last.issuedAt),
      'checkpoint'
    )
    checkRelease(h)
  }
}

// Even an authenticated pause or an inadmissible newer publication supersedes
// older signed documents. Retain the last good high-water mark independently.
export function decide(host, manifest, last) {
  const lane = laneOf(host)
  validateRecord(last, lane)
  const { payload: p, digest } = manifest
  requireThat(
    p.issued_at >= last.issuedAt &&
      (p.serial > last.serial || (p.serial === last.serial && digest === last.digest)),
    'replay'
  )
  const record = { ...last, serial: p.serial, issuedAt: p.issued_at, digest }
  const result = code => freeze({ code, record: freeze(record) })
  if (p.state === 'withdrawn') {
    if (p.through_build < last.through) return result('withdrawal-regression')
    record.through = p.through_build
  }
  if (p.state !== 'available') return result(p.state)
  if (p.build <= last.through) return result('withdrawn')
  const high = last.high
  if (high && (p.build < high.build || compare(p.version, high.version) < 0)) return result('regression')
  if (
    high &&
    (p.build === high.build
      ? !sameRelease(p, high)
      : p.install_id === high.install_id || p.sha256 === high.sha256)
  )
    return result('replaced')
  record.high = p
  if (p.build === host.build)
    return result(p.version === host.version && p.install_id === host.installId ? 'current' : 'conflict')
  if (p.build < host.build || compare(p.version, host.version) < 0) return result('downgrade')
  if (p.install_id === host.installId) return result('conflict')
  if (host.build < p.min_build || compare(host.version, p.min_version) < 0) return result('minimum')
  return result('available')
}

export function makeRequest(origin, lane, artifact) {
  let url
  try {
    url = new URL(origin)
  } catch {
    throw new Refused('origin')
  }
  requireThat(url.protocol === 'https:' && url.origin === origin, 'origin')
  if (artifact) {
    requireThat(
      artifact.state === 'available' &&
        artifact.channel === lane.channel &&
        artifact.edition === lane.edition &&
        artifact.target === lane.target,
      'lane'
    )
    checkRelease(artifact)
  }
  const path = artifact ? base + 'objects/' + artifact.sha256 + '.' + artifact.kind : lane.route
  return freeze({
    method: 'GET',
    url: origin + path,
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    maxBytes: artifact ? artifact.size : 8192
  })
}

export function requireResponse(request, response, manifest = false) {
  // request is the broker's local correlation object, never a wire value.
  requireThat(
    response?.request === request &&
      response.tlsVerified === true &&
      response.url === request.url &&
      response.redirected === false &&
      response.status === 200 &&
      response.setCookie === false,
    'transport'
  )
  if (manifest)
    requireThat(
      response.contentType === 'application/json' && response.cacheControl === 'private, no-store',
      'manifest-headers'
    )
}
