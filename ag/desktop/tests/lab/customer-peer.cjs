// Installed only by the disposable screen bootstrap. The main process
// may reach one synthetic service and a single, negotiated consent callback.
// Never forward arbitrary loopback URLs, options, redirects, or browser links.
const { createHash } = require('node:crypto')

const chat = '/v1/chat/completions'
const endpoints = {
  '/api/v1/desktop/capabilities': 'GET',
  '/api/v1/desktop/token': 'POST',
  '/v1/models': 'GET',
  '/v1/usage': 'GET'
}
function allowed(path, method, withChat) {
  return path === chat
    ? withChat === true && method === 'POST'
    : Object.hasOwn(endpoints, path) && endpoints[path] === method
}
function localOrigin(site) {
  const url = new URL(site)
  return url.origin === site && url.protocol === 'http:' && url.hostname === '127.0.0.1' && +url.port >= 49152
}

function customerPeer(site, withChat, send, fixtureId, review = false) {
  if (!localOrigin(site) || !/^[a-f0-9]{32}$/.test(fixtureId)) throw Error('Expected private fixture')
  const origin = review === true ? site : 'https://api.getag.org'
  const counts = { consent: 0, callback: 0, exchanges: 0, chat: 0, refused: 0 }
  let pending
  const refuse = () => {
    counts.refused++
    throw Error('Unexpected customer screen request')
  }
  const parse = read => {
    try {
      return read()
    } catch {
      return refuse()
    }
  }
  const open = async address => {
    const link = parse(() => new URL(address))
    const p = link.searchParams
    const redirect = p.get('redirect_uri')
    if (
      counts.consent ||
      address !== origin + '/oauth/desktop/authorize?' + p ||
      link.origin !== origin ||
      link.pathname !== '/oauth/desktop/authorize' ||
      link.username ||
      link.password ||
      link.hash ||
      p.size !== 6 ||
      p.get('response_type') !== 'code' ||
      p.get('client_id') !== 'ag-desktop' ||
      p.get('code_challenge_method') !== 'S256' ||
      !/^[\w-]{43}$/.test(p.get('state')) ||
      !/^[\w-]{43}$/.test(p.get('code_challenge')) ||
      !/^http:\/\/127\.0\.0\.1:\d{5}\/ag\/callback$/.test(redirect)
    )
      return refuse()
    const callback = parse(() => new URL(redirect))
    if (!localOrigin(callback.origin) || callback.origin === site) return refuse()
    counts.consent++
    pending = { redirect, challenge: p.get('code_challenge') }
    callback.searchParams.set('state', p.get('state'))
    callback.searchParams.set('code', 'a'.repeat(43))
    const result = await send(callback, { method: 'GET', redirect: 'error' })
    if (result.status !== 200 || !(await result.text()).includes('AG_>')) return refuse()
    counts.callback++
    return true
  }
  const fetch = async (address, options) => {
    const dst = parse(() => new URL(address))
    const path = dst.pathname
    if (
      address !== origin + path ||
      !allowed(path, options?.method, withChat) ||
      options.redirect !== 'error'
    )
      return refuse()
    const headers = parse(() => new Headers(options.headers))
    if (headers.has('host') || headers.has('origin') || headers.has('cookie')) return refuse()
    if (path.endsWith('/token')) {
      const payload = parse(() => JSON.parse(options.body))
      if (
        !pending ||
        !payload ||
        Object.keys(payload).length !== 4 ||
        counts.exchanges ||
        payload.grant_type !== 'authorization_code' ||
        payload.code !== 'a'.repeat(43) ||
        payload.redirect_uri !== pending.redirect ||
        !/^[\w-]{43}$/.test(payload.code_verifier) ||
        createHash('sha256').update(payload.code_verifier).digest('base64url') !== pending.challenge
      )
        return refuse()
      pending = undefined
      counts.exchanges++
    }
    if (path === chat) counts.chat++
    headers.set('x-ag-screen-fixture', fixtureId)
    return send(new URL(path, site), {
      method: options.method,
      body: options.body,
      signal: options.signal,
      headers,
      redirect: 'error'
    })
  }
  return { fetch, open, counts }
}
module.exports = { allowed, customerPeer, localOrigin }
