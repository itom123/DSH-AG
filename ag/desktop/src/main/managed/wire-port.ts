// Managed Harness v1 composition: the lifecycle's wire port, implemented ONLY with proof's
// ManagedTransport (main process only).
//
// The lifecycle controller asks for an operation (operation name, identity, bearer, the fields of the
// frozen body); this port turns it into exactly one ManagedTransport call. proof then owns everything
// on the wire: the challenge, the one-use nonce, the canonical proof message, the Ed25519 signature,
// the exact body bytes, the fixed method/path table, redirect refusal, bounded reads, the forbidden
// field scan and the DTO checks. There is no second challenge, signature, nonce, body encoder or
// request path here, and nothing here can address /v1/usage, owner or personal endpoints.
//
// Validated DTOs are handed back to the lifecycle in their frozen snake_case shape, so the lifecycle's
// own readers (readTicket, readSession, readPolicy, ...) keep turning them into its state types. The
// tokens inside them are the only values unwrapped from proof's opaque ManagedSecret: that is the
// boundary where the lifecycle adopts them into its protected record (still main process only).

import { createHash } from 'node:crypto'
import {
  ManagedError,
  ManagedSecret,
  ManagedTransport,
  NONCE_TTL_MS,
  WIRE_GATEWAY_ROUTES,
  readCapabilities,
  readFailure,
  type DeviceOperation,
  type EmployeeSession,
  type Enrollment,
  type GatewayOperation,
  type InstallationKey,
  type ManagedCapabilities,
  type PairTicket,
  type PollTicket,
  type SafeCode
} from './deps.ts'
import { generateInstallation, installationKey, type Installation } from './keys.ts'

/** What the lifecycle knows about an installation: protected PKCS#8 material and its device ID. */
export type Identity = { readonly secret: string; readonly deviceId: string }

/**
 * Port outcome. `lost` means the outcome is unknown. `dispatched: true`: proof handed the signed request to
 * fetch, so it may still take effect server-side for up to `windowMs` from now (the nonce lifetime).
 * `dispatched: false`: proof's dispatch signal never ran for this call (its challenge failed or it was
 * abandoned first), so no signed request left and nothing can land later. Windows are relative on purpose:
 * the lifecycle anchors them on its own clock, so the timing owner (wall or monotonic) decides without
 * touching this port.
 */
export type WireResult =
  | { kind: 'ok'; json: unknown }
  | { kind: 'fail'; code: SafeCode }
  | { kind: 'lost'; code: SafeCode; windowMs: number; dispatched: boolean }

export type WireCall = {
  operation: Exclude<DeviceOperation, 'challenge'>
  identity: Identity
  /** hgd1 device credential or hga1 access credential, as the route requires. */
  bearer?: string | undefined
  /** Optional local expiry backstop for the hga1/hgr1 credential (proof refuses to send it after). The
   * time-guarded controller leaves it unset: it is the single local expiry authority. */
  credentialExpiresAt?: number | undefined
  /** The frozen body fields. proof serialises its own exact bytes from them. */
  body?: Record<string, unknown> | undefined
  signal: AbortSignal
  /** Durable main-process interlock for login and retirement only. Receives no key, PIN or bytes. */
  beforeDispatch?: (() => Promise<void>) | undefined
  /** Synchronous observer immediately before handing signed bytes to fetch. */
  onSent?: ((windowMs: number) => void) | undefined
}

export type CapabilityResult =
  | { ok: true; pollMs: number; capabilities: ManagedCapabilities }
  | { ok: false; code: SafeCode; lost: boolean }

export type GatewayCall = {
  language?: 'en' | 'zh'
  identity: Identity
  op: GatewayOperation
  bearer: string
  credentialExpiresAt?: number | undefined
  /** chat: exact JSON bytes or text; images: imageRequestBody(); models: none. */
  body?: Uint8Array | string | undefined
  accept?: 'application/json' | 'text/event-stream' | undefined
  signal: AbortSignal
  canDispatch?: () => boolean
}
/** `dispatched`: false for a local refusal and, when the outcome is unknown, unless the signed request left. */
export type GatewayResult =
  { ok: true; response: Response } | { ok: false; code: SafeCode; status: number; dispatched: boolean }

export type WireOptions = {
  /** Exact origin, already admitted by the client factory's origin policy. */
  origin: string
  /** Wall clock in epoch ms: the lifecycle's own clock.now, shared so both layers agree on expiry. */
  now: () => number
  /** proof's per-call deadline for control calls and gateway challenges. Default 15000. */
  timeoutMs?: number | undefined
}

type Entry = { mark: string; key: InstallationKey; transport: ManagedTransport }
type Classified = { result: WireResult; status: number; dispatched: boolean }

/** Pairing attempt, current enrolment and a pending disconnect can coexist briefly; older ones are dropped. */
const MAX_IDENTITIES = 4
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

function invalid(): ManagedError {
  return new ManagedError('MANAGED_INVALID_REQUEST', 'input')
}
const text = (value: unknown): string => {
  if (typeof value !== 'string') throw invalid()
  return value
}

/** Lifecycle adoption boundary: the lifecycle persists these values in its protected record. */
const adopt = (secret: ManagedSecret): string => secret.revealForProtectedStore()

const ticketJson = (t: PairTicket) => ({
  request_id: t.request_id,
  poll_token: adopt(t.poll_token),
  matching_code: t.matching_code,
  expires_at: t.expires_at,
  interval: t.interval
})
const enrollmentJson = (e: Enrollment) => ({
  protocol: e.protocol,
  mode: e.mode,
  employee_id: e.employee_id,
  employee_name: e.employee_name,
  device_id: e.device_id,
  alias: e.alias,
  group_id: e.group_id,
  group_name: e.group_name,
  device_token: adopt(e.device_token),
  pin_set: e.pin_set
})
const sessionJson = (s: EmployeeSession) => ({
  mode: s.mode,
  protocol: s.protocol,
  employee_id: s.employee_id,
  employee_name: s.employee_name,
  device_id: s.device_id,
  alias: s.alias,
  group_id: s.group_id,
  group_name: s.group_name,
  access_token: adopt(s.access_token),
  refresh_token: adopt(s.refresh_token),
  expires_at: s.expires_at,
  refresh_expires_at: s.refresh_expires_at
})

export class ManagedWire {
  readonly origin: string
  readonly #now: () => number
  readonly #timeoutMs: number
  readonly #entries = new Map<string, Entry>()
  /** Per-call signals whose signed request proof handed to fetch (its internal dispatch signal). */
  readonly #dispatched = new WeakSet<AbortSignal>()
  readonly #observers = new WeakMap<AbortSignal, (windowMs: number) => void>()
  #probe: ManagedTransport | undefined
  #advertised: ReadonlySet<string> = new Set()
  #quota = false

  quotaAdvertised(): boolean {
    return this.#quota
  }

  constructor(options: WireOptions) {
    const { origin, now, timeoutMs = 15_000 } = options
    if (typeof now !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000)
      throw new Error('managed wire options refused')
    this.origin = origin
    this.#now = now
    this.#timeoutMs = timeoutMs
    Object.freeze(this)
  }

  /** Gateway entries the server currently advertises and proof supports (for UI and for gating). */
  advertised(): readonly string[] {
    return [...this.#advertised]
  }

  /** Fresh managed identity for a new enrolment (the lifecycle never reuses a terminated one). */
  generate(): Promise<Installation> {
    const { installation, key } = generateInstallation()
    this.#remember(installation.deviceId, digest(installation.secret), key)
    return Promise.resolve(installation)
  }

  /** Anonymous capability negotiation. A refusal is "do not use managed mode", never a sign-out. */
  async capabilities(signal: AbortSignal): Promise<CapabilityResult> {
    this.#quota = false
    try {
      // proof's transport needs a key even for this unsigned GET: a probe key that never signs.
      this.#probe ??= new ManagedTransport({
        origin: this.origin,
        key: generateInstallation().key,
        timeoutMs: this.#timeoutMs,
        now: this.#now
      })
      const caps = await this.#probe.capabilities(signal)
      const verdict = readCapabilities(caps)
      if (!verdict.ok) {
        this.#advertised = new Set()
        return {
          ok: false,
          code: verdict.reason === 'invalid' ? 'UNEXPECTED_RESPONSE' : 'MANAGED_NOT_AVAILABLE',
          lost: false
        }
      }
      this.#quota = caps.features.employee_key_quota
      this.#advertised = new Set(
        caps.gateway_paths.filter(path => path !== 'POST /v1/images/generations' || caps.features.images)
      )
      return { ok: true, pollMs: verdict.pollMs, capabilities: caps }
    } catch (error) {
      if (!(error instanceof ManagedError)) return { ok: false, code: 'UNEXPECTED_RESPONSE', lost: false }
      if (error.reason === 'network' || error.reason === 'timeout' || error.reason === 'aborted')
        return { ok: false, code: 'NETWORK_UNAVAILABLE', lost: true }
      const status = error.status
      if (status === 408 || status === 429 || status >= 500)
        return { ok: false, code: readFailure(status), lost: false }
      // 404, disabled, unsupported, malformed, redirected or private payload: managed v1 is not offered.
      this.#advertised = new Set()
      return { ok: false, code: 'MANAGED_NOT_AVAILABLE', lost: false }
    }
  }

  /** One device operation through the proof transport. Never retries; a retry is a new call. */
  async call(c: WireCall): Promise<WireResult> {
    if (c.operation === 'pin-signin' && (!c.beforeDispatch || !c.onSent))
      return { kind: 'fail', code: 'INVALID_STATE' }
    let entry: Entry
    try {
      entry = this.#entry(c.identity)
    } catch {
      return { kind: 'fail', code: 'SIGNER_UNAVAILABLE' }
    }
    if (c.signal.aborted) return { kind: 'fail', code: 'CANCELLED' }
    // This call's own signal: proof's dispatch signal for it is recorded under it and shared with no other call.
    const signal = AbortSignal.any([c.signal])
    if (c.onSent) this.#observers.set(signal, c.onSent)
    try {
      const json = await this.#invoke(entry, c, signal)
      // An answer that lands after the lifecycle gave up is treated as lost: it may have taken effect.
      if (c.signal.aborted)
        return { kind: 'lost', code: 'CANCELLED', windowMs: NONCE_TTL_MS, dispatched: true }
      return { kind: 'ok', json }
    } catch (error) {
      const dispatched = this.#dispatched.has(signal)
      // A field-level error after successful dispatch can lack a status. An unreadable
      // login or refresh may have created a session that must be retired before reuse.
      if (
        dispatched &&
        (c.operation === 'pin-signin' || c.operation === 'refresh') &&
        error instanceof ManagedError &&
        (error.reason === 'protocol' || error.reason === 'privacy')
      ) {
        return { kind: 'ok', json: null }
      }
      return this.#classify(error, c.signal, dispatched).result
    } finally {
      this.#observers.delete(signal)
    }
  }

  /**
   * One gateway request (GET /v1/models, POST /v1/chat/completions, POST /v1/images/generations):
   * fresh nonce and proof over the exact /v1 path and body, hga1 bearer. Resolves only to a 200 of the
   * requested media type with the body unread.
   */
  async gateway(g: GatewayCall): Promise<GatewayResult> {
    if (typeof g.op !== 'string' || !Object.hasOwn(WIRE_GATEWAY_ROUTES, g.op))
      return { ok: false, code: 'INVALID_INPUT', status: 0, dispatched: false }
    const route = WIRE_GATEWAY_ROUTES[g.op]
    if (!this.#advertised.has(`${route.method} ${route.path}`))
      return { ok: false, code: 'MANAGED_NOT_AVAILABLE', status: 0, dispatched: false }
    let entry: Entry
    try {
      entry = this.#entry(g.identity)
    } catch {
      return { ok: false, code: 'SIGNER_UNAVAILABLE', status: 0, dispatched: false }
    }
    const signal = AbortSignal.any([g.signal])
    let refused = false
    if (g.canDispatch)
      this.#observers.set(signal, () => {
        if (!g.canDispatch?.()) {
          refused = true
          throw invalid()
        }
      })
    try {
      const deviceId = entry.transport.deviceId
      const access = new ManagedSecret('hga1', g.bearer, { deviceId, expiresAt: g.credentialExpiresAt })
      const response = await entry.transport.gateway(g.op, access, {
        body: g.body,
        accept: g.accept,
        language: g.language,
        signal
      })
      return { ok: true, response }
    } catch (error) {
      if (refused) return { ok: false, code: 'CANCELLED', status: 0, dispatched: false }
      const c = this.#classify(error, g.signal, this.#dispatched.has(signal))
      return {
        ok: false,
        code: c.result.kind === 'ok' ? 'UNEXPECTED_RESPONSE' : c.result.code,
        status: c.status,
        dispatched: c.dispatched
      }
    } finally {
      this.#observers.delete(signal)
    }
  }

  async #invoke(entry: Entry, c: WireCall, s: AbortSignal): Promise<Record<string, unknown>> {
    const t = entry.transport
    const b = c.body ?? {}
    const deviceId = t.deviceId
    const device = () => new ManagedSecret('hgd1', text(c.bearer), { deviceId })
    const access = () =>
      new ManagedSecret('hga1', text(c.bearer), { deviceId, expiresAt: c.credentialExpiresAt })
    const poll = (): PollTicket => ({
      request_id: text(b['request_id']),
      poll_token: new ManagedSecret('hgp1', text(b['poll_token']), { deviceId })
    })
    switch (c.operation) {
      case 'pair-start': {
        // The lifecycle names the identity it generated; proof signs with that same key's public half.
        if (
          b['public_key'] !== entry.key.publicKey ||
          b['client_protocol'] !== 1 ||
          b['device_key_version'] !== 2
        )
          throw invalid()
        const os = b['os']
        if (os !== 'windows' && os !== 'macos') throw invalid()
        const ticket = await t.pairStart(
          {
            invitation: new ManagedSecret('hgi1', text(b['invitation'])),
            alias: text(b['alias']),
            hostname: text(b['hostname']),
            os,
            appVersion: text(b['app_version'])
          },
          s
        )
        return ticketJson(ticket)
      }
      case 'pair-status':
        return { ...(await t.pairStatus(poll(), s)) }
      case 'pair-redeem':
        if (b['recover'] !== undefined && b['recover'] !== true) throw invalid()
        return enrollmentJson(await t.pairRedeem(poll(), s, b['recover'] === true))
      case 'pin-set': {
        const reset = b['request_id'] === undefined && b['poll_token'] === undefined ? undefined : poll()
        await t.pinSet({ device: device(), pin: text(b['pin']), reset }, s)
        return { ok: true }
      }
      case 'pin-signin':
        return sessionJson(await t.pinSignin({ device: device(), pin: text(b['pin']) }, s, c.beforeDispatch))
      case 'pin-reset':
        return ticketJson(await t.pinReset(device(), s))
      case 'refresh': {
        const refresh = new ManagedSecret('hgr1', text(b['refresh_token']), {
          deviceId,
          expiresAt: c.credentialExpiresAt
        })
        return sessionJson(await t.refresh(refresh, s))
      }
      case 'lock':
        await t.lock(device(), s, c.beforeDispatch)
        return { ok: true }
      case 'signout':
        await t.signout(device(), s, c.beforeDispatch)
        return { ok: true }
      case 'disconnect':
        await t.disconnect(device(), s)
        return { ok: true }
      case 'heartbeat':
        return { ...(await t.heartbeat(device(), s)) }
      case 'policy':
        return { ...(await t.policy(device(), s)) }
      case 'binding':
        return t.binding(device(), s)
      case 'allowance':
        return t.allowance(access(), s)
      case 'quota':
        return { ...(await t.quota(access(), s)) }
      case 'models': {
        const m = await t.models(access(), s)
        return { ...m, chat_models: [...m.chat_models], image_models: [...m.image_models] }
      }
    }
  }

  /**
   * ManagedError (closed reason set) -> lifecycle outcome. Server text is never available here. `sent`: proof's
   * dispatch signal ran for this call (its signed request was handed to fetch).
   */
  #classify(error: unknown, signal: AbortSignal, sent: boolean): Classified {
    const fail = (code: SafeCode, status: number, dispatched: boolean): Classified => ({
      result: { kind: 'fail', code },
      status,
      dispatched
    })
    if (!(error instanceof ManagedError)) {
      if (!sent) return fail('UNEXPECTED_RESPONSE', 0, false)
      return {
        result: { kind: 'lost', code: 'NETWORK_UNAVAILABLE', windowMs: NONCE_TTL_MS, dispatched: true },
        status: 0,
        dispatched: true
      }
    }
    const status = error.status
    switch (error.reason) {
      case 'server':
        // An anonymous challenge has no authority over a particular employee.
        if (
          !sent &&
          error.code !== 'MANAGED_NOT_AVAILABLE' &&
          error.code !== 'MANAGED_INVALID_REQUEST' &&
          error.code !== 'MANAGED_PROOF_INVALID' &&
          error.code !== 'MANAGED_ACCESS_UNAVAILABLE'
        )
          return fail(readFailure(status), status, false)
        return fail(error.code, status, sent)
      case 'unrecognized':
        // Status alone is not an employee instruction. An unreadable answer
        // to signed work gates access until the next policy contact.
        // A missing endpoint also gates and requires fresh capabilities.
        return fail(sent && status !== 404 ? 'UNEXPECTED_RESPONSE' : readFailure(status), status, sent)
      case 'protocol':
      case 'privacy':
        // The server answered. A 2xx whose body the wire refused is an unreadable success to the
        // lifecycle (it then retires any session it will not adopt); anything else is a failure.
        return sent && status >= 200 && status <= 299
          ? { result: { kind: 'ok', json: null }, status, dispatched: true }
          : fail('UNEXPECTED_RESPONSE', status, sent)
      case 'redirect':
        return fail('UNEXPECTED_RESPONSE', status, true)
      case 'network':
      case 'timeout':
      case 'aborted':
        // Unknown outcome. Only a signed request proof handed to fetch can still land (and owe a window).
        return {
          result: {
            kind: 'lost',
            code: signal.aborted ? 'CANCELLED' : 'NETWORK_UNAVAILABLE',
            windowMs: NONCE_TTL_MS,
            dispatched: sent
          },
          status: 0,
          dispatched: sent
        }
      case 'nonce':
        return fail('MANAGED_PROOF_INVALID', 0, false)
      case 'expired':
        return fail('MANAGED_SESSION_EXPIRED', 0, false)
      case 'audience':
        return fail('INVALID_STATE', 0, false)
      case 'input':
      case 'route':
        return fail('INVALID_INPUT', 0, false)
      case 'capability':
        return fail('MANAGED_NOT_AVAILABLE', status, true)
    }
  }

  #entry(identity: Identity): Entry {
    const mark = digest(identity.secret)
    const hit = this.#entries.get(identity.deviceId)
    if (hit && hit.mark === mark) {
      this.#entries.delete(identity.deviceId)
      this.#entries.set(identity.deviceId, hit)
      return hit
    }
    return this.#remember(identity.deviceId, mark, installationKey(identity.secret, identity.deviceId))
  }

  /** One ManagedTransport per identity, kept for its one-use nonce memory. */
  #remember(deviceId: string, mark: string, key: InstallationKey): Entry {
    const transport = new ManagedTransport({
      origin: this.origin,
      key,
      timeoutMs: this.#timeoutMs,
      now: this.#now,
      onDispatch: signal => {
        if (!signal) return
        this.#observers.get(signal)?.(NONCE_TTL_MS)
        this.#dispatched.add(signal)
      }
    })
    const entry: Entry = { mark, key, transport }
    this.#entries.delete(deviceId)
    this.#entries.set(deviceId, entry)
    while (this.#entries.size > MAX_IDENTITIES) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
    return entry
  }
}
