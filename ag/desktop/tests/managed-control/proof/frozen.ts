// Independent restatement of the frozen Managed Harness v1 contract, copied by
// hand from C's docs/fork files. Deliberately NOT imported from src/: the
// client is probed against these values, never against its own tables.
// drift.test.ts compares them with the real files when HARNESS_MANAGED_DOCS
// points at that docs/fork directory. Everything here is public and synthetic.

export const WIRE_FILE = 'HARNESS-MANAGED-V1-WIRE.md'
// Verified against the LF blobs in 92af09c1f and 302b82cca.
export const WIRE_SHA256 = '3e27a6aef566f2f26dcf6b649bc8683623955adcecc660b6794e0a4af59066e1'
export const FIXTURE_FILE = 'HARNESS-MANAGED-V1.fixture.json'
export const FIXTURE_SHA256 = 'af8babf23b11e42cd4659a015dac6b6dbab332ad2bca00cf0cfbb4c25ff73357'

export const B = '/api/v1/harness/managed/v1'

/** fixture.proof_vectors[0]: synthetic public vector; its private key is not published. */
export const VECTOR = {
  synthetic: true,
  method: 'POST',
  path: '/api/v1/harness/managed/v1/device/heartbeat',
  nonce: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  body: '{}',
  public_key: '0EqyMnQrtKs6E2i9RhXk5tAiSrcaAWuvhSCjMsl3hzc',
  device_id: '10ba682c8ad13513971e8b56881aab8b',
  message:
    'AG Harness managed v1\nPOST\n/api/v1/harness/managed/v1/device/heartbeat\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
  signature: 'eN_XgGGtjZl_zmTMFXbWqEUEX9P0EqJJkFfb0wQHlXvNVtz-2BkccF_3vH2aYIfv021tXMWm-aNQw8pyKZbMCg'
} as const

export const SHA256_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
export const SHA256_BRACES = '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a'

export type Auth = 'none' | 'proof' | 'hgd1' | 'hga1'
/** WIRE.md device table: method, path after B/device, authorization, accepted JSON key sets (null = empty GET bytes). */
export const DEVICE_TABLE: ReadonlyArray<
  readonly [method: 'GET' | 'POST', path: string, auth: Auth, bodies: string[][] | null]
> = [
  ['POST', '/challenge', 'none', [['device_id']]],
  [
    'POST',
    '/pair-start',
    'proof',
    [['invitation', 'public_key', 'client_protocol', 'alias', 'hostname', 'os', 'app_version']]
  ],
  ['POST', '/pair-status', 'proof', [['request_id', 'poll_token']]],
  ['POST', '/pair-redeem', 'proof', [['request_id', 'poll_token']]],
  ['POST', '/pin-set', 'hgd1', [['pin'], ['pin', 'request_id', 'poll_token']]],
  ['POST', '/pin-signin', 'hgd1', [['pin']]],
  ['POST', '/pin-reset', 'hgd1', [[]]],
  ['POST', '/refresh', 'proof', [['refresh_token']]],
  ['POST', '/lock', 'hgd1', [[]]],
  ['POST', '/signout', 'hgd1', [[]]],
  ['POST', '/disconnect', 'hgd1', [[]]],
  ['POST', '/heartbeat', 'hgd1', [[]]],
  ['GET', '/policy', 'hgd1', null],
  ['GET', '/quota', 'hga1', null],
  ['GET', '/models', 'hga1', null]
]
export const GATEWAY_TABLE: ReadonlyArray<readonly ['GET' | 'POST', string]> = [
  ['GET', '/v1/models'],
  ['POST', '/v1/chat/completions'],
  ['POST', '/v1/images/generations']
]

export const ERRORS = [
  'MANAGED_INVALID_REQUEST',
  'MANAGED_NOT_AVAILABLE',
  'MANAGED_OWNER_DENIED',
  'MANAGED_PAIRING_PENDING',
  'MANAGED_PAIRING_DENIED',
  'MANAGED_REQUEST_EXPIRED',
  'MANAGED_REQUEST_USED',
  'MANAGED_REVISION_CONFLICT',
  'MANAGED_DEVICE_REVOKED',
  'MANAGED_EMPLOYEE_PAUSED',
  'MANAGED_REAUTHORIZE_REQUIRED',
  'MANAGED_PIN_REQUIRED',
  'MANAGED_PIN_INVALID',
  'MANAGED_PIN_LOCKED',
  'MANAGED_PROOF_INVALID',
  'MANAGED_SESSION_EXPIRED',
  'MANAGED_LIMIT_REACHED',
  'MANAGED_ACCESS_UNAVAILABLE',
  'MANAGED_MODEL_UNAVAILABLE'
]
export const FORBIDDEN_FIELDS = [
  'balance',
  'account_balance',
  'owner_balance',
  'subscriptions',
  'subscription',
  'owner',
  'user',
  'raw_key',
  'api_key',
  'other_employees',
  'total_account_usage'
]
export const FORBIDDEN_PATHS = [
  '/v1/usage',
  '/usage',
  '/api/v1/user/profile',
  '/api/v1/keys',
  '/api/v1/subscriptions',
  '/api/v1/payment',
  '/api/v1/admin/users',
  '/api/v1/desktop/token',
  '/api/v1/harness/managed/v1/owner/state',
  '/api/v1/harness/managed/v1/owner/requests',
  '/v1/responses',
  '/v1/images/edits'
]
/** fixture.synthetic_private_source_only: markers that must never reach an employee surface. */
export const SENTINELS = [
  'PRIVATE_OWNER_BALANCE_9137.42',
  'PRIVATE_OWNER_SUBSCRIPTION_7281',
  'PRIVATE_OTHER_EMPLOYEE_6254.91',
  'PRIVATE_OWNER_FUNDING_ERROR_5043.22',
  'PRIVATE_RAW_KEY_SENTINEL_NOT_A_CREDENTIAL'
]
export const QUOTA_LIMITED = {
  scope: 'employee_key',
  shared_across_devices: true,
  unlimited: false,
  used: 3.5,
  limit: 20,
  remaining: 16.5,
  windows: [],
  currency: 'USD',
  observed_at: '2026-12-13T00:00:00Z'
}
export const MODEL_EXAMPLE = {
  group_id: 31,
  source: 'authenticated_group_catalogue',
  chat_models: ['fixture-chat-alias'],
  image_models: ['fixture-image-alias'],
  max_reasoning_effort: '',
  observed_at: '2026-12-14T00:00:00Z',
  availability: 'configured_not_live_verified'
}
export const CAPABILITIES = {
  protocol: 1,
  client_protocol_min: 1,
  enabled: true,
  pin_digits: 8,
  approval_poll_seconds: 5,
  heartbeat_seconds: 60,
  presence_stale_seconds: 180,
  features: { employee_key_quota: true, owner_inbox: true, images: true },
  gateway_paths: ['GET /v1/models', 'POST /v1/chat/completions', 'POST /v1/images/generations']
}
