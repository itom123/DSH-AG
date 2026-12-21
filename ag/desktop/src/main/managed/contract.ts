// Managed Harness v1 wire contract for the desktop device lifecycle.
//
// Source of truth (frozen 14 Dec 2026): docs/fork/HARNESS-MANAGED-V1-WIRE.md (sha256 3e27a6ae…) and
// docs/fork/HARNESS-MANAGED-V1.fixture.json (sha256 af8babf2…). This file only encodes paths, limits,
// identifier shapes and strict readers for the DTOs the lifecycle controller consumes. It adds no business
// rules. Readers copy allowlisted fields only, so unknown or private server fields can never propagate.

import {
  BASE_PATH,
  CAPABILITIES_PATH,
  CLIENT_PROTOCOL as PROTOCOL,
  DEVICE_ROUTES as ROUTES,
  EMPLOYEE_FORBIDDEN_FIELDS as FORBIDDEN_FIELDS,
  GATEWAY_ROUTES as GATEWAY,
  MANAGED_ERROR_CODES as MANAGED_CODES,
  LIMITS,
  type ManagedCode,
  type Method as HttpMethod
} from './proof/wire.ts'
export { CAPABILITIES_PATH, PROTOCOL, MANAGED_CODES }
export type { ManagedCode, HttpMethod }
export const DEVICE_PATH = BASE_PATH + '/device'

export const PIN_DIGITS = 8
/** "Poll no faster than five seconds." */
export const POLL_MIN_MS = 5_000
/** "Heartbeat every 60 seconds while connected." */
export const HEARTBEAT_MS = 60_000
/** "Must not keep an active managed session beyond 180 seconds without successful policy contact." */
export const PRESENCE_CUTOFF_MS = 180_000
/** Proof nonces are one-use and expire 60 seconds after issue. */
export const NONCE_TTL_MS = LIMITS.nonceSeconds * 1000
export const CONTROL_BODY_LIMIT = LIMITS.controlBody
export const GATEWAY_ROUTES = Object.values(GATEWAY).map(r => r.method + ' ' + r.path)

// Derive methods and credential classes from the table used by proof itself.
export type DeviceOperation =
  | 'challenge'
  | 'pair-start'
  | 'pair-status'
  | 'pair-redeem'
  | 'pin-set'
  | 'pin-signin'
  | 'pin-reset'
  | 'refresh'
  | 'lock'
  | 'signout'
  | 'disconnect'
  | 'heartbeat'
  | 'policy'
  | 'quota'
  | 'models'
  | 'allowance'
  | 'binding'

type DeviceRoute = { method: HttpMethod; auth: 'device' | 'access' | 'none' }
export const DEVICE_ROUTES = Object.freeze(
  Object.fromEntries(
    Object.values(ROUTES).map(route => [
      route.path.slice(DEVICE_PATH.length + 1),
      Object.freeze({
        method: route.method,
        auth: route.bearer === 'hgd1' ? 'device' : route.bearer === 'hga1' ? 'access' : 'none'
      })
    ])
  )
) as Readonly<Record<DeviceOperation, DeviceRoute>>

/** Client-side outcomes. They never carry server text. */
export const LOCAL_CODES = [
  'NETWORK_UNAVAILABLE',
  'RATE_LIMITED',
  'UNEXPECTED_RESPONSE',
  'INVALID_INPUT',
  'INVALID_PIN_FORMAT',
  'INVALID_STATE',
  'BUSY',
  'CANCELLED',
  'RETIREMENT_PENDING',
  'STORAGE_UNAVAILABLE',
  'SIGNER_UNAVAILABLE'
] as const
export type LocalCode = (typeof LOCAL_CODES)[number]
export type SafeCode = ManagedCode | LocalCode

const FORBIDDEN_SET: ReadonlySet<string> = new Set(FORBIDDEN_FIELDS)

// ---------------------------------------------------------------------------------------------------------
// Identifiers and credentials

export const TOKEN_PREFIX = {
  invitation: 'hgi1.',
  poll: 'hgp1.',
  device: 'hgd1.',
  access: 'hga1.',
  refresh: 'hgr1.'
} as const
export type TokenKind = keyof typeof TOKEN_PREFIX

const OPAQUE_43 = /^[A-Za-z0-9_-]{43}$/
/** 32 bytes as unpadded base64url: the last character carries 4 data bits and 2 zero bits. */
const BYTES_32 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/
/** 64 bytes as unpadded base64url: the last character carries 2 data bits and 4 zero bits. */
const BYTES_64 = /^[A-Za-z0-9_-]{85}[AQgw]$/

/** Opaque managed token of one namespace: prefix plus 43 base64url characters (256 bits). */
export function isToken(kind: TokenKind, value: unknown): value is string {
  const prefix = TOKEN_PREFIX[kind]
  return typeof value === 'string' && value.startsWith(prefix) && OPAQUE_43.test(value.slice(prefix.length))
}
export const isNonce = (value: unknown): value is string => typeof value === 'string' && OPAQUE_43.test(value)
export const isPublicKey = (value: unknown): value is string =>
  typeof value === 'string' && BYTES_32.test(value)
export const isSignature = (value: unknown): value is string =>
  typeof value === 'string' && BYTES_64.test(value)
/** Lowercase hex of the first 16 bytes of SHA-256(public key bytes). */
export const isDeviceId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value)
export const isGroupId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
/**
 * Exactly eight ASCII digits as a string. Leading zeros are significant. JavaScript `[0-9]` without the
 * `u` flag is ASCII-only and `$` never matches before a trailing newline, so full-width or Arabic-Indic
 * digits, numbers, whitespace and newlines are all rejected.
 */
export const isPin = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9]{8}$/.test(value)

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/
/** Server timestamps are RFC 3339 strings (Go time.Time). Returns epoch milliseconds or null. */
export function readTime(value: unknown): number | null {
  if (typeof value !== 'string' || !RFC3339.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/**
 * Bounded display/metadata string: outer whitespace trimmed, no control or format characters, no lone
 * surrogates, at most `limit` Unicode code points. Returns the normalised value or null.
 */
export function readLabel(value: unknown, limit: number, allowEmpty: boolean): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!allowEmpty && trimmed === '') return null
  if (LONE_SURROGATE.test(trimmed) || CONTROL_OR_FORMAT.test(trimmed)) return null
  return [...trimmed].length <= limit ? trimmed : null
}

// ---------------------------------------------------------------------------------------------------------
// JSON helpers

type Json = Record<string, unknown>
export const isPlainObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** True when an employee DTO carries a forbidden owner/private field at any depth (or nests absurdly). */
export function hasForbiddenField(value: unknown, depth = 0): boolean {
  if (typeof value !== 'object' || value === null) return false
  if (depth > 8) return true
  if (Array.isArray(value)) return value.some(item => hasForbiddenField(item, depth + 1))
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_SET.has(key) || hasForbiddenField(item, depth + 1)) return true
  }
  return false
}

/** Plain object without forbidden fields, else null. Every device success reader starts here. */
function deviceObject(value: unknown): Json | null {
  return isPlainObject(value) && !hasForbiddenField(value) ? value : null
}

const nonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const positiveInt = (value: unknown): value is number => nonNegativeInt(value) && value > 0

// ---------------------------------------------------------------------------------------------------------
// Failure normalisation

// Only a fallback for unrecognised envelopes. Proof verifies typed codes via wireIssue.
export function readFailure(status: number): SafeCode {
  if (status === 429) return 'RATE_LIMITED'
  if (status === 404) return 'MANAGED_NOT_AVAILABLE'
  if (status === 408 || status >= 500) return 'NETWORK_UNAVAILABLE'
  return 'UNEXPECTED_RESPONSE'
}

// ---------------------------------------------------------------------------------------------------------
// DTO readers

export type CapabilityVerdict =
  { ok: true; pollMs: number } | { ok: false; reason: 'disabled' | 'unsupported' | 'invalid' }

/**
 * Requires protocol=1, client_protocol_min<=1, enabled=true and the eight-digit PIN. The advertised timing
 * values are validated but can only slow polling; they never relax the frozen 60 s / 180 s client rules.
 */
export function readCapabilities(value: unknown): CapabilityVerdict {
  if (!isPlainObject(value)) return { ok: false, reason: 'invalid' }
  if (value.protocol !== PROTOCOL) return { ok: false, reason: 'unsupported' }
  if (!positiveInt(value.client_protocol_min) || value.client_protocol_min > PROTOCOL) {
    return { ok: false, reason: 'unsupported' }
  }
  if (value.enabled !== true) return { ok: false, reason: 'disabled' }
  if (value.pin_digits !== PIN_DIGITS) return { ok: false, reason: 'unsupported' }
  if (
    !positiveInt(value.approval_poll_seconds) ||
    !positiveInt(value.heartbeat_seconds) ||
    !positiveInt(value.presence_stale_seconds)
  ) {
    return { ok: false, reason: 'invalid' }
  }
  return { ok: true, pollMs: Math.max(POLL_MIN_MS, value.approval_poll_seconds * 1000) }
}

/** pair-start and pin-reset: {request_id,poll_token,matching_code,expires_at,interval}. */
export type Ticket = {
  requestId: string
  pollToken: string
  matchingCode: string
  expiresAt: number
  intervalMs: number
}
export function readTicket(value: unknown): Ticket | null {
  const o = deviceObject(value)
  if (!o) return null
  const expiresAt = readTime(o.expires_at)
  if (
    !isUuid(o.request_id) ||
    !isToken('poll', o.poll_token) ||
    typeof o.matching_code !== 'string' ||
    !/^[A-Za-z0-9_-]{4,20}$/.test(o.matching_code) ||
    expiresAt === null ||
    !positiveInt(o.interval)
  ) {
    return null
  }
  return {
    requestId: o.request_id,
    pollToken: o.poll_token,
    matchingCode: o.matching_code,
    expiresAt,
    intervalMs: Math.max(POLL_MIN_MS, o.interval * 1000)
  }
}

export const REQUEST_STATES = ['pending', 'approved', 'consumed', 'denied', 'expired', 'cancelled'] as const
export type RequestState = (typeof REQUEST_STATES)[number]
export type RequestStatus = { requestId: string; state: RequestState; expiresAt: number; serverTime: number }
export function readRequestStatus(value: unknown): RequestStatus | null {
  const o = deviceObject(value)
  if (!o) return null
  const expiresAt = readTime(o.expires_at)
  const serverTime = readTime(o.server_time)
  const state = REQUEST_STATES.find(item => item === o.state)
  if (!isUuid(o.request_id) || !state || expiresAt === null || serverTime === null) return null
  return { requestId: o.request_id, state, expiresAt, serverTime }
}

type Identity = {
  employeeId: string
  employeeName: string
  deviceId: string
  alias: string
  groupId: number
  groupName: string
}
function readIdentity(o: Json): Identity | null {
  const employeeName = readLabel(o.employee_name, 200, false)
  const alias = readLabel(o.alias, 80, true)
  const groupName = readLabel(o.group_name, 200, true)
  if (
    !isUuid(o.employee_id) ||
    !isDeviceId(o.device_id) ||
    !isGroupId(o.group_id) ||
    employeeName === null ||
    alias === null ||
    groupName === null
  ) {
    return null
  }
  return {
    employeeId: o.employee_id,
    employeeName,
    deviceId: o.device_id,
    alias,
    groupId: o.group_id,
    groupName
  }
}

/** pair-redeem: {protocol:1,mode:"managed",employee_id,employee_name,device_id,alias,device_token,group_id,group_name,pin_set}. */
export type Enrollment = Identity & { deviceToken: string; pinSet: boolean }
export function readEnrollment(value: unknown): Enrollment | null {
  const o = deviceObject(value)
  if (!o || o.protocol !== PROTOCOL || o.mode !== 'managed') return null
  const identity = readIdentity(o)
  if (!identity || !isToken('device', o.device_token) || typeof o.pin_set !== 'boolean') return null
  return { ...identity, deviceToken: o.device_token, pinSet: o.pin_set }
}

/** pin-signin and refresh. No owner ID, key secret, balance, subscription or user DTO is read. */
export type SessionGrant = Identity & {
  accessToken: string
  refreshToken: string
  expiresAt: number
  refreshExpiresAt: number
}
export function readSession(value: unknown): SessionGrant | null {
  const o = deviceObject(value)
  if (!o || o.protocol !== PROTOCOL || o.mode !== 'managed') return null
  const identity = readIdentity(o)
  const expiresAt = readTime(o.expires_at)
  const refreshExpiresAt = readTime(o.refresh_expires_at)
  if (
    !identity ||
    !isToken('access', o.access_token) ||
    !isToken('refresh', o.refresh_token) ||
    expiresAt === null ||
    refreshExpiresAt === null
  ) {
    return null
  }
  return {
    ...identity,
    accessToken: o.access_token,
    refreshToken: o.refresh_token,
    expiresAt,
    refreshExpiresAt
  }
}

/** policy and heartbeat. */
export type Policy = Identity & {
  pinSet: boolean
  pinLocked: boolean
  images: boolean
  securityVersion: number
  policyVersion: number
  serverTime: number
}
export function readPolicy(value: unknown): Policy | null {
  const o = deviceObject(value)
  if (!o || o.protocol !== PROTOCOL) return null
  const identity = readIdentity(o)
  const serverTime = readTime(o.server_time)
  if (
    !identity ||
    typeof o.pin_set !== 'boolean' ||
    typeof o.pin_locked !== 'boolean' ||
    typeof o.images !== 'boolean' ||
    !nonNegativeInt(o.security_version) ||
    !nonNegativeInt(o.policy_version) ||
    serverTime === null
  ) {
    return null
  }
  return {
    ...identity,
    pinSet: o.pin_set,
    pinLocked: o.pin_locked,
    images: o.images,
    securityVersion: o.security_version,
    policyVersion: o.policy_version,
    serverTime
  }
}

/** pin-set, lock, signout, disconnect: {ok:true}. */
export const readOk = (value: unknown): boolean => {
  const body = deviceObject(value)
  return body?.ok === true && Object.keys(body).length === 1
}
