// Simulated wall-clock jumps, monotonic clock faults, suspended timers and process restart.
// A lost call owes 60 s from loss. An interrupted login owes 60 s from actual dispatch.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { Outcome } from '../../src/main/managed/controller.ts'
import { MemoryStore, PIN, assertNoLeaks, drain, enrolAndSignIn, settle, world } from './sim/composed-rig.ts'
import type { World } from './sim/composed-rig.ts'
import { DeviceClock, splitDevice } from './sim/split-clock.ts'
import type { SplitRig } from './sim/split-clock.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Port window of a lost call, from the moment the loss is known (nonce lifetime). */
const LOST_WINDOW_MS = 60_000
/** Port window of a sign-in in flight, from its start: proof's 15 s call deadline + the 60 s nonce lifetime. */
const SENT_WINDOW_MS = 60_000
const chat = new TextEncoder().encode(
  '{"model":"fixture-chat-alias","messages":[{"role":"user","content":"hi"}]}'
)

async function activeSplit(budget: Record<string, number> = {}) {
  const w = world()
  const employee = w.server.addEmployee()
  const clock = new DeviceClock(w.clock)
  const desk = splitDevice(w, 'desk', clock, new MemoryStore(), budget)
  await enrolAndSignIn(w, desk, employee)
  return { w, clock, desk, deviceId: desk.controller.status().device?.id as string }
}

const count = (w: World, op: string) => w.net.ops('desk').filter(entry => entry === op).length

/** How long a refused sign-in asks to wait for an owed retirement (0 for any other outcome). */
function waitOf(outcome: Outcome): number {
  if (outcome.ok || outcome.code !== 'RETIREMENT_PENDING') return 0
  return outcome.retryAfterMs ?? Infinity
}

/** The server session the device holds (by its stored refresh credential), if any. */
function heldSession(w: World, rig: SplitRig): string | undefined {
  const token = rig.store.record?.session?.refreshToken
  if (typeof token !== 'string') return undefined
  const hash = createHash('sha256').update(token).digest('hex')
  return w.server.sessions.find(session => session.refreshHash === hash)?.id
}

/** True when the only live server session of the device is the one it holds. */
function onlyHeldIsLive(w: World, rig: SplitRig, deviceId: string): boolean {
  const live = w.server.liveSessions(deviceId).map(session => session.id)
  return live.length === 1 && live[0] === heldSession(w, rig)
}

/** Signs in once the owed retirement allows it; never waits longer than `limitMs`. */
async function signInAfterWindow(w: World, rig: SplitRig, first: Outcome, limitMs: number): Promise<boolean> {
  if (first.ok) return true
  const wait = waitOf(first)
  if (!(wait > 0 && wait <= limitMs)) return false
  await w.clock.advance(wait + 1)
  return (await rig.controller.signIn(PIN)).ok
}

test('TG1 forward wall step inside a lost lock window: the PIN waits and the delayed lock cannot kill the next session', async t => {
  const { w, clock, desk, deviceId } = await activeSplit()
  const held = w.net.hold('lock', 'request', 'desk')
  await desk.controller.lock()
  const gated = !desk.engine.isOpen
  await w.clock.advance(31_000) // the lock timed out at 30 s: outcome unknown, its nonce lives until 60 s
  clock.stepWall(HOUR) // only the device clock jumps (user or NTP); server time does not
  const wallThen = clock.now()
  const signInAfter = desk.controller.status().retirement?.signInAfter ?? null
  const pins = count(w, 'pin-signin')
  const early = await desk.controller.signIn(PIN)
  const pinLeftEarly = count(w, 'pin-signin') > pins
  held.release() // the delayed lock reaches the server now, inside its nonce lifetime
  await settle()
  const signedIn = await signInAfterWindow(w, desk, early, LOST_WINDOW_MS)
  await w.clock.advance(1_000)
  t.diagnostic(
    `TG1 sign-in after the step: ${JSON.stringify(early)}; signInAfter shown: ${signInAfter !== null}; ` +
      `live sessions afterwards: ${w.server.liveSessions(deviceId).length}, the device's among them: ` +
      `${w.server.liveSessions(deviceId).some(session => session.id === heldSession(w, desk))}`
  )
  assert.deepEqual(
    {
      gated,
      pinLeftEarly,
      waitWithinNonceLife: waitOf(early) > 0 && waitOf(early) <= LOST_WINDOW_MS,
      signInAfterShown:
        signInAfter !== null && signInAfter > wallThen && signInAfter <= wallThen + LOST_WINDOW_MS,
      signedIn,
      onlyHeldIsLive: onlyHeldIsLive(w, desk, deviceId),
      phase: desk.phase(),
      saneDelays: clock.saneDelays()
    },
    {
      gated: true,
      pinLeftEarly: false,
      waitWithinNonceLife: true,
      signInAfterShown: true,
      signedIn: true,
      onlyHeldIsLive: true,
      phase: 'active',
      saneDelays: true
    }
  )
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('TG2 forward wall step after cancelling an in-flight sign-in: the orphan is retired, the next session survives', async t => {
  const { w, clock, desk, deviceId } = await activeSplit()
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const held = w.net.hold('pin-signin', 'request', 'desk')
  const pending = desk.controller.signIn(PIN)
  await settle()
  await desk.controller.lock() // the PIN request already left: whatever it creates must be retired
  assert.deepEqual(await pending, { ok: false, code: 'CANCELLED' })
  clock.stepWall(HOUR)
  const early = await desk.controller.signIn(PIN)
  held.release() // the abandoned sign-in lands now and creates a session nobody holds
  await settle()
  const signedIn = await signInAfterWindow(w, desk, early, SENT_WINDOW_MS)
  await w.clock.advance(1_000)
  t.diagnostic(
    `TG2 sign-in after the step: ${JSON.stringify(early)}; live sessions afterwards: ` +
      `${w.server.liveSessions(deviceId).length}, held by the device: ${onlyHeldIsLive(w, desk, deviceId)}`
  )
  assert.deepEqual(
    {
      waited: waitOf(early) > 0,
      signedIn,
      onlyHeldIsLive: onlyHeldIsLive(w, desk, deviceId),
      saneDelays: clock.saneDelays()
    },
    { waited: true, signedIn: true, onlyHeldIsLive: true, saneDelays: true }
  )
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('TG3 wall clock rolled back 30 days inside the window: bounded wait and no setTimeout-overflow hot loop', async t => {
  const { w, clock, desk, deviceId } = await activeSplit()
  const held = w.net.hold('lock', 'request', 'desk')
  await desk.controller.lock()
  await w.clock.advance(31_000)
  clock.stepWall(-30 * DAY)
  const early = await desk.controller.signIn(PIN)
  const armed = clock.delays.length
  await w.clock.advance(1_000)
  t.diagnostic(
    `TG3 sign-in wait: ${waitOf(early)} ms; timer arms in the next second: ${clock.delays.length - armed}; ` +
      `largest delay requested: ${Math.max(...clock.delays)} ms`
  )
  const observed = {
    boundedWait: waitOf(early) > 0 && waitOf(early) <= LOST_WINDOW_MS,
    noHotLoop: clock.delays.length - armed < 20,
    saneDelays: clock.saneDelays(),
    signedIn: false,
    onlyHeldIsLive: false
  }
  // Only a bounded controller is driven further (the unbounded one would spin or wait for 30 days).
  if (observed.boundedWait && observed.noHotLoop) {
    await w.clock.advance(waitOf(early))
    observed.signedIn = (await desk.controller.signIn(PIN)).ok
    held.release()
    await settle()
    observed.onlyHeldIsLive = onlyHeldIsLive(w, desk, deviceId)
  }
  assert.deepEqual(observed, {
    boundedWait: true,
    noHotLoop: true,
    saneDelays: true,
    signedIn: true,
    onlyHeldIsLive: true
  })
  desk.controller.dispose()
})

test('TG4 restart after a forward wall step while closed: one fresh window before the PIN; the late lock is harmless', async t => {
  {
    const { w, clock, desk, deviceId } = await activeSplit()
    const held = w.net.hold('lock', 'request', 'desk')
    await desk.controller.lock()
    await w.clock.advance(31_000)
    desk.controller.dispose() // quit inside the window
    clock.stepWall(HOUR) // the clock is moved forward while the app is closed
    await w.clock.advance(1_000)
    const restarted = splitDevice(w, 'desk', clock, desk.store)
    await restarted.controller.start()
    const pins = count(w, 'pin-signin')
    const early = await restarted.controller.signIn(PIN)
    const pinLeftEarly = count(w, 'pin-signin') > pins
    held.release()
    await settle()
    const signedIn = await signInAfterWindow(w, restarted, early, 60_000)
    await w.clock.advance(1_000)
    t.diagnostic(
      `TG4 sign-in right after restart: ${JSON.stringify(early)}; live sessions afterwards: ` +
        `${w.server.liveSessions(deviceId).length}, held by the device: ${onlyHeldIsLive(w, restarted, deviceId)}`
    )
    assert.deepEqual(
      {
        pinLeftEarly,
        boundedWait: waitOf(early) > 0 && waitOf(early) <= 60_000,
        signedIn,
        onlyHeldIsLive: onlyHeldIsLive(w, restarted, deviceId),
        saneDelays: clock.saneDelays()
      },
      { pinLeftEarly: false, boundedWait: true, signedIn: true, onlyHeldIsLive: true, saneDelays: true }
    )
    assertNoLeaks(w, [desk, restarted], [PIN])
    restarted.controller.dispose()
  }
  {
    // The price of not trusting the wall clock across restarts: quitting after the window but before anything
    // checked it is indistinguishable from the case above, so it costs one window (never more).
    const { w, clock, desk } = await activeSplit()
    const held = w.net.hold('lock', 'request', 'desk')
    await desk.controller.lock()
    await w.clock.advance(61_000)
    desk.controller.dispose()
    const restarted = splitDevice(w, 'desk', clock, desk.store)
    await restarted.controller.start()
    const early = await restarted.controller.signIn(PIN)
    assert.ok(waitOf(early) > 0 && waitOf(early) <= 60_000, 'one bounded window')
    assert.equal(await signInAfterWindow(w, restarted, early, 60_000), true)
    held.release()
    await settle()
    restarted.controller.dispose()
  }
})

test('TG5 counterexamples: nothing owed never waits; a window already over is not repeated after restart', async () => {
  {
    const { w, clock, desk } = await activeSplit()
    await desk.controller.signOut()
    await w.clock.advance(1_000)
    clock.stepWall(-HOUR)
    assert.deepEqual(await desk.controller.signIn(PIN), { ok: true }, 'acknowledged sign-out, clock back')
    clock.stepWall(2 * HOUR)
    await desk.controller.signOut()
    await w.clock.advance(1_000)
    assert.deepEqual(await desk.controller.signIn(PIN), { ok: true }, 'acknowledged sign-out, clock ahead')
    desk.controller.dispose()
  }
  {
    const { w, clock, desk } = await activeSplit()
    const held = w.net.hold('lock', 'request', 'desk')
    await desk.controller.lock()
    await w.clock.advance(31_000)
    // Composition: the window (60 s from the loss at 30 s) ends at 90 s, where the background retry checks it,
    // records it as over and sends a fresh lock; the server answers 503 (a determinate failure, so no new
    // window). An offline retry never gets a nonce, so it owes no window either: see TG5b.
    w.server.forceNext('lock', 503, { code: 503, message: 'unavailable' })
    await w.clock.advance(60_000)
    assert.equal(desk.store.record?.retirement?.quietUntil, 0, 'the window is recorded as over')
    desk.controller.dispose()
    const restarted = splitDevice(w, 'desk', clock, desk.store)
    await restarted.controller.start()
    assert.deepEqual(await restarted.controller.signIn(PIN), { ok: true }, 'no second window after restart')
    held.release()
    await settle()
    assert.equal(restarted.phase(), 'active')
    restarted.controller.dispose()
  }
})

test('TG6 macOS-style sleep (monotonic clock stopped): the stale policy is gated within 5 s of wake; no PIN to recover', async t => {
  const { w, clock, desk } = await activeSplit()
  await w.clock.advance(10_000)
  w.net.offline.add('desk') // the network is still reconnecting after wake
  clock.sleep(HOUR, false)
  await w.clock.advance(5_000)
  const gatedSoonAfterWake = desk.phase() !== 'active' && !desk.engine.isOpen
  t.diagnostic(
    `TG6 5 s after a 1 h sleep: phase ${desk.phase()}, engine ${desk.engine.isOpen ? 'open' : 'gated'}`
  )
  w.net.offline.delete('desk')
  await w.clock.advance(60_000)
  assert.deepEqual(
    {
      gatedSoonAfterWake,
      recovered: desk.phase() === 'active' && desk.engine.isOpen,
      pinSignIns: count(w, 'pin-signin'),
      saneDelays: clock.saneDelays()
    },
    { gatedSoonAfterWake: true, recovered: true, pinSignIns: 1, saneDelays: true }
  )
  desk.controller.dispose()
})

test('TG7 suspend()/resume() hooks: gated before sleep, a pre-sleep answer proves nothing, re-validated on wake', async () => {
  const { w, clock, desk } = await activeSplit()
  const held = w.net.hold('heartbeat', 'response', 'desk')
  await w.clock.advance(60_000) // a heartbeat is in flight when the lid closes
  desk.controller.suspend() // main process: powerMonitor 'suspend'
  const gatedBeforeSleep = !desk.engine.isOpen && desk.phase() === 'offline'
  clock.sleep(HOUR, false)
  held.release() // its answer arrives after wake: sent before suspend, it proves nothing now
  await settle()
  const staleAnswerIgnored = !desk.engine.isOpen && desk.phase() === 'offline'
  desk.controller.resume() // main process: powerMonitor 'resume'
  await settle()
  assert.deepEqual(
    {
      gatedBeforeSleep,
      staleAnswerIgnored,
      revalidatedAtOnce: desk.phase() === 'active' && desk.engine.isOpen,
      pinSignIns: count(w, 'pin-signin')
    },
    { gatedBeforeSleep: true, staleAnswerIgnored: true, revalidatedAtOnce: true, pinSignIns: 1 }
  )
  desk.controller.dispose()
})

test('TG8 counterexamples: a counted (Windows-style) sleep and a short sleep cause no lockout and need no PIN', async () => {
  {
    const { w, clock, desk } = await activeSplit()
    await w.clock.advance(10_000)
    clock.sleep(HOUR, true)
    await w.clock.advance(1)
    assert.equal(desk.phase(), 'active', 'overdue timers re-validated the session on wake')
    assert.equal(desk.engine.isOpen, true)
    assert.equal(count(w, 'pin-signin'), 1)
    desk.controller.dispose()
  }
  {
    const { w, clock, desk } = await activeSplit()
    await w.clock.advance(10_000)
    const calls = desk.engine.calls.length
    clock.sleep(60_000, false) // 70 s after the last contact on wake: still inside 180 s
    await w.clock.advance(10_000)
    assert.equal(desk.phase(), 'active')
    assert.ok(
      desk.engine.calls.slice(calls).every(call => call.kind !== 'gate'),
      'no false gate inside 180 s'
    )
    desk.controller.dispose()
  }
})

test('TG9 late timers (background throttling): stale authority is refused at the next entry point; lock gates at once', async t => {
  {
    const { w, clock, desk } = await activeSplit()
    clock.lateMs = 10 * 60_000 // from now on every timer fires ten minutes late
    await w.clock.advance(60_000) // the heartbeat armed earlier fires on time; what it re-arms is late
    await w.clock.advance(181_000) // 181 s after that last successful contact; no timer fired since
    const grant = await desk.controller.gateway('chat', { body: chat })
    if (grant.ok) await drain(grant)
    const quota = await desk.controller.readDevice('quota')
    t.diagnostic(
      `TG9 181 s after the last policy contact: metered grant ${grant.ok ? 'issued' : 'refused'}, ` +
        `quota read ${quota.ok ? 'served' : 'refused'}, phase ${desk.phase()}`
    )
    assert.deepEqual(
      { grant: grant.ok, quota: quota.ok, phase: desk.phase(), engineOpen: desk.engine.isOpen },
      { grant: false, quota: false, phase: 'offline', engineOpen: false }
    )
    desk.controller.dispose()
  }
  {
    const { clock, desk } = await activeSplit()
    clock.lateMs = 10 * 60_000
    const locking = desk.controller.lock()
    assert.equal(desk.engine.isOpen, false, 'gated synchronously, no timer needed')
    assert.deepEqual(await locking, { ok: true })
    desk.controller.dispose()
  }
})

test('TG10 a monotonic clock stepping backwards voids presence and cannot stretch a quiet window', async t => {
  {
    const { w, clock, desk } = await activeSplit()
    w.net.offline.add('desk')
    clock.stepMono(-HOUR)
    await w.clock.advance(181_000)
    const gated = desk.phase() !== 'active' && !desk.engine.isOpen
    t.diagnostic(`TG10 181 s offline after a 1 h backward monotonic step: phase ${desk.phase()}`)
    w.net.offline.delete('desk')
    await w.clock.advance(60_000)
    assert.deepEqual({ gated, recovered: desk.phase() === 'active' }, { gated: true, recovered: true })
    desk.controller.dispose()
  }
  {
    const { w, clock, desk } = await activeSplit()
    const held = w.net.hold('lock', 'request', 'desk')
    await desk.controller.lock()
    await w.clock.advance(31_000)
    clock.stepMono(-HOUR)
    const early = await desk.controller.signIn(PIN)
    const signedIn = await signInAfterWindow(w, desk, early, LOST_WINDOW_MS)
    held.release()
    await settle()
    assert.deepEqual({ waited: waitOf(early) > 0, signedIn }, { waited: true, signedIn: true })
    desk.controller.dispose()
  }
})

test('TG11 an unavailable clock: lock gates and persists, no exception escapes, no PIN until a full window after recovery', async t => {
  const { w, clock, desk } = await activeSplit()
  w.net.drop('lock', 'request', 'desk') // the lock is lost: a quiet window is owed
  clock.failMono = 'throw'
  clock.failWall = 'throw'
  let lockError: unknown = null
  const locking = desk.controller.lock().catch(error => {
    lockError = error
  })
  const gatedSynchronously = !desk.engine.isOpen
  await locking
  let escaped: unknown = null
  try {
    await w.clock.advance(70_000)
  } catch (error) {
    escaped = error
  }
  const persisted = desk.store.record?.retirement?.kind === 'lock'
  let blockedWhileUnavailable = false
  try {
    blockedWhileUnavailable = waitOf(await desk.controller.signIn(PIN)) > 0
  } catch (error) {
    escaped ??= error
  }
  clock.failMono = null
  clock.failWall = null
  let signedIn = false
  if (escaped === null && lockError === null) {
    await w.clock.advance(125_000) // next retry finds the clock again and runs one full window from there
    signedIn = (await desk.controller.signIn(PIN)).ok
  }
  t.diagnostic(
    `TG11 lock(): ${lockError === null ? 'resolved' : `rejected (${String(lockError)})`}; retirement persisted: ` +
      `${persisted}; escaped: ${escaped === null ? 'nothing' : String(escaped)}`
  )
  assert.deepEqual(
    {
      gatedSynchronously,
      lockResolved: lockError === null,
      noException: escaped === null,
      persisted,
      blockedWhileUnavailable,
      signedIn
    },
    {
      gatedSynchronously: true,
      lockResolved: true,
      noException: true,
      persisted: true,
      blockedWhileUnavailable: true,
      signedIn: true
    }
  )
  desk.controller.dispose()
})

test('TG12 forward wall step while active: no refresh storm; presence re-validated without a PIN', async t => {
  const { w, clock, desk } = await activeSplit({ refresh: 20 })
  await w.clock.advance(30_000)
  clock.stepWall(HOUR)
  const grant = await desk.controller.gateway('chat', { body: chat })
  if (grant.ok) await drain(grant)
  await w.clock.advance(60_000)
  t.diagnostic(`TG12 refresh requests in the 60 s after the step: ${desk.used.refresh ?? 0} (budget 20)`)
  assert.deepEqual(
    {
      grant: grant.ok,
      refreshesAtMost3: (desk.used.refresh ?? 0) <= 3,
      phase: desk.phase(),
      pinSignIns: count(w, 'pin-signin'),
      saneDelays: clock.saneDelays()
    },
    { grant: true, refreshesAtMost3: true, phase: 'active', pinSignIns: 1, saneDelays: true }
  )
  desk.controller.dispose()
})

test('TG13 counterexample: a wall clock rolled back while active keeps authority, refresh on schedule, timers in range', async () => {
  const { w, clock, desk } = await activeSplit({ refresh: 20 })
  await w.clock.advance(30_000)
  clock.stepWall(-30 * DAY)
  await w.clock.advance(12 * 60_000)
  assert.deepEqual(
    {
      phase: desk.phase(),
      engineOpen: desk.engine.isOpen,
      refreshes: desk.used.refresh ?? 0,
      pinSignIns: count(w, 'pin-signin'),
      saneDelays: clock.saneDelays()
    },
    { phase: 'active', engineOpen: true, refreshes: 1, pinSignIns: 1, saneDelays: true }
  )
  desk.controller.dispose()
})

test('TG14 a nonce lifetime beyond the contract is refused by proof before signing; the PIN waits a bounded time', async t => {
  const { w, clock, desk } = await activeSplit()
  w.server.mutateNext('challenge', value => ({ ...value, expires_in: 1_000_000_000 }))
  w.net.drop('lock', 'request', 'desk')
  await desk.controller.lock()
  await settle()
  // Composition: proof refuses expires_in > 60 s as a protocol error, so nothing is signed with that nonce
  // (the original lifecycle signed and sent the lock and capped the window instead).
  const locksWithLongNonce = count(w, 'lock')
  const early = await desk.controller.signIn(PIN)
  t.diagnostic(
    `TG14 locks sent with the expires_in=1e9 s nonce: ${locksWithLongNonce}; sign-in wait after the retried ` +
      `(lost) lock: ${waitOf(early)} ms`
  )
  const observed = {
    locksWithLongNonce,
    waited: waitOf(early) > 0,
    bounded: waitOf(early) <= 5 * 60_000,
    saneDelays: clock.saneDelays(),
    signedIn: false
  }
  if (observed.waited && observed.bounded) {
    await w.clock.advance(waitOf(early) + 1)
    observed.signedIn = (await desk.controller.signIn(PIN)).ok
  }
  assert.deepEqual(observed, {
    locksWithLongNonce: 0,
    waited: true,
    bounded: true,
    saneDelays: true,
    signedIn: true
  })
  desk.controller.dispose()
})

test('TG15 a timer facility that cannot arm the cutoff grants no authority; resume() recovers', async t => {
  const { w, clock, desk } = await activeSplit()
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const opens = desk.engine.calls.filter(call => call.kind === 'open').length
  // Only the presence cutoff / watchdog arm fails; request timeouts (30 s) and heartbeats (60 s) still work.
  clock.failTimer = ms => ms <= 180_000 && ms !== 30_000 && ms !== 60_000
  let escaped: unknown = null
  const result = await desk.controller.signIn(PIN).catch(error => {
    escaped = error
    return null
  })
  const observed = {
    signInSettled: escaped === null && result?.ok === true,
    neverOpened: desk.engine.calls.filter(call => call.kind === 'open').length === opens,
    gated: !desk.engine.isOpen && desk.phase() !== 'active',
    recovered: false
  }
  t.diagnostic(
    `TG15 sign-in: ${escaped === null ? JSON.stringify(result) : `threw (${String(escaped)})`}; ` +
      `engine ${desk.engine.isOpen ? 'OPEN without a cutoff timer' : 'gated'}`
  )
  clock.failTimer = null
  if (observed.signInSettled) {
    desk.controller.resume()
    await settle()
    observed.recovered = desk.phase() === 'active'
  }
  assert.deepEqual(observed, { signInSettled: true, neverOpened: true, gated: true, recovered: true })
  desk.controller.dispose()
})

test('TG5b composition (C19 closed): a retry whose challenge is lost offline owes no new window; after restart the PIN goes once the lock is acknowledged', async () => {
  const { w, clock, desk, deviceId } = await activeSplit()
  const held = w.net.hold('lock', 'request', 'desk')
  await desk.controller.lock()
  await w.clock.advance(31_000)
  w.net.offline.add('desk')
  // The 90 s retry never obtains a nonce offline: proof never dispatched it, so the debt stays without a window.
  await w.clock.advance(60_000)
  const stored = desk.store.record?.retirement
  desk.controller.dispose()
  w.net.offline.delete('desk')
  const restarted = splitDevice(w, 'desk', clock, desk.store)
  await restarted.controller.start()
  const early = await restarted.controller.signIn(PIN)
  held.release() // the first lock lands only now, its nonce dead since 60 s: refused, harmless
  await settle()
  await w.clock.advance(1_000)
  const ops = w.net.ops('desk')
  assert.deepEqual(
    {
      owedKind: stored?.kind,
      noNewWindow: stored?.quietUntil === 0,
      signedIn: early.ok,
      lockAckedFirst: ops.lastIndexOf('lock') < ops.lastIndexOf('pin-signin'),
      onlyHeldIsLive: onlyHeldIsLive(w, restarted, deviceId),
      phase: restarted.phase(),
      saneDelays: clock.saneDelays()
    },
    {
      owedKind: 'lock',
      noNewWindow: true,
      signedIn: true,
      lockAckedFirst: true,
      onlyHeldIsLive: true,
      phase: 'active',
      saneDelays: true
    }
  )
  assertNoLeaks(w, [desk, restarted], [PIN])
  restarted.controller.dispose()
})
