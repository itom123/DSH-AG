// Standalone offline group. No loader hooks, rewritten exports, detached
// Sessions, disk persistence, SDK, plugin manager, MCP or model transports.
import { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { routeIpc } from './fixtures/route-ipc.ts'

const load = (name: string) => import(name)
export const provider = 'ag-1',
  model = 'claude-haiku-5-5',
  other = 'claude-opus-5-5'
export const group = {
  provider,
  name: 'Test',
  revision: 'a'.repeat(64),
  models: [
    { id: model, context: 200000 },
    { id: other, context: 1000000 }
  ]
}
export type Route = Omit<typeof group, 'models'> & {
  models: { id: string; context: number; cap?: number; maxOutput?: number }[]
}
export const finish = (kind: string) => ({ type: 'finish', reason: { kind } })
export function text(value: string, reason = 'stop') {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: value },
    { type: 'block-end', index: 0, block: { type: 'text', text: value } },
    finish(reason)
  ]
}
export function tool(step: number, index = 0) {
  const block = {
    type: 'tool-call',
    name: 'count_step',
    id: 'call-' + step,
    arguments: JSON.stringify({ step })
  }
  return [
    { type: 'block-start', index, blockType: block.type },
    { type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: block.arguments },
    { type: 'block-end', index, block },
    finish('tool-calls')
  ]
}

// Only the existing AG admission listeners see this projection of the Host.
// The engine, session events, inbox, registry, loop and tool pipeline below
// are the public plugins, loaded directly from the lock without interception.
async function admission(
  t: TestContext,
  ctx: any,
  startup: Route[],
  register: (id: string, profile: any) => unknown
) {
  const { gateway } = await load('../runtime/ag-ui/gateway.mjs')
  const before = new Set(process.listeners('message'))
  const noop = () => {}
  const inert: any = new Proxy(noop, {
    get: (_, k) => (k === 'then' ? undefined : inert),
    apply: () => inert
  })
  const shell = new Proxy(
    {
      sessions: ctx.sessions,
      agents: ctx.agents,
      get: noop,
      emit: noop,
      effect(setup: () => () => void) {
        t.after(setup())
      },
      on(name: string, callback: (...args: any[]) => any, flags: any) {
        if (
          [
            'session/event',
            'agent/inbox/inserted',
            'agent/inbox/discarded',
            'agent/inbox/claimed',
            'agent/request',
            'agent/request-finish',
            'llm/stream'
          ].includes(name)
        )
          return ctx.on(name, callback, flags)
        return noop
      },
      piAiProviders: { register }
    },
    { get: (target, key) => Reflect.get(target, key) ?? inert }
  )
  gateway('http://127.0.0.1:9', startup, 'synthetic', 'en').apply(shell)
  const listeners = process.listeners('message').filter(fn => !before.has(fn))
  assert.equal(listeners.length, 1)
  const receive = listeners[0] as (message: unknown) => void
  receive({ type: 'ag:connected' })
  return (route: Route) => receive({ type: 'ag:route', route })
}

export async function open(t: TestContext, guarded = false, startup?: Route[]) {
  routeIpc(t)
  const { Context } = await load('@deepseek-ai/cordis')
  const { createUserMessage } = await load('@deepseek-ai/dsh-llm')
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
  })
  const calls: any[] = [],
    replies: unknown[][] = [],
    effects: number[] = []
  const gates: (() => void)[] = []
  const profiles = new Map<string, any>()
  const summaries: any[] = [],
    submitted: any[] = [],
    measurements: string[] = []
  const summaryReplies: unknown[][] = []
  async function* synthetic(options: any) {
    const summary = options.purpose === 'compaction'
    if (summary) submitted.push(options)
    else calls.push(options)
    const chunks = (summary ? summaryReplies : replies).shift()
    if (!chunks) throw Error('unexpected model request')
    if (!summary) gates.shift()?.()
    yield* chunks
  }
  // Use the public adapter API when the test needs real prepared headers,
  // resolved model defaults and compaction. There is no HTTP adapter.
  let adapter: any
  if (startup) {
    const { default: llm, LlmAdapter, resolveRetryPolicy } = await load('@deepseek-ai/dsh-llm')
    await ctx.plugin(llm).await()
    adapter = new (class extends LlmAdapter {
      async resolveModel(id: string, name: string) {
        measurements.push(id)
        const row = profiles.get(id)?.models.find((m: any) => m.id === name)
        assert.ok(row, 'no such live model')
        return {
          provider: id,
          id: name,
          name,
          context: { contextWindow: row.contextWindow },
          defaultMaxTokens: row.maxTokens
        }
      }
      // As the pi-ai adapter does, from the registered provider profile.
      providerRetryPolicy(id: string) {
        return resolveRetryPolicy(profiles.get(id)?.retryPolicy, id)
      }
      stream(options: any) {
        return synthetic(options)
      }
    })()
  } else
    ctx.provide('llm', {
      async prepareCall(config: any) {
        return {
          config,
          adapterDefaults: {},
          context: { contextWindow: group.models.find(row => row.id === config.model)?.context },
          stream(options: any) {
            return ctx.waterfall('llm/stream', options, () => synthetic(options))
          }
        }
      }
    })
  for (const name of [
    'session-data-persisted',
    'session-store',
    'session-projection',
    'agent',
    'system-prompt',
    'tools',
    'tool-registry-native',
    'agent-loop'
  ]) {
    const mod = await load('@deepseek-ai/dsh-' + name)
    const config =
      name === 'system-prompt' ? { includeHarnessIdentity: false, includeRuntimeContext: false } : {}
    await ctx.plugin(mod.default ?? mod, config).await()
  }
  assert.equal(ctx.get('sessionPersistence'), undefined)
  ctx.tools.register({
    name: 'count_step',
    description: 'Record one synthetic number in memory only.',
    parameters: { type: 'object', properties: { step: { type: 'integer' } }, required: ['step'] },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: string) => [{ type: 'text', text: value }]
    },
    async execute({ step }: { step: number }) {
      effects.push(step)
      return 'recorded-' + step
    }
  })
  const register = (id: string, profile: any) => {
    profiles.set(id, profile)
    const entry = adapter && ctx.llm.registerAdapter([id], adapter)
    return Object.assign(
      () => {
        profiles.delete(id)
        entry?.()
      },
      {
        replace(next: any) {
          profiles.set(id, next)
          entry?.replace([id])
        }
      }
    )
  }
  const publish = guarded ? await admission(t, ctx, startup ?? [group], register) : undefined
  if (startup) {
    const { summaryConfig, providerModels } = await load('../runtime/presets.mjs')
    if (!guarded) for (const row of startup) register(row.provider, providerModels(row.models))
    ctx.on(
      'llm/stream',
      (options: any, next: () => unknown) => {
        if (options.purpose === 'compaction') summaries.push(options)
        return next()
      },
      { global: true, prepend: true }
    )
    await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default).await()
    const plugin = (await load('@deepseek-ai/dsh-compaction-basic')).default
    // The real engine binds once, before any message or catalogue change.
    await ctx.plugin(plugin, guarded ? summaryConfig(startup) : {}).await()
    assert.ok(ctx.get('compaction'))
  }
  const handle = await ctx.agents.create({ sessionId: 'offline', agentOptions: { provider, model } })
  const { agent } = handle
  const events = (kind: string): any[] => agent.session.snapshotEvents().filter((e: any) => e.type === kind)
  let serial = 0
  const message = (kind: 'user' | 'retry' = 'user', prompt?: string) =>
    createUserMessage({
      source: { kind, rpcId: String(++serial) },
      content: kind === 'user' ? [{ type: 'text', text: prompt ?? 'request-' + serial }] : []
    })
  async function send(kind: 'user' | 'retry' = 'user', prompt?: string) {
    const turns = events('turn/end').length
    agent.followup(message(kind, prompt))
    await agent.whenIdle()
    assert.equal(events('turn/end').length, turns + 1)
    return events('turn/end').at(-1).data.reason
  }
  return {
    ctx,
    agent,
    calls,
    replies,
    effects,
    gates,
    events,
    send,
    message,
    publish,
    summaries,
    submitted,
    measurements,
    summaryReplies,
    profiles
  }
}
