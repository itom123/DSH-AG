/** Exact source identity; this is not a claim that built artifacts exist. */
export const upstreamCommit = '9e7a0955611d0ce6ad198b8b750cbb90ee1d120b'

const holds = Object.freeze([
  Object.freeze({ id: 'stock-artifacts', text: 'Exact-source packages, frozen dependency lock and runtime parity receipts are pending.' }),
  Object.freeze({ id: 'workspace-ingress', text: 'Protected-directory checks across create, fork, import, restore and SDK ingress are unverified.' }),
  Object.freeze({ id: 'recovery-decisions', text: 'Durable pending decisions, atomic cancellation and no replay require supported recovery hooks.' }),
  Object.freeze({ id: 'native-carrier', text: 'Native preload, directory picker, shortcuts and file actions require an AG-owned carrier with verified sender and lifetime checks.' }),
  Object.freeze({ id: 'identity-and-routes', text: 'Personal and managed authentication, entitlements, quotes and final transport admission require integration verification.' }),
  Object.freeze({ id: 'runtime-lifecycle', text: 'Native stop, child exit and shutdown receipts require exact-source verification.' })
])

/**
 * Resolve an isolated integration-shell identity, with no production account binding.
 * @param {'personal'|'managed'} edition Explicit edition; no account data is inferred.
 * @returns {{edition:string, name:string, id:string, directory:string, partition:string}} Fixed local identity.
 */
export function shellIdentity(edition) {
  if (edition !== 'personal' && edition !== 'managed') throw new TypeError('Invalid AG edition')
  return Object.freeze({
    edition,
    name: 'AG_> · Integration · ' + edition,
    id: 'org.getag.desktop.integration.' + edition,
    directory: 'AG Desktop Integration ' + edition,
    partition: 'ag-entry-' + edition
  })
}

/**
 * Read static integration status without filesystem, credential or runtime access.
 * @param {'personal'|'managed'} edition Explicit integration edition.
 * @returns {object} Immutable status; no fixture or argument can remove a hold.
 */
export function readiness(edition) {
  return Object.freeze({
    identity: shellIdentity(edition), upstreamCommit, mode: 'local-readiness-only',
    runtime: 'held', authenticated: false, models: Object.freeze([]), holds
  })
}

/** Structured refusal retained by callers without retrying or replaying work. */
export class RuntimeHeldError extends Error {
  constructor() {
    super('AG runtime is held; inspect readiness().holds before integration review.')
    this.name = 'RuntimeHeldError'
    this.code = 'AG_RUNTIME_HELD'
    this.holdIds = Object.freeze(holds.map(row => row.id))
  }
}

/**
 * Refuse runtime admission before opening any workspace or creating any client.
 * This deliberately has no receipt/configuration override in this candidate.
 * @returns {never} Always throws RuntimeHeldError; no work is dispatched.
 */
export function requireRuntimeAdmission() {
  throw new RuntimeHeldError()
}
