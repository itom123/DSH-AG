import { language, tr } from '../i18n.ts'
import { createHash, randomBytes } from 'node:crypto'
import { validRemark, type Installation } from './installation.ts'
import { catalogRows, imageModels, models, routeModel } from './catalog.ts'
import {
  acceptsImage, activeRoute, bindSubmission, catalogClaims, contradicts, projectChat, selectRoutes, type Claims, type Routes
} from './route-contract.ts'
import { readStrictJson } from './managed/stream/strict-json.ts'
import {
  Problem,
  issue,
  type Account,
  type Model,
  type ModelPricing,
  type Usage,
  type Wallet,
  type Issue
} from '../shared.ts'
export { imageModels, models }

type Json = Record<string, unknown>
type LinkedWallet = Wallet & { access: string }
export type Session = {
  deviceId?: string
  managed?: boolean
  owner: string
  account: Account
  access: string
  refresh: string
  renewAt: number
  wallets?: LinkedWallet[]
  imageGroupIds?: number[]
}

// Tokens stay in the main process. Give the renderer only identity and ledger labels.
export function allowedWallets(s: Session): Wallet[] {
  return [s.account, ...(s.wallets ?? [])].map(({ groupId, group, platform, keyId }) => ({
    groupId,
    group,
    platform,
    keyId
  }))
}
export function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}
const numeric = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const id = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
const label = (s: unknown) =>
  typeof s === 'string'
    ? s
        .replace(/[\x00-\x1F\u202A-\u202E\u2066-\u2069]/g, '')
        .trim()
        .slice(0, 150)
    : ''
export const nonce = () => randomBytes(32).toString('base64url')
// Access, wallet and refresh tokens of one grant share its identifier.
export const grantOf = (token: string) => token.split('.')[1] ?? ''
export const prefix = '/api/v1/desktop/'
type RefusalSource = 'request' | 'completion'

// A 403 can deny access to a balance or quota. Require a budget code, or
// one of AG's known billing responses, before overriding the terminal AUTH.
const quotaCodes = new Set([
  'INSUFFICIENT_BALANCE',
  'INSUFFICIENT_QUOTA',
  'INSUFFICIENT_CREDIT',
  'INSUFFICIENT_CREDITS',
  'QUOTA_EXCEEDED',
  'QUOTA_EXHAUSTED',
  'API_KEY_QUOTA_EXHAUSTED',
  'USER_PLATFORM_DAILY_QUOTA_EXHAUSTED',
  'USER_PLATFORM_WEEKLY_QUOTA_EXHAUSTED',
  'USER_PLATFORM_MONTHLY_QUOTA_EXHAUSTED',
  'SUBSCRIPTION_LIMIT_EXCEEDED',
  'SUBSCRIPTION_EXPIRED'
])
function completionQuota403(data: Json, err: Json) {
  // Prefer the gateway's code over a nested provider type.
  const code = typeof data.code === 'string' ? data.code : (data.reason ?? err.code ?? err.type)
  if (typeof code === 'string' && /^[a-z_]+$/i.test(code) && quotaCodes.has(code.toUpperCase())) return true
  // Preserve the middleware's expiry mapping, including subErr.Error().
  // SUBSCRIPTION_INVALID alone can also mean a suspended subscription.
  if (data.code === 'SUBSCRIPTION_INVALID')
    return (
      data.message === 'subscription has expired' ||
      data.message ===
        'error: code=403 reason="SUBSCRIPTION_EXPIRED" message="subscription has expired" metadata=map[]'
    )
  // The gateway's second billing check sends an uncoded, two-field error.
  return (
    err.type === 'billing_error' &&
    Object.keys(data).length === 1 &&
    Object.keys(err).length === 2 &&
    (err.message === 'insufficient balance' ||
      err.message === 'subscription is invalid or expired' ||
      err.message === 'daily usage limit exceeded' ||
      err.message === 'weekly usage limit exceeded' ||
      err.message === 'monthly usage limit exceeded')
  )
}

// Only an unambiguous pre-stream model-window refusal may reach DSH's
// context recovery hook. A body-size limit, prose or a token cap alone
// does not establish that reducing the conversation can help.
const contextStatus = (status: number) => status === 400 || status === 413 || status === 422
function contextRefusal(data: Json, err: Json) {
  if (Object.keys(data).length !== 1 || !Object.hasOwn(data, 'error') ||
      Object.keys(err).some(k => !['code', 'type', 'param', 'message'].includes(k)) ||
      (err.message !== undefined && typeof err.message !== 'string') ||
      (err.param != null && !['messages', 'prompt', 'input'].some(k => k === err.param))) return false
  const context = (value: unknown) => typeof value === 'string' &&
    /^(?:context_length_exceeded|context_window_exceeded)$/i.test(value)
  return (context(err.code) && (err.type == null || err.type === 'invalid_request_error' || context(err.type))) ||
    (err.code == null && context(err.type))
}

export function errorFor(status: number, data: Json, source: RefusalSource = 'request'): Issue {
  const err = object(data.error)
  const fields = [data.code, data.reason, data.message, err.code, err.type, err.message]
  const code = fields.filter(s => typeof s === 'string').join(' ')
  if (/DESKTOP_APPROVAL_REQUIRED/i.test(code)) return 'deviceApproval'
  if (/DESKTOP_KEY_LOCKED/i.test(code)) return 'keyPaused'
  if (/DESKTOP_DEVICE_CONFLICT/i.test(code)) return 'deviceConflict'
  if (/DESKTOP_DEVICE_LIMIT/i.test(code)) return 'deviceLimit'
  if (/DESKTOP_GROUP_DENIED/i.test(code)) return 'noGroup'
  if (status === 401 || /API_KEY_(DISABLED|EXPIRED)|DESKTOP_EXPIRED/.test(code)) return 'expired'
  if (source === 'completion' && status === 403)
    return completionQuota403(data, err) ? 'quota' : 'modelForbidden'
  if (
    status === 402 ||
    /insufficient|quota|balance|credit|额度|余额|subscription.*(limit|expired)/i.test(code)
  )
    return 'quota'
  // Usage caps that no short wait clears: an API key's 5-hour, daily or 7-day
  // spending window (gateway billing check, message only) and a subscription's
  // daily, weekly or monthly limit (API key middleware, USAGE_LIMIT_EXCEEDED).
  if (
    status === 429 &&
    /API_KEY_RATE_(?:5H|1D|7D)_EXCEEDED|USAGE_LIMIT_EXCEEDED|(?:DAILY|WEEKLY|MONTHLY)_LIMIT_EXCEEDED|限额已用完/i.test(
      code
    )
  )
    return 'usageLimit'
  if (status === 429) {
    // Only a completion refusal can cause an automatic resend. Keep account
    // requests and the separately confirmed image path on their existing mapping.
    if (source === 'request') return 'rate'
    // Match each provider field separately before the bridge replaces its text.
    // Combining unrelated fragments could invent a terminal usage limit.
    const details = [...fields, data.type, err.reason, data.error].filter(s => typeof s === 'string')
    if (details.some(s => /\busage[\s_-]+limit[\s_-]+(?:reached|exceeded|exhausted)\b/i.test(s)))
      return 'usageLimit'
    if (details.some(s => /\bout[\s_-]+of[\s_-]+budget\b|\binsufficient_quota\b/i.test(s))) return 'quota'
    // An unreadable or empty refusal proves neither a rate limit nor a quota.
    return details.some(s => s.trim()) ? 'rate' : 'protocol'
  }
  if (status === 403 || /model_forbidden/i.test(code)) return 'modelForbidden'
  if (status === 404 || /model_not_found|model_unavailable/i.test(code)) return 'modelUnavailable'
  if (/unsupported|not_supported/i.test(code)) return 'modelUnsupported'
  if (source === 'completion' && contextStatus(status) && contextRefusal(data, err))
    return 'contextOverflow'
  if (status === 400 || /invalid_model/i.test(code)) return 'model'
  return 'service'
}
export async function smallJSON(
  response: Response,
  cap = 2 * 1024 * 1024,
  strictUtf8 = false,
  uniqueKeys = false
): Promise<Json> {
  const stream = response.body?.getReader()
  if (!stream) throw new Problem('protocol')
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const { done, value } = await stream.read()
      if (done) break
      size += value.length
      if (size > cap) throw new Problem('limit')
      chunks.push(value)
    }
    const bytes = Buffer.concat(chunks)
    const text = strictUtf8
      ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      : bytes.toString('utf8')
    if (!uniqueKeys) return object(JSON.parse(text))
    const parsed = readStrictJson(text, cap, 8)
    if (!parsed.ok) throw new Problem('protocol')
    return object(parsed.value)
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem('protocol')
  } finally {
    await stream.cancel().catch(() => undefined)
  }
}
// Only the two authenticated personal chat POSTs supply this binding. This
// contract requires a gateway which reserves AG-Desktop-Error locally and
// strips upstream copies. A message, a review server or a redirect cannot
// establish it. Fetch joins duplicate header values, so compare in full.
type CompletionSource = { origin: string; signal: AbortSignal }
function reasoningConflict(res: Response, data: Json, direct?: CompletionSource) {
  if (!direct || direct.origin !== 'https://api.getag.org' || direct.signal.aborted ||
      res.redirected || res.url !== direct.origin + '/v1/chat/completions' || res.status !== 400 ||
      res.headers.get('content-type') !== 'application/json; charset=utf-8' ||
      res.headers.get('x-should-retry') !== 'false' || res.headers.has('retry-after') ||
      res.headers.get('ag-desktop-error') !== 'reasoning_limit_conflict') return false
  const err = object(data.error)
  return Object.keys(data).length === 1 && Object.hasOwn(data, 'error') && Object.keys(err).length === 3 &&
    err.code === 'ag_desktop_reasoning_limit_conflict' && err.type === 'invalid_request_error' &&
    typeof err.message === 'string' && err.message.trim().length > 0
}
export async function rejectResponse(res: Response, source: RefusalSource = 'completion',
  direct?: CompletionSource): Promise<never> {
  // Lossy decoding could hide a usage cap while leaving a rate type intact.
  const windowCandidate = source === 'completion' && contextStatus(res.status)
  const data = await smallJSON(res, 65536,
    (source === 'completion' && res.status === 429) || windowCandidate, windowCandidate).catch(() => ({}))
  if (windowCandidate && res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new Problem(errorFor(res.status, data, 'request'))
  const reason = errorFor(res.status, data, source)
  if (source === 'completion' && reason === 'model' && reasoningConflict(res, data, direct))
    throw new Problem('reasoningLimitConflict')
  throw new Problem(reason)
}
export async function request(
  origin: string,
  path: string,
  signal: AbortSignal,
  payload?: Json,
  bearer?: string,
  method: 'GET' | 'POST' | 'PUT' = payload ? 'POST' : 'GET'
) {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (path === '/v1/models') headers['Accept-Language'] = language()
  if (payload) headers['Content-Type'] = 'application/json'
  if (bearer) headers.Authorization = 'Bearer ' + bearer
  const r = await fetch(origin + path, {
    redirect: 'error',
    ...(path === '/v1/models' ? { cache: 'no-store' as const } : {}),
    method,
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    body: payload ? JSON.stringify(payload) : undefined
  }).catch((e: unknown) => {
    if (e instanceof Error && e.name === 'TimeoutError') throw new Problem('timeout')
    throw new Problem(signal.aborted ? 'denied' : 'offline')
  })
  if (
    path.endsWith('/capabilities') &&
    (r.status === 404 || !r.headers.get('content-type')?.includes('application/json'))
  ) {
    await r.body?.cancel()
    throw new Problem('pending')
  }
  if (!r.ok) return rejectResponse(r, 'request')
  return r.status === 204 ? {} : smallJSON(r, undefined, path === '/v1/models', path === '/v1/models')
}
export function parseSession(data: Json): Session {
  const {
    user_id,
    label: name,
    key_id,
    group_id,
    group_name,
    access_token,
    refresh_token,
    grant_expires,
    expires_in
  } = data
  if (
    (data.device_id !== undefined &&
      (typeof data.device_id !== 'string' || !/^[a-f0-9]{32}$/.test(data.device_id))) ||
    (data.managed !== undefined && (typeof data.managed !== 'boolean' || !data.device_id)) ||
    !id(user_id) ||
    !id(group_id) ||
    (data.group_platform !== undefined &&
      (typeof data.group_platform !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(data.group_platform))) ||
    !id(key_id) ||
    !id(grant_expires) ||
    !id(expires_in) ||
    expires_in > 600 ||
    !label(name) ||
    !label(group_name) ||
    data.protocol !== 'openai-completions' ||
    typeof access_token !== 'string' ||
    !/^agd1\.[\w-]{43}\.[\w-]{43}$/.test(access_token) ||
    typeof refresh_token !== 'string' ||
    !/^agdr1\.[\w-]{43}\.[\w-]{43}$/.test(refresh_token) ||
    access_token.split('.')[1] !== refresh_token.split('.')[1]
  )
    throw new Problem('protocol')
  const other = data.wallets === undefined ? [] : data.wallets
  if (!Array.isArray(other) || other.length >= 64) throw new Problem('protocol')
  const groups = new Set([group_id]),
    keys = new Set([key_id]),
    proofs = new Set([access_token])
  const wallets: LinkedWallet[] = other.map(row => {
    const {
      group_id: gid,
      group_name: group,
      group_platform: platform,
      access_token: access,
      key_id: keyId
    } = object(row)
    if (
      !id(gid) ||
      groups.has(gid) ||
      !label(group) ||
      typeof platform !== 'string' ||
      !/^[a-z][a-z0-9_-]{0,47}$/.test(platform) ||
      (keyId !== undefined && (!id(keyId) || keys.has(keyId))) ||
      typeof access !== 'string' ||
      !/^agd1\.[\w-]{43}\.[\w-]{43}$/.test(access) ||
      access.split('.')[1] !== access_token.split('.')[1] ||
      proofs.has(access)
    )
      throw new Problem('protocol')
    groups.add(gid)
    if (keyId !== undefined) keys.add(keyId)
    proofs.add(access)
    return { groupId: gid, group: label(group), platform, access, keyId }
  })
  const images = data.image_group_ids === undefined ? [] : data.image_group_ids
  if (
    !Array.isArray(images) ||
    images.length > groups.size ||
    new Set(images).size !== images.length ||
    !images.every(g => id(g) && groups.has(g))
  )
    throw new Problem('protocol')
  return {
    ...(images.length ? { imageGroupIds: images } : {}),
    ...(wallets.length ? { wallets } : {}),
    ...(typeof data.device_id === 'string'
      ? { deviceId: data.device_id, managed: data.managed === true }
      : {}),
    owner: String(user_id),
    account: {
      name: label(name),
      keyId: key_id,
      group: label(group_name),
      groupId: group_id,
      platform: data.group_platform as string | undefined,
      expires: grant_expires * 1000
    },
    access: access_token,
    refresh: refresh_token,
    renewAt: Math.min(grant_expires * 1000, Date.now() + (expires_in - Math.min(45, expires_in / 4)) * 1000)
  }
}
function personalCatalog(data: Json, session: Session, group: number, start: number, firstRead?: number) {
  if (data.ag_catalog === undefined) return
  const h = object(data.ag_catalog)
  const wallet = allowedWallets(session).find(w => w.groupId === group)
  // A supervisor-selected desktop key is still a personal grant. Employee
  // pairing uses a separate proof and PIN protocol, never this Connection.
  if (
    !wallet?.keyId ||
    h.group_id !== group ||
    (wallet.platform !== undefined && h.group_platform !== wallet.platform) ||
    h.device_id !== session.deviceId ||
    h.mode !== 'personal' ||
    !id(h.user_id) ||
    String(h.user_id) !== session.owner ||
    h.key_id !== wallet.keyId ||
    h.employee_id !== undefined
  )
    throw new Problem('protocol')
  const result = catalogRows(data, start, firstRead)
  result.header.validUntil = Math.min(result.header.validUntil, session.account.expires)
  return result
}

export function usage(data: Json): Usage {
  if (data.mode !== 'unrestricted' && data.mode !== 'quota_limited') throw new Problem('protocol')
  const totals = object(data.usage)
  const total = object(totals.total)
  const kind = data.mode === 'quota_limited' ? 'quota' : data.balance != null ? 'balance' : 'subscription'
  const windows: Usage['windows'] = []
  function include(name: string, current: unknown, maximum: unknown) {
    const used = numeric(current)
    const limit = numeric(maximum)
    if (used != null && used >= 0 && limit && limit > 0) windows.push({ name, used, limit })
  }
  if (kind === 'subscription') {
    const sub = object(data.subscription)
    include(tr('本日'), sub.daily_usage_usd, sub.daily_limit_usd)
    include(tr('本周'), sub.weekly_usage_usd, sub.weekly_limit_usd)
    include(tr('本月'), sub.monthly_usage_usd, sub.monthly_limit_usd)
  } else if (kind === 'quota' && Array.isArray(data.rate_limits)) {
    for (const entry of data.rate_limits.slice(0, 3)) {
      const r = object(entry)
      if (r.window === '5h' || r.window === '1d' || r.window === '7d') {
        include({ '5h': tr('5 小时'), '1d': tr('1 天'), '7d': tr('7 天') }[r.window], r.used, r.limit)
      }
    }
  }
  const unlimited = kind === 'subscription' && data.remaining === -1
  return {
    kind,
    windows,
    unlimited,
    remaining: unlimited
      ? undefined
      : (numeric(data.remaining) ?? (kind === 'balance' ? numeric(data.balance) : undefined)),
    // Only a subscription has a plan name. Metered responses may carry a
    // legacy generic label that duplicates the unified AG balance.
    plan: kind === 'subscription' ? label(data.planName) : undefined,
    today: numeric(object(totals.today).requests),
    requests: numeric(total.requests),
    tokens: numeric(total.total_tokens),
    cost: numeric(total.actual_cost),
    at: Date.now()
  }
}
export async function revoke(origin: string, refresh: string) {
  await request(origin, prefix + 'revoke', AbortSignal.timeout(8000), { refresh_token: refresh })
}
// Only a changed amount in an otherwise identical, validated rate card can
// explain a reused revision as a price dispute. Compare the entire Web scope
// and all rows before membership filtering, including unsupported models.
function quoteBasis(data: Json, parsed: ReturnType<typeof catalogRows>, imagesAllowed: boolean) {
  const { observed_at, valid_until, ...scope } = object(data.ag_catalog)
  const effective = new Set(parsed.chat.filter(m => m.pricing?.status === 'effective').map(m => m.id))
  if (imagesAllowed)
    for (const [id, price] of parsed.imagePrices) if (price.status === 'effective') effective.add(id)
  const rows = (data.data as unknown[]).map(entry => {
    const row = object(entry)
    if (typeof row.id !== 'string' || !effective.has(row.id)) return row
    const price = object(row.pricing)
    const rates = (price.rates as Json[]).map(({ amount, ...terms }) => terms)
    // A malformed card with a missing amount must never match this shape.
    return ['effective', { ...row, pricing: { ...price, rates } }]
  })
  return createHash('sha256').update(JSON.stringify([imagesAllowed, { ...data, ag_catalog: scope, data: rows }])).digest('hex')
}

export class QuoteConflict extends Problem {}

type Freshness = {
  generation: symbol
  continuity?: symbol
  aged?: boolean
  displayed?: Map<string, string>
  policy?: string
  routeRevision?: string
  claims?: Claims
  routes?: Routes
  quoteBasis?: string
  disputedAt?: number
  header?: ReturnType<typeof catalogRows>['header']
  timer?: NodeJS.Timeout
  stale?: boolean
  imageEpoch?: symbol
  deliveredImages?: readonly string[]
  imagePrices?: Map<string, ModelPricing>
}
export class Connection {
  readonly origin: string
  session: Session
  #controller = new AbortController()
  #pending?: Promise<void>
  #persist: (s: Session) => Promise<void>
  // The only chat directory remains Workbench.state.catalogs. These stamps
  // fence every consumer of models(), including graph and workflow reads.
  #freshness = new Map<number, Freshness>()
  #reading = new Map<number, {
    ticket: symbol
    sync: boolean
    current: () => boolean
    result: Promise<Model[]>
  }>()
  onCatalog?: (group: number, rows?: Model[], error?: Issue, aged?: boolean) => void
  membership?: (walletId: number) => { models: { id: string }[]; images: string[]; known?: string[] } | undefined
  #device?: Installation
  constructor(
    origin: string,
    session: Session,
    persist: (s: Session) => Promise<void>,
    device?: Installation
  ) {
    this.#device = device
    this.origin = origin
    this.session = session
    this.#persist = persist
  }
  get signal() {
    return this.#controller.signal
  }
  async stop() {
    this.#controller.abort()
    this.#forgetCatalogs()
    await this.#pending?.catch(() => undefined)
  }
  async #renew(enroll?: Installation) {
    const old = this.session
    const signer = old.deviceId ? this.#device : enroll
    if (old.deviceId && signer?.id !== old.deviceId) throw new Problem('expired')
    const proof = signer?.proof(
      createHash('sha256')
        .update('AG Desktop refresh v1\n' + old.refresh)
        .digest('base64url')
    )
    if (old.account.expires <= Date.now()) throw new Problem('expired')
    const next = parseSession(
      await request(this.origin, prefix + 'token', this.signal, {
        grant_type: 'refresh_token',
        refresh_token: old.refresh,
        ...(proof ? { device: proof } : {})
      })
    )
    if (
      next.owner !== old.owner ||
      next.imageGroupIds?.some(g => !old.imageGroupIds?.includes(g)) ||
      next.deviceId !== signer?.id ||
      !!next.managed !== !!old.managed ||
      (enroll !== undefined && next.account.expires !== old.account.expires) ||
      next.access.split('.')[1] !== old.access.split('.')[1] ||
      (old.wallets?.length ?? 0) !== (next.wallets?.length ?? 0) ||
      old.wallets?.some(
        w =>
          !next.wallets?.some(
            n =>
              n.groupId === w.groupId &&
              n.platform === w.platform &&
              (w.keyId === undefined || w.keyId === n.keyId)
          )
      ) ||
      next.account.keyId !== old.account.keyId ||
      next.account.groupId !== old.account.groupId ||
      (old.account.platform !== undefined && next.account.platform !== old.account.platform)
    )
      throw new Problem('protocol')
    this.session = next
    this.#device = signer
    if (old.deviceId !== next.deviceId) this.invalidateCatalogs()
    for (const id of old.imageGroupIds ?? []) {
      if (next.imageGroupIds?.includes(id)) continue
      this.#forgetImages(id)
      this.onCatalog?.(id)
    }
    await this.#persist(next)
  }
  async supportsRegistration() {
    if (this.session.deviceId) return false
    const caps = await request(this.origin, prefix + 'capabilities', this.signal)
    return caps.version === 1 && caps.pkce === 'S256' && caps.device_keys === true
  }
  async register(device: Installation) {
    // Share the rotation queue with model access. Two refreshes for the same
    // proof would trigger replay protection and sign out the whole grant.
    if (this.session.deviceId === device.id) return
    if (!(await this.supportsRegistration())) throw new Problem('pending')
    while (this.#pending) await this.#pending
    if (this.session.deviceId === device.id) return
    if (this.session.deviceId || this.signal.aborted) throw new Problem('expired')
    this.#pending = this.#renew(device).finally(() => {
      this.#pending = undefined
    })
    await this.#pending
  }
  // A fresh browser consent replaces this grant in place, so open views keep
  // their connection. Rotation, binding and the swap share one queue: a
  // waiter sees the old or the new grant, never a mix. Nothing changes unless
  // commit has stored the replacement and queued the old grant for revocation.
  async adopt(next: Session, commit: (retired: string) => Promise<void>, signer?: Installation) {
    while (this.#pending) await this.#pending.catch(() => undefined)
    const old = this.session
    if (this.signal.aborted) throw new Problem('cancelled')
    if (
      next.owner !== old.owner ||
      !!next.managed !== !!old.managed ||
      grantOf(next.refresh) === grantOf(old.refresh) ||
      (old.deviceId !== undefined && next.deviceId !== old.deviceId) ||
      (next.deviceId !== undefined && next.deviceId !== signer?.id)
    )
      throw new Problem('protocol')
    const job = commit(old.refresh).then(() => {
      this.session = next
      this.#forgetCatalogs()
      if (next.deviceId) this.#device = signer
    })
    this.#pending = job
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        this.#pending = undefined
      })
    await job
  }
  async #bind(wallet: LinkedWallet) {
    const result = await request(this.origin, prefix + 'token', this.signal, {
      grant_type: 'wallet',
      group_id: wallet.groupId,
      access_token: wallet.access
    })
    const key = result.key_id
    if (
      result.group_id !== wallet.groupId ||
      !id(key) ||
      allowedWallets(this.session).some(w => w.keyId === key)
    )
      throw new Problem('protocol')
    wallet.keyId = key
    await this.#persist(this.session)
  }
  async access(walletId = this.session.account.groupId, allowLink = true): Promise<string> {
    // Rotate and provision in one serial queue. Access proofs are scoped to
    // individual wallets so even simultaneous routes cannot change each other.
    const original = this.session
    for (;;) {
      if (this.signal.aborted || this.session.account.expires <= Date.now()) throw new Problem('expired')
      if (this.#pending) {
        await this.#pending
        continue
      }
      const s = this.session
      const w = walletId === s.account.groupId ? undefined : s.wallets?.find(w => w.groupId === walletId)
      if (!w && walletId !== s.account.groupId) throw new Problem('noGroup')
      if (
        w &&
        !w.keyId &&
        (!allowLink || original.deviceId !== s.deviceId || grantOf(original.access) !== grantOf(s.access))
      )
        throw new Problem('noGroup')
      const job = s.renewAt <= Date.now() ? this.#renew() : w && !w.keyId ? this.#bind(w) : undefined
      if (!job) return w?.access ?? s.access
      this.#pending = job.finally(() => {
        this.#pending = undefined
      })
      await this.#pending
      if (this.session.renewAt <= Date.now()) throw new Problem('expired')
    }
  }
  // Local opt-ins survive until an explicit migration. A device read can
  // change only the independent locks returned for this grant.
  #pauses = new Map<number, { local: boolean; remote: boolean }>()
  #deviceRevision = -1
  #deviceRead?: symbol
  #setPauses(source: 'local' | 'remote', ids: number[]) {
    const paused = new Set(ids)
    for (const id of new Set([...this.#pauses.keys(), ...paused])) {
      const old = this.#pauses.get(id)
      if ((old?.[source] ?? false) === paused.has(id)) continue
      const value = this.#freshness.get(id)
      if (paused.has(id) && !this.paused(id) && value?.imageEpoch) value.imageEpoch = Symbol()
      // Keep the new identity even after release. A pause followed by an
      // unlock cannot revive a quote approved before either operation.
      const next = old ? { ...old } : { local: false, remote: false }
      next[source] = paused.has(id)
      this.#pauses.set(id, next)
    }
  }
  setLocalPauses(ids: number[]) {
    this.#setPauses('local', ids)
  }
  paused(id = this.session.account.groupId) {
    const state = this.#pauses.get(id)
    return !!(state?.local || state?.remote)
  }
  async device(edit?: { note: string; revision: number; paused: number[] }) {
    const deviceId = this.session.deviceId
    if (!deviceId) throw new Problem('pending')
    const ticket = (this.#deviceRead = Symbol())
    const sameGrant = this.catalogGuard(undefined, false)
    const assigned = allowedWallets(this.session)
    const current = () => {
      if (this.session.account.expires <= Date.now() || !sameGrant()) throw new Problem('expired')
      const wallets = allowedWallets(this.session)
      if (
        ticket !== this.#deviceRead ||
        assigned.length !== wallets.length ||
        assigned.some(
          (w, i) =>
            w.groupId !== wallets[i].groupId ||
            w.keyId !== wallets[i].keyId ||
            w.platform !== wallets[i].platform
        )
      )
        throw new Problem('deviceConflict')
    }
    const access = await this.access(undefined, false)
    current()
    const data = await request(
      this.origin,
      prefix + 'device',
      this.signal,
      edit ? { note: edit.note, revision: edit.revision, paused_groups: edit.paused } : undefined,
      access,
      edit ? 'PUT' : 'GET'
    )
    current()
    const wallets = this.wallets()
    const { note, managed, revision } = data
    if (
      data.device_id !== deviceId ||
      !validRemark(note) ||
      managed !== this.session.managed ||
      !Number.isSafeInteger(revision) ||
      Number(revision) < 0 ||
      !Array.isArray(data.keys) ||
      data.keys.length !== wallets.length
    )
      throw new Problem('protocol')
    const keys = data.keys.map((raw, index) => {
      const k = object(raw)
      const w = wallets[index]
      if (
        k.group_id !== w.groupId ||
        (k.key_id !== undefined && !id(k.key_id)) ||
        (w.keyId !== undefined && k.key_id !== w.keyId) ||
        typeof k.paused !== 'boolean'
      )
        throw new Problem('protocol')
      return {
        groupId: w.groupId,
        group: w.group,
        keyId: k.key_id as number | undefined,
        name: typeof k.name === 'string' ? label(k.name) : '',
        paused: k.paused
      }
    })
    // Device revision is independent of the read-only model catalogue and
    // assignment policy. Only a complete, current device view observes locks.
    const version = Number(revision)
    if (
      (edit && version <= edit.revision) ||
      version < this.#deviceRevision ||
      (version === this.#deviceRevision &&
        keys.some(k => k.paused !== (this.#pauses.get(k.groupId)?.remote ?? false)))
    )
      throw new Problem('deviceConflict')
    this.#setPauses('remote', keys.filter(k => k.paused).map(k => k.groupId))
    this.#deviceRevision = version
    return { id: deviceId, note, managed: managed === true, revision: version, keys, remote: true }
  }
  #images = new Map<number, string[]>()
  imageAccess(group: number) {
    if (
      !this.session.imageGroupIds?.includes(group) ||
      this.signal.aborted ||
      this.session.account.expires <= Date.now()
    )
      return undefined
    if (this.#freshness.get(group)?.disputedAt !== undefined) return []
    if (this.#elapsed(group)) return undefined
    return (this.#images.get(group) ?? []).filter(id => {
      const route = this.#freshness.get(group)?.routes?.get(id)
      return route?.kind === 'image' && activeRoute(route)
    })
  }
  // The listing an image request was checked against, compared by identity.
  imageListing(group: number): readonly string[] | undefined {
    return this.#images.get(group)
  }
  #forgetImages(group: number) {
    this.#images.delete(group)
    const value = this.#freshness.get(group)
    if (value) {
      delete value.imageEpoch
      delete value.deliveredImages
      delete value.imagePrices
    }
  }
  // AG's broker refused this grant's image request for the group (403
  // DESKTOP_GROUP_DENIED). Forget only the listing that request was checked
  // against, and only while that grant is current. Chat, other groups, a
  // listing reloaded since and a replacement grant keep theirs. The next
  // catalogue load reflects AG again; nothing here adds a permission.
  withdrawImages(group: number, token: string, listing: readonly string[] | undefined) {
    if (
      this.signal.aborted ||
      !listing?.length ||
      (this.#images.get(group) ?? this.#freshness.get(group)?.deliveredImages) !== listing ||
      grantOf(token) !== grantOf(this.session.access)
    )
      return false
    this.#reading.delete(group)
    this.#forgetImages(group)
    return true
  }
  #forgetCatalogs() {
    this.#deviceRead = undefined
    this.#deviceRevision = -1
    for (const [id, state] of this.#pauses) {
      if (state.local) this.#pauses.set(id, { local: true, remote: false })
      else this.#pauses.delete(id)
    }
    for (const value of this.#freshness.values()) {
      clearTimeout(value.timer)
    }
    this.#reading.clear()
    this.#freshness.clear()
    this.#images.clear()
  }
  #elapsed(group: number) {
    const state = this.#freshness.get(group)
    const h = state?.header
    return !!h && (state?.aged === true || performance.now() >= h.deadline || Date.now() >= h.validUntil)
  }
  catalogStatus(group: number): { stale?: boolean; needsVerification?: boolean; quoteIssue?: true; revision?: string; routeRevision?: string; validUntil?: number } {
    const value = this.#freshness.get(group)
    if (!value) return {}
    if (value.stale || this.session.account.expires <= Date.now()) return { stale: true }
    const h = value.header
    if (h && value.disputedAt !== undefined)
      return { revision: h.revision, routeRevision: value.routeRevision, needsVerification: true, quoteIssue: true }
    return h ? { revision: h.revision, routeRevision: value.routeRevision,
      validUntil: h.validUntil, needsVerification: this.#elapsed(group) } : {}
  }
  wallets() {
    return allowedWallets(this.session).map(w => {
      const value = this.#freshness.get(w.groupId)
      return value?.header && !value.stale
        ? { ...w, group: value.header.groupName }
        : w
    })
  }
  // Callers keep the closure in main only. Rotation in the same grant is
  // permitted. Adoption, registration, relinking and repricing are not.
  // Installed routes describe metadata across locks. Individual requests
  // also retain the pause state at review, even if the lock is later lifted.
  catalogGuard(
    group = this.session.account.groupId,
    checkRevision = true,
    lifetime: 'request' | 'route' | 'review' | 'run' = 'request'
  ) {
    const identity = () => {
      const s = this.session
      const w = allowedWallets(s).find(w => w.groupId === group)
      return JSON.stringify([s.owner, s.deviceId, !!s.managed, grantOf(s.access), group, w?.keyId, w?.platform])
    }
    const before = identity()
    const original = lifetime === 'review' ? this.#freshness.get(group)?.header : undefined
    const token = () => {
      const state = this.#freshness.get(group)
      return lifetime === 'run' || lifetime === 'route' ? state?.continuity ?? state?.generation : state?.generation
    }
    const generation = token()
    const pause = this.#pauses.get(group)
    return () =>
      !this.signal.aborted &&
      before === identity() &&
      (!checkRevision ||
        (this.session.account.expires > Date.now() &&
          (!original || (performance.now() < original.deadline && Date.now() < original.validUntil)) &&
          (lifetime === 'route' || this.#pauses.get(group) === pause) &&
          !this.#elapsed(group) &&
          !this.#freshness.get(group)?.stale &&
          token() === generation))
  }
  imagePrice(group: number, model: string) {
    if (!this.imageAccess(group)?.includes(model)) return
    return this.#freshness.get(group)?.imagePrices?.get(model)
  }
  supportsImage(group: number, model: string, size: string) {
    return this.imageAccess(group)?.includes(model) &&
      acceptsImage(this.#freshness.get(group)?.routes?.get(model), size)
  }
  canUse(group: number, id: string, purpose: 'chat' | 'tools' = 'tools') {
    const value = this.#freshness.get(group)
    const route = value?.routes?.get(id)
    return !!value?.header && !value.stale && !this.paused(group) && this.catalogGuard(group)() &&
      route?.kind === 'chat' && activeRoute(route) && (purpose === 'chat' || projectChat(route)?.route?.tools === true)
  }
  // Last synchronous check following access refresh and the original
  // run/review guard. The ambient quote is never authority for a new ID.
  submission(group: number, kind: 'chat' | 'image', body: Json, applied?: Model) {
    const state = this.#freshness.get(group)
    if (!state?.header || !this.catalogGuard(group)() || this.paused(group) || typeof body.model !== 'string' ||
        (kind === 'image' && !this.imageAccess(group)?.includes(body.model)) ||
        (kind === 'chat' && (!applied || applied.id !== body.model)))
      throw new Problem('catalogChanged')
    const route = state.routes?.get(body.model)
    if (kind === 'chat' && route) {
      const model = projectChat(route, state.header.max)
      if (!model || !applied || !applied.route ||
          applied.context !== model.context || applied.maxOutput !== model.maxOutput ||
          JSON.stringify(applied.route) !== JSON.stringify(model.route)) throw new Problem('catalogChanged')
      applied = { ...applied, efforts: model.efforts?.filter(e => applied?.efforts?.includes(e)) }
    }
    return bindSubmission(route, { group, mode: 'personal' }, kind, body, applied)
  }
  // An approved image may take longer than the pricing window to arrive.
  // A timer alone cannot cancel its delivery. Explicit withdrawals still win.
  deliveryAllowed(group: number, model: string) {
    const expired =
      this.#freshness.get(group)?.deliveredImages ?? (this.#elapsed(group) ? this.#images.get(group) : undefined)
    return (
      expired?.includes(model) &&
      this.session.account.expires > Date.now() &&
      this.session.imageGroupIds?.includes(group)
    )
  }
  // Capture at submission, while the exact model is still listed. A clock
  // expiry can preserve this delivery, but removal and re-addition cannot.
  imageDeliveryGuard(group: number, model: string): () => 'live' | 'expired' | false {
    const sameGrant = this.catalogGuard(group, false)
    const epoch = this.imageAccess(group)?.includes(model)
      ? this.#freshness.get(group)?.imageEpoch
      : undefined
    return () => {
      if (!epoch || !sameGrant() || this.paused(group) || this.#freshness.get(group)?.imageEpoch !== epoch)
        return false
      if (this.imageAccess(group)?.includes(model)) return 'live'
      return this.deliveryAllowed(group, model) ? 'expired' : false
    }
  }
  #invalidate(group: number, reason: Issue, elapsed = false) {
    const old = this.#freshness.get(group)
    clearTimeout(old?.timer)
    this.#freshness.set(group, {
      // A gap ends the chain of approvals, even if the same terms return.
      // Only an image already submitted retains its delivery epoch.
      generation: Symbol(),
      claims: old?.claims,
      header: old?.header,
      stale: true,
      imageEpoch: elapsed ? old?.imageEpoch : undefined,
      deliveredImages: elapsed ? this.#images.get(group) : undefined
    })
    this.#images.delete(group)
    // The original workspace keeps legacy names as offline context. The
    // stale stamp blocks selection and strips them from every native route.
    const legacyOffline = !old?.header && (reason === 'offline' || reason === 'timeout')
    this.onCatalog?.(group, legacyOffline ? undefined : [], reason)
  }
  invalidateCatalogs() {
    this.#reading.clear()
    for (const group of this.#freshness.keys()) this.#invalidate(group, 'catalogChanged')
  }
  async ensureCatalog(group: number, signal?: AbortSignal) {
    const unchanged = this.catalogGuard(group, true, 'run')
    if (signal?.aborted) throw new Problem('cancelled')
    if (this.catalogStatus(group).needsVerification) {
      const before = this.#freshness.get(group)
      const sameGrant = this.catalogGuard(group, false)
      try {
        await this.models(signal, group, 'read')
      } catch (error) {
        // Joining a user Sync also becomes a point-of-use verification.
        // Retire only the exact old quote, never a newer installed success,
        // another wallet or a replacement grant. Cancellation grants nothing.
        if (!signal?.aborted && sameGrant() && before && !before.stale &&
            this.#freshness.get(group) === before) this.#invalidate(group, issue(error))
        throw error
      }
    }
    if (signal?.aborted) throw new Problem('cancelled')
    if (!unchanged()) throw new Problem('catalogChanged')
  }
  async models(
    signal?: AbortSignal,
    walletId = this.session.account.groupId,
    mode: 'read' | 'refresh' | 'link' | 'sync' = 'read'
  ): Promise<Model[]> {
    const active = signal ? AbortSignal.any([this.signal, signal]) : this.signal
    if (active.aborted) throw new Problem('cancelled')
    const wallet = allowedWallets(this.session).find(w => w.groupId === walletId)
    if (!wallet || (!wallet.keyId && mode !== 'link')) throw new Problem('noGroup')
    const pending = this.#reading.get(walletId)
    if ((mode === 'read' || mode === 'sync') && pending?.current()) {
      const rows = await pending.result
      if (active.aborted) throw new Problem('cancelled')
      if (!pending.current()) throw new Problem('catalogChanged')
      if (mode === 'sync' && !pending.sync) return this.models(signal, walletId, mode)
      return rows
    }
    const ticket = Symbol()
    const locale = language()
    const scope = this.catalogGuard(walletId, false)
    const current = () => !active.aborted && locale === language() && scope()
    const result = this.#loadCatalog(active, wallet, ticket, locale, mode === 'link' && !wallet.keyId, mode === 'sync')
    this.#reading.set(walletId, { ticket, current, result, sync: mode === 'sync' })
    return result
  }
  async #loadCatalog(
    active: AbortSignal,
    wallet: Wallet,
    ticket: symbol,
    locale: string,
    allowLink: boolean,
    sync: boolean
  ) {
    const walletId = wallet.groupId
    let same = this.catalogGuard(walletId, false)
    const current = () => {
      if (active.aborted) throw new Problem('cancelled')
      if (
        this.#reading.get(walletId)?.ticket !== ticket ||
        locale !== language() ||
        !same()
      )
        throw new Problem('catalogChanged')
    }
    try {
      const bearer = await this.access(walletId, allowLink)
      // Only a user-directed first connection can create a wallet key.
      if (!wallet.keyId && allowLink) same = this.catalogGuard(walletId, false)
      current()
      const firstRead = this.#freshness.has(walletId) ? undefined : Date.now()
      const start = performance.now()
      const data = await request(this.origin, '/v1/models', active, undefined, bearer)
      current()
      // A rotation may have replaced the object while the same scoped GET
      // was in flight. Intersect the response with the current grant only.
      const issued = this.session
      if (issued.account.expires <= Date.now()) throw new Problem('expired')
      const parsed = personalCatalog(data, issued, walletId, start, firstRead)
      const header = parsed?.header
      const old = this.#freshness.get(walletId)
      if (old?.header && (!header || header.observed < (old.disputedAt ?? old.header.observed)))
        throw new Problem('protocol')
      const basis = parsed && quoteBasis(data, parsed, !!issued.imageGroupIds?.includes(walletId))
      // Old services may still supply group/account information. Bare
      // catalogues are not authority to open a Host or send a request.
      let chat = parsed?.chat ?? []
      let images = issued.imageGroupIds?.includes(walletId) ? (parsed?.images ?? []) : undefined
      const claims = parsed && catalogClaims(data)
      const inconsistent = claims && contradicts(old?.claims, claims)
      // AG Web supplies the complete key scope. Restoration and transaction
      // checks can narrow the adopted directory. Only explicit Sync can add.
      const membership = !sync && this.membership?.(walletId)
      if (membership) {
        const known = new Set(membership.known ?? membership.models.map(m => m.id))
        chat = chat.filter(m => known.has(m.id))
        images = images?.filter(id => membership.images.includes(id))
      }
      const prices = parsed && new Map(images?.map(id => [id, parsed.imagePrices.get(id)!] as const))
      const routes = selectRoutes(parsed?.routes, chat, images ?? [])
      // A quotation can age without the Web grant changing. A failed
      // verification or explicit withdrawal always destroys continuity.
      const displayed = new Map(chat.map(({ label, vendor, ...m }) =>
        [m.id, JSON.stringify([m, routes.get(m.id)?.facts])] as const))
      const policy = JSON.stringify([!!header, header?.max])
      const sameTerms = !!old && !old.stale && old.policy === policy && !!old.displayed &&
        [...old.displayed].every(([id, row]) => displayed.get(id) === row) &&
        (this.#images.get(walletId) ?? []).every(id =>
          images?.includes(id) && old.routes?.get(id)?.facts === routes.get(id)?.facts &&
          JSON.stringify(old.imagePrices?.get(id)) === JSON.stringify(prices?.get(id)))
      if (old && header && inconsistent) {
        // A valid scope contradicting an adopted quote is not a transport
        // failure. Retain the selection, but retire every previous approval
        // before reporting the malformed revision. Never adopt its rows.
        if (!sameTerms && old.header?.revision === header.revision &&
            !old.stale && basis && basis === old.quoteBasis && !this.paused(walletId)) {
          clearTimeout(old.timer)
          this.#freshness.set(walletId, {
            ...old, disputedAt: header.observed, aged: true, timer: undefined,
            generation: Symbol(), continuity: undefined, displayed: undefined, imagePrices: undefined
          })
          this.onCatalog?.(walletId, undefined, undefined, true)
          throw new QuoteConflict('protocol')
        }
        throw new Problem('protocol')
      }
      const generation = sameTerms && !this.#elapsed(walletId) ? old.generation : Symbol()
      const continuity = sameTerms ? old.continuity ?? old.generation : generation
      const routeRevision = sameTerms ? old.routeRevision : header?.revision
      const value: Freshness = { header, claims, routes, quoteBasis: basis, generation, continuity, displayed, policy, routeRevision }
      if (images?.length) {
        // Keep delivery independent of labels, prices and catalogue order.
        // The original listing identity still fences a late broker refusal.
        const prior = this.#images.get(walletId) ?? old?.deliveredImages
        const unchanged = prior && prior.length === images.length && prior.every(id => images.includes(id))
        value.imageEpoch = unchanged && old?.imageEpoch ? old.imageEpoch : Symbol()
        value.imagePrices = prices
      }
      if (header && (header.deadline <= performance.now() || header.validUntil <= Date.now())) {
        if (firstRead === undefined) throw new Problem('catalogChanged')
        // Display only. The native provider still checks catalogGuard
        // before each debit. Do not arm a timer or repeat the GET.
        value.aged = true
        chat = chat.map(routeModel)
      }
      clearTimeout(old?.timer)
      this.#freshness.set(walletId, value)
      if (images) this.#images.set(walletId, images)
      else this.#images.delete(walletId)
      if (header && !value.aged) {
        const remaining = Math.min(header.deadline - performance.now(), header.validUntil - Date.now())
        // Age hides old prices. No polling, provider teardown or model
        // selection change. Every new debit still needs a live observation.
        value.timer = setTimeout(() => {
          if (this.#freshness.get(walletId) !== value) return
          value.aged = true
          this.onCatalog?.(walletId, undefined, undefined, true)
        }, Math.ceil(remaining))
        value.timer.unref?.()
      }
      this.onCatalog?.(walletId, chat)
      return chat
    } catch (e) {
      current()
      if (e instanceof QuoteConflict) throw e
      const reason = issue(e)
      // current() above proves this failed read still owns the wallet ticket.
      // Even an already elapsed quote must retire continuity on a failed
      // point-of-use read; a later equal response cannot revive an old run.
      // A failed discovery is not a withdrawal. Never adopt the failed
      // response, move the old deadline or cancel work already underway.
      if (sync && !['expired', 'noGroup', 'modelForbidden', 'keyPaused', 'deviceApproval', 'protocol'].includes(reason))
        throw e
      if (
        this.#freshness.get(walletId)?.header ||
        [
          'protocol',
          'limit',
          'offline',
          'timeout',
          'catalogChanged',
          'expired',
          'noGroup',
          'modelForbidden',
          'keyPaused',
          'deviceApproval',
          'modelUnavailable',
          'quota',
          'usageLimit'
        ].includes(reason)
      )
        this.#invalidate(walletId, reason)
      throw e
    } finally {
      if (this.#reading.get(walletId)?.ticket === ticket) this.#reading.delete(walletId)
    }
  }
  async usage(walletId = this.session.account.groupId) {
    const current = this.catalogGuard(walletId, false)
    try {
      const access = await this.access(walletId, false)
      if (!current()) throw new Problem('catalogChanged')
      return usage(await request(this.origin, '/v1/usage', this.signal, undefined, access))
    } finally {
      if (!current()) throw new Problem('catalogChanged')
    }
  }
}
