// AG routes and account integrations over the native DSH engine.
// No command runner, prompt injection, session scheduler or subagent override.
import { imageTool } from './images.mjs'
import { toolManager } from './tools.mjs'
import { importSession } from './import-session.mjs'
import { forkSaves } from './fork-save.mjs'
import { plainRefusals, requestContext, retryGuard, retryPolicy } from './retry.mjs'
import { createHmac, randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { modelLimits, providerModels } from '../presets.mjs'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'

function profileFor(route, g) {
  return {
    displayName: 'AG_> · ' + g.name,
    apiKeyEnv: 'DSH_AG_ROUTE_TOKEN',
    api: 'openai-completions',
    baseURL: g.employee ? route + '/v1' : route + '/' + g.provider + '/v1',
    retryPolicy: g.employee ? { mode: 'normal', maxRetries: 0 } : retryPolicy(),
    streamIdleTimeoutMs: 300000,
    ...providerModels(g.models)
  }
}

// The SDK shares a provider between unrelated conversations and concurrent
// model streams. Carry only the current stream's admission across its lazy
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

export function gateway(route, initial, workspace, language = 'zh', toolLinks, paused = false) {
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
    name: 'ag-gateway',
    inject: [
      'skills',
      'mcpManager',
      'tools',
      'piAiProviders',
      'sessionData',
      'workspaceRegistry',
      'agentDefaultModel',
      'workingDirectory',
      'subagents',
      'llm',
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
      const pending = new Map(),
        stages = new Map()
      const routes = new Map(),
        registrations = new Map()
      const send = data => {
        if (process.connected) process.send(data, () => {})
      }
      function exchange(message, signal) {
        return new Promise((resolve, reject) => {
          const abort = () => {
            if (message.type === 'ag:generate')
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
      const images = imageTool(ctx, { routes, exchange })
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
      const detail = (provider, model) => routes.get(provider)?.models.find(m => m.id === model)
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
          if (!userInput(message)) return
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
          if (/^ag-[1-9]\d*$/.test(config.provider)) await checkRoute(agent.session.id, config, signal)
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
      // Account verification is an admission barrier, never prompt material.
      async function checkRoute(session, { provider, model }, signal) {
        const stamp = routes.get(provider)?.stamp
        if (!connected || !stamp || !detail(provider, model)) throw unavailable()
        await requestContext(
          exchange,
          {
            type: 'ag:verify-route',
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
        if (
          !connected ||
          signal?.aborted ||
          routes.get(provider)?.stamp !== stamp ||
          !detail(provider, model)
        )
          throw unavailable()
      }
      // DSH constructs the stream synchronously, then drives a lazy adapter
      // that may await credentials or attachments before preparing headers.
      // Scope each operation, including close, without marking options or
      // carrying the caller's stage into the consumer of a yielded chunk.
      function admitted(options, next) {
        const { sessionId, provider, model, purpose, signal } = options
        const session = !purpose && ctx.sessions.get(sessionId)
        const call = {
          sessionId,
          provider,
          model,
          purpose,
          signal,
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
        },
        { global: true }
      )
      ctx.on(
        'agent/request-error',
        employee ? async () => undefined : retryGuard(id => changed(turns.get(ctx.sessions?.get?.(id)))),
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
        function admit(options, next, reviewed = false) {
          if (options.purpose === 'compaction' && /^ag-[1-9]\d*$/.test(options.provider)) {
            const row = detail(options.provider, options.model)
            options.signal?.throwIfAborted()
            if (!row) throw unavailable()
            if (
              options.maxTokens !== undefined &&
              (!Number.isSafeInteger(options.maxTokens) ||
                options.maxTokens < 1 ||
                options.maxTokens > modelLimits(row).maxTokens)
            )
              throw Error(
                english
                  ? 'The summary exceeds the current model limit. Reopen this workspace to load its updated limits.'
                  : '摘要超过当前模型的输出上限。请重新打开此工作区以加载新上限。'
              )
            if (!reviewed)
              return (async function* () {
                await checkRoute(options.sessionId, options, options.signal)
                yield* admit(options, next, true)
              })()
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
          if (!options.purpose && /^ag-[1-9]\d*$/.test(options.provider)) {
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
          if (dispatch) {
            const approved = routes.get(assignment)
            if (!approved?.revision || !approved.stamp) throw Error('MANAGED_MODEL_UNAVAILABLE')
            return dispatch.stream(
              {
                group: Number(assignment.slice(3)),
                version: approved.revision,
                stage: '-',
                model: options.model,
                current: () =>
                  connected && !options.signal?.aborted && routes.get(assignment)?.stamp === approved.stamp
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
      if (!employee)
        ctx.on(
          'llm-pi-ai/request-headers',
          (request, _headers, next) => {
            const call = admission.getStore()
            const headers = next()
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
          },
          { global: true, prepend: true }
        )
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
            tools.workflows()
          }
        } else if (type === 'ag:cancel') stages.get(id)?.controller.abort()
        else if (type === 'ag:done') pending.get(id)?.finish(message)
        else if (
          type === 'ag:employee-catalog' ||
          type === 'ag:route' ||
          type === 'ag:default' ||
          type === 'ag:tools' ||
          type === 'ag:fork-saved' ||
          type === 'ag:image-review' ||
          type === 'ag:import'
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
    }
  }
}
