/** The one page key that holds the realm's unconfirmed sends. */
export const admissionKey: string
export type AdmissionRow = {
  requestId: string
  digest: string | undefined
  mode: 'queue' | 'steer'
  deduped: boolean
  released: boolean
  checked: boolean
  at: number
  floor: number
  draft: string | undefined
}
export function admissionRows(text: unknown): [string, AdmissionRow[]][] | undefined
export function admissionText(sessions: [string, AdmissionRow[]][]): string | null
/** The value to keep for the admission key, only in exactly the form the page writes. */
export function admissionState(text: unknown): string | undefined
/** Write-ahead handshake: what the account's encrypted store confirmed for the page key. */
export type AdmissionSaved = 'saved' | 'withheld' | 'failed'
export function persistAdmissions<L>(
  ledger: L,
  rows: typeof admissionRows,
  text: typeof admissionText,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  bridge?: { draftSettled?: () => void; admissionSaved?: () => Promise<unknown> },
  wait?: number
): L & { durable(): Promise<AdmissionSaved | 'none'> }
/** Whether a grant is a personal identity that may keep unconfirmed sends. */
export function personalIdentity(session: unknown): boolean
type Link = {
  seed: () => Record<string, string> | null
  apply: (entries: unknown, over?: unknown) => void
  flush: () => Promise<void>
  watch: (listener: (unsaved: string[]) => void) => () => void
  save?: (admission: string | null) => Promise<AdmissionSaved>
}
/** The client-state link with the admission key withheld unless the identity is personal. */
export function admissionLink<L extends Link>(session: unknown, link: L): Link
