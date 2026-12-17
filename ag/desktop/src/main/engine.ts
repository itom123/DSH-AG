import { requireNativeRuntimeAdmission } from '../../runtime/native-safeguards/admission.mjs'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { watchChild, type ChildLifetime } from './child-lifetime.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { Problem, issue, type Artifact, type Model, type Phase } from '../shared.ts'
import { Connection, nonce, object, rejectResponse } from './client.ts'
import { routeModel } from './catalog.ts'
import { parseSubmission } from './route-contract.ts'
import { listenLocal } from './loopback.ts'
import { childEnvironment, type EnvOptIn } from './host-environment.ts'
import { answerText } from './answer.ts'
import { sdkRequestBytes } from '../task-history.ts'
import { draft, type Block } from './files.ts'
import { requestDetail, rootStamp, validateAnswers, type ToolSet } from './workspace.ts'
import type { Question, Questions, StepAudit } from '../shared.ts'
import { requestLimit } from '../workspace.ts'
import type { RunContext } from '../memory.ts'
import type { DocumentRequest } from '../document.ts'
import type { TuningBook } from '../capabilities.ts'
import { sdkModel } from './sdk-model.ts'

export type Runtime = { node: string; worker: string; scratch: string }
export type Options = {
  runtime: Runtime
  tools?: ToolSet
  stageLabel?: string
  connection: Connection
  currentCatalog?: () => boolean
  context?: RunContext
  // The account's optional integrations for a tool turn. Absent: launch-option flags only.
  environment?: readonly EnvOptIn[]
  wallet?: number
  model: Model
  // Main-owned snapshot of persisted group/model preferences for this run.
  tuning?: TuningBook
  blocks: Block[]
  document?: DocumentRequest
  stage?: {
    row?: import('../shared.ts').WorkflowTrace['stages'][number]
    brief: string
    final: boolean
    limit: number
    id?: string
    inputOnly?: true
    delegated?: (count: number, models?: string[], audit?: StepAudit) => void
  }
  signal: AbortSignal
  phase: (stage: Phase, step: number) => void
  delta: (value: string) => void
  onWorkerStopFailure?: () => void
}
type Result = { answer: string; drafts: Artifact[] }

// The legacy SDK worker's launch context. A tool turn gets the account's integrations through
// host-environment.ts. A chat-only turn keeps its fixed minimal environment: the helper ignores
// every opt-in for it.
export function workerRequest(o: Pick<Options, 'tools' | 'environment'>, home: string) {
  return {
    profile: o.tools ? ('sdk-tools' as const) : ('sdk-chat' as const),
    home,
    ...(o.environment ? { optIn: new Set(o.environment) } : {})
  }
}

// The UI may suppress a file request. Neither a model nor a previous workflow
// stage can enable a tool or carry it forward to a different turn.
function documentFor(o: Options) {
  return o.stage && !o.stage.final ? undefined : o.document
}

function proposal(o: Options, name: unknown, body: unknown) {
  const format = documentFor(o)
  if (!format) throw new Problem('protocol')
  const file = draft(name, body)
  // The user chooses the target format. A text-only provider may propose
  // Markdown as the source of a requested PDF. Never accept binary input.
  const ext = extname(file.name)
  if (format === 'file' || ext.toLowerCase() === '.' + format) return file
  return draft(basename(file.name, ext) + '.' + format, file.body)
}

// Only these two checks on the local pre-fetch path can establish that
// the first model request never left. A workflow may already have spent.
type WireStep = { step: number; staged: boolean }
export function checkRequestBytes(bytes: number, wire?: WireStep) {
  if (bytes > sdkRequestBytes)
    throw new Problem(wire?.step === 1 && wire.staged === false ? 'firstRequestSize' : 'requestSize')
}

export async function readSdkRequest(req: AsyncIterable<Buffer>, wire?: WireStep) {
  const chunks: Buffer[] = []
  let count = 0
  for await (const item of req) {
    count += item.length
    checkRequestBytes(count, wire)
    chunks.push(item)
  }
  return parseSubmission(Buffer.concat(chunks))
}

// Bound a single upstream response by its existing transport allowance.
// This is not a model token budget or an authorization for another request.
const responseBytes = 8 * 1024 * 1024
const frameUnits = 131072

// One worker serves one turn. No fragment can complete a turn by itself.
// Join before filtering, since a private delimiter can cross any boundary.
export class WorkerReply {
  #parts: string[] = []
  #units = 0
  #done = false
  receive(message: Record<string, unknown>) {
    if (this.#done) throw new Problem('protocol')
    if (message.type === 'answer-part') {
      const value = message.text
      if (message.index !== this.#parts.length || typeof value !== 'string' ||
          !value.length || value.length > frameUnits || this.#units !== this.#parts.length * frameUnits)
        throw new Problem('protocol')
      this.#units += value.length
      if (this.#units > responseBytes) throw new Problem('limit')
      this.#parts.push(value)
      return
    }
    if (message.type !== 'done') throw new Problem('protocol')
    this.#done = true
    if (!this.#parts.length) {
      if (typeof message.answer !== 'string' || message.answer.length > frameUnits ||
          message.parts !== undefined || message.units !== undefined) throw new Problem('protocol')
      return answerText(message.answer)
    }
    if (message.answer !== undefined || this.#units <= frameUnits ||
        this.#units !== message.units || this.#parts.length !== message.parts)
      throw new Problem('partial')
    const value = this.#parts.join('')
    this.#parts.length = 0
    if (Buffer.byteLength(value) > responseBytes) throw new Problem('limit')
    return answerText(value)
  }
}

// The SDK emits assistant/message only when a model step ends. Observe text
// deltas without rewriting the upstream SSE bytes or displaying hidden reasoning.
export class StreamCheck {
  #decoder = new TextDecoder('utf-8', { fatal: true })
  #tail = ''
  #bytes = 0
  #finished = false
  #end = false
  #closed = false
  #content = ''
  #output: (value: string) => void
  #activity?: () => void
  #allowTools: boolean
  constructor(output: (value: string) => void, activity?: () => void, allowTools = false) {
    this.#allowTools = allowTools
    this.#output = output
    this.#activity = activity
  }
  push(bytes: Uint8Array) {
    if (this.#closed) throw new Problem('protocol')
    this.#bytes += bytes.byteLength
    if (this.#bytes > responseBytes) throw new Problem('limit')
    const lines = (this.#tail + this.#decoder.decode(bytes, { stream: true })).split('\n')
    this.#tail = lines.pop() || ''
    if (this.#tail.length > 512 * 1024) throw new Problem('limit')
    for (const line of lines) this.#line(line.trim())
  }
  #line(line: string) {
    if (!line.startsWith('data:')) return
    const value = line.slice(5).trim()
    if (this.#end) throw new Problem('protocol')
    if (value === '[DONE]') {
      if (!this.#finished) throw new Problem('partial')
      this.#end = true
      return
    }
    if (value.length > 512 * 1024) throw new Problem('protocol')
    const data = object(JSON.parse(value))
    if (data.error || !Array.isArray(data.choices)) throw new Problem('partial')
    const choice = object(data.choices[0])
    const delta = object(choice.delta)
    if (choice.finish_reason === 'length') throw new Problem('limit')
    if (this.#finished && data.choices.length) throw new Problem('partial')
    if (choice.finish_reason != null && choice.finish_reason !== 'stop' &&
        choice.finish_reason !== 'tool_calls') throw new Problem('partial')
    if (
      !this.#allowTools &&
      (choice.finish_reason === 'tool_calls' ||
        delta.function_call ||
        (delta.tool_calls != null && (!Array.isArray(delta.tool_calls) || delta.tool_calls.length)))
    )
      throw new Problem('protocol')
    const part = delta.content
    if (typeof part === 'string' && part) {
      if (!this.#content) this.#activity?.()
      this.#content += part
    }
    if (choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls') this.#finished = true
  }
  get closing() {
    return this.#finished || this.#end
  }
  finish() {
    if (this.#closed) throw new Problem('protocol')
    this.#closed = true
    this.#line((this.#tail + this.#decoder.decode()).trim())
    if (!this.#finished || !this.#end) throw new Problem('partial')
    const safe = answerText(this.#content)
    if (safe) this.#output(safe)
  }
}

// Only the selected SDK process can submit requests to this capability.
// In workspace mode its own active registry is authoritative and may change
// between turns (MCP, skills, plans and dynamically loaded tools).
function toolName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !/[\s\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/.test(value)
  )
}
function requestId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)
}
function requestInfo(o: Options, request: Record<string, unknown>) {
  const { id, tool } = request
  if (!o.tools || !toolName(tool) || !requestId(id)) throw new Problem('protocol')
  const args = object(request.args)
  return {
    id,
    tool,
    ...requestDetail(tool, args, o.tools.folder, request.reason),
    model: o.model.id,
    stage: o.stageLabel
  }
}
function questions(o: Options, request: Record<string, unknown>): Questions {
  const { id, questions } = request
  if (
    !o.tools ||
    !requestId(id) ||
    !Array.isArray(questions) ||
    !questions.length ||
    questions.length > 32 ||
    JSON.stringify(questions).length > 180000
  )
    throw new Problem('protocol')
  const items = questions.map((raw): Question => {
    const q = object(raw)
    if (
      typeof q.id !== 'string' ||
      !q.id ||
      typeof q.question !== 'string' ||
      !q.question ||
      (q.options !== undefined && !Array.isArray(q.options))
    )
      throw new Problem('protocol')
    return {
      id: q.id,
      question: q.question,
      multiSelect: q.multiSelect === true,
      header: typeof q.header === 'string' ? q.header : undefined,
      detail: typeof q.detail === 'string' ? q.detail : undefined,
      options: Array.isArray(q.options)
        ? q.options.map(raw => {
            const choice = object(raw)
            if (typeof choice.label !== 'string') throw new Problem('protocol')
            return {
              label: choice.label,
              description: typeof choice.description === 'string' ? choice.description : undefined
            }
          })
        : undefined
    }
  })
  if (new Set(items.map(x => x.id)).size !== items.length) throw new Problem('protocol')
  return { id, model: o.model.id, stage: o.stageLabel, items }
}
export async function authorizeTool(o: Options, request: Record<string, unknown>, signal: AbortSignal) {
  const { tools } = o
  if (!tools || signal.aborted || (await rootStamp(tools.folder)) !== tools.stamp) throw new Problem('access')
  const permitted = await tools.decide(requestInfo(o, request), signal)
  return permitted && !signal.aborted && (await rootStamp(tools.folder)) === tools.stamp
}

export async function forwardSdkRequest(
  req: IncomingMessage,
  res: ServerResponse,
  o: Options,
  home: string,
  signal: AbortSignal,
  step: number
) {
  const wire = { step, staged: o.stage !== undefined }
  const data = await readSdkRequest(req, wire)
  const declarations = data.tools ?? []
  if (
    data.model !== o.model.id ||
    data.stream !== true ||
    !Array.isArray(data.messages) ||
    !Array.isArray(declarations) ||
    (data.n !== undefined && data.n !== 1)
  )
    throw new Problem('protocol')
  const permitted = declarations.map(t => object(object(t).function).name)
  if (
    !permitted.every(toolName) ||
    new Set(permitted).size !== permitted.length ||
    (!documentFor(o) && permitted.includes('draft_document'))
  )
    throw new Problem('protocol')
  if (
    !o.tools &&
    (permitted.length !== Number(!!documentFor(o)) || permitted.some(name => name !== 'draft_document'))
  )
    throw new Problem('protocol')
  if (o.tools && (await rootStamp(o.tools.folder)) !== o.tools.stamp) throw new Problem('access')
  // The runtime can start the next model step before its tool notification
  // reaches the parent. Validate the actual prior calls before any new spend.
  let calls = 0,
    drafts = 0
  for (const message of data.messages) {
    const m = object(message)
    if (m.role !== 'assistant' || m.tool_calls === undefined) continue
    if ((!o.tools && !permitted.length) || !Array.isArray(m.tool_calls)) throw new Problem('protocol')
    for (const call of m.tool_calls) {
      if (++calls > (o.tools ? 32 : 3)) throw new Problem('limit')
      const fn = object(object(call).function)
      if (
        !toolName(fn.name) ||
        (!o.tools && !permitted.includes(fn.name)) ||
        typeof fn.arguments !== 'string'
      )
        throw new Problem('protocol')
      if (fn.name !== 'draft_document') continue
      if (++drafts > 3) throw new Problem('limit')
      try {
        const args = object(JSON.parse(fn.arguments))
        proposal(o, args.name, args.body)
      } catch {
        throw new Problem('file')
      }
    }
  }
  // The SDK includes a current-directory reminder. Never disclose a local
  // account name or temporary path to the model.
  const encoded = JSON.stringify(data)
  let masked = encoded
    .replaceAll(JSON.stringify(JSON.stringify(home)).slice(3, -3), '[local session]')
    .replaceAll(JSON.stringify(home).slice(1, -1), '[local session]')
    .replaceAll(home.replaceAll('\\', '/'), '[local session]')
  if (o.tools) {
    const folder = o.tools.folder
    masked = masked
      .replaceAll(JSON.stringify(JSON.stringify(folder)).slice(3, -3), '.')
      .replaceAll(JSON.stringify(folder).slice(1, -1), '.')
      .replaceAll(folder.replaceAll('\\', '/'), '.')
  }
  if (signal.aborted) throw new Problem('cancelled')
  checkRequestBytes(Buffer.byteLength(masked), wire)
  if (o.connection.paused(o.wallet)) throw new Problem('keyPaused')
  const current = o.currentCatalog ?? o.connection.catalogGuard(o.wallet, true, 'run')
  await o.connection.ensureCatalog(o.wallet, signal)
  const access = await o.connection.access(o.wallet, false)
  const group = o.wallet ?? o.connection.session.account.groupId
  const latest = await o.connection.models(signal, group)
  if (signal.aborted || res.destroyed) throw new Problem('cancelled')
  if (!current() || o.connection.paused(o.wallet)) throw new Problem('catalogChanged')
  const model = sdkModel(latest, group, o.model.id, o.tuning)
  masked = JSON.stringify(o.connection.submission(group, 'chat', parseSubmission(Buffer.from(masked)), model))
  checkRequestBytes(Buffer.byteLength(masked), wire)
  const peer = new AbortController()
  // The SDK and task lifecycle can still stop earlier. This is just the
  // socket fallback for DSH's idle watchdog, never a turn-wide deadline.
  const deadline = setTimeout(() => peer.abort(), 310000)
  const active = AbortSignal.any([signal, peer.signal])
  res.on('close', () => {
    if (!res.writableFinished) peer.abort()
  })
  let started = false
  try {
    const upstream = await fetch(o.connection.origin + '/v1/chat/completions', {
      method: 'POST',
      signal: active,
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + access,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body: masked
    })
    if (!upstream.ok) return await rejectResponse(upstream, 'completion', { origin: o.connection.origin, signal: active })
    if (!upstream.headers.get('content-type')?.includes('text/event-stream') || !upstream.body) {
      await upstream.body?.cancel()
      throw new Problem('protocol')
    }
    started = true
    const check = new StreamCheck(
      o.delta,
      () => {
        if (!active.aborted && (!o.stage || o.stage.final)) o.phase('responding', step)
      },
      permitted.length > 0
    )
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    // pi-ai can close as soon as it sees the terminal event. Hold that
    // suffix until end-of-stream checks finish so a normal close cannot
    // race the usage trailer or hide an interrupted transfer.
    const suffix: Uint8Array[] = []
    for await (const chunk of upstream.body) {
      if (chunk.byteLength) deadline.refresh()
      check.push(chunk)
      if (check.closing) {
        suffix.push(chunk)
        continue
      }
      if (!res.write(chunk)) await once(res, 'drain', { signal: active })
    }
    if (signal.aborted) throw new Problem('cancelled')
    if (peer.signal.aborted) throw new Problem('partial')
    check.finish()
    res.end(Buffer.concat(suffix))
  } catch (e) {
    if (e instanceof Problem) throw e
    throw new Problem(peer.signal.aborted ? 'timeout' : started ? 'partial' : 'offline')
  } finally {
    clearTimeout(deadline)
    peer.abort()
  }
}

export async function execute(o: Options): Promise<Result> {
  requireNativeRuntimeAdmission('sdk-turn')
  const { runtime, connection } = o
  const currentCatalog = o.currentCatalog ?? connection.catalogGuard(o.wallet, true, 'run')
  if (!currentCatalog()) throw new Problem('catalogChanged')
  const group = o.wallet ?? connection.session.account.groupId
  const latest = await connection.models(o.signal, group)
  if (!currentCatalog()) throw new Problem('catalogChanged')
  o = { ...o, model: sdkModel(latest, group, o.model.id, o.tuning) }
  if (!connection.canUse(o.wallet, o.model.id, o.tools || o.document || o.stage ? 'tools' : 'chat'))
    throw new Problem('modelUnavailable')
  const limit = o.stage?.limit ?? requestLimit(undefined, !!o.tools, true, !!o.document)
  if (!Number.isInteger(limit) || limit < 1 || limit > (o.tools ? 10 : 4)) throw new Problem('limit')
  const root = await realpath(runtime.scratch)
  const home = await mkdtemp(join(root, 'ag-turn-'))
  const controller = new AbortController()
  const signal = AbortSignal.any([
    o.signal,
    connection.signal,
    controller.signal,
    AbortSignal.timeout((o.tools ? 15 : 5) * 60 * 1000)
  ])
  const proof = nonce()
  let host = ''
  let steps = 0
  let inflight = false
  let failure: Problem | undefined
  let worker: ChildLifetime | undefined
  const proposals: Artifact[] = []
  const fail = (e: unknown) => {
    failure ??= new Problem(issue(e, 'engine'))
    controller.abort()
  }
  const endpoint = createServer(
    { requestTimeout: 10000, headersTimeout: 6000, maxHeaderSize: 8192 },
    (req, res) => {
      if (
        req.method !== 'POST' ||
        req.url !== '/v1/chat/completions' ||
        req.headers.host !== host ||
        req.headers.authorization !== 'Bearer ' + proof ||
        req.headers.origin ||
        signal.aborted
      ) {
        res.writeHead(403).end()
        return
      }
      if (inflight || steps >= limit) {
        res.writeHead(429).end()
        fail(new Problem('limit'))
        return
      }
      inflight = true
      o.phase('thinking', ++steps)
      void forwardSdkRequest(req, res, { ...o, currentCatalog }, home, signal, steps)
        .catch(e => {
          fail(e)
          if (!res.headersSent) res.writeHead(502)
          res.end()
        })
        .finally(() => {
          inflight = false
        })
    }
  )
  endpoint.maxConnections = 4
  try {
    if (signal.aborted) throw new Problem('cancelled')
    host = '127.0.0.1:' + (await listenLocal(endpoint, signal))
    // A private profile, never the desktop's own variables. Only a tool-enabled turn gets a
    // command PATH. See host-environment.ts for what the worker is and is not given.
    const { env } = await childEnvironment({ ...workerRequest(o, home), signal })
    if (signal.aborted) throw new Problem('cancelled')
    const child = spawn(runtime.node, ['--expose-internals', runtime.worker], {
      cwd: home,
      env,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    })
    const lifetime = (worker = watchChild(child))
    let answer: string | undefined
    const reply = new WorkerReply()
    {
      function abort() {
        if (!lifetime.live()) return lifetime.fail()
        lifetime.arm(8000)
        lifetime.send({ type: 'stop' })
      }
      signal.addEventListener('abort', abort, { once: true })
      const pending = new Map<string, AbortController>()
      let queue = Promise.resolve()
      let attempts = 0
      const receive = (value: unknown) => {
        if (signal.aborted || lifetime.ended.aborted) return
        const msg = object(value)
        if (msg.type === 'action') {
          try {
            o.tools?.observe?.(requestInfo(o, msg))
          } catch (error) {
            fail(error)
          }
        }
        if (msg.type === 'withdraw' && typeof msg.id === 'string') pending.get(msg.id)?.abort()
        if (msg.type === 'request' || msg.type === 'question') {
          const id = msg.id
          if (!requestId(id) || pending.has(id) || ++attempts > 64) {
            fail(new Problem('protocol'))
            return
          }
          const controller = new AbortController()
          pending.set(id, controller)
          const waiting = AbortSignal.any([signal, controller.signal])
          queue = queue
            .then(async () => {
              if (waiting.aborted || !lifetime.live()) return
              let choice
              if (msg.type === 'question') {
                const form = questions(o, msg)
                const answers = await o.tools?.question?.(form, waiting)
                choice = { answers: validateAnswers(form, answers) }
              } else {
                choice = { allow: steps < limit && (await authorizeTool(o, msg, waiting)) }
              }
              if (waiting.aborted || !lifetime.live()) return
              lifetime.send({ type: 'decision', id, ...choice })
            })
            .catch(fail)
            .finally(() => pending.delete(id))
        }
        if (msg.type === 'result' && requestId(msg.id)) o.tools?.result(msg.id, msg.success === true)
        if (msg.type === 'failed') fail(new Problem(msg.code === 'limit' ? 'limit' : 'engine'))
        if (msg.type === 'done' || msg.type === 'answer-part') {
          try {
            answer = reply.receive(msg)
          } catch (e) {
            fail(e)
          }
        }
        if (msg.type === 'draft') {
          try {
            if (proposals.length >= 3) throw new Problem('limit')
            const file = proposal(o, msg.name, msg.body)
            if (proposals.some(d => d.name === file.name && d.body === file.body)) return
            proposals.push(file)
            o.phase('drafting', steps)
          } catch (e) {
            fail(e)
          }
        }
      }
      child.on('message', receive)
      lifetime.ended.addEventListener(
        'abort',
        () => {
          signal.removeEventListener('abort', abort)
          child.off('message', receive)
          for (const item of pending.values()) item.abort()
          if (answer === undefined && !signal.aborted) fail(new Problem('engine'))
        },
        { once: true }
      )
      if (signal.aborted) abort()
      else
        lifetime.send({
          type: 'run',
          home,
          route: 'http://' + host + '/v1',
          proof,
          model: routeModel(o.model),
          blocks: o.blocks,
          context: o.context,
          tools: o.tools ? { folder: o.tools.folder, mode: o.tools.mode } : undefined,
          document: documentFor(o),
          stage: o.stage
        })
    }
    const clean = await lifetime.done
    if (o.signal.aborted || connection.signal.aborted) throw new Problem('cancelled')
    if (failure) throw failure
    if (signal.aborted) throw new Problem('timeout')
    if (!clean || answer === undefined || steps < 1 || (!answer.trim() && !proposals.length))
      throw new Problem('engine')
    return { answer, drafts: proposals }
  } finally {
    controller.abort()
    endpoint.close()
    endpoint.closeAllConnections()
    // A failed launch/send also comes through here. Never remove a workspace
    // while its owner or the outcome of its shutdown is uncertain.
    if (!worker || (await worker.done)) {
      const actual = await realpath(home)
      if (dirname(actual) !== root || !/^ag-turn-[A-Za-z0-9]+$/.test(basename(actual)))
        throw new Problem('storage')
      await rm(actual, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
    } else o.onWorkerStopFailure?.()
  }
}
