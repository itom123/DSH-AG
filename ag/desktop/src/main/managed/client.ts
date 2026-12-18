// Managed Harness v1 composition: one managed client = proof wire + lifecycle controller.
//
// Origin policy (stricter than proof alone): production is an exact https origin. Plain http is
// admitted ONLY when the caller passes `testLoopback: true` (test injection) AND the host is the
// loopback IP literal 127.0.0.1 or [::1]. proof's own origin check still runs underneath, unchanged.
//
// Clocks: the lifecycle decides every elapsed time on its monotonic clock. proof only needs the wall
// clock for its local expiry hints, so it gets wallHint(): the same Clock.now, but never throwing and
// always finite (the last good reading while the clock is unavailable). A broken wall clock therefore
// cannot turn a dispatched answer into a local exception, nor capability negotiation into "unavailable".

import { ManagedLifecycle, type Clock, type LifecycleOptions } from './controller.ts'
import { ManagedWire } from './wire-port.ts'

export type ManagedClientOptions = Omit<LifecycleOptions, 'wire'> & {
  /** Exact origin, e.g. "https://api.example": no path, query, credentials or trailing slash. */
  origin: string
  /** proof's per-call deadline (control calls and gateway challenges). Default 15000. */
  transportTimeoutMs?: number | undefined
  /** TEST INJECTION ONLY: admit http://127.0.0.1:<port> or http://[::1]:<port>. Never set in production. */
  testLoopback?: boolean | undefined
}

export type ManagedClient = { readonly lifecycle: ManagedLifecycle; readonly wire: ManagedWire }

/** Returns the exact origin or throws (no partial client is built). The error carries no input. */
export function admitOrigin(origin: unknown, testLoopback = false): string {
  if (typeof origin !== 'string') throw new Error('managed origin refused')
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new Error('managed origin refused')
  }
  const exact = url.origin === origin && url.username === '' && url.password === ''
  const https = url.protocol === 'https:'
  const loopback =
    testLoopback === true &&
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  if (!exact || !(https || loopback)) throw new Error('managed origin refused')
  return origin
}

/** proof's wall clock: Clock.now as a hint that never throws and stays finite (last good reading, else 0). */
export function wallHint(clock: Pick<Clock, 'now'>): () => number {
  let last = 0
  return () => {
    try {
      const value: unknown = clock.now()
      if (typeof value === 'number' && Number.isFinite(value)) {
        last = value
        return value
      }
    } catch {
      // unavailable: fall back to the last good reading
    }
    return last
  }
}

export function createManagedClient(options: ManagedClientOptions): ManagedClient {
  const { origin, transportTimeoutMs, testLoopback, ...lifecycle } = options
  const wire = new ManagedWire({
    origin: admitOrigin(origin, testLoopback === true),
    now: wallHint(lifecycle.clock),
    timeoutMs: transportTimeoutMs
  })
  return Object.freeze({ lifecycle: new ManagedLifecycle({ ...lifecycle, wire }), wire })
}
