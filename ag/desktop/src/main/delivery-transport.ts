import { prefix } from './client.ts'
import {
  DELIVERY_BODY_LIMIT,
  DELIVERY_RESPONSE_LIMIT,
  DeliveryProblem,
  parseRefusal,
  strictJSON,
  type DeliveryReason
} from './delivery-protocol.ts'

export type DeliveryEndpoint = 'prepare' | 'status' | 'ack' | 'cancel'
// ok: HTTP 200 with a strictly parsed JSON body, not yet validated as a DTO.
// refused: a recognised fixed {code,reason,message} refusal.
// uncertain: the request may or may not have taken effect. Never a reason to
// fall back to the legacy exchange: retry the same identity, ask status or cancel.
export type DeliveryReply =
  | { kind: 'ok'; data: unknown }
  | { kind: 'refused'; reason: DeliveryReason }
  | { kind: 'uncertain'; cause: 'aborted' | 'timeout' | 'offline' | 'malformed' | 'status' }

export const deliveryPath = (endpoint: DeliveryEndpoint) => prefix + 'delivery/v1/' + endpoint

class Malformed extends Error {}
// Like smallJSON, a bounded read. The text is decoded strictly and parsed by
// strictJSON, because JSON.parse would accept duplicate keys.
async function boundedText(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > DELIVERY_RESPONSE_LIMIT) throw new Malformed()
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
  } catch {
    throw new Malformed()
  }
}

// One POST with the same guards as client.request: no redirect, no bearer or
// cookie, bounded time and size. The body is flat and at most 2048 bytes.
export async function deliveryPost(
  origin: string,
  endpoint: DeliveryEndpoint,
  body: Record<string, string>,
  signal: AbortSignal,
  timeout = 15000
): Promise<DeliveryReply> {
  const payload = JSON.stringify(body)
  if (Buffer.byteLength(payload) > DELIVERY_BODY_LIMIT) throw new DeliveryProblem('protocol')
  const deadline = AbortSignal.timeout(timeout)
  const lost = (e: unknown): DeliveryReply => {
    if (e instanceof Malformed) return { kind: 'uncertain', cause: 'malformed' }
    if (signal.aborted) return { kind: 'uncertain', cause: 'aborted' }
    if (deadline.aborted || (e instanceof Error && e.name === 'TimeoutError'))
      return { kind: 'uncertain', cause: 'timeout' }
    return { kind: 'uncertain', cause: 'offline' }
  }
  let status: number, typed: boolean, source: string
  try {
    const response = await fetch(origin + deliveryPath(endpoint), {
      method: 'POST',
      redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: payload,
      signal: AbortSignal.any([signal, deadline])
    })
    status = response.status
    typed = /^application\/json\s*(?:;|$)/i.test(response.headers.get('content-type') ?? '')
    source = await boundedText(response)
  } catch (e) {
    return lost(e)
  }
  let data: unknown
  try {
    data = typed ? strictJSON(source) : undefined
  } catch {
    data = undefined
  }
  if (status === 200)
    return data === undefined ? { kind: 'uncertain', cause: 'malformed' } : { kind: 'ok', data }
  const reason = data === undefined ? undefined : parseRefusal(status, data)
  // Prepare may require a device signature. ACK may reject a policy change.
  // Neither response can settle a different operation.
  if (
    (reason === 'DESKTOP_APPROVAL_REQUIRED' && endpoint !== 'prepare') ||
    (reason === 'DESKTOP_ASSIGNMENT_CHANGED' && endpoint !== 'ack')
  )
    return { kind: 'uncertain', cause: 'status' }
  return reason ? { kind: 'refused', reason } : { kind: 'uncertain', cause: 'status' }
}
