// Durable receipt integration without an unprotected local JSON fallback.
// The native store must seal/authenticate each record and atomically anchor
// its sequence with the same protected update journal before acknowledging.
import { requireThat } from './protocol.mjs'
import { publicView } from './status.mjs'
export function protectedReceipts(store, route) {
  requireThat(
    store?.protected === true && store.rollbackResistant === true && store.recovered === true,
    'checkpoint'
  )
  return {
    async writeReceipt(view) {
      const attempt = await store.activeAttempt(route)
      requireThat(attempt?.route === route && typeof attempt.leaseId === 'string', 'checkpoint')
      requireThat((await store.commitReceipt(route, attempt, publicView(view))) === true, 'checkpoint')
    },
    async readReceipt() {
      const receipt = await store.readReceipt(route)
      if (!receipt) return undefined
      requireThat(
        receipt.route === route && (await store.authenticateReceipt(receipt)) === true,
        'checkpoint'
      )
      // Current installation, pending journal and rollback evidence are checked
      // anew. A valid old receipt is never a substitute for current observation.
      const verified = await store.reconcileReceipt(receipt)
      requireThat(
        verified && ['updated', 'stopped', 'cancelled', 'recovery-required'].includes(verified.phase),
        'checkpoint'
      )
      return publicView(verified)
    }
  }
}
