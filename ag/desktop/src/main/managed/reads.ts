// Managed Harness v1 composition: employee quota and group catalogue as quota's minimal types.
//
// lifecycle supplies the guarded device read (refresh, proof transport, gate, forbidden-field screen)
// and the binding of the session that asked; quota's strict parsers turn the frozen DTO into its own
// typed result and drop anything that belongs to another session. Nothing is summed, cached or
// persisted here; /device/quota is the only usage source (there is no /v1/usage path to call).

import { parseCatalogue, parseQuota, type ManagedCatalogue, type ManagedQuota, type Parsed } from './deps.ts'
import type { Failure, ManagedLifecycle } from './controller.ts'

/** quota's Parsed result (`ok`, or `reason/at/field` with no server text) or the lifecycle's safe code. */
export type ReadResult<T> = Parsed<T> | Failure

export async function readQuota(lifecycle: ManagedLifecycle): Promise<ReadResult<ManagedQuota>> {
  const read = await lifecycle.readDevice('quota')
  if (!read.ok) return read
  return parseQuota(read.json, { requestedFor: read.binding, current: lifecycle.binding() })
}

export async function readCatalogue(
  lifecycle: ManagedLifecycle,
  signal?: AbortSignal
): Promise<ReadResult<ManagedCatalogue>> {
  const read = await lifecycle.readDevice('models', signal)
  if (!read.ok) return read
  return parseCatalogue(read.json, { requestedFor: read.binding, current: lifecycle.binding() })
}
