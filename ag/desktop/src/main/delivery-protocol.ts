import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Problem, type Issue } from '../shared.ts'
import { grantOf, parseSession, type Session } from './client.ts'
import { renewalIssue } from './renewal.ts'

// Personal desktop delivery receipts v1 (frozen private contract, baseline
// 5d0e4c9b). Pure rules only: identity, proof derivation and strict DTO
// checks. Nothing here performs I/O or logs. A secret leaves the main process
// only in a delivery request body or inside a record handed to an encrypted save.

export const DELIVERY_ACK_SECONDS = 300
export const DELIVERY_BODY_LIMIT = 2048
export const DELIVERY_RESPONSE_LIMIT = 65536
const LIFETIME_SECONDS = 30 * 86400
const DOMAIN = 'AG-Desktop-Delivery-v1'

export type DeliveryPhase = 'pending' | 'activating' | 'active' | 'cancelled' | 'expired'
export type ProofPurpose = 'access' | 'refresh' | 'wallet'
export type DeliveryIdentity = { id: string; secret: string }
// The browser-approved PKCE tuple, consumed once by prepare.
export type Authorization = { code: string; verifier: string; redirect: string }
// What this exchange may deliver. A renewal is bound to one account and to the
// grant it may replace; scope flags mirror the authorize URL (wallets=1, images=1).
export type DeliveryBinding = {
  mode: 'login' | 'renewal'
  owner?: string
  replaces?: string
  wallets: boolean
  images: boolean
}
export type DeliveryWallet = { group_id: number; group_name: string; group_platform: string }
export type DeliveryProfile = {
  user_id: number
  label: string
  group_id: number
  group_name: string
  group_platform: string
  image_group_ids: number[]
  wallets: DeliveryWallet[]
}
export type DeliveryReceipt = {
  version: 1
  delivery_id: string
  grant_id: string
  phase: DeliveryPhase
  ack_deadline: number
  grant_expires: number
  profile: DeliveryProfile
  session: Record<string, unknown> | null
  initial_refresh_usable: boolean
  runtime_available: boolean
}
// The client's encrypted record of one attempt. 'preparing' holds the PKCE
// tuple until AG answers; 'prepared' holds what derives every initial proof;
// 'cancelling' means only an exact cancel may follow.
export type DeliveryStage = 'preparing' | 'prepared' | 'cancelling'
export type DeliveryRecord = {
  v: 1
  origin: string
  id: string
  secret: string
  binding: DeliveryBinding
  stage: DeliveryStage
  // Encrypted local policy only. Absence on pre-policy records means review.
  // Only a drained, uncancelled quit can authorize one automatic restart.
  restart?: 'review' | 'once'
  created: number
  pkce?: Authorization
  grant?: string
  profile?: DeliveryProfile
  deadline?: number
}

const reasons = {
  DESKTOP_DELIVERY_INVALID_REQUEST: 400,
  DESKTOP_DELIVERY_UNKNOWN: 404,
  DESKTOP_DELIVERY_CONFLICT: 409,
  DESKTOP_DELIVERY_CANCELLED: 409,
  DESKTOP_DELIVERY_EXPIRED: 410,
  DESKTOP_DELIVERY_LIMIT: 429,
  DESKTOP_DELIVERY_UNAVAILABLE: 503,
  DESKTOP_APPROVAL_REQUIRED: 403,
  DESKTOP_ASSIGNMENT_CHANGED: 401,
  DESKTOP_EXPIRED: 401,
  DESKTOP_GROUP_DENIED: 403,
  DESKTOP_DEVICE_LIMIT: 403,
  DESKTOP_LIMIT: 429
} as const
export type DeliveryReason = keyof typeof reasons

export type DeliveryFailure =
  | 'busy'
  | 'capability'
  | 'device'
  | 'storage'
  | 'offline'
  | 'timeout'
  | 'unavailable'
  | 'approval'
  | 'assignmentChanged'
  | 'expired'
  | 'cancelled'
  | 'cancelUnconfirmed'
  | 'account'
  | 'scope'
  | 'conflict'
  | 'lost'
  | 'group'
  | 'limit'
  | 'rate'
  | 'protocol'
const failureIssues: Record<DeliveryFailure, Issue> = {
  busy: 'busy',
  capability: 'protocol',
  device: 'imagesUnsupported',
  storage: 'storage',
  offline: 'offline',
  timeout: 'timeout',
  unavailable: 'service',
  approval: 'deliveryApproval',
  assignmentChanged: 'deliveryAssignmentChanged',
  expired: 'expired',
  cancelled: 'denied',
  cancelUnconfirmed: 'cancelUnconfirmed',
  account: 'accountMismatch',
  scope: 'protocol',
  conflict: 'busy',
  lost: 'expired',
  group: 'noGroup',
  limit: 'deviceLimit',
  rate: 'rate',
  protocol: 'protocol'
}
// A Problem, so existing handlers show a known issue. Its message is the fixed
// issue code: never a response body, token or secret. A renewal maps through
// renewalIssue, so a failed replacement never reads as the active grant
// expiring ('expired' signs out a connected Workbench).
export class DeliveryProblem extends Problem {
  readonly failure: DeliveryFailure
  // An encrypted record remains for a later resume or exact cancel.
  readonly kept: boolean
  constructor(failure: DeliveryFailure, kept = false, mode: DeliveryBinding['mode'] = 'login') {
    const code = failureIssues[failure]
    super(mode === 'renewal' ? renewalIssue(new Problem(code)) : code)
    this.failure = failure
    this.kept = kept
  }
}
function fail(failure: DeliveryFailure = 'protocol'): never {
  throw new DeliveryProblem(failure)
}

type Json = Record<string, unknown>
function plain(value: unknown): value is Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
// Every required key present and nothing outside required and optional.
function exact(value: Json, required: readonly string[], optional: readonly string[] = []) {
  return (
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key))
  )
}
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const platform = (s: unknown): s is string => typeof s === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(s)
// The same visible-text rule as parseSession labels, without rewriting the value.
const text = (s: unknown): s is string =>
  typeof s === 'string' && s.length <= 512 && s.replace(/[\x00-\x1F‪-‮⁦-⁩]/g, '').trim().length > 0
const sameSet = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every(value => b.includes(value))

// 32 random bytes as canonical base64url without padding (43 characters).
export function canonicalKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[\w-]{43}$/.test(value) &&
    Buffer.from(value, 'base64url').toString('base64url') === value
  )
}
export function validIdentity(value: unknown): value is DeliveryIdentity {
  return (
    plain(value) &&
    exact(value, ['id', 'secret']) &&
    typeof value.id === 'string' &&
    /^[0-9a-f]{32}$/.test(value.id) &&
    canonicalKey(value.secret)
  )
}
// A new random identity per attempt, generated before anything is sent.
export function newIdentity(random: (size: number) => Buffer = randomBytes): DeliveryIdentity {
  const identity = { id: random(16).toString('hex'), secret: random(32).toString('base64url') }
  if (!validIdentity(identity)) fail()
  return identity
}

export function deliveryMessage(grant: string, purpose: ProofPurpose, group: number) {
  if (
    !canonicalKey(grant) ||
    !positive(group) ||
    (purpose !== 'access' && purpose !== 'refresh' && purpose !== 'wallet')
  )
    fail()
  // LF separated, no final LF, decimal group ID.
  return Buffer.from(DOMAIN + '\n' + grant + '\n' + purpose + '\n' + String(group), 'utf8')
}
export function deliveryNonce(secret: string, grant: string, purpose: ProofPurpose, group: number) {
  if (!canonicalKey(secret)) fail()
  return createHmac('sha256', Buffer.from(secret, 'base64url'))
    .update(deliveryMessage(grant, purpose, group))
    .digest('base64url')
}
export type DeliveryProofs = {
  access: string
  refresh: string
  wallets: { groupId: number; access: string }[]
}
// Every initial opaque proof follows from the secret, grant ID and profile.
// They are derived on demand and never stored separately.
export function deriveProofs(secret: string, grant: string, profile: DeliveryProfile): DeliveryProofs {
  return {
    access: 'agd1.' + grant + '.' + deliveryNonce(secret, grant, 'access', profile.group_id),
    refresh: 'agdr1.' + grant + '.' + deliveryNonce(secret, grant, 'refresh', profile.group_id),
    wallets: profile.wallets.map(w => ({
      groupId: w.group_id,
      access: 'agd1.' + grant + '.' + deliveryNonce(secret, grant, 'wallet', w.group_id)
    }))
  }
}
// Server-side digests, exactly as legacy grants (for vectors and diagnostics).
export const proofDigest = (token: string) => createHash('sha256').update(token, 'utf8').digest('base64url')
export function receiptDigest(secret: string) {
  if (!canonicalKey(secret)) fail()
  return proofDigest(secret)
}
// Constant time over fixed-size digests, whatever the input lengths.
export function sameProof(a: string, b: string) {
  return timingSafeEqual(
    createHash('sha256').update(a, 'utf8').digest(),
    createHash('sha256').update(b, 'utf8').digest()
  )
}

const STRING = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
// JSON.parse silently keeps the last duplicate key. Delivery DTOs are small,
// so reject duplicates, keys outside snake_case, deep nesting and trailing data.
export function strictJSON(source: string, depthLimit = 6): unknown {
  let at = 0
  const space = () => {
    while (at < source.length && ' \t\n\r'.includes(source[at])) at++
  }
  const token = (pattern: RegExp) => {
    pattern.lastIndex = at
    const match = pattern.exec(source)
    if (!match) fail()
    at = pattern.lastIndex
    return match[0]
  }
  const value = (depth: number): unknown => {
    space()
    const c = source[at]
    if (c === '[' || c === '{') {
      if (depth >= depthLimit) fail()
      at++
      space()
      const close = c === '[' ? ']' : '}'
      const list: unknown[] = []
      const object: Json = {}
      if (source[at] === close) {
        at++
        return c === '[' ? list : object
      }
      for (;;) {
        if (c === '[') list.push(value(depth + 1))
        else {
          space()
          const key = JSON.parse(token(STRING)) as string
          if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || Object.hasOwn(object, key)) fail()
          space()
          if (source[at] !== ':') fail()
          at++
          object[key] = value(depth + 1)
        }
        space()
        if (source[at] === ',') {
          at++
          continue
        }
        if (source[at] !== close) fail()
        at++
        return c === '[' ? list : object
      }
    }
    if (c === '"') return JSON.parse(token(STRING))
    for (const [word, literal] of [
      ['true', true],
      ['false', false],
      ['null', null]
    ] as const)
      if (source.startsWith(word, at)) {
        at += word.length
        return literal
      }
    return Number(token(NUMBER))
  }
  const result = value(0)
  space()
  if (at !== source.length) fail()
  return result
}

const PHASES: readonly DeliveryPhase[] = ['pending', 'activating', 'active', 'cancelled', 'expired']
const PROFILE = ['user_id', 'label', 'group_id', 'group_name', 'group_platform', 'image_group_ids', 'wallets']
const WALLET = ['group_id', 'group_name', 'group_platform']
const RECEIPT = [
  'version',
  'delivery_id',
  'grant_id',
  'phase',
  'ack_deadline',
  'grant_expires',
  'profile',
  'session',
  'initial_refresh_usable',
  'runtime_available'
]
const SESSION = [
  'user_id',
  'label',
  'key_id',
  'group_id',
  'group_name',
  'group_platform',
  'access_token',
  'refresh_token',
  'grant_expires',
  'expires_in',
  'protocol'
]
const SESSION_WALLET = ['group_id', 'group_name', 'group_platform', 'access_token']

// Exactly the approved immutable consent: no balance, key, subscription,
// provider data or unrelated group. Arrays are always arrays.
export function parseProfile(value: unknown): DeliveryProfile {
  if (!plain(value) || !exact(value, PROFILE)) fail()
  const { user_id, label, group_id, group_name, group_platform, image_group_ids, wallets } = value
  if (
    !positive(user_id) ||
    !text(label) ||
    !positive(group_id) ||
    !text(group_name) ||
    !platform(group_platform) ||
    !Array.isArray(wallets) ||
    wallets.length >= 64 ||
    !Array.isArray(image_group_ids)
  )
    fail()
  const groups = new Set<number>([group_id])
  const list = wallets.map((row: unknown) => {
    if (
      !plain(row) ||
      !exact(row, WALLET) ||
      !positive(row.group_id) ||
      groups.has(row.group_id) ||
      !text(row.group_name) ||
      !platform(row.group_platform)
    )
      fail()
    groups.add(row.group_id)
    return { group_id: row.group_id, group_name: row.group_name, group_platform: row.group_platform }
  })
  const images: unknown[] = image_group_ids
  if (new Set(images).size !== images.length || !images.every(g => positive(g) && groups.has(g))) fail()
  return {
    user_id,
    label,
    group_id,
    group_name,
    group_platform,
    image_group_ids: images as number[],
    wallets: list
  }
}
export function sameProfile(a: DeliveryProfile, b: DeliveryProfile) {
  const flat = (p: DeliveryProfile) =>
    JSON.stringify([
      p.user_id,
      p.label,
      p.group_id,
      p.group_name,
      p.group_platform,
      p.image_group_ids,
      p.wallets.map(w => [w.group_id, w.group_name, w.group_platform])
    ])
  return flat(a) === flat(b)
}

export type ReceiptSource = 'prepare' | 'status' | 'ack'
// prepare, status and ack success. Only an ACK of an active receipt whose
// initial proofs are current may carry a session.
export function parseReceipt(value: unknown, deliveryId: string, source: ReceiptSource): DeliveryReceipt {
  if (!plain(value) || !exact(value, RECEIPT)) fail()
  const {
    version,
    delivery_id,
    grant_id,
    phase,
    ack_deadline,
    grant_expires,
    session,
    initial_refresh_usable: usable,
    runtime_available: runtime
  } = value
  if (
    version !== 1 ||
    delivery_id !== deliveryId ||
    !canonicalKey(grant_id) ||
    !PHASES.includes(phase as DeliveryPhase) ||
    !positive(ack_deadline) ||
    !whole(grant_expires) ||
    typeof usable !== 'boolean' ||
    typeof runtime !== 'boolean' ||
    (session !== null && !plain(session))
  )
    fail()
  const profile = parseProfile(value.profile)
  const allocated = grant_expires > 0
  const terminal = phase === 'cancelled' || phase === 'expired'
  if (
    (allocated &&
      (grant_expires <= ack_deadline - DELIVERY_ACK_SECONDS ||
        grant_expires > ack_deadline + LIFETIME_SECONDS)) ||
    (phase === 'pending' && (allocated || runtime || usable)) ||
    (phase === 'activating' && (!allocated || runtime || usable)) ||
    (phase === 'active' && (!allocated || (usable && !runtime))) ||
    (terminal && usable) ||
    (session !== null && (source !== 'ack' || phase !== 'active' || !usable || !runtime))
  )
    fail()
  return {
    version: 1,
    delivery_id: deliveryId,
    grant_id,
    phase: phase as DeliveryPhase,
    ack_deadline,
    grant_expires,
    profile,
    session,
    initial_refresh_usable: usable,
    runtime_available: runtime
  }
}
export function parseCancel(value: unknown, deliveryId: string) {
  if (
    !plain(value) ||
    !exact(value, ['version', 'delivery_id', 'phase']) ||
    value.version !== 1 ||
    value.delivery_id !== deliveryId ||
    value.phase !== 'cancelled'
  )
    fail()
}
// {code,reason,message} with code equal to the HTTP status and the fixed
// reason repeated as message. Anything else is not a recognised refusal.
export function parseRefusal(status: number, value: unknown): DeliveryReason | undefined {
  if (!plain(value) || !exact(value, ['code', 'reason', 'message'])) return undefined
  const { code, reason, message } = value
  if (code !== status || typeof reason !== 'string' || reason !== message || !Object.hasOwn(reasons, reason))
    return undefined
  return reasons[reason as DeliveryReason] === status ? (reason as DeliveryReason) : undefined
}

// The existing personal session DTO restricted to this contract: no device
// binding, no unknown field, the approved profile and its fixed grant expiry.
function sessionShape(raw: unknown, profile: DeliveryProfile, grantExpires: number) {
  if (!plain(raw) || !exact(raw, SESSION, ['wallets', 'image_group_ids'])) fail()
  const wallets: unknown = raw.wallets === undefined ? [] : raw.wallets
  const images: unknown = raw.image_group_ids === undefined ? [] : raw.image_group_ids
  if (
    !Array.isArray(wallets) ||
    !Array.isArray(images) ||
    !wallets.every(w => plain(w) && exact(w, SESSION_WALLET, ['key_id'])) ||
    raw.user_id !== profile.user_id ||
    raw.label !== profile.label ||
    raw.group_id !== profile.group_id ||
    raw.group_name !== profile.group_name ||
    raw.group_platform !== profile.group_platform ||
    raw.grant_expires !== grantExpires ||
    wallets.length !== profile.wallets.length ||
    !profile.wallets.every(w =>
      wallets.some(
        (row: Json) =>
          row.group_id === w.group_id &&
          row.group_name === w.group_name &&
          row.group_platform === w.group_platform
      )
    )
  )
    fail()
  return images as unknown[]
}
function checkedSession(raw: unknown, now: number) {
  let parsed: Session
  try {
    parsed = parseSession(raw as Json)
  } catch {
    fail()
  }
  if (parsed.deviceId !== undefined || parsed.managed || parsed.account.expires <= now) fail()
  return parsed
}
// An ACK session is accepted only if every token equals its derived proof.
export function deliveredSession(
  receipt: DeliveryReceipt,
  identity: DeliveryIdentity,
  grant: string,
  profile: DeliveryProfile,
  now = Date.now()
): Session {
  if (receipt.phase !== 'active' || receipt.grant_id !== grant || !sameProfile(receipt.profile, profile))
    fail()
  const images = sessionShape(receipt.session, profile, receipt.grant_expires)
  if (!sameSet(images as number[], profile.image_group_ids)) fail()
  const delivered = checkedSession(receipt.session, now)
  const proofs = deriveProofs(identity.secret, grant, profile)
  // Compare every proof, without an early exit on the first difference.
  let matches = Number(sameProof(delivered.access, proofs.access))
  matches &= Number(sameProof(delivered.refresh, proofs.refresh))
  for (const w of proofs.wallets) {
    const row = delivered.wallets?.find(x => x.groupId === w.groupId)
    matches &= Number(row !== undefined && sameProof(row.access, w.access))
  }
  if (!matches) fail()
  return delivered
}
// A session recovered with the initial refresh proof carries rotated tokens of
// the same grant. Image scope may narrow, never widen.
export function refreshedSession(
  data: unknown,
  grant: string,
  profile: DeliveryProfile,
  grantExpires: number,
  now = Date.now()
): Session {
  const images = sessionShape(data, profile, grantExpires)
  if (!images.every(g => profile.image_group_ids.includes(g as number))) fail()
  const recovered = checkedSession(data, now)
  if (grantOf(recovered.access) !== grant || grantOf(recovered.refresh) !== grant) fail()
  return recovered
}

export function checkScope(profile: DeliveryProfile, binding: DeliveryBinding) {
  if (binding.mode === 'renewal' && String(profile.user_id) !== binding.owner) fail('account')
  if ((!binding.wallets && profile.wallets.length) || (!binding.images && profile.image_group_ids.length))
    fail('scope')
}
export function checkBinding(value: unknown): DeliveryBinding {
  if (!plain(value) || !exact(value, ['mode', 'wallets', 'images'], ['owner', 'replaces'])) fail()
  const { mode, owner, replaces, wallets, images } = value
  if (typeof wallets !== 'boolean' || typeof images !== 'boolean' || (images && !wallets)) fail()
  if (mode === 'login' && owner === undefined && replaces === undefined) return { mode, wallets, images }
  if (
    mode === 'renewal' &&
    typeof owner === 'string' &&
    /^[1-9]\d{0,15}$/.test(owner) &&
    typeof replaces === 'string' &&
    /^[\w-]{43}$/.test(replaces)
  )
    return { mode, owner, replaces, wallets, images }
  fail()
}
export function checkAuthorization(value: unknown): Authorization {
  if (!plain(value) || !exact(value, ['code', 'verifier', 'redirect'])) fail()
  const { code, verifier, redirect } = value
  const port =
    typeof redirect === 'string'
      ? /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/ag\/callback$/.exec(redirect)
      : null
  if (
    typeof code !== 'string' ||
    !/^[\w-]{43}$/.test(code) ||
    typeof verifier !== 'string' ||
    !/^[\w.~-]{43,128}$/.test(verifier) ||
    !port ||
    Number(port[1]) > 65535
  )
    fail()
  return { code, verifier, redirect: port[0] }
}

// Request bodies are flat and carry exactly the contract's fields.
export function prepareBody(identity: DeliveryIdentity, pkce: Authorization) {
  return {
    code: pkce.code,
    code_verifier: pkce.verifier,
    redirect_uri: pkce.redirect,
    delivery_id: identity.id,
    delivery_secret: identity.secret
  }
}
export function controlBody(identity: DeliveryIdentity) {
  return { delivery_id: identity.id, delivery_secret: identity.secret }
}

export type Exchange = 'legacy' | 'delivery-v1'
// Chosen once, before any exchange starts. Absent or false keeps the legacy
// flow byte for byte. Anything else claiming v1 must match exactly. Only
// the original exchange supports installation signatures. If that support
// disappears, refuse a bound renewal before any unsigned approval.
export function selectExchange(
  caps: Record<string, unknown>,
  options: { deviceBound?: boolean } = {}
): Exchange {
  if (caps.version !== 1 || caps.pkce !== 'S256') throw new Problem('pending')
  const flag = caps.delivery_receipts_v1
  if (flag === undefined || flag === false) return 'legacy'
  if (flag !== true || caps.delivery_ack_timeout_seconds !== DELIVERY_ACK_SECONDS) fail('capability')
  if (caps.device_keys === true) return 'legacy'
  if (options.deviceBound) fail('device')
  return 'delivery-v1'
}
// The scope the authorize URL requests, as pair() sets wallets=1 and images=1.
export function requestedScope(caps: Record<string, unknown>) {
  const wallets = caps.wallets === true
  return { wallets, images: wallets && caps.image_generation === true }
}

export function parseRecord(value: unknown, origin: string): DeliveryRecord {
  try {
    if (
      !plain(value) ||
      !exact(
        value,
        ['v', 'origin', 'id', 'secret', 'binding', 'stage', 'created'],
        ['pkce', 'grant', 'profile', 'deadline', 'restart']
      )
    )
      fail()
    const { v, id, secret, stage, created, pkce, grant, profile, deadline } = value
    if (v !== 1 || value.origin !== origin || !validIdentity({ id, secret }) || !whole(created)) fail()
    const received = grant !== undefined
    if (received !== (profile !== undefined) || received !== (deadline !== undefined)) fail()
    const record: DeliveryRecord = {
      v: 1,
      origin,
      id: id as string,
      secret: secret as string,
      binding: checkBinding(value.binding),
      stage: 'cancelling',
      created
    }
    if (stage === 'preparing') {
      if (received) fail()
      record.pkce = checkAuthorization(pkce)
    } else if (stage === 'prepared' || stage === 'cancelling') {
      if (pkce !== undefined || (stage === 'prepared' && !received)) fail()
    } else fail()
    record.stage = stage
    if (Object.hasOwn(value, 'restart')) {
      if (stage === 'cancelling' || (value.restart !== 'review' && value.restart !== 'once')) fail()
      record.restart = value.restart
    }
    if (received) {
      if (!canonicalKey(grant) || !positive(deadline)) fail()
      record.grant = grant
      record.profile = parseProfile(profile)
      record.deadline = deadline
    }
    return record
  } catch {
    throw new DeliveryProblem('storage')
  }
}
