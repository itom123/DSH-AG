import { link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import {
  Problem,
  type Theme,
  type Permission,
  type Task,
  type Turn,
  type MemoryBook,
  type GraphTemplate,
  type SessionPreferences
} from '../shared.ts'
import { installation, newInstallation, type Installation } from './installation.ts'
import { checksum } from './files.ts'
import type { Session } from './client.ts'
import { parseRecord, type DeliveryRecord } from './delivery-protocol.ts'
import { validClientRecord, type ClientRecord } from './client-state.ts'
import { savedModels } from './model-memory.ts'
import { mcpRecords, validMcpBook, type McpBook, type McpScope } from './mcp-records.ts'

export type CryptoStore = {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(text: string): Promise<Buffer>
  decryptStringAsync(cipher: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}
export type Records = { tasks: Task[]; model?: string; draft?: SessionPreferences }
type ToolRoot = { kind: 'skill' | 'mcp'; path: string }
export type ToolPreferences = {
  roots: ToolRoot[]
  links: (ToolRoot & { id: string; name: string; source?: string; stamp: string; active: boolean })[]
  muted: string[]
  // Approved user-global AGENTS.md files (runtime/ag-ui/instructions.mjs).
  instructions?: { id: string; name: string; path: string; source: string; stamp: string; active: boolean }[]
}
export type Profile = {
  grantModels?: Record<string, import('./model-memory.ts').SavedModels>
  toolLinks?: ToolPreferences
  pins?: string[]
  replies?: { from: string; to: string }[]
  tuning?: import('../capabilities.ts').TuningBook
  routes?: import('../routing.ts').Routes
  localDevice?: { note: string; paused: number[]; revision: number }
  hideSidebarUsage?: boolean
  // Personal environment integrations, saved only after a native confirmation.
  environment?: import('./environment-settings.ts').SavedChoices
  templates?: GraphTemplate[]
  defaultWallet?: number
  defaultPermission?: Permission
  memory?: MemoryBook
  models?: Record<number, string>
}
export type Device = {
  // The public installation ID survives sign-out. Older devices only
  // recorded it on a signed session, or predate installation keys entirely.
  installationId?: string
  session?: Session
  // Unfinished personal receipt. Only the delivery controller may use it.
  delivery?: DeliveryRecord
  retiring?: string[]
  // Grants replaced by a newer consent while signed in. Revoked once nothing
  // can still use them; moved to retiring on sign-out.
  superseded?: string[]
  // A replacement received but not yet adopted. Never used for model
  // requests and revoked if the app stops before adoption.
  pending?: string
  theme?: Theme
  unsent?: Record<string, string>
}

// A malformed binding must never be interpreted as an unsigned session.
function validDevice(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { installationId, session, retiring, superseded, pending, unsent } = value as Device
  const id = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
  const refresh = (v: unknown) => typeof v === 'string' && /^agdr1\.[\w-]{43}\.[\w-]{43}$/.test(v)
  if (installationId !== undefined && !id(installationId)) return false
  for (const queue of [retiring, superseded])
    if (queue !== undefined && (!Array.isArray(queue) || !queue.every(refresh))) return false
  if (pending !== undefined && !refresh(pending)) return false
  if (
    unsent !== undefined &&
    (!unsent ||
      typeof unsent !== 'object' ||
      Array.isArray(unsent) ||
      !Object.values(unsent).every(text => typeof text === 'string'))
  )
    return false
  if (session === undefined) return true
  return (
    !!session &&
    (session.deviceId === undefined || id(session.deviceId)) &&
    (session.managed === undefined || (typeof session.managed === 'boolean' && !!session.deviceId)) &&
    typeof session.owner === 'string' &&
    /^[1-9]\d*$/.test(session.owner) &&
    Number.isSafeInteger(session.account?.groupId) &&
    Number.isSafeInteger(session.account?.keyId) &&
    Number.isFinite(session.account?.expires) &&
    Number.isFinite(session.renewAt) &&
    typeof session.access === 'string' &&
    /^agd1\.[\w-]{43}\.[\w-]{43}$/.test(session.access) &&
    refresh(session.refresh) &&
    session.access.split('.')[1] === session.refresh.split('.')[1] &&
    !retiring?.some(token => token.split('.')[1] === session.refresh.split('.')[1])
  )
}

// Hash the encrypted files, including the distinction between absent and
// present. A read for inspection must never rebase a live window's edits.
type Revision = { device?: string; installation?: string }
type RecordStamps = Map<string, string | undefined>
type WriteOptions = { owner?: Device; records?: RecordStamps; create?: boolean; current?: () => boolean }

export class LocalStore {
  #dir: string
  #origin: string
  #employeeHome: string
  #crypto: CryptoStore
  #writes: Promise<void> = Promise.resolve()
  #versions = new WeakMap<Device, Revision>()
  #records = new WeakMap<Device | LocalStore, RecordStamps>()
  #latest?: Revision
  constructor(root: string, origin: string, crypto: CryptoStore) {
    this.#origin = origin
    this.#dir = join(root, 'local', checksum(origin))
    this.#employeeHome = join(root, '..', 'employees')
    this.#crypto = crypto
  }
  // Also used *inside* the write queue. Never wait for #writes here.
  async #bytes(key: string) {
    try {
      return await readFile(join(this.#dir, key))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Problem('storage')
    }
  }
  async #stamp(key: string) {
    const bytes = await this.#bytes(key)
    return bytes && checksum(bytes)
  }
  async #revision() {
    return { installation: await this.#stamp('installation'), device: await this.#stamp('device') }
  }
  #check(expected: Revision | undefined, actual: Revision) {
    if (!expected || expected.device !== actual.device || expected.installation !== actual.installation)
      throw new Problem('storage')
  }
  #remember(owner: Device, revision: Revision) {
    this.#versions.set(owner, revision)
    this.#latest = revision
  }
  deviceRevision(owner: Device): string | undefined {
    return this.#versions.get(owner)?.device
  }
  // A live window keeps its own bases even if another reader inspects the
  // same files through this store. A missing record is a base in its own right.
  #cache(owner?: Device) {
    const scope = owner ?? this
    let records = this.#records.get(scope)
    if (!records) {
      records = new Map()
      this.#records.set(scope, records)
    }
    return { owner, records }
  }
  async #snapshot<T>(key: string, fallback: T, valid?: (data: unknown) => boolean) {
    try {
      const writes = this.#writes
      await writes
      if (!(await this.#crypto.isAsyncEncryptionAvailable())) throw new Problem('storage')
      // Only a missing record is first use. The OS key provider and the
      // re-encryption path can themselves fail with ENOENT.
      const ciphertext = await this.#bytes(key)
      if (ciphertext === undefined) return { data: fallback }
      const { result, shouldReEncrypt } = await this.#crypto.decryptStringAsync(ciphertext)
      const decoded = JSON.parse(result)
      if (decoded.key !== key || !Object.hasOwn(decoded, 'data') || (valid && !valid(decoded.data)))
        throw new Problem('storage')
      // A write or deletion queued during decryption wins. Re-encrypting
      // the old snapshot could otherwise recreate a signed-out account's drafts.
      return {
        data: decoded.data as T,
        stamp: checksum(ciphertext),
        renew: (options?: WriteOptions) => {
          if (shouldReEncrypt && writes === this.#writes) return this.#write(key, decoded.data, options)
        }
      }
    } catch {
      throw new Problem('storage')
    }
  }
  async #read<T>(
    key: string,
    fallback: T,
    cache?: { owner?: Device; records: RecordStamps },
    valid?: (data: unknown) => boolean
  ): Promise<T> {
    const record = await this.#snapshot(key, fallback, valid)
    if (cache) {
      const { records, owner } = cache
      if (!records.has(key)) records.set(key, record.stamp)
      else if (records.get(key) !== record.stamp) {
        // An inspection may see a replacement. Never rotate it or authorize
        // an older editor to overwrite it. Reopen to start a fresh window.
        if (owner) throw new Problem('storage')
        return record.data
      }
    }
    await record.renew?.(cache)
    return record.data
  }
  #write(key: string, data: unknown, { owner, records, create, current }: WriteOptions = {}) {
    const serialized = JSON.stringify({ key, data })
    const write = this.#writes.then(async () => {
      const temp = join(this.#dir, randomUUID() + '.next')
      try {
        // Resolve inside the queue so a successful predecessor advances the
        // expected revision, and a failed one leaves it unchanged. A direct
        // first write without a loaded snapshot starts from the current files.
        let expected = owner && this.#versions.get(owner)
        if (owner && !expected) {
          if (records) throw new Problem('storage')
          this.#latest ??= await this.#revision()
          expected = this.#latest
        }
        if (owner && records && this.#records.get(owner) !== records) throw new Problem('storage')
        if (records && !records.has(key)) {
          // A manual folder choice can precede the first catalogue load.
          // Other live edits must be based on a successful read.
          if (owner && !key.startsWith('folder-')) throw new Problem('storage')
          const stamp = await this.#stamp(key)
          if (!records.has(key)) records.set(key, stamp)
        }
        if (!(await this.#crypto.isAsyncEncryptionAvailable())) throw new Problem('storage')
        await mkdir(this.#dir, { recursive: true, mode: 0o700 })
        const bytes = await this.#crypto.encryptStringAsync(serialized)
        await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
        // Catch changes during encryption too. This is optimistic validation,
        // not exclusion of another process between this read and rename.
        if (expected) this.#check(expected, await this.#revision())
        if (records && records.get(key) !== (await this.#stamp(key))) throw new Problem('storage')
        if (current && !current()) throw new Problem('catalogChanged')
        if (create) {
          // Publish a complete first key without replacing a concurrent one.
          await link(temp, join(this.#dir, key))
          await rm(temp, { force: true }).catch(() => undefined)
        } else await rename(temp, join(this.#dir, key))
        if (records) records.set(key, checksum(bytes))
        else if (owner && expected) this.#remember(owner, { ...expected, [key]: checksum(bytes) })
      } catch {
        await rm(temp, { force: true }).catch(() => undefined)
        throw new Problem('storage')
      }
    })
    this.#writes = write.catch(() => undefined)
    return write
  }
  // Separate from the AG installation, sign-in and history recovery files.
  // Only an authenticated desktop Host can open this fixed-origin namespace.
  mcpScope(edition: 'personal' | 'managed', owner: string, active: () => boolean): McpScope {
    const key = 'mcp-' + checksum(JSON.stringify(['oauth-v1', this.#origin, edition, owner]))
    return live => {
      const current = () => live() && active()
      const records: RecordStamps = new Map()
      return mcpRecords(
        current,
        async () => {
          const snapshot = await this.#snapshot<McpBook>(key, {}, validMcpBook)
          if (!current() || (records.has(key) && records.get(key) !== snapshot.stamp))
            throw new Problem('storage')
          records.set(key, snapshot.stamp)
          await snapshot.renew?.({ records, current })
          return snapshot.data
        },
        book => this.#write(key, book, { records, current })
      )
    }
  }
  #known?: string
  #identity?: Promise<Installation>
  identity(owner?: Device) {
    // Share only an in-flight creation. A later open must verify the file again.
    return (this.#identity ??= this.#loadIdentity(owner).finally(() => {
      this.#identity = undefined
    }))
  }
  async #loadIdentity(owner?: Device) {
    const { device, signer } = await this.restore(owner ? 'inspect' : 'open', owner)
    if (signer) return signer
    try {
      const encoded = newInstallation()
      const created = installation(encoded)
      await this.#write('installation', encoded, { owner: owner ?? device, create: true })
      this.#known = created.id
      return created
    } catch {
      throw new Problem('storage')
    }
  }
  // Validate both snapshots before even opportunistic key rotation. A missing
  // key is never permission to make a replacement for a linked device.
  async restore(mode: 'open' | 'inspect' = 'open', owner?: Device) {
    try {
      const saved = await this.#snapshot<Device>('device', {}, validDevice)
      const device = saved.data
      if (device.delivery !== undefined) parseRecord(device.delivery, this.#origin)
      const key = await this.#snapshot<string | undefined>(
        'installation',
        undefined,
        value => typeof value === 'string' && Buffer.from(value, 'base64').toString('base64') === value
      )
      const signer = key.data === undefined ? undefined : installation(key.data)
      for (const expected of [this.#known, device.installationId, device.session?.deviceId])
        if (expected !== undefined && signer?.id !== expected) throw new Problem('installation')
      // Even before installationId was stored, the replacement and receipt
      // flows always obtained a local key first. A legacy session needn't have one.
      if (!signer && (device.delivery || device.pending || device.superseded?.length))
        throw new Problem('installation')
      if (!signer && !device.session) {
        // Old workspaces and preferences can predate signing. Orphaned drafts
        // must not be erased by the reset on a fresh authorization.
        const names = await readdir(this.#dir).catch(error => {
          if (error?.code === 'ENOENT') return []
          throw error
        })
        if (Object.keys(device.unsent ?? {}).length || names.some(name => /^client-[a-f0-9]{64}$/.test(name)))
          throw new Problem('installation')
      }
      const revision = { device: saved.stamp, installation: key.stamp }
      if (owner) this.#check(this.#versions.get(owner), revision)
      if (mode === 'open') {
        this.#known = signer?.id
        this.#remember(device, revision)
        await key.renew?.({ owner: device })
        await saved.renew?.({ owner: device })
      }
      return { device, signer }
    } catch (error) {
      if (error instanceof Problem && error.code === 'installation') throw error
      throw new Problem('storage')
    }
  }
  async read() {
    const saved = await this.#snapshot<Device>('device', {}, validDevice)
    const revision = { device: saved.stamp, installation: await this.#stamp('installation') }
    this.#versions.set(saved.data, revision)
    this.#latest ??= revision
    return saved.data
  }
  #staging?: Promise<void>
  async write(data: Device) {
    // A concurrent draft, rotation or late revocation must serialize the
    // outcome of the switch, never a tentative session or a stale receipt.
    while (this.#staging) await this.#staging
    return this.#saveDevice(data, data)
  }
  #saveDevice(data: Device, owner: Device) {
    return this.#write('device', this.#known ? { ...data, installationId: this.#known } : data, { owner })
  }
  // DeliveryController serializes these transitions. Apply the same small
  // field edits to the live device only after its encrypted rename succeeds,
  // preserving any unrelated edits made while that write was in flight.
  async writeDelivery(device: Device, edit: (target: Device) => void) {
    while (this.#staging) await this.#staging
    const next = { ...device }
    edit(next)
    const saved = this.#saveDevice(next, device)
    this.#staging = saved.catch(() => undefined)
    try {
      await saved
      edit(device)
    } finally {
      this.#staging = undefined
    }
  }
  forget(owner?: Device) {
    const drop = this.#writes.then(async () => {
      const expected = (owner && this.#versions.get(owner)) ?? this.#latest
      if (!expected) throw new Problem('storage')
      this.#check(expected, await this.#revision())
      await rm(join(this.#dir, 'device'), { force: true })
      this.#latest = { installation: expected.installation }
      if (owner) this.#versions.set(owner, this.#latest)
    })
    this.#writes = drop.catch(() => undefined)
    return drop
  }
  profile(owner: string, device?: Device) {
    return this.#read<Profile>('profile-' + checksum(owner), {}, this.#cache(device))
  }
  saveProfile(owner: string, profile: Profile, device?: Device, current?: () => boolean) {
    return this.#write('profile-' + checksum(owner), profile, { ...this.#cache(device), current })
  }
  // The employee UUID belongs to one service. Preserve legacy DSH homes
  // in place. Trust only the protected enrolment or a current, authenticated
  // direct replacement. Never guess from nearby directories or names.
  async employeeHistory(
    employeeId: string,
    previous?: { deviceId: string; groupId: number },
    recovery?: {
      current(): boolean
      locator(): Promise<string | undefined>
      conflict(): void
    }
  ) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(employeeId)) throw new Problem('storage')
    const scope = checksum(JSON.stringify(['managed', this.#origin, employeeId.toLowerCase()]))
    const key = 'employee-' + scope
    const saved = await this.#read<string | undefined>(
      key,
      undefined,
      this.#cache(),
      value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
    )
    if (!previous && !recovery) return saved ?? scope
    const exists = async (path: string, directory = false) => {
      try {
        const entry = await lstat(path)
        if (entry.isSymbolicLink() || !(directory ? entry.isDirectory() : entry.isFile()))
          throw new Problem('storage')
        return true
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw new Problem('storage')
      }
    }
    // A server address proves an approved relationship, not possession of
    // this computer's data. Inspect just the three exact per-owner records.
    // Do not re-encrypt, enumerate, import a credential or follow a link.
    const inspect = async (id: string, verify: boolean) => {
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Problem('storage')
      const owner = checksum(id)
      let proof = false
      for (const kind of ['folder', 'models', 'client']) {
        const name = kind + '-' + owner
        if (!(await exists(join(this.#dir, name)))) continue
        if (verify) {
          const record = await this.#snapshot(name, undefined, value =>
            kind === 'client'
              ? validClientRecord(value)
              : kind === 'models'
                ? !!savedModels(value)
                : typeof value === 'string' && isAbsolute(value)
          )
          if (!record.stamp) throw new Problem('storage')
        }
        proof = true
      }
      let path = this.#employeeHome
      for (const part of ['', id, 'harness', 'employee']) {
        if (part) path = join(path, part)
        if (!(await exists(path, true))) return proof
      }
      if (verify && !proof) throw new Problem('storage')
      return true
    }
    if (saved || (await inspect(scope, false))) {
      // An allowance request must not delay or replace an established
      // workspace. A distinct, populated address merits a warning only.
      const primary = saved ?? scope
      if (recovery)
        void recovery
          .locator()
          .then(async id => {
            if (
              id &&
              id !== primary &&
              recovery.current() &&
              (await inspect(id, false)) &&
              recovery.current()
            )
              recovery.conflict()
          })
          .catch(() => {
            if (recovery.current()) recovery.conflict()
          })
      return primary
    }
    let legacy: string | undefined
    if (previous) {
      const { deviceId, groupId } = previous
      if (!/^[a-f0-9]{32}$/.test(deviceId) || !Number.isSafeInteger(groupId) || groupId < 1)
        throw new Problem('storage')
      legacy = checksum(JSON.stringify(['employee-v1', deviceId, employeeId, groupId]))
    } else if (recovery) {
      legacy = await recovery.locator()
      if (!recovery.current()) throw new Problem('expired')
      if (legacy === undefined) return scope
    }
    if (!legacy || legacy === scope) throw new Problem('storage')
    if (!(await inspect(legacy, !!recovery))) return scope
    if (recovery && !recovery.current()) throw new Problem('expired')
    if (await inspect(scope, false)) {
      if (recovery?.current()) recovery.conflict()
      return scope
    }
    await this.#write(key, legacy, { ...this.#cache(), create: true, current: recovery?.current })
    return legacy
  }
  modelMemory(scope: string) {
    return this.#read<unknown>('models-' + checksum(scope), undefined, this.#cache())
  }
  saveModelMemory(scope: string, value: import('./model-memory.ts').SavedModels, current: () => boolean) {
    return this.#write('models-' + checksum(scope), value, { ...this.#cache(), current })
  }
  #hiddenTraces = new Set<string>()
  async trace(owner: string, session: string) {
    const key = 'trace-' + checksum(owner + '\n' + session)
    const turn = await this.#read<Turn | undefined>(key, undefined)
    if (!turn || this.#hiddenTraces.has(key)) return
    try {
      await lstat(join(this.#dir, key + '.unsaved'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return turn
      throw new Problem('storage')
    }
  }
  saveTrace(owner: string, session: string, turn: Turn) {
    const key = 'trace-' + checksum(owner + '\n' + session)
    const marker = join(this.#dir, key + '.unsaved')
    // A failed atomic replacement leaves an older encrypted trace in place.
    // Where the directory is still writable, hide it across restarts with
    // an empty marker. Serialize both transitions with the record itself.
    const write = this.#write(key, turn).then(
      async () => {
        await rm(marker, { force: true })
        this.#hiddenTraces.delete(key)
      },
      async error => {
        try {
          await writeFile(marker, '', { flag: 'wx', mode: 0o600 })
        } catch {
          // Even a read-only directory must not revive an older command
          // when the view is reopened on this store.
          this.#hiddenTraces.add(key)
        }
        throw error
      }
    )
    this.#writes = write.catch(() => undefined)
    return write
  }
  async native(owner: string, session: string, current?: () => boolean) {
    if (current && !current()) throw new Problem('expired')
    const record = await this.#snapshot<Pick<SessionPreferences, 'graph' | 'memory'>>(
      'native-' + checksum(owner + '\n' + session),
      {}
    )
    // Decryption and OS key rotation can outlive the account which began
    // the read. Never return or rotate its record into a replacement view.
    if (current && !current()) throw new Problem('expired')
    await record.renew?.({ current })
    if (current && !current()) throw new Problem('expired')
    return record.data
  }
  saveNative(
    owner: string,
    session: string,
    prefs: Pick<SessionPreferences, 'graph' | 'memory'>,
    current?: () => boolean
  ) {
    return this.#write('native-' + checksum(owner + '\n' + session), prefs, { current })
  }
  clientState(owner: string, device?: Device) {
    return this.#read<unknown>('client-' + checksum(owner), undefined, this.#cache(device), validClientRecord)
  }
  saveClientState(owner: string, record: ClientRecord, device?: Device) {
    return this.#write('client-' + checksum(owner), record, this.#cache(device))
  }
  // Queued behind every pending write, so an earlier save cannot recreate it.
  dropClientState(owner: string, device?: Device) {
    const key = 'client-' + checksum(owner)
    const drop = this.#writes.then(async () => {
      if (device) this.#check(this.#versions.get(device), await this.#revision())
      const records = device && this.#records.get(device)
      if (records?.has(key) && records.get(key) !== (await this.#stamp(key))) throw new Problem('storage')
      await rm(join(this.#dir, key), { force: true })
      // Detach outstanding reads from the next authorization.
      if (device) this.#records.delete(device)
      this.#records.get(this)?.delete(key)
    })
    this.#writes = drop.catch(() => undefined)
    return drop
  }
  last(owner: string, device?: Device) {
    return this.#read<string | undefined>('folder-' + checksum(owner), undefined, this.#cache(device))
  }
  folder(owner: string, path: string, device?: Device) {
    return this.#write('folder-' + checksum(owner), path, this.#cache(device))
  }
  history(owner: string, path: string, device?: Device) {
    return this.#read<Records>('tasks-' + checksum(owner + '\n' + path), { tasks: [] }, this.#cache(device))
  }
  save(owner: string, path: string, data: Records, device?: Device) {
    return this.#write('tasks-' + checksum(owner + '\n' + path), data, this.#cache(device))
  }
}
