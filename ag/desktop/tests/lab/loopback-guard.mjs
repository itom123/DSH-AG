// Loaded into the Host with --import by the managed labs. Every TCP
// connection and DNS lookup off loopback is refused before it leaves the
// machine and recorded in the egress file. The DeepSeek web providers use the
// global fetch, so a refused request also records, by label only, which
// planted values it would have carried. One named host can stand in for a
// public page that a loopback server answers.
export function guardSource({ egress, planted, page }) {
  return `import net from 'node:net'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import { appendFileSync } from 'node:fs'
const log = ${JSON.stringify(egress)}
const planted = ${JSON.stringify(planted)}
const page = ${JSON.stringify(page ?? {})}
const local = h => h == null || /^(localhost|::1|\\[::1\\]|127\\.\\d+\\.\\d+\\.\\d+)$/.test(String(h))
const note = entry => appendFileSync(log, JSON.stringify(entry) + '\\n')
const labels = text => Object.keys(planted).filter(k => String(text).includes(planted[k]))
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0]
  let host, port
  if (o && typeof o === 'object') {
    if (o.path) return connect.apply(this, args)
    host = o.host ?? 'localhost'
    port = o.port
    if (host === page.address || host === page.host) {
      o.host = '127.0.0.1'
      o.port = page.port
      delete o.lookup
      return connect.apply(this, args)
    }
  } else if (typeof o === 'number' || /^\\d+$/.test(String(o))) {
    port = Number(o)
    host = typeof args[1] === 'string' ? args[1] : 'localhost'
  }
  if (local(host)) return connect.apply(this, args)
  note({ kind: 'connect', host: String(host), port: Number(port) })
  process.nextTick(() => this.destroy(Object.assign(Error('egress blocked'), { code: 'ECONNREFUSED' })))
  return this
}
const lookup = dns.lookup
dns.lookup = function (hostname, options, callback) {
  if (typeof options === 'function') [callback, options] = [options, {}]
  if (typeof options === 'number') options = { family: options }
  options ??= {}
  if (local(hostname)) return lookup.call(dns, hostname, options, callback)
  if (hostname === page.host) {
    const found = { address: page.address, family: 4 }
    return process.nextTick(() => (options.all ? callback(null, [found]) : callback(null, found.address, 4)))
  }
  note({ kind: 'dns', host: String(hostname) })
  const error = Object.assign(Error('getaddrinfo ENOTFOUND ' + hostname), {
    code: 'ENOTFOUND',
    syscall: 'getaddrinfo',
    hostname
  })
  process.nextTick(() => callback(error))
}
dns.promises.lookup = (hostname, options = {}) =>
  new Promise((done, fail) =>
    dns.lookup(hostname, options, (error, address, family) =>
      error ? fail(error) : done(options.all ? address : { address, family })
    )
  )
for (const name of ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveTxt']) {
  dns[name] = (hostname, ...rest) => {
    note({ kind: 'dns', host: String(hostname) })
    rest.at(-1)?.(Object.assign(Error('DNS blocked'), { code: 'ECONNREFUSED' }))
  }
  dns.promises[name] = async hostname => {
    note({ kind: 'dns', host: String(hostname) })
    throw Object.assign(Error('DNS blocked'), { code: 'ECONNREFUSED' })
  }
}
syncBuiltinESMExports()
// The DeepSeek web providers use the global fetch. Record what a request
// would have carried, by label, and refuse it before any connection.
const realFetch = globalThis.fetch
globalThis.fetch = async function (input, init) {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (local(url.hostname)) return realFetch(input, init)
  let body = ''
  try {
    body = await request.clone().text()
  } catch {}
  const headers = [...request.headers].map(([k, v]) => k + ': ' + v).join('\\n')
  note({
    kind: 'fetch',
    origin: url.origin,
    path: url.pathname,
    headers: [...request.headers.keys()].filter(k => labels(request.headers.get(k)).length).sort(),
    carried: labels(headers + '\\n' + body)
  })
  throw new TypeError('fetch failed', { cause: Object.assign(Error('egress blocked'), { code: 'ECONNREFUSED' }) })
}
`
}
