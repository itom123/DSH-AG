// Managed Harness v1: renderer-safe status, event and outcome DTOs (types only, no runtime code).
//
// These are the only managed shapes that may cross IPC to a renderer, DSH or plugin: plain data with no
// credential, PIN, invitation, poll secret, nonce, key, proof header, Response, AbortSignal or server text.
// Main-only material lives elsewhere and is never referenced from here: installation keys and signing
// (./keys.ts, proof via ./wire-port.ts), gateway grants (GatewayGrant in ./controller.ts), the protected
// record (./protected-store.ts) and raw device JSON (DeviceRead). A test keeps this module type-only.

import type { DeviceOperation, SafeCode } from './deps.ts'

export type Phase =
  | 'starting'
  | 'unavailable'
  | 'unpaired'
  | 'pairing'
  | 'pin_setup'
  | 'signed_out'
  | 'locked'
  | 'reset_pending'
  | 'reset_approved'
  | 'offline'
  | 'paused'
  | 'active'
  | 'revoked'
  | 'reauthorize_required'
  | 'disconnect_pending'
export type GateReason = Exclude<Phase, 'active'>

/** What the engine may know about an open session. No credentials. */
export type SessionView = {
  employeeId: string
  employeeName: string
  deviceId: string
  alias: string
  groupId: number
  groupName: string
  images: boolean
}

export type Revocation = 'none' | 'pending' | 'confirmed' | 'unconfirmed'
export type ManagedStatus = {
  phase: Phase
  employee: { id: string; name: string } | null
  device: { id: string; alias: string } | null
  group: { id: number; name: string } | null
  pinSet: boolean
  pinLocked: boolean
  /** Employee's explicit image permission from the latest authoritative policy; false unless active. */
  images: boolean
  /** Visible pairing / PIN-reset request. The poll secret is never exposed. */
  request: {
    kind: 'pairing' | 'pin_reset'
    matchingCode: string
    expiresAt: string
    approved: boolean
  } | null
  /**
   * Server retirement still owed. `signInAfter` is a display estimate on the wall clock (now + the remaining
   * monotonic quiet window); null when nothing is owed or the clock cannot tell. It is never a deadline:
   * the controller decides on its monotonic clock.
   */
  retirement: { kind: 'lock' | 'signout' | 'disconnect'; signInAfter: number | null } | null
  /** Disconnect acknowledgement: never "confirmed" merely because local data was cleared. */
  revocation: Revocation
  lastError: SafeCode | null
}

export type OperationName = DeviceOperation | 'capabilities'
export type ManagedEvent =
  | { type: 'phase'; phase: Phase; previous: Phase }
  | { type: 'operation'; operation: OperationName; outcome: 'ok' | 'lost' | SafeCode }
  | { type: 'storage'; outcome: 'ok' | 'failed' | 'invalid' }

export type Failure = { ok: false; code: SafeCode; retryAfterMs?: number }
export type Outcome = { ok: true } | Failure
export type RequestOutcome = { ok: true; matchingCode: string; expiresAt: string } | Failure
/** The session a device read was issued for: quota's binding (epoch = the controller's authority generation). */
export type SessionBinding = { employeeId: string; groupId: number; deviceId: string; epoch: number }
