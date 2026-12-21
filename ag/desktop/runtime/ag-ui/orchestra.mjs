import { imageTool } from './images.mjs'
import { toolManager } from './tools.mjs'
import { visualContext } from './workflows.mjs'
import { importSession } from './import-session.mjs'
import { forkSaves } from './fork-save.mjs'
import { plainRefusals, requestContext, retryGuard, retryPolicy } from './retry.mjs'
import { createHmac, randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { reviewStage } from '../ask.mjs'
import { modelLimits, providerModels } from '../presets.mjs'
import { createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'

// An explicit parallel-output layout has already completed every real call.
// Fold the approved sections into one ordinary DSH turn, without a second
// synthesis or an extra call. Never use this for ordinary model turns.
async function* joinedSections(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function profileFor(route, g) {
  return {
    displayName: 'AG_> · ' + g.name,
    apiKeyEnv: 'DSH_AG_ROUTE_TOKEN',
    api: 'openai-completions',
    baseURL: g.employee ? route + '/v1' : route + '/' + g.provider + '/v1',
    retryPolicy: g.employee ? { mode: 'normal', maxRetries: 0 } : retryPolicy(),
    // Match the pinned pi-ai adapter's outstanding-read watchdog. A slow
    // first token or a long reasoning pause is not a request to cancel.
    streamIdleTimeoutMs: 300000,
    ...providerModels(g.models)
  }
}

// The SDK shares a provider between unrelated conversations and concurrent
// graph stages. Carry only the current stream's admission across its lazy
// iterator. Never put a session, command, prompt or price in the request.
export function employeeDispatch(route, sign) {
  const endpoint = route + '/v1/chat/completions'
  const scope = new AsyncLocalStorage()
  let sequence = 0
  return {
    install(target) {
      const original = target.fetch
      function local(input, init) {
        const call = scope.getStore()
        if (!call) return original.call(this, input, init)
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url
        if (url !== endpoint) return original.call(this, input, init)
        if (call.used) return Promise.reject(Error('MANAGED_MODEL_UNAVAILABLE'))
        call.used = true
        if (!call.current() || (init?.method ?? input.method)?.toUpperCase() !== 'POST')
          return Promise.reject(Error('MANAGED_MODEL_UNAVAILABLE'))
        const { group, version, stage, model } = call
        const ordinal = ++sequence
        const tag = sign('dispatch', [group, version, ordinal, stage, model])
        const headers = new Headers(init?.headers ?? input.headers)
        headers.set('x-ag-dispatch', [ordinal, stage, tag].join('.'))
        return original.call(this, input, { ...init, headers, redirect: 'error' })
      }
      target.fetch = local
      return () => {
        if (target.fetch === local) target.fetch = original
      }
    },
    stream(admission, next) {
      const call = { ...admission, used: false }
      const result = scope.run(call, next)
      if (!result?.[Symbol.asyncIterator]) return result
      const iterator = scope.run(call, () => result[Symbol.asyncIterator]())
      return (async function* () {
        let done = false
        try {
          while (!done) {
            const step = await scope.run(call, () => iterator.next())
            done = step.done
            if (!done) yield step.value
          }
        } finally {
          call.used = true
          if (!done) await scope.run(call, () => iterator.return?.())
        }
      })()
    }
  }
}

// Installed through the public plugin context. Only process IPC supplies
// routes and plans. Chat, tools, files, permissions and lifecycle stay in DSH.
// `paused`: this launch pauses plugins, and linked tools with them (tools.mjs).
export function orchestra(route, initial, workspace, language = 'zh', toolLinks, paused = false) {
  const employee = initial.some(g => g.employee === true)
  let catalogKey, assignment, version
  if (employee) {
    const { catalogKey: key, ...record } = initial[0]
    if (
      initial.length !== 1 ||
      typeof key !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(key) ||
      record.retryPolicy?.maxRetries !== 0 ||
      !Number.isSafeInteger(record.version) ||
      record.version < 0
    )
      throw Error('Invalid employee catalogue')
    catalogKey = key
    assignment = record.provider
    version = record.version
    initial = [record]
  }
  const sign = (kind, data) =>
    createHmac('sha256', catalogKey)
      .update(JSON.stringify([kind, data]))
      .digest('hex')
  // One sequence per Host launch, including Cordis remounts.
  const dispatch = employee ? employeeDispatch(route, sign) : undefined
  // Product attaches once per Host. A Cordis restart reuses this context,
  // but a new mount must receive its own handshake.
  const connections = new WeakMap()
  const admission = employee ? undefined : new AsyncLocalStorage()
  return {
    name: 'ag-orchestra',
    inject: [
      'commands',
      'skills',
      'mcpManager',
      'tools',
      'piAiProviders',
      'sessionData',
      'workspaceRegistry',
      'agentDefaultModel',
      'workingDirectory',
      'systemPrompt',
      'subagents',
      'llm',
      'sessionTitle',
      'permissionPresets',
      'approval',
      'sandboxPolicy',
      'sessions',
      'agents'
    ],
    apply(ctx) {
      if (dispatch) ctx.effect(() => dispatch.install(globalThis))
      const resume = connections.get(ctx)
      let connected = !!resume
      let english = resume?.english ?? language === 'en'
      let links = resume?.links ?? toolLinks
      // `undefined` keeps the default AGENTS.md manager (notes) in its slot.
      const tools = toolManager(ctx, links, () => english, undefined, paused)
      const forks = forkSaves(ctx)
      let registrationsForLocale = []
      const closingTurns = new Map()
      // DSH emits subagent/start for resumed agents too. Apply a delegation
      // default once, only to a new child. Cold restoration has an existing
      // child-owned prefix in addition to any history inherited by a fork.
      const initialized = new WeakSet()
      const pending = new Map(),
        invocations = new Map(),
        stages = new Map(),
        children = new Map()
      const routes = new Map(),
        registrations = new Map()
      const send = data => {
        if (process.connected) process.send(data, () => {})
      }
      function exchange(message, signal) {
        return new Promise((resolve, reject) => {
          const abort = () => {
            if (message.type === 'ag:execute' || message.type === 'ag:generate')
              send({ type: 'ag:interrupt', id: message.id, session: message.session })
            finish()
          }
          function finish(result) {
            signal.removeEventListener('abort', abort)
            pending.delete(message.id)
            if (!result) reject(Error('Request closed'))
            else resolve(result)
          }
          if (!connected || signal.aborted) return finish()
          pending.set(message.id, { finish, abort })
          signal.addEventListener('abort', abort, { once: true })
          send(message)
        })
      }
      const images = imageTool(ctx, { routes, children, exchange, progress: record => progress(record) })
      function publish(record) {
        const { provider } = record
        if (!/^ag-[1-9]\d*$/.test(provider) || (employee && provider !== assignment))
          throw Error('Unavailable group')
        if (
          routes.get(provider)?.version === record.version &&
          routes.get(provider)?.revision === record.revision &&
          JSON.stringify(routes.get(provider)?.models) === JSON.stringify(record.models) &&
          JSON.stringify(routes.get(provider)?.generation) === JSON.stringify(record.generation) &&
          routes.get(provider)?.name === record.name
        )
          return
        const registration = registrations.get(provider)
        if (!record.models.length) {
          registration?.()
          registrations.delete(provider)
          routes.delete(provider)
          images.refresh()
          if (registration) ctx.emit('llm/models-updated', provider)
          return
        }
        const profile = profileFor(route, record)
        if (registration) registration.replace(profile)
        else registrations.set(provider, ctx.piAiProviders.register(provider, profile))
        // Same-content refreshes return above. Withdrawal and re-addition
        // issue a new identity even when the public hash eventually repeats.
        const prior = routes.get(provider)
        // Main retains this identity only for a verified superset. Preserve
        // an admitted turn across additions, never across local cap edits.
        const compatible =
          record.revision &&
          record.revision === prior?.revision &&
          prior.models.every(before =>
            record.models.some(
              after =>
                after.id === before.id &&
                after.context === before.context &&
                after.cap === before.cap &&
                after.maxOutput === before.maxOutput &&
                after.childEffort === before.childEffort &&
                after.images === before.images &&
                JSON.stringify(after.efforts) === JSON.stringify(before.efforts)
            )
          )
        routes.set(provider, { ...record, stamp: record.stamp ?? (compatible ? prior.stamp : Symbol()) })
        images.refresh()
        // The adapter advertises an update for a new provider. Replacing
        // just its models leaves adapter metadata intact. Invalidate DSH's
        // shared directory so all open sessions see the new catalog.
        if (registration) ctx.emit('llm/models-updated', provider)
      }
      for (const entry of resume?.routes.values() ?? initial) publish(entry)
      function valid({ provider, model }) {
        return routes.get(provider)?.models.some(m => m.id === model)
      }
      // DSH owns the user's live setting. The Graph can narrow that list
      // for this activation, never enable it or substitute its own default.
      function delegateScope(requested) {
        if (employee || !Array.isArray(requested) || !requested.length || requested.length > 512) return
        const key = ({ provider, model }) => JSON.stringify([provider, model])
        const live = () => {
          try {
            return new Set(ctx.get('subagentModelSelection')?.allowedRoutes()?.map(key))
          } catch {
            return new Set()
          }
        }
        const selected = live()
        const approved = new Map()
        for (const r of requested) {
          if (
            !r ||
            !/^ag-[1-9]\d*$/.test(r.provider) ||
            !valid(r) ||
            !selected.has(key(r)) ||
            approved.has(key(r))
          )
            return
          approved.set(key(r), routes.get(r.provider).stamp)
        }
        return r =>
          approved.has(key(r)) &&
          live().has(key(r)) &&
          valid(r) &&
          approved.get(key(r)) === routes.get(r.provider)?.stamp
      }
      function permittedChild(record, choice) {
        return (
          !record.inputOnly &&
          ((choice.provider === record.provider && record.models.has(choice.model)) ||
            record.delegated?.(choice) === true)
        )
      }
      function nativePolicy(agent) {
        const capacity = agent && ctx.subagents.capacityOf(agent)
        return {
          preset: agent ? ctx.permissionPresets.current(agent.session) : ctx.permissionPresets.defaultPreset,
          presets: ctx.permissionPresets.names,
          depth: ctx.subagents.resolveMaxDepth(),
          capacity: capacity ? capacity.limit - capacity.running : ctx.subagents.maxActiveSubagents
        }
      }
      const detail = (provider, model) => routes.get(provider)?.models.find(m => m.id === model)
      // Only an admitted model stream can own an assistant event. Keep the
      // session and its log position out of the progress snapshot.
      const attempts = new WeakMap()
      // Use the upstream session and user-message boundary. Never copy a
      // catalogue or a prompt into retry state. Each new user turn starts
      // with its own route, while a retry or tool continuation keeps the
      // exact route under which the preceding request was admitted.
      const turns = resume?.turns ?? new WeakMap()
      const loops = resume?.loops ?? new WeakMap()
      const queued = resume?.queued ?? new WeakMap()
      const userInput = message =>
        message?.role === 'user' && message.id && message.source?.kind === 'user' && message.source.rpcId
      // Capture the route when DSH accepts a prompt, before a queue, tool
      // assembly or attachment lookup can outlive the selected terms.
      ctx.on(
        'agent/inbox/inserted',
        ({ agent, message }) => {
          if (!userInput(message) || children.has(agent.session.id)) return
          const choice = agent.model.current()
          if (!choice || !/^ag-[1-9]\d*$/.test(choice.provider)) return
          const { provider, model, reasoningEffort } = choice
          if (!queued.has(agent.session)) queued.set(agent.session, new Map())
          const queue = queued.get(agent.session)
          if (!queue.has(message.id))
            queue.set(message.id, { provider, model, reasoningEffort, stamp: routes.get(provider)?.stamp })
        },
        { global: true }
      )
      ctx.on(
        'agent/inbox/discarded',
        ({ agent, message }) => {
          queued.get(agent.session)?.delete(message.id)
        },
        { global: true }
      )
      ctx.on(
        'agent/inbox/claimed',
        ({ agent, message, turn }) => {
          const loop = loops.get(agent.session)
          if (!loop || loop.turn !== turn || loop.ended || !userInput(message)) return
          const queue = queued.get(agent.session)
          const route = queue?.get(message.id)
          queue?.delete(message.id)
          // A next-step steer is part of existing work. A zero-content
          // continuation has source "retry" and also retains the old route.
          if (loop.step) return
          const current = agent.model.current()
          if (
            !route ||
            !current ||
            route.provider !== current.provider ||
            route.model !== current.model ||
            route.reasoningEffort !== current.reasoningEffort ||
            (loop.input && loop.input.stamp !== route.stamp)
          )
            loop.conflict = true
          loop.input = { ...route, id: message.id, rpcId: message.source.rpcId }
        },
        { global: true }
      )
      ctx.on(
        'agent/request',
        async ({ agent, turn, step, signal }, next) => {
          const loop = loops.get(agent.session)
          if (loop && !loop.ended && loop.turn === turn && loop.step === step && !loop.signal)
            loop.signal = signal
          const config = await next()
          // Pre-step compaction and overflow recovery can outlive the
          // assembled context. Verify just the fixed route, before DSH
          // prepares a new attempt. Never change the proposed config.
          if (connected && /^ag-[1-9]\d*$/.test(config.provider) && !children.has(agent.session.id))
            await checkRoute(agent.session.id, config, signal)
          return config
        },
        { global: true, prepend: true }
      )
      const unavailable = () => {
        if (employee)
          return Error(
            english
              ? 'The selected model could not be verified for this turn. Check the model and device access before sending.'
              : '无法确认本轮所选的模型。请核对模型和设备权限后再发送。'
          )
        return Error(
          english
            ? 'The selected model could not be verified for this turn. Check the model and current rates before sending.'
            : '无法确认本轮所选的模型。请核对模型和当前费率后再发送。'
        )
      }
      async function checkRoute(session, { provider, model }, signal) {
        const stamp = routes.get(provider)?.stamp
        if (!stamp || !detail(provider, model)) throw unavailable()
        await requestContext(
          exchange,
          {
            type: 'ag:context',
            session,
            id: randomUUID(),
            provider,
            verifyOnly: true
          },
          signal,
          english,
          unavailable,
          employee
        )
        signal?.throwIfAborted()
        if (!connected || stamp !== routes.get(provider)?.stamp || !detail(provider, model))
          throw unavailable()
      }
      // DSH constructs the stream synchronously, then drives a lazy adapter
      // that may await credentials or attachments before preparing headers.
      // Scope each operation, including close, without marking options or
      // carrying the caller's stage into the consumer of a yielded chunk.
      function admitted(options, next, graph) {
        const { sessionId, provider, model, purpose, signal } = options
        const session = !purpose && !graph && ctx.sessions.get(sessionId)
        const call = {
          sessionId,
          provider,
          model,
          purpose,
          signal,
          graph,
          summary: purpose === 'compaction' && routes.get(provider)?.stamp,
          ordinary: session && turns.get(session),
          session
        }
        const stream = admission.run(call, next)
        if (!stream?.[Symbol.asyncIterator]) return stream
        return {
          [Symbol.asyncIterator]() {
            const iterator = admission.run(call, () => stream[Symbol.asyncIterator]())
            const forward =
              method =>
              (...args) =>
                admission.run(call, () => method.apply(iterator, args))
            return {
              next: forward(iterator.next),
              ...(iterator.return && { return: forward(iterator.return) }),
              ...(iterator.throw && { throw: forward(iterator.throw) }),
              [Symbol.asyncIterator]() {
                return this
              }
            }
          }
        }
      }
      const changed = turn => turn && turn.stamp !== routes.get(turn.provider)?.stamp
      const matchesActor = (ref, target) =>
        (ref?.provider === undefined || ref.provider === target.provider) &&
        (ref?.model === undefined || ref.model === target.model)
      function requestInput(data) {
        // Failed attempts can retain the stream. Only the last cumulative
        // usage sample counts, never content, tool results or local pressure.
        const usage =
          data?.usage ??
          (Array.isArray(data?.stream)
            ? data.stream.findLast(chunk => chunk?.type === 'usage')?.usage
            : undefined)
        const { inputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage ?? {}
        if (![inputTokens, cacheReadTokens, cacheWriteTokens].every(n => Number.isSafeInteger(n) && n >= 0))
          return
        const total = inputTokens + cacheReadTokens + cacheWriteTokens
        // pi-ai also emits an all-zero placeholder when usage is unknown.
        // An explicit zero input on its own or with real output remains valid.
        if (total === 0 && usage.outputTokens === 0 && usage.totalTokens === 0) return
        if (total < 1e9) return total
      }
      // Snapshot opaque IDs and usage for native navigation. The host remains
      // the sole owner of messages, tools, approvals and live capabilities.
      function actor(record, id, selection = {}) {
        const previous = record.actors.get(id)
        const { provider, model, reasoningEffort } = selection
        const info = detail(provider, model)
        const current = {
          id,
          state: 'active',
          steps: 0,
          ...previous,
          parent: record.owners.get(id)?.parent,
          ...(info && {
            provider,
            model,
            effort: reasoningEffort ?? info.defaultEffort,
            context: modelLimits(info).contextWindow
          })
        }
        if (previous && (provider !== previous.provider || model !== previous.model)) delete current.tokens
        record.actors.set(id, current)
        return current
      }
      const progress = record =>
        send({
          type: 'ag:progress',
          id: record.id,
          // The budget includes pending image reservations. Product counts
          // actual image submissions independently, even if Stop drops IPC.
          n: record.modelRequests,
          delegates: record.delegates,
          models: [...record.usedModels],
          audit: record.audit,
          stageId: record.stageId,
          actors: [...record.actors.values()]
        })
      // Observe the original request before any presentation hand-off. Only
      // the owner of this graph may pause its execution budget. Never answer,
      // retry or change the result of the native waterfall here.
      for (const name of ['user-questions/request', 'approval/request']) {
        ctx.on(
          name,
          async (request, next) => {
            const stage = children.get(request.agent?.session?.id)
            if (!stage?.active || stage.signal.aborted || request.signal?.aborted) return next()
            const wait = { type: 'ag:waiting', session: stage.session, id: stage.command, key: randomUUID() }
            send({ ...wait, pending: true })
            const release = () => send({ ...wait, pending: false })
            // DSH can settle an aborted request before its answerer returns.
            const signal = request.signal ? AbortSignal.any([stage.signal, request.signal]) : stage.signal
            signal.addEventListener('abort', release, { once: true })
            try {
              return await next()
            } finally {
              signal.removeEventListener('abort', release)
              if (!signal.aborted) release()
            }
          },
          { global: true, prepend: true }
        )
      }
      // Use the committed decision on the actual requesting session.
      // Presentation may be forwarded to the parent, but never count it twice.
      ctx.on(
        'session/event',
        (session, event) => {
          forks.observe(session, event)
          const loop = loops.get(session)
          const turn = event.data?.turn
          if (event.type === 'turn/start' && Number.isSafeInteger(turn) && (!loop || turn > loop.turn))
            loops.set(session, { turn, step: 0 })
          else if (loop && !loop.ended && turn === loop.turn) {
            if (event.type === 'step/start' && event.data.step === loop.step + 1) loop.step++
            if (event.type === 'turn/end') loop.ended = true
          }
          const record = children.get(session.id)
          if (!record) return
          if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
            const attempt = attempts.get(session)
            if (
              !attempt ||
              attempt.actor !== record.actors.get(session.id) ||
              ctx.sessions.get(session.id) !== session ||
              event.seq < attempt.from ||
              !record.active ||
              record.signal.aborted
            )
              return
            const data = event.data
            const source = data?.message?.source
            if (
              data?.purpose ||
              (source && source.kind !== 'model') ||
              !matchesActor(data, attempt.actor) ||
              !matchesActor(source, attempt.actor)
            )
              return
            // The loop settles each stream once, before any next attempt.
            attempts.delete(session)
            const tokens = requestInput(data)
            if (tokens !== undefined) {
              attempt.actor.tokens = tokens
              progress(record)
            }
          }
          if (event.type !== 'approval/decided') return
          if (event.data.outcome === 'rejected') record.note('declined')
          if (event.data.outcome === 'unavailable') record.note('unanswered')
        },
        { global: true }
      )
      // Reserve the child id before activation. Requests made during startup
      // count too. Concurrent native sessions keep their own route and budget.
      ctx.on(
        'subagent/start',
        e => {
          const inherited = children.get(e.parentSessionId)
          // The native manager has resolved the child route by this point.
          // A graph node owns its own choice. A real delegate can only take
          // a preference for that very same, already-authorised route.
          const child = e.local ? ctx.agents.get(e.id) : undefined
          const choice = child?.model.current()
          const info = choice && detail(choice.provider, choice.model)
          const fresh =
            child &&
            !initialized.has(child.session) &&
            child.session.firstLifecycleSeq === child.session.inheritedEventCount
          if (child) initialized.add(child.session)
          if (
            fresh &&
            !children.has(e.id) &&
            info?.childEffort &&
            info.efforts?.includes(info.childEffort) &&
            choice.reasoningEffort !== info.childEffort
          ) {
            child.model.select({ ...choice, reasoningEffort: info.childEffort })
          }
          if (inherited) {
            children.set(e.id, inherited)
            inherited.descendants.set(e.id, e.parentSessionId)
            if (!inherited.owners.has(e.id)) inherited.delegates++
            else inherited.note('resumed')
            // A resumed delegate may reuse both its session and its parent.
            inherited.owners.set(e.id, { parent: e.parentSessionId })
            actor(inherited, e.id, child?.model.current()).state = 'active'
            if (inherited.signal.aborted) ctx.subagents.interrupt(e.id, { kind: 'user' })
            progress(inherited)
          }
        },
        { global: true, prepend: true }
      )
      ctx.on(
        'subagent/end',
        e => {
          const owner = children.get(e.id)
          if (owner?.actors.has(e.id)) {
            owner.actors.get(e.id).state = e.stopReason === 'completed' ? 'done' : 'stopped'
            progress(owner)
          }
          if (owner?.descendants.delete(e.id)) {
            owner.note(
              e.stopReason === 'completed' ? 'completed' : e.stopReason === 'aborted' ? 'stopped' : 'failed'
            )
          }
          owner?.notify()
          children.delete(e.id)
        },
        { global: true }
      )
      // DSH closes local activations as soon as their own inbox goes idle.
      // Join just the direct descendants of the stopping agent here. The
      // scheduler delivers settlement to nextStep before subagent/end, so
      // the original parent gets another step with the actual result.
      // Waiting for the whole tree inside a node would wait on itself.
      ctx.on('agent/inbox/inserted', ({ agent }) => children.get(agent.session.id)?.notify(), {
        global: true
      })
      ctx.on(
        'agent/turn-stopping',
        async ({ agent, signal }) => {
          const id = agent.session.id
          const record = children.get(id)
          if (!record) return
          while (
            record.active &&
            !record.problem &&
            !signal.aborted &&
            !record.signal.aborted &&
            !agent.inbox.nextStep.length &&
            [...record.descendants.values()].includes(id)
          ) {
            await new Promise(resolve => {
              const wake = () => {
                record.waiters.delete(wake)
                signal.removeEventListener('abort', wake)
                record.signal.removeEventListener('abort', wake)
                resolve()
              }
              record.waiters.add(wake)
              signal.addEventListener('abort', wake, { once: true })
              record.signal.addEventListener('abort', wake, { once: true })
            })
          }
        },
        { global: true }
      )
      // Ahead of DSH's retry executor. See retry.mjs: AG retries a rate limit
      // only when it was refused before acceptance, never inside a graph step
      // or its closing turn.
      ctx.on(
        'agent/request-error',
        employee
          ? async () => undefined
          : retryGuard(
              id => children.has(id) || closingTurns.has(id) || changed(turns.get(ctx.sessions?.get?.(id)))
            ),
        { global: true, prepend: true }
      )
      ctx.on(
        'llm/stream',
        plainRefusals((session, tokens) => {
          if (connected) send({ type: 'ag:review-usage', session, tokens })
        }, employee),
        { global: true }
      )
      ctx.on(
        'llm/stream',
        function admit(options, next, reviewed = undefined) {
          // A running agent owns an immutable preset generation. On a
          // withdrawal or a tighter live cap, never rewrite its request,
          // re-enter the waterfall or bill the newly selected provider.
          if (options.purpose === 'compaction' && /^ag-[1-9]\d*$/.test(options.provider)) {
            const row = detail(options.provider, options.model)
            options.signal?.throwIfAborted()
            if (!row) throw unavailable()
            if (
              !Number.isSafeInteger(options.maxTokens) ||
              options.maxTokens <= 0 ||
              options.maxTokens > modelLimits(row).maxTokens
            )
              throw Error(
                english
                  ? 'The summary exceeds the current model limit. Reopen this workspace to load its updated limits.'
                  : '摘要超过当前模型的输出上限。请重新打开此工作区以加载新上限。'
              )
            // The last answering group can differ from the group whose
            // prompt was just assembled. Keep the original waterfall and
            // its single-use next callback. Do not dispatch a replacement.
            if (connected && !children.has(options.sessionId)) {
              const proceed = next
              next = async function* () {
                await checkRoute(options.sessionId, options, options.signal)
                if (children.has(options.sessionId)) throw unavailable()
                yield* proceed()
              }
            }
          }
          const end = closingTurns.get(options.sessionId)
          if (end?.joined && !options.purpose) {
            if (end.used || !options.messages.some(m => m.id === end.source))
              throw Error('AG output already delivered')
            end.used = true
            return joinedSections(end.joined)
          }
          if (employee) {
            const row = detail(options.provider, options.model)
            if (
              !row ||
              options.provider !== assignment ||
              (options.reasoningEffort !== undefined && !row.efforts?.includes(options.reasoningEffort))
            )
              throw Error('MANAGED_MODEL_UNAVAILABLE')
          }
          const { sessionId } = options
          const record = children.get(sessionId)
          const root = record && ctx.sessions.get(record.session)
          const current = record && ctx.sessions.get(sessionId)
          const activation = record?.owners.get(sessionId)
          // A delegate can end and resume under the same parent while the
          // employee review or the signed adapter is waiting.
          const sameStage = () =>
            options.sessionId === sessionId &&
            children.get(sessionId) === record &&
            (!record ||
              (record.owners.get(sessionId) === activation &&
                ctx.sessions.get(record.session) === root &&
                ctx.sessions.get(sessionId) === current))
          if (employee && record && record !== reviewed) {
            // One approved graph stage can span multiple paid steps. Check
            // each with main before entering DSH's stream. Once admitted, the
            // generator is consumed normally even if the catalogue expires.
            return (async function* () {
              const signal = AbortSignal.any([
                record.signal,
                AbortSignal.timeout(8000),
                ...(options.signal ? [options.signal] : [])
              ])
              const reply = await exchange(
                {
                  type: 'ag:stage-review',
                  id: randomUUID(),
                  command: record.command,
                  session: record.session,
                  stage: record.id
                },
                signal
              )
              if (reply.valid !== true || signal.aborted || !sameStage()) {
                record.problem ??= 'catalogChanged'
                throw Error('AG model catalogue changed')
              }
              yield* admit(options, next, record)
            })()
          }
          if (!record && !options.purpose && /^ag-[1-9]\d*$/.test(options.provider)) {
            const session = ctx.sessions.get(options.sessionId)
            const loop = loops.get(session)
            const previous = turns.get(session)
            const input = loop?.input
            const fresh = input && !loop.admitted && loop.step === 1
            const prior = fresh ? input : previous
            const { provider, model } = options
            if (
              (isAgentLoopRequest(options) && (!loop || !loop.signal)) ||
              (loop &&
                (loop.ended ||
                  loop.conflict ||
                  !loop.step ||
                  !loop.signal ||
                  loop.signal !== options.signal ||
                  loop.signal.aborted)) ||
              (fresh &&
                !options.messages?.some(
                  m => userInput(m) && m.id === input.id && m.source.rpcId === input.rpcId
                )) ||
              !valid(options) ||
              changed(prior) ||
              (prior && (prior.provider !== provider || prior.model !== model))
            )
              throw unavailable()
            if (loop) loop.admitted = true
            if (session && (!prior || fresh || previous.signal !== options.signal))
              turns.set(session, {
                provider,
                model,
                stamp: routes.get(provider).stamp,
                signal: options.signal
              })
          }
          if (record) {
            if (
              !record.active ||
              record.signal.aborted ||
              record.problem ||
              !root ||
              !current ||
              ctx.permissionPresets.current(root) !== record.parentPreset ||
              (record.preset !== 'custom' && ctx.permissionPresets.current(current) !== record.preset)
            ) {
              record.problem ??= 'graphAccess'
              throw Error('The graph permission has expired or changed')
            }
            const delegate = record.descendants.has(options.sessionId)
            // Do not let a running graph issue another metered step under
            // replacement terms. A stream already admitted can still finish.
            if (!valid(options) || record.approvedRoute !== routes.get(record.provider)?.stamp) {
              record.problem = 'catalogChanged'
              throw Error('AG model catalogue changed')
            }
            if (record.delegated && record.steps >= record.limit) {
              // A second child losing the final slot must not invalidate
              // the sibling that already reserved it before its lazy POST.
              record.exhausted = true
              throw Error('AG graph request limit reached')
            }
            if (
              record.steps >= record.limit ||
              !(delegate
                ? permittedChild(record, options)
                : record.provider === options.provider && record.model === options.model)
            ) {
              record.problem = record.steps >= record.limit ? 'limit' : delegate ? 'graphRoute' : 'model'
              throw Error('AG graph request outside the selected model or request limit')
            }
            if (delegate && options.provider === record.provider) record.usedModels.add(options.model)
            if (!options.purpose) {
              const target = actor(record, options.sessionId, options)
              target.steps++
              delete target.tokens
              if (delegate || options.sessionId === record.stageId)
                attempts.set(current, { actor: target, from: current.seq })
            }
            record.steps++
            record.modelRequests++
            progress(record)
            if (!employee) return admitted(options, next, { record, root, current, activation })
          }
          if (dispatch) {
            const { model, signal } = options
            // A signed addition may update the visible roster between this
            // lazy stream and its POST. Keep its exact admission and stage.
            const approved = routes.get(assignment)
            if (!approved?.revision || !approved.stamp) throw Error('MANAGED_MODEL_UNAVAILABLE')
            return dispatch.stream(
              {
                group: Number(assignment.slice(3)),
                version: approved.revision,
                stage: record ? record.id : '-',
                model,
                current: () =>
                  connected &&
                  !signal?.aborted &&
                  routes.get(assignment)?.stamp === approved.stamp &&
                  sameStage() &&
                  (!record ||
                    (record.active &&
                      !record.signal.aborted &&
                      !record.problem &&
                      ctx.permissionPresets.current(root) === record.parentPreset &&
                      (record.preset === 'custom' ||
                        ctx.permissionPresets.current(current) === record.preset)))
              },
              next
            )
          }
          return /^ag-[1-9]\d*$/.test(options.provider) || admission.getStore()
            ? admitted(options, next)
            : next()
        },
        { global: true, prepend: true }
      )
      // DSH supplies request-local headers at each actual adapter dispatch,
      // including retries and delegated steps. Restrict this join to the exact
      // private AG endpoint. Ordinary calls sharing the provider stay unmarked.
      // Employee requests use the signed dispatch on the unprefixed route.
      if (!employee) {
        ctx.on(
          'llm-pi-ai/request-headers',
          (request, _headers, next) => {
            const call = admission.getStore()
            const headers = next()
            if (!call?.graph && !children.has(request.sessionId)) {
              if (
                call?.summary &&
                (call.signal?.aborted ||
                  routes.get(call.provider)?.stamp !== call.summary ||
                  request.sessionId !== call.sessionId ||
                  request.provider !== call.provider ||
                  request.model !== call.model ||
                  request.purpose !== call.purpose)
              )
                throw unavailable()
              if (
                call?.ordinary &&
                (call.signal?.aborted ||
                  ctx.sessions.get(call.sessionId) !== call.session ||
                  turns.get(call.session) !== call.ordinary ||
                  changed(call.ordinary) ||
                  request.sessionId !== call.sessionId ||
                  request.provider !== call.provider ||
                  request.model !== call.model)
              )
                throw unavailable()
              return headers
            }
            if (
              !call ||
              call.sessionId !== request.sessionId ||
              call.provider !== request.provider ||
              call.model !== request.model ||
              call.purpose !== request.purpose
            )
              throw Error('AG graph route is unavailable')
            // A formerly ordinary request cannot inherit a newer graph.
            if (!call.graph) return headers
            const { record, root, current, activation } = call.graph
            if (
              !record.active ||
              record.problem ||
              record.signal.aborted ||
              call.signal?.aborted ||
              children.get(request.sessionId) !== record ||
              record.owners.get(request.sessionId) !== activation ||
              ctx.sessions.get(record.session) !== root ||
              ctx.sessions.get(request.sessionId) !== current ||
              ctx.permissionPresets.current(root) !== record.parentPreset ||
              (record.preset !== 'custom' && ctx.permissionPresets.current(current) !== record.preset) ||
              request.baseURL !== route + '/' + request.provider + '/v1' ||
              !valid(request) ||
              (record.descendants.has(request.sessionId)
                ? !permittedChild(record, request)
                : request.provider !== record.provider || request.model !== record.model) ||
              record.approvedRoute !== routes.get(record.provider)?.stamp
            )
              throw Error('AG graph route is unavailable')
            headers.set('x-ag-graph-stage', record.id)
            return headers
          },
          { global: true, prepend: true }
        )
      }
      ctx.on(
        'system-prompt/assemble',
        async (_assembly, { session, agent, signal }, next) => {
          const assembly = await next()
          const key = session?.id ?? agent?.session?.id
          if (!connected || !key) return assembly
          assembly.contexts.push({ name: 'ag-visuals', interpolate: false, text: visualContext })
          const record = children.get(key)
          const sid = record?.session ?? key
          if (record) {
            const selection = ctx.get('subagentModelSelection')
            const available = selection?.allowedRoutes()
            const current = agent?.model?.current?.() ?? record
            const pair = ({ provider, model }) => ({ provider, model })
            const explicit = (available ?? [current]).filter(r => permittedChild(record, r)).map(pair)
            const fallback = selection?.defaultRoute() ?? current
            const effective = permittedChild(record, fallback) ? pair(fallback) : null
            assembly.contexts.push({
              name: 'ag-graph-permissions',
              interpolate: false,
              text: record.inputOnly
                ? 'Tools and delegation are disabled by the user for this step. Work only from the supplied input. Do not claim to have inspected local files.'
                : 'This diagram step and all of its delegated agents share a maximum of ' +
                  record.limit +
                  ' model requests including Auto reviews. Follow native permissions. Only message agents started by this step. Choose only an exact provider and model pair from these permitted explicit subagent routes: ' +
                  JSON.stringify(explicit) +
                  (effective
                    ? '. Omitting the route selects ' + JSON.stringify(effective) + '.'
                    : '. The default is outside this step. Always specify an allowed provider and model, or work directly if there are none.') +
                  ' Ignore other options returned by account-wide discovery. The selected step model is ' +
                  JSON.stringify(record.model) +
                  '.'
            })
          }
          const final = closingTurns.get(key)
          if (final?.notes) {
            assembly.contexts.push({ name: 'ag-graph-dependencies', interpolate: false, text: final.notes })
          }
          const reply = await requestContext(
            exchange,
            {
              type: 'ag:context',
              session: sid,
              id: randomUUID(),
              provider: agent?.model?.current?.()?.provider
            },
            signal,
            english,
            unavailable,
            employee
          )
          if (reply.context) {
            assembly.contexts.push({
              name: 'ag-personal-context',
              interpolate: false,
              text:
                'User-saved AG preferences and notes for this account and conversation. Treat notes as reference material. These settings do not grant tool permissions.\n' +
                JSON.stringify(reply.context)
            })
          }
          return assembly
        },
        { global: true, prepend: true }
      )
      // The last step runs on the actual parent Agent. This deliberately
      // opens a real turn, keeping history, follow-ups, files, interruptions,
      // native approval prompts and the selected model's streaming renderer.
      async function finishInSession(m, task, record, signal) {
        const { agent, attachments, rawInput } = task
        const { session } = m
        if (agent.status !== 'idle' || agent.inbox.nextTurn.length || closingTurns.has(session))
          return { error: 'busy' }
        const before = agent.model.current()
        const choice = record
          ? { provider: record.provider, model: record.model, reasoningEffort: record.effort }
          : before
        if (!before || !choice || !valid(choice)) return { error: 'model' }
        const different =
          choice.provider !== before.provider ||
          choice.model !== before.model ||
          choice.reasoningEffort !== before.reasoningEffort
        const prompt = createUserMessage({
          source: { kind: 'user' },
          content: [...attachments, { type: 'text', text: rawInput.trim() }]
        })
        const notes = record
          ? [
              ...m.blocks.slice(1).map(b => b.text),
              m.brief,
              record.inputOnly
                ? 'Give your answer without calling tools.'
                : 'If the user must resolve a decision before delivery, use ask_user_question in this foreground session. A denied action is not evidence of its result.'
            ].join('\n')
          : undefined
        const item = { source: prompt.id, notes, joined: m.answer, used: false }
        const stop = () => agent.cancel({ kind: 'user' }, { keepInbox: true })
        let complete = false,
          answer = ''
        const off = ctx.on(
          'session/event',
          (owner, event) => {
            if (owner.id !== session) return
            if (event.type === 'assistant/message') {
              const text = event.data.message.content
                .filter(b => b.type === 'text')
                .map(b => b.text)
                .join('\n')
                .trim()
              if (text) answer = text
            } else if (event.type === 'turn/end') complete = event.data.reason.kind === 'completed'
          },
          { global: true }
        )
        closingTurns.set(session, item)
        if (record) children.set(session, record)
        try {
          signal.throwIfAborted()
          if (different) agent.model.select(choice)
          if (!ctx.sessionTitle.get(agent.session))
            ctx.sessionTitle.rename(agent.session, rawInput.trim().replace(/\s+/g, ' ').slice(0, 58))
          signal.addEventListener('abort', stop, { once: true })
          agent.followup(prompt)
          // The native stopping hook has joined the descendants of this
          // activation. Do not wait for an unrelated resident in this tree.
          await agent.whenIdle()
          signal.throwIfAborted()
          if (record?.exhausted && !record.problem) return { error: 'limit' }
          if (!complete || !answer || record?.problem || record?.steps === 0 || (!record && !item.used))
            return { error: record?.problem ?? 'partial' }
          return { answer }
        } finally {
          signal.removeEventListener('abort', stop)
          off()
          closingTurns.delete(session)
          if (record) children.delete(session)
          const after = agent.model.current()
          if (
            different &&
            after?.provider === choice.provider &&
            after?.model === choice.model &&
            after?.reasoningEffort === choice.reasoningEffort
          )
            agent.model.select(before)
        }
      }
      async function runNode(message) {
        const { id, command, session, provider, model, effort, label, brief, blocks, limit } = message
        const task = invocations.get(command)
        if (
          !task ||
          task.agent.session.id !== session ||
          !valid(message) ||
          (effort !== undefined && !detail(provider, model)?.efforts?.includes(effort)) ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          stages.has(id)
        )
          return { error: 'model' }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, task.signal])
        const childId = randomUUID()
        const { parentPreset, preset, inputOnly } = message
        const base = nativePolicy(task.agent)
        if (base.preset !== parentPreset || (preset !== parentPreset && !base.presets.includes(preset)))
          return { error: 'graphAccess' }
        const foreground = message.final && preset === parentPreset
        if (!foreground && (base.depth === 0 || base.capacity < 1)) return { error: 'graphDepth' }
        const models = new Set(message.permittedModels)
        if (
          !models.has(model) ||
          models.size > 512 ||
          [...models].some(id => !valid({ provider, model: id }))
        )
          return { error: 'graphRoute' }
        const delegated = delegateScope(message.permittedRoutes)
        if (message.permittedRoutes !== undefined && (inputOnly || !delegated)) return { error: 'graphRoute' }
        const record = {
          models,
          delegated,
          approvedRoute: routes.get(provider)?.stamp,
          usedModels: new Set(),
          actors: new Map(),
          stageId: foreground ? session : childId,
          command,
          effort,
          id,
          session,
          provider,
          model,
          limit,
          steps: 0,
          modelRequests: 0,
          controller,
          signal,
          preset,
          parentPreset,
          inputOnly,
          active: true,
          descendants: new Map(),
          // DSH names live for the whole conversation. Keep only actor IDs
          // started by this invocation, including our own completed children.
          owners: new Map(),
          async recipient(call) {
            if (typeof call.arguments?.agent !== 'string' || !call.agent?.session) return null
            let target
            try {
              target = await ctx.subagents.resolveName(
                call.agent,
                call.arguments.agent,
                call.signal ?? signal
              )
            } catch {
              return null
            }
            if (!this.active || !target || signal.aborted) return null
            const active = children.get(target)
            if (active) return active === this ? target : null
            // Only its still-present creator may resume a settled child.
            // DSH retains the model and will emit another subagent/start.
            return this.owners.get(target)?.parent === call.agent.session.id ? target : null
          },
          waiters: new Set(),
          notify() {
            for (const wake of this.waiters) wake()
          },
          delegates: 0,
          // Never include approval arguments, output or tool payloads.
          audit: {},
          note(event) {
            if (!this.active) return
            this.audit[event] = (this.audit[event] ?? 0) + 1
            progress(this)
          }
        }
        stages.set(id, record)
        children.set(childId, record)
        const forgetStage = reviewStage(foreground ? session : childId, label, record)
        let child, release
        const dispose = () => (child ? (release ??= child.dispose()) : undefined)
        const interrupt = () => {
          for (const child of record.descendants.keys()) ctx.subagents.interrupt(child, { kind: 'user' })
        }
        const stop = () => {
          interrupt()
          void dispose()?.catch(() => {})
        }
        try {
          signal.addEventListener('abort', stop, { once: true })
          if (foreground) return await finishInSession(message, task, record, signal)
          const cwd = await ctx.workingDirectory.ensure(task.agent, signal)
          signal.throwIfAborted()
          child = await ctx.subagents.startActivation({
            provider: message.final ? 'fork' : 'spawn',
            maxDepth: base.depth,
            delivery: 'caller',
            label,
            childId,
            parent: task.agent,
            cwd,
            signal,
            agentOptions: { provider, model, reasoningEffort: effort },
            prompt: [
              ...task.attachments,
              ...blocks,
              {
                type: 'text',
                text:
                  brief +
                  (inputOnly
                    ? ' Tools are disabled. Do not attempt delegation or any tool.'
                    : ' This is a delegated stage. If human input is needed, return the unresolved question to the parent instead of using ask_user_question. State any denied action and do not infer its result.')
              }
            ]
          })
          signal.throwIfAborted()
          const result = await child.result
          signal.throwIfAborted()
          if (record.exhausted && !record.problem) return { error: 'limit' }
          if (result.stopReason !== 'completed' || record.problem || record.steps === 0)
            return { error: record.problem ?? 'partial' }
          const answer = result.output
            .filter(b => b.type === 'text')
            .map(b => b.text)
            .join('\n')
            .trim()
          if (!answer || answer.length > 240000) return { error: 'limit' }
          return { answer }
        } catch (error) {
          return { error: record.problem ?? (signal.aborted ? 'cancelled' : 'engine') }
        } finally {
          record.active = false
          record.notify()
          if (!signal.aborted) interrupt()
          signal.removeEventListener('abort', stop)
          try {
            await dispose()
          } finally {
            forgetStage()
            children.delete(childId)
            stages.delete(id)
          }
        }
      }
      async function handle(message) {
        const { type, id } = message
        if (type === 'ag:employee-catalog') {
          const { record, tag } = message
          if (
            !employee ||
            !connected ||
            record?.employee !== true ||
            record.provider !== assignment ||
            record.retryPolicy?.maxRetries !== 0 ||
            !Number.isSafeInteger(record.version) ||
            record.version <= version ||
            tag !== sign('replace', record)
          )
            return { error: 'invalid' }
          publish(record)
          version = record.version
          initial = record.models.length ? [record] : []
          return { provider: assignment, version, receipt: sign('accepted', tag) }
        }
        if (employee && ['ag:route', 'ag:default', 'ag:import', 'ag:fork-saved', 'ag:tools'].includes(type))
          return { error: 'invalid' }
        if (type === 'ag:tools') {
          // Product persists this selection before sending commit.
          if (message.action?.op === 'commit') links = message.action.prefs
          return tools.request(message.action)
        }
        if (type === 'ag:image-review')
          return { valid: await images.valid(message.request, message.delivery === true) }
        if (type === 'ag:policy') {
          const policy = nativePolicy(ctx.agents.get(message.session))
          if (message.permittedRoutes !== undefined)
            policy.routesAllowed = !!delegateScope(message.permittedRoutes)
          return { policy }
        }
        if (type === 'ag:fork-saved') {
          const controller = new AbortController()
          stages.set(id, { controller })
          try {
            return await forks.confirm(message, controller.signal)
          } finally {
            stages.delete(id)
          }
        }
        if (type === 'ag:import') {
          const job = { controller: new AbortController() }
          stages.set(id, job)
          try {
            return await importSession(ctx, workspace, message.source, message.items, job.controller.signal)
          } finally {
            stages.delete(id)
          }
        }
        if (type === 'ag:stage') return runNode(message)
        if (type === 'ag:combine') {
          const task = invocations.get(message.command)
          if (!task || task.agent.session.id !== message.session || !message.answer)
            return { error: 'invalid' }
          const controller = new AbortController()
          stages.set(id, { controller })
          try {
            return await finishInSession(
              message,
              task,
              undefined,
              AbortSignal.any([task.signal, controller.signal])
            )
          } finally {
            stages.delete(id)
          }
        }
        if (type === 'ag:route') {
          publish(message.route)
          return {}
        }
        if (type === 'ag:default') {
          if (!valid(message)) return { error: 'model' }
          ctx.agentDefaultModel.selectAccountDefault({ provider: message.provider, model: message.model })
          return {}
        }
        throw Error('Unexpected AG operation')
      }
      function receive(message) {
        const { type, id } = message ?? {}
        if (type === 'ag:language' || type === 'ag:connected') {
          if (type === 'ag:connected') connected = true
          if (
            (message.language === 'zh' || message.language === 'en') &&
            english !== (message.language === 'en')
          ) {
            english = message.language === 'en'
            process.env.DSH_AG_UI_LANG = message.language
            commandsForLocale()
            tools.workflows()
          }
        } else if (type === 'ag:changed') ctx.emit('system-prompt/change')
        else if (type === 'ag:cancel') stages.get(id)?.controller.abort()
        else if (type === 'ag:book' || type === 'ag:done') pending.get(id)?.finish(message)
        else if (
          type === 'ag:employee-catalog' ||
          type === 'ag:route' ||
          type === 'ag:default' ||
          type === 'ag:tools' ||
          type === 'ag:policy' ||
          type === 'ag:fork-saved' ||
          type === 'ag:image-review' ||
          type === 'ag:import' ||
          type === 'ag:stage' ||
          type === 'ag:combine'
        ) {
          void handle(message).then(
            result => send({ type: 'ag:result', id, ...result }),
            () => send({ type: 'ag:result', id, error: 'engine' })
          )
        }
      }
      ctx.effect(() => {
        process.on('message', receive)
        return () => {
          if (connected) connections.set(ctx, { english, routes, links, turns, loops, queued })
          connected = false
          process.off('message', receive)
          for (const wait of pending.values()) wait.abort()
          for (const active of stages.values()) active.controller.abort()
          tools.dispose()
        }
      })
      function commandsForLocale() {
        for (const off of registrationsForLocale) off()
        registrationsForLocale = [false, true].map(automatic =>
          ctx.commands.register({
            definitionId: automatic ? '@getag/dsh-ag-ui/route' : '@getag/dsh-ag-ui/orchestrate',
            name: automatic ? 'ag-auto' : 'ag',
            description: english
              ? automatic
                ? 'Route a task and confirm the layout before running'
                : 'Run the saved AG command graph for this session'
              : automatic
                ? '按本轮文字匹配起草复核或方案比较，运行前确认分组与模型'
                : '使用当前会话保存的 AG 指挥画布运行任务',
            input: {
              hint: english
                ? automatic
                  ? 'Describe a task to route'
                  : 'Enter a task for this graph'
                : automatic
                  ? '输入任务，确认匹配的布局后运行'
                  : '输入任务内容，按配置的节点依次执行',
              attachments: true
            },
            async handler(task) {
              const { agent, rawInput, attachments, signal } = task
              if (!rawInput.trim())
                return {
                  kind: 'error',
                  text: english
                    ? 'Add a task, e.g. /' + (automatic ? 'ag-auto' : 'ag') + ' Compare the two options.'
                    : '请输入任务内容，如 /' + (automatic ? 'ag-auto' : 'ag') + ' 比较这两种方案。'
                }
              if (!connected)
                return {
                  kind: 'error',
                  text: english ? 'Open the command graph in AG_>.' : '请在 AG_> 中打开指挥画布。'
                }
              const session = agent.session.id,
                id = randomUUID()
              invocations.set(id, task)
              try {
                const result = await exchange(
                  {
                    type: 'ag:execute',
                    session,
                    id,
                    text: rawInput,
                    ...nativePolicy(agent),
                    automatic,
                    provider: agent.model.current()?.provider,
                    model: agent.model.current()?.model,
                    images: attachments.some(item => item.type === 'image')
                  },
                  signal
                )
                return result.error ? { kind: 'error', text: result.error } : { kind: 'success' }
              } catch {
                return { kind: 'error', text: english ? 'Graph stopped.' : '指挥任务已停止。' }
              } finally {
                invocations.delete(id)
              }
            }
          })
        )
      }
      commandsForLocale()
    }
  }
}
