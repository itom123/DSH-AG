import { tr } from '../i18n.ts'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { listenLocal } from './loopback.ts'
import { Problem, type Issue } from '../shared.ts'
import type { Installation } from './installation.ts'
import { request, prefix, parseSession, nonce, revoke, grantOf, type Session } from './client.ts'
import { requestedScope, selectExchange } from './delivery-protocol.ts'
import type { DeliveryController } from './delivery.ts'

// Takes a grant that this sign-in will not return: it is only ever revoked.
export type Retire = (grant: Promise<Session>) => Promise<void>
// A renewal requires image consent and, for a signed grant, the same signed
// installation. It never falls back to a narrower flow or an unsigned grant.
export type PairOptions = { images?: boolean; deviceId?: string; retire?: Retire }

// Mutable for tests only.
export const exchangeTiming = {
  // The longest an exit waits for exchanges in flight and for retiring their
  // grants. One exchange takes at most 15 s, one revocation 8 s.
  exit: 25000
}

export async function pair(
  origin: string,
  open: (uri: string) => Promise<void>,
  show: (text: string) => void,
  signal: AbortSignal,
  device?: Installation,
  options: PairOptions = {}
) {
  return (await pairPersonal(origin, open, show, signal, device, options)).session
}

// Negotiate once, before opening the browser. A signed installation uses
// the signed exchange even when AG also offers unsigned personal receipts.
// There is no fallback once an exchange has started.
export async function pairPersonal(
  origin: string,
  open: (uri: string) => Promise<void>,
  show: (text: string) => void,
  signal: AbortSignal,
  device: Installation | undefined,
  options: PairOptions & { delivery?: DeliveryController; current?: Session }
) {
  const caps = await request(origin, prefix + 'capabilities', signal)
  const current = options.current
  const bound = current?.deviceId ?? options.deviceId
  const signed = caps.device_keys === true
  const exchange = selectExchange(caps, { deviceBound: bound !== undefined })
  const scope = requestedScope(caps)
  if (current?.managed || (options.images && !scope.images) || (bound && (!signed || device?.id !== bound)))
    throw new Problem('imagesUnsupported')
  if (signed && !device) throw new Problem('protocol')
  const authorize = (stop: AbortSignal) => authorizeInBrowser(origin, open, show, stop, scope)
  if (exchange === 'delivery-v1') {
    if (!options.delivery || !!options.images !== !!current) throw new Problem('protocol')
    const session = await options.delivery.start(
      current
        ? { mode: 'renewal', owner: current.owner, replaces: grantOf(current.refresh), ...scope }
        : { mode: 'login', ...scope },
      authorize,
      signal
    )
    return { session, delivered: true }
  }
  const session = await exchangeCode(
    origin,
    await authorize(signal),
    signal,
    signed ? device : undefined,
    options
  )
  return { session, delivered: false }
}

async function authorizeInBrowser(
  origin: string,
  open: (uri: string) => Promise<void>,
  show: (text: string) => void,
  signal: AbortSignal,
  scope: ReturnType<typeof requestedScope>
) {
  const verifier = nonce()
  const state = nonce()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 5000, headersTimeout: 5000 })
  server.maxConnections = 8
  try {
    const host = '127.0.0.1:' + (await listenLocal(server, signal))
    const redirect = 'http://' + host + '/ag/callback'
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: 'ag-desktop',
      redirect_uri: redirect,
      state,
      code_challenge_method: 'S256',
      code_challenge: challenge
    })
    if (scope.wallets) params.set('wallets', '1')
    if (scope.images) params.set('images', '1')
    const code = await new Promise<string>((resolve, reject) => {
      let used = false
      const timer = setTimeout(() => end(undefined, 'timeout'), 180000)
      function abort() {
        end(undefined, 'denied')
      }
      function end(value?: string, error: Issue = 'denied') {
        if (used) return
        used = true
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        if (value) resolve(value)
        else reject(new Problem(error))
      }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) return abort()
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('Connection', 'close')
        const raw = req.url || ''
        const qs = new URLSearchParams(raw.split('?')[1])
        const value = qs.get('code')
        const refused = qs.get('error') === 'access_denied'
        if (
          used ||
          req.headers.host !== host ||
          req.method !== 'GET' ||
          !raw.startsWith('/ag/callback?') ||
          raw.split('?').length !== 2 ||
          qs.size !== 2 ||
          qs.get('state') !== state ||
          !(refused || (value && /^[\w-]{43}$/.test(value)))
        ) {
          res.writeHead(400).end('Invalid callback')
          return
        }
        res.end(refused ? tr('已取消。请关闭本页。') : tr('已收到授权码。请返回 AG_>。'), () =>
          end(value ?? undefined)
        )
      })
      show(state.slice(0, 6).toUpperCase())
      void open(origin + '/oauth/desktop/authorize?' + params).catch(() => end(undefined, 'offline'))
    })
    return { code, verifier, redirect }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

async function exchangeCode(
  origin: string,
  { code, verifier, redirect }: Awaited<ReturnType<typeof authorizeInBrowser>>,
  signal: AbortSignal,
  signed: Installation | undefined,
  options: PairOptions
) {
  // Without a queue, revoke at once and on a best-effort basis.
  const retire: Retire =
    options.retire ?? (grant => grant.then(s => revoke(origin, s.refresh)).catch(() => undefined))
  // Until the code is sent, a cancellation stops everything. Afterwards AG
  // may already have issued a grant and only its reply names it: the
  // exchange runs to its own time limit and is never repeated. A reply
  // that arrives after a cancellation goes to `retire`, never to the caller.
  if (signal.aborted) throw new Problem('denied')
  const exchange = request(origin, prefix + 'token', new AbortController().signal, {
    grant_type: 'authorization_code',
    code_verifier: verifier,
    code,
    ...(signed ? { device: signed.proof(code) } : {}),
    redirect_uri: redirect
  }).then(parseSession)
  const session = await new Promise<Session>((resolve, reject) => {
    let cancelled = false
    const cancel = () => {
      cancelled = true
      reject(new Problem('denied'))
      void retire(exchange)
    }
    signal.addEventListener('abort', cancel, { once: true })
    // Exactly one owner: the caller, or `retire` after a cancellation.
    exchange.then(
      value => {
        if (cancelled) return
        signal.removeEventListener('abort', cancel)
        resolve(value)
      },
      (e: unknown) => {
        signal.removeEventListener('abort', cancel)
        reject(e)
      }
    )
  })
  if (session.deviceId !== signed?.id) {
    await retire(Promise.resolve(session))
    throw new Problem('protocol')
  }
  return session
}
