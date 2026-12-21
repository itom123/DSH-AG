import { join } from 'node:path'
import { Problem, type SessionPreferences, type Turn } from '../../shared.ts'
import { admissionLink } from '../../native/admission-store.mjs'
import { ClientState, type ClientLink } from '../client-state.ts'
import { checksum } from '../files.ts'
import type { Runtime } from '../engine.ts'
import type { HostConfig } from '../native.ts'
import type { LocalStore } from '../storage.ts'
import type { SessionBinding } from './index.ts'
import type { EmployeeRoute } from './route.ts'
import { employeeMcp } from './controller.ts'

// Access is already gated when close asks the old page for its last report.
// Only that route may finish writing, and only until close drains its mirror.
const collecting = new WeakSet<EmployeeRoute>()
export async function collectClientState(route: EmployeeRoute | undefined, close: () => Promise<void>) {
  if (route) collecting.add(route)
  try {
    await close()
  } finally {
    if (route) collecting.delete(route)
  }
}

type Store = Pick<
  LocalStore,
  'clientState' | 'saveClientState' | 'native' | 'saveNative' | 'trace' | 'saveTrace'
> &
  Partial<Pick<LocalStore, 'mcpScope'>>
export function employeeNamespace({ deviceId, employeeId, groupId }: SessionBinding) {
  return checksum(JSON.stringify(['employee-v1', deviceId, employeeId, groupId]))
}
export const employeeOperations = new Set([
  'language',
  'profile',
  'refreshModels',
  'verifyModels',
  'rememberModel',
  'unsent'
])

// Only local DSH workspace services. No personal grant, identity, OAuth,
// device registration, history import, environment or wallet APIs.
export class EmployeeBench {
  readonly employee = true
  readonly state = { personalMemory: undefined, templates: [], account: undefined }
  readonly #config: HostConfig
  readonly #key: string
  readonly #route: EmployeeRoute
  readonly #store: Store
  constructor(
    route: EmployeeRoute,
    binding: SessionBinding,
    store: Store,
    runtime: Runtime,
    folder: string,
    model: string,
    onExit: () => void,
    onUsage: () => void
  ) {
    this.#store = store
    this.#route = route
    this.#key = route.history(binding) ?? employeeNamespace(binding)
    this.#config = {
      runtime,
      connection: route,
      mcpScope: employeeMcp(binding, store, () => {
        try {
          route.check()
          return !route.signal.aborted
        } catch {
          return false
        }
      }),
      directory: '',
      workspace: folder,
      group: route.groupId,
      groups: [],
      model,
      onUsage,
      onExit,
      environment: []
    }
  }
  harness(root: string, _exit: () => void): HostConfig {
    this.#route.check()
    const models = this.#route.rows
    if (!models.some(m => m.id === this.#config.model)) throw new Problem('model')
    return {
      ...this.#config,
      groups: [{ id: this.#route.groupId, models }],
      watchCatalog: listener => this.#route.watchCatalog(() => listener(this.#route.groupId)),
      directory: join(root, 'employees', this.#key)
    }
  }
  product() {
    const r = this.#route
    r.check()
    const id = r.groupId
    return {
      employee: true,
      theme: 'system' as const,
      name: 'AG_>',
      ...r.profile(),
      selected: id,
      defaultGroup: id,
      model: this.#config.model,
      imageShortcut: true,
      hideSidebarUsage: true,
      routes: {},
      layouts: [],
      preferred: { [id]: this.#config.model },
      pins: [],
      replies: []
    }
  }
  #session(id: string) {
    this.#route.check()
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,180}$/.test(id)) throw new Problem('invalid')
  }
  async nativeSettings(
    id: string,
    edit?: Pick<SessionPreferences, 'graph' | 'memory'>
  ): Promise<Pick<SessionPreferences, 'graph' | 'memory'>> {
    this.#session(id)
    // Employee mode has no editable personal memory, and Graph is retired.
    // Keep the original record for rollback without publishing its layout.
    if (edit) throw new Problem('invalid')
    const current = () => {
      try {
        this.#route.check()
        return !this.#route.signal.aborted
      } catch {
        return false
      }
    }
    const data = await this.#store.native(this.#key, id, current)
    this.#route.check()
    if (!current()) throw new Problem('expired')
    return { memory: data.memory }
  }
  async nativeTrace(id: string, turn?: Turn) {
    this.#session(id)
    if (turn) await this.#store.saveTrace(this.#key, id, turn)
    const result = turn ?? (await this.#store.trace(this.#key, id))
    this.#route.check()
    return result
  }
  // No legacy plain-text draft fallback. DSH's allowlisted mirror below
  // handles sent/cleared transitions and explicitly withholds personal F9.
  async clientState(): Promise<ClientLink> {
    this.#route.check()
    const state = new ClientState(await this.#store.clientState(this.#key))
    this.#route.check()
    const watchers = new Set<(ids: string[]) => void>()
    // ClientMirror subscribes at mount and unsubscribes on disposal, before flush.
    let detached = false
    const writable = () =>
      !this.#route.signal.aborted || (collecting.has(this.#route) && (watchers.size > 0 || detached))
    let saving = Promise.resolve(),
      failed = false
    const notify = () => {
      for (const watcher of watchers) watcher(state.unsaved(failed))
    }
    const save = () => {
      saving = this.#store.saveClientState(this.#key, state.record()).then(
        () => {
          failed = false
          notify()
        },
        () => {
          failed = true
          notify()
        }
      )
    }
    return admissionLink(
      { managed: true },
      {
        seed: () => (this.#route.signal.aborted ? null : state.seed()),
        apply: (entries, over) => {
          if (detached || !writable()) return
          if (state.apply(entries, over) || failed) save()
          notify()
        },
        watch: fn => {
          if (detached || this.#route.signal.aborted) return () => {}
          watchers.add(fn)
          return () => {
            watchers.delete(fn)
            if (!watchers.size) detached = true
          }
        },
        flush: async () => {
          await saving
          // Disposal detaches before flush. Retry the final snapshot only while still owned.
          if (failed && writable()) {
            save()
            await saving
          }
        }
      }
    )
  }
}
