// Managed v1. Project model content from complete events only. No upstream headers,
// diagnostics, response ids, model aliases, costs, or retry instructions cross this boundary.
import { randomUUID } from 'node:crypto'
import { exactCode, GENERIC_ERROR_CODE, type ManagedErrorCode } from './errors.ts'
import { readStrictJson } from './strict-json.ts'

const FRAME_BYTES = 1 << 20
const STREAM_BYTES = 64 << 20
const DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
type Obj = Record<string, unknown>
export const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const own = (source: Obj, key: string): unknown => (Object.hasOwn(source, key) ? source[key] : undefined)
export const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const hasError = (source: Obj): boolean => {
  const error = own(source, 'error')
  return error !== undefined && error !== null
}

export class Refusal {
  readonly code: ManagedErrorCode
  constructor(code: ManagedErrorCode = GENERIC_ERROR_CODE) {
    this.code = code
  }
}

export function strictValue(bytes: Uint8Array): unknown {
  const read = readStrictJson(DECODER.decode(bytes), bytes.byteLength, 64)
  if (!read.ok) throw new Refusal()
  return read.value
}

function checked(value: unknown): Obj {
  if (!isObj(value) || hasError(value)) throw new Refusal(exactCode(value))
  return value
}

const FINISH = new Set(['stop', 'length', 'tool_calls', 'function_call', 'content_filter'])
const ROLES = new Set(['assistant', 'tool', 'function'])
const TEXT_KEYS = ['content', 'reasoning_content', 'reasoning', 'refusal'] as const
const USAGE_INTS = [
  'prompt_tokens',
  'completion_tokens',
  'total_tokens',
  'input_tokens',
  'output_tokens'
] as const
const USAGE_DETAILS: Readonly<Record<string, readonly string[]>> = {
  prompt_tokens_details: ['cached_tokens', 'audio_tokens'],
  completion_tokens_details: [
    'reasoning_tokens',
    'audio_tokens',
    'accepted_prediction_tokens',
    'rejected_prediction_tokens'
  ],
  input_tokens_details: ['text_tokens', 'image_tokens', 'cached_tokens'],
  output_tokens_details: ['text_tokens', 'image_tokens', 'reasoning_tokens']
}

// Keep the counters separate, including cache reads and reasoning. pi-ai
// interprets these itself. Usage is optional and never a local quota or cost.
export function projectUsage(value: unknown): Obj | undefined {
  if (value == null) return undefined
  const source = checked(value)
  const out: Obj = {}
  for (const key of USAGE_INTS) {
    const item = own(source, key)
    if (isCount(item)) out[key] = item
  }
  for (const [name, keys] of Object.entries(USAGE_DETAILS)) {
    const detail = own(source, name)
    if (!isObj(detail)) continue
    const inner: Obj = {}
    for (const key of keys) {
      const item = own(detail, key)
      if (isCount(item)) inner[key] = item
    }
    if (Object.keys(inner).length) out[name] = inner
  }
  return Object.keys(out).length ? out : undefined
}

function projectFunction(value: unknown): Obj {
  const input = checked(value)
  const out: Obj = {}
  for (const key of ['name', 'arguments']) {
    const item = own(input, key)
    if (item === undefined || item === null) continue
    if (typeof item !== 'string') throw new Refusal()
    out[key] = item
  }
  return out
}

function projectToolCall(value: unknown): Obj {
  const input = checked(value)
  const out: Obj = {}
  const index = own(input, 'index')
  if (index !== undefined) {
    if (!isCount(index) || index > 1023) throw new Refusal()
    out['index'] = index
  }
  const id = own(input, 'id')
  if (id !== undefined && id !== null) {
    if (typeof id !== 'string' || id.length > 512 || /[\r\n\0]/.test(id)) throw new Refusal()
    out['id'] = id
  }
  const type = own(input, 'type')
  if (type === 'function') out['type'] = type
  else if (type !== undefined && type !== null) throw new Refusal()
  const fn = own(input, 'function')
  if (fn !== undefined && fn !== null) out['function'] = projectFunction(fn)
  return out
}

function projectDelta(source: Obj, legacyId: string): Obj {
  const out: Obj = {}
  const role = own(source, 'role')
  if (role != null) {
    if (typeof role !== 'string' || !ROLES.has(role)) throw new Refusal()
    out.role = role
  }
  for (const key of TEXT_KEYS) {
    const item = own(source, key)
    if (item === undefined) continue
    if (item !== null && typeof item !== 'string') throw new Refusal()
    out[key] = item
  }
  const calls = own(source, 'tool_calls')
  const legacy = own(source, 'function_call')
  if (calls != null) {
    if (!Array.isArray(calls) || calls.length > 1024 || legacy != null) throw new Refusal()
    out.tool_calls = calls.map(projectToolCall)
  } else if (legacy != null) {
    // pi-ai reads tool_calls only. Keep the same synthetic call id for every
    // legacy fragment. Never parse or concatenate the partial argument JSON.
    out.tool_calls = [{ index: 0, id: legacyId, type: 'function', function: projectFunction(legacy) }]
  }
  return out
}

const isPing = (value: Obj): boolean => {
  const keys = Object.keys(value)
  return keys.length === 1 && keys[0] === 'type' && value['type'] === 'ping'
}

// The managed14 byte scanner with one fixed event buffer. Suspend at each frame
// so a blocked write cannot queue an entire upstream chunk.
export class ManagedReplyFilter {
  readonly #model: string
  readonly #id = 'chatcmpl-managed-' + randomUUID()
  readonly #legacyId = 'call_' + randomUUID()
  readonly #event = new Uint8Array(FRAME_BYTES)
  #length = 0
  #wireBytes = 0
  #total = 0
  #lineStart = 0
  #lastCR = false
  #first = true
  #finished = false
  #done = false

  readonly #allowTools: boolean
  constructor(model: string, allowTools = true) {
    this.#model = model
    this.#allowTools = allowTools
  }

  get done() {
    return this.#done
  }

  *write(chunk: Uint8Array): Generator<string> {
    for (let i = 0; i < chunk.length && !this.#done; i++) {
      if (++this.#total > STREAM_BYTES) throw new Refusal()
      const byte = chunk[i]!
      const skip = this.#lastCR && byte === 10
      this.#lastCR = byte === 13
      if (skip && !this.#wireBytes) continue
      if (++this.#wireBytes > FRAME_BYTES) throw new Refusal()
      if (skip) continue
      this.#event[this.#length++] = this.#lastCR ? 10 : byte
      if (byte !== 10 && byte !== 13) continue
      if (this.#length === this.#lineStart + 1) {
        const frame = this.#dispatch()
        this.#wireBytes = this.#length = this.#lineStart = 0
        if (frame !== undefined) yield frame
      } else this.#lineStart = this.#length
    }
  }

  #dispatch(): string | undefined {
    let text = DECODER.decode(this.#event.subarray(0, this.#length))
    if (this.#first && text.startsWith('\uFEFF')) text = text.slice(1)
    this.#first = false
    const data: string[] = []
    let isError = false
    for (const line of text.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon < 0 ? line : line.slice(0, colon)
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'data') data.push(value)
      // Never let a second event field turn a failure back into content.
      if (field === 'event' && !['', 'message', 'chat.completion.chunk'].includes(value)) isError = true
    }
    const payload = data.join('\n').trim()
    if (!payload && !isError) return
    if (!isError && payload === '[DONE]') return this.#finish()
    const parsed = readStrictJson(payload, FRAME_BYTES, 64)
    if (!parsed.ok || isError) throw new Refusal(exactCode(parsed.ok ? parsed.value : payload))
    const frame = checked(parsed.value)
    if (isPing(frame)) return
    const { choices, object, type } = frame
    if (
      (object !== undefined && object !== 'chat.completion.chunk') ||
      (type !== undefined && type !== 'chat.completion.chunk' && type !== 'chat.completion') ||
      !Array.isArray(choices) ||
      choices.length > 1
    )
      throw new Refusal(exactCode(frame))
    const usage = projectUsage(frame.usage)
    const clean = []
    if (choices.length) {
      const choice = checked(choices[0])
      const finish = choice.finish_reason ?? null
      if (
        (choice.index !== undefined && choice.index !== 0) ||
        (finish !== null && (typeof finish !== 'string' || !FINISH.has(finish))) ||
        (choice.delta === undefined && finish === null) ||
        this.#finished
      )
        throw new Refusal(exactCode(choice))
      const delta = projectDelta(checked(choice.delta === undefined ? {} : choice.delta), this.#legacyId)
      // Reject before yielding the frame. A tool-free request cannot
      // acquire executable tool output from a nonconforming upstream.
      if (!this.#allowTools && (delta.tool_calls !== undefined || delta.role === 'tool' || delta.role === 'function' ||
          finish === 'tool_calls' || finish === 'function_call')) throw new Refusal()
      clean.push({ index: 0, delta, finish_reason: finish })
      this.#finished = finish !== null
    } else if (!usage) throw new Refusal(exactCode(frame))
    const projected = {
      id: this.#id,
      object: 'chat.completion.chunk',
      model: this.#model,
      choices: clean,
      usage
    }
    return 'data: ' + JSON.stringify(projected) + '\n\n'
  }

  #finish(): string {
    if (!this.#finished) throw new Refusal()
    this.#done = true
    return 'data: [DONE]\n\n'
  }

  // Some gateways close immediately after a complete finish_reason frame.
  end(): string | undefined {
    if (this.#done) return
    if (this.#length) throw new Refusal()
    return this.#finish()
  }
}
