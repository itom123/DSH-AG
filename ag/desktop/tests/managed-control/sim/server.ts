// Offline, synthetic Managed Harness v1 server used as an adversary for the lifecycle controller. It follows
// the frozen wire contract (exact paths and bodies, one-use 60 s nonces, Ed25519 proof over exact bytes,
// distinct credential namespaces, device-level retirement, rotating refresh with reuse revocation, owner
// approvals) and offers knobs to inject privacy sentinels or leaky raw messages. All credentials are random
// per run. It is not the production server; it never talks to a network.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  CAPABILITIES_PATH,
  CONTROL_BODY_LIMIT,
  DEVICE_PATH,
  DEVICE_ROUTES,
  GATEWAY_ROUTES
} from '../../../src/main/managed/contract.ts'
import type { DeviceOperation, ManagedCode } from '../../../src/main/managed/contract.ts'
import type { WireRequest, WireResponse } from './rig.ts'
import type { FakeClock } from './clock.ts'
import { deviceIdOf, proofMessage, verifyProof } from './signer.ts'

const opaque = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const iso = (ms: number) => new Date(ms).toISOString()
const encoder = new TextEncoder()
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Frozen C fail() status table from error-coverage source proof 5d0e4c9b0.
export const STATUS: Record<ManagedCode, number> = {
  MANAGED_ACCESS_UNAVAILABLE: 503,
  MANAGED_DEVICE_REVOKED: 403,
  MANAGED_DEVICE_KEY_UPGRADE_REQUIRED: 409,
  MANAGED_EMPLOYEE_PAUSED: 403,
  MANAGED_INVALID_REQUEST: 400,
  MANAGED_LIMIT_REACHED: 429,
  MANAGED_MODEL_UNAVAILABLE: 403,
  MANAGED_NOT_AVAILABLE: 503,
  MANAGED_OWNER_DENIED: 403,
  MANAGED_PAIRING_DENIED: 403,
  MANAGED_PAIRING_PENDING: 202,
  MANAGED_PIN_INVALID: 401,
  MANAGED_PIN_LOCKED: 429,
  MANAGED_PIN_REQUIRED: 403,
  MANAGED_PROOF_INVALID: 401,
  MANAGED_REAUTHORIZE_REQUIRED: 403,
  MANAGED_REQUEST_EXPIRED: 410,
  MANAGED_REQUEST_USED: 409,
  MANAGED_REVISION_CONFLICT: 409,
  MANAGED_SESSION_EXPIRED: 401
}

class Refusal extends Error {
  readonly code: ManagedCode
  constructor(code: ManagedCode) {
    super(code)
    this.code = code
  }
}

export type Employee = {
  id: string
  name: string
  status: 'active' | 'paused'
  security: number
  version: number
  salt: string
  pinHash: string | null
  pinLocked: boolean
  pinFailed: number
  pinVersion: number
  images: boolean
}
export type Device = {
  historyLocator?: string
  id: string
  employeeId: string
  publicKey: string
  secretHash: string
  security: number
  status: 'active' | 'paused' | 'revoked'
  alias: string
  lastSeen: number
}
export type Session = {
  id: string
  deviceId: string
  employeeId: string
  accessHash: string
  refreshHash: string
  usedRefresh: Set<string>
  revoked: boolean
  expiresAt: number
  refreshExpiresAt: number
  security: number
  pinVersion: number
  createdAt: number
}
export type ManagedRequest = {
  replace?: string
  recoveredEnrollment?: Record<string, unknown>
  id: string
  kind: 'pairing' | 'pin_reset'
  employeeId: string
  state: 'invited' | 'pending' | 'approved' | 'consumed' | 'denied' | 'expired' | 'cancelled'
  inviteHash: string
  pollHash: string
  deviceId: string
  publicKey: string
  matchingCode: string
  alias: string
  security: number
  expiresAt: number
}
export type LogEntry = {
  at: number
  op: string
  method: string
  path: string
  device: string | undefined
  nonce: string | undefined
  status: number
  code: string | undefined
}

export class FakeServer {
  readonly clock: FakeClock
  readonly groupId = 31
  readonly groupName = 'fixture-configured-composite-group'
  readonly employees = new Map<string, Employee>()
  readonly devices = new Map<string, Device>()
  readonly #retired = new Map<string, Device>()
  readonly sessions: Session[] = []
  readonly requests = new Map<string, ManagedRequest>()
  readonly nonces = new Map<string, { deviceId: string; expiresAt: number; used: boolean }>()
  readonly log: LogEntry[] = []
  /** Every credential this server ever issued, for leak scanning. */
  readonly issued: { kind: string; value: string }[] = []
  /** Contract violations observed in client requests (credentials on anonymous routes, etc.). */
  readonly violations: string[] = []
  readonly gatewayCalls: { path: string; deviceId: string; employeeId: string }[] = []
  capabilities: unknown
  capabilitiesStatus = 200
  /** Device catalogue chat IDs (GET /device/models). */
  chatModels: string[] = ['fixture-chat-alias']
  accessLifetimeMs = 10 * 60_000
  refreshLifetimeMs = 30 * 24 * 60 * 60_000
  requestLifetimeMs = 5 * 60_000
  /** When set, error bodies carry this raw diagnostic instead of the bare code (a leaky server). */
  leakMessage: string | undefined
  readonly #mutators = new Map<string, ((value: Record<string, unknown>) => Record<string, unknown>)[]>()
  readonly #forced = new Map<string, WireResponse[]>()

  constructor(clock: FakeClock) {
    this.clock = clock
    this.capabilities = {
      protocol: 1,
      client_protocol_min: 1,
      enabled: true,
      pin_digits: 8,
      approval_poll_seconds: 5,
      heartbeat_seconds: 60,
      presence_stale_seconds: 180,
      features: { employee_key_quota: true, owner_inbox: true, images: true, device_keys_v2: true },
      gateway_paths: ['GET /v1/models', 'POST /v1/chat/completions', 'POST /v1/images/generations']
    }
  }

  // ----------------------------------------------------------------------------------------------------
  // Owner-side controls (the boss's web account in the real system)

  addEmployee(name = 'Fixture Employee A', images = true): string {
    const id = randomUUID()
    this.employees.set(id, {
      id,
      name,
      status: 'active',
      security: 1,
      version: 1,
      salt: opaque(),
      pinHash: null,
      pinLocked: false,
      pinFailed: 0,
      pinVersion: 0,
      images
    })
    return id
  }

  invite(employeeId: string, replace?: string): string {
    const employee = this.#employee(employeeId)
    if (replace && this.devices.get(replace)?.employeeId !== employeeId) throw Error('Invalid invitation')
    const invitation = `hgi1.${opaque()}`
    this.issued.push({ kind: 'invitation', value: invitation })
    const id = randomUUID()
    this.requests.set(id, {
      id,
      kind: 'pairing',
      ...(replace && { replace }),
      employeeId,
      state: 'invited',
      inviteHash: digest(invitation),
      pollHash: '',
      deviceId: '',
      publicKey: '',
      matchingCode: '',
      alias: '',
      security: employee.security,
      expiresAt: this.clock.now() + this.requestLifetimeMs
    })
    return invitation
  }

  requestByCode(matchingCode: string): ManagedRequest {
    for (const request of this.requests.values()) if (request.matchingCode === matchingCode) return request
    throw new Error('no request with that matching code')
  }

  approve(requestId: string): void {
    const request = this.#expire(this.#request(requestId))
    if (request.state !== 'pending') throw new Error(`cannot approve ${request.state}`)
    request.state = 'approved'
    if (request.kind === 'pin_reset') {
      const employee = this.#employee(request.employeeId)
      employee.pinLocked = true
      employee.version++
      this.#revokeSessions(session => session.employeeId === employee.id)
    }
  }

  deny(requestId: string): void {
    const request = this.#expire(this.#request(requestId))
    if (request.state !== 'pending') throw new Error(`cannot deny ${request.state}`)
    request.state = 'denied'
  }

  pauseEmployee(id: string, paused = true): void {
    const employee = this.#employee(id)
    employee.status = paused ? 'paused' : 'active'
    employee.version++
  }

  setImages(id: string, images: boolean): void {
    const employee = this.#employee(id)
    employee.images = images
    employee.version++
  }

  revokeDevice(id: string): void {
    const device = this.devices.get(id)
    if (!device) throw new Error('no such device')
    device.status = 'revoked'
    this.#revokeSessions(session => session.deviceId === id)
  }

  /** Assigned-key replacement / security event: every device grant of the employee needs new pairing. */
  replaceKey(employeeId: string): void {
    const employee = this.#employee(employeeId)
    employee.security++
    employee.version++
    this.#revokeSessions(session => session.employeeId === employeeId)
  }

  liveSessions(deviceId?: string): Session[] {
    const now = this.clock.now()
    return this.sessions.filter(
      session =>
        !session.revoked && session.refreshExpiresAt > now && (!deviceId || session.deviceId === deviceId)
    )
  }

  devicesOf(employeeId: string): Device[] {
    return [...this.devices.values()].filter(device => device.employeeId === employeeId)
  }

  // ----------------------------------------------------------------------------------------------------
  // Adversarial knobs

  /** Mutates the next successful JSON response of an operation (e.g. inject privacy sentinels). */
  mutateNext(op: string, mutate: (value: Record<string, unknown>) => Record<string, unknown>): void {
    const list = this.#mutators.get(op) ?? []
    list.push(mutate)
    this.#mutators.set(op, list)
  }

  /** Answers the next request for an operation with a fixed response, without processing it. */
  forceNext(op: string, status: number, body: unknown): void {
    const list = this.#forced.get(op) ?? []
    list.push({
      status,
      body: typeof body === 'string' ? encoder.encode(body) : encoder.encode(JSON.stringify(body))
    })
    this.#forced.set(op, list)
  }

  // ----------------------------------------------------------------------------------------------------
  // HTTP surface

  async handle(request: WireRequest): Promise<WireResponse> {
    const op = operationOf(request.path)
    const forced = this.#forced.get(op)?.shift()
    if (forced) return this.#record(request, op, forced, undefined)
    let response: WireResponse
    let code: ManagedCode | undefined
    try {
      response = this.#route(request, op)
      const mutate = this.#mutators.get(op)?.shift()
      if (mutate && response.status === 200) {
        const value = JSON.parse(new TextDecoder().decode(response.body))
        response = json(200, mutate(value))
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      code = error.code
      response = op === 'gateway' ? this.#gatewayError(code) : this.#managedError(code)
    }
    return this.#record(request, op, response, code)
  }

  #record(request: WireRequest, op: string, response: WireResponse, code: string | undefined): WireResponse {
    const headers = lower(request.headers)
    this.log.push({
      at: this.clock.now(),
      op,
      method: request.method,
      path: request.path,
      device: headers?.get('x-harness-device'),
      nonce: headers?.get('x-harness-nonce'),
      status: response.status,
      code
    })
    return response
  }

  #managedError(code: ManagedCode): WireResponse {
    return json(STATUS[code], { code, message: this.leakMessage ?? code })
  }

  #gatewayError(code: ManagedCode): WireResponse {
    return json(STATUS[code], {
      error: {
        code,
        type: 'managed_error',
        message: this.leakMessage ?? code
      }
    })
  }

  #route(request: WireRequest, op: string): WireResponse {
    const headers = lower(request.headers)
    if (!headers) throw new Refusal('MANAGED_INVALID_REQUEST')
    if (/[?#]/.test(request.path)) throw new Refusal('MANAGED_INVALID_REQUEST')
    if (request.path === CAPABILITIES_PATH) {
      if (request.method !== 'GET' || request.body.byteLength) throw new Refusal('MANAGED_INVALID_REQUEST')
      for (const name of ['authorization', 'x-harness-device', 'x-harness-nonce', 'x-harness-signature']) {
        if (headers.has(name)) this.violations.push(`capabilities carried ${name}`)
      }
      return json(this.capabilitiesStatus, this.capabilities)
    }
    if (op === 'gateway') return this.#gateway(request, headers)
    if (!(op in DEVICE_ROUTES)) return json(404, { code: 404, message: 'not found' })
    return this.#device(op as DeviceOperation, request, headers)
  }

  #device(op: DeviceOperation, request: WireRequest, headers: Map<string, string>): WireResponse {
    const route = DEVICE_ROUTES[op]
    if (request.method !== route.method) throw new Refusal('MANAGED_INVALID_REQUEST')
    const bearer = bearerOf(headers)
    if (route.auth === 'none' && bearer !== undefined) {
      this.violations.push(`${op} carried a bearer credential`)
      throw new Refusal('MANAGED_INVALID_REQUEST')
    }
    const body = route.method === 'GET' ? emptyBody(request) : strictBody(request, headers, BODY_FIELDS[op])
    switch (op) {
      case 'challenge':
        return this.#challenge(body)
      case 'pair-start':
        return this.#pairStart(request, headers, body)
      case 'pair-status':
        return this.#pairStatus(request, headers, body)
      case 'pair-redeem':
        return this.#pairRedeem(request, headers, body)
      case 'refresh':
        return this.#refresh(request, headers, body)
      case 'quota':
      case 'allowance':
      case 'models':
        return this.#access(op, request, headers, bearer)
      default:
        return this.#withDevice(op, request, headers, bearer, body)
    }
  }

  #challenge(body: Record<string, unknown>): WireResponse {
    if (typeof body.device_id !== 'string' || !/^[0-9a-f]{32}$/.test(body.device_id)) {
      throw new Refusal('MANAGED_INVALID_REQUEST')
    }
    const nonce = opaque()
    this.nonces.set(nonce, { deviceId: body.device_id, expiresAt: this.clock.now() + 60_000, used: false })
    return json(200, { nonce, expires_in: 60 })
  }

  #proof(request: WireRequest, headers: Map<string, string>, publicKey: string): string {
    const device = headers.get('x-harness-device')
    const nonce = headers.get('x-harness-nonce')
    const signature = headers.get('x-harness-signature')
    if (!device || !nonce || !signature || device !== deviceIdOf(publicKey))
      throw new Refusal('MANAGED_PROOF_INVALID')
    const issued = this.nonces.get(nonce)
    if (!issued || issued.used || issued.deviceId !== device || this.clock.now() >= issued.expiresAt) {
      throw new Refusal('MANAGED_PROOF_INVALID')
    }
    issued.used = true
    const message = proofMessage({ method: request.method, path: request.path, nonce, body: request.body })
    if (!verifyProof(publicKey, message, signature)) throw new Refusal('MANAGED_PROOF_INVALID')
    return device
  }

  #pairStart(
    request: WireRequest,
    headers: Map<string, string>,
    body: Record<string, unknown>
  ): WireResponse {
    const { invitation, public_key, client_protocol, alias, hostname, os, app_version } = body
    if (body.device_key_version !== 2) throw new Refusal('MANAGED_DEVICE_KEY_UPGRADE_REQUIRED')
    if (
      client_protocol !== 1 ||
      typeof invitation !== 'string' ||
      !/^hgi1\.[A-Za-z0-9_-]{43}$/.test(invitation) ||
      typeof public_key !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(public_key) ||
      !label(alias, 80, true) ||
      !label(hostname, 80, true) ||
      !label(app_version, 40, false) ||
      (os !== 'windows' && os !== 'macos')
    ) {
      throw new Refusal('MANAGED_INVALID_REQUEST')
    }
    const deviceId = this.#proof(request, headers, public_key)
    const invited = [...this.requests.values()].find(
      item => item.kind === 'pairing' && item.inviteHash === digest(invitation)
    )
    if (!invited) throw new Refusal('MANAGED_REQUEST_EXPIRED')
    this.#expire(invited)
    if (invited.state === 'expired') throw new Refusal('MANAGED_REQUEST_EXPIRED')
    if (invited.state !== 'invited') throw new Refusal('MANAGED_REQUEST_USED')
    const employee = this.#employee(invited.employeeId)
    if (employee.status !== 'active' || employee.security !== invited.security)
      throw new Refusal('MANAGED_REAUTHORIZE_REQUIRED')
    const prior = this.devices.get(deviceId)
    if (prior && invited.replace !== deviceId) throw new Refusal('MANAGED_OWNER_DENIED')
    if (prior && prior.employeeId !== employee.id) throw new Refusal('MANAGED_OWNER_DENIED')
    const pollToken = `hgp1.${opaque()}`
    this.issued.push({ kind: 'poll', value: pollToken })
    const code = opaque().slice(0, 8).toUpperCase()
    Object.assign(invited, {
      state: 'pending',
      pollHash: digest(pollToken),
      deviceId,
      publicKey: public_key,
      matchingCode: `${code.slice(0, 4)}-${code.slice(4)}`,
      alias
    })
    return json(200, {
      request_id: invited.id,
      poll_token: pollToken,
      matching_code: invited.matchingCode,
      expires_at: iso(invited.expiresAt),
      interval: 5
    })
  }

  #poll(body: Record<string, unknown>): ManagedRequest {
    const request = typeof body.request_id === 'string' ? this.requests.get(body.request_id) : undefined
    if (!request || typeof body.poll_token !== 'string' || request.pollHash !== digest(body.poll_token)) {
      throw new Refusal('MANAGED_REQUEST_EXPIRED')
    }
    return this.#expire(request)
  }

  #pairStatus(
    request: WireRequest,
    headers: Map<string, string>,
    body: Record<string, unknown>
  ): WireResponse {
    const item = this.#poll(body)
    this.#proof(request, headers, item.publicKey)
    return json(200, {
      request_id: item.id,
      state: item.state,
      expires_at: iso(item.expiresAt),
      server_time: iso(this.clock.now())
    })
  }

  #pairRedeem(
    request: WireRequest,
    headers: Map<string, string>,
    body: Record<string, unknown>
  ): WireResponse {
    const item = this.#poll(body)
    this.#proof(request, headers, item.publicKey)
    if (item.state === 'expired') throw new Refusal('MANAGED_REQUEST_EXPIRED')
    if (item.state === 'pending') throw new Refusal('MANAGED_PAIRING_PENDING')
    if (item.state === 'denied') throw new Refusal('MANAGED_PAIRING_DENIED')
    if (
      body.recover === true &&
      item.state === 'consumed' &&
      item.kind === 'pairing' &&
      item.recoveredEnrollment &&
      this.clock.now() < item.expiresAt
    ) {
      const current = this.devices.get(item.deviceId)
      if (
        current?.status === 'active' &&
        current.secretHash === digest(String(item.recoveredEnrollment.device_token)) &&
        this.#employee(item.employeeId).security === item.security
      )
        return json(200, item.recoveredEnrollment)
    }
    if (item.state !== 'approved' || item.kind !== 'pairing') throw new Refusal('MANAGED_REQUEST_USED')
    const employee = this.#employee(item.employeeId)
    if (employee.status !== 'active' || employee.security !== item.security)
      throw new Refusal('MANAGED_REAUTHORIZE_REQUIRED')
    const prior = this.devices.get(item.deviceId)
    if (prior && (prior.employeeId !== employee.id || prior.publicKey !== item.publicKey)) {
      throw new Refusal('MANAGED_OWNER_DENIED')
    }
    if (item.replace) {
      const target = this.devices.get(item.replace)
      if (
        target?.employeeId !== employee.id ||
        target.status !== 'active' ||
        (prior && item.replace !== item.deviceId)
      )
        throw new Refusal('MANAGED_OWNER_DENIED')
      this.revokeDevice(item.replace)
      this.#retired.set(target.secretHash, target)
    }
    const token = `hgd1.${opaque()}`
    this.issued.push({ kind: 'device', value: token })
    this.devices.set(item.deviceId, {
      ...(item.replace &&
        item.replace !== item.deviceId && {
          historyLocator: digest(JSON.stringify(['employee-v1', item.replace, employee.id, this.groupId]))
        }),
      id: item.deviceId,
      employeeId: employee.id,
      publicKey: item.publicKey,
      secretHash: digest(token),
      security: item.security,
      status: 'active',
      alias: item.alias,
      lastSeen: this.clock.now()
    })
    this.#revokeSessions(session => session.deviceId === item.deviceId)
    item.state = 'consumed'
    item.recoveredEnrollment = {
      protocol: 1,
      mode: 'managed',
      employee_id: employee.id,
      employee_name: employee.name,
      device_id: item.deviceId,
      alias: item.alias,
      device_token: token,
      group_id: this.groupId,
      group_name: this.groupName,
      pin_set: employee.pinHash !== null
    }
    return json(200, item.recoveredEnrollment)
  }

  #withDevice(
    op: DeviceOperation,
    request: WireRequest,
    headers: Map<string, string>,
    bearer: string | undefined,
    body: Record<string, unknown>
  ): WireResponse {
    if (bearer === undefined || !/^hgd1\.[A-Za-z0-9_-]{43}$/.test(bearer))
      throw new Refusal('MANAGED_DEVICE_REVOKED')
    const device =
      [...this.devices.values()].find(item => item.secretHash === digest(bearer)) ??
      (op === 'binding' ? this.#retired.get(digest(bearer)) : undefined)
    if (!device) throw new Refusal('MANAGED_DEVICE_REVOKED')
    this.#proof(request, headers, device.publicKey)
    if (op === 'binding') {
      const employee = this.#employee(device.employeeId)
      return json(200, {
        version: 2,
        employee_id: employee.id,
        device_id: device.id,
        state:
          device.status === 'revoked'
            ? 'retired'
            : employee.security !== device.security
              ? 'reauthorize'
              : employee.status === 'active'
                ? 'active'
                : 'paused'
      })
    }
    if (op === 'lock' || op === 'signout' || op === 'disconnect') {
      // Retirement works even while paused or key-replaced: it can only reduce authority.
      if (op === 'disconnect') device.status = 'revoked'
      this.#revokeSessions(session => session.deviceId === device.id)
      return json(200, { ok: true })
    }
    const employee = this.#live(device)
    switch (op) {
      case 'heartbeat':
      case 'policy':
        device.lastSeen = this.clock.now()
        return json(200, this.#policy(employee, device))
      case 'pin-set':
        return this.#pinSet(employee, device, body)
      case 'pin-signin':
        return this.#signIn(employee, device, body)
      case 'pin-reset':
        return this.#pinReset(employee, device)
      default:
        throw new Refusal('MANAGED_INVALID_REQUEST')
    }
  }

  #pinSet(employee: Employee, device: Device, body: Record<string, unknown>): WireResponse {
    if (typeof body.pin !== 'string' || !/^[0-9]{8}$/.test(body.pin))
      throw new Refusal('MANAGED_INVALID_REQUEST')
    if (body.request_id !== undefined || body.poll_token !== undefined) {
      const item = this.#poll(body)
      if (item.kind !== 'pin_reset' || item.deviceId !== device.id || item.employeeId !== employee.id) {
        throw new Refusal('MANAGED_OWNER_DENIED')
      }
      if (item.state === 'expired') throw new Refusal('MANAGED_REQUEST_EXPIRED')
      if (item.state !== 'approved') throw new Refusal('MANAGED_REQUEST_USED')
      item.state = 'consumed'
    } else if (employee.pinHash !== null || employee.pinLocked) {
      throw new Refusal('MANAGED_REVISION_CONFLICT')
    }
    employee.pinHash = digest(employee.salt + body.pin)
    employee.pinVersion++
    employee.pinFailed = 0
    employee.pinLocked = false
    employee.version++
    this.#revokeSessions(session => session.employeeId === employee.id)
    return json(200, { ok: true })
  }

  #signIn(employee: Employee, device: Device, body: Record<string, unknown>): WireResponse {
    if (typeof body.pin !== 'string' || !/^[0-9]{8}$/.test(body.pin))
      throw new Refusal('MANAGED_INVALID_REQUEST')
    if (employee.pinLocked || employee.pinFailed >= 10) throw new Refusal('MANAGED_PIN_LOCKED')
    if (employee.pinHash === null) throw new Refusal('MANAGED_PIN_REQUIRED')
    if (employee.pinHash !== digest(employee.salt + body.pin)) {
      employee.pinFailed++
      if (employee.pinFailed >= 10) {
        employee.pinLocked = true
        throw new Refusal('MANAGED_PIN_LOCKED')
      }
      throw new Refusal('MANAGED_PIN_INVALID')
    }
    employee.pinFailed = 0
    // One live session per installation: a new sign-in retires earlier ones on this device.
    this.#revokeSessions(session => session.deviceId === device.id)
    const access = `hga1.${opaque()}`
    const refresh = `hgr1.${opaque()}`
    this.issued.push({ kind: 'access', value: access }, { kind: 'refresh', value: refresh })
    const now = this.clock.now()
    const session: Session = {
      id: randomUUID(),
      deviceId: device.id,
      employeeId: employee.id,
      accessHash: digest(access),
      refreshHash: digest(refresh),
      usedRefresh: new Set(),
      revoked: false,
      expiresAt: now + this.accessLifetimeMs,
      refreshExpiresAt: now + this.refreshLifetimeMs,
      security: employee.security,
      pinVersion: employee.pinVersion,
      createdAt: now
    }
    this.sessions.push(session)
    return json(200, this.#sessionDto(employee, device, session, access, refresh))
  }

  #pinReset(employee: Employee, device: Device): WireResponse {
    for (const item of this.requests.values()) this.#expire(item)
    const open = [...this.requests.values()].some(
      item =>
        item.kind === 'pin_reset' &&
        item.employeeId === employee.id &&
        (item.state === 'pending' || item.state === 'approved')
    )
    if (open) throw new Refusal('MANAGED_REVISION_CONFLICT')
    const pollToken = `hgp1.${opaque()}`
    this.issued.push({ kind: 'poll', value: pollToken })
    const code = opaque().slice(0, 8).toUpperCase()
    const item: ManagedRequest = {
      id: randomUUID(),
      kind: 'pin_reset',
      employeeId: employee.id,
      state: 'pending',
      inviteHash: '',
      pollHash: digest(pollToken),
      deviceId: device.id,
      publicKey: device.publicKey,
      matchingCode: `${code.slice(0, 4)}-${code.slice(4)}`,
      alias: device.alias,
      security: employee.security,
      expiresAt: this.clock.now() + this.requestLifetimeMs
    }
    this.requests.set(item.id, item)
    return json(200, {
      request_id: item.id,
      poll_token: pollToken,
      matching_code: item.matchingCode,
      expires_at: iso(item.expiresAt),
      interval: 5
    })
  }

  #refresh(request: WireRequest, headers: Map<string, string>, body: Record<string, unknown>): WireResponse {
    const token = body.refresh_token
    if (typeof token !== 'string' || !/^hgr1\.[A-Za-z0-9_-]{43}$/.test(token))
      throw new Refusal('MANAGED_SESSION_EXPIRED')
    const hash = digest(token)
    const session = this.sessions.find(item => item.refreshHash === hash || item.usedRefresh.has(hash))
    if (!session) throw new Refusal('MANAGED_SESSION_EXPIRED')
    const device = this.devices.get(session.deviceId)
    if (!device) throw new Refusal('MANAGED_DEVICE_REVOKED')
    this.#proof(request, headers, device.publicKey)
    const employee = this.#live(device)
    if (session.refreshHash !== hash) {
      // Reuse of an already rotated refresh token with valid proof revokes that session.
      session.revoked = true
      throw new Refusal('MANAGED_SESSION_EXPIRED')
    }
    const now = this.clock.now()
    if (
      session.revoked ||
      now >= session.refreshExpiresAt ||
      employee.pinLocked ||
      employee.pinVersion !== session.pinVersion ||
      employee.security !== session.security
    ) {
      throw new Refusal('MANAGED_SESSION_EXPIRED')
    }
    const access = `hga1.${opaque()}`
    const refresh = `hgr1.${opaque()}`
    this.issued.push({ kind: 'access', value: access }, { kind: 'refresh', value: refresh })
    session.usedRefresh.add(session.refreshHash)
    session.refreshHash = digest(refresh)
    session.accessHash = digest(access)
    session.expiresAt = now + this.accessLifetimeMs
    return json(200, this.#sessionDto(employee, device, session, access, refresh))
  }

  #sessionFor(bearer: string | undefined): Session {
    if (bearer === undefined || !/^hga1\.[A-Za-z0-9_-]{43}$/.test(bearer))
      throw new Refusal('MANAGED_SESSION_EXPIRED')
    const session = this.sessions.find(item => item.accessHash === digest(bearer))
    if (!session || session.revoked || this.clock.now() >= session.expiresAt)
      throw new Refusal('MANAGED_SESSION_EXPIRED')
    return session
  }

  #access(
    op: 'quota' | 'models' | 'allowance',
    request: WireRequest,
    headers: Map<string, string>,
    bearer: string | undefined
  ) {
    const session = this.#sessionFor(bearer)
    const device = this.devices.get(session.deviceId) as Device
    this.#proof(request, headers, device.publicKey)
    const employee = this.#live(device)
    if (
      employee.pinVersion !== session.pinVersion ||
      employee.security !== session.security ||
      employee.pinLocked
    ) {
      throw new Refusal('MANAGED_SESSION_EXPIRED')
    }
    if (op === 'allowance')
      return json(200, {
        ...(device.historyLocator && { history_locator_v1: device.historyLocator }),
        version: 2,
        employee_id: employee.id,
        device_id: device.id,
        group_id: this.groupId,
        key_mode: 'dedicated',
        scope: 'employee_key',
        shared_across_devices: true,
        currency: 'USD',
        used: 3.5,
        limit: 20,
        remaining: 16.5,
        observed_at: iso(this.clock.now()),
        windows: [{ name: '7d', limit: 4, used: 4, remaining: 0 }]
      })
    if (op === 'quota') {
      return json(200, {
        employee_id: employee.id,
        scope: 'employee_key',
        shared_across_devices: true,
        unlimited: false,
        used: 3.5,
        limit: 20,
        remaining: 16.5,
        windows: [],
        currency: 'USD',
        observed_at: iso(this.clock.now())
      })
    }
    return json(200, {
      group_id: this.groupId,
      source: 'authenticated_group_catalogue',
      chat_models: [...this.chatModels],
      image_models: employee.images ? ['fixture-image-alias'] : [],
      max_reasoning_effort: '',
      observed_at: iso(this.clock.now()),
      availability: 'configured_not_live_verified'
    })
  }

  #gateway(request: WireRequest, headers: Map<string, string>): WireResponse {
    if (!GATEWAY_ROUTES.includes(`${request.method} ${request.path}`))
      throw new Refusal('MANAGED_ACCESS_UNAVAILABLE')
    const session = this.#sessionFor(bearerOf(headers))
    const device = this.devices.get(session.deviceId) as Device
    this.#proof(request, headers, device.publicKey)
    const employee = this.#live(device)
    if (
      employee.pinVersion !== session.pinVersion ||
      employee.security !== session.security ||
      employee.pinLocked
    ) {
      throw new Refusal('MANAGED_SESSION_EXPIRED')
    }
    if (request.path === '/v1/images/generations' && !employee.images)
      throw new Refusal('MANAGED_MODEL_UNAVAILABLE')
    this.gatewayCalls.push({ path: request.path, deviceId: device.id, employeeId: employee.id })
    if (request.path === '/v1/models')
      return json(200, {
        object: 'list',
        data: [{ id: 'fixture-chat-alias', object: 'model', owned_by: 'managed' }]
      })
    return json(200, { id: 'synthetic-completion', object: 'chat.completion', choices: [] })
  }

  #live(device: Device): Employee {
    if (device.status === 'revoked') throw new Refusal('MANAGED_DEVICE_REVOKED')
    if (device.status !== 'active') throw new Refusal('MANAGED_EMPLOYEE_PAUSED')
    const employee = this.employees.get(device.employeeId)
    if (!employee) throw new Refusal('MANAGED_DEVICE_REVOKED')
    if (employee.status !== 'active') throw new Refusal('MANAGED_EMPLOYEE_PAUSED')
    if (employee.security !== device.security) throw new Refusal('MANAGED_REAUTHORIZE_REQUIRED')
    return employee
  }

  #policy(employee: Employee, device: Device): Record<string, unknown> {
    return {
      protocol: 1,
      employee_id: employee.id,
      employee_name: employee.name,
      device_id: device.id,
      alias: device.alias,
      group_id: this.groupId,
      group_name: this.groupName,
      pin_set: employee.pinHash !== null,
      pin_locked: employee.pinLocked,
      images: employee.images,
      security_version: employee.security,
      policy_version: employee.version,
      server_time: iso(this.clock.now())
    }
  }

  #sessionDto(employee: Employee, device: Device, session: Session, access: string, refresh: string) {
    return {
      mode: 'managed',
      protocol: 1,
      employee_id: employee.id,
      employee_name: employee.name,
      device_id: device.id,
      alias: device.alias,
      group_id: this.groupId,
      group_name: this.groupName,
      access_token: access,
      refresh_token: refresh,
      expires_at: iso(session.expiresAt),
      refresh_expires_at: iso(session.refreshExpiresAt)
    }
  }

  #revokeSessions(match: (session: Session) => boolean): void {
    for (const session of this.sessions) if (match(session)) session.revoked = true
  }

  #employee(id: string): Employee {
    const employee = this.employees.get(id)
    if (!employee) throw new Error('no such employee')
    return employee
  }

  #request(id: string): ManagedRequest {
    const request = this.requests.get(id)
    if (!request) throw new Error('no such request')
    return request
  }

  #expire(request: ManagedRequest): ManagedRequest {
    const open = request.state === 'invited' || request.state === 'pending' || request.state === 'approved'
    if (open && this.clock.now() >= request.expiresAt) request.state = 'expired'
    return request
  }
}

const BODY_FIELDS: Record<DeviceOperation, { allowed: string[]; required: string[] }> = {
  challenge: { allowed: ['device_id'], required: ['device_id'] },
  'pair-start': {
    allowed: [
      'invitation',
      'public_key',
      'client_protocol',
      'device_key_version',
      'alias',
      'hostname',
      'os',
      'app_version'
    ],
    required: [
      'invitation',
      'public_key',
      'client_protocol',
      'device_key_version',
      'alias',
      'hostname',
      'os',
      'app_version'
    ]
  },
  'pair-status': { allowed: ['request_id', 'poll_token'], required: ['request_id', 'poll_token'] },
  'pair-redeem': { allowed: ['request_id', 'poll_token', 'recover'], required: ['request_id', 'poll_token'] },
  'pin-set': { allowed: ['pin', 'request_id', 'poll_token'], required: ['pin'] },
  'pin-signin': { allowed: ['pin'], required: ['pin'] },
  'pin-reset': { allowed: [], required: [] },
  refresh: { allowed: ['refresh_token'], required: ['refresh_token'] },
  lock: { allowed: [], required: [] },
  signout: { allowed: [], required: [] },
  disconnect: { allowed: [], required: [] },
  heartbeat: { allowed: [], required: [] },
  policy: { allowed: [], required: [] },
  binding: { allowed: [], required: [] },
  allowance: { allowed: [], required: [] },
  quota: { allowed: [], required: [] },
  models: { allowed: [], required: [] }
}

export function operationOf(path: string): string {
  if (path === CAPABILITIES_PATH) return 'capabilities'
  if (path.startsWith(`${DEVICE_PATH}/`)) return path.slice(DEVICE_PATH.length + 1)
  if (path.startsWith('/v1/')) return 'gateway'
  return 'other'
}

function json(status: number, value: unknown): WireResponse {
  return { status, body: encoder.encode(JSON.stringify(value)) }
}

/** Lower-cased header map; null when a header occurs twice under different casing. */
function lower(headers: Readonly<Record<string, string>>): Map<string, string> | null {
  const map = new Map<string, string>()
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase()
    if (map.has(key)) return null
    map.set(key, value)
  }
  return map
}

function bearerOf(headers: Map<string, string>): string | undefined {
  const value = headers.get('authorization')
  if (value === undefined) return undefined
  return value.startsWith('Bearer ') ? value.slice(7) : ''
}

function emptyBody(request: WireRequest): Record<string, unknown> {
  if (request.body.byteLength !== 0) throw new Refusal('MANAGED_INVALID_REQUEST')
  return {}
}

function strictBody(
  request: WireRequest,
  headers: Map<string, string>,
  fields: { allowed: string[]; required: string[] }
): Record<string, unknown> {
  if (headers.get('content-type') !== 'application/json') throw new Refusal('MANAGED_INVALID_REQUEST')
  if (request.body.byteLength > CONTROL_BODY_LIMIT) throw new Refusal('MANAGED_INVALID_REQUEST')
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(request.body))
  } catch {
    throw new Refusal('MANAGED_INVALID_REQUEST')
  }
  if (!isObject(value)) throw new Refusal('MANAGED_INVALID_REQUEST')
  for (const key of Object.keys(value))
    if (!fields.allowed.includes(key)) throw new Refusal('MANAGED_INVALID_REQUEST')
  for (const key of fields.required) if (!(key in value)) throw new Refusal('MANAGED_INVALID_REQUEST')
  return value
}

function label(value: unknown, limit: number, empty: boolean): boolean {
  return (
    typeof value === 'string' &&
    (empty || value !== '') &&
    value.trim() === value &&
    [...value].length <= limit &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  )
}
