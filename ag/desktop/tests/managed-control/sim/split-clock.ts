// Split clocks for the composed time-guard simulations. DeviceClock below is copied verbatim from
// ../../../time-guard/test/split-clock.ts (lines 14..104 of sha256 a01fc790...): the shared FakeClock is true
// time (the synthetic server reads it and every timer is queued on it); each device gets its own Clock view with
// a wall-clock offset (user or NTP steps), a monotonic clock that can stop during sleep or step backwards, late
// timers, Node's setTimeout overflow rule and injectable failures. splitDevice() builds the COMPOSED client
// (real ManagedWire/proof) on that clock instead of the lifecycle's original controller. Mocked, never real:
// no OS sleep, no system clock change.

import type { Clock } from '../../../src/main/managed/controller.ts'
import type { FakeClock } from './clock.ts'
import { MemoryStore, composedDevice } from './composed-rig.ts'
import type { ComposedRig, World } from './composed-rig.ts'

/** Node and Electron run a setTimeout delay above this (or NaN) after 1 ms instead. */
export const NODE_TIMER_MAX = 2_147_483_647

type Failure = 'throw' | 'nan' | null
type Pending = { due: number; run: () => void; live: boolean; cancel: () => void }

export class DeviceClock implements Clock {
  readonly world: FakeClock
  /** Device wall clock = true wall clock + wallOffset (user or NTP steps). */
  wallOffset = 0
  /** Device monotonic clock = true monotonic + monoOffset (negative after uncounted sleep or a step back). */
  monoOffset = 0
  /** Extra lateness for every timer armed from now on (background throttling, App Nap, a busy loop). */
  lateMs = 0
  failWall: Failure = null
  failMono: Failure = null
  /** When set, setTimer throws for the delays it matches (a timer facility that cannot arm). */
  failTimer: ((ms: number) => boolean) | null = null
  /** Every delay the controller asked for: overflow / NaN checks and hot-loop counting. */
  readonly delays: number[] = []
  readonly #pending = new Set<Pending>()

  constructor(world: FakeClock) {
    this.world = world
  }

  now(): number {
    if (this.failWall === 'throw') throw new Error('wall clock unavailable')
    return this.failWall === 'nan' ? NaN : this.world.wall + this.wallOffset
  }

  monotonic(): number {
    if (this.failMono === 'throw') throw new Error('monotonic clock unavailable')
    return this.failMono === 'nan' ? NaN : this.world.mono + this.monoOffset
  }

  setTimer(ms: number, run: () => void): () => void {
    this.delays.push(ms)
    if (this.failTimer?.(ms)) throw new Error('timer unavailable')
    // Node: a delay that is NaN or does not fit a signed 32-bit integer fires after 1 ms.
    const delay = Number.isNaN(ms) || ms > NODE_TIMER_MAX ? 1 : Math.max(0, ms)
    const entry: Pending = { due: this.world.mono + delay + this.lateMs, run, live: true, cancel: () => {} }
    this.#arm(entry)
    return () => {
      entry.live = false
      entry.cancel()
      this.#pending.delete(entry)
    }
  }

  #arm(entry: Pending): void {
    this.#pending.add(entry)
    entry.cancel = this.world.setTimer(entry.due - this.world.mono, () => {
      this.#pending.delete(entry)
      if (entry.live) entry.run()
    })
  }

  /** User or NTP step of this device's wall clock only; the server keeps true time. */
  stepWall(ms: number): void {
    this.wallOffset += ms
  }

  /** A monotonic clock defect (e.g. a step backwards). Timers are unaffected. */
  stepMono(ms: number): void {
    this.monoOffset += ms
  }

  /**
   * System sleep: nothing on the device runs while true time (server, wall clock) moves on by `ms`.
   * `monoCounts` says whether the platform monotonic clock counts the suspension (Windows QPC: expected to;
   * macOS mach_absolute_time and Linux CLOCK_MONOTONIC: no, and their timers are postponed with it).
   */
  sleep(ms: number, monoCounts: boolean): void {
    this.world.wall += ms
    this.world.mono += ms
    if (monoCounts) return
    this.monoOffset -= ms
    for (const entry of [...this.#pending]) {
      entry.cancel()
      entry.due += ms
      this.#arm(entry)
    }
  }

  /** Every requested delay was finite and fits Node's timer range. */
  saneDelays(): boolean {
    return this.delays.every(ms => Number.isFinite(ms) && ms <= NODE_TIMER_MAX)
  }
}

export type SplitRig = ComposedRig & { clock: DeviceClock }

/** Composed device with its own clock and an optional per-operation request budget. */
export function splitDevice(
  w: World,
  name: string,
  clock: DeviceClock,
  store = new MemoryStore(),
  budget: Record<string, number> = {}
): SplitRig {
  return { ...composedDevice(w, name, { store, clock, budget }), clock }
}
