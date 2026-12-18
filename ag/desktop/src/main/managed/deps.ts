// Shared imports for the managed lifecycle and main-process wire adapter.

export {
  GATEWAY_ROUTES as WIRE_GATEWAY_ROUTES,
  InstallationKey,
  ManagedError,
  ManagedSecret,
  ManagedTransport,
  imageRequestBody
} from './proof/index.ts'
export type {
  EmployeeSession,
  Enrollment,
  GatewayOperation,
  ImageRequest,
  ManagedCapabilities,
  PairTicket,
  PollTicket
} from './proof/index.ts'

export {
  DEVICE_ROUTES,
  HEARTBEAT_MS,
  NONCE_TTL_MS,
  POLL_MIN_MS,
  PRESENCE_CUTOFF_MS,
  PROTOCOL,
  hasForbiddenField,
  isDeviceId,
  isGroupId,
  isPin,
  isPlainObject,
  isPublicKey,
  isToken,
  isUuid,
  readCapabilities,
  readEnrollment,
  readFailure,
  readLabel,
  readOk,
  readPolicy,
  readRequestStatus,
  readSession,
  readTicket
} from './contract.ts'
export type {
  DeviceOperation,
  HttpMethod,
  Policy,
  SafeCode,
  SessionGrant,
  Ticket
} from './contract.ts'

export {
  catalogueView,
  checkModelRequest,
  formatUsd,
  issueView,
  managedIssue,
  modelChoices,
  newerQuota,
  parseCatalogue,
  parseQuota,
  quotaView,
  refusalText
} from './quota/index.ts'
export type {
  CatalogueView,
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
  Rejected
} from './quota/index.ts'
