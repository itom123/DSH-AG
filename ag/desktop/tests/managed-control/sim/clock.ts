// Deterministic clock for simulations. Wall and monotonic time advance together unless `jumpWall` moves the
// wall clock alone. Timers fire in time order; pending promise chains settle between firings.

import type { Clock } from '../../../src/main/managed/controller.ts'

type Timer = { at: number; seq: number; run: () => void; live: boolean }

export async function settle(turns = 40): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise<void>(resolve => setImmediate(resolve))
}

export class FakeClock implements Clock {
  wall: number
  mono = 0
  #seq = 0
  #timers: Timer[] = []

  constructor(wall = Date.UTC(2026, 11, 14, 9, 0, 0)) {
    this.wall = wall
  }

  now(): number {
    return this.wall
  }

  monotonic(): number {
    return this.mono
  }

  setTimer(ms: number, run: () => void): () => void {
    const timer: Timer = { at: this.mono + Math.max(0, ms), seq: this.#seq++, run, live: true }
    this.#timers.push(timer)
    return () => {
      timer.live = false
    }
  }

  /** Moves time forward, firing every due timer in order and settling async work after each. */
  async advance(ms: number): Promise<void> {
    const target = this.mono + ms
    await settle()
    for (;;) {
      this.#timers = this.#timers.filter(timer => timer.live)
      let next: Timer | undefined
      for (const timer of this.#timers) {
        if (timer.at > target) continue
        if (!next || timer.at < next.at || (timer.at === next.at && timer.seq < next.seq)) next = timer
      }
      if (!next) break
      next.live = false
      this.wall += next.at - this.mono
      this.mono = next.at
      next.run()
      await settle()
    }
    this.wall += target - this.mono
    this.mono = target
    await settle()
  }

  /** Wall clock jump (user changed the time); monotonic time is unaffected. */
  jumpWall(ms: number): void {
    this.wall += ms
  }

  liveTimers(): number {
    return this.#timers.filter(timer => timer.live).length
  }
}
