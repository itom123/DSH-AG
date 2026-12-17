import { Problem, issue, type Issue } from '../shared.ts'
import { grantOf, type Session } from './client.ts'
import type { Installation } from './installation.ts'

// Fresh image consent for a signed-in personal installation. The policy:
// - ask AG for its capabilities first and never open a narrower flow;
// - accept only a new grant for the same account, mode and installation;
// - keep the current grant usable until the replacement is verified,
//   stored and adopted, and never treat a failed renewal as sign-out;
// - revoke the replaced grant only after nothing can still use one of its
//   access tokens, so a late 401 cannot be mistaken for the new grant ending.

// Mutable for tests only.
export const renewalTiming = {
  // Between activity checks while an old grant waits for revocation.
  poll: 1500,
  // Consecutive quiet checks before revoking.
  quiet: 2,
  // Before retrying a revocation AG did not confirm.
  retry: 30000,
  // Checks before leaving the rest to the next start or sign-out.
  attempts: 600,
  // How long a confirmed replacement may wait for an image in progress.
  settle: 300000
}

export function checkReplacement(current: Session, next: Session, device: Installation) {
  if (next.owner !== current.owner) throw new Problem('accountMismatch')
  if (
    !!next.managed !== !!current.managed ||
    grantOf(next.refresh) === grantOf(current.refresh) ||
    (current.deviceId !== undefined && next.deviceId !== current.deviceId) ||
    (next.deviceId !== undefined && next.deviceId !== device.id)
  )
    throw new Problem('renewFailed')
}

// Every result other than success keeps the current grant. An expired or
// rejected replacement must never be handled like the active grant expiring.
const kept: Issue[] = [
  'accountMismatch',
  'busy',
  'storage',
  'cancelUnconfirmed',
  'deliveryApproval',
  'deliveryAssignmentChanged',
  'deviceLimit',
  'rate'
]
export function renewalIssue(e: unknown): Issue {
  const code = issue(e, 'renewFailed')
  if (code === 'pending' || code === 'imagesUnsupported') return 'imagesUnsupported'
  if (code === 'denied' || code === 'cancelled' || code === 'renewCancelled') return 'renewCancelled'
  return kept.includes(code) ? code : 'renewFailed'
}

// A queued token is never revoked while it belongs to the active grant.
export function retirable(token: string, active?: Session) {
  return !active || grantOf(token) !== grantOf(active.refresh)
}
