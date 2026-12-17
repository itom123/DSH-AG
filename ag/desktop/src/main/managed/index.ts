// Managed Harness v1 composed employee client with the time guard: public surface (desktop MAIN PROCESS only).
//
// Two kinds of exports, kept apart on purpose:
//   * main-only: the client factory, the lifecycle (signing via proof, gateway grants with live Response
//     bodies, protected storage, power hooks). None of it may be handed to a renderer, DSH or plugin.
//   * renderer-safe DTOs: ./status.ts (types only) plus the plain views quota computes (quotaView,
//     catalogueView, issueView). They carry no credential, PIN, nonce, key or server text.

export { admitOrigin, createManagedClient, wallHint } from './client.ts'
export type { ManagedClient, ManagedClientOptions } from './client.ts'
export { ManagedLifecycle } from './controller.ts'
export type {
  Clock,
  DeviceRead,
  EngineGate,
  GatewayFailure,
  GatewayGrant,
  GatewayRequest,
  Installation,
  LifecycleOptions,
  PairingInput,
  ProtectedStore
} from './controller.ts'
export { attachPowerEvents } from './power.ts'
export type { PowerEvent, PowerSource } from './power.ts'
export { fileProtectedStore } from './protected-store.ts'
export type { CryptoStore } from './protected-store.ts'
export { readCatalogue, readQuota } from './reads.ts'
export type { ReadResult } from './reads.ts'
export type {
  Failure,
  GateReason,
  ManagedEvent,
  ManagedStatus,
  OperationName,
  Outcome,
  Phase,
  RequestOutcome,
  Revocation,
  SessionBinding,
  SessionView
} from './status.ts'
export { ManagedWire } from './wire-port.ts'
export {
  catalogueView,
  checkModelRequest,
  formatUsd,
  imageRequestBody,
  issueView,
  managedIssue,
  modelChoices,
  newerQuota,
  quotaView,
  refusalText
} from './deps.ts'
export type {
  CatalogueView,
  GatewayOperation,
  ImageRequest,
  Locale,
  ManagedBinding,
  ManagedCatalogue,
  ManagedIssue,
  ManagedQuota,
  ModelChoices,
  ModelDecision,
  ModelRequest,
  Parsed,
  QuotaView,
  Rejected,
  SafeCode
} from './deps.ts'
