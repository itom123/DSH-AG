import { isPlainObject } from './contract.ts'
import type { SessionBinding } from './status.ts'

type WindowName = '5h' | '1d' | '7d'
export type Allowance = {
  keyMode: 'legacy' | 'dedicated'
  currency: 'USD'
  observedAtMs: number
  used: number
  limit?: number
  remaining?: number
  expiresAtMs?: number
  issuedAtMs?: number
  windows: { name: WindowName; limit: number; used: number; remaining: number; resetsAtMs?: number }[]
}

const fields = new Set([
  'version',
  'employee_id',
  'device_id',
  'group_id',
  'key_mode',
  'scope',
  'shared_across_devices',
  'currency',
  'observed_at',
  'used',
  'limit',
  'remaining',
  'expires_at',
  'issued_at',
  'windows',
  'history_locator_v1'
])
const windowFields = new Set(['name', 'limit', 'used', 'remaining', 'resets_at'])
const amount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER
function time(v: unknown) {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(v))
    return
  const value = Date.parse(v)
  if (Number.isFinite(value) && new Date(v.slice(0, 19) + 'Z').toISOString().slice(0, 19) === v.slice(0, 19))
    return value
}

// The employee key is shared. Report only the server's configured counters.
// Neither raw identity nor a derived balance belongs in the renderer.
export function allowance(v: unknown, binding: SessionBinding): Allowance | undefined {
  if (
    !isPlainObject(v) ||
    Object.keys(v).some(k => !fields.has(k)) ||
    v.version !== 2 ||
    v.employee_id !== binding.employeeId ||
    v.device_id !== binding.deviceId ||
    v.group_id !== binding.groupId ||
    v.scope !== 'employee_key' ||
    v.shared_across_devices !== true ||
    v.currency !== 'USD' ||
    (v.key_mode !== 'legacy' && v.key_mode !== 'dedicated') ||
    ('history_locator_v1' in v &&
      (v.key_mode !== 'dedicated' ||
        typeof v.history_locator_v1 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(v.history_locator_v1))) ||
    !amount(v.used) ||
    ('limit' in v && !amount(v.limit)) ||
    ('remaining' in v && !amount(v.remaining)) ||
    !Array.isArray(v.windows) ||
    v.windows.length > 3
  )
    return
  const observedAtMs = time(v.observed_at)
  const issuedAtMs = time(v.issued_at)
  const expiresAtMs = time(v.expires_at)
  if (
    observedAtMs === undefined ||
    ('expires_at' in v && expiresAtMs === undefined) ||
    ('issued_at' in v &&
      (v.key_mode !== 'dedicated' || issuedAtMs === undefined || issuedAtMs > observedAtMs))
  )
    return
  const windows: Allowance['windows'] = []
  for (const w of v.windows) {
    if (
      !isPlainObject(w) ||
      Object.keys(w).some(k => !windowFields.has(k)) ||
      (w.name !== '5h' && w.name !== '1d' && w.name !== '7d') ||
      windows.some(row => row.name === w.name) ||
      !amount(w.used) ||
      !amount(w.limit) ||
      !amount(w.remaining)
    )
      return
    const resetsAtMs = time(w.resets_at)
    if ('resets_at' in w && resetsAtMs === undefined) return
    windows.push({
      name: w.name,
      used: w.used,
      limit: w.limit,
      remaining: w.remaining,
      ...(resetsAtMs !== undefined && { resetsAtMs })
    })
  }
  return {
    keyMode: v.key_mode,
    currency: 'USD',
    observedAtMs,
    used: v.used,
    windows,
    ...(amount(v.limit) && { limit: v.limit }),
    ...(amount(v.remaining) && { remaining: v.remaining }),
    ...(expiresAtMs !== undefined && { expiresAtMs }),
    ...(issuedAtMs !== undefined && { issuedAtMs })
  }
}
