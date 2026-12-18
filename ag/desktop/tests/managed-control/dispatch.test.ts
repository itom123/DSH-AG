// Control requests pass through the real proof client and an in-memory fetch router.
// Only a request handed to fetch may land after its caller gives up.
//
// Invariants kept: no PIN leaves before the owed retirement is acknowledged and every request that may have left
// is past its nonce lifetime; lock gates at once; windows are 60-300 s on the monotonic clock; a restart that
// cannot rule out a request in flight waits one full window.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { Outcome } from '../../src/main/managed/controller.ts'
import { ManagedWire, type WireCall, type WireResult } from '../../src/main/managed/wire-port.ts'
import {
  MemoryStore,
  PIN,
  assertNoLeaks,
  composedDevice,
  enrolAndSignIn,
  settle,
  world
} from './sim/composed-rig.ts'
import type { ComposedRig, World } from './sim/composed-rig.ts'
import { DeviceClock, splitDevice } from './sim/split-clock.ts'
import type { SplitRig } from './sim/split-clock.ts'

/** Port window of a lost signed request, from the moment the loss is known (nonce lifetime). */
const LOST_WINDOW_MS = 60_000

/** Protected store whose writes can be held, to observe what leaves before a write is durable. */
class PausableStore extends MemoryStore {
  #paused = false
  readonly #waiting: (() => void)[] = []
  pause(): void {
    this.#paused = true
  }
  pending(): number {
    return this.#waiting.length
  }
  releaseOne(): void {
    this.#waiting.shift()?.()
  }
  resume(): void {
    this.#paused = false
    for (const go of this.#waiting.splice(0)) go()
  }
  override async write(value: string): Promise<void> {
    if (this.#paused) await new Promise<void>(resolve => this.#waiting.push(resolve))
    return super.write(value)
  }
}

/** Scripted lock losses that a port reports without qualifying them (no `dispatched` flag). */
const unqualified: boolean[] = []
class UnqualifiedWire extends ManagedWire {
  override async call(c: WireCall): Promise<WireResult> {
    if (c.operation === 'lock' && unqualified.shift())
      return { kind: 'lost', code: 'NETWORK_UNAVAILABLE', windowMs: LOST_WINDOW_MS } as WireResult
    return super.call(c)
  }
}

async function activeSplit() {
  const w = world()
  const employee = w.server.addEmployee()
  const clock = new DeviceClock(w.clock)
  const desk = splitDevice(w, 'desk', clock)
  await enrolAndSignIn(w, desk, employee)
  return { w, clock, desk, deviceId: desk.controller.status().device?.id as string }
}

const count = (w: World, op: string, name = 'desk') => w.net.ops(name).filter(entry => entry === op).length

/** How long a refused sign-in asks to wait for an owed retirement (0 for any other outcome). */
function waitOf(outcome: Outcome): number {
  if (outcome.ok || outcome.code !== 'RETIREMENT_PENDING') return 0
  return outcome.retryAfterMs ?? Infinity
}

/** The server session the device holds (by its stored refresh credential), if any. */
function heldSession(w: World, rig: ComposedRig): string | undefined {
  const token = rig.store.record?.session?.refreshToken
  if (typeof token !== 'string') return undefined
  const hash = createHash('sha256').update(token).digest('hex')
  return w.server.sessions.find(session => session.refreshHash === hash)?.id
}

/** True when the only live server session of the device is the one it holds. */
function onlyHeldIsLive(w: World, rig: ComposedRig, deviceId: string): boolean {
  const live = w.server.liveSessions(deviceId).map(session => session.id)
  return live.length === 1 && live[0] === heldSession(w, rig)
}

/** Signs in once the owed retirement allows it; never waits longer than `limitMs`. */
async function signInAfterWindow(w: World, rig: ComposedRig, first: Outcome, limitMs: number) {
  if (first.ok) return true
  const wait = waitOf(first)
  if (!(wait > 0 && wait <= limitMs)) return false
  await w.clock.advance(wait + 1)
  return (await rig.controller.signIn(PIN)).ok
}

/** The PIN went out only after the last owed retirement of `kind` was sent. */
function retiredFirst(w: World, kind: 'lock' | 'signout', name = 'desk'): boolean {
  const ops = w.net.ops(name)
  const retired = ops.lastIndexOf(kind)
  return retired >= 0 && retired < ops.lastIndexOf('pin-signin')
}

/** Process death: the disk keeps what was durably written so far; the dead process writes nothing more. */
function crash(rig: SplitRig): MemoryStore {
  rig.controller.dispose()
  const disk = new MemoryStore()
  disk.value = rig.store.value
  return disk
}

test('C19 offline lock: its challenge never left, so after a safe reconnect the PIN goes at once, right after the owed lock is acknowledged', async () => {
  const { w, clock, desk, deviceId } = await activeSplit()
  w.net.offline.add('desk')
  await desk.controller.lock()
  await w.clock.advance(5_000)
  const pins = count(w, 'pin-signin')
  const shown = desk.controller.status().retirement
  const stored = desk.store.record?.retirement
  const stillOffline = await desk.controller.signIn(PIN) // the owed lock is retried first; again never dispatched
  w.net.offline.delete('desk') // safe reconnect
  const outcome = await desk.controller.signIn(PIN)
  await w.clock.advance(1_000)
  assert.deepEqual(
    {
      shown,
      stored,
      stillOffline,
      outcome,
      pinsSent: count(w, 'pin-signin') - pins,
      lockAckedFirst: retiredFirst(w, 'lock'),
      onlyHeldIsLive: onlyHeldIsLive(w, desk, deviceId),
      phase: desk.phase(),
      saneDelays: clock.saneDelays()
    },
    {
      shown: { kind: 'lock', signInAfter: null },
      stored: { kind: 'lock', quietUntil: 0 },
      stillOffline: { ok: false, code: 'RETIREMENT_PENDING', retryAfterMs: 60_000 },
      outcome: { ok: true },
      pinsSent: 1,
      lockAckedFirst: true,
      onlyHeldIsLive: true,
      phase: 'active',
      saneDelays: true
    }
  )
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('lost PIN challenge owes neither a window nor a redundant sign-out', async () => {
  const { w, clock, desk, deviceId } = await activeSplit()
  await desk.controller.signOut()
  await w.clock.advance(1_000) // acknowledged: nothing owed
  const pins = count(w, 'pin-signin')
  const signouts = count(w, 'signout')
  w.net.drop('challenge', 'request', 'desk') // capabilities pass; the PIN's challenge is lost
  const lost = await desk.controller.signIn(PIN)
  const pinLeft = count(w, 'pin-signin') > pins
  await settle()
  const shown = desk.controller.status().retirement
  const next = await desk.controller.signIn(PIN)
  await w.clock.advance(1_000)
  assert.deepEqual(
    {
      lost,
      pinLeft,
      shown,
      extraSignouts: count(w, 'signout') - signouts,
      next,
      pinsSent: count(w, 'pin-signin') - pins,
      onlyHeldIsLive: onlyHeldIsLive(w, desk, deviceId),
      phase: desk.phase(),
      saneDelays: clock.saneDelays()
    },
    {
      lost: { ok: false, code: 'NETWORK_UNAVAILABLE' },
      pinLeft: false,
      shown: null,
      extraSignouts: 0,
      next: { ok: true },
      pinsSent: 1,
      onlyHeldIsLive: true,
      phase: 'active',
      saneDelays: true
    }
  )
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('guard: a signed lock lost after dispatch (dropped, delayed or unanswered) still owes its window; a late delivery cannot kill the next session', async () => {
  for (const fault of ['drop-request', 'hold-request', 'drop-response'] as const) {
    const { w, clock, desk, deviceId } = await activeSplit()
    const held = fault === 'hold-request' ? w.net.hold('lock', 'request', 'desk') : undefined
    if (fault === 'drop-request') w.net.drop('lock', 'request', 'desk')
    if (fault === 'drop-response') w.net.drop('lock', 'response', 'desk')
    await desk.controller.lock()
    await w.clock.advance(held ? 31_000 : 1_000)
    const pins = count(w, 'pin-signin')
    const early = await desk.controller.signIn(PIN)
    const pinLeftEarly = count(w, 'pin-signin') > pins
    held?.release() // the delayed lock lands now, inside its nonce lifetime
    await settle()
    const signedIn = await signInAfterWindow(w, desk, early, LOST_WINDOW_MS)
    await w.clock.advance(1_000)
    assert.deepEqual(
      {
        fault,
        waited: waitOf(early) > 0 && waitOf(early) <= LOST_WINDOW_MS,
        pinLeftEarly,
        signedIn,
        lockAckedFirst: retiredFirst(w, 'lock'),
        onlyHeldIsLive: onlyHeldIsLive(w, desk, deviceId),
        phase: desk.phase(),
        saneDelays: clock.saneDelays()
      },
      {
        fault,
        waited: true,
        pinLeftEarly: false,
        signedIn: true,
        lockAckedFirst: true,
        onlyHeldIsLive: true,
        phase: 'active',
        saneDelays: true
      }
    )
    desk.controller.dispose()
  }
})

test('C19 process death after an offline lock: the stored debt carries no window, so after restart the PIN goes once the lock is acknowledged', async () => {
  const { w, clock, desk, deviceId } = await activeSplit()
  w.net.offline.add('desk')
  await desk.controller.lock()
  await w.clock.advance(2_000)
  const disk = crash(desk)
  const stored = disk.record?.retirement
  await w.clock.advance(1_000)
  w.net.offline.delete('desk')
  const restarted = splitDevice(w, 'desk', clock, disk)
  await restarted.controller.start()
  const outcome = await restarted.controller.signIn(PIN)
  await w.clock.advance(1_000)
  assert.deepEqual(
    {
      stored,
      outcome,
      lockAckedFirst: retiredFirst(w, 'lock'),
      onlyHeldIsLive: onlyHeldIsLive(w, restarted, deviceId),
      phase: restarted.phase(),
      saneDelays: clock.saneDelays()
    },
    {
      stored: { kind: 'lock', quietUntil: 0 },
      outcome: { ok: true },
      lockAckedFirst: true,
      onlyHeldIsLive: true,
      phase: 'active',
      saneDelays: true
    }
  )
  assertNoLeaks(w, [desk, restarted], [PIN])
  restarted.controller.dispose()
})

test('process death while a signed lock may be in flight: its durable intent makes the restart wait one window; the late lock cannot kill the next session', async () => {
  const { w, clock, desk, deviceId } = await activeSplit()
  const held = w.net.hold('lock', 'request', 'desk')
  await desk.controller.lock()
  await w.clock.advance(5_000) // the signed lock is out; its outcome is not known yet
  const disk = crash(desk)
  const intent = disk.record?.retirement
  const restarted = splitDevice(w, 'desk', clock, disk)
  await restarted.controller.start()
  const pins = count(w, 'pin-signin')
  const early = await restarted.controller.signIn(PIN)
  const pinLeftEarly = count(w, 'pin-signin') > pins
  held.release() // the dead process's lock lands now, inside its nonce lifetime
  await settle()
  const signedIn = await signInAfterWindow(w, restarted, early, LOST_WINDOW_MS)
  await w.clock.advance(1_000)
  assert.deepEqual(
    {
      intentStored: intent?.kind === 'lock' && intent.quietUntil > 0,
      waited: waitOf(early) > 0 && waitOf(early) <= LOST_WINDOW_MS,
      pinLeftEarly,
      signedIn,
      onlyHeldIsLive: onlyHeldIsLive(w, restarted, deviceId),
      phase: restarted.phase(),
      saneDelays: clock.saneDelays()
    },
    {
      intentStored: true,
      waited: true,
      pinLeftEarly: false,
      signedIn: true,
      onlyHeldIsLive: true,
      phase: 'active',
      saneDelays: true
    }
  )
  restarted.controller.dispose()
})

test('double action with a reordered completion: a sign-out while the signed lock is in flight keeps that lock window, durably', async () => {
  const { w, clock, desk, deviceId } = await activeSplit()
  const held = w.net.hold('lock', 'request', 'desk')
  await desk.controller.lock()
  await w.clock.advance(5_000) // the signed lock is out
  await desk.controller.signOut() // second action: the owed lock becomes an owed sign-out
  const replaced = desk.store.record?.retirement
  await w.clock.advance(26_000) // the lock times out (30 s) only after it was replaced
  const pins = count(w, 'pin-signin')
  const early = await desk.controller.signIn(PIN)
  const pinLeftEarly = count(w, 'pin-signin') > pins
  held.release() // the replaced lock lands now, inside its nonce lifetime
  await settle()
  const signedIn = await signInAfterWindow(w, desk, early, LOST_WINDOW_MS)
  await w.clock.advance(1_000)
  assert.deepEqual(
    {
      replacedKeepsIntent: replaced?.kind === 'signout' && replaced.quietUntil > 0,
      waited: waitOf(early) > 0 && waitOf(early) <= LOST_WINDOW_MS,
      pinLeftEarly,
      signedIn,
      signoutAckedFirst: retiredFirst(w, 'signout'),
      onlyHeldIsLive: onlyHeldIsLive(w, desk, deviceId),
      phase: desk.phase(),
      saneDelays: clock.saneDelays()
    },
    {
      replacedKeepsIntent: true,
      waited: true,
      pinLeftEarly: false,
      signedIn: true,
      signoutAckedFirst: true,
      onlyHeldIsLive: true,
      phase: 'active',
      saneDelays: true
    }
  )
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('prior pending: an earlier lock lost after dispatch keeps its window through a second action; the offline retry adds none, so the PIN goes at once after reconnect', async () => {
  const { w, clock, desk, deviceId } = await activeSplit()
  w.net.drop('lock', 'request', 'desk') // the signed lock is lost after dispatch: a window to ~60 s
  await desk.controller.lock()
  await settle()
  w.net.offline.add('desk')
  await w.clock.advance(20_000)
  await desk.controller.signOut() // second action while that window is pending
  const during = await desk.controller.signIn(PIN)
  await w.clock.advance(41_000) // the window is over; the retry runs offline and is never dispatched
  const stored = desk.store.record?.retirement
  w.net.offline.delete('desk')
  const pins = count(w, 'pin-signin')
  const after = await desk.controller.signIn(PIN)
  await w.clock.advance(1_000)
  assert.deepEqual(
    {
      duringKeepsWindow: waitOf(during) >= 39_000 && waitOf(during) <= 40_000,
      stored,
      after,
      pinsSent: count(w, 'pin-signin') - pins,
      signoutAckedFirst: retiredFirst(w, 'signout'),
      onlyHeldIsLive: onlyHeldIsLive(w, desk, deviceId),
      phase: desk.phase(),
      saneDelays: clock.saneDelays()
    },
    {
      duringKeepsWindow: true,
      stored: { kind: 'signout', quietUntil: 0 },
      after: { ok: true },
      pinsSent: 1,
      signoutAckedFirst: true,
      onlyHeldIsLive: true,
      phase: 'active',
      saneDelays: true
    }
  )
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('port: the dispatch signal is attributed per call; concurrent calls on one transport are classified by their own dispatch, in either completion order', async () => {
  const { w, desk } = await activeSplit()
  await desk.controller.signOut()
  await w.clock.advance(1_000) // acknowledged: no session, nothing owed, the controller stays quiet
  const enrolment = desk.store.record?.enrolment as { secret: string; deviceId: string; deviceToken: string }
  const identity = { secret: enrolment.secret, deviceId: enrolment.deviceId }
  const call = (operation: 'lock' | 'signout', signal: AbortSignal) =>
    desk.wire.call({ operation, identity, bearer: enrolment.deviceToken, body: {}, signal })
  const signedBefore = count(w, 'lock') + count(w, 'signout')
  // Order 1: the dispatched lock is still out when the sign-out's challenge is lost.
  const heldLock = w.net.hold('lock', 'request', 'desk')
  const a = new AbortController()
  const dispatched = call('lock', a.signal)
  await settle()
  w.net.drop('challenge', 'request', 'desk')
  const first = await call('signout', new AbortController().signal)
  a.abort()
  const second = await dispatched
  heldLock.release()
  // Order 2: the dispatched lock fails while the sign-out still waits for its challenge.
  const heldChallenge = w.net.hold('challenge', 'request', 'desk')
  const b = new AbortController()
  const waiting = call('signout', b.signal)
  await settle()
  w.net.drop('lock', 'request', 'desk')
  const third = await call('lock', new AbortController().signal)
  b.abort()
  const fourth = await waiting
  heldChallenge.release()
  await settle()
  assert.deepEqual(
    [first, second, third, fourth],
    [
      { kind: 'lost', code: 'NETWORK_UNAVAILABLE', windowMs: 60_000, dispatched: false },
      { kind: 'lost', code: 'CANCELLED', windowMs: 60_000, dispatched: true },
      { kind: 'lost', code: 'NETWORK_UNAVAILABLE', windowMs: 60_000, dispatched: true },
      { kind: 'lost', code: 'CANCELLED', windowMs: 60_000, dispatched: false }
    ]
  )
  assert.equal(
    count(w, 'lock') + count(w, 'signout') - signedBefore,
    2,
    'only the two locks were signed and sent'
  )
  desk.controller.dispose()
})

test('cross-device: one device whose lock challenge is lost and one whose signed lock is lost stay separate; each waits only for its own', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = splitDevice(w, 'desk', new DeviceClock(w.clock))
  const laptop = splitDevice(w, 'laptop', new DeviceClock(w.clock))
  await enrolAndSignIn(w, desk, employee)
  await enrolAndSignIn(w, laptop, employee, 'macos')
  const deskId = desk.controller.status().device?.id as string
  const laptopId = laptop.controller.status().device?.id as string
  w.net.offline.add('desk')
  w.net.drop('lock', 'request', 'laptop')
  await desk.controller.lock()
  await laptop.controller.lock()
  await w.clock.advance(1_000)
  w.net.offline.delete('desk')
  const deskPin = await desk.controller.signIn(PIN)
  const laptopEarly = await laptop.controller.signIn(PIN)
  const laptopSignedIn = await signInAfterWindow(w, laptop, laptopEarly, LOST_WINDOW_MS)
  await w.clock.advance(1_000)
  assert.deepEqual(
    {
      deskPin,
      laptopWaited: waitOf(laptopEarly) > 0 && waitOf(laptopEarly) <= LOST_WINDOW_MS,
      laptopSignedIn,
      deskLockFirst: retiredFirst(w, 'lock', 'desk'),
      laptopLockFirst: retiredFirst(w, 'lock', 'laptop'),
      deskOnly: onlyHeldIsLive(w, desk, deskId),
      laptopOnly: onlyHeldIsLive(w, laptop, laptopId),
      phases: [desk.phase(), laptop.phase()]
    },
    {
      deskPin: { ok: true },
      laptopWaited: true,
      laptopSignedIn: true,
      deskLockFirst: true,
      laptopLockFirst: true,
      deskOnly: true,
      laptopOnly: true,
      phases: ['active', 'active']
    }
  )
  assertNoLeaks(w, [desk, laptop], [PIN])
  desk.controller.dispose()
  laptop.controller.dispose()
})

test('guard: a concurrent owner revocation while an offline lock is owed ends revoked and wiped; no session survives', async t => {
  const { w, desk, deviceId } = await activeSplit()
  w.net.offline.add('desk')
  await desk.controller.lock()
  await w.clock.advance(1_000)
  w.server.revokeDevice(deviceId)
  w.net.offline.delete('desk')
  const first = await desk.controller.signIn(PIN)
  let outcome = first
  for (let i = 0; i < 3 && desk.phase() !== 'revoked'; i++) {
    await w.clock.advance(waitOf(outcome) + 1)
    outcome = await desk.controller.signIn(PIN)
  }
  t.diagnostic(`first sign-in after the revocation: ${JSON.stringify(first)}; then phase ${desk.phase()}`)
  assert.deepEqual(
    {
      signedIn: outcome.ok,
      phase: desk.phase(),
      engineOpen: desk.engine.isOpen,
      stored: desk.store.value,
      live: w.server.liveSessions(deviceId).length
    },
    { signedIn: false, phase: 'revoked', engineOpen: false, stored: null, live: 0 }
  )
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('guard: a loss the port does not qualify (no dispatched flag) owes the full window', async () => {
  unqualified.length = 0
  unqualified.push(true)
  const w = world()
  const employee = w.server.addEmployee()
  const desk = composedDevice(w, 'desk', { wire: (origin, now) => new UnqualifiedWire({ origin, now }) })
  await enrolAndSignIn(w, desk, employee)
  await desk.controller.lock()
  const pins = count(w, 'pin-signin')
  const early = await desk.controller.signIn(PIN)
  const pinLeftEarly = count(w, 'pin-signin') > pins
  await w.clock.advance(waitOf(early) + 1)
  const later = await desk.controller.signIn(PIN)
  assert.deepEqual(
    { wait: waitOf(early), pinLeftEarly, later, lockAckedFirst: retiredFirst(w, 'lock') },
    { wait: LOST_WINDOW_MS, pinLeftEarly: false, later: { ok: true }, lockAckedFirst: true }
  )
  desk.controller.dispose()
})

test('no operation before durable intent: a retirement is signed and sent only after its intent is in protected storage', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const clock = new DeviceClock(w.clock)
  const store = new PausableStore()
  const desk = splitDevice(w, 'desk', clock, store)
  await enrolAndSignIn(w, desk, employee)
  const deviceId = desk.controller.status().device?.id as string
  store.pause()
  const locking = desk.controller.lock()
  const gated = !desk.engine.isOpen
  await settle()
  const whileDebtPending = count(w, 'lock')
  store.releaseOne() // the owed lock is durable
  await settle()
  const whileIntentPending = count(w, 'lock')
  const pendingIntent = store.pending()
  const storedBeforeSend = store.record?.retirement
  store.resume() // the send intent is durable: only now may the signed lock leave
  await locking
  await settle()
  assert.deepEqual(
    {
      gated,
      whileDebtPending,
      whileIntentPending,
      pendingIntent,
      storedBeforeSend,
      sentAfterIntent: count(w, 'lock'),
      acknowledged: desk.store.record?.retirement === undefined,
      live: w.server.liveSessions(deviceId).length
    },
    {
      gated: true,
      whileDebtPending: 0,
      whileIntentPending: 0,
      pendingIntent: 1,
      storedBeforeSend: { kind: 'lock', quietUntil: 0 },
      sentAfterIntent: 1,
      acknowledged: true,
      live: 0
    }
  )
  desk.controller.dispose()
})

test('guard: a disposed controller signs, sends and stores nothing more for an owed retirement', async () => {
  const { w, desk } = await activeSplit()
  w.net.offline.add('desk')
  const challenges = count(w, 'challenge')
  const locking = desk.controller.lock()
  const writes = desk.store.writes.length // the owed lock's write is already under way
  desk.controller.dispose() // application quit while the owed lock is being stored
  await locking
  w.net.offline.delete('desk')
  await w.clock.advance(120_000)
  assert.deepEqual(
    {
      writesAfterQuit: desk.store.writes.length - writes,
      challenges: count(w, 'challenge') - challenges,
      stored: desk.store.record?.retirement
    },
    { writesAfterQuit: 1, challenges: 0, stored: { kind: 'lock', quietUntil: 0 } }
  )
})
