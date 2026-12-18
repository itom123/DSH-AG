// Managed Harness v1: frozen wire facts used by the employee transport.
// Sources (frozen 14 Dec 2026, owned by web track C, commit 92af09c1f):
//   docs/fork/HARNESS-MANAGED-V1-WIRE.md       sha256 3e27a6aef566f2f2… (brief: 33fa239e…, 1 byte longer)
//   docs/fork/HARNESS-MANAGED-V1.fixture.json  sha256 af8babf23b11e42c…
// Pure data and validators only: no crypto, network, storage, UI or logging.

export const BASE_PATH = '/api/v1/harness/managed/v1'
export const CAPABILITIES_PATH = `${BASE_PATH}/capabilities`
export const CLIENT_PROTOCOL = 1
export const PROOF_DOMAIN = 'AG Harness managed v1'

export type Method = 'GET' | 'POST'
/** The five opaque managed namespaces. Personal agd1/agdr1 tokens and AG keys are never valid here. */
export type SecretKind = 'hgi1' | 'hgp1' | 'hgd1' | 'hga1' | 'hgr1'
export type BearerKind = 'hgd1' | 'hga1'
export const SECRET_KINDS: readonly SecretKind[] = Object.freeze(['hgi1', 'hgp1', 'hgd1', 'hga1', 'hgr1'])

export type Route = {
  readonly method: Method
  /** Exact escaped request path, signed byte-for-byte. Never carries a query. */
  readonly path: string
  /** Bearer namespace the server requires, or null when no Authorization header may be sent. */
  readonly bearer: BearerKind | null
  /** Installation proof headers. Only the challenge itself is unsigned. */
  readonly proof: boolean
}

const device = (method: Method, name: string, bearer: BearerKind | null, proof = true): Route =>
  Object.freeze({ method, path: `${BASE_PATH}/device/${name}`, bearer, proof })

/** Device operations table (WIRE.md "Device operations and exact bodies"). */
export const DEVICE_ROUTES = Object.freeze({
  challenge: device('POST', 'challenge', null, false),
  pairStart: device('POST', 'pair-start', null),
  pairStatus: device('POST', 'pair-status', null),
  pairRedeem: device('POST', 'pair-redeem', null),
  pinSet: device('POST', 'pin-set', 'hgd1'),
  pinSignin: device('POST', 'pin-signin', 'hgd1'),
  pinReset: device('POST', 'pin-reset', 'hgd1'),
  refresh: device('POST', 'refresh', null),
  lock: device('POST', 'lock', 'hgd1'),
  signout: device('POST', 'signout', 'hgd1'),
  disconnect: device('POST', 'disconnect', 'hgd1'),
  heartbeat: device('POST', 'heartbeat', 'hgd1'),
  policy: device('GET', 'policy', 'hgd1'),
  binding: device('GET', 'binding', 'hgd1'),
  allowance: device('GET', 'allowance', 'hga1'),
  quota: device('GET', 'quota', 'hga1'),
  models: device('GET', 'models', 'hga1')
})
export type DeviceOperation = keyof typeof DEVICE_ROUTES

/** The only gateway routes a managed hga1 bearer may use. The proof signs /v1/... itself. */
export const GATEWAY_ROUTES = Object.freeze({
  models: Object.freeze({ method: 'GET', path: '/v1/models', bearer: 'hga1', proof: true }),
  chat: Object.freeze({ method: 'POST', path: '/v1/chat/completions', bearer: 'hga1', proof: true }),
  images: Object.freeze({ method: 'POST', path: '/v1/images/generations', bearer: 'hga1', proof: true })
} as const satisfies Record<string, Route>)
export type GatewayOperation = keyof typeof GATEWAY_ROUTES

/** Lowercase segments only: no empty, dot or escaped segment, no trailing slash, query or fragment. */
export function isCanonicalPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 128 || !/^(?:\/[a-z0-9-]+)+$/.test(path)) return false
  const url = new URL(path, 'https://canonical.invalid')
  return url.pathname === path && url.search === '' && url.hash === ''
}

const SIGNED = new Map<string, Method>()
const PATHS = new Set<string>([CAPABILITIES_PATH])
for (const route of [...Object.values(DEVICE_ROUTES), ...Object.values(GATEWAY_ROUTES)] as Route[]) {
  if (!isCanonicalPath(route.path) || PATHS.has(route.path))
    throw new Error('managed route table is not canonical')
  PATHS.add(route.path)
  if (route.proof) SIGNED.set(route.path, route.method)
}

/**
 * True only for an exact frozen (METHOD, path) pair that carries installation
 * proof. Everything else is refused, including /v1/usage and every alias,
 * root aliases, /v1/models/:id, owner and personal desktop endpoints.
 */
export function isSignedRoute(method: unknown, path: unknown): boolean {
  return typeof path === 'string' && SIGNED.get(path) === method
}

export const MANAGED_ERROR_CODES = Object.freeze([
  'MANAGED_INVALID_REQUEST',
  'MANAGED_NOT_AVAILABLE',
  'MANAGED_OWNER_DENIED',
  'MANAGED_PAIRING_PENDING',
  'MANAGED_PAIRING_DENIED',
  'MANAGED_REQUEST_EXPIRED',
  'MANAGED_REQUEST_USED',
  'MANAGED_REVISION_CONFLICT',
  'MANAGED_DEVICE_KEY_UPGRADE_REQUIRED',
  'MANAGED_DEVICE_REVOKED',
  'MANAGED_EMPLOYEE_PAUSED',
  'MANAGED_REAUTHORIZE_REQUIRED',
  'MANAGED_PIN_REQUIRED',
  'MANAGED_PIN_INVALID',
  'MANAGED_PIN_LOCKED',
  'MANAGED_PROOF_INVALID',
  'MANAGED_SESSION_EXPIRED',
  'MANAGED_LIMIT_REACHED',
  'MANAGED_ACCESS_UNAVAILABLE',
  'MANAGED_MODEL_UNAVAILABLE'
] as const)
export type ManagedCode = (typeof MANAGED_ERROR_CODES)[number]
const CODES: ReadonlySet<string> = new Set(MANAGED_ERROR_CODES)
export const isManagedCode = (v: unknown): v is ManagedCode => typeof v === 'string' && CODES.has(v)

/** Fixture employee_forbidden_fields: any of these keys in a device DTO fails closed. */
export const EMPLOYEE_FORBIDDEN_FIELDS: readonly string[] = Object.freeze([
  'balance',
  'account_balance',
  'owner_balance',
  'subscriptions',
  'subscription',
  'owner',
  'user',
  'raw_key',
  'api_key',
  'other_employees',
  'total_account_usage'
])

export const REQUEST_STATES = Object.freeze([
  'pending',
  'approved',
  'consumed',
  'denied',
  'expired',
  'cancelled'
] as const)
export type RequestState = (typeof REQUEST_STATES)[number]

export const LIMITS = Object.freeze({
  /** Managed control request bodies (server MaxBytesReader 16 KiB). */
  controlBody: 16 * 1024,
  /** Managed gateway request bodies. */
  gatewayBody: 16 * 1024 * 1024,
  /** Client bound for device DTOs and any error body it reads. */
  controlResponse: 64 * 1024,
  /** Server-issued proof nonce lifetime. */
  nonceSeconds: 60,
  /** Access lifetime and refresh absolute lifetime. */
  accessMs: 10 * 60 * 1000,
  refreshMs: 30 * 24 * 60 * 60 * 1000
})

const B64URL43 = /^[A-Za-z0-9_-]{43}$/
export const isNonce = (v: unknown): v is string => typeof v === 'string' && B64URL43.test(v)
export const isDeviceId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
export const isGroupId = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0
/** Exactly eight ASCII digits, kept as a string so leading zeros survive. */
export const isPin = (v: unknown): v is string => typeof v === 'string' && /^[0-9]{8}$/.test(v)
/** prefix + "." + 43 unpadded base64url characters (256 random bits). */
export function isToken(kind: SecretKind, v: unknown): v is string {
  return (
    SECRET_KINDS.includes(kind) &&
    typeof v === 'string' &&
    v.length === kind.length + 44 &&
    v.startsWith(`${kind}.`) &&
    B64URL43.test(v.slice(kind.length + 1))
  )
}

const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}]/u
/**
 * Pairing metadata: trim outer whitespace, forbid control/format characters
 * (and unpaired surrogates, which cannot be sent as exact UTF-8), bound by
 * Unicode code points. Returns the exact string to send, or undefined.
 */
export function cleanLabel(raw: unknown, limit: number, allowEmpty: boolean): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim()
  if ((!allowEmpty && s === '') || HIDDEN.test(s) || [...s].length > limit) return undefined
  return s
}

export const IMAGE_SIZES = Object.freeze(['1024x1024', '1536x1024', '1024x1536'] as const)
export const IMAGE_QUALITIES = Object.freeze(['auto', 'low', 'medium', 'high'] as const)
export type ImageSize = (typeof IMAGE_SIZES)[number]
export type ImageQuality = (typeof IMAGE_QUALITIES)[number]
export type ImageRequest = {
  readonly model: string
  readonly prompt: string
  readonly size: ImageSize
  readonly quality?: ImageQuality
}

/** Images v1 is one still: {model,prompt,n:1,size,response_format:"b64_json",quality?}. No other key. */
export function isImageRequest(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const o = value as Record<string, unknown>
  const keys = Object.keys(o).sort().join(',')
  const exact = 'model,n,prompt,response_format,size'
  if (keys !== exact && keys !== 'model,n,prompt,quality,response_format,size') return false
  const { model, prompt, size, quality } = o
  return (
    typeof model === 'string' &&
    model !== '' &&
    new TextEncoder().encode(model).length <= 255 &&
    !/[\0\r\n\t ]/.test(model) &&
    typeof prompt === 'string' &&
    prompt.trim() !== '' &&
    !prompt.includes('\0') &&
    !/\p{Cs}/u.test(prompt) &&
    [...prompt].length <= 4000 &&
    o.n === 1 &&
    o.response_format === 'b64_json' &&
    (IMAGE_SIZES as readonly unknown[]).includes(size) &&
    (quality === undefined || (IMAGE_QUALITIES as readonly unknown[]).includes(quality))
  )
}
