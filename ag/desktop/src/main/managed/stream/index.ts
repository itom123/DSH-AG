// Main-process only. Bind once per engine and authenticated catalogue. Hand DSH
// only the loopback address, ephemeral proof, chat choices and retry policy.
import { once } from 'node:events'
import { projectChat } from '../../route-contract.ts'
import type { ServerResponse } from 'node:http'
import {
  errorBody,
  GENERIC_ERROR_CODE,
  recommendedStatus,
  safeReplyHeaders,
  type ManagedErrorCode
} from './errors.ts'
import { current, readBody, run, type Result, type Scope } from './gateway.ts'
import { prepare, projectImage, projectMetadata, snapshot, type ModelChoices } from './models.ts'
import { ManagedReplyFilter, Refusal, strictValue } from './reply.ts'

export type { ManagedController, Scope, Result } from './gateway.ts'
export type { ModelChoices, ChatMetadata } from './models.ts'
export type { ManagedErrorCode } from './errors.ts'
export const managedRetryPolicy = Object.freeze({ mode: 'normal', maxRetries: 0 } as const)

export function refuse(res: ServerResponse, code: ManagedErrorCode) {
  if (!res.headersSent) {
    res.writeHead(recommendedStatus(code), safeReplyHeaders('chat-json'))
    res.end(errorBody(code))
  } else res.end('data: ' + errorBody(code) + '\n\n')
}

function failure(error: unknown) {
  return { ok: false, code: error instanceof Refusal ? error.code : GENERIC_ERROR_CODE } as const
}
const cancelled = { ok: false, code: 'CANCELLED' } as const

export function createManagedStream(
  config: Scope,
  choices: ModelChoices,
  claimChat?: (model: string) => (() => boolean) | undefined,
  toolFree = false
) {
  const scope = { ...config }
  const models = snapshot(choices)
  const { binding } = models

  /** Only call on a fresh, authenticated loopback response. No body is sent to a different session. */
  async function chat(bytes: Uint8Array, res: ServerResponse, signal?: AbortSignal): Promise<Result<void>> {
    const client = new AbortController()
    const close = () => client.abort()
    const peer = signal ? AbortSignal.any([client.signal, signal]) : client.signal
    const gone = () => peer.aborted || res.destroyed || res.writableEnded || !current(scope, binding, 'chat')
    const disconnect = () => {
      if (!res.destroyed) res.destroy()
      return cancelled
    }
    if (gone() || res.headersSent) return disconnect()
    res.once('close', close)
    res.once('error', close)
    try {
      let result: Result<void>
      let framed = false
      try {
        const { body, model, fresh } = prepare('chat', bytes, models, toolFree)
        const dispatch = claimChat?.(model)
        if (claimChat && !dispatch) throw new Refusal('MANAGED_MODEL_UNAVAILABLE')
        // canDispatch runs after proof, in the same turn as the signed POST.
        // Do not attach this one-use gate to delivery or response reads.
        const request = { ...scope, canDispatch: () =>
          fresh() && (scope.canDispatch?.() ?? true) && (dispatch?.() ?? true) }
        result = await run(request, binding, 'chat', body, peer, async flow => {
          framed = true
          const route = models.routes?.get(model)
          const allowTools = !toolFree && route?.kind === 'chat' && projectChat(route)?.route?.tools === true
          const filter = new ManagedReplyFilter(model, allowTools)
          const write = async (frame: string) => {
            flow.check()
            if (!res.headersSent) res.writeHead(200, safeReplyHeaders('chat-sse'))
            if (!res.write(frame)) {
              if (flow.signal.aborted) throw new Refusal()
              await once(res, 'drain', { signal: flow.signal })
            }
            flow.check()
          }
          while (!filter.done) {
            const part = await flow.read()
            if (part === undefined) break
            for (const frame of filter.write(part)) {
              if (!filter.done) await write(frame)
            }
          }
          filter.end()
        })
      } catch (error) {
        result = failure(error)
      }
      if (gone() || res.writableNeedDrain || (!result.ok && result.code === 'CANCELLED')) return disconnect()
      // Commit just one terminal marker after the last authority check. Once C
      // has opened SSE even an initial event:error stays an HTTP 200 framed error.
      if (framed && !res.headersSent) res.writeHead(200, safeReplyHeaders('chat-sse'))
      if (result.ok) res.end('data: [DONE]\n\n')
      else if (result.code !== 'CANCELLED') refuse(res, result.code)
      return result
    } catch {
      return disconnect()
    } finally {
      res.off('close', close)
      res.off('error', close)
    }
  }

  /** Accept only proof.imageRequestBody(...) bytes. This tool never shares a chat route. */
  async function image(
    bytes: Uint8Array,
    signal?: AbortSignal
  ): Promise<Result<ReturnType<typeof projectImage>>> {
    if (signal?.aborted || !current(scope, binding, 'chat')) return cancelled
    if (!current(scope, binding, 'images')) return { ok: false, code: 'MANAGED_OWNER_DENIED' }
    try {
      const { body, fresh } = prepare('images', bytes, models)
      const request = { ...scope, canDispatch: () => fresh() && (scope.canDispatch?.() ?? true) }
      return await run(request, binding, 'images', body, signal, async flow =>
        projectImage(strictValue(await readBody(flow)))
      )
    } catch (error) {
      return failure(error)
    }
  }

  /** Project inside the verified grant. Raw rows never cross the main-process boundary. */
  function catalog<T>(project: (data: unknown) => T, signal?: AbortSignal) {
    return run(scope, binding, 'models', undefined, signal, async flow =>
      project(strictValue(await readBody(flow, 2 << 20)))
    )
  }

  function metadata(signal?: AbortSignal) {
    return catalog(value => projectMetadata(value, models), signal)
  }

  return Object.freeze({ chat, image, metadata, catalog })
}
