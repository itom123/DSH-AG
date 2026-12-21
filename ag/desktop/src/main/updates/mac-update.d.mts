/** Trusted normalized snapshots only. See HANDOFF.md for collector obligations. */
export type MacEdition = 'personal' | 'managed'
export type MacSigner = Readonly<{
  teamId: string
  signer: string
  signatureValid: boolean
  notarized: boolean
  systemAccepted: boolean
}>
export type MacApp = MacSigner &
  Readonly<{
    path: string
    canonical: boolean
    bundleId: string
    entry: string
    version: string
    build: number
    installId: string
    channel: string
    arch: string
    minOS: string
    treeSha256: string
    deepStrict: boolean
    hardenedRuntime: boolean
  }>
export type MacHost = Readonly<{
  platform: 'darwin'
  arch: 'arm64'
  edition: MacEdition
  channel: 'stable'
  version: string
  build: number
  installId: string
  osVersion: string
  trust: Readonly<{ teamId: string }>
  current: MacApp
}>
/** B1 v1 available payload, already authenticated and checked for freshness by the caller. */
export type MacTarget = Readonly<{
  schema: 1
  product: 'ag-desktop'
  channel: 'stable'
  edition: MacEdition
  target: 'darwin-arm64'
  serial: number
  issued_at: string
  expires_at: string
  state: 'available'
  version: string
  build: number
  min_version: string
  min_build: number
  install_id: string
  kind: 'pkg'
  size: number
  sha256: string
}>
export type MacPkg = MacSigner &
  Readonly<{
    sha256: string
    bytes: number
    sameArtifact: boolean
    productId: string
    receiptId: string
    version: string
    arch: string
    minOS: string
    location: string
    mustClose: string
    systemOnly: boolean
    requiresAuthorization: boolean
    componentCount: number
    scriptFree: boolean
    onlyTargetBundle: boolean
    relocatable: boolean
    strictIdentifier: boolean
    versionChecked: boolean
    overwrite: string
  }>
export type MacRestart = Readonly<{
  pkgSha256: string
  authorization: string
  installer: string
  receiptId: string
  receiptVersion: string
  previousProcessEnded: boolean
  newProcessReady: boolean
  app: MacApp
}>
export type MacEvidence = Readonly<{ pkg: MacPkg; app: MacApp; restart?: MacRestart }>
export type MacInput = Readonly<{ host: MacHost; target: MacTarget; evidence: MacEvidence }>
export type MacFailureCode =
  | 'invalid-input'
  | 'unsupported-host'
  | 'publisher-policy'
  | 'unverified-current'
  | 'wrong-target'
  | 'incompatible-release'
  | 'package-bytes'
  | 'installer-trust'
  | 'package-layout'
  | 'payload-identity'
  | 'payload-trust'
  | 'payload-mismatch'
  | 'install-incomplete'
  | 'receipt-mismatch'
  | 'restart-pending'
  | 'installed-identity'
  | 'installed-trust'
  | 'installed-mismatch'
export type MacResult<T extends string> =
  Readonly<{ ok: true; code: T }> | Readonly<{ ok: false; code: MacFailureCode }>
export function verifyMacPackage(input: MacInput): MacResult<'package-verified'>
export function verifyMacRestart(input: MacInput): MacResult<'restart-verified'>
