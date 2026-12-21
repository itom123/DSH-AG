// Installed only by the AG desktop Host, never by the SDK or upstream DSH.
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { McpLocalError } from '@deepseek-ai/dsh-mcp-client'
import { mcpChannel } from './mcp-channel.mjs'

const legacy = 'AG_MCP_LEGACY_CONFLICT'
const unavailable = 'AG_MCP_PROTECTION_UNAVAILABLE'
const stale = 'AG_MCP_STALE'
const failure = code => new McpLocalError(code, code)
const owns = key => typeof key === 'string' && key.startsWith('mcp-client/')

export function mcpRows(composeEntries, layers) {
  const original = composeEntries(layers).findLast(row => row.id === 'credentials')
  if (!original || original.name !== '@deepseek-ai/dsh-credentials-local') return []
  if (original.disabled) return [{ id: 'credentials', disabled: true }]
  return [
    { id: 'credentials', disabled: true },
    {
      insert: [
        {
          id: 'ag-mcp-credentials',
          name: import.meta.url,
          ...(original.config ? { config: original.config } : {})
        }
      ]
    }
  ]
}

// One private endpoint per process. Only the provider below can submit
// requests. Never put the channel in Cordis, a config row or a page RPC.
let access
export function startMcp(peer, ipc = process) {
  if (access) throw failure(stale)
  access = () => Promise.reject(failure(unavailable))
  if (!peer) return
  let channel
  try {
    channel = mcpChannel('host')
  } catch {
    return
  }
  let pending,
    closed = false,
    tail = Promise.resolve()
  const close = () => {
    closed = true
    channel.close()
    ipc.off('message', receive)
    ipc.off('disconnect', close)
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(failure(stale))
      pending = undefined
    }
  }
  function receive(message) {
    if (message?.type === 'stop') return close()
    if (message?.type !== 'ag:mcp-result') return
    if (!pending || message.closed) return close()
    try {
      const result = channel.open(message.frame)
      clearTimeout(pending.timer)
      if (result.error) pending.reject(failure(result.error === stale ? stale : unavailable))
      else pending.resolve(result)
      pending = undefined
    } catch {
      close()
    }
  }
  const send = data =>
    ipc.send({ type: 'ag:mcp-record', ...data }, error => {
      if (error) close()
    })
  try {
    channel.start(peer)
    ipc.on('message', receive)
    ipc.once('disconnect', close)
    send({ hello: channel.hello })
  } catch {
    close()
    return
  }
  access = request => {
    const result = tail.then(
      () =>
        new Promise((resolve, reject) => {
          if (closed || !ipc.connected) return reject(failure(stale))
          pending = { resolve, reject, timer: setTimeout(close, 30000) }
          try {
            send({ frame: channel.seal(request) })
          } catch {
            close()
          }
        })
    )
    tail = result.catch(() => {})
    return result
  }
}

// Retain the pinned provider's reference handling, subscriptions and
// non-MCP records. Inspect legacy record names only. Never import, return,
// replace or erase an old unprotected authorization.
export default class ProtectedCredentials extends LocalCredentialProvider {
  async checkMcp(key) {
    if (this.isClosed()) throw failure(stale)
    if (!access) throw failure(unavailable)
    const base = key.replace(/-client-[a-f0-9]{64}$/, '')
    if (
      (await super.listRecords()).some(
        row =>
          row.key === base ||
          row.key === key ||
          (row.key.startsWith(base + '-client-') && /^[a-f0-9]{64}$/.test(row.key.slice(base.length + 8)))
      )
    )
      throw failure(legacy)
  }
  async readRecord(key) {
    if (!owns(key)) return super.readRecord(key)
    await this.checkMcp(key)
    const { record } = await access({ action: 'read', key })
    await this.checkMcp(key)
    return record
  }
  async describeRecord(key) {
    if (!owns(key)) return super.describeRecord(key)
    const record = await this.readRecord(key)
    return record
      ? { configured: true, kind: record.kind, writable: true }
      : { configured: false, writable: true }
  }
  async listRecords() {
    const rows = await super.listRecords()
    if (!access || this.isClosed()) return rows
    // An unavailable key provider must not disable unrelated credentials.
    const { keys } = await access({ action: 'index' }).catch(() => ({ keys: [] }))
    return rows.concat(
      keys.filter(key => !rows.some(r => r.key === key)).map(key => ({ key, kind: 'grant' }))
    )
  }
  modifyRecord(key, mutate) {
    if (!owns(key)) return super.modifyRecord(key, mutate)
    return this.changeMcp(key, mutate)
  }
  deleteRecord(key) {
    if (!owns(key)) return super.deleteRecord(key)
    return this.changeMcp(key)
  }
  changeMcp(key, mutate) {
    // The pinned refresh callback can itself read a registration. Reads
    // therefore don't join the writer queue or wait on their own caller.
    return this.enqueue(async () => {
      await this.checkMcp(key)
      const { version, record } = await access({ action: 'read', key })
      await this.checkMcp(key)
      if (!mutate && !record) return
      const next = mutate ? await mutate(record) : undefined
      if (mutate && next === undefined) return record
      await this.checkMcp(key)
      await access({ action: mutate ? 'put' : 'remove', key, version, record: next })
      if (this.isClosed()) throw failure(stale)
      this.notifyRecordUpdated(key)
      return next
    })
  }
}
