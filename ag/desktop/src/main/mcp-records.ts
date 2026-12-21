import { randomUUID } from 'node:crypto'
import type { ChildLifetime } from './child-lifetime.ts'
import { mcpChannel } from '../../runtime/ag-ui/mcp-channel.mjs'

const unavailable = { error: 'AG_MCP_PROTECTION_UNAVAILABLE' }
const stale = { error: 'AG_MCP_STALE' }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const address = (key: unknown): key is string =>
  typeof key === 'string' && key.length <= 320 && /^mcp-client\/[a-z][a-z0-9-]*$/.test(key)

// Only the two JSON grant forms written by pinned McpOAuthCredentials.
// DSH additionally validates issuer, endpoint, configured client and scope
// before using a grant. A registration's address includes its endpoint hash.
function valid(key: string, record: unknown) {
  if (
    !object(record) ||
    record.kind !== 'grant' ||
    !object(record.payload) ||
    Object.keys(record).length !== 2 ||
    Buffer.byteLength(JSON.stringify(record)) > 196608
  )
    return false
  const p = record.payload
  if (p.version !== 1 || typeof p.issuer !== 'string') return false
  if (p.type === 'mcp-oauth-client')
    return (
      /-client-[a-f0-9]{64}$/.test(key) &&
      object(p.information) &&
      typeof p.information.client_id === 'string'
    )
  return (
    p.type === 'mcp-oauth-grant' &&
    typeof p.id === 'string' &&
    typeof p.serverUrl === 'string' &&
    typeof p.clientId === 'string' &&
    address(p.clientKey) &&
    p.clientKey.startsWith(key + '-client-') &&
    /^[a-f0-9]{64}$/.test(p.clientKey.slice(key.length + 8)) &&
    object(p.tokens) &&
    typeof p.tokens.access_token === 'string'
  )
}

export type McpBook = Record<string, { version: string; record?: unknown }>
export function validMcpBook(data: unknown): data is McpBook {
  return (
    object(data) &&
    Object.entries(data).every(
      ([key, item]) =>
        address(key) &&
        object(item) &&
        typeof item.version === 'string' &&
        (item.record === undefined || valid(key, item.record))
    )
  )
}
export type McpRecords = (request: unknown) => Promise<unknown>
export type McpScope = (live: () => boolean) => McpRecords

// The scope and file are main-owned. No path, account selector, crypto
// primitive or other kind of DSH credential exists in this protocol.
export function mcpRecords(
  live: () => boolean,
  read: () => Promise<McpBook>,
  write: (book: McpBook) => Promise<void>
): McpRecords {
  let tail = Promise.resolve()
  const run = async (request: unknown) => {
    if (!live()) return stale
    if (!object(request)) return unavailable
    const book = await read()
    if (!live()) return stale
    const { action, key } = request
    if (action === 'index') return { keys: Object.keys(book).filter(k => book[k].record !== undefined) }
    if (!address(key)) return unavailable
    const item = book[key]
    const version = item?.version ?? null
    if (action === 'read') return { version, record: item?.record }
    if (request.version !== version) return stale
    if (action !== 'remove' && (action !== 'put' || !valid(key, request.record))) return unavailable
    // Keep a revision on deletion so a late first write cannot revive it.
    const next = { version: randomUUID(), ...(action === 'put' ? { record: request.record } : {}) }
    await write({ ...book, [key]: next })
    if (!live()) return stale
    const saved = (await read())[key]
    if (!live()) return stale
    return saved?.version === next.version ? { version: saved.version } : unavailable
  }
  return request => {
    const result = tail.then(() => run(request)).catch(() => (live() ? unavailable : stale))
    tail = result.then(() => {})
    return result
  }
}

export function serveMcp(
  proc: {
    on(event: 'message', fn: (message: unknown) => void): void
    off(event: 'message', fn: (message: unknown) => void): void
  },
  lifetime: Pick<ChildLifetime, 'live' | 'send' | 'ended'>,
  scope: McpScope | undefined,
  current: () => boolean
) {
  if (!scope) return
  let channel: ReturnType<typeof mcpChannel>
  try {
    channel = mcpChannel('main')
  } catch {
    return
  }
  let closed = false,
    started = false,
    deadline = 0
  const live = () => !closed && lifetime.live() && current() && performance.now() < deadline
  const access = scope(live)
  const close = () => {
    closed = true
    channel.close()
    proc.off('message', receive)
    lifetime.ended.removeEventListener('abort', close)
  }
  function receive(message: unknown) {
    if (closed || !object(message)) return
    // Only bootstrap can introduce the child peer. No late registration.
    if (!started && (message.type === 'ready' || message.type === 'failed')) return close()
    if (message.type !== 'ag:mcp-record') return
    const abort = () => {
      if (!closed && lifetime.live()) lifetime.send({ type: 'ag:mcp-result', closed: true })
      close()
    }
    try {
      if (!started) {
        channel.start(message.hello)
        started = true
        return
      }
      // One in-flight request. Bound the write admission window inside
      // the Host's 30-second wait, including a stalled key provider.
      if (deadline) return abort()
      deadline = performance.now() + 25000
      if (!live()) return abort()
      const request = channel.open(message.frame)
      void access(request)
        .then(result => {
          if (!live()) return abort()
          deadline = 0
          lifetime.send({ type: 'ag:mcp-result', frame: channel.seal(result) })
        })
        .catch(abort)
    } catch {
      abort()
    }
  }
  proc.on('message', receive)
  lifetime.ended.addEventListener('abort', close, { once: true })
  return channel.hello
}
