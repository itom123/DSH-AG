import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TestContext } from 'node:test'
import { grantOf, nonce, type Session } from '../src/main/client.ts'
import type { DeliveryStore } from '../src/main/delivery.ts'
import {
  canonicalKey,
  deliveryNonce,
  proofDigest,
  strictJSON,
  type DeliveryProfile,
  type DeliveryRecord
} from '../src/main/delivery-protocol.ts'
import fixture from './fixtures/delivery-v1.json' with { type: 'json' }
import { site } from './fixture.ts'

// A synthetic AG that follows DESKTOP-DELIVERY-V1 on loopback. It keeps only
// digests of receipt secrets and proofs, as the contract's server does. No
// real account, key, model or provider is involved.

type Phase = 'pending' | 'activating' | 'active' | 'cancelled' | 'expired'
type Receipt = {
  id: string
  digest: string
  tuple: string
  owner: number
  grant: string
  profile: DeliveryProfile
  phase: Phase
  deadline: number
  expires: number
  keys: number[]
  initialAccess?: string
  initialRefresh?: string
  access?: string
  refresh?: string
  wallets: string[]
  walletKeys: Record<number, number>
  accessUntil: number
  runtime: boolean
  retired: string[]
}
export type Endpoint = 'prepare' | 'status' | 'ack' | 'cancel'
// lose: the request never reaches AG. busy: 503 without processing.
// hold: a delayed request, processed once the gate opens. after: runs once
// processed. answer: a delayed answer. drop: processed, answer lost.
// expiredAck: a spurious 410 without changing the receipt. rewrite: a tampered answer.
type Fault = {
  lose?: boolean
  busy?: boolean
  expiredAck?: boolean
  hold?: Promise<void>
  after?: () => void
  answer?: Promise<void>
  drop?: boolean
  rewrite?: (text: string) => string
}
export type Step = 'ok' | 'drop' | 'lose' | 'busy' | Fault
const fault = (step: Step | undefined): Fault =>
  typeof step === 'object' ? step : { drop: step === 'drop', lose: step === 'lose', busy: step === 'busy' }

export const fixtureProfile = (): DeliveryProfile => structuredClone(fixture.examples.pending.profile)
const json = (status: number, body: unknown) => ({ status, body })
const refusal = (status: number, reason: string) => json(status, { code: status, reason, message: reason })
const digestOf = (text: string) => proofDigest(text)
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b))

export async function fakeAG(t: TestContext) {
  const ag = {
    caps: {
      version: 1,
      pkce: 'S256',
      wallets: true,
      image_generation: true,
      delivery_receipts_v1: true,
      delivery_ack_timeout_seconds: 300
    } as Record<string, unknown>,
    clock: Math.floor(Date.now() / 1000),
    profile: fixtureProfile(),
    publish: true,
    // Only the unbound prepare and ACK policy checks are simulated here.
    supervised: false,
    quota: false,
    denyGroup: false,
    blackhole: false,
    plan: { prepare: [], status: [], ack: [], cancel: [], refresh: [] } as Record<
      Endpoint | 'refresh',
      Step[]
    >,
    arrive: {} as Partial<
      Record<Endpoint, (body: Record<string, string>) => string | undefined | Promise<string | undefined>>
    >,
    capabilities: 0,
    paths: [] as string[],
    revoked: [] as string[],
    beforeRevoke: undefined as undefined | (() => Promise<void>),
    modelIds: (_grant: string) => ['chat-a'],
    calls: {
      prepare: 0,
      status: 0,
      ack: 0,
      cancel: 0,
      refresh: 0,
      wallet: 0,
      legacy: 0,
      model: 0,
      replay: 0
    },
    order: [] as string[],
    errors: [] as string[],
    codes: new Map<string, { challenge: string; redirect: string; at: number; used: boolean }>(),
    receipts: new Map<string, Receipt>(),
    tombstones: new Map<string, number>(),
    keys: new Map<number, { receipt: string; live: boolean }>(),
    nextKey: 1234,
    origin: ''
  }
  const close = (r: Receipt) => {
    r.runtime = false
    for (const key of r.keys) ag.keys.get(key)!.live = false
  }
  const expire = (r: Receipt) => {
    if ((r.phase === 'pending' || r.phase === 'activating') && ag.clock >= r.deadline) {
      r.phase = 'expired'
      close(r)
    } else if (r.phase === 'active' && ag.clock >= r.expires) {
      r.phase = 'expired'
      close(r)
    }
  }
  const dto = (r: Receipt, session: unknown = null) => ({
    version: 1,
    delivery_id: r.id,
    grant_id: r.grant,
    phase: r.phase,
    ack_deadline: r.deadline,
    grant_expires: r.expires,
    profile: r.profile,
    session,
    initial_refresh_usable: r.phase === 'active' && r.runtime && r.refresh === r.initialRefresh,
    runtime_available: r.phase === 'active' && r.runtime
  })
  const sessionOf = (r: Receipt, access: string, refresh: string, wallets: string[]) => ({
    image_group_ids: r.profile.image_group_ids,
    access_token: access,
    refresh_token: refresh,
    expires_in: r.accessUntil - ag.clock,
    grant_expires: r.expires,
    user_id: r.profile.user_id,
    label: r.profile.label,
    group_id: r.profile.group_id,
    group_name: r.profile.group_name,
    group_platform: r.profile.group_platform,
    key_id: r.keys[0],
    protocol: 'openai-completions',
    wallets: r.profile.wallets.map((w, i) => ({ ...w, access_token: wallets[i] }))
  })
  const lookup = (body: Record<string, string>) => {
    const r = ag.receipts.get(body.delivery_id)
    return r && canonicalKey(body.delivery_secret) && same(r.digest, digestOf(body.delivery_secret))
      ? r
      : undefined
  }
  const controlKeys = ['delivery_id', 'delivery_secret']
  const prepareKeys = ['code', 'code_verifier', 'redirect_uri', ...controlKeys]
  function flat(raw: string, keys: string[]) {
    if (Buffer.byteLength(raw) > 2048) return undefined
    try {
      const body = strictJSON(raw) as Record<string, unknown>
      const own = Object.keys(body)
      if (own.length !== keys.length || !keys.every(k => typeof body[k] === 'string')) return undefined
      if (!/^[0-9a-f]{32}$/.test(String(body.delivery_id)) || !canonicalKey(body.delivery_secret))
        return undefined
      return body as Record<string, string>
    } catch {
      return undefined
    }
  }
  function prepare(body: Record<string, string>) {
    const { code, code_verifier, redirect_uri, delivery_id: id, delivery_secret: secret } = body
    const digest = digestOf(secret)
    if ((ag.tombstones.get(id + ':' + digest) ?? -1) >= ag.clock)
      return refusal(409, 'DESKTOP_DELIVERY_CANCELLED')
    const tuple = digestOf(code + '\n' + code_verifier + '\n' + redirect_uri)
    const known = ag.receipts.get(id)
    if (known) {
      if (!same(known.digest, digest) || known.tuple !== tuple)
        return refusal(409, 'DESKTOP_DELIVERY_CONFLICT')
      expire(known)
      if (known.phase === 'expired') return refusal(410, 'DESKTOP_DELIVERY_EXPIRED')
      if (known.phase === 'cancelled') return refusal(409, 'DESKTOP_DELIVERY_CANCELLED')
      return json(200, dto(known))
    }
    const approval = ag.codes.get(code)
    if (!approval || approval.used || ag.clock > approval.at + 120) return refusal(401, 'DESKTOP_EXPIRED')
    approval.used = true
    if (
      createHash('sha256').update(code_verifier).digest('base64url') !== approval.challenge ||
      redirect_uri !== approval.redirect
    )
      return refusal(401, 'DESKTOP_EXPIRED')
    if (ag.supervised) return refusal(403, 'DESKTOP_APPROVAL_REQUIRED')
    const open = [...ag.receipts.values()].filter(
      r => r.owner === ag.profile.user_id && (r.phase === 'pending' || r.phase === 'activating')
    )
    if (open.length >= 16) return refusal(429, 'DESKTOP_DELIVERY_LIMIT')
    const receipt: Receipt = {
      id,
      digest,
      tuple,
      owner: ag.profile.user_id,
      grant: randomBytes(32).toString('base64url'),
      profile: structuredClone(ag.profile),
      phase: 'pending',
      deadline: ag.clock + 300,
      expires: 0,
      keys: [],
      wallets: [],
      walletKeys: {},
      accessUntil: 0,
      runtime: false,
      retired: []
    }
    ag.receipts.set(id, receipt)
    return json(200, dto(receipt))
  }
  function status(body: Record<string, string>) {
    const r = lookup(body)
    if (!r) return refusal(404, 'DESKTOP_DELIVERY_UNKNOWN')
    expire(r)
    return json(200, dto(r))
  }
  function ack(body: Record<string, string>) {
    const r = lookup(body)
    if (!r) return refusal(404, 'DESKTOP_DELIVERY_UNKNOWN')
    expire(r)
    if (r.phase === 'cancelled') return refusal(409, 'DESKTOP_DELIVERY_CANCELLED')
    if (r.phase === 'expired') return refusal(410, 'DESKTOP_DELIVERY_EXPIRED')
    if (r.phase !== 'active' && ag.supervised) return refusal(401, 'DESKTOP_ASSIGNMENT_CHANGED')
    const secret = body.delivery_secret
    const proof = (purpose: 'access' | 'refresh' | 'wallet', group: number) =>
      deliveryNonce(secret, r.grant, purpose, group)
    if (r.phase === 'pending') {
      // Consent and key policy are rechecked; a refusal allocates nothing.
      if (ag.denyGroup) return refusal(403, 'DESKTOP_GROUP_DENIED')
      if (ag.quota) return refusal(429, 'DESKTOP_LIMIT')
      const key = ag.nextKey++
      r.keys.push(key)
      ag.keys.set(key, { receipt: r.id, live: true })
      r.expires = ag.clock + 30 * 86400 - 10
      r.accessUntil = ag.clock + 600
      r.initialAccess = digestOf('agd1.' + r.grant + '.' + proof('access', r.profile.group_id))
      r.initialRefresh = digestOf('agdr1.' + r.grant + '.' + proof('refresh', r.profile.group_id))
      r.phase = 'activating'
    }
    if (r.phase === 'activating') {
      if (!ag.publish) return refusal(503, 'DESKTOP_DELIVERY_UNAVAILABLE')
      r.runtime = true
      r.access = r.initialAccess
      r.refresh = r.initialRefresh
      r.wallets = r.profile.wallets.map(w => digestOf('agd1.' + r.grant + '.' + proof('wallet', w.group_id)))
      r.phase = 'active'
    }
    // An active ACK never recreates a lost runtime or restores rotated hashes.
    if (!r.runtime) return refusal(503, 'DESKTOP_DELIVERY_UNAVAILABLE')
    const current = r.access === r.initialAccess && r.refresh === r.initialRefresh && ag.clock < r.accessUntil
    return json(
      200,
      dto(
        r,
        current
          ? sessionOf(
              r,
              'agd1.' + r.grant + '.' + proof('access', r.profile.group_id),
              'agdr1.' + r.grant + '.' + proof('refresh', r.profile.group_id),
              r.profile.wallets.map(w => 'agd1.' + r.grant + '.' + proof('wallet', w.group_id))
            )
          : null
      )
    )
  }
  function cancel(body: Record<string, string>) {
    const id = body.delivery_id
    const r = ag.receipts.get(id)
    if (!r) {
      // Unknown: only a proof-specific tombstone, nothing allocated.
      ag.tombstones.set(id + ':' + digestOf(body.delivery_secret), ag.clock + 600)
      return json(200, { version: 1, delivery_id: id, phase: 'cancelled' })
    }
    if (!lookup(body)) return refusal(404, 'DESKTOP_DELIVERY_UNKNOWN')
    expire(r)
    if (r.phase === 'expired') return refusal(410, 'DESKTOP_DELIVERY_EXPIRED')
    if (r.phase !== 'cancelled') {
      r.phase = 'cancelled'
      close(r)
    }
    return json(200, { version: 1, delivery_id: id, phase: 'cancelled' })
  }
  function token(raw: string) {
    let body: Record<string, unknown>
    try {
      body = JSON.parse(raw)
    } catch {
      return refusal(400, 'DESKTOP_INVALID_REQUEST')
    }
    if (body.grant_type === 'wallet') {
      // Lazy, idempotent secondary key binding for a known wallet proof.
      ag.calls.wallet++
      const d = digestOf(String(body.access_token))
      const r = [...ag.receipts.values()].find(x => x.wallets.includes(d))
      if (r) expire(r)
      const group = r?.profile.wallets[r.wallets.indexOf(d)]?.group_id
      if (!r || r.phase !== 'active' || !r.runtime || group === undefined || group !== body.group_id)
        return refusal(401, 'DESKTOP_EXPIRED')
      if (!r.walletKeys[group]) {
        const key = ag.nextKey++
        r.walletKeys[group] = key
        r.keys.push(key)
        ag.keys.set(key, { receipt: r.id, live: true })
      }
      return json(200, { group_id: group, key_id: r.walletKeys[group] })
    }
    if (body.grant_type !== 'refresh_token') {
      ag.calls.legacy++
      return refusal(400, 'DESKTOP_INVALID_REQUEST')
    }
    ag.calls.refresh++
    const d = digestOf(String(body.refresh_token))
    const r = [...ag.receipts.values()].find(x => x.refresh === d || x.retired.includes(d))
    if (!r) return refusal(401, 'DESKTOP_EXPIRED')
    if (r.retired.includes(d)) {
      // Replay of a rotated proof revokes the whole grant.
      ag.calls.replay++
      close(r)
      return refusal(401, 'DESKTOP_EXPIRED')
    }
    expire(r)
    if (r.phase !== 'active' || !r.runtime) return refusal(401, 'DESKTOP_EXPIRED')
    const access = 'agd1.' + r.grant + '.' + nonce()
    const refresh = 'agdr1.' + r.grant + '.' + nonce()
    const wallets = r.profile.wallets.map(() => 'agd1.' + r.grant + '.' + nonce())
    r.retired.push(r.refresh!)
    r.access = digestOf(access)
    r.refresh = digestOf(refresh)
    r.wallets = wallets.map(digestOf)
    r.accessUntil = ag.clock + 600
    return json(200, sessionOf(r, access, refresh, wallets))
  }
  function model(req: IncomingMessage) {
    ag.calls.model++
    const bearer = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
    const d = digestOf(bearer)
    const r = [...ag.receipts.values()].find(x => x.access === d || x.wallets.includes(d))
    if (r) expire(r)
    return r && r.phase === 'active' && r.runtime && ag.clock < r.accessUntil
      ? json(
          200,
          req.url === '/v1/usage'
            ? { mode: 'unrestricted', remaining: -1 }
            : { data: ag.modelIds(r.grant).map(id => ({ id })) }
        )
      : refusal(401, 'DESKTOP_EXPIRED')
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    try {
      const url = req.url ?? ''
      ag.paths.push(url)
      if (ag.blackhole) return void req.socket.destroy()
      if (req.headers.authorization && !url.startsWith('/v1/')) ag.errors.push('bearer on ' + url)
      if (req.headers.cookie) ag.errors.push('cookie on ' + url)
      if (url === '/api/v1/desktop/capabilities') {
        ag.capabilities++
        return send(res, json(200, ag.caps))
      }
      if (url.startsWith('/v1/')) return send(res, model(req))
      let raw = ''
      for await (const chunk of req) raw += chunk
      if (url === '/api/v1/desktop/revoke') {
        const digest = digestOf(JSON.parse(raw).refresh_token)
        const receipt = [...ag.receipts.values()].find(r => r.refresh === digest)
        if (!receipt) return send(res, refusal(401, 'DESKTOP_EXPIRED'))
        await ag.beforeRevoke?.()
        ag.revoked.push(receipt.grant)
        close(receipt)
        return send(res, json(200, {}))
      }
      if (url === '/api/v1/desktop/token') {
        const step = fault(ag.plan.refresh.shift())
        if (step.lose) return void req.socket.destroy()
        const out = token(raw)
        step.after?.()
        if (step.drop) return void req.socket.destroy()
        return send(res, out)
      }
      const match = /^\/api\/v1\/desktop\/delivery\/v1\/(prepare|status|ack|cancel)$/.exec(url)
      if (!match || req.method !== 'POST' || !/^application\/json/.test(req.headers['content-type'] ?? ''))
        return send(res, refusal(404, 'NOT_FOUND'))
      const endpoint = match[1] as Endpoint
      ag.calls[endpoint]++
      const body = flat(raw, endpoint === 'prepare' ? prepareKeys : controlKeys)
      if (!body) return send(res, refusal(400, 'DESKTOP_DELIVERY_INVALID_REQUEST'))
      const problem = await ag.arrive[endpoint]?.(body)
      if (problem) ag.errors.push(endpoint + ': ' + problem)
      const step = fault(ag.plan[endpoint].shift())
      if (step.lose) return void req.socket.destroy()
      if (step.busy) return send(res, refusal(503, 'DESKTOP_DELIVERY_UNAVAILABLE'))
      await step.hold
      const out =
        endpoint === 'ack' && step.expiredAck
          ? refusal(410, 'DESKTOP_DELIVERY_EXPIRED')
          : { prepare, status, ack, cancel }[endpoint](body)
      ag.order.push(
        endpoint + ':' + out.status + (out.status === 200 ? ':' + (out.body as { phase: string }).phase : '')
      )
      step.after?.()
      await step.answer
      if (step.drop) return void req.socket.destroy()
      const text = step.rewrite ? step.rewrite(JSON.stringify(out.body)) : JSON.stringify(out.body)
      if (res.destroyed || req.socket.destroyed) return
      res.writeHead(out.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(text)
    } catch (e) {
      ag.errors.push('fake: ' + (e instanceof Error ? e.message : String(e)))
      if (!res.headersSent) res.writeHead(500).end()
    }
  }
  function send(res: ServerResponse, out: { status: number; body: unknown }) {
    res.writeHead(out.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(out.body))
  }
  ag.origin = await site(t, (req, res) => void handle(req, res))
  // The browser step: the user approves a PKCE challenge for this redirect.
  function approve(challenge: string, redirect: string) {
    const code = nonce()
    ag.codes.set(code, { challenge, redirect, at: ag.clock, used: false })
    return code
  }
  async function authorize(signal: AbortSignal) {
    signal.throwIfAborted()
    const verifier = nonce()
    const redirect = 'http://127.0.0.1:' + (49152 + (randomBytes(2).readUInt16BE() % 16000)) + '/ag/callback'
    return {
      code: approve(createHash('sha256').update(verifier).digest('base64url'), redirect),
      verifier,
      redirect
    }
  }
  const only = () => {
    if (ag.receipts.size !== 1) throw Error('expected one receipt, got ' + ag.receipts.size)
    return [...ag.receipts.values()][0]
  }
  const liveKeys = () => [...ag.keys.values()].filter(k => k.live).length
  // Everything AG stores, for checks that no raw secret or proof is kept.
  const stored = () =>
    JSON.stringify({
      receipts: [...ag.receipts.values()],
      tombstones: [...ag.tombstones.keys()],
      keys: [...ag.keys]
    })
  return { ag, authorize, approve, only, liveKeys, stored }
}

// Durable, atomic, encrypted: AES-256-GCM over the whole record. A frozen
// vault stands for a process that died: it no longer writes anything.
export function vault() {
  const key = randomBytes(32)
  const seal = (value: unknown) => {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body])
  }
  const open = <T>(sealed: Buffer | undefined): T | undefined => {
    if (!sealed) return undefined
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12))
    decipher.setAuthTag(sealed.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString())
  }
  const state = {
    disk: {} as { record?: Buffer; session?: Buffer },
    frozen: false,
    failSave: undefined as undefined | ((record: DeliveryRecord) => boolean),
    failCommit: false,
    holdCommit: undefined as undefined | Promise<void>,
    entered: undefined as undefined | (() => void),
    stages: [] as string[],
    // Plain JSON of every saved record, for checks on what was persisted.
    history: [] as string[],
    commits: 0,
    // The stored active session (the old one during a renewal).
    current: undefined as Session | undefined,
    record: () => open<DeliveryRecord>(state.disk.record),
    session: () => open<Session>(state.disk.session),
    // Raw bytes as they would sit on disk.
    bytes: () => Buffer.concat([state.disk.record ?? Buffer.alloc(0), state.disk.session ?? Buffer.alloc(0)])
  }
  const pause = () => new Promise<void>(resolve => setImmediate(resolve))
  const store: DeliveryStore = {
    async save(record) {
      await pause()
      if (state.frozen || state.failSave?.(record)) throw Error('disk')
      state.disk.record = seal(record)
      state.stages.push(record.stage)
      state.history.push(JSON.stringify(record))
    },
    async commit(session, record) {
      await pause()
      state.entered?.()
      await state.holdCommit
      if (state.frozen || state.failCommit) throw Error('disk')
      if (state.record()?.id !== record.id) throw Error('stale record')
      // One write: the new session and the record's removal together.
      delete state.disk.record
      state.disk.session = seal(session)
      state.current = session
      state.commits++
    },
    async clear(record) {
      await pause()
      if (state.frozen) throw Error('disk')
      if (state.record()?.id === record.id) delete state.disk.record
    },
    current: () => (state.current ? grantOf(state.current.refresh) : undefined),
    record: () => state.record()
  }
  // The same disk seen by a restarted process.
  const restart = () => {
    const next = vault()
    Object.assign(next.state, { disk: state.disk, current: state.current })
    next.reseal(key)
    return next
  }
  return { store, state, restart, reseal: (k: Buffer) => k.copy(key) }
}
