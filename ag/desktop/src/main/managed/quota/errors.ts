// Managed error allowlist: the 19 frozen codes, their lifecycle semantics and
// employee copy (EN/ZH). Server text is never read for meaning and never shown.
//
// Accepted envelopes (wire §Negotiation): managed {code,message}; gateway
// {error:{code,type,message}}; AG's normal {code:<number>,message,reason?} from
// shared middleware. Only an exact allowlisted code string counts. Anything
// else falls back on the HTTP status, and a bare status never triggers a
// destructive lifecycle action (no wipe/revoke from a plain 403).

import { isRecord, type Locale } from './contract.ts'
import { readStrictJson } from './strict-json.ts'

/** Fixture `errors`, verbatim and in fixture order. */
import { MANAGED_ERROR_CODES } from '../proof/wire.ts'
export { MANAGED_ERROR_CODES }
export type ManagedErrorCode = (typeof MANAGED_ERROR_CODES)[number]
export const isManagedErrorCode = (v: unknown): v is ManagedErrorCode =>
  typeof v === 'string' && (MANAGED_ERROR_CODES as readonly string[]).includes(v)

export type IssueAction =
  | 'none'
  | 'retry_later'
  | 'keep_polling'
  | 'restart_pairing'
  | 'refresh_state'
  | 'remove_installation'
  | 'pause_work'
  | 'reapprove'
  | 'enter_pin'
  | 'retry_pin'
  | 'admin_pin_reset'
  | 'retry_with_new_proof'
  | 'renew_session'
  | 'stop_metered_work'
  | 'choose_model'
export type IssueSource = 'managed' | 'gateway' | 'envelope' | 'status'

type Copy = Readonly<{ title: string; body: string }>
export type IssueSemantics = Readonly<{
  /** Canonical service status. The generic masked gateway failure may retain another error status. */
  status: number
  action: IssueAction
  /** The same operation may succeed later without an administrator or user change. */
  retryable: boolean
  /** Gate new metered work until resolved. */
  blocksNewWork: boolean
  /** Drop local employee access/refresh state (installation registration kept). */
  clearsSession: boolean
  /** Drop the managed installation authority; a new owner-approved pairing is required. */
  removesInstallation: boolean
  en: Copy
  zh: Copy
}>

const S = (
  status: number,
  action: IssueAction,
  flags: Readonly<{ retryable?: boolean; blocks?: boolean; clears?: boolean; removes?: boolean }>,
  en: Copy,
  zh: Copy
): IssueSemantics => ({
  status,
  action,
  retryable: flags.retryable ?? false,
  blocksNewWork: flags.blocks ?? false,
  clearsSession: flags.clears ?? false,
  removesInstallation: flags.removes ?? false,
  en,
  zh
})

export const ISSUES: Readonly<Record<ManagedErrorCode, IssueSemantics>> = {
  MANAGED_INVALID_REQUEST: S(
    400,
    'none',
    {},
    {
      title: 'Request not accepted',
      body: 'The service did not accept this request. If this keeps happening, update AG_> or contact your administrator.'
    },
    { title: '请求未被接受', body: '服务未接受此请求。如果反复出现，请更新 AG_> 或联系管理员。' }
  ),
  MANAGED_NOT_AVAILABLE: S(
    503,
    'retry_later',
    { retryable: true, blocks: true },
    {
      title: 'Company access unavailable',
      body: 'Company access is not available right now. Nothing on this computer was changed. Try again later.'
    },
    { title: '企业访问暂不可用', body: '企业访问暂时不可用，这台电脑上的内容未作更改。请稍后再试。' }
  ),
  MANAGED_OWNER_DENIED: S(
    403,
    'none',
    {},
    {
      title: 'Not permitted',
      body: 'Your administrator has not allowed this for your employee profile or this computer.'
    },
    { title: '未获允许', body: '管理员未允许你的员工身份或这台电脑执行此操作。' }
  ),
  MANAGED_PAIRING_PENDING: S(
    202,
    'keep_polling',
    { retryable: true },
    {
      title: 'Waiting for approval',
      body: 'Ask your administrator to approve this computer. Check that the matching code is the same on both screens.'
    },
    { title: '等待批准', body: '请管理员批准这台电脑，并核对两边显示的匹配码是否一致。' }
  ),
  MANAGED_PAIRING_DENIED: S(
    403,
    'restart_pairing',
    {},
    {
      title: 'Request declined',
      body: 'Your administrator declined this request. Ask for a new invitation if this computer should be connected.'
    },
    { title: '请求被拒绝', body: '管理员拒绝了此请求。如需连接这台电脑，请索取新的邀请。' }
  ),
  MANAGED_REQUEST_EXPIRED: S(
    410,
    'restart_pairing',
    {},
    {
      title: 'Request expired',
      body: 'This request expired before it was completed. Start again with a new invitation or request.'
    },
    { title: '请求已过期', body: '此请求在完成前已过期。请使用新的邀请或重新发起请求。' }
  ),
  MANAGED_REQUEST_USED: S(
    409,
    'restart_pairing',
    {},
    {
      title: 'Request already used',
      body: 'This request has already been used. Ask your administrator for a new invitation.'
    },
    { title: '请求已被使用', body: '此请求已被使用。请向管理员索取新的邀请。' }
  ),
  MANAGED_REVISION_CONFLICT: S(
    409,
    'refresh_state',
    { retryable: true },
    {
      title: 'Changed elsewhere',
      body: 'This was changed elsewhere, for example on another of your computers. Refresh and try again.'
    },
    { title: '已在别处更改', body: '此内容已在别处更改（例如你的另一台电脑）。请刷新后再试。' }
  ),
  MANAGED_DEVICE_KEY_UPGRADE_REQUIRED: S(
    409,
    'none',
    {},
    {
      title: 'Pairing needs an update',
      body: 'Update AG Desktop and ask the administrator to check the AG Web version.'
    },
    { title: '配对需要更新', body: '请更新 AG Desktop，并请管理员检查 AG Web 版本。' }
  ),
  MANAGED_DEVICE_REVOKED: S(
    403,
    'remove_installation',
    { blocks: true, clears: true, removes: true },
    {
      title: 'Computer disconnected',
      body: 'Your administrator disconnected this computer. A new invitation is needed to use it again.'
    },
    { title: '这台电脑已断开', body: '管理员已断开这台电脑。需要新的邀请才能再次使用。' }
  ),
  MANAGED_EMPLOYEE_PAUSED: S(
    403,
    'pause_work',
    { blocks: true },
    {
      title: 'Paused by your administrator',
      body: 'New work is paused for your employee profile or this computer. Your work here is kept.'
    },
    { title: '已被管理员暂停', body: '你的员工身份或这台电脑已暂停新任务。这里的内容会保留。' }
  ),
  MANAGED_REAUTHORIZE_REQUIRED: S(
    403,
    'reapprove',
    { blocks: true, clears: true },
    {
      title: 'Approval needed again',
      body: 'Your administrator must approve this computer again before you can continue.'
    },
    { title: '需要重新批准', body: '管理员需要重新批准这台电脑，之后才能继续。' }
  ),
  MANAGED_PIN_REQUIRED: S(
    403,
    'enter_pin',
    { blocks: true },
    { title: 'PIN needed', body: 'Set or enter your 8-digit PIN to continue.' },
    { title: '需要 PIN', body: '请设置或输入你的 8 位 PIN 以继续。' }
  ),
  MANAGED_PIN_INVALID: S(
    401,
    'retry_pin',
    { blocks: true },
    {
      title: 'Incorrect PIN',
      body: 'That PIN did not match. Too many incorrect attempts lock the PIN until your administrator approves a reset.'
    },
    { title: 'PIN 不正确', body: 'PIN 不匹配。错误次数过多会锁定 PIN，需管理员批准重置。' }
  ),
  MANAGED_PIN_LOCKED: S(
    429,
    'admin_pin_reset',
    { blocks: true, clears: true },
    {
      title: 'PIN locked',
      body: 'Too many incorrect attempts. Ask your administrator to approve a PIN reset.'
    },
    { title: 'PIN 已锁定', body: '错误次数过多。请让管理员批准重置 PIN。' }
  ),
  MANAGED_PROOF_INVALID: S(
    401,
    'retry_with_new_proof',
    { retryable: true },
    {
      title: 'Could not verify this computer',
      body: 'This computer could not be verified for that request. Try again; if it keeps failing, contact your administrator.'
    },
    { title: '无法验证这台电脑', body: '此请求未能验证这台电脑。请重试；如仍失败，请联系管理员。' }
  ),
  MANAGED_SESSION_EXPIRED: S(
    401,
    'renew_session',
    { retryable: true, blocks: true },
    {
      title: 'Session expired',
      body: 'Your session on this computer expired. Sign in again with your PIN if asked.'
    },
    { title: '会话已过期', body: '这台电脑上的会话已过期。如有提示，请用 PIN 重新登录。' }
  ),
  MANAGED_LIMIT_REACHED: S(
    429,
    'stop_metered_work',
    { blocks: true },
    {
      title: 'Usage limit reached',
      body: 'A usage limit on your assigned key has been reached. Contact your administrator.'
    },
    { title: '已达到用量上限', body: '分配给你的密钥已达到用量上限，请联系管理员。' }
  ),
  MANAGED_ACCESS_UNAVAILABLE: S(
    503,
    'retry_later',
    { retryable: true },
    {
      title: 'Temporarily unavailable',
      body: 'This is not available right now. Try again later; if it continues, contact your administrator.'
    },
    { title: '暂时不可用', body: '暂时无法使用。请稍后再试；如持续出现，请联系管理员。' }
  ),
  MANAGED_MODEL_UNAVAILABLE: S(
    403,
    'choose_model',
    {},
    {
      title: 'Model unavailable',
      body: 'This model is not available for your group right now. Choose another model from your list.'
    },
    { title: '模型不可用', body: '此模型目前不适用于你的分组。请从列表中选择其他模型。' }
  )
}

/** Semantic result: no server text, no copy, only the allowlisted code and flags. */
export type ManagedIssue = Readonly<{
  code: ManagedErrorCode
  source: IssueSource
  /** True only when the body was exactly the frozen envelope (message equal to code). */
  conforming: boolean
  action: IssueAction
  retryable: boolean
  blocksNewWork: boolean
  clearsSession: boolean
  removesInstallation: boolean
}>

export function issueFor(
  code: ManagedErrorCode,
  source: IssueSource = 'managed',
  conforming = true
): ManagedIssue {
  const s = ISSUES[code]
  return {
    code,
    source,
    conforming,
    action: !conforming && s.clearsSession ? 'refresh_state' : s.action,
    retryable: s.retryable,
    blocksNewWork: s.blocksNewWork,
    clearsSession: conforming && s.clearsSession,
    removesInstallation: conforming && s.removesInstallation
  }
}

/** Without an allowlisted code. 429 from a shared rate limiter is NOT the key limit. */
export function statusFallback(status: number): ManagedErrorCode {
  if (status === 401) return 'MANAGED_SESSION_EXPIRED'
  if (status === 404 || status === 405 || status === 501) return 'MANAGED_NOT_AVAILABLE'
  if ([400, 411, 413, 414, 415, 422, 431].includes(status)) return 'MANAGED_INVALID_REQUEST'
  return 'MANAGED_ACCESS_UNAVAILABLE'
}

export const ERROR_MAX_CHARS = 16 * 1024
const sameKeys = (value: Record<string, unknown>, keys: readonly string[]) => {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every(k => own.includes(k))
}

// The public error catalogue is also the status oracle. Gateway masking can retain
// the upstream failure status, but it never confers any lifecycle authority.
function supported(status: number, code: ManagedErrorCode): boolean {
  return (
    status === ISSUES[code].status ||
    (code === 'MANAGED_ACCESS_UNAVAILABLE' && Number.isInteger(status) && status >= 400 && status <= 599)
  )
}

/** Accept only one typed code in a single decoded object. Neither a string containing
 * JSON nor a middleware reason is an authenticated instruction to erase a device. */
export function wireIssue(status: number, value: unknown): ManagedIssue | null {
  if (!isRecord(value) || Object.hasOwn(value, 'reason')) return null
  // The transport also checks the original text, before parsing. Protect callers
  // that supply a decoded object to the same classifier.
  try {
    if (JSON.stringify(value).length > ERROR_MAX_CHARS) return null
  } catch {
    return null
  }
  const flat = Object.hasOwn(value, 'code')
  const nested = Object.hasOwn(value, 'error')
  if (flat === nested) return null
  const body = flat ? value : value.error
  if (
    !isRecord(body) ||
    !Object.hasOwn(body, 'code') ||
    !Object.hasOwn(body, 'message') ||
    typeof body.message !== 'string' ||
    !isManagedErrorCode(body.code) ||
    !supported(status, body.code)
  )
    return null
  if (flat) {
    return issueFor(body.code, 'managed', sameKeys(body, ['code', 'message']) && body.message === body.code)
  }
  if (
    !Object.hasOwn(body, 'type') ||
    typeof body.type !== 'string' ||
    !body.type.trim() ||
    Object.hasOwn(body, 'reason') ||
    Object.hasOwn(body, 'error')
  )
    return null
  return issueFor(
    body.code,
    'gateway',
    sameKeys(value, ['error']) &&
      sameKeys(body, ['code', 'type', 'message']) &&
      body.message === body.code &&
      (body.type === 'permission_error' || body.type === 'managed_error')
  )
}

/** Presentation only. Raw text is parsed once. The middleware reason and status
 * fallback are display hints and must never drive controller transitions. */
export function managedIssue(status: number, body: unknown): ManagedIssue {
  let value: unknown = body
  if (typeof body === 'string') {
    const read = readStrictJson(body, ERROR_MAX_CHARS, 8)
    value = read.ok ? read.value : undefined
  }
  const issue = wireIssue(status, value)
  if (issue) return issue
  if (isRecord(value)) {
    if (Object.hasOwn(value, 'code') && Object.hasOwn(value, 'error'))
      return issueFor('MANAGED_ACCESS_UNAVAILABLE', 'managed', false)
    if (
      typeof value.code === 'number' &&
      value.code === status &&
      typeof value.message === 'string' &&
      isManagedErrorCode(value.reason) &&
      supported(status, value.reason)
    ) {
      return issueFor(value.reason, 'envelope', false)
    }
  }
  return issueFor(statusFallback(status), 'status', false)
}

export type IssueView = Readonly<{
  code: ManagedErrorCode
  title: string
  body: string
  action: IssueAction
  retryable: boolean
}>

export function issueView(issue: ManagedIssue, locale: Locale): IssueView {
  const copy = ISSUES[issue.code][locale]
  return {
    code: issue.code,
    title: copy.title,
    body: copy.body,
    action: issue.action,
    retryable: issue.retryable
  }
}
