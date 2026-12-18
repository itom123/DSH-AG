// Native store owns OS ACLs, encryption/authentication, durable atomic CAS,
// monotonic rollback anchor and pending-claim recovery. No JSON-file fallback.
import { requireThat } from './protocol.mjs'
export function protectedJournal(store, route) {
  requireThat(
    store?.protected === true && store.rollbackResistant === true && store.recovered === true,
    'checkpoint'
  )
  let current, pending
  return {
    read(lane) {
      requireThat(lane === route, 'checkpoint')
      const next = store.read(route)
      requireThat(next && typeof next.then !== 'function', 'checkpoint')
      // Keep the engine's successful-CAS identity, but refresh concurrent changes.
      if (JSON.stringify(next) !== JSON.stringify(current)) current = structuredClone(next)
      return current
    },
    compareExchange(old, next) {
      requireThat(old === current && next.route === route, 'checkpoint')
      if (store.compareExchange(route, old, next) !== true) return false
      current = next
      return true
    },
    claim(record, handoff) {
      if (record !== current || pending || store.claim(route, record, handoff) !== true) return false
      pending = handoff
      return true
    },
    finish(handoff, outcome) {
      if (handoff !== pending || store.finish(route, handoff, outcome) !== true) return false
      pending = undefined
      return true
    }
  }
}
