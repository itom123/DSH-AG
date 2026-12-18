import { lstatSync } from 'node:fs'
import { lockProfileFile } from '../../runtime/startup-recovery.mjs'
import { Problem } from '../shared.ts'
import { ProfileLocked } from '../startup-recovery.ts'

// Two independent owners. Keep main's lock through the full receipt, exit
// and close checks, or through main exit if shutdown is uncertain. Probe the
// Host lock before spawn. The Host itself must acquire it before profile I/O.
export async function reserveHostProfile(directory: string) {
  const main = directory + '.host-main-v1'
  const host = directory + '.host'
  let owner: ReturnType<typeof lockProfileFile> | undefined
  let id: string
  try {
    // Never reinterpret an unpaired legacy marker. Creating main first
    // leaves even an interrupted first claim recoverable.
    if (lstatSync(host, { throwIfNoEntry: false }) && !lstatSync(main, { throwIfNoEntry: false }))
      throw new ProfileLocked()
    owner = lockProfileFile(main)
    const probe = lockProfileFile(host)
    id = probe.id
    probe.release()
  } catch {
    try {
      owner?.release()
    } catch {
      // A failed release stays pinned until this main exits.
    }
    throw new ProfileLocked()
  }
  const held = owner
  let released = false
  const release = async () => {
    if (released) throw new Problem('storage')
    released = true
    try {
      lockProfileFile(host, id).release()
      held.release()
    } catch {
      throw new Problem('storage')
    }
  }
  return Object.assign(release, { id })
}
