import { requireNativeRuntimeAdmission } from '../../runtime/native-safeguards/admission.mjs'
import { language } from '../i18n.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join, dirname } from 'node:path'
import { mkdir, realpath } from 'node:fs/promises'
import { listenLocal } from './loopback.ts'
import { watchHost } from './child-lifetime.ts'
import { serveMcp, type McpScope } from './mcp-records.ts'
import { reserveHostProfile } from './host-profile.ts'
import { OPT_IN_VARIABLE, childEnvironment, parseOptIn, type EnvOptIn } from './host-environment.ts'
import { engineReport, type EngineReport } from './environment-settings.ts'
import { Connection, nonce, object, rejectResponse } from './client.ts'
import { routeModel } from './catalog.ts'
import { parseSubmission } from './route-contract.ts'
import { Problem, issue, issues, type Issue, type Model } from '../shared.ts'
import { HostFailure, hostFailure, pluginCount, type Recovery } from '../startup-recovery.ts'
import type { Runtime } from './engine.ts'
import type { EmployeeRoute } from './managed/route.ts'
import { checksum, workspace } from './files.ts'
import { inspectHost, type QuitWork } from './lifecycle.ts'

export type GroupModels = { id: number; models: Model[] }
export type NativeConfig = {
  mcpScope?: McpScope
  toolLinks?: import('./storage.ts').ToolPreferences
  // Optional integrations for this account's Host, from Workbench.hostEnvironment(). Fixed for the
  // life of the Host: a later change applies at the next start. Absent: launch-option flags only.
  environment?: readonly EnvOptIn[]
  runtime: Runtime
  directory: string
  connection: Connection
  workspace: string
  groups: GroupModels[]
  watchCatalog?: (listener: (id: number) => void) => () => void
  group: number
  model: string
  onUsage: (id: number, status: number) => void
  onExit: () => void
  onStopFailure?: () => void
  opening?: AbortSignal
}

export type HostConfig = Omit<NativeConfig, 'connection'> & { connection: Connection | EmployeeRoute }
type DragResource = { path: string; size: number; sha256: string }
type HostChannel = {
  reviewGraph?: (id: string, group: number, model: string) => void
  attach: (
    process: ChildProcess,
    lifecycle: { stopping: () => boolean; fail: (error: unknown) => void }
  ) => (message: unknown) => boolean
}
export type NativeWindow = {
  origin: string
  directory: string
  resolveDragResource: (address: string, signal: AbortSignal) => Promise<DragResource | null>
  attachChannel: (channel: HostChannel) => () => void
  readonly employeeCatalog?: ReturnType<typeof employeeCatalog>
  updateGroup: (group: GroupModels) => {
    provider: string
    name: string
    models: Model[]
    revision?: string
    generation?: string[]
  }
  credential: string
  /** Turns, jobs, terminals and schedules that stopping the Host would interrupt. */
  inspectQuit: () => Promise<QuitWork>
  close: () => Promise<void>
  /** Resolves when the model route is cut, independently of the Host's exit. */
  readonly streamGrace: Promise<void>
  readonly busy: boolean
  /** Started with optional and third-party plugins paused for this launch. */
  readonly safe: boolean
  /** Added plugins that did not start. A capped count, 0 in a paused launch. */
  readonly failedPlugins: number
  // Names, counts and reason codes only, in memory for the life of this Host.
  readonly environment: EngineReport
}

/**
 * How long a stopping Host may keep a model stream open on its route while it
 * ends its Turns. Then the route cuts the stream, so a Host that hangs while
 * stopping cannot keep a paid generation running.
 */
export const hostStreamGrace = 2000

const employeePath = '/v1/chat/completions'

export function nativeGroups(c: HostConfig) {
  const connection = c.connection
  const providers = new Map<string, GroupModels & { name: string; provider: string; current: () => boolean }>()
  if ('employeeRoute' in connection) {
    connection.check()
    const { groupId: id, catalogVersion, rows } = connection
    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      c.group !== id ||
      c.groups.length !== 1 ||
      c.groups[0].id !== id ||
      !rows.some(m => m.id === c.model)
    )
      throw new Problem('model')
    providers.set(employeePath, {
      id,
      provider: 'ag-' + id,
      name: connection.group,
      models: rows.map(routeModel),
      current: () => !connection.signal.aborted && catalogVersion === connection.catalogVersion
    })
    return providers
  }
  const allowed = connection.wallets()
  for (const group of c.groups) {
    const permitted = allowed.find(g => g.groupId === group.id)
    const current = connection.catalogGuard(group.id, true, 'route')
    if (!permitted?.keyId || !group.models.length) continue
    // DSH also needs this provider for displaying a restored choice. The
    // loopback route remains closed until the Web quote is checked on use.
    if (!current() && (!connection.catalogStatus(group.id).needsVerification ||
        !connection.catalogGuard(group.id, false)() || connection.paused(group.id))) continue
    const key = 'ag-' + group.id
    providers.set('/' + key + '/v1/chat/completions', {
      id: group.id,
      name: permitted.group,
      models: group.models.map(routeModel),
      current,
      provider: key
    })
  }
  if (!providers.get('/ag-' + c.group + '/v1/chat/completions')?.models.some(m => m.id === c.model))
    throw new Problem('model')
  return providers
}

// A Host belongs to one signed assignment for its entire lifetime. Only
// this main-process closure can construct an update. The per-launch key
// goes through init once and is unrelated to the chat proof or web cookie.
export function employeeCatalog(route: EmployeeRoute, signal: AbortSignal) {
  const key = nonce()
  const group = route.groupId
  let accepted: { version: number; revision: string; models: Set<string>; images: Set<string> } | undefined
  // Per Host, never shared with a renderer or a replacement workspace. A
  // stage lives exactly as long as its Product flight, including delegates.
  const stages = new Map<string, (model: string) => boolean>()
  const used = new Set<number>()
  let highest = 0
  const sign = (kind: string, data: unknown) =>
    createHmac('sha256', key).update(JSON.stringify([kind, data])).digest('hex')
  const live = (version: number) =>
    !signal.aborted && !route.signal.aborted && route.groupId === group && route.catalogVersion === version
  const snapshot = () => {
    const version = route.catalogVersion
    const models = route.rows.map(routeModel)
    const record = {
      employee: true,
      provider: 'ag-' + group,
      name: route.group,
      version,
      revision: route.routeRevision,
      models,
      generation: models.length ? route.imageAccess(group) : undefined,
      retryPolicy: route.policy
    }
    if (!live(version) || !Number.isSafeInteger(version) || version < 0 || route.policy.maxRetries !== 0 ||
        !record.revision)
      throw new Problem('catalogChanged')
    return record
  }
  // Publication requires an exact ACK. While a signed superset is in
  // transit, only the previously acknowledged IDs keep their authority.
  const acknowledge = (record: ReturnType<typeof snapshot>) => {
    accepted = {
      version: record.version, revision: record.revision,
      models: new Set(record.models.map(m => m.id)), images: new Set(record.generation)
    }
  }
  const admitted = () => !!accepted && !signal.aborted && !route.signal.aborted &&
    route.groupId === group && route.routeRevision === accepted.revision
  return {
    initial(model: string) {
      route.check()
      const record = snapshot()
      if (accepted !== undefined || !record.models.some(m => m.id === model)) throw new Problem('model')
      acknowledge(record)
      return { ...record, catalogKey: key }
    },
    current: () => !!accepted && live(accepted.version) && admitted(),
    admitted,
    image: (model: unknown) => typeof model === 'string' && admitted() && !!accepted?.images.has(model),
    bindStage(id: string, valid: (model: string) => boolean) {
      if (stages.has(id)) throw new Problem('invalid')
      stages.set(id, valid)
      return () => stages.delete(id)
    },
    // Authenticated loopback only. Match the model parsed from the exact
    // submitted bytes, never a Host-supplied copy of a price or deadline.
    claim(fields: string[] | undefined, model: string) {
      if (fields?.length !== 1 || !accepted?.models.has(model) || !admitted()) return
      const match = /^([1-9]\d{0,15})\.(-|[0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(fields[0])
      if (!match) return
      const [, ordinal, stage, tag] = match
      const sequence = Number(ordinal)
      const { revision } = accepted
      if (
        !Number.isSafeInteger(sequence) ||
        sequence <= highest - 256 ||
        used.has(sequence) ||
        tag !== sign('dispatch', [group, revision, sequence, stage, model])
      )
        return
      // Allow out-of-order arrivals, but never reuse an ordinal. Old entries
      // fall below the window permanently, even across catalogue renewals.
      highest = Math.max(highest, sequence)
      for (const n of used) if (n <= highest - 256) used.delete(n)
      used.add(sequence)
      const check = stage === '-' ? undefined : stages.get(stage)
      if (stage !== '-' && !check) return
      const valid = () =>
        accepted?.revision === revision && accepted.models.has(model) && admitted() &&
        (!check || (stages.get(stage) === check && check(model)))
      if (!valid()) return
      let spent = false
      return () => {
        if (spent) return false
        spent = true
        return valid()
      }
    },
    prepare() {
      const record = snapshot()
      const tag = sign('replace', record)
      return {
        message: { type: 'ag:employee-catalog', record, tag },
        accept(reply: Record<string, unknown>) {
          if (
            !live(record.version) ||
            reply.version !== record.version ||
            reply.provider !== record.provider ||
            reply.receipt !== sign('accepted', tag) ||
            record.revision !== route.routeRevision ||
            tag !== sign('replace', record) ||
            (accepted !== undefined && accepted.version >= record.version)
          )
            throw new Problem('catalogChanged')
          acknowledge(record)
        }
      }
    }
  }
}

// A gateway rate limit is refused before any generation. Mark only that case
// for DSH's bounded retry (runtime/ag-ui/retry.mjs): keep the gateway's own
// Retry-After seconds, or advise 2 seconds when it gave none. Quota, usage cap,
// key, route and service refusals carry no hint and are never retried, nor is
// a refusal the gateway marks `x-should-retry: false`.
export function retryHint(
  status: number,
  reason: Issue,
  header: string | null,
  advice: string | null = null
) {
  if (status !== 429 || reason !== 'rate' || advice?.trim().toLowerCase() === 'false') return undefined
  const value = header?.trim() ?? ''
  if (!value) return '2'
  return /^\d{1,8}$/.test(value) ? String(Math.max(1, Number(value))) : undefined
}
// pi-ai renders the whole error object into DSH's failure text, and dsh-llm
// reads these codes as an exhausted quota in either UI language. The turn then
// ends as QUOTA, which native "Continue generating" does not offer to resend.
export const exhausted: Partial<Record<Issue, string>> = {
  quota: 'insufficient_quota',
  usageLimit: 'usage_limit_reached'
}
// No raw diagnostic crosses the loopback. A stage retains its own approval
// and budget. An explicit refusal to retry also stays terminal.
export function bridgeCode(reason: Issue, stage: boolean, advice: string | null) {
  if (reason !== 'contextOverflow') return exhausted[reason]
  return !stage && (advice == null || advice.trim().toLowerCase() === 'true')
    ? 'context_length_exceeded'
    : undefined
}
export function reject(
  res: ServerResponse,
  status: number,
  message?: string,
  retryAfter?: string,
  code?: string
) {
  if (!res.headersSent)
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(retryAfter ? { 'Retry-After': retryAfter } : {})
    })
  res.end(
    JSON.stringify({
      error: {
        message: message ?? 'AG request unavailable (' + status + ')',
        type: 'gateway_error',
        ...(code ? { code } : {})
      }
    })
  )
}
export async function rejectCompletion(res: ServerResponse, response: Response,
  origin: string, signal: AbortSignal, stage: boolean) {
  const reason = await rejectResponse(response, 'completion', { origin, signal }).catch(error => issue(error))
  const { headers, status } = response
  const advice = headers.get('x-should-retry')
  if (reason === 'reasoningLimitConflict') res.setHeader('x-should-retry', 'false')
  return reject(res, status, issues[reason],
    retryHint(status, reason, headers.get('retry-after'), advice), bridgeCode(reason, stage, advice))
}
async function parse(req: IncomingMessage) {
  const parts: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    if ((bytes += chunk.length) > 32 * 1024 * 1024) throw new Problem('limit')
    parts.push(chunk)
  }
  return parseSubmission(Buffer.concat(parts))
}

// The production managed caller, shared with socket-free admission tests. A
// current row list is deliberately not a prerequisite: the authenticated managed
// handler owns bounded quote renewal and all final model/route checks.
export function employeeChatHandler(c: {
  stopping(): boolean
  admitted(): boolean
  handler(): ReturnType<EmployeeRoute['handler']> | undefined
  start(): void
  finish(status: number): void
}) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('x-should-retry', 'false')
    const managed = c.handler()
    if (c.stopping() || !c.admitted() || !managed ||
        req.method !== 'POST' || req.url !== employeePath) return reject(res, 403)
    c.start()
    try {
      await managed(req, res)
    } finally {
      c.finish(res.statusCode)
    }
  }
}

// The original Desktop host owns its tool protocol. This bridge only
// authenticates AG calls. No web cookies, arbitrary upstream URLs or caller
// headers are forwarded. Each endpoint is bound to one authorised group.
export async function openNative(c: HostConfig, recovery?: Recovery): Promise<NativeWindow> {
  requireNativeRuntimeAdmission('native-workbench')
  const { connection, runtime } = c
  const selected = await workspace(c.workspace)
  const providers = nativeGroups(c)
  const directory = join(
    c.directory,
    'harness',
    'employeeRoute' in connection ? 'employee' : checksum(connection.origin + '\n' + connection.session.owner)
  )
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if ((await realpath(directory)).toLowerCase() !== directory.toLowerCase()) throw new Problem('storage')
  const proof = nonce(),
    credential = nonce()
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, connection.signal, ...(c.opening ? [c.opening] : [])])
  const catalog = 'employeeRoute' in connection ? employeeCatalog(connection, signal) : undefined
  const streamGrace = new Promise<void>(resolve => {
    controller.signal.addEventListener('abort', () => resolve(), { once: true })
  })
  let address = '',
    inflight = 0,
    drained = () => {}
  let host: ReturnType<typeof watchHost> | undefined
  let spawned = false
  let graphReviewer: HostChannel['reviewGraph']
  let release: Awaited<ReturnType<typeof reserveHostProfile>> | undefined
  let stopping: Promise<void> | undefined
  let managed: ReturnType<EmployeeRoute['handler']> | undefined
  const employeeForward = employeeChatHandler({
    stopping: () => !!stopping || signal.aborted,
    admitted: () => !!catalog?.admitted(),
    handler: () => managed,
    start: () => { ++inflight },
    finish: status => {
      if (--inflight === 0) drained()
      if (!stopping && !signal.aborted) c.onUsage(connection.groupId, status)
    }
  })
  async function forward(req: IncomingMessage, res: ServerResponse) {
    if ('employeeRoute' in connection) return employeeForward(req, res)
    const route = providers.get(req.url || '')
    if (
      stopping ||
      signal.aborted ||
      !route ||
      req.method !== 'POST' ||
      req.headers.host !== address ||
      req.headers.origin ||
      req.headers.authorization !== 'Bearer ' + proof ||
      !req.headers['content-type']?.toLowerCase().startsWith('application/json')
    )
      return reject(res, 403)
    const sameGrant = connection.catalogGuard(route.id, false)
    // The catalogue can remain valid while a group is locked. Fence the
    // individual submission across both awaits, never the installed route.
    const admitted = connection.catalogGuard(route.id, true, 'run')
    const reviewer = graphReviewer
    const payload = await parse(req)
    await connection.ensureCatalog(route.id, signal)
    if (stopping || signal.aborted || !route.current() || !admitted()) return reject(res, 403)
    if (
      !route.models.some(m => m.id === payload.model) ||
      !Array.isArray(payload.messages) ||
      payload.stream !== true ||
      (payload.n !== undefined && payload.n !== 1)
    )
      return reject(res, 400)
    const peer = new AbortController()
    // This private loopback header identifies an existing stage. It grants
    // nothing and is never copied into the upstream headers or request body.
    const stage = req.headers['x-ag-graph-stage']
    let refused = false
    const reviewGraph = () => {
      if (stage === undefined) return true
      try {
        if (
          !reviewer ||
          reviewer !== graphReviewer ||
          typeof stage !== 'string' ||
          typeof payload.model !== 'string'
        )
          throw new Problem('graphRoute')
        reviewer(stage, route.id, payload.model)
        return true
      } catch (error) {
        // A retired flight is a local refusal, not an upstream sign-out or
        // usage event. Never relay a channel error or its private identifiers.
        refused = true
        reject(res, 403, issues[issue(error, 'graphRoute')])
        return false
      }
    }
    // Leave the original DSH 300 s idle watchdog in control. This backstop
    // also covers a stuck socket when the upstream adapter is unwinding.
    const timeout = setTimeout(() => peer.abort(), 310000)
    const active = AbortSignal.any([signal, peer.signal])
    res.once('close', () => {
      if (!res.writableFinished) peer.abort()
    })
    ++inflight
    let status = 0
    try {
      if (!reviewGraph()) return
      if (connection.paused(route.id)) {
        refused = true
        return reject(res, 403, issues.keyPaused)
      }
      const access = await connection.access(route.id, false)
      // The body or proof may have been waiting across an entitlement
      // change. Finish an already submitted stream, never start a stale one.
      if (stopping || active.aborted) return reject(res, 403)
      const latest = providers.get(req.url || '')
      if (
        !admitted() ||
        !route.current() ||
        !latest?.current() ||
        connection.paused(route.id) ||
        !latest.models.some(m => m.id === payload.model)
      ) {
        refused = true
        return reject(res, 403, issues.catalogChanged)
      }
      if (!reviewGraph()) return
      const model = latest.models.find(m => m.id === payload.model)
      if (!model || !connection.canUse(route.id, model.id)) {
        refused = true
        res.setHeader('x-should-retry', 'false')
        return reject(res, 403, issues.catalogChanged)
      }
      let body: string
      try {
        body = JSON.stringify(connection.submission(route.id, 'chat', payload, model))
        if (Buffer.byteLength(body) > 32 * 1024 * 1024) throw new Problem('limit')
      } catch (e) {
        refused = true
        res.setHeader('x-should-retry', 'false')
        return reject(res, 403, issues[issue(e, 'catalogChanged')])
      }
      const response = await fetch(connection.origin + '/v1/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal: active,
        headers: {
          Authorization: 'Bearer ' + access,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream'
        },
        body
      })
      status = response.status
      if (!response.ok) {
        // Do not forward upstream response bodies or credentials to DSH.
        return await rejectCompletion(res, response, connection.origin, active, stage !== undefined)
      }
      if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        await response.body?.cancel()
        return reject(res, 502)
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      for await (const chunk of response.body) {
        if (chunk.byteLength) timeout.refresh()
        if (!res.write(chunk)) await once(res, 'drain', { signal: active })
      }
      res.end()
    } catch (error) {
      if (res.headersSent || !(error instanceof Problem)) throw error
      status =
        error.code === 'expired'
          ? 401
          : ['keyPaused', 'noGroup', 'deviceApproval'].includes(error.code)
            ? 403
            : 502
      return reject(res, status, issues[error.code])
    } finally {
      clearTimeout(timeout)
      peer.abort()
      if (!refused && !stopping && !signal.aborted && sameGrant()) c.onUsage(route.id, status)
      if (--inflight === 0) drained()
    }
  }
  const server = createServer({ headersTimeout: 10000, requestTimeout: 30000 }, (req, res) => {
    void forward(req, res).catch(() => {
      if (res.headersSent) res.destroy()
      else reject(res, catalog ? 403 : 502)
    })
  })
  server.maxConnections = 64
  // As upstream's shell does (apps/desktop/src/host-process.ts), ask the Host
  // to stop before its model route closes. DSH then ends a running Turn as
  // interrupted by the shutdown instead of failing it on a cut stream
  // (TRANSPORT), and session-auto-resume keeps it for the person to decide.
  // From the first moment the route starts no new model request, and a
  // stream the Host has not ended within the grace period is cut.
  const stop = () =>
    (stopping ??= Promise.resolve()
      .then(async () => {
        const exit = host?.stop()
        if (host && !host.lifetime.ended.aborted && inflight > 0 && !signal.aborted) {
          const { ended } = host.lifetime
          await new Promise<void>(resolve => {
            const grace = setTimeout(finish, hostStreamGrace)
            function finish() {
              clearTimeout(grace)
              ended.removeEventListener('abort', finish)
              drained = () => {}
              resolve()
            }
            drained = finish
            ended.addEventListener('abort', finish, { once: true })
          })
        }
        controller.abort()
        server.close()
        server.closeAllConnections()
        if (spawned && !(await exit)) throw new Problem('engine')
        // No child was created, or this owner verified the receipt, exit and
        // close. No event on its own, even a late zero, can free the profile.
        await release?.()
      })
      .catch(() => {
        controller.abort()
        c.onStopFailure?.()
        throw new Problem('engine')
      }))
  // Event callbacks cannot await close. Keep the original rejected promise
  // for the owner, including callers that join an already-running shutdown.
  const backgroundStop = () => void stop().catch(() => {})
  try {
    if (signal.aborted) throw new Problem('cancelled')
    const reservation = await reserveHostProfile(directory)
    release = reservation
    if (signal.aborted) throw new Problem('cancelled')
    const port = await listenLocal(server, signal)
    address = '127.0.0.1:' + port
    if ('employeeRoute' in connection) managed = connection.handler(port, proof, signal, catalog!.claim)
    // Allowlisted, never inherited: no CC Switch, API keys, Electron flags, NODE_OPTIONS, browser
    // profiles or the system's standalone DSH_HOME reach this account. host-environment.ts lists
    // what is passed (tool PATH, PowerShell modules, machine facts) and the optional integrations:
    // the AG_DESKTOP_HOST_ENV flags plus this account's confirmed personal choices.
    const optIn = catalog
      ? new Set<EnvOptIn>()
      : c.environment
        ? new Set(c.environment)
        : parseOptIn(process.env[OPT_IN_VARIABLE])
    const built = await childEnvironment({
      profile: 'native',
      signal,
      optIn,
      overrides: {
        DSH_HOME: directory,
        DSH_AGENTS_HOME: join(directory, 'agents'),
        DSH_TELEMETRY_MODE: 'DISABLED',
        DSH_CLIENT_VERSION: '0.3.0-rc.1'
      }
    })
    const { env } = built
    const environment = engineReport(optIn, built)
    if (signal.aborted) throw new Problem('cancelled')
    const initial = 'employeeRoute' in connection
      ? [catalog!.initial(c.model)]
      : Array.from(providers.values(), ({ id, name, provider, models }) => ({
          revision: connection.catalogStatus(id).routeRevision ?? connection.catalogStatus(id).revision,
          generation: connection.imageAccess(id),
          name,
          provider,
          models
        }))
    const proc = spawn(runtime.node, ['--expose-internals', join(dirname(runtime.worker), 'host.mjs')], {
      cwd: directory,
      env,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    })
    spawned = true
    host = watchHost(proc)
    const { lifetime } = host
    const mcpPeer = recovery === 'safe' ? undefined :
      serveMcp(proc, lifetime, c.mcpScope, () => !signal.aborted && !stopping)
    let ready = false
    lifetime.ended.addEventListener(
      'abort',
      () => {
        if (!stopping) {
          backgroundStop()
          if (ready) c.onExit()
        }
      },
      { once: true }
    )
    signal.addEventListener('abort', backgroundStop, { once: true })
    let safe = false,
      failedPlugins = 0
    const origin = await new Promise<string>((resolve, reject) => {
      // Only allowlisted reports cross from the Host. A spawn error, crash or
      // closed channel before `ready` counts as an unexpected exit.
      const fail = (failure?: unknown) => {
        dispose()
        reject(failure instanceof HostFailure ? failure : new HostFailure('exited', recovery === 'safe'))
      }
      const timeout = setTimeout(() => fail(new HostFailure('timeout', recovery === 'safe')), 60000)
      const receive = (message: unknown) => {
        const data = object(message)
        if (
          data.type === 'ready' &&
          typeof data.url === 'string' &&
          /^http:\/\/127\.0\.0\.1:[1-9]\d{2,4}$/.test(data.url) &&
          new URL(data.url).origin === data.url
        ) {
          dispose()
          ready = true
          safe = recovery === 'safe' && data.safe === true
          failedPlugins = safe ? 0 : pluginCount(data.plugins)
          resolve(data.url)
        } else if (data.type === 'failed') fail(hostFailure(data, recovery))
      }
      const dispose = () => {
        clearTimeout(timeout)
        proc.off('message', receive)
        lifetime.ended.removeEventListener('abort', fail)
        signal.removeEventListener('abort', fail)
      }
      proc.on('message', receive)
      lifetime.ended.addEventListener('abort', fail, { once: true })
      if (signal.aborted || !lifetime.live()) return fail()
      signal.addEventListener('abort', fail, { once: true })
      lifetime.send({
        type: 'init',
        mcpPeer,
        language: language(),
        toolLinks: catalog ? undefined : c.toolLinks,
        proof,
        credential: undefined,
        // An older Host requires a top-level secret. It must reject this
        // init before it can use the profile without a Host-owned lock.
        profile: { id: reservation.id, secret: credential },
        route: 'http://' + address,
        primary: 'ag-' + c.group,
        model: c.model,
        recovery,
        workspace: selected,
        providers: initial
      })
    })
    if (signal.aborted || stopping || !lifetime.live()) throw new HostFailure('exited', recovery === 'safe')
    let serial = 0
    function resolveDragResource(address: string, cancel: AbortSignal): Promise<DragResource | null> {
      const requestId = ++serial
      const interrupted = AbortSignal.any([signal, cancel, AbortSignal.timeout(12000)])
      return new Promise((resolve, reject) => {
        const done = (result: DragResource | null, failed = false) => {
          proc.off('message', receive)
          interrupted.removeEventListener('abort', abort)
          if (failed) reject(new Error('Desktop resource unavailable'))
          else resolve(result)
        }
        const abort = () => {
          if (!stopping && lifetime.live()) proc.send({ type: 'file-drag-cancel', requestId }, () => {})
          done(null, true)
        }
        function receive(message: unknown) {
          const data = object(message)
          if (data.type !== 'file-drag-resource' || data.requestId !== requestId) return
          if (stopping || interrupted.aborted || !lifetime.live()) return done(null, true)
          if (data.error) return done(null, true)
          if (data.resource === null) return done(null)
          const record = object(data.resource)
          if (
            typeof record.path !== 'string' ||
            typeof record.size !== 'number' ||
            !Number.isSafeInteger(record.size) ||
            record.size < 0 ||
            typeof record.sha256 !== 'string' ||
            !/^[a-f0-9]{64}$/.test(record.sha256)
          )
            return done(null, true)
          done({ path: record.path, size: record.size, sha256: record.sha256 })
        }
        if (stopping || interrupted.aborted || !lifetime.live()) return done(null, true)
        proc.on('message', receive)
        interrupted.addEventListener('abort', abort, { once: true })
        proc.send({ type: 'file-drag-resource', address, requestId }, error => {
          if (error) done(null, true)
        })
      })
    }
    function attachChannel(channel: HostChannel) {
      if (stopping || signal.aborted || !lifetime.live()) throw new Problem('engine')
      // Product owns review. Other channels (including shared textures)
      // only listen for messages. Binding gives each attachment a new
      // identity even if the same channel object is later attached again.
      const reviewer = 'employeeRoute' in connection ? undefined : channel.reviewGraph?.bind(channel)
      if (reviewer) {
        if (graphReviewer) throw new Problem('busy')
        graphReviewer = reviewer
      }
      let handler: ReturnType<HostChannel['attach']> | undefined
      const detach = () => {
        if (reviewer && graphReviewer === reviewer) graphReviewer = undefined
        if (handler) {
          proc.off('message', handler)
          handler = undefined
        }
      }
      try {
        handler = channel.attach(proc, {
          stopping: () => !!stopping,
          fail: () => {
            if (!stopping) {
              backgroundStop()
              c.onExit()
            }
          }
        })
        proc.on('message', handler)
        return detach
      } catch (error) {
        detach()
        throw error
      }
    }
    function updateGroup(group: GroupModels) {
      if (stopping || signal.aborted || !lifetime.live()) throw new Problem('engine')
      if ('employeeRoute' in connection) throw new Problem('noGroup')
      const access = connection.wallets().find(g => g.groupId === group.id)
      const provider = 'ag-' + group.id
      // A newer consent may leave a group out. Only its removal is published.
      if (
        !access &&
        !signal.aborted &&
        !group.models.length &&
        providers.delete('/' + provider + '/v1/chat/completions')
      )
        return { id: group.id, provider, name: '', models: [] }
      if (!access || signal.aborted || (!access.keyId && group.models.length)) throw new Problem('noGroup')
      const entry = {
        id: group.id,
        provider,
        name: access.group,
        models: group.models.map(routeModel),
        revision: connection.catalogStatus(group.id).routeRevision ?? connection.catalogStatus(group.id).revision,
        generation: connection.imageAccess(group.id)
      }
      providers.set('/' + provider + '/v1/chat/completions', {
        ...entry,
        current: connection.catalogGuard(group.id, true, 'route')
      })
      return entry
    }
    return {
      origin,
      credential,
      close: stop,
      streamGrace,
      inspectQuit: () =>
        stopping ? Promise.reject(new Problem('engine')) : inspectHost(proc, ++serial, signal),
      directory,
      resolveDragResource,
      attachChannel,
      employeeCatalog: catalog,
      updateGroup,
      safe,
      failedPlugins,
      environment,
      get busy() {
        return inflight > 0
      }
    }
  } catch (error) {
    // Startup failures have their own allowlisted report (including expected
    // non-zero exits). Wait for rollback without masking that report.
    await stop().catch(() => {})
    throw error
  }
}
