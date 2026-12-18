// Public surface of the Managed Harness v1 employee transport (main process only).
export {
  InstallationKey,
  ManagedError,
  ManagedSecret,
  ManagedTransport,
  bodyDigest,
  deviceIdFor,
  errorFromResponse,
  imageRequestBody,
  proofMessage
} from './client.ts'
export type {
  DevicePolicy,
  EmployeeSession,
  Enrollment,
  ErrorReason,
  GatewayInit,
  GroupCatalogue,
  ManagedCapabilities,
  PairStartInput,
  PairStatus,
  PairTicket,
  PollTicket,
  QuotaPayload,
  SecretBinding,
  TransportOptions
} from './client.ts'
export {
  BASE_PATH,
  CAPABILITIES_PATH,
  CLIENT_PROTOCOL,
  DEVICE_ROUTES,
  GATEWAY_ROUTES,
  MANAGED_ERROR_CODES,
  PROOF_DOMAIN,
  isSignedRoute
} from './wire.ts'
export type {
  DeviceOperation,
  GatewayOperation,
  ImageQuality,
  ImageRequest,
  ImageSize,
  ManagedCode,
  RequestState,
  SecretKind
} from './wire.ts'
