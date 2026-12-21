// Managed Harness v1 employee transport: installation proof, exact
// method/path/body mapping and safe error normalisation.
//
// Main-process only. Nothing in this module may be handed to the renderer,
// DSH or plugins: InstallationKey and ManagedSecret keep their material in
// module-private WeakMaps, so JSON, util.inspect, String() and structuredClone
// (Electron IPC) see only public identifiers. Crypto comes from node:crypto.
// Out of scope here: lifecycle (polling cadence, refresh serialisation,
// lock/sign-out/disconnect ordering), storage, quota semantics and UI.

import { createHash, createPublicKey, KeyObject, sign } from 'node:crypto'
import { inspect } from 'node:util'
import { ERROR_MAX_CHARS, wireIssue } from '../quota/errors.ts'
import { readStrictJson } from '../quota/strict-json.ts'
import {
  CAPABILITIES_PATH,
  CLIENT_PROTOCOL,
  DEVICE_ROUTES,
  EMPLOYEE_FORBIDDEN_FIELDS,
  GATEWAY_ROUTES,
  LIMITS,
  PROOF_DOMAIN,
  REQUEST_STATES,
  cleanLabel,
  isDeviceId,
  isGroupId,
  isImageRequest,
  isNonce,
  isPin,
  isSignedRoute,
  isToken,
  isUuid,
  type DeviceOperation,
  type GatewayOperation,
  type ImageRequest,
  type ManagedCode,
  type Method,
  type RequestState,
  type Route,
  type SecretKind
} from './wire.ts'

type Bytes = Uint8Array<ArrayBuffer>
type Json = Record<string, unknown>

const utf8 = new TextEncoder()
const record = (v: unknown): Json | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined
/** Serialise once; these exact bytes are hashed, signed and transmitted. */
const json = (value: Json): Bytes => utf8.encode(JSON.stringify(value))

// ---------------------------------------------------------------- errors

/** Why a call failed. A closed set: never server or caller text. */
export type ErrorReason =
  | 'server' // the server answered with an allowlisted MANAGED_* code
  | 'unrecognized' // a non-success answer outside the allowlist; shown generically
  | 'capability' // managed v1 absent/disabled/incompatible: NOT a sign-out instruction
  | 'protocol' // malformed or unexpected success payload
  | 'privacy' // an owner/finance field appeared in a device payload
  | 'redirect' // the server tried to redirect; never followed
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'audience' // wrong credential namespace or installation, or Authorization where none is allowed
  | 'route' // method/path outside the frozen signed routes
  | 'input' // caller input outside the contract (PIN, labels, bodies, origin, key)
  | 'nonce' // stale, duplicate or foreign proof nonce, refused before sending
  | 'expired' // a credential is past its known lifetime; refused before sending

type LocalReason = Exclude<ErrorReason, 'server' | 'unrecognized'>
const LOCAL_CODE: Record<LocalReason, ManagedCode> = {
  capability: 'MANAGED_NOT_AVAILABLE',
  protocol: 'MANAGED_NOT_AVAILABLE',
  privacy: 'MANAGED_NOT_AVAILABLE',
  redirect: 'MANAGED_NOT_AVAILABLE',
  network: 'MANAGED_NOT_AVAILABLE',
  timeout: 'MANAGED_NOT_AVAILABLE',
  aborted: 'MANAGED_NOT_AVAILABLE',
  audience: 'MANAGED_INVALID_REQUEST',
  route: 'MANAGED_INVALID_REQUEST',
  input: 'MANAGED_INVALID_REQUEST',
  nonce: 'MANAGED_PROOF_INVALID',
  expired: 'MANAGED_SESSION_EXPIRED'
}

/** Every failure. `code` is always from the contract allowlist; the message is the code. */
export class ManagedError extends Error {
  readonly code: ManagedCode
  readonly reason: ErrorReason
  /** HTTP status when a server answered, otherwise 0. */
  readonly status: number
  constructor(code: ManagedCode, reason: ErrorReason, status = 0) {
    super(code)
    this.name = 'ManagedError'
    this.code = code
    this.reason = reason
    this.status = status
  }
  toJSON() {
    return { name: this.name, code: this.code, reason: this.reason, status: this.status }
  }
}
const fail = (reason: LocalReason, status = 0) => new ManagedError(LOCAL_CODE[reason], reason, status)

/**
 * Map a non-success answer to the allowlist: managed {code,message}, gateway
 * {error:{code,...}}, else a generic code. Server messages are never kept.
 */
export function errorFromResponse(status: number, body: unknown): ManagedError {
  const issue = wireIssue(status, body)
  // A recognised display hint is insufficient authority to erase a device,
  // clear a session or acknowledge retirement. Require C's exact envelope.
  if (issue?.conforming) return new ManagedError(issue.code, 'server', status)
  return new ManagedError('MANAGED_NOT_AVAILABLE', 'unrecognized', status)
}

// ---------------------------------------------------------------- proof

export const bodyDigest = (body: Uint8Array): string => createHash('sha256').update(body).digest('hex')

/**
 * Canonical proof bytes: domain, METHOD, exact escaped path, nonce and the
 * lowercase SHA-256 hex of the exact transmitted body, LF-separated with no
 * final LF. GET bodies are empty bytes; POST bodies are never empty.
 */
export function proofMessage(method: string, path: string, nonce: string, body: Uint8Array): Bytes {
  if (!isSignedRoute(method, path)) throw fail('route')
  if (!isNonce(nonce)) throw fail('nonce')
  if (!(body instanceof Uint8Array) || (method === 'GET' ? body.length !== 0 : body.length < 2))
    throw fail('input')
  return utf8.encode([PROOF_DOMAIN, method, path, nonce, bodyDigest(body)].join('\n'))
}

/** device_id: lowercase hex of the first 16 bytes of SHA-256(32 raw public bytes). */
export function deviceIdFor(publicKey: string): string {
  const raw =
    typeof publicKey === 'string' && isNonce(publicKey) ? Buffer.from(publicKey, 'base64url') : undefined
  if (!raw || raw.length !== 32 || raw.toString('base64url') !== publicKey) throw fail('input')
  return createHash('sha256').update(raw).digest('hex').slice(0, 32)
}

const privateKeys = new WeakMap<InstallationKey, KeyObject>()

/**
 * Opaque managed installation identity, separate from the personal
 * installation key. Wraps an Ed25519 private KeyObject that the integration
 * generates (generateKeyPairSync('ed25519')) or loads from the platform's
 * protected credential store; this class never exports it.
 */
export class InstallationKey {
  readonly deviceId: string
  /** 32 public bytes, unpadded base64url. */
  readonly publicKey: string
  constructor(privateKey: KeyObject) {
    if (
      !(privateKey instanceof KeyObject) ||
      privateKey.type !== 'private' ||
      privateKey.asymmetricKeyType !== 'ed25519'
    )
      throw fail('input')
    const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
    if (jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') throw fail('input')
    this.publicKey = jwk.x
    this.deviceId = deviceIdFor(jwk.x)
    privateKeys.set(this, privateKey)
    Object.freeze(this)
  }
  toJSON() {
    return { device_id: this.deviceId }
  }
  toString() {
    return `[managed installation ${this.deviceId}]`
  }
  [inspect.custom]() {
    return this.toString()
  }
}

/** Signs only canonical managed proof messages; never arbitrary caller bytes. */
function signProof(key: InstallationKey, message: Bytes): string {
  const privateKey = privateKeys.get(key)
  if (!privateKey) throw fail('input')
  return sign(null, message, privateKey).toString('base64url')
}

// ---------------------------------------------------------------- secrets

const secretValues = new WeakMap<ManagedSecret, string>()
const reveal = (s: ManagedSecret): string => {
  const value = secretValues.get(s)
  if (value === undefined) throw fail('audience')
  return value
}

export type SecretBinding = {
  /** Installation the credential belongs to; required for every kind except hgi1. */
  readonly deviceId?: string | undefined
  /** Local epoch ms after which this client refuses to send it. */
  readonly expiresAt?: number | undefined
}

/**
 * An opaque managed credential: hgi1 invitation, hgp1 poll secret, hgd1
 * device credential, hga1 access or hgr1 rotating refresh. Redacted for JSON,
 * String, util.inspect and structuredClone; bound to one installation.
 */
export class ManagedSecret {
  readonly kind: SecretKind
  readonly deviceId: string | null
  readonly expiresAt: number | null
  constructor(kind: SecretKind, value: string, binding: SecretBinding = {}) {
    if (!isToken(kind, value)) throw fail('audience')
    const deviceId = binding.deviceId ?? null
    if (kind === 'hgi1' ? deviceId !== null : !isDeviceId(deviceId)) throw fail('audience')
    const expiresAt = binding.expiresAt ?? null
    if (expiresAt !== null && !Number.isFinite(expiresAt)) throw fail('input')
    this.kind = kind
    this.deviceId = deviceId
    this.expiresAt = expiresAt
    secretValues.set(this, value)
    Object.freeze(this)
  }
  /** The plain value, ONLY for the main-process protected credential store adapter. */
  revealForProtectedStore(): string {
    return reveal(this)
  }
  toString() {
    return `[managed ${this.kind} credential]`
  }
  toJSON() {
    return this.toString()
  }
  [Symbol.toPrimitive]() {
    return this.toString()
  }
  [inspect.custom]() {
    return this.toString()
  }
}

// ---------------------------------------------------------------- DTOs

export type PairTicket = {
  readonly request_id: string
  readonly poll_token: ManagedSecret
  readonly matching_code: string
  readonly expires_at: string
  readonly interval: number
}
export type PollTicket = Pick<PairTicket, 'request_id' | 'poll_token'>
export type PairStatus = {
  readonly request_id: string
  readonly state: RequestState
  readonly expires_at: string
  readonly server_time: string
}
type Identity = {
  readonly employee_id: string
  readonly employee_name: string
  readonly device_id: string
  readonly alias: string
  readonly group_id: number
  readonly group_name: string
}
export type Enrollment = Identity & {
  readonly protocol: 1
  readonly mode: 'managed'
  readonly device_token: ManagedSecret
  readonly pin_set: boolean
}
export type EmployeeSession = Identity & {
  readonly mode: 'managed'
  readonly protocol: 1
  readonly access_token: ManagedSecret
  readonly refresh_token: ManagedSecret
  readonly expires_at: string
  readonly refresh_expires_at: string
}
export type DevicePolicy = Identity & {
  readonly protocol: 1
  readonly pin_set: boolean
  readonly pin_locked: boolean
  readonly images: boolean
  readonly security_version: number
  readonly policy_version: number
  readonly server_time: string
}
export type GroupCatalogue = {
  readonly group_id: number
  readonly source: 'authenticated_group_catalogue'
  readonly chat_models: readonly string[]
  readonly image_models: readonly string[]
  readonly max_reasoning_effort: string
  readonly observed_at: string
  readonly availability: 'configured_not_live_verified'
}
const QUOTA_FIELDS = [
  'employee_id',
  'scope',
  'shared_across_devices',
  'unlimited',
  'used',
  'limit',
  'remaining',
  'windows',
  'currency',
  'observed_at'
] as const
/** Allowlisted but uninterpreted: quota semantics belong to the integration. */
export type QuotaPayload = { readonly [K in (typeof QUOTA_FIELDS)[number]]: unknown }
export type ManagedCapabilities = {
  readonly protocol: 1
  readonly client_protocol_min: number
  readonly enabled: true
  readonly pin_digits: 8
  readonly approval_poll_seconds: number
  readonly heartbeat_seconds: number
  readonly presence_stale_seconds: number
  readonly features: {
    readonly employee_key_quota: boolean
    readonly owner_inbox: boolean
    readonly images: boolean
    readonly device_keys_v2?: boolean
  }
  /** Advertised entries that this client also supports. */
  readonly gateway_paths: readonly string[]
}

type Check = (v: unknown) => boolean
const display: Check = v => typeof v === 'string' && v.length <= 512
const stamp: Check = v =>
  typeof v === 'string' &&
  v.length <= 64 &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v) &&
  Number.isFinite(Date.parse(v))
const flag: Check = v => typeof v === 'boolean'
const counter: Check = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const exactly =
  (want: unknown): Check =>
  v =>
    v === want
const token =
  (kind: SecretKind): Check =>
  v =>
    isToken(kind, v)
const modelList: Check = v =>
  Array.isArray(v) &&
  v.length <= 2048 &&
  v.every(m => typeof m === 'string' && m !== '' && m.length <= 255 && !/[\0-\x1f\x7f]/.test(m))
const identity = (deviceId: string): Record<keyof Identity, Check> => ({
  employee_id: isUuid,
  employee_name: display,
  device_id: exactly(deviceId),
  alias: display,
  group_id: isGroupId,
  group_name: display
})

/** Frozen control DTOs are closed. Additional diagnostics are not v1 authority. */
function pick(data: Json, spec: Record<string, Check>): Json {
  if (Object.keys(data).length !== Object.keys(spec).length) throw fail('protocol')
  const out: Json = {}
  for (const [key, check] of Object.entries(spec)) {
    if (!Object.hasOwn(data, key) || !check(data[key])) throw fail('protocol')
    out[key] = data[key]
  }
  return out
}

const FORBIDDEN: ReadonlySet<string> = new Set(EMPLOYEE_FORBIDDEN_FIELDS)
function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 16) return true
  if (Array.isArray(value)) return value.some(v => hasForbiddenKey(v, depth + 1))
  const o = record(value)
  return !!o && Object.keys(o).some(k => FORBIDDEN.has(k.toLowerCase()) || hasForbiddenKey(o[k], depth + 1))
}

type Reply = { readonly data: Json; readonly localNow: number; readonly serverNow: number }

function ticketDto(r: Reply, deviceId: string): PairTicket {
  const o = pick(r.data, {
    request_id: isUuid,
    poll_token: token('hgp1'),
    matching_code: v => typeof v === 'string' && v !== '' && v.length <= 32 && !/[\p{Cc}\p{Cf}]/u.test(v),
    expires_at: stamp,
    interval: v => counter(v) && (v as number) >= 5
  })
  return Object.freeze({
    ...o,
    poll_token: new ManagedSecret('hgp1', o['poll_token'] as string, { deviceId })
  }) as PairTicket
}
const statusDto = (r: Reply, requestId: string): PairStatus =>
  Object.freeze(
    pick(r.data, {
      request_id: exactly(requestId),
      state: v => (REQUEST_STATES as readonly unknown[]).includes(v),
      expires_at: stamp,
      server_time: stamp
    })
  ) as PairStatus
function enrollmentDto(r: Reply, deviceId: string): Enrollment {
  const o = pick(r.data, {
    protocol: exactly(1),
    mode: exactly('managed'),
    ...identity(deviceId),
    device_token: token('hgd1'),
    pin_set: flag
  })
  return Object.freeze({
    ...o,
    device_token: new ManagedSecret('hgd1', o['device_token'] as string, { deviceId })
  }) as Enrollment
}
function sessionDto(r: Reply, deviceId: string): EmployeeSession {
  const o = pick(r.data, {
    mode: exactly('managed'),
    protocol: exactly(1),
    ...identity(deviceId),
    access_token: token('hga1'),
    refresh_token: token('hgr1'),
    expires_at: stamp,
    refresh_expires_at: stamp
  })
  // Server expiry translated to this computer's clock via the response Date
  // header, so a skewed local clock neither extends nor cuts short a session.
  const local = (at: unknown, max: number) =>
    r.localNow + Math.max(0, Math.min(Date.parse(at as string) - r.serverNow, max))
  return Object.freeze({
    ...o,
    access_token: new ManagedSecret('hga1', o['access_token'] as string, {
      deviceId,
      expiresAt: local(o['expires_at'], LIMITS.accessMs)
    }),
    refresh_token: new ManagedSecret('hgr1', o['refresh_token'] as string, {
      deviceId,
      expiresAt: local(o['refresh_expires_at'], LIMITS.refreshMs)
    })
  }) as EmployeeSession
}
const policyDto = (r: Reply, deviceId: string): DevicePolicy =>
  Object.freeze(
    pick(r.data, {
      protocol: exactly(1),
      ...identity(deviceId),
      pin_set: flag,
      pin_locked: flag,
      images: flag,
      security_version: counter,
      policy_version: counter,
      server_time: stamp
    })
  ) as DevicePolicy
function catalogueDto(r: Reply): GroupCatalogue {
  if (Object.keys(r.data).length !== 7) throw fail('protocol', 200)
  const o = pick(r.data, {
    group_id: isGroupId,
    source: exactly('authenticated_group_catalogue'),
    chat_models: modelList,
    image_models: modelList,
    max_reasoning_effort: v => typeof v === 'string' && v.length <= 32,
    observed_at: stamp,
    availability: exactly('configured_not_live_verified')
  })
  return Object.freeze({
    ...o,
    chat_models: Object.freeze([...(o['chat_models'] as string[])]),
    image_models: Object.freeze([...(o['image_models'] as string[])])
  }) as GroupCatalogue
}
function quotaDto(r: Reply): QuotaPayload {
  if (Object.keys(r.data).length !== QUOTA_FIELDS.length) throw fail('protocol', 200)
  const out: Json = {}
  for (const key of QUOTA_FIELDS) {
    if (!Object.hasOwn(r.data, key)) throw fail('protocol')
    out[key] = r.data[key]
  }
  return Object.freeze(out) as QuotaPayload
}
const isOk = (r: Reply) => {
  if (Object.keys(r.data).length !== 1 || r.data['ok'] !== true) throw fail('protocol')
}
const GATEWAY_PATHS: readonly string[] = Object.values(GATEWAY_ROUTES).map(r => `${r.method} ${r.path}`)
function capabilitiesDto(data: Json): ManagedCapabilities {
  const min = data['client_protocol_min']
  const seconds = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
  const features = record(data['features']) ?? {}
  const paths = data['gateway_paths']
  if (
    data['protocol'] !== 1 ||
    data['enabled'] !== true ||
    typeof min !== 'number' ||
    !Number.isSafeInteger(min) ||
    min < 1 ||
    min > CLIENT_PROTOCOL ||
    data['pin_digits'] !== 8 ||
    !seconds(data['approval_poll_seconds']) ||
    (data['approval_poll_seconds'] as number) < 5 ||
    !seconds(data['heartbeat_seconds']) ||
    !seconds(data['presence_stale_seconds']) ||
    !Array.isArray(paths)
  )
    throw fail('capability')
  return Object.freeze({
    protocol: 1,
    client_protocol_min: min,
    enabled: true,
    pin_digits: 8,
    approval_poll_seconds: data['approval_poll_seconds'] as number,
    heartbeat_seconds: data['heartbeat_seconds'] as number,
    presence_stale_seconds: data['presence_stale_seconds'] as number,
    features: Object.freeze({
      employee_key_quota: features['employee_key_quota'] === true,
      ...(features['device_keys_v2'] === true && { device_keys_v2: true }),
      owner_inbox: features['owner_inbox'] === true,
      images: features['images'] === true
    }),
    gateway_paths: Object.freeze(GATEWAY_PATHS.filter(p => paths.includes(p)))
  })
}

// ---------------------------------------------------------------- bodies

/** Exact Images v1 body bytes, validated against the frozen one-still shape. */
export function imageRequestBody(input: ImageRequest): Uint8Array {
  const value: Json = {
    model: input.model,
    prompt: input.prompt,
    n: 1,
    size: input.size,
    response_format: 'b64_json'
  }
  if (input.quality !== undefined) value['quality'] = input.quality
  if (!isImageRequest(value)) throw fail('input')
  return json(value)
}

const strictText = (bytes: Uint8Array) =>
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)

function gatewayBody(op: GatewayOperation, body: Uint8Array | string | undefined): Bytes {
  if (op === 'models') {
    if (body !== undefined) throw fail('input')
    return new Uint8Array(0)
  }
  // Copy: later caller mutation can never desynchronise the signed digest.
  const bytes: Bytes | undefined =
    typeof body === 'string'
      ? utf8.encode(body)
      : body instanceof Uint8Array
        ? new Uint8Array(body)
        : undefined
  if (!bytes || bytes.length < 2 || bytes.length > LIMITS.gatewayBody) throw fail('input')
  let value: unknown
  try {
    const parsed = readStrictJson(strictText(bytes), LIMITS.gatewayBody, 64)
    if (!parsed.ok) throw fail('input')
    value = parsed.value
  } catch {
    throw fail('input')
  }
  if (!record(value) || (op === 'images' && !isImageRequest(value))) throw fail('input')
  return bytes
}

// ---------------------------------------------------------------- transport

const NONCE_MEMORY = 256
const controlJson = (res: Response) =>
  /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(
    res.headers.get('content-type')?.trim() ?? ''
  )
const mediaType = (res: Response) =>
  (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
const discard = async (res: Response) => {
  await res.body?.cancel().catch(() => undefined)
}

async function readBounded(res: Response, cap: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > cap) {
    await discard(res)
    throw fail('protocol', res.status)
  }
  const reader = res.body?.getReader()
  if (!reader) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > cap) throw fail('protocol', res.status)
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return Buffer.concat(chunks)
}

function checkOrigin(origin: unknown): string {
  if (typeof origin !== 'string') throw fail('input')
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw fail('input')
  }
  // https only; plain http solely for loopback IP literals (tests/local tooling).
  const loopback = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  if (url.origin !== origin || (url.protocol !== 'https:' && !loopback)) throw fail('input')
  return origin
}

export type TransportOptions = {
  /** Exact origin, e.g. "https://api.example": no path, query, credentials or trailing slash. */
  readonly origin: string
  readonly key: InstallationKey
  /** Deadline for each control-plane call and for every gateway challenge. Default 15000. */
  readonly timeoutMs?: number | undefined
  /** Wall clock (epoch ms); tests inject it. Default Date.now. */
  readonly now?: (() => number) | undefined
  /**
   * Internal dispatch signal (main process; changes nothing on the wire). Runs synchronously immediately
   * before a signed request is handed to fetch, with that call's caller signal. Never for the challenge or
   * capabilities, never once the call is aborted or past its deadline; if it throws, nothing is sent. A
   * call that never signalled sent no signed bytes: its challenge failed or it was abandoned first.
   */
  readonly onDispatch?: ((signal: AbortSignal | undefined) => void) | undefined
}
export type PairStartInput = {
  readonly invitation: ManagedSecret
  readonly alias: string
  readonly hostname: string
  readonly os: 'windows' | 'macos'
  readonly appVersion: string
}
export type GatewayInit = {
  readonly language?: 'en' | 'zh'
  /** chat: exact JSON bytes or text, sent verbatim. images: use imageRequestBody(). models: none. */
  readonly body?: Uint8Array | string | undefined
  /** text/event-stream is accepted for chat only. Default application/json. */
  readonly accept?: 'application/json' | 'text/event-stream' | undefined
  /** The gateway request itself has no built-in deadline; supply one. */
  readonly signal?: AbortSignal | undefined
}
type Call = {
  readonly caller: AbortSignal | undefined
  readonly timer: AbortSignal
  readonly control: AbortSignal
}

/**
 * Employee transport for one installation and one origin. Each signed call
 * obtains a fresh server nonce, signs the exact bytes it then transmits and
 * never retries: a retry is a new call with a new nonce. There is no personal
 * fallback, no caller-supplied header or query, and redirects are refused.
 */
export class ManagedTransport {
  readonly origin: string
  readonly deviceId: string
  readonly #key: InstallationKey
  readonly #timeoutMs: number
  readonly #now: () => number
  readonly #onDispatch: ((signal: AbortSignal | undefined) => void) | undefined
  readonly #consumed = new Set<string>()

  constructor(options: TransportOptions) {
    const { key, timeoutMs = 15_000, now = Date.now, onDispatch } = options
    if (!(key instanceof InstallationKey) || !privateKeys.has(key)) throw fail('input')
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000 || typeof now !== 'function')
      throw fail('input')
    if (onDispatch !== undefined && typeof onDispatch !== 'function') throw fail('input')
    this.origin = checkOrigin(options.origin)
    this.deviceId = key.deviceId
    this.#key = key
    this.#timeoutMs = timeoutMs
    this.#now = now
    this.#onDispatch = onDispatch
    Object.freeze(this)
  }

  [inspect.custom]() {
    return `ManagedTransport { origin: ${this.origin}, device_id: ${this.deviceId} }`
  }

  /** Anonymous capability negotiation. Reason 'capability' means "do not use managed mode", nothing more. */
  async capabilities(signal?: AbortSignal): Promise<ManagedCapabilities> {
    const call = this.#begin(signal)
    try {
      const res = await this.#send(
        call,
        'GET',
        CAPABILITIES_PATH,
        { Accept: 'application/json' },
        new Uint8Array(0),
        true
      )
      return capabilitiesDto((await this.#json(call, res)).data)
    } catch (e) {
      if (e instanceof ManagedError && ['server', 'unrecognized', 'protocol'].includes(e.reason))
        throw new ManagedError('MANAGED_NOT_AVAILABLE', 'capability', e.status)
      throw e
    }
  }

  async pairStart(input: PairStartInput, signal?: AbortSignal): Promise<PairTicket> {
    const invitation = this.#secret(input.invitation, 'hgi1')
    const alias = cleanLabel(input.alias, 80, true)
    const hostname = cleanLabel(input.hostname, 80, true)
    const appVersion = cleanLabel(input.appVersion, 40, false)
    if (alias === undefined || hostname === undefined || appVersion === undefined) throw fail('input')
    if (input.os !== 'windows' && input.os !== 'macos') throw fail('input')
    const body = json({
      invitation,
      public_key: this.#key.publicKey,
      client_protocol: CLIENT_PROTOCOL,
      device_key_version: 2,
      alias,
      hostname,
      os: input.os,
      app_version: appVersion
    })
    return ticketDto(await this.#device('pairStart', null, body, signal), this.deviceId)
  }
  async pairStatus(ticket: PollTicket, signal?: AbortSignal): Promise<PairStatus> {
    const poll = this.#poll(ticket)
    return statusDto(await this.#device('pairStatus', null, json(poll), signal), poll.request_id)
  }
  /** Recovery is restricted by the controller to the same still-live ticket and installation. */
  async pairRedeem(ticket: PollTicket, signal?: AbortSignal, recover = false): Promise<Enrollment> {
    const body = { ...this.#poll(ticket), ...(recover === true && { recover: true }) }
    return enrollmentDto(await this.#device('pairRedeem', null, json(body), signal), this.deviceId)
  }
  /** Initial PIN, or a reset with the approved pin_reset ticket. The PIN is never retained. */
  async pinSet(
    input: { readonly device: ManagedSecret; readonly pin: string; readonly reset?: PollTicket | undefined },
    signal?: AbortSignal
  ): Promise<void> {
    if (!isPin(input.pin)) throw fail('input')
    const body = json(
      input.reset === undefined ? { pin: input.pin } : { pin: input.pin, ...this.#poll(input.reset) }
    )
    isOk(await this.#device('pinSet', input.device, body, signal))
  }
  async pinSignin(
    input: { readonly device: ManagedSecret; readonly pin: string },
    signal?: AbortSignal,
    beforeDispatch?: () => Promise<void>
  ): Promise<EmployeeSession> {
    if (!isPin(input.pin)) throw fail('input')
    return sessionDto(
      await this.#device('pinSignin', input.device, json({ pin: input.pin }), signal, beforeDispatch),
      this.deviceId
    )
  }
  async pinReset(device: ManagedSecret, signal?: AbortSignal): Promise<PairTicket> {
    return ticketDto(await this.#device('pinReset', device, json({}), signal), this.deviceId)
  }
  /** Rotates on use. Callers must serialise refreshes and never resend a used token. */
  async refresh(refreshToken: ManagedSecret, signal?: AbortSignal): Promise<EmployeeSession> {
    const body = json({ refresh_token: this.#secret(refreshToken, 'hgr1') })
    return sessionDto(await this.#device('refresh', null, body, signal), this.deviceId)
  }
  async lock(
    device: ManagedSecret,
    signal?: AbortSignal,
    beforeDispatch?: () => Promise<void>
  ): Promise<void> {
    isOk(await this.#device('lock', device, json({}), signal, beforeDispatch))
  }
  async signout(
    device: ManagedSecret,
    signal?: AbortSignal,
    beforeDispatch?: () => Promise<void>
  ): Promise<void> {
    isOk(await this.#device('signout', device, json({}), signal, beforeDispatch))
  }
  async disconnect(device: ManagedSecret, signal?: AbortSignal): Promise<void> {
    isOk(await this.#device('disconnect', device, json({}), signal))
  }
  async heartbeat(device: ManagedSecret, signal?: AbortSignal): Promise<DevicePolicy> {
    return policyDto(await this.#device('heartbeat', device, json({}), signal), this.deviceId)
  }
  async policy(device: ManagedSecret, signal?: AbortSignal): Promise<DevicePolicy> {
    return policyDto(await this.#device('policy', device, new Uint8Array(0), signal), this.deviceId)
  }
  async binding(device: ManagedSecret, signal?: AbortSignal) {
    const { data } = await this.#device('binding', device, new Uint8Array(0), signal)
    return pick(data, {
      version: exactly(2),
      device_id: exactly(this.deviceId),
      employee_id: isUuid,
      state: v => ['active', 'paused', 'retired', 'reauthorize', 'access_unavailable'].some(s => v === s)
    })
  }
  async allowance(access: ManagedSecret, signal?: AbortSignal) {
    const { data } = await this.#device('allowance', access, new Uint8Array(0), signal)
    return data
  }
  /** Employee-key quota (never /v1/usage). Returned allowlisted and uninterpreted. */
  async quota(access: ManagedSecret, signal?: AbortSignal): Promise<QuotaPayload> {
    return quotaDto(await this.#device('quota', access, new Uint8Array(0), signal))
  }
  async models(access: ManagedSecret, signal?: AbortSignal): Promise<GroupCatalogue> {
    return catalogueDto(await this.#device('models', access, new Uint8Array(0), signal))
  }

  /**
   * One of GET /v1/models, POST /v1/chat/completions, POST /v1/images/generations
   * with an hga1 bearer and proof over the exact body. Resolves only to a 200
   * response of the requested media type, body unread; the caller consumes or
   * cancels it. Errors are mapped like every other call.
   */
  async gateway(op: GatewayOperation, access: ManagedSecret, init: GatewayInit = {}): Promise<Response> {
    if (typeof op !== 'string' || !Object.hasOwn(GATEWAY_ROUTES, op)) throw fail('route')
    const route: Route = GATEWAY_ROUTES[op]
    const accept = init.accept ?? 'application/json'
    const language = init.language
    if (language !== undefined && (op !== 'models' || (language !== 'zh' && language !== 'en')))
      throw fail('input')
    if (accept !== 'application/json' && !(accept === 'text/event-stream' && op === 'chat'))
      throw fail('input')
    const body = gatewayBody(op, init.body)
    this.#authorize(route, access)
    const call = this.#begin(init.signal)
    const headers = await this.#prove(call, route, access, body, accept)
    if (language) headers['Accept-Language'] = language
    this.#dispatch(call, false)
    const res = await this.#send(call, route.method, route.path, headers, body, false)
    if (mediaType(res) !== accept) {
      await discard(res)
      throw fail('protocol', res.status)
    }
    return res
  }

  // Local checks first; the network is touched only by fully valid calls.
  async #device(
    op: Exclude<DeviceOperation, 'challenge'>,
    bearer: ManagedSecret | null,
    body: Bytes,
    signal: AbortSignal | undefined,
    beforeDispatch?: () => Promise<void>
  ): Promise<Reply> {
    const route: Route = DEVICE_ROUTES[op]
    this.#authorize(route, bearer)
    if (body.length > LIMITS.controlBody) throw fail('input')
    const call = this.#begin(signal)
    const headers = await this.#prove(call, route, bearer, body, 'application/json')
    // Await durable intent only after a valid challenge and signature. Cancellation and the
    // control deadline are checked again synchronously between this barrier and fetch.
    if (beforeDispatch) {
      if (call.control.aborted) throw this.#failure(call, true, 'network')
      try {
        await beforeDispatch()
      } catch {
        throw fail('input')
      }
    }
    this.#dispatch(call, true)
    return this.#json(call, await this.#send(call, route.method, route.path, headers, body, true))
  }

  /**
   * The signed request leaves now (fetch is invoked synchronously after this, in the same turn): never
   * once the call is aborted or past its deadline, and the dispatch signal runs first.
   */
  #dispatch(call: Call, timed: boolean): void {
    if (call.caller?.aborted || (timed && call.timer.aborted)) throw this.#failure(call, timed, 'network')
    try {
      this.#onDispatch?.(call.caller)
    } catch {
      throw fail('input')
    }
  }

  #begin(signal: AbortSignal | undefined): Call {
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw fail('input')
    if (signal?.aborted) throw fail('aborted')
    const timer = AbortSignal.timeout(this.#timeoutMs)
    return { caller: signal, timer, control: signal ? AbortSignal.any([signal, timer]) : timer }
  }

  #failure(call: Call, timed: boolean, fallback: 'network' | 'protocol'): ManagedError {
    if (call.caller?.aborted) return fail('aborted')
    if (timed && call.timer.aborted) return fail('timeout')
    return fail(fallback)
  }

  /** Token audience: exact namespace, this installation, not locally expired. */
  #authorize(route: Route, bearer: ManagedSecret | null) {
    if (route.bearer === null) {
      if (bearer !== null) throw fail('audience')
      return
    }
    if (
      !(bearer instanceof ManagedSecret) ||
      !secretValues.has(bearer) ||
      bearer.kind !== route.bearer ||
      bearer.deviceId !== this.deviceId
    )
      throw fail('audience')
    if (bearer.expiresAt !== null && this.#now() >= bearer.expiresAt) throw fail('expired')
  }

  /** A credential carried in a body (invitation, poll secret, refresh token). */
  #secret(value: unknown, kind: SecretKind): string {
    if (!(value instanceof ManagedSecret) || !secretValues.has(value) || value.kind !== kind)
      throw fail('audience')
    if (kind !== 'hgi1' && value.deviceId !== this.deviceId) throw fail('audience')
    if (value.expiresAt !== null && this.#now() >= value.expiresAt) throw fail('expired')
    return reveal(value)
  }
  #poll(ticket: PollTicket): { request_id: string; poll_token: string } {
    if (!record(ticket) || !isUuid(ticket.request_id)) throw fail('input')
    return { request_id: ticket.request_id, poll_token: this.#secret(ticket.poll_token, 'hgp1') }
  }

  async #challenge(call: Call): Promise<{ nonce: string; ttlMs: number }> {
    const route = DEVICE_ROUTES.challenge
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' }
    const res = await this.#send(
      call,
      route.method,
      route.path,
      headers,
      json({ device_id: this.deviceId }),
      true
    )
    const { data } = await this.#json(call, res)
    const nonce = data['nonce']
    const ttl = data['expires_in']
    if (
      !isNonce(nonce) ||
      typeof ttl !== 'number' ||
      !Number.isInteger(ttl) ||
      ttl < 1 ||
      ttl > LIMITS.nonceSeconds
    )
      throw fail('protocol')
    return { nonce, ttlMs: ttl * 1000 }
  }

  /** Fresh one-use nonce bound to this installation, then the proof headers. */
  async #prove(call: Call, route: Route, bearer: ManagedSecret | null, body: Bytes, accept: string) {
    const started = this.#now()
    const { nonce, ttlMs } = await this.#challenge(call)
    const mark = createHash('sha256').update(nonce).digest('hex')
    if (this.#consumed.has(mark)) throw fail('nonce')
    this.#consumed.add(mark)
    if (this.#consumed.size > NONCE_MEMORY) {
      const oldest = this.#consumed.values().next().value
      if (oldest !== undefined) this.#consumed.delete(oldest)
    }
    const signature = signProof(this.#key, proofMessage(route.method, route.path, nonce, body))
    if (this.#now() >= started + ttlMs - Math.min(5_000, ttlMs / 4)) throw fail('nonce')
    if (call.caller?.aborted) throw fail('aborted')
    const headers: Record<string, string> = {
      Accept: accept,
      'X-Harness-Device': this.deviceId,
      'X-Harness-Nonce': nonce,
      'X-Harness-Signature': signature
    }
    if (bearer !== null) headers['Authorization'] = `Bearer ${reveal(bearer)}`
    if (route.method === 'POST') headers['Content-Type'] = 'application/json'
    return headers
  }

  async #send(
    call: Call,
    method: Method,
    path: string,
    headers: Record<string, string>,
    body: Bytes,
    timed: boolean
  ): Promise<Response> {
    const url = this.origin + path
    let res: Response
    try {
      res = await fetch(url, {
        method,
        headers,
        body: method === 'GET' ? null : body,
        redirect: 'manual',
        credentials: 'omit',
        signal: timed ? call.control : (call.caller ?? null)
      })
    } catch {
      throw this.#failure(call, timed, 'network')
    }
    if (
      res.type === 'opaqueredirect' ||
      (res.status >= 300 && res.status < 400) ||
      res.redirected ||
      (res.url !== '' && res.url !== url)
    ) {
      await discard(res)
      throw fail('redirect', res.status)
    }
    if (res.status !== 200) {
      let data: unknown
      try {
        const bytes = await readBounded(res, LIMITS.controlResponse)
        const parsed = readStrictJson(strictText(bytes), ERROR_MAX_CHARS, 8)
        if (parsed.ok && controlJson(res)) {
          // Pre-authentication refusals can be flat on gateway routes too.
          // Device/control routes never use the gateway's nested envelope.
          const value = record(parsed.value)
          if (value && (!Object.hasOwn(value, 'error') || GATEWAY_PATHS.includes(method + ' ' + path)))
            data = value
        }
      } catch {
        if (call.caller?.aborted) throw fail('aborted')
      }
      throw errorFromResponse(res.status, data)
    }
    return res
  }

  async #json(call: Call, res: Response): Promise<Reply> {
    if (!controlJson(res)) {
      await discard(res)
      throw fail('protocol', res.status)
    }
    const localNow = this.#now()
    const serverNow = Date.parse(res.headers.get('date') ?? '')
    let bytes: Uint8Array
    try {
      bytes = await readBounded(res, LIMITS.controlResponse)
    } catch (e) {
      throw e instanceof ManagedError ? e : this.#failure(call, true, 'network')
    }
    let value: unknown
    try {
      const parsed = readStrictJson(strictText(bytes), LIMITS.controlResponse)
      if (!parsed.ok) throw fail('protocol', res.status)
      value = parsed.value
    } catch {
      throw fail('protocol', res.status)
    }
    const data = record(value)
    if (!data) throw fail('protocol', res.status)
    if (['error', 'code', 'message', 'reason'].some(k => Object.hasOwn(data, k)))
      throw fail('protocol', res.status)
    if (hasForbiddenKey(data)) throw fail('privacy', res.status)
    return { data, localNow, serverNow: Number.isFinite(serverNow) ? serverNow : localNow }
  }
}
