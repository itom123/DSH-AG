// Managed Harness v1, frozen 14 Dec 2026 (HARNESS-MANAGED-V1-WIRE.md 3E27A6AE…,
// HARNESS-MANAGED-V1.fixture.json AF8BABF2…). Shared vocabulary, session binding
// and validators for the employee quota/catalogue helpers. Pure TypeScript: no
// Node/DOM APIs, no I/O, no storage, no transport.

import { readStrictJson } from './strict-json.ts'

import { BASE_PATH, CLIENT_PROTOCOL, DEVICE_ROUTES, EMPLOYEE_FORBIDDEN_FIELDS } from '../proof/wire.ts'
export { BASE_PATH as MANAGED_BASE_PATH, CLIENT_PROTOCOL as MANAGED_PROTOCOL, EMPLOYEE_FORBIDDEN_FIELDS }
export const MANAGED_QUOTA_PATH = DEVICE_ROUTES.quota.path
export const MANAGED_MODELS_PATH = DEVICE_ROUTES.models.path

export type Locale = 'en' | 'zh'

export type RejectReason =
  | 'stale_binding' // no current session, or the response belongs to a superseded one
  | 'binding_mismatch' // employee_id / group_id differs from the session that asked
  | 'json_invalid'
  | 'json_too_large'
  | 'json_duplicate_key'
  | 'json_too_deep'
  | 'not_object'
  | 'forbidden_field'
  | 'unknown_field'
  | 'missing_field'
  | 'invalid_type'
  | 'invalid_value' // negative, nonfinite, out of range, malformed id/time/enum
  | 'inconsistent' // contradictory or duplicated content (ambiguous shape)

/**
 * A rejection never carries server text. `at` is a path made only of allowlisted
 * field names, indexes and `*` (an unrecognised key); `field` is an allowlisted
 * field name, a fixture forbidden-field name, or ''.
 */
export type Rejected = Readonly<{ ok: false; reason: RejectReason; at: string; field: string }>
export type Accepted<T> = Readonly<{ ok: true; value: T }>
export type Parsed<T> = Accepted<T> | Rejected

export const reject = (reason: RejectReason, at = '$', field = ''): Rejected => ({
  ok: false,
  reason,
  at,
  field
})

// ---------------------------------------------------------------------------
// Session binding. Capture it when a request starts; pass the then-current one
// when the response arrives. Increment `epoch` on every sign-in, refresh that
// changes identity, lock/sign-out, re-approval or mode change.

export type ManagedBinding = Readonly<{
  employeeId: string
  groupId: number
  deviceId: string
  epoch: number
}>
export type BindingContext = Readonly<{
  requestedFor: ManagedBinding
  current: ManagedBinding | null | undefined
}>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DEVICE = /^[0-9a-f]{32}$/

/** Lowercase canonical UUID, as Go uuid.NewString()/Postgres uuid::text emit. */
export const isEmployeeId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
export const isDeviceId = (v: unknown): v is string => typeof v === 'string' && DEVICE.test(v)
export const isGroupId = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const isEpoch = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

export function makeBinding(
  input: Readonly<{ employeeId: unknown; groupId: unknown; deviceId: unknown; epoch: unknown }>
): ManagedBinding | undefined {
  const { employeeId, groupId, deviceId, epoch } = input
  if (!isEmployeeId(employeeId) || !isGroupId(groupId) || !isDeviceId(deviceId) || !isEpoch(epoch))
    return undefined
  return Object.freeze({ employeeId, groupId, deviceId, epoch })
}

const validBinding = (b: ManagedBinding) =>
  isEmployeeId(b.employeeId) && isGroupId(b.groupId) && isDeviceId(b.deviceId) && isEpoch(b.epoch)

export function sameBinding(
  a: ManagedBinding | null | undefined,
  b: ManagedBinding | null | undefined
): boolean {
  return (
    !!a &&
    !!b &&
    validBinding(a) &&
    validBinding(b) &&
    a.employeeId === b.employeeId &&
    a.groupId === b.groupId &&
    a.deviceId === b.deviceId &&
    a.epoch === b.epoch
  )
}

/** Fail closed before reading a body: a late response from another session is dropped unread. */
export const staleGuard = (context: BindingContext): Rejected | undefined =>
  sameBinding(context.requestedFor, context.current) ? undefined : reject('stale_binding')

// ---------------------------------------------------------------------------
// Value validators

/** Sanity bound: keeps two-decimal formatting exact and rejects absurd figures. */
export const MAX_AMOUNT = 1e12

/** Finite, non-negative, bounded. -0 becomes 0. */
export function amount(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_AMOUNT) return undefined
  return v === 0 ? 0 : v
}

// Go encodes time.Time as RFC 3339 with optional fractional seconds and a Z or
// numeric offset (time.Now() is local time, so +01:00 etc. is legitimate).
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/

/** Epoch milliseconds for a strict RFC 3339 timestamp, else undefined. */
export function parseTimestamp(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined
  const m = TIMESTAMP.exec(v)
  if (!m) return undefined
  const n = (i: number) => Number(m[i] ?? Number.NaN)
  const year = n(1)
  const month = n(2)
  const day = n(3)
  const hour = n(4)
  const minute = n(5)
  const second = n(6)
  if (year < 1970 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return undefined
  if (day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return undefined
  let offset = 0
  if (m[8]) {
    const hours = n(9)
    const minutes = n(10)
    if (hours > 23 || minutes > 59) return undefined
    offset = (m[8] === '+' ? 1 : -1) * (hours * 60 + minutes) * 60000
  }
  const millis = Number((m[7] ?? '').padEnd(3, '0').slice(0, 3))
  return Date.UTC(year, month - 1, day, hour, minute, second, millis) - offset
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const proto: unknown = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** Exactly the allowlisted keys: an unknown key first, then a missing one. */
export function exactKeys(
  value: Record<string, unknown>,
  fields: readonly string[],
  at: string
): Rejected | undefined {
  for (const key of Object.keys(value)) if (!fields.includes(key)) return reject('unknown_field', at)
  for (const field of fields) if (!Object.hasOwn(value, field)) return reject('missing_field', at, field)
  return undefined
}

// ---------------------------------------------------------------------------
// Forbidden fields: matched across snake/camel/kebab/case/width and plurals,
// anywhere in the body, before any other validation.

const canonical = (key: string) =>
  key
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
const FORBIDDEN = new Map<string, string>(EMPLOYEE_FORBIDDEN_FIELDS.map(f => [canonical(f), f]))
const FORBIDDEN_PARTS: ReadonlyArray<readonly [string, string]> = [
  ['balance', 'balance'],
  ['subscription', 'subscription'],
  ['rawkey', 'raw_key'],
  ['apikey', 'api_key'],
  ['otheremployee', 'other_employees'],
  ['totalaccountusage', 'total_account_usage']
]

/** The fixture forbidden-field name a key matches, if any. */
export function forbiddenField(key: string): string | undefined {
  const c = canonical(key)
  if (!c) return undefined
  const exact =
    FORBIDDEN.get(c) ??
    FORBIDDEN.get(c + 's') ??
    (c.endsWith('s') ? FORBIDDEN.get(c.slice(0, -1)) : undefined)
  if (exact) return exact
  if (c.startsWith('owner')) return 'owner'
  if (c.startsWith('user')) return 'user'
  return FORBIDDEN_PARTS.find(([part]) => c.includes(part))?.[1]
}

const MAX_NODES = 20000

/** Walks the whole body. Paths use allowlisted names only, never the server's keys. */
export function findForbidden(
  root: unknown,
  known: ReadonlySet<string>,
  maxDepth = 16
): Rejected | undefined {
  const stack: Array<{ value: unknown; at: string; depth: number }> = [{ value: root, at: '$', depth: 0 }]
  const seen = new Set<object>()
  let nodes = 0
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { value, at, depth } = item
    if (typeof value !== 'object' || value === null) continue
    if (seen.has(value)) return reject('json_invalid', at)
    seen.add(value)
    if (++nodes > MAX_NODES) return reject('json_too_large', at)
    if (depth >= maxDepth) return reject('json_too_deep', at)
    if (Array.isArray(value)) {
      value.forEach((child: unknown, i) => stack.push({ value: child, at: `${at}[${i}]`, depth: depth + 1 }))
      continue
    }
    for (const [key, child] of Object.entries(value)) {
      const hit = forbiddenField(key)
      if (hit) return reject('forbidden_field', at, hit)
      stack.push({ value: child, at: `${at}.${known.has(key) ? key : '*'}`, depth: depth + 1 })
    }
  }
  return undefined
}

/** Raw response text is read strictly; an already-parsed value passes through. */
export function decodeBody(input: unknown, maxChars: number): Parsed<unknown> {
  if (typeof input !== 'string') return { ok: true, value: input }
  const read = readStrictJson(input, maxChars)
  return read.ok ? { ok: true, value: read.value } : reject(read.reason)
}
