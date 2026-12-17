// AG-owned refusal. No environment switch, receipt, option or plugin can admit
// this source assembly. A future supported implementation requires a new delta.
export class NativeBoundaryHeld extends Error {
  constructor(operation) {
    super('AG native runtime held: complete ingress and durable recovery seams unavailable')
    this.code = 'AG_NATIVE_BOUNDARY_HELD'
    this.operation = operation
  }
}
export function requireNativeRuntimeAdmission(operation) {
  throw new NativeBoundaryHeld(operation)
}
