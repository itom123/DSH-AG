import { errorLabel, translate, type Label, type Locale } from './copy.ts'

// Structural subsets of time-combined/status.ts and the already parsed readQuota result.
// Deliberately no dependency on a main-process module, transport or personal user object.
export type Phase =
  | 'starting'
  | 'unavailable'
  | 'unpaired'
  | 'pairing'
  | 'pin_setup'
  | 'signed_out'
  | 'locked'
  | 'reset_pending'
  | 'reset_approved'
  | 'offline'
  | 'paused'
  | 'active'
  | 'revoked'
  | 'reauthorize_required'
  | 'disconnect_pending'

export interface DeviceStatus {
  phase: Phase
  employee: { id: string; name: string } | null
  device: { id: string; alias: string } | null
  group: { id: number } | null
  pinSet: boolean
  pinLocked: boolean
  request: {
    kind: 'pairing' | 'pin_reset'
    matchingCode: string
    expiresAt: string
    approved: boolean
  } | null
  retirement: { kind: 'lock' | 'signout' | 'disconnect' } | null
  revocation: 'none' | 'pending' | 'confirmed' | 'unconfirmed'
  lastError: string | null
}

export type Entry = 'startPairing' | 'setInitialPin' | 'signIn' | 'setResetPin'
export type Action =
  | 'cancelPairing'
  | 'cancelSignIn'
  | 'requestPinReset'
  | 'cancelPinReset'
  | 'lock'
  | 'signOut'
  | 'disconnect'
  | 'flushRetirement'
  | 'refreshQuota'
export type SubmitSecret = (operation: Entry, value: string) => void | Promise<void>

interface Binding {
  employeeId: string
  deviceId: string
  groupId: number
  epoch: number
}
type Figures = { used: number; limit: number; remaining: number }
export interface QuotaSnapshot {
  current: Binding | null
  fetchedAt: number
  value: {
    kind: 'limited' | 'window_only' | 'unlimited'
    binding: Binding
    employeeId: string
    currency: 'USD'
    used: number
    limit: number | null
    remaining: number | null
    windows: readonly (Figures & { span: number; unit: 'hour' | 'day' })[]
  }
}

const amount = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1e12
const usd = (n: number) =>
  n > 0 && n < 0.01 ? '<$0.01' : '$' + n.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',')

export type DeviceAllowance = NonNullable<import('../../managed-desktop.ts').EmployeeView['allowance']>

// Only the authenticated device snapshot can supply these counters. They
// are time-stamped observations, never an authorization or a computed balance.
function allowanceRows(value: DeviceAllowance, now: number, locale: Locale) {
  const t = translate(locale)
  const rows: { label: string; value: string }[] = []
  const age = now - value.observedAtMs
  if (!(age >= -30000 && age < 180000) || value.currency !== 'USD') return { rows, message: t('quotaOld') }
  const local = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-GB', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short'
  })
  const date = (label: string, at?: number) => {
    if (at !== undefined && Number.isFinite(new Date(at).getTime()))
      rows.push({ label, value: local.format(at) })
  }
  rows.push({ label: t('used'), value: usd(value.used) })
  if (value.limit !== undefined) rows.push({ label: t('assignedLimit'), value: usd(value.limit) })
  if (value.remaining !== undefined) rows.push({ label: t('left'), value: usd(value.remaining) })
  date(t('expires'), value.expiresAtMs)
  for (const w of value.windows) {
    const span = t(w.name)
    rows.push({
      label: span,
      value: usd(w.used) + ' / ' + usd(w.limit) + ' · ' + t('left') + ' ' + usd(w.remaining)
    })
    date(span + ' · ' + t('resets'), w.resetsAtMs)
  }
  date(t('observed'), value.observedAtMs)
  const review =
    value.keyMode === 'dedicated' &&
    value.issuedAtMs !== undefined &&
    value.observedAtMs - value.issuedAtMs > 30 * 86400000
  return { rows, message: review ? t('reviewKey') : '' }
}

function quotaRows(s: DeviceStatus, q: QuotaSnapshot | null | undefined, now: number, locale: Locale) {
  const t = translate(locale)
  const rows: { label: string; value: string }[] = []
  const missing = (message: Label = 'quotaUnknown') => ({ rows: [], message: t(message) })
  const c = q?.current
  const v = q?.value
  const b = v?.binding
  if (
    !c ||
    !v ||
    !b ||
    c.employeeId !== s.employee?.id ||
    c.deviceId !== s.device?.id ||
    c.groupId !== s.group?.id ||
    !Number.isSafeInteger(c.epoch) ||
    c.epoch < 0 ||
    b.epoch !== c.epoch ||
    b.employeeId !== c.employeeId ||
    b.deviceId !== c.deviceId ||
    b.groupId !== c.groupId ||
    v.employeeId !== c.employeeId ||
    v.currency !== 'USD' ||
    !amount(v.used) ||
    !Array.isArray(v.windows) ||
    v.windows.length > 8
  )
    return missing()
  const age = now - q.fetchedAt
  if (!Number.isFinite(q.fetchedAt) || !(age >= 0 && age <= 180_000)) return missing('quotaOld')

  let reached = false
  function add(
    label: string,
    { used, limit, remaining }: { used: number; limit: number | null; remaining: number | null }
  ) {
    if (
      !amount(used) ||
      !amount(limit) ||
      !limit ||
      !amount(remaining) ||
      remaining > limit ||
      Math.abs(Math.max(0, limit - used) - remaining) > Math.max(1e-6, 1e-9 * Math.max(limit, used))
    )
      return false
    reached ||= remaining === 0
    rows.push({ label, value: `${usd(used)} / ${usd(limit)} · ${t('left')} ${usd(remaining)}` })
    return true
  }
  if (v.kind === 'limited') {
    if (!add(t('used'), v)) return missing()
  } else {
    if (
      v.limit !== null ||
      v.remaining !== null ||
      !(
        (v.kind === 'unlimited' && v.windows.length === 0) ||
        (v.kind === 'window_only' && v.windows.length > 0)
      )
    )
      return missing()
    rows.push({
      label: t('used'),
      value: usd(v.used) + ' · ' + t(v.kind === 'unlimited' ? 'unlimited' : 'windowOnly')
    })
  }
  const seen = new Set<string>()
  for (const w of v.windows) {
    if (
      !w ||
      !Number.isInteger(w.span) ||
      w.span < 1 ||
      w.span > 999 ||
      (w.unit !== 'hour' && w.unit !== 'day')
    )
      return missing()
    const unit = w.unit === 'hour' ? (locale === 'zh' ? '小时' : 'h') : locale === 'zh' ? '天' : 'd'
    const label = w.span + unit
    if (seen.has(label) || !add(label, w)) return missing()
    seen.add(label)
  }
  return { rows, message: reached ? t('limit') : '' }
}

// Treat arbitrary service text, machine addresses and opaque identifiers as unsuitable labels.
function display(value: string | undefined, max: number) {
  if (
    !value ||
    typeof value !== 'string' ||
    value.length > max * 2 ||
    [...value].length > max ||
    !/^[\p{L}\p{M}\p{N} ’'·-]+$/u.test(value) ||
    /[a-z0-9-]{32}|\d{8}/i.test(value)
  )
    return ''
  return value.trim()
}

function ticket(s: DeviceStatus, now: number) {
  const r = s.request
  if (
    !r ||
    r.kind !== (s.phase === 'pairing' ? 'pairing' : 'pin_reset') ||
    typeof r.matchingCode !== 'string' ||
    !/^[A-Za-z0-9_-]{4,20}$/.test(r.matchingCode) ||
    typeof r.expiresAt !== 'string' ||
    typeof r.approved !== 'boolean' ||
    (r.kind === 'pin_reset' && r.approved !== (s.phase === 'reset_approved'))
  )
    return null
  const seconds = Math.ceil((Date.parse(r.expiresAt) - now) / 1000)
  if (!Number.isFinite(seconds) || !Number.isFinite(now) || seconds > 300) return null
  if (seconds <= 0) return { expired: true, code: '', remaining: '' }
  return {
    expired: false,
    code: r.matchingCode,
    remaining: Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  }
}

type Step = Phase | 'pinLocked' | 'retiring' | 'securing'

function installed(s: DeviceStatus) {
  return !!s.employee?.id && !!s.device?.id && Number.isSafeInteger(s.group?.id) && (s.group?.id ?? 0) > 0
}

function stepFor(s: DeviceStatus): Step {
  if (s.phase === 'unavailable' && s.lastError === 'STORAGE_UNAVAILABLE') return 'unavailable'
  if (s.retirement?.kind === 'disconnect' || s.revocation === 'pending' || s.phase === 'disconnect_pending')
    return 'disconnect_pending'
  const empty = s.employee === null && s.device === null && s.group === null
  if (s.phase === 'starting') return s.phase
  if (s.retirement)
    return installed(s) ? (s.retirement.kind === 'lock' ? 'securing' : 'retiring') : 'unavailable'
  if (s.phase === 'unavailable') return s.phase
  if (s.phase === 'pairing') return empty ? 'pairing' : 'unavailable'
  if (s.phase === 'revoked' || s.phase === 'reauthorize_required' || s.phase === 'unpaired')
    return empty && !s.request ? s.phase : 'unavailable'
  if (!installed(s) || s.revocation !== 'none') return 'unavailable'
  if (s.lastError === 'MANAGED_DEVICE_REVOKED' || s.lastError === 'MANAGED_REAUTHORIZE_REQUIRED')
    return 'unavailable'
  if (s.phase === 'active' && s.lastError === 'MANAGED_EMPLOYEE_PAUSED') return 'paused'
  if (
    s.phase === 'active' &&
    (s.lastError === 'MANAGED_PIN_LOCKED' ||
      s.lastError === 'MANAGED_SESSION_EXPIRED' ||
      s.lastError === 'MANAGED_NOT_AVAILABLE')
  )
    return 'unavailable'
  if (s.phase === 'reset_pending' || s.phase === 'reset_approved') return s.pinSet ? s.phase : 'unavailable'
  if (s.request) return 'unavailable'
  switch (s.phase) {
    case 'paused':
    case 'offline':
      return s.phase
    case 'pin_setup':
      return s.pinSet === false && s.pinLocked === false ? 'pin_setup' : 'unavailable'
    case 'locked':
    case 'signed_out':
      return s.pinSet !== true || typeof s.pinLocked !== 'boolean'
        ? 'unavailable'
        : s.pinLocked || s.lastError === 'MANAGED_PIN_LOCKED'
          ? 'pinLocked'
          : s.phase
    case 'active':
      return s.pinSet === true && s.pinLocked === false ? 'active' : 'unavailable'
    default:
      return 'unavailable'
  }
}

const hints: Partial<Record<Step, Label>> = {
  unavailable: 'retryLater',
  unpaired: 'inviteHint',
  revoked: 'rePair',
  reauthorize_required: 'rePair',
  pin_setup: 'setHint',
  pinLocked: 'resetHint',
  offline: 'reconnect',
  paused: 'contact',
  disconnect_pending: 'awaiting',
  securing: 'pending',
  retiring: 'pending'
}

/** now is a ticking estimate of server time in ms, never permission to enter or resume a session. */
export function deviceView(
  s: DeviceStatus,
  locale: Locale,
  now: number,
  quota?: QuotaSnapshot | null,
  allowance?: DeviceAllowance
) {
  const t = translate(locale)
  const step = stepFor(s)
  const pairing = step === 'pairing'
  const reset = step === 'reset_pending' || step === 'reset_approved'
  const request = pairing || reset ? ticket(s, now) : null
  const signIn = step === 'signed_out' || step === 'locked'
  const pair = step === 'unpaired' || step === 'revoked' || step === 'reauthorize_required'
  const active = step === 'active'
  let hint = hints[step]
  if (pairing || reset) {
    if (!request) hint = 'checking'
    else if (request.expired) hint = 'restart'
    else if (step === 'reset_approved') hint = 'setHint'
    else hint = pairing && s.request?.approved ? 'completing' : 'compare'
  }
  let entry: Entry | null = null
  if (pair) entry = 'startPairing'
  if (signIn) entry = 'signIn'
  if (step === 'pin_setup') entry = 'setInitialPin'
  if (step === 'reset_approved' && request && !request.expired) entry = 'setResetPin'
  const error = errorLabel(s.lastError)
  const title = request?.expired ? 'expired' : step
  // Service availability never grants access. A valid local installation
  // can still discard authority without waiting for a successful refresh.
  const outage =
    step === 'unavailable' &&
    s.phase === 'unavailable' &&
    installed(s) &&
    s.revocation === 'none' &&
    !s.retirement &&
    !s.request &&
    s.lastError !== 'STORAGE_UNAVAILABLE' &&
    s.lastError !== 'MANAGED_DEVICE_REVOKED' &&
    s.lastError !== 'MANAGED_REAUTHORIZE_REQUIRED'
  const canEnd = active || step === 'paused' || step === 'offline' || (outage && s.pinSet && !s.pinLocked)
  const note =
    pair && s.revocation === 'unconfirmed'
      ? 'unconfirmed'
      : pair && s.revocation === 'confirmed'
        ? 'confirmed'
        : null
  return {
    step,
    entry,
    request,
    title: t(title),
    hint: hint ? t(hint) : '',
    note: note ? t(note) : '',
    error: error && error !== title && error !== hint && step !== 'disconnect_pending' ? t(error) : '',
    cancel: pairing ? ('cancelPairing' as const) : reset ? ('cancelPinReset' as const) : null,
    canReset: signIn || step === 'pinLocked',
    canEnd,
    canDisconnect:
      canEnd ||
      outage ||
      signIn ||
      step === 'pinLocked' ||
      step === 'pin_setup' ||
      step === 'securing' ||
      step === 'retiring',
    retry: step === 'disconnect_pending' || step === 'securing' || step === 'retiring',
    identity: active
      ? [display(s.employee?.name, 200), display(s.device?.alias, 80)].filter(Boolean).join(' · ')
      : '',
    quota: active
      ? allowance
        ? allowanceRows(allowance, now, locale)
        : quotaRows(s, quota, now, locale)
      : null
  }
}
