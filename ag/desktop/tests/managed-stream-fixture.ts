import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import {
  createManagedStream,
  type ManagedController,
  type ModelChoices,
  type Scope
} from '../src/main/managed/stream/index.ts'

export class Sink extends EventEmitter {
  status = 0
  headers: Record<string, string> = {}
  text = ''
  writableEnded = false
  writableNeedDrain = false
  destroyed = false
  get response() {
    return this as unknown as ServerResponse
  }
  get headersSent() {
    return this.status !== 0
  }
  writeHead(status: number, headers: Record<string, string>) {
    this.status = status
    this.headers = headers
  }
  write(frame: string) {
    this.text += frame
    this.emit('write')
    return !this.writableNeedDrain
  }
  end(frame = '') {
    this.text += frame
    this.writableEnded = true
  }
  destroy() {
    this.destroyed = true
    this.emit('close')
  }
}

export const binding = {
  employeeId: '00000000-0010-4000-8000-000000000001',
  deviceId: 'a'.repeat(32),
  groupId: 31,
  epoch: 1
}
export const choices: ModelChoices = {
  binding,
  ceiling: 'medium',
  chat: [
    {
      id: 'fixture-chat-alias',
      efforts: ['low', 'medium'],
      effortSource: 'authenticated',
      limitedByGroupCeiling: true
    }
  ],
  images: ['fixture-image-alias']
}
export const request = {
  model: 'fixture-chat-alias',
  messages: [{ role: 'user', content: 'Hello 世界' }],
  stream: true
}
export const image = {
  model: 'fixture-image-alias',
  prompt: 'synthetic',
  n: 1,
  size: '1024x1024',
  response_format: 'b64_json'
}
export const json = (obj: unknown) => Buffer.from(JSON.stringify(obj))
export const data = (obj: unknown) => 'data: ' + JSON.stringify(obj) + '\n\n'
export const chunk = (delta: unknown, finish_reason: string | null = null) =>
  data({ choices: [{ index: 0, delta, finish_reason }] })
export const done = 'data: [DONE]\n\n'
export const valid = chunk({ role: 'assistant', content: 'hey' }, 'stop') + done
export const sentinel = 'SYNTHETIC_PRIVATE_DIAGNOSTIC'
export function response(
  value: string | ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>,
  status = 200,
  type = 'text/event-stream'
) {
  return new Response(value, {
    status,
    headers: {
      'content-type': type,
      'retry-after': '2',
      'x-request-id': sentinel,
      'set-cookie': sentinel,
      'x-should-retry': 'true'
    }
  })
}

type Request = Parameters<ManagedController['gateway']>[1]
export function fixture(make: () => Response | Promise<Response>, timeout = 2000) {
  const calls: { op: string; request: Request }[] = []
  const hints: Parameters<Scope['revalidate']>[0][] = []
  const owner = new AbortController(),
    grant = new AbortController()
  const s = { binding: { ...binding }, images: true, phase: 'active', live: true, released: 0 }
  const controller: ManagedController = {
    status: () => s,
    binding: () => s.binding,
    async gateway(op, request) {
      calls.push({ op, request })
      const answer = await make()
      return {
        ok: true,
        response: answer,
        signal: grant.signal,
        isCurrent: () => s.live,
        release: () => {
          s.released++
        }
      }
    }
  }
  const scope = {
    controller,
    signal: owner.signal,
    idleTimeoutMs: timeout,
    revalidate(h: (typeof hints)[number]) {
      hints.push(h)
    }
  }
  const route = createManagedStream(scope, choices)
  const sink = new Sink()
  return {
    owner,
    grant,
    s,
    calls,
    hints,
    controller,
    scope,
    route,
    sink,
    chat: (bytes: Uint8Array = json(request), signal?: AbortSignal) =>
      route.chat(bytes, sink.response, signal)
  }
}
