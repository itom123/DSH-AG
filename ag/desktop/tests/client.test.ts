import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { Connection, errorFor, models, nonce, parseSession, request, usage } from '../src/main/client.ts'
import { usageLabel, usageStatus } from '../src/shared.ts'
import { pair } from '../src/main/pair.ts'
import { grant, rejects, session, site } from './fixture.ts'

test('catalog accepts only concrete text models and explicit vision declarations', () => {
  const catalog = models({
    data: [
      { id: 'group/model', input_modalities: ['text', 'image'], context_window: 8192 },
      { id: 'only-text' },
      { id: 'only-text', supports_vision: true },
      { id: 'invalid model' },
      { id: 'image-tool', output_modalities: ['image'] },
      { id: 'no-tools', supports_tools: false },
      { id: 'fake*' },
      { id: 'whisper-large' },
      { id: 'text-embedding-3-large' },
      { id: 'tts-1' },
      { id: 'audio', output_modalities: ['audio'] }
    ]
  })
  assert.deepEqual(catalog, [
    { id: 'group/model', images: true, context: 8192 },
    { id: 'only-text', images: false, context: undefined }
  ])
  assert.deepEqual(models({ data: [] }), [])
  assert.throws(() => models({ items: [{ model: 'draft' }] }), rejects('protocol'))
})
test('quota-limited responses are not shared balances or subscription allowances', () => {
  const cap = usage({ mode: 'quota_limited', remaining: 7.5 })
  assert.equal(usageLabel(cap), '密钥剩余额度')
  assert.equal(usageStatus(cap), undefined)
  const timed = usage({ mode: 'quota_limited', rate_limits: [{ window: '1d', used: 0, limit: 12 }] })
  assert.equal(usageLabel(timed), '密钥限额')
  assert.equal(usageStatus(timed), '按时段')
  assert.equal(usageLabel(usage({ mode: 'unrestricted', balance: 0 })), '账户余额')
  assert.equal(usageLabel(usage({ mode: 'unrestricted', remaining: -1 })), '订阅额度')
  assert.equal(usageStatus(usage({ mode: 'unrestricted', remaining: -1 })), '不限额')
})

test('usage distinguishes shared account balance, subscription, unlimited and device quota', () => {
  const measured = usage({
    mode: 'unrestricted',
    planName: '钱包余额',
    balance: 0,
    remaining: 0,
    usage: { total: { total_tokens: 120, requests: 3, actual_cost: 0.004 }, today: { requests: 1 } }
  })
  assert.equal(measured.kind, 'balance')
  assert.equal(measured.remaining, 0)
  assert.equal(measured.plan, undefined)
  assert.equal(usage({ mode: 'quota_limited', planName: 'Legacy' }).plan, undefined)
  assert.equal(measured.tokens, 120)
  assert.equal(measured.cost, 0.004)
  assert.equal(measured.today, 1)
  assert.equal(usage({ mode: 'quota_limited', remaining: 0.3 }).kind, 'quota')
  const plan = usage({ mode: 'unrestricted', planName: 'Work', remaining: -1 })
  assert.equal(plan.kind, 'subscription')
  assert.equal(plan.plan, 'Work')
  assert.ok(plan.unlimited && plan.remaining === undefined)
  assert.deepEqual(
    usage({ mode: 'quota_limited', rate_limits: [{ window: '5h', limit: 20, used: 3 }] }).windows,
    [{ name: '5 小时', used: 3, limit: 20 }]
  )
  assert.deepEqual(
    usage({ mode: 'unrestricted', subscription: { weekly_limit_usd: 5, weekly_usage_usd: 0 } }).windows,
    [{ name: '本周', used: 0, limit: 5 }]
  )
  assert.throws(() => usage({}), rejects('protocol'))
})
test('known failures are actionable without exposing provider bodies', () => {
  for (const [status, reason, expected] of [
    [401, '', 'expired'],
    [403, 'DESKTOP_GROUP_DENIED', 'noGroup'],
    [403, 'API_KEY_DISABLED', 'expired'],
    [403, 'DESKTOP_DEVICE_LIMIT', 'deviceLimit'],
    [403, 'insufficient_balance', 'quota'],
    [402, '', 'quota'],
    [400, 'invalid_model', 'model'],
    [403, 'model_forbidden', 'modelForbidden'],
    [404, 'model_not_found', 'modelUnavailable'],
    [400, 'unsupported_reasoning_effort', 'modelUnsupported'],
    [429, '', 'rate'],
    [503, '', 'service']
  ] as const)
    assert.equal(errorFor(status, { error: { code: reason } }), expected)
})
test('single-flight rotation cannot change identity or fall back to a web credential', async t => {
  const old = session()
  old.renewAt = 0
  const next = grant(100, 7, old.access.split('.')[1])
  let count = 0,
    stored = 0
  const endpoint = await site(t, (req, res) => {
    count++
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/api/v1/desktop/token')
    assert.ok(!req.headers.authorization)
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(next))
  })
  const c = new Connection(endpoint, old, async () => {
    stored++
  })
  const values = await Promise.all([c.access(), c.access(), c.access()])
  assert.equal(count, 1)
  assert.equal(stored, 1)
  assert.ok(values.every(v => v === next.access_token))
  next.user_id = 200
  c.session.renewAt = 0
  await assert.rejects(c.access(), rejects('protocol'))
  assert.equal(stored, 1)
  assert.equal(c.session.owner, '100')
  await c.stop()
  await assert.rejects(c.access(), rejects('expired'))
  assert.throws(() => parseSession({ ...next, refresh_token: nonce() }), rejects('protocol'))
  assert.throws(() => parseSession({ ...next, protocol: 'browser-session' }), rejects('protocol'))
})
test('expired grant never reaches the network', async () => {
  const s = session()
  s.account.expires = Date.now() - 10
  const c = new Connection('http://127.0.0.1:1', s, async () => {})
  await assert.rejects(c.access(), rejects('expired'))
})
test('login verifies PKCE, exact callback and state, ignores invalid local requests', async t => {
  let url: URL | undefined
  let displayed = ''
  let verified = false
  const origin = await site(t, async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url?.endsWith('/capabilities')) {
      res.end('{"version":1,"pkce":"S256"}')
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const b = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    verified =
      b.grant_type === 'authorization_code' &&
      url?.searchParams.get('redirect_uri') === b.redirect_uri &&
      createHash('sha256').update(b.code_verifier).digest('base64url') ===
        url?.searchParams.get('code_challenge')
    res.end(JSON.stringify(grant()))
  })
  const session = await pair(
    origin,
    async address => {
      url = new URL(address)
      const state = url.searchParams.get('state')
      const callback = url.searchParams.get('redirect_uri')
      assert.equal(url.origin, origin)
      assert.equal(url.pathname, '/oauth/desktop/authorize')
      assert.equal(displayed, state?.slice(0, 6).toUpperCase())
      assert.ok(callback?.startsWith('http://127.0.0.1:'))
      assert.ok(Number(new URL(callback!).port) >= 49152)
      const good = callback + '?state=' + state + '&code=' + nonce()
      for (const wrong of [
        callback + '?state=other&code=' + nonce(),
        good + '&state=' + state,
        good + '&other=1',
        good.replace('callback', 'bad')
      ]) {
        const res = await fetch(wrong)
        assert.equal(res.status, 400)
        await res.text()
      }
      const res = await fetch(good)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
    },
    code => {
      displayed = code
    },
    AbortSignal.timeout(4000)
  )
  assert.equal(session.owner, '100')
  assert.ok(verified)
})
test('explicit refusal and cancellation close the callback', async t => {
  const origin = await site(t, (_req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end('{"version":1,"pkce":"S256"}')
  })
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    let address = ''
    await assert.rejects(
      pair(
        origin,
        async target => {
          const params = new URL(target).searchParams
          address = params.get('redirect_uri') + '?state=' + params.get('state') + '&error=access_denied'
          if (cancel) controller.abort()
          else await fetch(address)
        },
        () => {},
        controller.signal
      ),
      rejects('denied')
    )
    await assert.rejects(fetch(address))
  }
})
test('capability probe fails closed on old sites, redirects and oversized responses', async t => {
  let opens = 0
  const origin = await site(t, (req, res) => {
    if (req.url === '/big') {
      res.end('x'.repeat(2 * 1024 * 1024 + 1024))
      return
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/new' }).end()
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/html' }).end('no desktop')
  })
  const signal = AbortSignal.timeout(3000)
  await assert.rejects(
    pair(
      origin,
      async () => {
        opens++
      },
      () => {},
      signal
    ),
    rejects('pending')
  )
  assert.equal(opens, 0)
  await assert.rejects(request(origin, '/redirect', signal), rejects('offline'))
  await assert.rejects(request(origin, '/big', signal), rejects('limit'))
})

test('loopback HTTP stays on a private port and a cancelled bind cannot publish an address', async t => {
  const { createServer } = await import('node:http')
  const { listenLocal } = await import('../src/main/loopback.ts')
  const listener = createServer((_req, res) => {
    res.writeHead(204).end()
  })
  t.after(() => {
    listener.close()
    listener.closeAllConnections()
  })
  await assert.rejects(listenLocal(listener, AbortSignal.abort()))
  assert.equal(listener.address(), null)
  const port = await listenLocal(listener)
  assert.ok(port >= 49152 && port <= 65535)
  const address = listener.address()
  assert.ok(address && typeof address === 'object')
  assert.equal(address.address, '127.0.0.1')
  assert.equal(address.port, port)
  assert.equal((await fetch('http://127.0.0.1:' + port)).status, 204)
})

test('the native host receives a browser-safe port and binds it itself', async t => {
  const { createServer } = await import('node:http')
  const { availableWebPort } = await import('../src/main/loopback.ts')
  const port = await availableWebPort()
  assert.ok(port >= 49152 && port <= 65535)
  const host = createServer((_req, res) => res.end('private'))
  t.after(() => {
    host.close()
    host.closeAllConnections()
  })
  host.listen({ host: '127.0.0.1', port, exclusive: true })
  await once(host, 'listening')
  const response = await fetch('http://127.0.0.1:' + port)
  assert.equal(await response.text(), 'private')
})
