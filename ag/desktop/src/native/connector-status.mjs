import { tr } from '../i18n.ts'

// A name collision is not a connection. Match the failed live row to the
// declared module, and retain a reason code only, never the raw diagnostic.
export function registrationConflict(row, name) {
  if (typeof name !== 'string' || !name.startsWith('@deepseek-ai/dsh-')) return false
  const server = name.slice('@deepseek-ai/dsh-'.length)
  return (
    row?.fiberPhase === 'failed' &&
    typeof row.diagnostic === 'string' &&
    row.diagnostic.includes('mcp-manager: server "' + server + '" is already configured or registered')
  )
}

// One renderer, one Host connection. No polling, account identifiers or persistence.
export function connectorStatus(names) {
  const listeners = new Set()
  const running = new Map()
  const pending = new Map()
  const writes = new Map()
  const conflicts = new Set()
  const claims = new Map()
  let generation = 0
  let read = 0
  let version = 0
  function publish() {
    version++
    for (const listener of listeners) listener()
  }
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => version,
    generation: () => generation,
    conflict: name => conflicts.has(name),
    async exclusive(name, operation, busy) {
      if (!names.includes(name)) return operation()
      if (claims.has(name)) return busy()
      const claim = {}
      claims.set(name, claim)
      publish()
      try {
        return await operation()
      } finally {
        if (claims.get(name) === claim) {
          claims.delete(name)
          publish()
        }
      }
    },
    busy: name => claims.has(name),
    reset() {
      generation++
      read++
      claims.clear()
      conflicts.clear()
      writes.clear()
      running.clear()
      pending.clear()
      publish()
    },
    // The selection in listBundles is independent of the Loader. A missing,
    // replaced, disabled or still loading row cannot attest to activation.
    inventory() {
      const ticket = ++read
      const before = new Map(pending)
      running.clear()
      publish()
      return (bundles, plugins) => {
        if (ticket !== read) return
        conflicts.clear()
        for (const name of names) {
          // A read started before this restart decision cannot clear it.
          if (before.get(name) !== pending.get(name)) continue
          const bundle = bundles.find(b => b.name === name)
          if (!bundle?.installed && !bundle?.optional) {
            pending.delete(name)
            continue
          }
          if (bundle.error) continue
          const rows = bundle.rows ?? []
          const live = row => plugins.find(p => p.entryId === row.entryId && p.moduleName === row.moduleName)
          if (bundle.official && rows.some(row => row.entryId && registrationConflict(live(row), name)))
            conflicts.add(name)
          const active =
            rows.length > 0 &&
            rows.every(row => {
              const entry = row.entryId && live(row)
              return entry?.enabled && entry.fiberPhase === 'active'
            })
          if (active && bundle.enabled)
            running.set(
              name,
              rows.map(({ entryId, moduleName }) => ({ entryId, moduleName }))
            )
          if (
            bundle.enabled !== pending.get(name)?.enabled ||
            (bundle.enabled ? active : rows.length && rows.every(row => !row.entryId))
          )
            pending.delete(name)
        }
        publish()
      }
    },
    switching(name, enabled) {
      if (!names.includes(name)) return
      const ticket = {}
      writes.set(name, ticket)
      return answer => {
        if (writes.get(name) !== ticket) return
        writes.delete(name)
        if (!answer?.ok) return
        const { application, restartReason } = answer.value
        if (application === 'restart-required') {
          running.delete(name)
          pending.set(name, { enabled, reason: restartReason })
        } else if (application === 'applied') {
          if (!enabled) running.delete(name)
          pending.delete(name)
        } else return
        publish()
      }
    },
    state(name, enabled, bundle) {
      if (typeof enabled !== 'boolean') return 'unknown'
      if (pending.get(name)?.enabled === enabled) return enabled ? 'restartOn' : 'restartOff'
      if (conflicts.has(name)) return 'conflict'
      if (!enabled) return 'savedOff'
      // Tools may have read a newer manifest than the Plugins page.
      const verified = running.get(name)
      if (!verified || bundle?.error) return 'savedOn'
      if (
        bundle &&
        (bundle.rows?.length !== verified.length ||
          !verified.every(({ entryId, moduleName }) =>
            bundle.rows.some(row => row.entryId === entryId && row.moduleName === moduleName)
          ))
      )
        return 'savedOn'
      return 'running'
    },
    label(name, enabled) {
      return connectorLabel(this.state(name, enabled))
    }
  }
}

export function connectorLabel(state) {
  return {
    restartOn: tr('启用设置已保存，重启后生效'),
    restartOff: tr('停用设置已保存，重启后生效'),
    savedOn: tr('已设为启用'),
    savedOff: tr('已设为停用'),
    conflict: tr('同名 MCP 服务已登记。请检查已有配置，确认来源后再连接。'),
    running: tr('插件运行中')
  }[state]
}
