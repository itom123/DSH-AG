// Managed Harness v1 device lifecycle controller (desktop main process, portable Node TypeScript).
//
// One managed installation is fixed to one employee. The controller owns pairing, PIN setup/sign-in/reset,
// access refresh, heartbeat/presence cutoff, lock / sign-out / disconnect and their server retirement. It
// never touches personal-mode identity, grants or owner APIs. Everything platform-specific is injected:
// transport, protected storage, clock, the installation signer (Ed25519 proof helper owned elsewhere) and
// the engine gate. Secrets (PIN, invitation, poll secret) live only in the call that needs them; device and
// refresh credentials live only in protected storage and memory; nothing secret reaches status or events.
//
// All credential use stays in main. Proof alone creates challenges, signatures and exact bytes.
// Login, lock and sign-out share a serial queue, a durable pre-dispatch barrier and a monotonic
// nonce window. The wall clock provides display and server-time hints only.

import { createHash } from 'node:crypto'
import type { LocalStore } from '../storage.ts'
import type { McpScope } from '../mcp-records.ts'
import { installationKey } from './keys.ts'
import { allowance } from './allowance.ts'
import { readStrictJson } from './quota/strict-json.ts'
import {
  DEVICE_ROUTES,
  HEARTBEAT_MS,
  NONCE_TTL_MS,
  POLL_MIN_MS,
  PRESENCE_CUTOFF_MS,
  PROTOCOL,
  hasForbiddenField,
  isDeviceId,
  isGroupId,
  isPin,
  isPlainObject,
  isPublicKey,
  isToken,
  isUuid,
  parseCatalogue,
  parseQuota,
  readEnrollment,
  readLabel,
  readOk,
  readPolicy,
  readRequestStatus,
  readSession,
  readTicket
} from './deps.ts'
import type { DeviceOperation, GatewayOperation, Policy, SafeCode, SessionGrant, Ticket } from './deps.ts'
import type { Installation } from './keys.ts'
import type {
  Failure,
  GateReason,
  ManagedEvent,
  ManagedStatus,
  Outcome,
  Phase,
  RequestOutcome,
  Revocation,
  SessionBinding,
  SessionView
} from './status.ts'
import type { ManagedWire } from './wire-port.ts'

export type { Installation } from './keys.ts'
export type {
  Failure,
  GateReason,
  ManagedEvent,
  ManagedStatus,
  OperationName,
  Outcome,
  Phase,
  RequestOutcome,
  Revocation,
  SessionBinding,
  SessionView
} from './status.ts'

// ---------------------------------------------------------------------------------------------------------
// Injected surfaces

/** One opaque record in the platform's protected credential store (Electron safeStorage, Keychain…). */
export type ProtectedStore = {
  available(): Promise<boolean>
  read(): Promise<string | null>
  write(value: string): Promise<void>
  clear(): Promise<void>
}

export type Clock = {
  /** Wall-clock epoch milliseconds: server timestamps, persisted hints and display. Never proof of elapsed time. */
  now(): number
  /** Monotonic milliseconds: every elapsed-time decision (nonce quiet windows, presence cutoff). */
  monotonic(): number
  /** One-shot timer; returns a cancel function. */
  setTimer(ms: number, run: () => void): () => void
}

export type EngineGate = {
  /** Synchronously stop new local work, credential use, IPC and protected UI. Idempotent. */
  gate(reason: GateReason): void
  /** A new policy revision on an otherwise unchanged live session requires a directory refresh. */
  open(view: SessionView, reason?: 'policy'): void
}

/** Main process only: the screened device JSON is handed to quota's parsers, never to a renderer as is. */
export type DeviceRead = { ok: true; json: unknown; binding: SessionBinding } | Failure
export type PairingInput = {
  invitation: string
  alias: string
  hostname: string
  os: 'windows' | 'macos'
  appVersion: string
}
export type GatewayRequest = {
  /** Main-process only. No arbitrary headers or client-supplied scope. */
  language?: 'zh' | 'en'
  /** Recheck the local catalogue after the asynchronous proof, before sending. */
  canDispatch?: () => boolean
  /** chat: exact JSON bytes or text, sent verbatim; images: imageRequestBody(); models: none. */
  body?: Uint8Array | string | undefined
  /** text/event-stream for chat streaming only. Default application/json. */
  accept?: 'application/json' | 'text/event-stream' | undefined
  /** Caller deadline or cancel: the gateway request has no built-in deadline. */
  signal?: AbortSignal | undefined
}
/** One gateway answer: a 200 of the requested media type, body unread. Main process only. */
export type GatewayGrant = {
  ok: true
  /** Consume or cancel the body (through the managed reply filter), then call release(). */
  response: Response
  /** Aborted when the session that issued this request is locked, signed out, revoked or replaced. */
  signal: AbortSignal
  /** False once the issuing session is no longer the active one: drop late results. */
  isCurrent(): boolean
  release(): void
}
/** `status` is the HTTP status when a server answered, else 0. Never retried. */
export type GatewayFailure = Failure & { status: number }

export type LifecycleOptions = {
  /** proof's ManagedTransport behind the lifecycle port: the only wire, signer and nonce source. */
  wire: ManagedWire
  store: ProtectedStore
  clock: Clock
  engine: EngineGate
  onStatus?: ((status: ManagedStatus) => void) | undefined
  preserveHistory?: (previous: Omit<SessionBinding, 'epoch'>) => Promise<void>
  onEvent?: ((event: ManagedEvent) => void) | undefined
  requestTimeoutMs?: number | undefined
}

// A device ID may survive an approved key replacement. Only a binding
// actually issued for this enrolment may open its third-party records.
// Keep the partition out of every serializable object, including history.
type Connectors = Partial<Pick<LocalStore, 'mcpScope'>>
const connectorScopes = new WeakMap<
  SessionBinding,
  (store: Connectors, live: () => boolean) => McpScope | undefined
>()
export function employeeMcp(binding: SessionBinding, store: Connectors, live: () => boolean) {
  return connectorScopes.get(binding)?.(store, live)
}

// Persisted record (protected storage). Never holds a PIN, invitation, poll secret or access token.
type Enrolment = {
  reauthorize?: true
  secret: string
  deviceId: string
  deviceToken: string
  employeeId: string
  employeeName: string
  alias: string
  groupId: number
  groupName: string
  pinSet: boolean
  locked: boolean
  /** Highest security/policy versions seen; a lower one is a stale or replayed response. -1 = none yet. */
  security: number
  policy: number
}
type SignInAttempt = {
  aborter: AbortController
  sentDeadline: number
  intent?: Retirement
}

type StoredSession = { refreshToken: string; refreshExpiresAt: number }
/**
 * Narrow retirement: kind and quiet hint only (0 = no unexpired window; > 0 = a window is owed, value = its
 * wall-clock estimate). It reuses the enrolment's device credential.
 */
type Retirement = { kind: 'lock' | 'signout'; quietUntil: number }
/** Purpose-limited disconnect retry authority: only what POST /device/disconnect needs. */
type DisconnectAuthority = { deviceId: string; deviceToken: string; secret: string }
type StoredRecord = {
  v: 1
  enrolment?: Enrolment | undefined
  session?: StoredSession | undefined
  retirement?: Retirement | undefined
  disconnect?: DisconnectAuthority | undefined
}

type Identity = { secret: string; deviceId: string }
type Attempt = {
  recover?: boolean
  replacing?: Enrolment
  kind: 'pairing' | 'pin_reset'
  identity: Identity
  aborter: AbortController
  requestId: string
  pollToken: string
  matchingCode: string
  expiresAt: number
  deadline: number
  pollAfter: number
  polling: boolean
  pollMs: number
  approved: boolean
  cancelled: boolean
}
type CallSpec = {
  operation: Exclude<DeviceOperation, 'challenge'>
  identity: Identity
  bearer?: string | undefined
  body?: Record<string, unknown> | undefined
  signal?: AbortSignal | undefined
  /** After proof, before the final cancellation check and dispatch. */
  beforeDispatch?: (() => Promise<void>) | undefined
  /** Monotonic nonce bound at dispatch. Collecting a sent write's reply
   * stops external cancellation only; the request deadline still applies. */
  onSent?: ((deadline: number, collectReply: () => void) => void) | undefined
}
/**
 * `deadline`: monotonic upper bound of the nonce's server expiry; NaN when the clock could not tell; 0 when the
 * signed request never left (proof never dispatched it), so nothing can land and no window is owed for it.
 */
type CallResult =
  | { kind: 'ok'; json: unknown }
  | { kind: 'fail'; code: SafeCode }
  | { kind: 'lost'; code: SafeCode; deadline: number }

const REQUEST_TIMEOUT_MS = 30_000
/** v1 pairing and reset tickets live at most five minutes, even before a server clock sample. */
const TICKET_TTL_MS = 300_000
/** Refresh access this long before its expiry. */
const REFRESH_LEAD_MS = 60_000
/** Background retry cadence for owed retirements (the contract's heartbeat cadence). */
const RETRY_MS = HEARTBEAT_MS
/** Longest delay Node/Electron timers honour; a larger or NaN delay would fire after 1 ms (a hot loop). */
const MAX_TIMER_MS = 2_147_483_647
/** Presence watchdog period while active: also catches a suspension the monotonic clock did not count. */
const WATCH_MS = 5_000
/** Cap for one nonce quiet window whatever a (contract-violating) server advertises: no endless lockout. */
const QUIET_MAX_MS = 5 * NONCE_TTL_MS
/** Minimum delay of a proactive refresh while still extendable: a stale server-time estimate cannot loop. */
const REFRESH_FLOOR_MS = 30_000

const TERMINAL_REQUEST_CODES: ReadonlySet<SafeCode> = new Set<SafeCode>([
  'MANAGED_REQUEST_EXPIRED',
  'MANAGED_REQUEST_USED',
  'MANAGED_PAIRING_DENIED',
  'MANAGED_OWNER_DENIED',
  'MANAGED_INVALID_REQUEST',
  'MANAGED_NOT_AVAILABLE',
  'MANAGED_DEVICE_REVOKED',
  'MANAGED_REAUTHORIZE_REQUIRED'
])

const ok: { ok: true } = { ok: true }

/** Later of two monotonic deadlines; an unmeasurable one (NaN) keeps the result unmeasurable. */
const later = (a: number, b: number): number => (Number.isNaN(a) || Number.isNaN(b) ? NaN : Math.max(a, b))

export class ManagedLifecycle {
  readonly #wire: ManagedWire
  readonly #preserveHistory: LifecycleOptions['preserveHistory']
  readonly #store: ProtectedStore
  readonly #clock: Clock
  readonly #engine: EngineGate
  readonly #onStatus: ((status: ManagedStatus) => void) | undefined
  readonly #onEvent: ((event: ManagedEvent) => void) | undefined
  readonly #timeoutMs: number

  #record: StoredRecord = { v: 1 }
  #caps: 'unknown' | 'ok' | 'unavailable' | 'offline' = 'unknown'
  #pollMs = POLL_MIN_MS
  #deviceKeys = false
  #checking?: { epoch: number; done: Promise<void> }
  /** Access credential: memory only, re-obtained by refresh after restart. */
  #access: { token: string; expiresAt: number } | undefined
  /** Monotonic send time of the newest successful policy contact for the current session. */
  #contact: number | undefined
  /** Wall-clock time of that send: the watchdog's check for a suspension the monotonic clock missed. */
  #contactWall = NaN
  /** Presence generation: suspend(), resume() and the watchdog void every contact sent before them. */
  #presence = 0
  /**
   * Monotonic deadline of the owed quiet window: 0 = none, NaN = owed but not measurable yet. Read only while
   * a retirement is owed; set wherever one is created, merged or restored.
   */
  #quiet = 0
  /** A retirement send between its durable intent and its recorded outcome: the stored hint is never 0 then. */
  #retiring: AbortController | undefined
  #retirementSent = false
  /** Last raw monotonic reading and the sanitised, never-decreasing elapsed time derived from it. */
  #monoRaw: number | undefined
  #monoNow = 0
  #paused = false
  #pinLocked = false
  #images = false
  /** Server clock minus local wall clock, from the latest server_time. */
  #skew = 0
  #sample?: { at: number; server: number }

  /** Display only. Before the first pair-status response there is no reliable
   * server clock. Neither the renderer clock nor this estimate grants access. */
  displayTime(): number {
    if (!this.#sample || this.#suspended || this.#disposed) return NaN
    return this.#sample.server + this.#mono() - this.#sample.at
  }

  #sampleTime(server: number): void {
    const wall = this.#wall()
    if (Number.isFinite(wall)) this.#skew = server - wall
    this.#sample = { at: this.#mono(), server }
  }
  /** Authority generation. Bumped whenever a session ends or is replaced; late results compare it. */
  #epoch = 0
  readonly #ops = new Set<AbortController>()
  #attempt: Attempt | undefined
  #redeeming: Attempt | undefined
  #signing: SignInAttempt | undefined
  #committing = false
  #suspended = false
  #lockOnStart = false
  #storageFailed = false
  #storedSession = false
  #starting: Promise<ManagedStatus> | undefined
  #signInActive = false
  #refreshing: Promise<boolean> | undefined
  #beating: string | undefined
  #flow = false
  #tail: Promise<unknown> = Promise.resolve()
  #writes: Promise<boolean> = Promise.resolve(true)
  readonly #timers = new Map<string, () => void>()
  #terminal: 'revoked' | 'reauthorize_required' | undefined
  #revocation: Revocation = 'none'
  #lastError: SafeCode | null = null
  #phase: Phase = 'starting'
  #viewKey = ''
  #publishedPolicy?: number
  #started = false
  #disposed = false

  constructor(options: LifecycleOptions) {
    this.#wire = options.wire
    this.#preserveHistory = options.preserveHistory
    this.#store = options.store
    this.#clock = options.clock
    this.#engine = options.engine
    this.#onStatus = options.onStatus
    this.#onEvent = options.onEvent
    this.#timeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
    // Fail closed: nothing runs until an authoritative active session exists.
    this.#safe(() => this.#engine.gate('starting'))
  }

  // -------------------------------------------------------------------------------------------------------
  // Public API

  /** Loads protected state, negotiates fresh capabilities and resumes whatever is owed. */
  start(): Promise<ManagedStatus> {
    if (this.#started || this.#disposed || this.#storageFailed) return Promise.resolve(this.status())
    this.#starting ??= this.#start()
    return this.#starting
  }

  async #start(): Promise<ManagedStatus> {
    let record: StoredRecord | null
    try {
      if (!(await this.#storeAvailable())) throw new Error('managed storage unavailable')
      record = readRecord(await this.#store.read(), this.#wire.origin)
      // Bind an old device-scoped DSH home to its protected owner before
      // policy can retire the credential. No files are opened for display.
      if (record?.enrolment && this.#preserveHistory) {
        const { employeeId, groupId, deviceId } = record.enrolment
        await this.#preserveHistory({ employeeId, groupId, deviceId })
      }
    } catch {
      this.#storageFault('failed')
      return this.status()
    }
    if (this.#disposed) return this.status()
    if (!record) {
      this.#storageFault('invalid')
      return this.status()
    }
    this.#record = record
    this.#storedSession = !!record.session
    if (this.#record.retirement) this.#quiet = this.#restartQuiet(this.#record.retirement.quietUntil)
    if (this.#record.disconnect) this.#revocation = 'pending'
    this.#started = true
    // A lock may have come and gone while protected storage was loading.
    // Retire the restored grant before the first publication or negotiation.
    if (this.#lockOnStart && record.session) await this.lock()
    else this.#apply()
    const presence = this.#presence
    await this.#negotiate()
    if (this.#record.disconnect) {
      await this.#serial(() => this.#disconnectInner())
      return this.status()
    }
    if (record.retirement && this.#record.retirement === record.retirement)
      void this.#serial(() => this.#retireInner())
    if (this.#record.enrolment && this.#record.session) {
      if (this.#absoluteExpired()) this.#dropSession()
      else {
        // A restored or cached record grants nothing until the server confirms policy and the session.
        await this.#heartbeat()
        if (this.#record.session && !this.#access && this.#caps === 'ok') await this.#refresh()
      }
    } else if (this.#record.enrolment && presence === this.#presence) {
      await this.#probe()
    }
    await this.#writes
    this.#apply()
    return this.status()
  }

  status(): ManagedStatus {
    this.#checkPresence()
    // A delayed expiry timer must not keep a matching code or PIN form alive.
    if (this.#attempt?.requestId) this.#ticketLive(this.#attempt)
    const attempt = this.#attempt
    const enrolment =
      attempt?.kind === 'pairing' || this.#phase === 'reauthorize_required'
        ? undefined
        : this.#record.enrolment
    const retirement = this.#record.retirement
    return {
      phase: this.#phase,
      employee: enrolment ? { id: enrolment.employeeId, name: enrolment.employeeName } : null,
      device: enrolment ? { id: enrolment.deviceId, alias: enrolment.alias } : null,
      group: enrolment ? { id: enrolment.groupId, name: enrolment.groupName } : null,
      pinSet: enrolment?.pinSet ?? false,
      pinLocked: this.#pinLocked,
      images: this.#phase === 'active' && this.#images,
      request:
        attempt && attempt.matchingCode
          ? {
              kind: attempt.kind,
              matchingCode: attempt.matchingCode,
              expiresAt: new Date(attempt.expiresAt).toISOString(),
              approved: attempt.approved
            }
          : null,
      retirement: this.#record.disconnect
        ? { kind: 'disconnect', signInAfter: null }
        : retirement
          ? { kind: retirement.kind, signInAfter: this.#signInAfter() }
          : null,
      revocation: this.#revocation,
      lastError: this.#lastError
    }
  }

  /** Company invitation -> pending request with a visible matching code; polling continues in background. */
  get deviceKeys() {
    return this.#deviceKeys
  }
  get canReplace() {
    return (
      this.#deviceKeys &&
      !this.#flow &&
      !this.#attempt &&
      !this.#record.retirement &&
      !this.#record.session &&
      !!this.#record.enrolment &&
      ['locked', 'signed_out', 'reauthorize_required'].includes(this.#phase)
    )
  }
  async startPairing(input: PairingInput): Promise<RequestOutcome> {
    if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
    if (!this.#started || this.#disposed || this.#suspended) return this.#fail('INVALID_STATE')
    const replacing = this.#record.enrolment
    if ((replacing && !this.canReplace) || this.#attempt) return this.#fail('INVALID_STATE')
    if (this.#flow || this.#redeeming) return this.#fail('BUSY')
    const invitation = typeof input?.invitation === 'string' ? input.invitation.trim() : ''
    const alias = readLabel(input?.alias, 80, true)
    const hostname = readLabel(input?.hostname, 80, true)
    const appVersion = readLabel(input?.appVersion, 40, false)
    if (
      !isToken('invitation', invitation) ||
      alias === null ||
      hostname === null ||
      appVersion === null ||
      (input.os !== 'windows' && input.os !== 'macos')
    ) {
      return this.#fail('INVALID_INPUT')
    }
    const preparing = this.#op()
    this.#flow = true
    try {
      if (this.#record.disconnect) {
        // An earlier disconnect must be acknowledged (or explicitly forgotten) before a new identity pairs.
        const flushed = await this.#serial(() => this.#disconnectInner())
        if (preparing.signal.aborted) return this.#fail('CANCELLED')
        if (!flushed.ok) return this.#fail('RETIREMENT_PENDING')
      }
      if (!(await this.#storeAvailable())) return this.#fail('STORAGE_UNAVAILABLE')
      if (preparing.signal.aborted) return this.#fail('CANCELLED')
      const caps = await this.#negotiate(preparing.signal)
      if (preparing.signal.aborted || this.#suspended) return this.#fail('CANCELLED')
      if (!caps.ok) return this.#fail(caps.code)
      if (!this.#deviceKeys) return this.#fail('MANAGED_DEVICE_KEY_UPGRADE_REQUIRED')
      if (
        this.#record.enrolment !== replacing ||
        this.#record.session ||
        this.#record.retirement ||
        this.#record.disconnect ||
        this.#attempt
      )
        return this.#fail('INVALID_STATE')
      let keys: Installation
      try {
        keys = replacing
          ? {
              secret: replacing.secret,
              deviceId: replacing.deviceId,
              publicKey: installationKey(replacing.secret, replacing.deviceId).publicKey
            }
          : await this.#wire.generate()
      } catch {
        return this.#fail('SIGNER_UNAVAILABLE')
      }
      if (preparing.signal.aborted || this.#suspended) return this.#fail('CANCELLED')
      if (
        !isPublicKey(keys?.publicKey) ||
        !isDeviceId(keys.deviceId) ||
        typeof keys.secret !== 'string' ||
        !keys.secret
      ) {
        return this.#fail('SIGNER_UNAVAILABLE')
      }
      // Only a signed-out, still-bound installation may request a targeted rotation.
      // The existing enrolment stays intact until the approved replacement is received.
      const attempt = this.#newAttempt('pairing', keys)
      if (replacing) attempt.replacing = replacing
      this.#attempt = attempt
      this.#terminal = undefined
      this.#revocation = 'none'
      this.#lastError = null
      this.#apply()
      const result = await this.#call({
        operation: 'pair-start',
        identity: keys,
        body: {
          invitation,
          public_key: keys.publicKey,
          client_protocol: PROTOCOL,
          device_key_version: 2,
          alias,
          hostname,
          os: input.os,
          app_version: appVersion
        },
        signal: attempt.aborter.signal
      })
      if (this.#attempt !== attempt) return this.#fail('CANCELLED')
      const ticket = result.kind === 'ok' ? readTicket(result.json) : null
      if (!ticket) {
        this.#finishAttempt(attempt, result.kind === 'ok' ? 'UNEXPECTED_RESPONSE' : result.code)
        return this.#fail(result.kind === 'ok' ? 'UNEXPECTED_RESPONSE' : result.code)
      }
      return this.#openTicket(attempt, ticket)
    } finally {
      this.#release(preparing)
      this.#flow = false
    }
  }

  /** Stops polling and forgets the request. A redeem already in flight is isolated, never adopted. */
  cancelPairing(): void {
    const attempt = this.#attempt
    if (attempt?.kind !== 'pairing') return
    attempt.cancelled = true
    this.#finishAttempt(attempt, 'CANCELLED')
  }

  /** First PIN for this employee (compare-and-set across devices). Never signs in automatically. */
  async setInitialPin(pin: string): Promise<Outcome> {
    if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
    if (this.#disposed || this.#suspended) return this.#fail('INVALID_STATE')
    if (!isPin(pin)) return this.#fail('INVALID_PIN_FORMAT')
    const enrolment = this.#record.enrolment
    if (
      !this.#started ||
      !enrolment ||
      enrolment.reauthorize ||
      enrolment.pinSet ||
      this.#record.session ||
      this.#attempt
    ) {
      return this.#fail('INVALID_STATE')
    }
    if (this.#flow) return this.#fail('BUSY')
    const preparing = this.#op()
    this.#flow = true
    try {
      const caps = await this.#negotiate(preparing.signal)
      if (preparing.signal.aborted || this.#suspended) return this.#fail('CANCELLED')
      if (!caps.ok) return this.#fail(caps.code)
      const current = this.#record.enrolment
      if (!current || current.deviceId !== enrolment.deviceId || current.pinSet || this.#record.session) {
        return this.#fail('INVALID_STATE')
      }
      const result = await this.#call({
        operation: 'pin-set',
        identity: current,
        bearer: current.deviceToken,
        body: { pin },
        signal: preparing.signal,
        // After dispatch, reconcile the one reply even if the screen locks.
        // A challenge that was still pending at lock must never send a PIN.
        onSent: () => this.#release(preparing)
      })
      if (preparing.signal.aborted || this.#disposed) return this.#fail('CANCELLED')
      if (this.#record.enrolment?.deviceId !== current.deviceId) return this.#fail('CANCELLED')
      if (result.kind === 'ok' && readOk(result.json)) {
        this.#setEnrolment({ pinSet: true })
        if (!(await this.#writes)) return this.#fail('STORAGE_UNAVAILABLE')
        this.#lastError = null
        this.#apply()
        return ok
      }
      if (result.kind === 'fail' && result.code === 'MANAGED_REVISION_CONFLICT') {
        // Another approved computer set the PIN first; the existing PIN is kept and used here too.
        this.#setEnrolment({ pinSet: true })
        if (!(await this.#writes)) return this.#fail('STORAGE_UNAVAILABLE')
        this.#apply()
        return this.#fail(result.code)
      }
      if (result.kind === 'fail') {
        this.#authoritative(result.code)
        return this.#fail(result.code)
      }
      if (result.kind === 'lost') void this.#probe()
      return this.#fail(result.kind === 'ok' ? 'UNEXPECTED_RESPONSE' : result.code)
    } finally {
      this.#release(preparing)
      this.#flow = false
    }
  }

  /**
   * PIN sign-in with installation proof. Owed lock/sign-out retirement is flushed first (and must have
   * outlived every earlier request's nonce) so a delayed retirement cannot kill the session issued here.
   */
  async signIn(pin: string): Promise<Outcome> {
    if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
    if (this.#disposed || this.#suspended) return this.#fail('INVALID_STATE')
    if (!isPin(pin)) return this.#fail('INVALID_PIN_FORMAT')
    const enrolment = this.#record.enrolment
    if (
      !this.#started ||
      !enrolment ||
      enrolment.reauthorize ||
      !enrolment.pinSet ||
      this.#record.session ||
      this.#record.disconnect ||
      this.#attempt
    ) {
      return this.#fail('INVALID_STATE')
    }
    if (this.#flow) return this.#fail('BUSY')
    this.#flow = true
    this.#signInActive = true
    try {
      const epoch = this.#epoch
      const outcome = await this.#serial(async (): Promise<Outcome> => {
        // A lock, sign-out or disconnect at any stage before the PIN leaves cancels this sign-in.
        if (epoch !== this.#epoch) return { ok: false, code: 'CANCELLED' }
        const retired = await this.#retireInner()
        if (epoch !== this.#epoch) return { ok: false, code: 'CANCELLED' }
        if (!retired.ok) return retired
        const caps = await this.#negotiate()
        if (epoch !== this.#epoch) return { ok: false, code: 'CANCELLED' }
        if (!caps.ok) return { ok: false, code: caps.code }
        const current = this.#record.enrolment
        if (
          !current ||
          current.deviceId !== enrolment.deviceId ||
          this.#record.session ||
          this.#record.disconnect ||
          this.#attempt
        ) {
          return { ok: false, code: 'INVALID_STATE' }
        }
        const kind = current.locked ? 'lock' : 'signout'
        const signing: SignInAttempt = { aborter: new AbortController(), sentDeadline: 0 }
        this.#signing = signing
        const result = await this.#call({
          operation: 'pin-signin',
          identity: current,
          bearer: current.deviceToken,
          body: { pin },
          signal: signing.aborter.signal,
          beforeDispatch: async () => {
            if (this.#signing !== signing) throw new Error('cancelled')
            // The only new persisted data is an owed retirement. Every concurrent write
            // includes this overlay until this attempt has a determinate outcome.
            signing.intent = { kind, quietUntil: 1 }
            if (!(await this.#persist()) || this.#signing !== signing) throw new Error('login not armed')
          },
          onSent: deadline => {
            if (!signing.intent || this.#signing !== signing) throw new Error('login not armed')
            signing.sentDeadline = deadline
          }
        })
        if (this.#storageFailed) return { ok: false, code: 'STORAGE_UNAVAILABLE' }
        if (this.#signing !== signing) return { ok: false, code: 'CANCELLED' }
        this.#signing = undefined
        if (result.kind === 'lost' && result.deadline !== 0) {
          this.#mergeRetirement(kind, result.deadline)
          return { ok: false, code: result.code }
        }
        if (result.kind !== 'ok') {
          if (result.code === 'MANAGED_PIN_LOCKED') this.#pinLocked = true
          else if (result.code === 'MANAGED_PIN_REQUIRED') {
            this.#setEnrolment({ pinSet: false })
            this.#apply()
          } else if (result.kind === 'fail') this.#authoritative(result.code)
          // A definitive denial or a proven pre-dispatch loss owes no quiet window.
          if (signing.intent && this.#record.enrolment && !(await this.#persist()))
            return { ok: false, code: 'STORAGE_UNAVAILABLE' }
          return { ok: false, code: result.code }
        }
        const grant = readSession(result.json)
        if (
          !grant ||
          !this.#sameIdentity(grant) ||
          [grant.alias, grant.employeeName, grant.groupName].some(label => label.includes(pin))
        ) {
          // A session may exist server-side that this device will not adopt: retire it before reuse.
          this.#mergeRetirement(kind, 0)
          return { ok: false, code: 'UNEXPECTED_RESPONSE' }
        }
        return this.#adoptSession(grant)
      })
      if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
      if (!outcome.ok) return this.#fail(outcome.code, outcome.retryAfterMs)
      if (!this.#record.session || this.#disposed) return this.#fail('CANCELLED')
      const issued = this.#epoch
      await this.#heartbeat()
      if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
      if (issued !== this.#epoch) return this.#fail(this.#terminal ? this.#gateCode() : 'CANCELLED')
      return ok
    } finally {
      this.#signInActive = false
      this.#flow = false
    }
  }

  /** Abandons a PIN sign-in at any stage; a session it may still create is retired before the next one. */
  cancelSignIn(): void {
    if (!this.#signInActive) return
    if (this.#record.session) {
      void this.#endSession('signout')
      return
    }
    const signing = this.#signing
    this.#bump()
    // 0 = the PIN never left; NaN = it left while the clock could not date its nonce (still owed).
    if (signing && signing.sentDeadline !== 0) {
      this.#mergeRetirement(this.#record.enrolment?.locked ? 'lock' : 'signout', signing.sentDeadline)
    } else if (signing?.intent) void this.#persist()
    this.#lastError = 'CANCELLED'
    this.#apply()
  }

  /** Requests an owner-approved PIN reset; polls the request at the contract cadence. */
  async requestPinReset(): Promise<RequestOutcome> {
    if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
    if (this.#disposed || this.#suspended) return this.#fail('INVALID_STATE')
    const enrolment = this.#record.enrolment
    if (
      !this.#started ||
      !enrolment ||
      enrolment.reauthorize ||
      !enrolment.pinSet ||
      this.#record.session ||
      this.#record.disconnect ||
      this.#attempt
    ) {
      return this.#fail('INVALID_STATE')
    }
    if (this.#flow) return this.#fail('BUSY')
    const preparing = this.#op()
    this.#flow = true
    try {
      const caps = await this.#negotiate(preparing.signal)
      if (preparing.signal.aborted || this.#suspended) return this.#fail('CANCELLED')
      if (!caps.ok) return this.#fail(caps.code)
      const current = this.#record.enrolment
      if (!current || current.deviceId !== enrolment.deviceId || this.#record.session || this.#attempt) {
        return this.#fail('INVALID_STATE')
      }
      const attempt = this.#newAttempt('pin_reset', current)
      this.#attempt = attempt
      this.#lastError = null
      this.#apply()
      const result = await this.#call({
        operation: 'pin-reset',
        identity: current,
        bearer: current.deviceToken,
        body: {},
        signal: attempt.aborter.signal
      })
      if (this.#attempt !== attempt) return this.#fail('CANCELLED')
      const ticket = result.kind === 'ok' ? readTicket(result.json) : null
      if (!ticket) {
        const code = result.kind === 'ok' ? 'UNEXPECTED_RESPONSE' : result.code
        this.#finishAttempt(attempt, code)
        if (result.kind === 'fail') this.#authoritative(result.code)
        await this.#checking?.done
        await this.#writes
        return this.#fail(code)
      }
      return this.#openTicket(attempt, ticket)
    } finally {
      this.#release(preparing)
      this.#flow = false
    }
  }

  /** Sets the new PIN under an approved reset. Deliberately does not sign in: a normal sign-in follows. */
  async setResetPin(pin: string): Promise<Outcome> {
    if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
    if (this.#disposed || this.#suspended) return this.#fail('INVALID_STATE')
    if (!isPin(pin)) return this.#fail('INVALID_PIN_FORMAT')
    const attempt = this.#attempt
    const enrolment = this.#record.enrolment
    if (!enrolment || attempt?.kind !== 'pin_reset' || !attempt.approved) return this.#fail('INVALID_STATE')
    if (this.#flow || attempt.polling) return this.#fail('BUSY')
    if (!this.#ticketLive(attempt)) return this.#fail('MANAGED_REQUEST_EXPIRED')
    if (!Number.isFinite(this.displayTime())) return this.#fail('INVALID_STATE')
    const presence = this.#presence
    const epoch = this.#epoch
    this.#cancelTimer('poll')
    this.#flow = true
    try {
      const result = await this.#call({
        operation: 'pin-set',
        identity: enrolment,
        bearer: enrolment.deviceToken,
        body: { pin, request_id: attempt.requestId, poll_token: attempt.pollToken },
        signal: attempt.aborter.signal,
        onSent: (_, collectReply) => {
          this.#requireTicket(attempt)
          if (presence !== this.#presence) throw new Error('stale approval')
          collectReply()
        }
      })
      if (this.#attempt !== attempt) {
        // A real acknowledgement can race a local cancellation. Reconcile
        // only the same installation; never restore the ticket or sign in.
        if (
          epoch === this.#epoch &&
          this.#record.enrolment?.deviceId === enrolment.deviceId &&
          result.kind === 'ok' &&
          readOk(result.json)
        )
          this.#pinLocked = false
        return this.#fail('CANCELLED')
      }
      if (result.kind === 'ok' && readOk(result.json)) {
        this.#clearAttempt(attempt)
        this.#pinLocked = false
        this.#setEnrolment({ pinSet: true })
        if (!(await this.#writes)) return this.#fail('STORAGE_UNAVAILABLE')
        this.#lastError = null
        this.#apply()
        return ok
      }
      if (result.kind === 'fail') {
        if (
          result.code === 'MANAGED_REQUEST_EXPIRED' ||
          result.code === 'MANAGED_REQUEST_USED' ||
          result.code === 'MANAGED_OWNER_DENIED'
        ) {
          this.#finishAttempt(attempt, result.code)
        } else {
          this.#authoritative(result.code)
        }
        return this.#fail(result.code)
      }
      // Lost: the PIN may or may not be set. Keep the approval; a retry answers REQUEST_USED if it landed.
      return this.#fail(result.kind === 'ok' ? 'UNEXPECTED_RESPONSE' : result.code)
    } finally {
      this.#flow = false
      if (this.#attempt === attempt && !this.#sample) this.#schedulePoll(attempt)
    }
  }

  cancelPinReset(): void {
    const attempt = this.#attempt
    if (attempt?.kind === 'pin_reset') this.#finishAttempt(attempt, 'CANCELLED')
  }

  /** Gates immediately, keeps the installation, and owes a server lock before the next PIN sign-in. */
  lock(): Promise<Outcome> {
    return this.#endSession('lock')
  }

  /** Gates immediately, clears employee session state, keeps the installation registration. */
  signOut(): Promise<Outcome> {
    return this.#endSession('signout')
  }

  /**
   * Removes usable local authority immediately and keeps only purpose-limited, protected retry authority
   * until the server acknowledges revocation. New owner pairing is required afterwards.
   */
  async disconnect(): Promise<Outcome> {
    if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
    if (this.#disposed) return this.#fail('INVALID_STATE')
    const enrolment = this.#record.enrolment
    if (!this.#started) return this.#fail('INVALID_STATE')
    if (!enrolment) {
      if (this.#attempt?.kind === 'pairing') this.cancelPairing()
      return this.#record.disconnect ? ok : this.#fail('INVALID_STATE')
    }
    this.#safe(() => this.#engine.gate('disconnect_pending'))
    this.#bump()
    this.#abandonAttempt()
    this.#clearSessionMemory()
    this.#cancelTimer('retire')
    this.#revocation = 'pending'
    this.#record = {
      v: 1,
      disconnect: {
        deviceId: enrolment.deviceId,
        deviceToken: enrolment.deviceToken,
        secret: enrolment.secret
      }
    }
    this.#apply()
    if (!(await this.#persist())) return this.#fail('STORAGE_UNAVAILABLE')
    void this.#serial(() => this.#disconnectInner())
    return ok
  }

  /** Explicit escape hatch: discard unacknowledged retry authority; status keeps saying "unconfirmed". */
  async forgetPendingDisconnect(): Promise<Outcome> {
    if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
    if (this.#disposed || this.#suspended) return this.#fail('INVALID_STATE')
    if (!this.#record.disconnect) return this.#fail('INVALID_STATE')
    this.#cancelTimer('disconnect')
    this.#revocation = 'unconfirmed'
    this.#record = { v: 1 }
    this.#apply()
    if (!(await this.#persist())) return this.#fail('STORAGE_UNAVAILABLE')
    return ok
  }

  /** Retries owed lock/sign-out retirement now (it also retries in the background). */
  flushRetirement(): Promise<Outcome> {
    return this.#serial(() => (this.#record.disconnect ? this.#disconnectInner() : this.#retireInner()))
  }

  /**
   * Ordinary sleep gates until fresh policy. Screen lock also retires a retained session and cancels
   * setup work, even when capabilities are unavailable or the store has not yet returned.
   */
  suspend(screenLocked = false): void {
    if (this.#disposed) return
    this.#sample = undefined
    this.#suspended = true
    this.#voidPresence()
    this.#cancelTimer('poll')
    if (screenLocked) {
      // Availability and the displayed phase say nothing about a refresh
      // grant. Preserve registration and any existing retirement obligation.
      if (!this.#started) this.#lockOnStart = true
      if (this.#record.session) {
        void this.lock()
        return
      }
      this.#abortOperations()
      this.cancelPairing()
      this.cancelPinReset()
    }
    this.cancelSignIn()
    this.#apply()
  }

  /** Main process: call on powerMonitor 'resume' (and after a system clock change). Re-validates at once. */
  resume(): void {
    if (this.#disposed) return
    this.#sample = undefined
    this.#suspended = false
    this.#voidPresence()
    this.#apply()
    if (this.#attempt) this.#schedulePoll(this.#attempt)
    else if (this.#record.session) void this.#heartbeat()
    else if (this.#caps === 'unavailable' && this.#record.enrolment) void this.#negotiate()
  }

  /** An SSE hint is never a retirement command. Check current device policy
   * once, without rotating or replaying a model request. */
  async revalidate(): Promise<void> {
    if (!this.#started || this.#suspended || this.#disposed || this.#storageFailed) return
    if (this.#record.disconnect || this.#record.retirement) {
      await this.flushRetirement()
    } else if (this.#record.session) await this.#heartbeat()
    else if (!this.#flow && this.#attempt?.approved && !this.#attempt.polling && !this.#sample) {
      // Manual refresh may recover server time from this installation's
      // signed policy before the next legal poll. It cannot approve a reset.
      await this.#probe(this.#attempt)
    } else if (!this.#flow && !this.#attempt) {
      const presence = this.#presence
      const caps = await this.#negotiate()
      if (caps.ok && presence === this.#presence) await this.#probe()
    }
  }

  /**
   * One managed gateway request (GET /v1/models, POST /v1/chat/completions or POST /v1/images/generations)
   * sent by proof's transport: single-flight refresh if due, fresh nonce, proof over the /v1 path and the
   * exact body, hga1 bearer. Aborted on lock/sign-out/revoke/replacement; a late failure from an old session
   * changes nothing; never retries (a retry is a new call).
   */
  async gateway(op: GatewayOperation, request: GatewayRequest = {}): Promise<GatewayGrant | GatewayFailure> {
    if (op !== 'models' && op !== 'chat' && op !== 'images')
      return { ok: false, code: 'INVALID_INPUT', status: 0 }
    const epoch = this.#epoch
    const presence = this.#presence
    const access = await this.#usableAccess(epoch)
    if (!access.ok) return { ...access, status: 0 }
    if (presence !== this.#presence || !this.#current(epoch))
      return { ok: false, code: 'CANCELLED', status: 0 }
    if (op === 'images' && !this.#images) return { ok: false, code: 'MANAGED_MODEL_UNAVAILABLE', status: 0 }
    const enrolment = this.#record.enrolment as Enrolment
    const token = (this.#access as { token: string }).token
    const aborter = this.#op()
    const relay = () => aborter.abort()
    const caller = request.signal
    caller?.addEventListener('abort', relay, { once: true })
    if (caller?.aborted) aborter.abort()
    let released = false
    const release = () => {
      if (released) return
      released = true
      this.#release(aborter)
      caller?.removeEventListener('abort', relay)
    }
    // Entry points re-check presence (time guard): a late cutoff timer must not leave stale authority usable.
    const isCurrent = () => {
      this.#checkPresence()
      return (
        epoch === this.#epoch &&
        presence === this.#presence &&
        this.#phase === 'active' &&
        !aborter.signal.aborted
      )
    }
    const result = await this.#wire.gateway({
      identity: enrolment,
      op,
      bearer: token,
      body: request.body,
      accept: request.accept,
      language: request.language,
      signal: aborter.signal,
      canDispatch: () => isCurrent() && (op !== 'images' || this.#images) && (request.canDispatch?.() ?? true)
    })
    if (!result.ok) {
      const live = isCurrent()
      // Decide before reacting. A valid refusal may itself retire this epoch.
      const current = epoch === this.#epoch && presence === this.#presence
      release()
      // A late failure from a replaced session must not change the current one.
      if (live) this.#accessFailure(result.code, token)
      return { ok: false, code: current ? result.code : 'CANCELLED', status: result.status }
    }
    if (!isCurrent()) {
      release()
      void result.response.body?.cancel().catch(() => undefined)
      return { ok: false, code: 'CANCELLED', status: 0 }
    }
    return { ok: true, response: result.response, signal: aborter.signal, isCurrent, release }
  }

  /** GET /device/quota or /device/models for the active session; screened JSON plus its session binding. */
  async readDevice(kind: 'quota' | 'models' | 'allowance', cancel?: AbortSignal): Promise<DeviceRead> {
    if (kind === 'allowance' && !this.#deviceKeys) return { ok: false, code: 'MANAGED_NOT_AVAILABLE' }
    const epoch = this.#epoch
    const presence = this.#presence
    const access = await this.#usableAccess(epoch)
    if (!access.ok) return access
    if (cancel?.aborted || presence !== this.#presence || !this.#current(epoch))
      return { ok: false, code: 'CANCELLED' }
    const enrolment = this.#record.enrolment as Enrolment
    const token = (this.#access as { token: string }).token
    const binding = this.binding()
    if (!binding) return { ok: false, code: 'CANCELLED' }
    const aborter = this.#op()
    try {
      const result = await this.#call({
        operation: kind,
        identity: enrolment,
        bearer: token,
        signal: cancel ? AbortSignal.any([aborter.signal, cancel]) : aborter.signal
      })
      if (cancel?.aborted || presence !== this.#presence || !this.#current(epoch))
        return { ok: false, code: 'CANCELLED' }
      if (result.kind === 'ok') {
        const parse = kind === 'quota' ? parseQuota : parseCatalogue
        if (
          !isPlainObject(result.json) ||
          hasForbiddenField(result.json) ||
          !(kind === 'allowance'
            ? allowance(result.json, binding)
            : parse(result.json, { requestedFor: binding, current: binding }).ok)
        ) {
          if (kind === 'allowance') return { ok: false, code: 'UNEXPECTED_RESPONSE' }
          this.#accessFailure('UNEXPECTED_RESPONSE', token)
          return { ok: false, code: 'UNEXPECTED_RESPONSE' }
        }
        return { ok: true, json: result.json, binding }
      }
      if (result.kind === 'fail') this.#accessFailure(result.code, token)
      return { ok: false, code: result.code }
    } finally {
      this.#release(aborter)
    }
  }

  /** The current session's binding for quota's stale guard, or null unless a session is active. */
  binding(): SessionBinding | null {
    this.#checkPresence()
    if (this.#disposed || this.#storageFailed) return null
    const enrolment = this.#record.enrolment
    if (this.#phase !== 'active' || !enrolment) return null
    const binding = {
      employeeId: enrolment.employeeId,
      groupId: enrolment.groupId,
      deviceId: enrolment.deviceId,
      epoch: this.#epoch
    }
    const epoch = this.#epoch
    const scope = createHash('sha256')
      .update(JSON.stringify(['managed-mcp-v1', binding.employeeId, binding.deviceId, enrolment.deviceToken]))
      .digest('hex')
    connectorScopes.set(binding, (store, live) =>
      store.mcpScope?.(
        'managed',
        scope,
        () =>
          epoch === this.#epoch &&
          this.#phase === 'active' &&
          !this.#disposed &&
          !this.#storageFailed &&
          live()
      )
    )
    return binding
  }

  /** Additional upper bounds only. These never extend presence or refresh a grant. */
  catalogueClock() {
    const tick = this.#mono()
    const now = this.displayTime()
    const until = Math.min(this.#access?.expiresAt ?? 0, this.#record.session?.refreshExpiresAt ?? 0)
    const limit =
      this.#publishedPolicy === this.#record.enrolment?.policy
        ? Math.min((this.#contact ?? -Infinity) + PRESENCE_CUTOFF_MS, tick + (until - now))
        : -Infinity
    return { tick, now, limit }
  }

  /** One invalidation per snapshot, without polling or making a request. */
  onCatalogueExpiry(delay: number, expire: () => void) {
    return this.#clock.setTimer(Math.max(1, Math.ceil(delay)), expire)
  }

  /** Await after dispose, before handing the same store to a replacement controller. */
  async storageSettled(): Promise<boolean> {
    return (await this.#writes) && !this.#storageFailed
  }

  /** Stops timers and in-flight work (application quit). Protected state stays as persisted. */
  dispose(): void {
    if (this.#disposed) return
    if (this.#signInActive) this.cancelSignIn()
    this.#disposed = true
    for (const cancel of this.#timers.values()) cancel()
    this.#timers.clear()
    this.#bump()
    this.#attempt?.aborter.abort()
    this.#attempt = undefined
    this.#access = undefined
    this.#phase = 'starting'
    this.#safe(() => this.#engine.gate('starting'))
  }

  // -------------------------------------------------------------------------------------------------------
  // Session lifecycle

  async #endSession(kind: 'lock' | 'signout'): Promise<Outcome> {
    const enrolment = this.#record.enrolment
    if (this.#storageFailed) return this.#fail('STORAGE_UNAVAILABLE')
    if (this.#disposed || !this.#started || !enrolment || this.#record.disconnect)
      return this.#fail('INVALID_STATE')
    // Gate first, synchronously, before any await or network call.
    this.#safe(() => this.#engine.gate(kind === 'lock' ? 'locked' : 'signed_out'))
    const staleLogin = this.#signing?.sentDeadline ?? 0
    const owed = !!this.#record.session || staleLogin !== 0 || !!this.#record.retirement
    this.#bump()
    this.#abandonAttempt()
    this.#clearSessionMemory()
    const prior = this.#record.retirement
    if (owed) this.#quiet = later(prior ? this.#quiet : 0, staleLogin)
    const retirement: Retirement | undefined = owed ? { kind, quietUntil: this.#persistedQuiet() } : undefined
    // Refresh material is deleted now; the retirement reuses the device credential and owns no secret.
    this.#record = {
      ...this.#record,
      enrolment: { ...enrolment, locked: kind === 'lock' },
      session: undefined,
      retirement
    }
    this.#apply()
    if (!(await this.#persist())) return this.#fail('STORAGE_UNAVAILABLE')
    if (retirement) void this.#serial(() => this.#retireInner())
    return ok
  }

  async #adoptSession(grant: SessionGrant): Promise<Outcome> {
    this.#bump()
    const refreshExpiresAt = grant.refreshExpiresAt
    const issued = this.#epoch
    this.#contact = undefined
    this.#paused = false
    this.#pinLocked = false
    this.#lastError = null
    const enrolment = this.#record.enrolment as Enrolment
    this.#record = {
      ...this.#record,
      enrolment: {
        ...enrolment,
        locked: false,
        employeeName: grant.employeeName,
        alias: grant.alias,
        groupName: grant.groupName
      },
      session: { refreshToken: grant.refreshToken, refreshExpiresAt }
    }
    // No live credential or heartbeat until the protected replacement commits. A lock
    // arriving while it writes has already gated and enqueued its own later snapshot.
    this.#committing = true
    try {
      if (!(await this.#persist())) return { ok: false, code: 'STORAGE_UNAVAILABLE' }
      if (issued !== this.#epoch || this.#disposed || !this.#record.session)
        return { ok: false, code: 'CANCELLED' }
      this.#access = { token: grant.accessToken, expiresAt: Math.min(grant.expiresAt, refreshExpiresAt) }
      this.#scheduleRefresh()
      this.#apply()
      return ok
    } finally {
      this.#committing = false
    }
  }

  /** Server-side end of the session (expired, reset, locked PIN, absolute expiry): nothing to retire. */
  #dropSession(): void {
    this.#bump()
    this.#clearSessionMemory()
    if (this.#record.session) {
      this.#record = { ...this.#record, session: undefined }
      void this.#persist()
    }
    this.#apply()
  }

  #clearSessionMemory(): void {
    this.#access = undefined
    this.#contact = undefined
    this.#paused = false
    this.#cancelTimer('heartbeat')
    this.#cancelTimer('refresh')
    this.#cancelTimer('cutoff')
  }

  /** Device revoked or key/security epoch replaced: wipe all managed authority; new pairing required. */
  #terminate(kind: 'revoked' | 'reauthorize_required'): void {
    this.#safe(() => this.#engine.gate(kind))
    this.#bump()
    this.#abandonAttempt()
    this.#clearSessionMemory()
    for (const name of ['retire', 'disconnect', 'poll']) this.#cancelTimer(name)
    this.#images = false
    this.#pinLocked = false
    this.#terminal = kind
    this.#record = { v: 1 }
    void this.#persist()
    this.#apply()
  }

  /** Reaction to an authoritative server code from any device-credential operation. */
  #authoritative(code: SafeCode): void {
    if (
      this.#deviceKeys &&
      this.#record.enrolment &&
      (code === 'MANAGED_DEVICE_REVOKED' || code === 'MANAGED_REAUTHORIZE_REQUIRED')
    ) {
      // Stop spending immediately. A failed session or device credential
      // alone cannot tell us that this installation was permanently retired.
      this.#lastError = 'MANAGED_ACCESS_UNAVAILABLE'
      if (this.#record.session) this.#dropSession()
      void this.#confirmBinding()
      return
    }
    switch (code) {
      case 'UNEXPECTED_RESPONSE':
        // Preserve the protected pairing. Neither a malformed error nor an
        // invalid success can keep old policy contact usable. Only the next
        // authenticated heartbeat can open a new engine.
        this.#voidPresence()
        this.#lastError = code
        this.#apply()
        return
      case 'MANAGED_DEVICE_REVOKED':
        this.#terminate('revoked')
        return
      case 'MANAGED_REAUTHORIZE_REQUIRED':
        this.#terminate('reauthorize_required')
        return
      case 'MANAGED_PIN_REQUIRED':
      case 'MANAGED_PIN_LOCKED':
        if (code === 'MANAGED_PIN_LOCKED') this.#pinLocked = true
        this.#lastError = code
        if (this.#record.session) this.#dropSession()
        else this.#apply()
        return
      case 'MANAGED_EMPLOYEE_PAUSED':
        this.#paused = true
        this.#lastError = code
        this.#apply()
        return
      case 'MANAGED_NOT_AVAILABLE':
        // Not a sign-out instruction: gate, keep every credential, renegotiate later.
        this.#caps = 'unavailable'
        // Successful anonymous negotiation cannot restore a refused policy contact.
        this.#voidPresence()
        this.#lastError = code
        this.#apply()
        return
      default:
        this.#lastError = code
    }
  }

  /** Reaction to an hga1-scoped failure that belongs to the current session token. */
  #accessFailure(code: SafeCode, token: string): void {
    if (this.#access?.token !== token) return
    if (code === 'MANAGED_ACCESS_UNAVAILABLE' && this.#deviceKeys) {
      void this.#confirmBinding()
      return
    }
    if (code === 'UNEXPECTED_RESPONSE') return this.#authoritative(code)
    if (code === 'MANAGED_SESSION_EXPIRED') {
      // Possibly a rotated or clock-skewed access token: try one refresh; it drops the session if dead.
      if (this.#access?.token === token) {
        this.#access = { token, expiresAt: 0 }
        void this.#refresh()
      }
      return
    }
    if (code === 'MANAGED_PIN_LOCKED' || code === 'MANAGED_PIN_REQUIRED') {
      if (code === 'MANAGED_PIN_LOCKED') this.#pinLocked = true
      this.#dropSession()
      return
    }
    if (
      code === 'MANAGED_DEVICE_REVOKED' ||
      code === 'MANAGED_REAUTHORIZE_REQUIRED' ||
      code === 'MANAGED_EMPLOYEE_PAUSED' ||
      code === 'MANAGED_NOT_AVAILABLE'
    ) {
      this.#authoritative(code)
    }
  }

  // A single signed, bodyless read for an actual refusal. This endpoint
  // never renews presence, signs the user in, syncs models or resends work.
  #confirmBinding() {
    const epoch = this.#epoch
    if (this.#checking?.epoch === epoch) return this.#checking.done
    const identity = this.#record.enrolment
    if (
      !identity ||
      !this.#deviceKeys ||
      this.#disposed ||
      this.#suspended ||
      this.#storageFailed ||
      this.#record.retirement
    )
      return
    const presence = this.#presence
    const aborter = this.#op()
    const done = this.#call({
      operation: 'binding',
      identity,
      bearer: identity.deviceToken,
      signal: aborter.signal
    })
      .then(result => {
        if (
          aborter.signal.aborted ||
          this.#disposed ||
          this.#suspended ||
          this.#storageFailed ||
          epoch !== this.#epoch ||
          presence !== this.#presence ||
          this.#record.enrolment?.deviceToken !== identity.deviceToken ||
          result.kind !== 'ok' ||
          !isPlainObject(result.json)
        )
          return
        const value = result.json
        if (
          value.version !== 2 ||
          value.device_id !== identity.deviceId ||
          value.employee_id !== identity.employeeId ||
          Object.keys(value).length !== 4
        )
          return
        if (value.state === 'retired') this.#terminate('revoked')
        else if (value.state === 'paused') this.#authoritative('MANAGED_EMPLOYEE_PAUSED')
        else if (value.state === 'reauthorize') {
          // A new approval is required, but the installation may still be
          // the target of that invitation. A PIN alone can never restore it.
          this.#lastError = 'MANAGED_REAUTHORIZE_REQUIRED'
          this.#abandonAttempt()
          this.#dropSession()
          this.#setEnrolment({ reauthorize: true })
          this.#apply()
        }
      })
      .finally(() => {
        if (this.#checking?.done === done) this.#checking = undefined
        this.#release(aborter)
      })
    this.#checking = { epoch, done }
    return done
  }

  #current(epoch: number): boolean {
    this.#checkPresence()
    return (
      !this.#disposed &&
      !this.#storageFailed &&
      this.#phase === 'active' &&
      epoch === this.#epoch &&
      !!this.#access &&
      !!this.#record.enrolment
    )
  }

  async #usableAccess(epoch: number): Promise<{ ok: true } | Failure> {
    this.#checkPresence()
    if (!this.#started || this.#phase !== 'active') return { ok: false, code: this.#gateCode() }
    if (this.#accessDue()) {
      const renewed = await this.#refresh()
      if (!renewed)
        return { ok: false, code: this.#phase === 'active' ? 'NETWORK_UNAVAILABLE' : this.#gateCode() }
    }
    if (epoch !== this.#epoch) return { ok: false, code: 'CANCELLED' }
    if (this.#phase !== 'active' || !this.#access || !this.#record.enrolment)
      return { ok: false, code: this.#gateCode() }
    return { ok: true }
  }

  #refresh(): Promise<boolean> {
    // Single flight: a refresh token is never presented twice concurrently (reuse revokes the session).
    if (!this.#refreshing) {
      this.#refreshing = this.#refreshOnce().finally(() => {
        this.#refreshing = undefined
      })
    }
    return this.#refreshing
  }

  async #refreshOnce(): Promise<boolean> {
    const enrolment = this.#record.enrolment
    const session = this.#record.session
    if (!enrolment || !session || this.#disposed || this.#suspended || this.#storageFailed) return false
    if (this.#absoluteExpired()) {
      this.#dropSession()
      return false
    }
    const epoch = this.#epoch
    const aborter = this.#op()
    try {
      const result = await this.#call({
        operation: 'refresh',
        identity: enrolment,
        body: { refresh_token: session.refreshToken },
        signal: aborter.signal
      })
      // Late: the session it would rotate has ended. Never resurrect credentials.
      if (epoch !== this.#epoch || this.#record.session !== session) return false
      if (result.kind === 'ok') {
        const grant = readSession(result.json)
        if (!grant || !this.#sameIdentity(grant)) {
          this.#mergeRetirement(enrolment.locked ? 'lock' : 'signout', 0)
          this.#dropSession()
          return false
        }
        // Absolute 30-day lifetime: rotation never extends the original refresh expiry.
        const refreshExpiresAt = Math.min(session.refreshExpiresAt, grant.refreshExpiresAt)
        this.#record = { ...this.#record, session: { refreshToken: grant.refreshToken, refreshExpiresAt } }
        if (!(await this.#persist()) || this.#disposed || epoch !== this.#epoch) return false
        this.#access = { token: grant.accessToken, expiresAt: Math.min(grant.expiresAt, refreshExpiresAt) }
        this.#scheduleRefresh()
        this.#apply()
        return true
      }
      if (result.kind === 'fail') {
        if (
          result.code === 'MANAGED_SESSION_EXPIRED' ||
          result.code === 'MANAGED_PIN_LOCKED' ||
          result.code === 'MANAGED_PIN_REQUIRED'
        ) {
          if (result.code === 'MANAGED_PIN_LOCKED') this.#pinLocked = true
          this.#lastError = result.code
          this.#dropSession()
          if (result.code === 'MANAGED_SESSION_EXPIRED') await this.#confirmBinding()
        } else {
          this.#authoritative(result.code)
          if (result.code === 'MANAGED_ACCESS_UNAVAILABLE') await this.#confirmBinding()
        }
      }
      return false
    } finally {
      this.#release(aborter)
    }
  }

  #scheduleRefresh(): void {
    const access = this.#access
    const session = this.#record.session
    if (!access || !session) return this.#cancelTimer('refresh')
    // Once access already reaches the absolute refresh expiry, refreshing cannot extend it: wake at the
    // absolute expiry instead, where #refresh drops the session (no refresh loop in the final minute).
    const extendable = this.#extendable()
    const at = extendable ? access.expiresAt - REFRESH_LEAD_MS : session.refreshExpiresAt
    const delay = at - this.#skew - this.#wall()
    // A just-issued extendable credential is not due yet: a shorter delay means the server-time estimate is
    // stale (a wall-clock step since the last policy contact), so never refresh back to back.
    const wait = extendable && !(delay >= REFRESH_FLOOR_MS) ? REFRESH_FLOOR_MS : delay
    this.#timer('refresh', wait, () => void this.#refresh())
  }

  #extendable(): boolean {
    const access = this.#access
    const session = this.#record.session
    return !!access && !!session && access.expiresAt < session.refreshExpiresAt
  }

  async #heartbeat(): Promise<void> {
    const enrolment = this.#record.enrolment
    const presence = this.#presence
    const flight = `${this.#epoch}:${presence}`
    if (this.#committing || this.#suspended || this.#storageFailed || this.#disposed) return
    if (!enrolment || !this.#record.session || this.#beating === flight) return
    const epoch = this.#epoch
    this.#beating = flight
    const aborter = this.#op()
    try {
      if (this.#caps !== 'ok') {
        const caps = await this.#negotiate()
        if (epoch !== this.#epoch || !caps.ok) return
      }
      if (this.#absoluteExpired()) {
        this.#dropSession()
        return
      }
      // Contact is dated from the send time, so a delayed answer cannot stretch the 180 s authority.
      const sentAt = this.#mono()
      const sentWall = this.#wall()
      const result = await this.#call({
        operation: 'heartbeat',
        identity: enrolment,
        bearer: enrolment.deviceToken,
        body: {},
        signal: aborter.signal
      })
      if (epoch !== this.#epoch || presence !== this.#presence) return
      if (result.kind === 'ok') {
        const policy = readPolicy(result.json)
        if (!policy || !this.#samePolicyIdentity(policy) || this.#regressed(policy)) {
          this.#authoritative('UNEXPECTED_RESPONSE')
          return
        }
        if (presence !== this.#presence) return
        this.#adoptPolicy(policy)
        // A send from before suspend()/resume() (or an undatable one) proves nothing about now.
        if (
          presence === this.#presence &&
          Number.isFinite(sentAt) &&
          (this.#contact === undefined || sentAt > this.#contact)
        ) {
          this.#contact = sentAt
          this.#contactWall = sentWall
        }
        if (policy.pinLocked || !policy.pinSet) {
          // Owner reset approval locked the PIN and revoked every employee session.
          this.#dropSession()
          return
        }
        if (!(await this.#writes) || epoch !== this.#epoch || presence !== this.#presence) return
        if (this.#accessDue()) void this.#refresh()
        this.#apply()
      } else if (result.kind === 'fail') {
        this.#authoritative(result.code)
        await this.#checking?.done
      }
    } finally {
      if (this.#beating === flight) this.#beating = undefined
      this.#release(aborter)
      if (epoch === this.#epoch && this.#record.session && !this.#disposed) {
        this.#timer('heartbeat', HEARTBEAT_MS, () => void this.#heartbeat())
      }
    }
  }

  /** GET /policy without a session: learns PIN state, pause, revocation and key replacement. */
  async #probe(reset?: Attempt): Promise<void> {
    if (this.#suspended || this.#disposed || this.#storageFailed) return
    const enrolment = this.#record.enrolment
    if (!enrolment || this.#record.disconnect || this.#caps === 'unavailable') return
    const epoch = this.#epoch
    const presence = this.#presence
    const aborter = this.#op()
    try {
      const result = await this.#call({
        operation: 'policy',
        identity: enrolment,
        bearer: enrolment.deviceToken,
        signal: aborter.signal
      })
      if (aborter.signal.aborted || epoch !== this.#epoch || presence !== this.#presence) return
      if (reset && reset !== this.#attempt) return
      if (result.kind === 'ok') {
        if (reset && (!reset.approved || this.#flow || this.#sample)) return
        const policy = readPolicy(result.json)
        if (policy && this.#samePolicyIdentity(policy) && !this.#regressed(policy)) {
          if (reset && (!policy.pinLocked || !policy.pinSet)) return
          this.#adoptPolicy(policy)
          if (reset && !this.#armExpiry(reset)) return
        }
        this.#apply()
      } else if (result.kind === 'fail') {
        this.#authoritative(result.code)
        await this.#checking?.done
      }
    } finally {
      this.#release(aborter)
    }
  }

  #adoptPolicy(policy: Policy): void {
    this.#sampleTime(policy.serverTime)
    this.#caps = 'ok'
    this.#paused = false
    this.#images = policy.images
    this.#pinLocked = policy.pinLocked
    if (
      this.#lastError === 'MANAGED_EMPLOYEE_PAUSED' ||
      this.#lastError === 'MANAGED_NOT_AVAILABLE' ||
      this.#lastError === 'UNEXPECTED_RESPONSE'
    ) {
      this.#lastError = null
    }
    this.#setEnrolment({
      employeeName: policy.employeeName,
      alias: policy.alias,
      groupName: policy.groupName,
      pinSet: policy.pinSet,
      security: policy.securityVersion,
      policy: policy.policyVersion
    })
  }

  #sameIdentity(grant: SessionGrant): boolean {
    const enrolment = this.#record.enrolment
    return (
      !!enrolment &&
      grant.employeeId === enrolment.employeeId &&
      grant.deviceId === enrolment.deviceId &&
      grant.groupId === enrolment.groupId
    )
  }

  #samePolicyIdentity(policy: Policy): boolean {
    const enrolment = this.#record.enrolment
    return (
      !!enrolment &&
      policy.employeeId === enrolment.employeeId &&
      policy.deviceId === enrolment.deviceId &&
      policy.groupId === enrolment.groupId
    )
  }

  #regressed(policy: Policy): boolean {
    const enrolment = this.#record.enrolment as Enrolment
    return (
      policy.securityVersion < enrolment.security ||
      (policy.securityVersion === enrolment.security && policy.policyVersion < enrolment.policy)
    )
  }

  #absoluteExpired(): boolean {
    const session = this.#record.session
    return !session || session.refreshExpiresAt - this.#skew <= this.#wall()
  }

  /** Access must be refreshed before use: expired, or inside the lead window while still extendable. */
  #accessDue(): boolean {
    const access = this.#access
    if (!access) return true
    const expires = access.expiresAt - this.#skew
    const now = this.#wall()
    return expires <= now || (this.#extendable() && expires - REFRESH_LEAD_MS <= now)
  }

  // -------------------------------------------------------------------------------------------------------
  // Retirement (lock / sign-out) and disconnect

  #mergeRetirement(kind: 'lock' | 'signout', deadline: number): void {
    if (!this.#record.enrolment || this.#record.disconnect) return
    const prior = this.#record.retirement
    const quiet = later(prior ? this.#quiet : 0, deadline)
    if (prior && prior.kind === kind && Object.is(quiet, this.#quiet)) return
    this.#quiet = quiet
    this.#record = {
      ...this.#record,
      session: undefined,
      retirement: { kind, quietUntil: this.#persistedQuiet() }
    }
    void this.#persist()
    void this.#serial(() => this.#retireInner())
  }

  /**
   * Sends the owed retirement once every earlier request's nonce has expired, so no delayed sign-in or
   * retirement can land after it; only its acknowledgement clears the debt. Runs under #serial.
   */
  async #retireInner(): Promise<Outcome> {
    if (this.#storageFailed || !(await this.#writes)) return { ok: false, code: 'STORAGE_UNAVAILABLE' }
    const owed = this.#record.retirement
    if (!owed) return ok
    const enrolment = this.#record.enrolment
    if (!enrolment || this.#record.disconnect) {
      this.#record = { ...this.#record, retirement: undefined }
      void this.#persist()
      return ok
    }
    // Monotonic only: a wall-clock step (either way) can neither end nor stretch the window. While the clock
    // cannot measure it (NaN), nothing is sent and the retry cadence keeps asking.
    const wait = this.#quietRemaining()
    if (!(wait <= 0)) {
      const retryAfterMs = wait > 0 ? wait : RETRY_MS
      this.#timer('retire', retryAfterMs, () => void this.#serial(() => this.#retireInner()))
      return { ok: false, code: 'RETIREMENT_PENDING', retryAfterMs }
    }
    // A disposed controller sends and stores nothing more; the debt stays as last stored.
    if (this.#disposed) return { ok: false, code: 'RETIREMENT_PENDING', retryAfterMs: RETRY_MS }
    this.#quiet = 0
    const aborter = new AbortController()
    let retirement = owed
    this.#retiring = aborter
    let result: CallResult
    try {
      result = await this.#call({
        operation: owed.kind,
        identity: enrolment,
        bearer: enrolment.deviceToken,
        body: {},
        signal: aborter.signal,
        onSent: () => {
          this.#retirementSent = true
        },
        beforeDispatch: async () => {
          if (aborter.signal.aborted || this.#record.retirement !== owed) throw new Error('replaced')
          retirement = { kind: owed.kind, quietUntil: 1 }
          this.#record = { ...this.#record, retirement }
          if (!(await this.#persist()) || this.#record.retirement !== retirement) throw new Error('not armed')
        }
      })
    } finally {
      this.#retiring = undefined
      this.#retirementSent = false
    }
    if (this.#storageFailed) return { ok: false, code: 'STORAGE_UNAVAILABLE' }
    if (this.#disposed) return { ok: false, code: 'CANCELLED' }
    // A send that may still land extends the window before anyone signs in, whatever is owed by now (a double
    // action never drops it). A lost challenge was never dispatched: deadline 0 adds nothing.
    if (result.kind === 'lost') this.#quiet = later(this.#quiet, result.deadline)
    const current = this.#record.retirement
    if (current !== retirement) {
      if (current) this.#rehint()
      return current ? { ok: false, code: 'RETIREMENT_PENDING' } : ok
    }
    if (result.kind === 'ok' && readOk(result.json)) {
      this.#cancelTimer('retire')
      this.#record = { ...this.#record, retirement: undefined }
      if (this.#lastError === 'RETIREMENT_PENDING') this.#lastError = null
      if (!(await this.#persist())) return { ok: false, code: 'STORAGE_UNAVAILABLE' }
      this.#apply()
      return ok
    }
    if (
      result.kind === 'fail' &&
      (result.code === 'MANAGED_DEVICE_REVOKED' || result.code === 'MANAGED_REAUTHORIZE_REQUIRED')
    ) {
      this.#authoritative(result.code)
      return { ok: false, code: result.code }
    }
    // Still owed: store the outcome (the window of a send that may land, else the intent is withdrawn).
    this.#rehint()
    const remaining = this.#quietRemaining()
    const retryAfterMs = remaining > RETRY_MS ? remaining : RETRY_MS
    this.#lastError = 'RETIREMENT_PENDING'
    this.#timer('retire', retryAfterMs, () => void this.#serial(() => this.#retireInner()))
    this.#apply()
    return { ok: false, code: 'RETIREMENT_PENDING', retryAfterMs }
  }

  /** Re-stores the owed retirement's quiet hint from the in-memory window. */
  #rehint(): void {
    const retirement = this.#record.retirement
    if (!retirement) return
    this.#record = {
      ...this.#record,
      retirement: { kind: retirement.kind, quietUntil: this.#persistedQuiet() }
    }
    void this.#persist()
  }

  /** Uses the retry authority for POST /disconnect only. Runs under #serial. */
  async #disconnectInner(): Promise<Outcome> {
    if (this.#storageFailed || !(await this.#writes)) return { ok: false, code: 'STORAGE_UNAVAILABLE' }
    const authority = this.#record.disconnect
    if (!authority) return ok
    const result = await this.#call({
      operation: 'disconnect',
      identity: authority,
      bearer: authority.deviceToken,
      body: {}
    })
    if (this.#record.disconnect !== authority)
      return this.#record.disconnect ? { ok: false, code: 'RETIREMENT_PENDING' } : ok
    const acknowledged =
      (result.kind === 'ok' && readOk(result.json)) ||
      (result.kind === 'fail' &&
        (result.code === 'MANAGED_DEVICE_REVOKED' || result.code === 'MANAGED_REAUTHORIZE_REQUIRED'))
    if (acknowledged) {
      this.#cancelTimer('disconnect')
      this.#revocation = 'confirmed'
      this.#record = { v: 1 }
      if (this.#lastError === 'RETIREMENT_PENDING') this.#lastError = null
      if (!(await this.#persist())) return { ok: false, code: 'STORAGE_UNAVAILABLE' }
      this.#apply()
      return ok
    }
    this.#lastError = 'RETIREMENT_PENDING'
    this.#timer('disconnect', RETRY_MS, () => void this.#serial(() => this.#disconnectInner()))
    this.#apply()
    return { ok: false, code: 'RETIREMENT_PENDING', retryAfterMs: RETRY_MS }
  }

  // -------------------------------------------------------------------------------------------------------
  // Pairing and PIN-reset requests (poll secret lives only in memory)

  #newAttempt(kind: Attempt['kind'], identity: Identity): Attempt {
    return {
      kind,
      identity: { secret: identity.secret, deviceId: identity.deviceId },
      aborter: new AbortController(),
      requestId: '',
      pollToken: '',
      matchingCode: '',
      expiresAt: 0,
      deadline: this.#mono() + TICKET_TTL_MS,
      pollAfter: 0,
      polling: false,
      pollMs: this.#pollMs,
      approved: false,
      cancelled: false
    }
  }

  #openTicket(attempt: Attempt, ticket: Ticket): RequestOutcome {
    attempt.requestId = ticket.requestId
    attempt.pollToken = ticket.pollToken
    attempt.matchingCode = ticket.matchingCode
    attempt.expiresAt = ticket.expiresAt
    attempt.pollMs = Math.max(POLL_MIN_MS, this.#pollMs, ticket.intervalMs)
    if (!this.#armExpiry(attempt)) return this.#fail('MANAGED_REQUEST_EXPIRED')
    attempt.pollAfter = this.#mono() + attempt.pollMs
    this.#apply()
    this.#schedulePoll(attempt)
    return {
      ok: true,
      matchingCode: ticket.matchingCode,
      expiresAt: new Date(ticket.expiresAt).toISOString()
    }
  }

  #ticketLive(attempt: Attempt): boolean {
    if (this.#attempt !== attempt) return false
    if (!(this.#mono() < attempt.deadline) || attempt.expiresAt <= this.displayTime()) {
      this.#finishAttempt(attempt, 'MANAGED_REQUEST_EXPIRED')
      return false
    }
    return true
  }

  // Expiry is independent of polling, including when a request or proof is held.
  // A server sample may shorten the local limit, never move it later.
  #armExpiry(attempt: Attempt): boolean {
    const server = this.displayTime()
    if (Number.isFinite(server))
      attempt.deadline = Math.min(attempt.deadline, this.#mono() + (attempt.expiresAt - server))
    if (!this.#ticketLive(attempt)) return false
    const wait = Math.ceil(attempt.deadline - this.#mono())
    if (this.#timer('expiry', wait, () => this.#armExpiry(attempt))) return true
    this.#finishAttempt(attempt, 'MANAGED_REQUEST_EXPIRED')
    return false
  }

  #requireTicket(attempt: Attempt): void {
    if (this.#suspended || !this.#ticketLive(attempt)) throw new Error('inactive ticket')
  }

  #schedulePoll(attempt: Attempt): void {
    if (!attempt.requestId || this.#suspended || attempt.polling || this.#redeeming) return
    if ((attempt.approved && this.#flow) || !this.#ticketLive(attempt)) return
    const wait = Math.ceil(attempt.pollAfter - this.#mono())
    this.#timer('poll', wait, () => void this.#poll(attempt))
  }

  async #poll(attempt: Attempt): Promise<void> {
    if (this.#suspended || attempt.polling || !this.#ticketLive(attempt)) return
    if (this.#mono() < attempt.pollAfter) return this.#schedulePoll(attempt)
    const presence = this.#presence
    attempt.polling = true
    const result = await this.#call({
      operation: 'pair-status',
      identity: attempt.identity,
      body: { request_id: attempt.requestId, poll_token: attempt.pollToken },
      signal: attempt.aborter.signal,
      onSent: () => this.#requireTicket(attempt)
    })
    attempt.polling = false
    if (!this.#ticketLive(attempt)) return
    attempt.pollAfter = this.#mono() + attempt.pollMs
    if (presence !== this.#presence) return this.#schedulePoll(attempt)
    if (result.kind === 'ok') {
      const status = readRequestStatus(result.json)
      if (!status || status.requestId !== attempt.requestId) {
        this.#finishAttempt(attempt, 'UNEXPECTED_RESPONSE')
        return
      }
      this.#sampleTime(status.serverTime)
      attempt.expiresAt = Math.min(attempt.expiresAt, status.expiresAt)
      if (!this.#armExpiry(attempt)) return
      switch (status.state) {
        case 'pending':
          attempt.approved = false
          this.#apply()
          this.#schedulePoll(attempt)
          return
        case 'approved':
          if (attempt.kind === 'pairing') await this.#redeem(attempt)
          else this.#resetApproved(attempt)
          return
        case 'consumed':
          if (attempt.kind === 'pairing' && attempt.recover) return this.#redeem(attempt)
          this.#finishAttempt(attempt, 'MANAGED_REQUEST_USED')
          return
        case 'denied':
          this.#finishAttempt(
            attempt,
            attempt.kind === 'pairing' ? 'MANAGED_PAIRING_DENIED' : 'MANAGED_OWNER_DENIED'
          )
          return
        case 'expired':
          this.#finishAttempt(attempt, 'MANAGED_REQUEST_EXPIRED')
          return
        case 'cancelled':
          this.#finishAttempt(attempt, 'CANCELLED')
          return
      }
    }
    if (result.kind === 'fail' && TERMINAL_REQUEST_CODES.has(result.code)) {
      this.#finishAttempt(attempt, result.code)
      if (attempt.kind === 'pin_reset') this.#authoritative(result.code)
      return
    }
    // Pending, proof or network trouble: keep polling at the contract cadence until local expiry.
    this.#schedulePoll(attempt)
  }

  async #redeem(attempt: Attempt): Promise<void> {
    this.#redeeming = attempt
    let result: CallResult
    try {
      // Refuse a cancelled redemption at the final dispatch boundary. Once
      // sent, collect the result so a late credential can still be revoked.
      result = await this.#call({
        operation: 'pair-redeem',
        identity: attempt.identity,
        body: {
          request_id: attempt.requestId,
          poll_token: attempt.pollToken,
          ...(attempt.recover && { recover: true })
        },
        signal: attempt.aborter.signal,
        onSent: (_, collectReply) => {
          this.#requireTicket(attempt)
          collectReply()
        }
      })
    } finally {
      this.#redeeming = undefined
    }
    const enrolled = result.kind === 'ok' ? readEnrollment(result.json) : null
    const mine =
      !!enrolled &&
      enrolled.deviceId === attempt.identity.deviceId &&
      (!attempt.replacing ||
        (attempt.replacing.employeeId === enrolled.employeeId &&
          attempt.replacing.groupId === enrolled.groupId &&
          attempt.replacing.deviceToken !== enrolled.deviceToken))
    if (!this.#ticketLive(attempt) || attempt.cancelled) {
      if (enrolled && mine && !this.#record.enrolment && !this.#record.disconnect) {
        this.#revocation = 'pending'
        this.#record = {
          v: 1,
          disconnect: {
            deviceId: enrolled.deviceId,
            deviceToken: enrolled.deviceToken,
            secret: attempt.identity.secret
          }
        }
        await this.#persist()
        this.#apply()
        void this.#serial(() => this.#disconnectInner())
      }
      return
    }
    if (result.kind === 'fail' && result.code === 'MANAGED_PAIRING_PENDING') {
      this.#schedulePoll(attempt)
      return
    }
    if (
      result.kind === 'lost' &&
      result.code === 'NETWORK_UNAVAILABLE' &&
      !attempt.recover &&
      this.#deviceKeys &&
      this.#ticketLive(attempt)
    ) {
      // One bounded recovery, only after a new proof of the same approval.
      // Never replay a user request or persist an invitation or poll secret.
      attempt.recover = true
      this.#schedulePoll(attempt)
      return
    }
    if (!enrolled || !mine || this.#record.enrolment !== attempt.replacing) {
      this.#finishAttempt(attempt, result.kind === 'ok' ? 'UNEXPECTED_RESPONSE' : result.code)
      return
    }
    this.#clearAttempt(attempt)
    this.#bump()
    this.#clearSessionMemory()
    this.#terminal = undefined
    this.#lastError = null
    this.#record = {
      v: 1,
      enrolment: {
        secret: attempt.identity.secret,
        deviceId: enrolled.deviceId,
        deviceToken: enrolled.deviceToken,
        employeeId: enrolled.employeeId,
        employeeName: enrolled.employeeName,
        alias: enrolled.alias,
        groupId: enrolled.groupId,
        groupName: enrolled.groupName,
        pinSet: enrolled.pinSet,
        locked: false,
        security: -1,
        policy: -1
      }
    }
    this.#pinLocked = false
    this.#paused = false
    if (await this.#persist()) this.#apply()
  }

  #resetApproved(attempt: Attempt): void {
    // Approval locks the previous PIN and revokes all employee sessions; this device has none to keep.
    attempt.approved = true
    this.#pinLocked = true
    this.#apply()
  }

  #clearAttempt(attempt: Attempt): void {
    this.#attempt = undefined
    attempt.aborter.abort()
    this.#cancelTimer('poll')
    this.#cancelTimer('expiry')
  }

  #finishAttempt(attempt: Attempt, code: SafeCode): void {
    if (this.#attempt !== attempt) return
    this.#clearAttempt(attempt)
    this.#lastError = code
    this.#apply()
  }

  #abandonAttempt(): void {
    const attempt = this.#attempt
    if (!attempt) return
    attempt.cancelled = true
    this.#clearAttempt(attempt)
  }

  // -------------------------------------------------------------------------------------------------------
  // Wire

  async #negotiate(external?: AbortSignal): Promise<{ ok: true } | Failure> {
    const result = this.#disposed
      ? ({ ok: false, code: 'NETWORK_UNAVAILABLE', lost: true } as const)
      : await this.#guarded(external, signal => this.#wire.capabilities(signal))
    if (external?.aborted) return { ok: false, code: 'CANCELLED' }
    if (!result.ok && result.lost) {
      if (this.#caps !== 'unavailable') this.#caps = 'offline'
      this.#emit({ type: 'operation', operation: 'capabilities', outcome: 'lost' })
      return { ok: false, code: 'NETWORK_UNAVAILABLE' }
    }
    let verdict: SafeCode | 'ok'
    if (result.ok) {
      this.#pollMs = result.pollMs
      this.#deviceKeys = result.capabilities.features.device_keys_v2 === true
      verdict = 'ok'
    } else {
      verdict = result.code
    }
    this.#emit({ type: 'operation', operation: 'capabilities', outcome: verdict })
    const previous = this.#caps
    // A 404, disabled or unsupported answer gates managed mode but never deletes an identity or grant.
    this.#caps = verdict === 'ok' ? 'ok' : verdict === 'MANAGED_NOT_AVAILABLE' ? 'unavailable' : 'offline'
    if (this.#caps !== previous) this.#apply()
    return verdict === 'ok' ? ok : { ok: false, code: verdict }
  }

  /** One device operation through the proof transport (challenge, nonce, signature and bytes live there). */
  async #call(spec: CallSpec): Promise<CallResult> {
    if (this.#storageFailed) return { kind: 'fail', code: 'STORAGE_UNAVAILABLE' }
    const route = DEVICE_ROUTES[spec.operation]
    // Credential namespaces are never mixed: wrong-namespace material is refused before any I/O.
    const bearerOk =
      route.auth === 'none'
        ? spec.bearer === undefined
        : route.auth === 'device'
          ? isToken('device', spec.bearer)
          : isToken('access', spec.bearer)
    if (!bearerOk) return { kind: 'fail', code: 'INVALID_STATE' }
    // Never dispatched: a determinate cancellation, so it opens no retirement quiet window.
    if (this.#disposed || spec.signal?.aborted) return { kind: 'fail', code: 'CANCELLED' }
    // Local credential expiry has ONE authority: this controller (#usableAccess / #absoluteExpired decide right
    // before every use, refreshing first). proof's optional expiry backstop is not fed: on the same wall-clock
    // estimate it could only refuse what the controller just chose, i.e. a credential the server has just
    // issued after a forward wall-clock step (stale server-time estimate). The server stays authoritative.
    // The port reports nonce windows relative to now. Both anchors (onSent before a sign-in leaves, and a lost
    // call) are taken here on the monotonic clock: a wall-clock step can neither end nor stretch them.
    const sent = spec.onSent
    const result = await this.#guarded(spec.signal, (signal, collectReply) =>
      this.#wire.call({
        operation: spec.operation,
        identity: spec.identity,
        bearer: spec.bearer,
        body: spec.body,
        signal,
        beforeDispatch: spec.beforeDispatch,
        onSent: sent ? windowMs => sent(this.#nonceDeadline(windowMs), collectReply) : undefined
      })
    )
    this.#emit({
      type: 'operation',
      operation: spec.operation,
      outcome: result.kind === 'ok' ? 'ok' : result.kind === 'lost' ? 'lost' : result.code
    })
    // As in the original #send: a lost call is CANCELLED only when the caller cancelled it; the controller's
    // own request timeout (which also aborts the port's signal) is a network failure.
    // Only a request proof handed to fetch can land later: a loss the port reports as never dispatched (a lost
    // challenge) owes no window; any other loss, including one the port cannot qualify, owes the full window.
    if (result.kind === 'lost')
      return {
        kind: 'lost',
        code: spec.signal?.aborted ? 'CANCELLED' : 'NETWORK_UNAVAILABLE',
        deadline: result.dispatched === false ? 0 : this.#nonceDeadline(result.windowMs)
      }
    return result
  }

  /** Clock-driven timeout and external abort relay around one port call (the original #send semantics). */
  async #guarded<T>(
    external: AbortSignal | undefined,
    run: (signal: AbortSignal, collectReply: () => void) => Promise<T>
  ): Promise<T> {
    const aborter = new AbortController()
    const relay = () => aborter.abort()
    const detach = () => external?.removeEventListener('abort', relay)
    external?.addEventListener('abort', relay, { once: true })
    if (external?.aborted) aborter.abort()
    // A timer facility that cannot arm leaves proof's own real-time deadline (15 s) as the bound; nothing throws.
    let cancel: unknown
    try {
      cancel = this.#clock.setTimer(this.#timeoutMs, relay)
    } catch {
      cancel = undefined
    }
    try {
      return await run(aborter.signal, detach)
    } finally {
      if (typeof cancel === 'function') this.#safe(cancel as () => void)
      detach()
    }
  }

  // -------------------------------------------------------------------------------------------------------
  // Plumbing

  #computePhase(): Phase {
    if (this.#disposed) return 'starting'
    if (this.#storageFailed) return 'unavailable'
    if (!this.#started) return 'starting'
    const record = this.#record
    if (record.disconnect) return 'disconnect_pending'
    if (this.#attempt?.kind === 'pairing') return 'pairing'
    const enrolment = record.enrolment
    if (!enrolment) return this.#terminal ?? (this.#caps === 'unavailable' ? 'unavailable' : 'unpaired')
    if (enrolment.reauthorize) return 'reauthorize_required'
    if (this.#caps === 'unavailable') return 'unavailable'
    if (this.#attempt?.kind === 'pin_reset')
      return this.#attempt.approved ? 'reset_approved' : 'reset_pending'
    if (!record.session) return !enrolment.pinSet ? 'pin_setup' : enrolment.locked ? 'locked' : 'signed_out'
    if (this.#paused) return 'paused'
    if (this.#suspended) return 'offline'
    const now = this.#mono()
    const fresh = this.#contact !== undefined && now - this.#contact < PRESENCE_CUTOFF_MS
    return this.#access && fresh ? 'active' : 'offline'
  }

  /** Recomputes the phase, drives the engine gate and publishes status. Synchronous. */
  #apply(): void {
    if (this.#disposed) return
    const computed = this.#computePhase()
    // No cutoff timer, no authority: a clock that cannot time the 180 s limit opens nothing.
    const phase: Phase = computed === 'active' && !this.#armWatch() ? 'offline' : computed
    const previous = this.#phase
    this.#phase = phase
    if (phase === 'active') {
      const view = this.#sessionView()
      // Employee edits can advance policy_version even for a rename. A new
      // identity, security epoch or image permission still retires the engine.
      const key = JSON.stringify([
        view.deviceId,
        view.employeeId,
        view.groupId,
        view.images,
        this.#epoch,
        this.#record.enrolment?.security
      ])
      const policy = this.#record.enrolment?.policy
      if (previous !== 'active' || key !== this.#viewKey) {
        this.#viewKey = key
        this.#publishedPolicy = policy
        this.#safe(() => this.#engine.open(view))
      } else if (this.#publishedPolicy !== policy) {
        this.#publishedPolicy = policy
        this.#safe(() => this.#engine.open(view, 'policy'))
      }
    } else {
      this.#viewKey = ''
      this.#cancelTimer('cutoff')
      if (phase !== previous) this.#safe(() => this.#engine.gate(phase))
    }
    if (phase !== previous) this.#emit({ type: 'phase', phase, previous })
    const status = this.status()
    this.#safe(() => this.#onStatus?.(status))
  }

  // -------------------------------------------------------------------------------------------------------
  // Time guard: elapsed time comes only from the monotonic clock; the wall clock is a hint and a sleep probe.

  /** While active: wake at the monotonic cutoff and at least every WATCH_MS. False when it cannot be timed. */
  #armWatch(): boolean {
    const left = (this.#contact as number) + PRESENCE_CUTOFF_MS - this.#mono()
    return Number.isFinite(left) && this.#timer('cutoff', Math.min(left, WATCH_MS), () => this.#watch())
  }

  #watch(): void {
    if (this.#phase !== 'active') return
    if (this.#computePhase() === 'active' && this.#wall() - this.#contactWall >= PRESENCE_CUTOFF_MS) {
      // The monotonic clock says fresh but the wall clock says the policy is older than the cutoff: a
      // suspension it did not count (macOS, Linux). A forward wall-clock step looks the same and costs one
      // immediate re-validation. (Entry points do not use this test: they trust the monotonic clock only.)
      this.#voidPresence()
      void this.#heartbeat()
    }
    if (this.#computePhase() !== this.#phase || !this.#armWatch()) this.#apply()
  }

  /** Entry points re-check presence: a late cutoff timer must not leave stale authority usable. */
  #checkPresence(): void {
    if (!this.#disposed && this.#phase === 'active' && this.#computePhase() !== 'active') this.#apply()
  }

  #voidPresence(): void {
    this.#contact = undefined
    this.#presence++
  }

  /**
   * Monotonic milliseconds since the first reading, NaN when unavailable. Never decreases: a backward step
   * counts as no time (a quiet window cannot stretch) and voids presence (an old contact cannot stay fresh).
   */
  #mono(): number {
    let raw: unknown
    try {
      raw = this.#clock.monotonic()
    } catch {
      return NaN
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return NaN
    const last = this.#monoRaw
    this.#monoRaw = raw
    if (last !== undefined) {
      if (raw >= last) this.#monoNow += raw - last
      else this.#contact = undefined
    }
    return this.#monoNow
  }

  /** Wall-clock milliseconds, NaN when unavailable. */
  #wall(): number {
    try {
      const value: unknown = this.#clock.now()
      return typeof value === 'number' && Number.isFinite(value) ? value : NaN
    } catch {
      return NaN
    }
  }

  /** Monotonic time left in the owed quiet window: <= 0 once over, NaN while it cannot be measured. */
  #quietRemaining(): number {
    if (this.#quiet === 0) return 0
    const now = this.#mono()
    if (!Number.isFinite(now)) return NaN
    // Owed while the clock was unavailable: its start is unknown, so a full window runs from now.
    if (Number.isNaN(this.#quiet)) this.#quiet = now + NONCE_TTL_MS
    return this.#quiet - now
  }

  /**
   * Stored quiet hint: 0 once over, else a positive wall-clock estimate (1 when the clock cannot tell). Never 0
   * while a retirement send may be in flight (#retirementSent): a restart then runs one full window.
   */
  #persistedQuiet(): number {
    const left = this.#quietRemaining()
    if (left <= 0) return this.#retirementSent ? 1 : 0
    const at = this.#wall() + left
    return Number.isFinite(at) && at > 0 ? at : 1
  }

  /**
   * A restart cannot prove how much real time passed (the wall clock may have been stepped while closed), so
   * an owed window runs again in full on this process's monotonic clock: longer only if the stored estimate
   * says so, never beyond QUIET_MAX_MS.
   */
  #restartQuiet(quietUntil: number): number {
    if (!(quietUntil > 0)) return 0
    const now = this.#mono()
    if (!Number.isFinite(now)) return NaN
    const stored = quietUntil - this.#wall()
    return now + Math.min(QUIET_MAX_MS, stored > NONCE_TTL_MS ? stored : NONCE_TTL_MS)
  }

  #signInAfter(): number | null {
    const left = this.#quietRemaining()
    const at = this.#wall() + left
    return left > 0 && Number.isFinite(at) ? at : null
  }

  /**
   * The single anchor for the port's relative nonce windows (onSent before a sign-in leaves, and lost calls):
   * monotonic now + the window, at least the contract's 60 s and at most QUIET_MAX_MS (a window the port could
   * not size counts as QUIET_MAX_MS). NaN while the monotonic clock cannot tell: a full window then runs from
   * the moment it can (#quietRemaining).
   */
  #nonceDeadline(windowMs: number): number {
    const span = Number.isFinite(windowMs)
      ? Math.min(QUIET_MAX_MS, Math.max(NONCE_TTL_MS, windowMs))
      : QUIET_MAX_MS
    return this.#mono() + span
  }

  #sessionView(): SessionView {
    const enrolment = this.#record.enrolment as Enrolment
    return {
      employeeId: enrolment.employeeId,
      employeeName: enrolment.employeeName,
      deviceId: enrolment.deviceId,
      alias: enrolment.alias,
      groupId: enrolment.groupId,
      groupName: enrolment.groupName,
      images: this.#images
    }
  }

  #gateCode(): SafeCode {
    switch (this.#phase) {
      case 'paused':
        return 'MANAGED_EMPLOYEE_PAUSED'
      case 'offline':
        return 'NETWORK_UNAVAILABLE'
      case 'unavailable':
        return 'MANAGED_NOT_AVAILABLE'
      case 'revoked':
        return 'MANAGED_DEVICE_REVOKED'
      case 'reauthorize_required':
        return 'MANAGED_REAUTHORIZE_REQUIRED'
      case 'pin_setup':
      case 'signed_out':
      case 'locked':
      case 'reset_pending':
      case 'reset_approved':
        return 'MANAGED_PIN_REQUIRED'
      default:
        return 'INVALID_STATE'
    }
  }

  #setEnrolment(patch: Partial<Enrolment>): void {
    const enrolment = this.#record.enrolment
    if (!enrolment) return
    const next = { ...enrolment, ...patch }
    const changed = (Object.keys(patch) as (keyof Enrolment)[]).some(key => enrolment[key] !== next[key])
    if (!changed) return
    this.#record = {
      ...this.#record,
      enrolment: next,
      session: next.pinSet ? this.#record.session : undefined
    }
    void this.#persist()
  }

  /** Bumps the authority generation and aborts everything that belonged to the previous one. */
  #bump(): void {
    this.#epoch++
    this.#retiring?.abort()
    this.#abortOperations()
    const signing = this.#signing
    this.#signing = undefined
    signing?.aborter.abort()
  }

  #abortOperations(): void {
    for (const aborter of this.#ops) aborter.abort()
    this.#ops.clear()
  }

  #op(): AbortController {
    const aborter = new AbortController()
    this.#ops.add(aborter)
    return aborter
  }

  #release(aborter: AbortController): void {
    this.#ops.delete(aborter)
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(task, task)
    this.#tail = run.catch(() => undefined)
    return run
  }

  // One writer per managed installation. Failure latches the controller closed. Restart with
  // a readable protected record is required before any authority can be used again.
  #storageFault(outcome: 'failed' | 'invalid'): void {
    this.#storageFailed = true
    this.#lastError = 'STORAGE_UNAVAILABLE'
    this.#bump()
    this.#abandonAttempt()
    this.#clearSessionMemory()
    this.#record = { v: 1 }
    this.#emit({ type: 'storage', outcome })
    this.#apply()
  }

  #persist(): Promise<boolean> {
    if (this.#disposed || this.#storageFailed) return Promise.resolve(false)
    const intent = this.#signing?.intent
    const snapshot = intent ? { ...this.#record, retirement: intent } : this.#record
    const empty = !snapshot.enrolment && !snapshot.disconnect
    const write = this.#writes.then(async previous => {
      if (!previous || this.#storageFailed) return false
      try {
        if (empty) await this.#store.clear()
        else {
          if (!(await this.#storeAvailable())) throw new Error('managed storage unavailable')
          await this.#store.write(
            JSON.stringify({ ...snapshot, scope: recordScope(snapshot, this.#wire.origin) })
          )
        }
        this.#storedSession = !!snapshot.session
        this.#emit({ type: 'storage', outcome: 'ok' })
        return true
      } catch {
        this.#storageFault('failed')
        // Prevent a previous refresh grant from reopening on restart if replacement
        // failed. Keep any existing (non-resumable) crash guard intact.
        let resumable = this.#storedSession
        if (snapshot.session && !resumable) {
          // A provider may report an error after the atomic replacement. Preserve a
          // still-intact guard, but never knowingly leave a failed grant resumable.
          try {
            resumable = !!readRecord(await this.#store.read(), this.#wire.origin)?.session
          } catch {
            resumable = true
          }
        }
        if (resumable) {
          try {
            await this.#store.clear()
          } catch {
            this.#emit({ type: 'storage', outcome: 'failed' })
          }
        }
        return false
      }
    })
    this.#writes = write
    return write
  }

  async #storeAvailable(): Promise<boolean> {
    try {
      return (await this.#store.available()) === true
    } catch {
      return false
    }
  }

  #timer(name: string, ms: number, run: () => void): boolean {
    this.#timers.get(name)?.()
    this.#timers.delete(name)
    if (this.#disposed) return false
    // Finite and within Node's range (a larger or NaN delay would fire after 1 ms: a hot loop). Every
    // callback re-checks its own condition or is safe to run early, so clamping never grants anything.
    const delay = Number.isFinite(ms) ? Math.min(Math.max(0, ms), MAX_TIMER_MS) : RETRY_MS
    let cancel: unknown
    try {
      cancel = this.#clock.setTimer(delay, () => {
        if (this.#timers.get(name) === cancel) this.#timers.delete(name)
        run()
      })
    } catch {
      return false
    }
    if (typeof cancel !== 'function') return false
    this.#timers.set(name, cancel as () => void)
    return true
  }

  #cancelTimer(name: string): void {
    this.#timers.get(name)?.()
    this.#timers.delete(name)
  }

  #fail(code: SafeCode, retryAfterMs?: number): Failure {
    if (this.#storageFailed) code = 'STORAGE_UNAVAILABLE'
    this.#lastError = code
    if (this.#started) {
      const status = this.status()
      this.#safe(() => this.#onStatus?.(status))
    }
    return retryAfterMs === undefined ? { ok: false, code } : { ok: false, code, retryAfterMs }
  }

  #emit(event: ManagedEvent): void {
    this.#safe(() => this.#onEvent?.(event))
  }

  #safe(run: () => void): void {
    try {
      run()
    } catch {
      // Listener and engine failures must never corrupt lifecycle state.
    }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Scope check inside the encrypted record, independent of the server proof. Reject
// accidental record splicing or a different origin before any device operation.
// Integrity against a hostile writer is the protected store's responsibility.
function recordScope(record: StoredRecord, origin: string): string {
  const e = record.enrolment
  const id = e ?? record.disconnect
  return createHash('sha256')
    .update(
      JSON.stringify([
        'managed-record-v1',
        origin,
        id?.deviceId,
        id?.deviceToken,
        e?.employeeId,
        e?.groupId,
        e?.locked,
        record.session?.refreshToken,
        record.session?.refreshExpiresAt,
        record.retirement?.kind,
        record.retirement?.quietUntil,
        ...(e?.reauthorize ? ['reauthorize'] : [])
      ])
    )
    .digest('hex')
}

function readRecord(raw: string | null, origin: string): StoredRecord | null {
  if (raw === null) return { v: 1 }
  const parsed = readStrictJson(raw, 64 * 1024)
  if (!parsed.ok) return null
  const value = parsed.value
  if (!isPlainObject(value) || value.v !== 1) return null
  const allowed = ['v', 'scope', 'enrolment', 'session', 'retirement', 'disconnect']
  if (Object.keys(value).some(k => !allowed.includes(k))) return null
  const record: StoredRecord = { v: 1 }
  if (value.enrolment !== undefined) {
    const e = value.enrolment
    if (
      !isPlainObject(e) ||
      (e.reauthorize !== undefined && (e.reauthorize !== true || value.session !== undefined)) ||
      typeof e.secret !== 'string' ||
      !e.secret ||
      !isDeviceId(e.deviceId) ||
      !isToken('device', e.deviceToken) ||
      !isUuid(e.employeeId) ||
      typeof e.employeeName !== 'string' ||
      typeof e.alias !== 'string' ||
      !isGroupId(e.groupId) ||
      typeof e.groupName !== 'string' ||
      typeof e.pinSet !== 'boolean' ||
      typeof e.locked !== 'boolean' ||
      !Number.isSafeInteger(e.security) ||
      !Number.isSafeInteger(e.policy)
    ) {
      return null
    }
    record.enrolment = {
      ...(e.reauthorize === true && { reauthorize: true as const }),
      secret: e.secret,
      deviceId: e.deviceId,
      deviceToken: e.deviceToken,
      employeeId: e.employeeId,
      employeeName: e.employeeName,
      alias: e.alias,
      groupId: e.groupId,
      groupName: e.groupName,
      pinSet: e.pinSet,
      locked: e.locked,
      security: e.security as number,
      policy: e.policy as number
    }
  }
  if (value.session !== undefined) {
    const s = value.session
    if (
      !record.enrolment ||
      record.enrolment.locked ||
      !record.enrolment.pinSet ||
      !isPlainObject(s) ||
      !isToken('refresh', s.refreshToken) ||
      !Number.isFinite(s.refreshExpiresAt)
    ) {
      return null
    }
    record.session = { refreshToken: s.refreshToken, refreshExpiresAt: s.refreshExpiresAt as number }
  }
  if (value.retirement !== undefined) {
    const r = value.retirement
    if (
      !record.enrolment ||
      record.session ||
      !isPlainObject(r) ||
      (r.kind !== 'lock' && r.kind !== 'signout') ||
      typeof r.quietUntil !== 'number' ||
      !Number.isFinite(r.quietUntil) ||
      r.quietUntil < 0
    ) {
      return null
    }
    record.retirement = { kind: r.kind, quietUntil: r.quietUntil as number }
  }
  if (value.disconnect !== undefined) {
    const d = value.disconnect
    if (
      record.enrolment ||
      !isPlainObject(d) ||
      !isDeviceId(d.deviceId) ||
      !isToken('device', d.deviceToken) ||
      typeof d.secret !== 'string' ||
      !d.secret
    ) {
      return null
    }
    record.disconnect = { deviceId: d.deviceId, deviceToken: d.deviceToken, secret: d.secret }
  }
  const id = record.enrolment ?? record.disconnect
  if (!id || value.scope !== recordScope(record, origin)) return null
  try {
    installationKey(id.secret, id.deviceId)
  } catch {
    return null
  }
  return record
}
