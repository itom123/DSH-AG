export class NativeBoundaryHeld extends Error {
  readonly code: 'AG_NATIVE_BOUNDARY_HELD'
  readonly operation: string
  constructor(operation: string)
}
export function requireNativeRuntimeAdmission(operation: string): never
