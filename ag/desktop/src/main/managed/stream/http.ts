import type { IncomingMessage, ServerResponse } from 'node:http'
import { createManagedStream, refuse } from './index.ts'
import { MAX_REQUEST, type ModelChoices } from './models.ts'
import type { Scope } from './gateway.ts'

// For a dedicated IPv4 loopback listener owned by the host. Use a new proof for
// every binding. Never expose the models, image or control routes to the SDK.
type Chat = ReturnType<typeof createManagedStream>['chat']
export function managedChatHandler(
  scope: Scope,
  choices: ModelChoices | ((dispatch: string[] | undefined) => Chat | undefined | Promise<Chat | undefined>),
  port: number,
  proof: string
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9_-]{32,128}$/.test(proof))
    throw new Error('Invalid managed route')
  const fixed = typeof choices === 'function' ? undefined : createManagedStream(scope, choices).chat
  const signal = scope.signal
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const headers = req.headersDistinct
    if (
      signal.aborted ||
      req.method !== 'POST' ||
      req.url !== '/v1/chat/completions' ||
      req.socket.remoteAddress !== '127.0.0.1' ||
      headers.host?.length !== 1 ||
      headers.host[0] !== '127.0.0.1:' + port ||
      headers.authorization?.length !== 1 ||
      headers.authorization[0] !== 'Bearer ' + proof ||
      headers.origin ||
      headers['content-encoding'] ||
      headers['content-type']?.length !== 1 ||
      headers['content-type'][0]?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
    ) {
      refuse(res, 'MANAGED_OWNER_DENIED')
      return
    }

    const abort = () => {
      res.destroy()
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      // Local attribution stops here. The gateway only gets the parsed body.
      const length = Number(req.headers['content-length'])
      if (!Number.isSafeInteger(length) || length < 2 || length > MAX_REQUEST) {
        refuse(res, 'MANAGED_INVALID_REQUEST')
        return
      }
      const bytes = new Uint8Array(length)
      let at = 0
      for await (const part of req as AsyncIterable<Buffer>) {
        if (signal.aborted || res.destroyed) return
        if (at + part.byteLength > length) return refuse(res, 'MANAGED_INVALID_REQUEST')
        bytes.set(part, at)
        at += part.byteLength
      }
      if (at !== length) return refuse(res, 'MANAGED_INVALID_REQUEST')
      const chat = typeof choices === 'function' ? await choices(headers['x-ag-dispatch']) : fixed
      if (signal.aborted || res.destroyed) return
      if (!chat) return refuse(res, 'MANAGED_MODEL_UNAVAILABLE')
      await chat(bytes, res)
    } catch {
      if (!signal.aborted && !res.destroyed && !res.headersSent) refuse(res, 'MANAGED_INVALID_REQUEST')
      else res.destroy()
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
}
