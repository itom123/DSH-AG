// Employee-key quota (GET …/device/quota): strict parser and employee-safe view.
//
// One assigned key is shared by all of this employee's devices. The parser
// accepts exactly the frozen 10-field shape, bound to the current employee, and
// never falls back to any other usage source. Unknown or failed quota is
// "unavailable", never a fabricated zero or unlimited allowance.

import {
  amount,
  decodeBody,
  exactKeys,
  findForbidden,
  isEmployeeId,
  isRecord,
  parseTimestamp,
  reject,
  sameBinding,
  staleGuard,
  type BindingContext,
  type Locale,
  type ManagedBinding,
  type Parsed,
  type Rejected
} from './contract.ts'

export const QUOTA_FIELDS = [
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
export const QUOTA_WINDOW_FIELDS = ['name', 'used', 'limit', 'remaining'] as const
export const QUOTA_MAX_CHARS = 16 * 1024
export const QUOTA_MAX_WINDOWS = 8
/** Default freshness for display, aligned with capabilities.presence_stale_seconds. */
export const QUOTA_FRESH_MS = 180_000

const KNOWN = new Set<string>([...QUOTA_FIELDS, ...QUOTA_WINDOW_FIELDS])
// C emits 5h, 1d and 7d. The name is parsed, never displayed verbatim.
const WINDOW_NAME = /^([1-9][0-9]{0,2})([hd])$/

export type QuotaKind = 'limited' | 'window_only' | 'unlimited'
export type QuotaWindow = Readonly<{
  name: string
  span: number
  unit: 'hour' | 'day'
  used: number
  limit: number
  remaining: number
}>
type QuotaBase = Readonly<{
  /** The session this observation was requested for and validated against. */
  binding: ManagedBinding
  employeeId: string
  used: number
  windows: readonly QuotaWindow[]
  currency: 'USD'
  observedAt: string
  observedAtMs: number
}>
export type ManagedQuota =
  | (QuotaBase & Readonly<{ kind: 'limited'; limit: number; remaining: number }>)
  | (QuotaBase & Readonly<{ kind: 'window_only' | 'unlimited'; limit: null; remaining: null }>)

const failed = (v: unknown): v is Rejected => typeof v === 'object' && v !== null && !Array.isArray(v)

function money(value: unknown, at: string, field: string, positive: boolean): number | Rejected {
  if (typeof value !== 'number') return reject('invalid_type', at, field)
  const v = amount(value)
  return v === undefined || (positive && v === 0) ? reject('invalid_value', at, field) : v
}

/** remaining must equal max(0, limit - used) up to float rounding (C computes exactly that). */
function consistent(used: number, limit: number, remaining: number): boolean {
  const tolerance = Math.max(1e-6, 1e-9 * Math.max(limit, used))
  return remaining <= limit && Math.abs(Math.max(0, limit - used) - remaining) <= tolerance
}

function parseWindows(value: unknown): Parsed<readonly QuotaWindow[]> {
  if (!Array.isArray(value)) return reject('invalid_type', '$.windows', 'windows')
  if (value.length > QUOTA_MAX_WINDOWS) return reject('invalid_value', '$.windows', 'windows')
  const windows: QuotaWindow[] = []
  const names = new Set<string>()
  for (let i = 0; i < value.length; i++) {
    const at = `$.windows[${i}]`
    const w: unknown = value[i]
    if (!isRecord(w)) return reject('not_object', at, 'windows')
    const shape = exactKeys(w, QUOTA_WINDOW_FIELDS, at)
    if (shape) return shape
    const name = w.name
    if (typeof name !== 'string') return reject('invalid_type', `${at}.name`, 'name')
    const match = WINDOW_NAME.exec(name)
    if (!match) return reject('invalid_value', `${at}.name`, 'name')
    if (names.has(name)) return reject('inconsistent', `${at}.name`, 'name')
    names.add(name)
    const used = money(w.used, `${at}.used`, 'used', false)
    if (failed(used)) return used
    const limit = money(w.limit, `${at}.limit`, 'limit', true)
    if (failed(limit)) return limit
    const remaining = money(w.remaining, `${at}.remaining`, 'remaining', false)
    if (failed(remaining)) return remaining
    if (!consistent(used, limit, remaining)) return reject('inconsistent', `${at}.remaining`, 'remaining')
    windows.push({
      name,
      span: Number(match[1]),
      unit: match[2] === 'h' ? 'hour' : 'day',
      used,
      limit,
      remaining
    })
  }
  return { ok: true, value: windows }
}

/**
 * Parse a quota response (raw text or parsed JSON) for the session that asked.
 * Order: binding guard → strict JSON → forbidden fields anywhere → exact keys →
 * identity binding → values → windows → consistency.
 */
export function parseQuota(input: unknown, context: BindingContext): Parsed<ManagedQuota> {
  const stale = staleGuard(context)
  if (stale) return stale
  const decoded = decodeBody(input, QUOTA_MAX_CHARS)
  if (!decoded.ok) return decoded
  const body = decoded.value
  if (!isRecord(body)) return reject('not_object')
  const forbidden = findForbidden(body, KNOWN)
  if (forbidden) return forbidden
  const shape = exactKeys(body, QUOTA_FIELDS, '$')
  if (shape) return shape

  const employeeId = body.employee_id
  if (typeof employeeId !== 'string') return reject('invalid_type', '$.employee_id', 'employee_id')
  if (!isEmployeeId(employeeId)) return reject('invalid_value', '$.employee_id', 'employee_id')
  if (employeeId !== context.requestedFor.employeeId)
    return reject('binding_mismatch', '$.employee_id', 'employee_id')
  if (body.scope !== 'employee_key')
    return reject(typeof body.scope === 'string' ? 'invalid_value' : 'invalid_type', '$.scope', 'scope')
  if (body.shared_across_devices !== true)
    return reject(
      typeof body.shared_across_devices === 'boolean' ? 'invalid_value' : 'invalid_type',
      '$.shared_across_devices',
      'shared_across_devices'
    )
  const unlimited = body.unlimited
  if (typeof unlimited !== 'boolean') return reject('invalid_type', '$.unlimited', 'unlimited')
  const used = money(body.used, '$.used', 'used', false)
  if (failed(used)) return used
  const limit = body.limit === null ? null : money(body.limit, '$.limit', 'limit', true)
  if (failed(limit)) return limit
  const remaining = body.remaining === null ? null : money(body.remaining, '$.remaining', 'remaining', false)
  if (failed(remaining)) return remaining
  if (body.currency !== 'USD')
    return reject(
      typeof body.currency === 'string' ? 'invalid_value' : 'invalid_type',
      '$.currency',
      'currency'
    )
  const observedAt = body.observed_at
  if (typeof observedAt !== 'string') return reject('invalid_type', '$.observed_at', 'observed_at')
  const observedAtMs = parseTimestamp(observedAt)
  if (observedAtMs === undefined) return reject('invalid_value', '$.observed_at', 'observed_at')
  const windows = parseWindows(body.windows)
  if (!windows.ok) return windows

  // A total limit and its remaining figure come together, and must agree.
  if (limit === null ? remaining !== null : remaining === null)
    return reject('inconsistent', '$.remaining', 'remaining')
  if (limit !== null && remaining !== null && !consistent(used, limit, remaining))
    return reject('inconsistent', '$.remaining', 'remaining')
  // Unlimited only when no key quota/window limit applies; limited needs something to show.
  if (unlimited && (limit !== null || windows.value.length > 0))
    return reject('inconsistent', '$.unlimited', 'unlimited')
  if (!unlimited && limit === null && windows.value.length === 0)
    return reject('inconsistent', '$.unlimited', 'unlimited')

  const base: QuotaBase = {
    binding: context.requestedFor,
    employeeId,
    used,
    windows: windows.value,
    currency: 'USD',
    observedAt,
    observedAtMs
  }
  if (limit !== null && remaining !== null)
    return { ok: true, value: { ...base, kind: 'limited', limit, remaining } }
  return {
    ok: true,
    value: { ...base, kind: unlimited ? 'unlimited' : 'window_only', limit: null, remaining: null }
  }
}

/**
 * Keep ONE observation of the shared key: the newer one for the same session.
 * Copies are never added together; one from another session is replaced.
 */
export function newerQuota(current: ManagedQuota | null | undefined, incoming: ManagedQuota): ManagedQuota {
  if (!current || !sameBinding(current.binding, incoming.binding)) return incoming
  return incoming.observedAtMs >= current.observedAtMs ? incoming : current
}

// ---------------------------------------------------------------------------
// Employee-safe plain projection. Only JSON-safe primitives; every number in it
// is one of the server's own figures for this employee's key.

export type Amount = Readonly<{ value: number; text: string }>
export type QuotaWindowView = Readonly<{
  name: string
  label: string
  used: Amount
  limit: Amount
  remaining: Amount
  atLimit: boolean
  summary: string
}>
export type QuotaView =
  | Readonly<{ state: 'unavailable'; title: string; summary: string; note: string }>
  | Readonly<{
      state: QuotaKind
      title: string
      summary: string
      note: string
      notice: string
      stale: boolean
      atLimit: boolean
      observedAt: string
      used: Amount
      limit: Amount | null
      remaining: Amount | null
      windows: readonly QuotaWindowView[]
    }>
export type QuotaViewOptions = Readonly<{
  locale: Locale
  /** The session on screen now. A quota bound to any other session renders as unavailable. */
  current: ManagedBinding | null | undefined
  /** Local clock now, ms. */
  now: number
  /** Local time the response was received, ms. Omitted means freshness is unknown (stale). */
  fetchedAt?: number
  maxAgeMs?: number
  /** Inject locale/timezone formatting; the default is "YYYY-MM-DD HH:mm UTC". */
  formatTime?: (ms: number) => string
}>

const QUOTA_COPY = {
  en: {
    title: 'Assigned key · shared across your devices',
    unavailable: 'Quota unavailable',
    unavailableNote: 'Quota information is unavailable right now. Try again later.',
    unlimited: (used: string) => `No limit set on your assigned key · ${used} used`,
    limited: (used: string, limit: string, left: string) => `${used} of ${limit} used · ${left} left`,
    windowOnly: (used: string) => `No total limit · ${used} used`,
    windowLabel: (span: number, unit: 'hour' | 'day') => `${span}-${unit} window`,
    window: (label: string, used: string, limit: string, left: string) =>
      `${label}: ${used} of ${limit} used · ${left} left`,
    atLimit: 'A usage limit on your assigned key has been reached. Contact your administrator.',
    asOf: (time: string) => `As of ${time}`,
    stale: (time: string) => `Not refreshed since ${time}`
  },
  zh: {
    title: '分配的密钥 · 各设备共享',
    unavailable: '额度暂不可用',
    unavailableNote: '暂时无法获取额度信息，请稍后再试。',
    unlimited: (used: string) => `分配的密钥未设额度上限 · 已用 ${used}`,
    limited: (used: string, limit: string, left: string) => `已用 ${used} / ${limit} · 剩余 ${left}`,
    windowOnly: (used: string) => `无总额度上限 · 已用 ${used}`,
    windowLabel: (span: number, unit: 'hour' | 'day') => `${span} ${unit === 'hour' ? '小时' : '天'}窗口`,
    window: (label: string, used: string, limit: string, left: string) =>
      `${label}：已用 ${used} / ${limit} · 剩余 ${left}`,
    atLimit: '分配给你的密钥已达到用量上限，请联系管理员。',
    asOf: (time: string) => `截至 ${time}`,
    stale: (time: string) => `自 ${time} 起未刷新`
  }
} as const

/** USD with two decimals and grouping; a positive amount below one cent shows "<$0.01". */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value > 0 && value < 0.01) return '<$0.01'
  const [whole = '0', cents = '00'] = value.toFixed(2).split('.')
  return '$' + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + cents
}

export function utcMinute(ms: number): string {
  const iso = new Date(ms).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

export function quotaView(quota: ManagedQuota | null | undefined, options: QuotaViewOptions): QuotaView {
  const copy = QUOTA_COPY[options.locale]
  if (!quota || !sameBinding(quota.binding, options.current))
    return { state: 'unavailable', title: copy.title, summary: copy.unavailable, note: copy.unavailableNote }
  const time = (options.formatTime ?? utcMinute)(quota.observedAtMs)
  const age = options.fetchedAt === undefined ? Number.NaN : options.now - options.fetchedAt
  const stale = !(age >= 0 && age <= (options.maxAgeMs ?? QUOTA_FRESH_MS))
  const figure = (value: number): Amount => ({ value, text: formatUsd(value) })
  const windows = quota.windows.map((w): QuotaWindowView => {
    const label = copy.windowLabel(w.span, w.unit)
    return {
      name: w.name,
      label,
      used: figure(w.used),
      limit: figure(w.limit),
      remaining: figure(w.remaining),
      atLimit: w.remaining === 0,
      summary: copy.window(label, formatUsd(w.used), formatUsd(w.limit), formatUsd(w.remaining))
    }
  })
  const used = formatUsd(quota.used)
  const summary =
    quota.kind === 'limited'
      ? copy.limited(used, formatUsd(quota.limit), formatUsd(quota.remaining))
      : quota.kind === 'unlimited'
        ? copy.unlimited(used)
        : copy.windowOnly(used)
  const atLimit = (quota.kind === 'limited' && quota.remaining === 0) || windows.some(w => w.atLimit)
  return {
    state: quota.kind,
    title: copy.title,
    summary,
    note: stale ? copy.stale(time) : copy.asOf(time),
    notice: atLimit ? copy.atLimit : '',
    stale,
    atLimit,
    observedAt: new Date(quota.observedAtMs).toISOString(),
    used: figure(quota.used),
    limit: quota.kind === 'limited' ? figure(quota.limit) : null,
    remaining: quota.kind === 'limited' ? figure(quota.remaining) : null,
    windows
  }
}
