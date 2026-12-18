// Installed only in disposable lab contexts. Observe the actual Node
// ChildProcess construction boundary, including execFile and cross-spawn.
// Never send a signal, consult a process list or adopt a pre-existing child.
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { bounded } from './owned-process.mjs'

export function nestedImport(policy) {
  const url = new URL('./owned-process-preload.mjs', import.meta.url)
  const launch = randomUUID()
  url.searchParams.set('lab', JSON.stringify({ policy, launch }))
  return { url: url.href, launch }
}

function allowed(policy, file, args) {
  if (typeof file !== 'string' || !Array.isArray(args) || args[0] !== file) return false
  if (policy.speech && file === policy.speech)
    return args.length === 1 || (args.length === 2 && args[1] === '--voices')
  if (!policy.work || file !== policy.node || args[1] !== join(import.meta.dirname, 'mcp-search-fixture.mjs'))
    return false
  const logs = args.slice(2)
  if (logs.some(path => dirname(path) !== policy.work)) return false
  if (!logs.length) return true
  if (logs.length === 1) return /^mcp-calls(?:-6)?\.jsonl$/.test(basename(logs[0]))
  return (
    logs.length === 2 &&
    /^(?:settings|fixture|solo)\.jsonl$/.test(basename(logs[0])) &&
    logs[1] === logs[0].slice(0, -6) + '.trace.jsonl'
  )
}

export function observeHelpers(prototype, policy, notify = () => {}) {
  const original = prototype.spawn
  const active = new Set()
  const seen = new WeakSet()
  let count = 0,
    invalid = false,
    sealed = false
  function spawn(options) {
    const { file, args } = options
    // The reader-migration dummy is deliberately unavailable. It is never
    // an executable and must not fall through to an OS shell.
    if (policy.placeholder && file === policy.placeholder && args?.length === 2 && args[1] === '--voices')
      throw Error('Fixture voices unavailable')
    if (
      sealed ||
      invalid ||
      seen.has(this) ||
      options.shell ||
      options.detached ||
      !allowed(policy, file, args) ||
      options.envPairs?.some(pair => /^(?:NODE_OPTIONS|NODE_PATH|AG_DESKTOP_HOST_ENV)=.+/i.test(pair))
    ) {
      invalid = true
      throw Error('Refused unexpected nested helper')
    }
    seen.add(this)
    const operation = Promise.withResolvers()
    const record = {
      child: this,
      operation,
      abort: false,
      synthesis: file === policy.speech && args.length === 1
    }
    count++
    active.add(record)
    const change = () => {
      if (!sealed) notify({ count, pending: active.size })
    }
    let exit,
      closed = false
    this.on('error', error => {
      if (!record.abort || error?.code !== 'ABORT_ERR') invalid = true
    })
    this.on('exit', (code, signal) => {
      if (
        exit ||
        closed ||
        this.exitCode !== code ||
        this.signalCode !== signal ||
        !(record.abort
          ? code === null && signal === 'SIGTERM'
          : code === 0 && signal === null && !this.killed)
      )
        invalid = true
      exit = { code, signal }
    })
    this.on('close', (code, signal) => {
      if (closed || !exit || exit.code !== code || exit.signal !== signal) invalid = true
      closed = true
      active.delete(record)
      operation.resolve()
      change()
    })
    try {
      const status = original.call(this, options)
      if (status !== 0) invalid = true
      change()
      return status
    } catch (error) {
      invalid = true
      throw error
    }
  }
  prototype.spawn = spawn
  return {
    snapshot: () => ({ count, pending: active.size, clean: !invalid && active.size === 0 }),
    seal() {
      sealed = true
      return this.snapshot()
    },
    armAbort() {
      if (!policy.speech || active.size !== 1 || invalid || sealed)
        throw Error('No unique synthesis to cancel')
      const [record] = active
      if (
        !record.synthesis ||
        record.abort ||
        record.child.exitCode !== null ||
        record.child.signalCode !== null ||
        record.child.killed
      )
        throw Error('Synthesis already ended')
      record.abort = true
    },
    async drain() {
      await bounded(Promise.all([...active].map(r => r.operation.promise)), 5000, 'Unconfirmed helper exit')
      if (invalid || active.size) throw Error('Unconfirmed helper exit')
    },
    restore() {
      if (prototype.spawn !== spawn || active.size || invalid) throw Error('Nested observation unconfirmed')
      prototype.spawn = original
    }
  }
}
