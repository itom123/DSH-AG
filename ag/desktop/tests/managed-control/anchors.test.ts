// Composition-specific time-guard checks for time-combined/src: the two #call anchors (onSent and lost) on the
// monotonic clock, their bounds, an unavailable clock at the anchor, the lost-code semantics, the 180 s policy
// gate under a stepped wall clock, mocked power events, refusal to replay or sign in while retiring, the wall
// hint given to proof, and cross-employee privacy. Real composition (ManagedWire -> proof -> fetch router) on
// the lifecycle's synthetic server; every clock and platform event is mocked. Offline and synthetic.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { Outcome } from '../../src/main/managed/controller.ts'
import { attachPowerEvents } from '../../src/main/managed/power.ts'
import { ManagedWire, type WireCall, type WireResult } from '../../src/main/managed/wire-port.ts'
import {
  PIN,
  assertNoLeaks,
  composedDevice,
  drain,
  enrolAndSignIn,
  exposed,
  settle,
  world
} from './sim/composed-rig.ts'
import type { ComposedRig, World } from './sim/composed-rig.ts'
import { DeviceClock, splitDevice } from './sim/split-clock.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const chat = new TextEncoder().encode(
  '{"model":"fixture-chat-alias","messages":[{"role":"user","content":"hi"}]}'
)

async function activeSplit() {
  const w = world()
  const employee = w.server.addEmployee()
  const clock = new DeviceClock(w.clock)
  const desk = splitDevice(w, 'desk', clock)
  await enrolAndSignIn(w, desk, employee)
  return { w, clock, desk, deviceId: desk.controller.status().device?.id as string }
}
const count = (w: World, op: string, name = 'desk') => w.net.ops(name).filter(entry => entry === op).length
function waitOf(outcome: Outcome): number {
  if (outcome.ok || outcome.code !== 'RETIREMENT_PENDING') return 0
  return outcome.retryAfterMs ?? Infinity
}

test('anchor 1 (onSent): an in-flight sign-in owes dispatch + 60 s on the monotonic clock; wall steps neither end nor stretch it', async () => {
  for (const step of [HOUR, -30 * DAY]) {
    const { w, clock, desk, deviceId } = await activeSplit()
    await desk.controller.signOut()
    await w.clock.advance(1_000)
    const held = w.net.hold('pin-signin', 'request', 'desk')
    const pending = desk.controller.signIn(PIN)
    await settle()
    await desk.controller.lock() // the PIN request already left: whatever it creates must be retired
    assert.deepEqual(await pending, { ok: false, code: 'CANCELLED' })
    held.release()
    await settle()
    const orphan = w.server.liveSessions(deviceId)
    assert.equal(orphan.length, 1, 'the delayed sign-in created a server session')
    clock.stepWall(step)
    const first = await desk.controller.signIn(PIN)
    assert.equal(waitOf(first), 60_000, `exactly the port window (step ${step})`)
    const shown = desk.controller.status().retirement?.signInAfter ?? 0
    assert.ok(shown > clock.now() && shown <= clock.now() + 60_000, 'displayed on the stepped wall clock')
    const pins = count(w, 'pin-signin')
    await w.clock.advance(59_999)
    assert.equal(waitOf(await desk.controller.signIn(PIN)), 1, 'the step did not shorten it')
    assert.equal(count(w, 'pin-signin'), pins, 'PIN held back')
    await w.clock.advance(2)
    assert.equal(orphan[0]?.revoked, true, 'retired once the window closed')
    assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
    assert.equal(w.server.liveSessions(deviceId).length, 1)
    assert.ok(clock.saneDelays())
    assertNoLeaks(w, [desk], [PIN])
    desk.controller.dispose()
  }
})

test('anchor 2 (lost): a lost lock owes loss + 60 s on the monotonic clock, whatever the wall clock does', async () => {
  for (const step of [HOUR, -HOUR, -30 * DAY]) {
    const { w, clock, desk } = await activeSplit()
    w.net.drop('lock', 'request', 'desk')
    await desk.controller.lock()
    await settle()
    clock.stepWall(step)
    const first = await desk.controller.signIn(PIN)
    assert.equal(waitOf(first), 60_000, `loss + 60 s (step ${step})`)
    await w.clock.advance(59_999)
    assert.equal(waitOf(await desk.controller.signIn(PIN)), 1)
    await w.clock.advance(2)
    assert.equal(desk.store.record?.retirement, undefined, 'flushed with a fresh nonce after the window')
    assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
    assert.ok(clock.saneDelays())
    desk.controller.dispose()
  }
})

/** Port outcomes for `lock`, scripted per test (ManagedWire instances are frozen: no instance fields). */
const lockScript: number[] = []
class ScriptedWire extends ManagedWire {
  override async call(c: WireCall): Promise<WireResult> {
    const windowMs = c.operation === 'lock' ? lockScript.shift() : undefined
    if (windowMs !== undefined)
      return { kind: 'lost', code: 'NETWORK_UNAVAILABLE', windowMs, dispatched: true }
    return super.call(c)
  }
}

test('anchor bounds: a port window counts at least 60 s and at most 300 s; one it cannot size counts 300 s', async () => {
  const cases: [number, number][] = [
    [1, 60_000],
    [-5, 60_000],
    [75_000, 75_000],
    [1e12, 300_000],
    [Number.NaN, 300_000],
    [Number.POSITIVE_INFINITY, 300_000]
  ]
  for (const [windowMs, expected] of cases) {
    lockScript.length = 0
    lockScript.push(windowMs)
    const w = world()
    const employee = w.server.addEmployee()
    const desk = composedDevice(w, 'desk', { wire: (origin, now) => new ScriptedWire({ origin, now }) })
    await enrolAndSignIn(w, desk, employee)
    await desk.controller.lock()
    assert.equal(waitOf(await desk.controller.signIn(PIN)), expected, `window ${windowMs}`)
    await w.clock.advance(expected + 1)
    assert.deepEqual(await desk.controller.signIn(PIN), { ok: true }, 'bounded: never an endless lockout')
    desk.controller.dispose()
  }
})

test('anchor with an unavailable monotonic clock: no PIN until one full window after the clock returns', async () => {
  const { w, clock, desk, deviceId } = await activeSplit()
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const held = w.net.hold('pin-signin', 'request', 'desk')
  clock.failMono = 'throw'
  const pending = desk.controller.signIn(PIN)
  await settle()
  await desk.controller.lock()
  assert.deepEqual(await pending, { ok: false, code: 'CANCELLED' })
  held.release()
  await settle()
  const blocked = await desk.controller.signIn(PIN)
  assert.equal(waitOf(blocked), 60_000, 'unmeasurable: the retry cadence keeps asking')
  assert.equal(desk.store.record?.retirement?.quietUntil, 1, 'persisted as owed, not measurable')
  clock.failMono = null
  await w.clock.advance(60_000) // the retry finds the clock again and starts one full window from there
  const second = await desk.controller.signIn(PIN)
  assert.ok(waitOf(second) > 0 && waitOf(second) <= 60_000)
  await w.clock.advance(waitOf(second) + 1)
  assert.equal(w.server.liveSessions(deviceId).length, 0, 'the orphan was retired')
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  desk.controller.dispose()
})

test('a request the controller times out is NETWORK_UNAVAILABLE (CANCELLED only when the caller cancels); its window holds the PIN', async () => {
  const { w, desk, deviceId } = await activeSplit()
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const held = w.net.hold('pin-signin', 'request', 'desk')
  const pending = desk.controller.signIn(PIN)
  await w.clock.advance(31_000)
  assert.deepEqual(await pending, { ok: false, code: 'NETWORK_UNAVAILABLE' })
  held.release() // lands inside its nonce lifetime: an orphan session the device never adopted
  await settle()
  assert.equal(w.server.liveSessions(deviceId).length, 1)
  const first = await desk.controller.signIn(PIN)
  assert.equal(waitOf(first), 59_000, 'loss at 30 s + 60 s, checked at 31 s')
  await w.clock.advance(59_001)
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  assert.equal(w.server.liveSessions(deviceId).length, 1, 'only the adopted session survives')
  desk.controller.dispose()
})

test('180 s policy gate: offline with the wall clock stepped back an hour still gates 180 s after the last contact', async () => {
  const { w, clock, desk } = await activeSplit()
  const contact = w.clock.mono
  w.net.offline.add('desk')
  clock.stepWall(-HOUR)
  await w.clock.advance(contact + 179_999 - w.clock.mono)
  assert.equal(desk.phase(), 'active', 'inside 180 s')
  await w.clock.advance(1)
  assert.equal(desk.phase(), 'offline', 'no active session beyond 180 s without policy contact')
  assert.equal(desk.engine.isOpen, false)
  const refused = await desk.controller.gateway('chat', { body: chat })
  assert.deepEqual(refused, { ok: false, code: 'NETWORK_UNAVAILABLE', status: 0 })
  assert.deepEqual(await desk.controller.readDevice('quota'), { ok: false, code: 'NETWORK_UNAVAILABLE' })
  w.net.offline.delete('desk')
  await w.clock.advance(60_000)
  assert.equal(desk.phase(), 'active')
  assert.equal(count(w, 'pin-signin'), 1, 'no PIN needed to recover')
  desk.controller.dispose()
})

test('mocked power events: attachPowerEvents gates on suspend, ignores a pre-sleep answer, re-validates on resume, detaches', async () => {
  const { w, clock, desk } = await activeSplit()
  const power = new EventEmitter()
  const detach = attachPowerEvents(desk.controller, power)
  const held = w.net.hold('heartbeat', 'response', 'desk')
  await w.clock.advance(60_000) // a heartbeat is in flight when the lid closes
  power.emit('suspend')
  const gatedBeforeSleep = !desk.engine.isOpen && desk.phase() === 'offline' && !!desk.store.record?.session
  clock.sleep(HOUR, false) // mocked macOS-style sleep: the monotonic clock does not count it
  held.release()
  await settle()
  const staleAnswerIgnored = !desk.engine.isOpen && desk.phase() === 'offline'
  power.emit('resume')
  await settle()
  const revalidated = desk.phase() === 'active' && desk.engine.isOpen
  detach()
  detach()
  power.emit('suspend')
  assert.deepEqual(
    {
      gatedBeforeSleep,
      staleAnswerIgnored,
      revalidated,
      detached:
        desk.phase() === 'active' && power.listenerCount('suspend') + power.listenerCount('resume') === 0,
      pinSignIns: count(w, 'pin-signin')
    },
    { gatedBeforeSleep: true, staleAnswerIgnored: true, revalidated: true, detached: true, pinSignIns: 1 }
  )
  desk.controller.dispose()
})

test('while retiring: the PIN never leaves, a nonce proof already used is refused unsent, retries use fresh nonces', async () => {
  const { w, desk, deviceId } = await activeSplit()
  const used = w.server.log.filter(entry => entry.device === deviceId && entry.nonce).at(-1)?.nonce as string
  assert.ok(used, 'a nonce this installation already signed with')
  w.net.drop('lock', 'request', 'desk')
  await desk.controller.lock() // lost: 60 s window
  for (let i = 0; i < 3; i++) {
    assert.equal(waitOf(await desk.controller.signIn(PIN)) > 0, true)
    await w.clock.advance(10_000)
  }
  // The retry's challenge hands back that used nonce: proof refuses it before signing; nothing is sent.
  w.server.mutateNext('challenge', value => ({ ...value, nonce: used }))
  await w.clock.advance(31_000) // retry at 60 s
  const refused = desk.events.filter(
    event =>
      event.type === 'operation' && event.operation === 'lock' && event.outcome === 'MANAGED_PROOF_INVALID'
  )
  assert.equal(refused.length, 1, 'refused locally as a replayed nonce')
  assert.ok(desk.store.record?.retirement, 'still owed')
  assert.equal(count(w, 'pin-signin'), 1, 'no PIN while the retirement is owed')
  // The next sign-in flushes the retirement first (fresh challenge and nonce), and only then sends the PIN.
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  assert.equal(desk.store.record?.retirement, undefined)
  const ops = w.net.ops('desk')
  assert.ok(ops.lastIndexOf('lock') < ops.lastIndexOf('pin-signin'), 'retirement acknowledged before the PIN')
  const locks = w.server.log.filter(entry => entry.op === 'lock' && entry.device === deviceId)
  assert.ok(
    locks.every(entry => entry.nonce !== used),
    'the used nonce was never sent again'
  )
  const nonces = w.server.log
    .filter(entry => entry.device === deviceId && entry.nonce)
    .map(entry => entry.nonce)
  assert.equal(new Set(nonces).size, nonces.length, 'every signed request carried a fresh nonce')
  assert.equal(count(w, 'pin-signin'), 2, 'one PIN before, one after the acknowledged retirement')
  desk.controller.dispose()
})

test('a throwing wall clock does not break the proof wire: heartbeat, restart, negotiation and refresh still work', async () => {
  const { w, clock, desk } = await activeSplit()
  clock.failWall = 'throw'
  await w.clock.advance(60_000)
  assert.equal(desk.phase(), 'active', 'heartbeat signed and verified while Clock.now() throws')
  desk.controller.dispose()
  const restarted = splitDevice(w, 'desk', clock, desk.store)
  const started = await restarted.controller.start() // capabilities, refresh and heartbeat with no wall clock
  assert.equal(started.phase, 'active')
  assert.equal(restarted.used['capabilities'], 1)
  assert.equal(restarted.used['refresh'], 1)
  const grant = await restarted.controller.gateway('chat', { body: chat })
  assert.ok(grant.ok)
  if (grant.ok) await drain(grant)
  clock.failWall = null
  restarted.controller.dispose()
})

test('cross-employee privacy: two employees on two devices; nothing of one ever reaches the other', async () => {
  const w = world()
  const issuedFrom = () => w.server.issued.length
  const a = w.server.addEmployee('Synthetic Employee Alpha')
  const b = w.server.addEmployee('Synthetic Employee Beta', false)
  const deskA = composedDevice(w, 'deskA')
  const deskB = composedDevice(w, 'deskB')
  const owned = new Map<ComposedRig, string[]>([
    [deskA, []],
    [deskB, []]
  ])
  const track = async (rig: ComposedRig, run: () => Promise<unknown>) => {
    const from = issuedFrom()
    await run()
    owned.get(rig)?.push(...w.server.issued.slice(from).map(item => item.value))
  }
  await track(deskA, () => enrolAndSignIn(w, deskA, a))
  await track(deskB, () => enrolAndSignIn(w, deskB, b))
  for (const rig of [deskA, deskB]) {
    await track(rig, async () => {
      rig.keep(await rig.controller.readDevice('quota'))
      rig.keep(await rig.controller.readDevice('models'))
      const chatGrant = await rig.controller.gateway('chat', { body: chat })
      if (chatGrant.ok) await drain(chatGrant)
      rig.keep(chatGrant.ok ? { ok: true } : chatGrant)
      const image = await rig.controller.gateway('images', {
        body: '{"model":"fixture-image-alias","prompt":"synthetic","n":1,"size":"1024x1024"}'
      })
      if (image.ok) await drain(image)
      rig.keep(image.ok ? { ok: true } : image)
      await rig.controller.lock()
      await w.clock.advance(1_000)
      rig.keep(await rig.controller.signIn(PIN))
    })
  }
  await w.clock.advance(10 * 60_000) // heartbeats and proactive refreshes for both (credentials read from stores)
  const stored = (rig: ComposedRig) =>
    rig.store.writes
      .filter(write => write !== '<cleared>')
      .flatMap(write => {
        const record = JSON.parse(write) as Record<string, Record<string, unknown> | undefined>
        return [
          record['session']?.['refreshToken'],
          record['enrolment']?.['deviceToken'],
          record['enrolment']?.['secret']
        ]
      })
      .filter((value): value is string => typeof value === 'string')
  const identity = (rig: ComposedRig, employee: string, name: string) => [
    employee,
    name,
    rig.controller.status().device?.id as string,
    ...(owned.get(rig) ?? []),
    ...stored(rig)
  ]
  const ofA = identity(deskA, a, 'Synthetic Employee Alpha')
  const ofB = identity(deskB, b, 'Synthetic Employee Beta')
  for (const [rig, foreign] of [
    [deskA, ofB],
    [deskB, ofA]
  ] as const) {
    const outside = exposed(rig)
    const stored = rig.store.writes.join('\n')
    for (const value of foreign) {
      assert.ok(!outside.includes(value), `${rig.name} exposed another employee's data`)
      assert.ok(!stored.includes(value), `${rig.name} stored another employee's data`)
    }
  }
  const employeeOf = new Map([
    [deskA.controller.status().device?.id, a],
    [deskB.controller.status().device?.id, b]
  ])
  assert.ok(w.server.gatewayCalls.length >= 2)
  for (const call of w.server.gatewayCalls)
    assert.equal(
      call.employeeId,
      employeeOf.get(call.deviceId),
      'each request attributed to its own employee'
    )
  assert.equal(deskA.controller.status().images, true)
  assert.equal(deskB.controller.status().images, false)
  assertNoLeaks(w, [deskA, deskB], [PIN])
  deskA.controller.dispose()
  deskB.controller.dispose()
})

test('a gateway answer that arrives after the 180 s cutoff is dropped even when the cutoff timer is late', async () => {
  const { w, clock, desk } = await activeSplit()
  clock.lateMs = 10 * 60_000 // background throttling: every timer armed from now on fires ten minutes late
  await w.clock.advance(60_000) // the heartbeat armed earlier fires on time: last contact now
  await w.clock.advance(100_000)
  const held = w.net.hold('gateway', 'response', 'desk')
  const pending = desk.controller.gateway('chat', { body: chat })
  await settle()
  await w.clock.advance(81_000) // 181 s after the last contact; no timer has fired since
  held.release()
  const grant = await pending
  if (grant.ok) await drain(grant)
  assert.deepEqual(grant, { ok: false, code: 'CANCELLED', status: 0 }, 'stale authority is not handed out')
  assert.equal(desk.phase(), 'offline')
  assert.equal(desk.engine.isOpen, false)
  desk.controller.dispose()
})

test('a timer facility that cannot arm the request timeout: calls still complete and nothing escapes', async () => {
  const { w, clock, desk } = await activeSplit()
  const beats = count(w, 'heartbeat')
  clock.failTimer = ms => ms === 30_000 // only the controller's 30 s request guard fails to arm
  await w.clock.advance(60_000)
  assert.equal(count(w, 'heartbeat'), beats + 1)
  assert.equal(desk.phase(), 'active', 'the heartbeat completed; proof bounds the call by itself')
  assert.deepEqual(await desk.controller.lock(), { ok: true })
  await settle()
  assert.equal(desk.store.record?.retirement, undefined, 'the lock was sent and acknowledged')
  clock.failTimer = null
  desk.controller.dispose()
})
