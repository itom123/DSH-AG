// Composed simulation rig: the REAL composition (createManagedClient -> ManagedWire -> proof's ManagedTransport
// -> lifecycle controller with the time guard) driven against the lifecycle's synthetic server.
//
// proof sends with the global fetch. This rig replaces it, for this test process only, with an in-process
// router keyed by synthetic loopback origins (http://127.0.0.1:<port>): every request goes through the
// lifecycle's fault-injecting Network (drop / hold / offline, request log) into its FakeServer, which verifies
// the Ed25519 proof over the exact bytes and the one-use nonce. No socket is opened; an unknown origin is
// refused (fail closed), so nothing can leave the process. The synthetic server, network, store and engine
// are in this directory. The verifier holds no client signing key.

import assert from 'node:assert/strict'
import { createManagedClient, wallHint } from '../../../src/main/managed/client.ts'
import { ManagedLifecycle } from '../../../src/main/managed/controller.ts'
import type { Clock, ManagedEvent, ManagedStatus } from '../../../src/main/managed/index.ts'
import type { ManagedWire } from '../../../src/main/managed/wire-port.ts'
import { settle } from './clock.ts'
import { MemoryStore, Network, RecordingEngine, world } from './rig.ts'
import type { World } from './rig.ts'
import { operationOf } from './server.ts'

export { MemoryStore, Network, RecordingEngine, settle, world }
export type { World }

type SimTransport = ReturnType<Network['transport']>
type Route = { transport: SimTransport; now: () => number }

const routes = new Map<string, Route>()
const origins = new WeakMap<World, Map<string, string>>()
let nextPort = 41_000
/** Every fetch the stub saw: origin and path only (counts for the "no other origin" checks). */
export const fetchLog: { origin: string; path: string; routed: boolean }[] = []

function headersOf(init: RequestInit | undefined): Record<string, string> {
  const raw = init?.headers
  const out: Record<string, string> = {}
  if (!raw) return out
  if (raw instanceof Headers) {
    raw.forEach((value, name) => {
      out[name] = value
    })
    return out
  }
  if (Array.isArray(raw)) {
    for (const [name, value] of raw) if (name !== undefined && value !== undefined) out[name] = value
    return out
  }
  for (const [name, value] of Object.entries(raw)) out[name] = String(value)
  return out
}

function bodyOf(init: RequestInit | undefined): Uint8Array {
  const body = init?.body
  if (body === undefined || body === null) return new Uint8Array(0)
  if (body instanceof Uint8Array) return new Uint8Array(body)
  if (typeof body === 'string') return new TextEncoder().encode(body)
  throw new TypeError('composed rig: unsupported request body')
}

let installed = false
/** Replaces globalThis.fetch for this process with the in-process router (idempotent). */
export function installFetch(): void {
  if (installed) return
  installed = true
  const routed: typeof fetch = async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(href)
    const route = routes.get(url.origin)
    fetchLog.push({ origin: url.origin, path: url.pathname, routed: route !== undefined })
    if (!route) throw new TypeError('composed rig: fetch refused (not a simulated loopback origin)')
    const signal = init?.signal ?? new AbortController().signal
    let response: { status: number; body: Uint8Array }
    try {
      response = await route.transport({
        method: (init?.method ?? 'GET') as 'GET' | 'POST',
        path: url.pathname + url.search,
        headers: headersOf(init),
        body: bodyOf(init),
        signal
      })
    } catch {
      if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
      throw new TypeError('fetch failed')
    }
    if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    return new Response(response.status === 204 ? null : new Uint8Array(response.body), {
      status: response.status,
      headers: { 'content-type': 'application/json', date: new Date(route.now()).toUTCString() }
    })
  }
  globalThis.fetch = routed
}

/** The synthetic loopback origin of device `name` in world `w` (stable across restarts of that device). */
export function originOf(w: World, name: string): string {
  let names = origins.get(w)
  if (!names) {
    names = new Map()
    origins.set(w, names)
  }
  let origin = names.get(name)
  if (!origin) {
    origin = `http://127.0.0.1:${nextPort++}`
    names.set(name, origin)
  }
  return origin
}

export type ComposedRig = {
  name: string
  origin: string
  controller: ManagedLifecycle
  wire: ManagedWire
  store: MemoryStore
  engine: RecordingEngine
  clock: Clock
  events: ManagedEvent[]
  statuses: ManagedStatus[]
  outcomes: unknown[]
  /** Requests per operation this device made (capabilities, challenge, device operations, gateway). */
  used: Record<string, number>
  /** Records a public result for leak scanning and returns it. */
  keep<T>(value: T): T
  phase(): string
}

export type DeviceOptions = {
  store?: MemoryStore | undefined
  clock?: Clock | undefined
  /** Per-operation request budget: a runaway loop ends as network failures instead of hanging the run. */
  budget?: Record<string, number> | undefined
  /** Test-only wire factory (e.g. a ManagedWire subclass scripting port outcomes); default createManagedClient. */
  wire?: ((origin: string, now: () => number) => ManagedWire) | undefined
}

/** A composed device on the synthetic server: real ManagedWire/proof, the lifecycle Network, a test clock. */
export function composedDevice(w: World, name: string, options: DeviceOptions = {}): ComposedRig {
  installFetch()
  const store = options.store ?? new MemoryStore()
  const clock = options.clock ?? w.clock
  const budget = options.budget ?? {}
  const engine = new RecordingEngine(w.sequence)
  const events: ManagedEvent[] = []
  const statuses: ManagedStatus[] = []
  const outcomes: unknown[] = []
  const used: Record<string, number> = {}
  const inner = w.net.transport(name)
  const transport: SimTransport = request => {
    const op = operationOf(request.path)
    used[op] = (used[op] ?? 0) + 1
    const limit = budget[op]
    if (limit !== undefined && (used[op] ?? 0) > limit) return Promise.reject(new Error('budget exhausted'))
    return inner(request)
  }
  const origin = originOf(w, name)
  routes.set(origin, { transport, now: () => w.clock.now() })
  const callbacks = {
    store,
    clock,
    engine,
    onStatus: (status: ManagedStatus) => void statuses.push(status),
    onEvent: (event: ManagedEvent) => void events.push(event)
  }
  const custom = options.wire?.(origin, wallHint(clock))
  const { lifecycle, wire } = custom
    ? { lifecycle: new ManagedLifecycle({ ...callbacks, wire: custom }), wire: custom }
    : createManagedClient({ origin, testLoopback: true, ...callbacks })
  return {
    name,
    origin,
    controller: lifecycle,
    wire,
    store,
    engine,
    clock,
    events,
    statuses,
    outcomes,
    used,
    keep<T>(value: T): T {
      outcomes.push(value)
      return value
    },
    phase: () => lifecycle.status().phase
  }
}

/** Drop-in for the lifecycle rig's device(w, name, store?). */
export function device(w: World, name: string, store = new MemoryStore()): ComposedRig {
  return composedDevice(w, name, { store })
}

export const PIN = '01234567'

/** Owner invites, device pairs, owner approves; returns once the device is enrolled. */
export async function pair(
  w: World,
  rig: ComposedRig,
  employeeId: string,
  os: 'windows' | 'macos' = 'windows'
) {
  const invitation = w.server.invite(
    employeeId,
    rig.controller.canReplace ? rig.store.record?.enrolment.deviceId : undefined
  )
  const started = rig.keep(
    await rig.controller.startPairing({
      invitation,
      alias: ` ${rig.name} `,
      hostname: `${rig.name}-host`,
      os,
      appVersion: '0.9.0'
    })
  )
  assert.equal(started.ok, true, `pairing should start: ${JSON.stringify(started)}`)
  if (!started.ok) throw new Error('unreachable')
  const request = w.server.requestByCode(started.matchingCode)
  await w.clock.advance(5_000)
  w.server.approve(request.id)
  await w.clock.advance(5_000)
  return request
}

/** Pairs, sets the PIN if needed (first device) and signs in. */
export async function enrolAndSignIn(
  w: World,
  rig: ComposedRig,
  employeeId: string,
  os: 'windows' | 'macos' = 'windows'
) {
  await rig.controller.start()
  await pair(w, rig, employeeId, os)
  if (rig.phase() === 'pin_setup')
    assert.deepEqual(rig.keep(await rig.controller.setInitialPin(PIN)), { ok: true })
  assert.deepEqual(rig.keep(await rig.controller.signIn(PIN)), { ok: true })
  assert.equal(rig.phase(), 'active')
  await settle()
}

/** Every string a device ever exposed outside protected storage. */
export function exposed(rig: ComposedRig): string {
  return JSON.stringify([rig.statuses, rig.events, rig.outcomes, rig.engine.calls])
}

/**
 * Leak scan (the lifecycle's, for composed devices). Never anywhere (including protected storage): PINs,
 * invitations, poll secrets, access tokens and server sentinels. Never outside protected storage: device
 * and refresh credentials.
 */
export function assertNoLeaks(w: World, rigs: ComposedRig[], extra: string[] = []): void {
  const never = [
    ...extra,
    ...w.server.issued
      .filter(item => ['invitation', 'poll', 'access'].includes(item.kind))
      .map(item => item.value)
  ]
  const storageOnly = w.server.issued
    .filter(item => ['device', 'refresh'].includes(item.kind))
    .map(item => item.value)
  for (const rig of rigs) {
    const outside = exposed(rig)
    const stored = rig.store.writes.join('\n')
    for (const secret of never) {
      assert.ok(!outside.includes(secret), `${rig.name} exposed a forbidden value`)
      assert.ok(!stored.includes(secret), `${rig.name} persisted a forbidden value`)
    }
    for (const secret of storageOnly) assert.ok(!outside.includes(secret), `${rig.name} exposed a credential`)
    assert.ok(!/hga1\./.test(stored), `${rig.name} persisted an access credential`)
    assert.ok(!/hg[adrpi]1\./.test(outside), `${rig.name} exposed a managed credential prefix`)
  }
  assert.deepEqual(w.server.violations, [])
  assert.ok(
    fetchLog.every(entry => entry.routed),
    'every request stayed on a simulated loopback origin'
  )
}

/** Reads (and cancels) a gateway grant's body, then releases it. */
export async function drain(grant: { ok: true; response: Response; release(): void }): Promise<number> {
  try {
    const bytes = new Uint8Array(await grant.response.arrayBuffer())
    return bytes.byteLength
  } finally {
    grant.release()
  }
}
