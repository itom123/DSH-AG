// Managed Harness v1: main-process power hooks for the lifecycle's time guard.
//
// macOS and Linux monotonic clocks stop during system sleep, so a policy contact from before the sleep
// could otherwise look fresh after wake. suspend() gates the engine before sleep (session and credentials
// kept, no PIN needed); resume() voids every pre-sleep contact and heartbeats at once. Electron's
// powerMonitor fits PowerSource; tests pass an EventEmitter. Without these hooks the lifecycle still gates
// within WATCH_MS (5 s) of wake by its wall/monotonic watchdog; with them the gap is zero.

import type { ManagedLifecycle } from './controller.ts'

export type PowerEvent = 'suspend' | 'resume'
/** Structural subset of Electron's powerMonitor (an EventEmitter). */
export type PowerSource = {
  on(event: PowerEvent, listener: () => void): unknown
  removeListener(event: PowerEvent, listener: () => void): unknown
}

/** Subscribes suspend()/resume(); returns an idempotent detach (call it before lifecycle.dispose()). */
export function attachPowerEvents(
  lifecycle: Pick<ManagedLifecycle, 'suspend' | 'resume'>,
  power: PowerSource
): () => void {
  const suspend = () => lifecycle.suspend()
  const resume = () => lifecycle.resume()
  power.on('suspend', suspend)
  power.on('resume', resume)
  let attached = true
  return () => {
    if (!attached) return
    attached = false
    power.removeListener('suspend', suspend)
    power.removeListener('resume', resume)
  }
}
