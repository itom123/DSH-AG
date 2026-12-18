// Managed v1 gateway errors. The device controller alone owns lifecycle transitions.
// Quota's exact allowlist and HTTP status fallback. No arbitrary error text.
export const MANAGED_ERROR_CODES = [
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
] as const

export type ManagedErrorCode = (typeof MANAGED_ERROR_CODES)[number]
export const GENERIC_ERROR_CODE: ManagedErrorCode = 'MANAGED_ACCESS_UNAVAILABLE'

const ALLOWED: ReadonlySet<string> = new Set<string>(MANAGED_ERROR_CODES)
export const isManagedErrorCode = (value: unknown): value is ManagedErrorCode =>
  typeof value === 'string' && ALLOWED.has(value)

/** Without an allowlisted code. 429 from a shared rate limiter is NOT the key limit. */
export function statusFallback(status: number): ManagedErrorCode {
  if (status === 401) return 'MANAGED_SESSION_EXPIRED'
  if (status === 404 || status === 405 || status === 501) return 'MANAGED_NOT_AVAILABLE'
  if ([400, 411, 413, 414, 415, 422, 431].includes(status)) return 'MANAGED_INVALID_REQUEST'
  return 'MANAGED_ACCESS_UNAVAILABLE'
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// Only the three machine-readable positions in quota.managedIssue. Never mine
// a message, an array, or a nested diagnostic for an authority-changing code.
export function exactCode(value: unknown, status = 200): ManagedErrorCode {
  if (!record(value)) return GENERIC_ERROR_CODE
  const inner = value.error
  const flat = typeof value.code === 'number' ? value.reason : value.code
  const nested = record(inner) ? inner.code : undefined
  if (
    (flat !== undefined && nested !== undefined && flat !== nested) ||
    (inner != null && !record(inner)) ||
    Array.isArray(flat) ||
    Array.isArray(nested)
  )
    return GENERIC_ERROR_CODE
  const code = flat ?? nested
  if (!isManagedErrorCode(code)) {
    if (isManagedErrorCode(value.message) || (record(inner) && isManagedErrorCode(inner.message)))
      return GENERIC_ERROR_CODE
    return statusFallback(status)
  }
  // A second machine code in a malformed envelope cannot override the first.
  if (record(inner) && isManagedErrorCode(inner.reason) && inner.reason !== code) return GENERIC_ERROR_CODE
  if (isManagedErrorCode(value.reason) && value.reason !== code) return GENERIC_ERROR_CODE
  return code
}

// Only quota's blocking issues need an authoritative device check. No state change on a stream hint.
export const REVALIDATE = new Set<ManagedErrorCode>([
  'MANAGED_NOT_AVAILABLE',
  'MANAGED_DEVICE_REVOKED',
  'MANAGED_EMPLOYEE_PAUSED',
  'MANAGED_REAUTHORIZE_REQUIRED',
  'MANAGED_PIN_REQUIRED',
  'MANAGED_PIN_INVALID',
  'MANAGED_PIN_LOCKED',
  'MANAGED_SESSION_EXPIRED',
  'MANAGED_LIMIT_REACHED'
])

export function recommendedStatus(code: ManagedErrorCode): number {
  switch (code) {
    case 'MANAGED_INVALID_REQUEST':
      return 400
    case 'MANAGED_SESSION_EXPIRED':
    case 'MANAGED_PROOF_INVALID':
    case 'MANAGED_PIN_INVALID':
      return 401
    case 'MANAGED_OWNER_DENIED':
    case 'MANAGED_PAIRING_DENIED':
    case 'MANAGED_DEVICE_REVOKED':
    case 'MANAGED_EMPLOYEE_PAUSED':
    case 'MANAGED_REAUTHORIZE_REQUIRED':
    case 'MANAGED_PIN_REQUIRED':
    case 'MANAGED_MODEL_UNAVAILABLE':
      return 403
    case 'MANAGED_REQUEST_EXPIRED':
      return 410
    // A pairing 202 must never look like a successful model request to the SDK.
    case 'MANAGED_PAIRING_PENDING':
    case 'MANAGED_REQUEST_USED':
    case 'MANAGED_REVISION_CONFLICT':
    case 'MANAGED_DEVICE_KEY_UPGRADE_REQUIRED':
      return 409
    case 'MANAGED_PIN_LOCKED':
    case 'MANAGED_LIMIT_REACHED':
      return 429
    case 'MANAGED_NOT_AVAILABLE':
    case 'MANAGED_ACCESS_UNAVAILABLE':
      return 503
  }
}

/** The only error body this module ever emits. message is the code itself, as in the wire contract. */
export const errorBody = (code: ManagedErrorCode): string =>
  JSON.stringify({ error: { code, type: 'managed_error', message: code } })

/** Fresh headers; nothing is copied from upstream (no retry-after, rate-limit, owner or provider headers). */
export function safeReplyHeaders(kind: 'chat-sse' | 'chat-json'): Record<string, string> {
  return {
    'content-type':
      kind === 'chat-sse' ? 'text/event-stream; charset=utf-8' : 'application/json; charset=utf-8',
    'cache-control': 'private, no-store',
    'x-should-retry': 'false',
    'x-content-type-options': 'nosniff'
  }
}
