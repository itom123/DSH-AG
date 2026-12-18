// Personal image access renewal in the actual Electron shell, native view and
// product bridge, in either language. One synthetic AG on loopback serves the
// consent page, PKCE exchange, installation signature check, grants,
// revocation and a chat peer. No account, browser, key, paid call or provider
// is involved, and no picture is ever requested.
//   node tests/lab/electron-native.mjs --renewal [--english]
import assert from 'node:assert/strict'
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import messages from '../../src/en.json' with { type: 'json' }
import { interaction } from './studio-media.mjs'

const nonce = () => randomBytes(32).toString('base64url')
const digest = text => createHash('sha256').update(text).digest('base64url')
const flat = text =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const supported = { version: 1, pkce: 'S256', wallets: true, image_generation: true, device_keys: true }
const catalog = {
  data: [
    { id: 'claude-contract', input_modalities: ['text', 'image'] },
    { id: 'gpt-contract' },
    {
      id: 'gpt-image-2',
      supported_endpoints: ['/v1/images/generations'],
      supports_image_generation: true,
      output_modalities: ['image']
    }
  ]
}
const usage = {
  mode: 'unrestricted',
  planName: '钱包余额',
  remaining: 28.53,
  balance: 28.53,
  usage: { total: { requests: 0, total_tokens: 0, actual_cost: 0 } }
}
const marks = {
  first: 'RenewalFirst-61',
  firstAnswer: 'FirstAnswer-61',
  held: 'RenewalHeld-62',
  heldAnswer: 'HeldAnswer-62',
  draft: 'RenewalDraft-63',
  draftAnswer: 'DraftAnswer-63'
}
// What the synthetic AG saw. Records keep labels and flags, never a token.
const ag = {
  caps: supported,
  consent: 'approve',
  exchange: 'grant',
  images: [],
  hold: undefined,
  grants: new Map(),
  access: new Map(),
  refresh: new Map(),
  codes: new Map(),
  login: undefined,
  consents: [],
  exchanges: [],
  revoked: [],
  bearer: [],
  chats: [],
  rejected: [],
  pictures: 0,
  tokens: 0,
  revokes: 0,
  keys: 7,
  secrets: new Set()
}
let base
const report = { steps: [] }
const printed = []
const electronLog = []
// electron-native compares its own request counts with these after restarting.
const expected = { tokens: 0, revocations: 0 }
export const tokens = () => expected.tokens
export const revocations = () => expected.revocations
// Tests may read the synthetic AG directly.
export const syntheticAG = ag

export async function fixture(_home, _folder, session) {
  base = session
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
  return true
}
async function body(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1 << 20) throw Error('Oversized lab request')
    chunks.push(chunk)
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}
}
// The same identity rule as AG: the installation is its Ed25519 key.
function installation(proof, code) {
  if (typeof proof?.public_key !== 'string' || typeof proof.signature !== 'string') return undefined
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: proof.public_key }, format: 'jwk' })
    const message = Buffer.from('AG Desktop installation v1\n' + code)
    if (!verify(null, message, key, Buffer.from(proof.signature, 'base64url'))) return undefined
  } catch {
    return undefined
  }
  const id = createHash('sha256').update(Buffer.from(proof.public_key, 'base64url')).digest('hex')
  return { key: proof.public_key, id: id.slice(0, 32) }
}
function credentials(id, grant) {
  const access = 'agd1.' + id + '.' + nonce()
  const refresh = 'agdr1.' + id + '.' + nonce()
  for (const value of [access, refresh]) ag.secrets.add(value)
  ag.access.set(access, id)
  ag.refresh.set(refresh, id)
  grant.current = refresh
  return {
    label: base.label,
    user_id: grant.owner,
    group_id: base.group_id,
    group_name: base.group_name,
    group_platform: base.group_platform,
    key_id: grant.key,
    protocol: 'openai-completions',
    expires_in: 600,
    grant_expires: grant.expires,
    access_token: access,
    refresh_token: refresh,
    ...(grant.images.length ? { image_group_ids: grant.images } : {}),
    ...(grant.device ? { device_id: grant.device, managed: false } : {})
  }
}
function issue(label, owner, device, images) {
  const id = nonce()
  ag.secrets.add(id)
  const grant = {
    label,
    owner,
    device,
    images: [...images],
    revoked: false,
    unusable: label === 'unusable',
    key: ag.keys++,
    expires: Math.floor(Date.now() / 1000) + 6000
  }
  ag.grants.set(id, grant)
  return credentials(id, grant)
}
// AG's consent page. The lab browser follows its redirect to the loopback
// callback; "hold" leaves the page open, as a person who has not decided.
function consent(q, res) {
  const redirect = q.get('redirect_uri') ?? ''
  const state = q.get('state') ?? ''
  const record = {
    attempt: ag.consent,
    responseType: q.get('response_type'),
    client: q.get('client_id'),
    method: q.get('code_challenge_method'),
    challenge: /^[\w-]{43}$/.test(q.get('code_challenge') ?? ''),
    state: /^[\w-]{43}$/.test(state),
    wallets: q.get('wallets'),
    images: q.get('images'),
    loopback: /^http:\/\/127\.0\.0\.1:[1-9]\d{1,4}\/ag\/callback$/.test(redirect),
    // The public pairing code the desktop shows beside Cancel.
    pairing: state.slice(0, 6).toUpperCase()
  }
  ag.consents.push(record)
  if (!record.loopback || !record.challenge || !record.state || record.method !== 'S256')
    return send(res, 400, {})
  if (ag.consent === 'hold') {
    res.writeHead(202, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><p>Waiting</p>')
    return true
  }
  const back = new URL(redirect)
  back.searchParams.set('state', state)
  if (ag.consent === 'deny') back.searchParams.set('error', 'access_denied')
  else {
    const code = nonce()
    ag.secrets.add(code)
    ag.codes.set(code, { challenge: q.get('code_challenge'), redirect, used: false })
    back.searchParams.set('code', code)
  }
  res.writeHead(302, { Location: back.href }).end()
  return true
}
async function token(req, res) {
  ag.tokens++
  const data = await body(req)
  if (data.grant_type === 'refresh_token') return rotate(data, res)
  if (data.grant_type !== 'authorization_code' || typeof data.code !== 'string') return send(res, 400, {})
  // The shared lab browser answers the first sign-in with a fixed code.
  const login = !ag.login && data.code === 'a'.repeat(43)
  const record = { attempt: login ? 'login' : ag.exchange, pkce: login ? 'lab-login' : false }
  ag.exchanges.push(record)
  if (!login) {
    const issued = ag.codes.get(data.code)
    const fresh = !!issued && !issued.used
    if (issued) issued.used = true
    record.pkce =
      fresh &&
      issued.redirect === data.redirect_uri &&
      typeof data.code_verifier === 'string' &&
      digest(data.code_verifier) === issued.challenge
    if (!record.pkce) return send(res, 400, { reason: 'DESKTOP_INVALID_GRANT' })
    ag.secrets.add(data.code_verifier)
  }
  const device = installation(data.device, data.code)
  if (login) ag.login = device ?? {}
  record.signed = !!device
  record.sameInstallation = !!device && device.key === ag.login.key
  if (!login && ag.exchange === 'drop') {
    // The connection breaks before AG answers. Nothing was issued.
    req.socket.destroy()
    return true
  }
  const kind = login ? 'login' : ag.exchange
  const images = login ? [] : ag.images
  return send(res, 200, issue(kind, kind === 'other-account' ? 200 : 100, device?.id, images))
}
function rotate(data, res) {
  const id = ag.refresh.get(String(data.refresh_token))
  const grant = ag.grants.get(id)
  const proof = digest('AG Desktop refresh v1\n' + data.refresh_token)
  if (
    !grant ||
    grant.revoked ||
    grant.current !== data.refresh_token ||
    (grant.device && installation(data.device, proof)?.id !== grant.device)
  )
    return send(res, 401, { reason: 'DESKTOP_EXPIRED' })
  ag.exchanges.push({ attempt: 'rotation', grant: grant.label })
  return send(res, 200, credentials(id, grant))
}
async function revoke(req, res) {
  ag.revokes++
  const data = await body(req)
  const grant = ag.grants.get(ag.refresh.get(String(data.refresh_token)))
  ag.revoked.push(grant?.label ?? 'unknown')
  if (grant) grant.revoked = true
  res.writeHead(204).end()
  return true
}
async function chat(req, res, grant) {
  const payload = await body(req)
  const tools = (payload.tools ?? []).map(t => t.function?.name)
  const title = !tools.length
  const said = JSON.stringify(payload.messages?.findLast(m => m.role === 'user')?.content ?? '')
  const record = {
    grant: grant.label,
    title,
    imageTool: tools.includes('ag_generate_image'),
    held: false
  }
  ag.chats.push(record)
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-renewal',
      created: 4567,
      object: 'chat.completion.chunk',
      model: payload.model,
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason ? { usage: { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912 } } : {})
    }) +
    '\n\n'
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  res.write(frame({ role: 'assistant', content: '' }))
  if (!title && ag.hold && !ag.hold.started) {
    // An answer still streaming on the replaced grant's access token.
    ag.hold.started = Date.now()
    record.held = true
    const beat = setInterval(() => res.write(': waiting\n\n'), 2000)
    await ag.hold.done
    clearInterval(beat)
  }
  const answer = title
    ? 'Renewal study'
    : said.includes(marks.held)
      ? marks.heldAnswer
      : said.includes(marks.draft)
        ? marks.draftAnswer
        : marks.firstAnswer
  res.write(frame({ content: answer }))
  res.write(frame({}, 'stop'))
  res.end('data: [DONE]\n\n')
  return true
}
export async function serve(req, res) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  if (path === '/api/v1/desktop/capabilities') return send(res, 200, ag.caps)
  if (path === '/oauth/desktop/authorize' && req.method === 'GET') return consent(url.searchParams, res)
  if (path === '/api/v1/desktop/token' && req.method === 'POST') return token(req, res)
  if (path === '/api/v1/desktop/revoke' && req.method === 'POST') return revoke(req, res)
  if (path.startsWith('/v1/images/')) {
    ag.pictures++
    return send(res, 403, {})
  }
  const bearer = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
  const grant = ag.grants.get(ag.access.get(bearer))
  if (!grant || grant.revoked || grant.unusable) {
    ag.rejected.push({ path, grant: grant?.label ?? 'unknown', status: 401 })
    return send(res, 401, { reason: 'DESKTOP_EXPIRED' })
  }
  if (ag.bearer.length < 2000) ag.bearer.push({ path, grant: grant.label })
  if (path === '/v1/models') return send(res, 200, catalog)
  if (path === '/v1/usage') return send(res, 200, usage)
  if (path === '/v1/chat/completions' && req.method === 'POST') return chat(req, res, grant)
  ag.rejected.push({ path, grant: grant.label, status: 400 })
  return send(res, 400, {})
}

function panel() {
  const box = document.querySelector('.ag-tools [data-ag-set="image-access"]')
  if (!box) return null
  const row = document.querySelector('.ag-tools [data-ag-set="pictures"] .ag-visual-group')
  const shortcut = [...document.querySelectorAll('.ag-tools .ag-tool-row')].find(
    r => r.querySelector('strong')?.textContent === '/image'
  )
  const renew = box.querySelector('[data-ag-action="renew-images"]')
  return {
    loading: document.querySelector('.ag-tools')?.getAttribute('aria-busy') ?? null,
    heading: box.querySelector('h3')?.innerText.trim() ?? null,
    busy: box.getAttribute('aria-busy'),
    renew: renew ? renew.innerText.trim() : null,
    disabled: renew ? renew.disabled : null,
    cancel: box.querySelector('[data-ag-action="cancel-renewal"]')?.innerText.trim() ?? null,
    code: box.querySelector('.ag-pairing-code')?.textContent ?? null,
    status: box.querySelector('p[role=status]')?.innerText.trim() ?? null,
    alert: box.querySelector('p[role=alert]')?.innerText.trim() ?? null,
    group: row && {
      access: row.dataset.imageAccess,
      state: row.querySelector('small')?.textContent.trim() ?? null,
      generation: row.innerText.includes('gpt-image-2')
    },
    shortcut: shortcut?.querySelector('small')?.textContent.trim() ?? null
  }
}
// Every visible and serialised surface, including open shadow roots.
function surfaces() {
  const parts = [document.title, location.href, document.documentElement.outerHTML]
  const walk = root => {
    for (const el of root.querySelectorAll('*'))
      if (el.shadowRoot) {
        parts.push(el.shadowRoot.innerHTML)
        walk(el.shadowRoot)
      }
  }
  walk(document)
  return parts.join('\n')
}

// Runs in the native page. Keep selectors in this closure, including on failure:
// electron-native prints the evaluated source on error, so never splice one into it.
export function observeRenewals(page = window) {
  const api = page.__AG_PRODUCT__
  const seen = new Set()
  let current, previous, switching
  let valid = true
  const phases = []
  const fields = ['attempt', 'code', 'waiting', 'saving']
  const exact = r =>
    r !== null &&
    typeof r === 'object' &&
    Reflect.ownKeys(r).length === fields.length &&
    fields.every(key => Object.hasOwn(r, key)) &&
    typeof r.attempt === 'string' &&
    r.attempt.trim().length > 0 &&
    (r.code === undefined || (typeof r.code === 'string' && /^[A-Z0-9_-]{6}$/.test(r.code))) &&
    typeof r.waiting === 'boolean' &&
    typeof r.saving === 'boolean'

  // Profile pushes include short-lived phases that polling the panel can miss.
  const stop = api.onProfile(({ renewal: r }) => {
    if (r === undefined) {
      if (current !== undefined) previous = current
      current = undefined
      return
    }
    if (!exact(r)) {
      valid = false
      return
    }
    if (current === undefined) {
      current = r.attempt
      if (seen.has(current)) valid = false
      seen.add(current)
    }
    if (current !== r.attempt) valid = false
    if (r.waiting || r.saving) {
      // This lab's signed, legacy exchange clears the code before the final write.
      switching ??= current
      if (switching !== current || r.code !== undefined || !r.waiting) valid = false
      const phase = r.saving ? 'saving' : 'waiting'
      if (phases.at(-1) !== phase) phases.push(phase)
    }
  })
  page.__agRenewals = {
    async pairing(code) {
      const r = (await api.profile()).result?.renewal
      return (
        valid &&
        exact(r) &&
        r.attempt === current &&
        code !== undefined &&
        r.code === code &&
        !r.waiting &&
        !r.saving
      )
    },
    async rejectStale(invalid) {
      const live = current
      if (!valid || !previous || !live || previous === live) return false
      try {
        const reply = await api.cancelRenewal(previous)
        return (
          valid &&
          current === live &&
          Object.hasOwn(reply ?? {}, 'error') &&
          reply.error === invalid &&
          Reflect.ownKeys(reply).length === 1
        )
      } catch {
        // A thrown transport error is not an invalid reply. Never forward its payload.
        return false
      }
    },
    finish() {
      stop()
      delete page.__agRenewals
      return { valid, attempts: seen.size, phases }
    }
  }
}

function kit(args) {
  const { app, tab, product, capture, english } = args
  const { type, post } = interaction(args)
  const t = zh => {
    const text = english ? messages[zh] : zh
    assert.ok(text, 'Missing English for ' + zh)
    return text
  }
  async function until(check, name, ms = 15000) {
    const end = Date.now() + ms
    while (!(await product(check))) {
      if (Date.now() > end) {
        await capture('renewal-timeout').catch(() => {})
        throw Error('Renewal step timed out: ' + name)
      }
      await tab.waitForTimeout(120)
    }
  }
  async function settle(check, name, ms = 15000) {
    const end = Date.now() + ms
    while (!check()) {
      if (Date.now() > end) throw Error('Synthetic AG step timed out: ' + name)
      await delay(100)
    }
  }
  const read = () => product(panel)
  async function watch(check, name, ms = 30000) {
    const end = Date.now() + ms
    for (;;) {
      const state = await read()
      if (state && check(state)) return state
      if (Date.now() > end) {
        await capture('renewal-timeout').catch(() => {})
        throw Error('Image access panel timed out: ' + name + ' ' + JSON.stringify(state))
      }
      await tab.waitForTimeout(120)
    }
  }
  // Tools loads its lists after opening. Read only once two idle samples agree.
  async function stable(name = 'Tools idle') {
    let last = ''
    for (;;) {
      const state = await watch(p => p.loading === 'false', name)
      const now = JSON.stringify(state)
      if (now === last) return state
      last = now
      await tab.waitForTimeout(400)
    }
  }
  async function openVisuals(prefix = '') {
    await type(prefix + '/visuals')
    await until(
      () => [...document.querySelectorAll('[role=option]')].some(o => o.innerText.includes('visuals')),
      '/visuals command'
    )
    await type('', 'Enter')
    await until(() => !!document.querySelector('.ag-tools [data-ag-set="image-access"]'), 'Tools > Images')
    return stable()
  }
  // Bring the access section, with its code or result line, into the capture.
  async function shoot(name) {
    await product(() =>
      document.querySelector('.ag-tools [data-ag-set="image-access"]')?.scrollIntoView({ block: 'end' })
    )
    await tab.waitForTimeout(250)
    await capture('renewal-' + name)
  }
  async function closeTools() {
    await type('', 'Escape')
    await until(() => !document.querySelector('.ag-tools'), 'close Tools')
  }
  const composer = () =>
    product(() => document.querySelector('[contenteditable="true"][role="textbox"]')?.innerText ?? '')
  const shell = () =>
    tab.evaluate(async () => {
      const s = await window.ag.send({ type: 'state' })
      return { account: !!s.account, issue: s.issue ?? null, pairing: !!s.pairing }
    })
  const profile = () =>
    product(async () => {
      const { groups, renewal } = (await window.__AG_PRODUCT__.profile()).result
      return { groups, pending: renewal !== undefined }
    })
  const pairing = code => product('() => window.__agRenewals.pairing(' + JSON.stringify(code) + ')')
  const view = () =>
    app.evaluate(({ BrowserWindow }) => {
      const views = BrowserWindow.getAllWindows()[0].contentView.children
      return { views: views.length, id: views[0]?.webContents.id ?? null }
    })
  const browser = () => app.evaluate(({ app }) => ({ ...app.renewalBrowser, dialogs: app.renewalDialogs }))
  return {
    t,
    type,
    post,
    until,
    settle,
    read,
    watch,
    stable,
    openVisuals,
    shoot,
    closeTools,
    composer,
    shell,
    profile,
    pairing,
    view,
    browser
  }
}
function say(...parts) {
  const line = parts.map(p => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')
  printed.push(line)
  console.log('[renewal]', line)
}
// Only the consent replies and the expected probe of an unusable replacement
// may be refused. Anything else is a late token or a wrong route.
const unexpected = () => ag.rejected.filter(r => !(r.grant === 'unusable' && r.path === '/v1/models'))

export async function exercise(args) {
  const { app, product, capture, english } = args
  const k = kit(args)
  const { t } = k
  assert.ok(base && ag.login?.key, 'Signed sign-in through the synthetic AG')
  assert.deepEqual(ag.exchanges[0], {
    attempt: 'login',
    pkce: 'lab-login',
    signed: true,
    sameInstallation: true
  })
  const login = [...ag.grants.values()].find(g => g.label === 'login')
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on('data', chunk => electronLog.push(String(chunk)))
  // The system browser is a lab stand-in: it follows AG's redirect to the
  // loopback callback. Nothing leaves this computer, no window opens.
  await app.evaluate(({ app, shell, dialog }) => {
    const origin = process.env.AG_REVIEW_ORIGIN
    const previous = shell.openExternal
    app.renewalBrowser = { opened: 0, refused: 0 }
    app.renewalDialogs = []
    shell.openExternal = async address => {
      const link = new URL(address)
      if (link.origin !== origin || link.pathname !== '/oauth/desktop/authorize') return previous(address)
      app.renewalBrowser.opened++
      const page = await fetch(link, { redirect: 'manual' })
      await page.arrayBuffer()
      if (page.status !== 302) return
      const back = new URL(page.headers.get('location'))
      const callback = new URL(link.searchParams.get('redirect_uri'))
      if (
        back.hostname !== '127.0.0.1' ||
        back.origin + back.pathname !== callback.origin + callback.pathname
      ) {
        app.renewalBrowser.refused++
        throw Error('Unexpected redirect')
      }
      await (await fetch(back, { redirect: 'error' })).text()
    }
    const show = dialog.showMessageBox
    dialog.showMessageBox = async (...rest) => {
      const box = rest.at(-1) ?? {}
      app.renewalDialogs.push({ message: String(box.message ?? '').slice(0, 80), buttons: box.buttons ?? [] })
      return show(...rest)
    }
  })
  const start = await k.view()
  assert.equal(start.views, 1)
  const marker = await product(() => (window.__agRenewalView = crypto.randomUUID()))

  // History: a finished answer on the current grant.
  await k.post(marks.first + ': list the open studios.')
  await k.until(
    '()=>document.body.innerText.includes(' + JSON.stringify(marks.firstAnswer) + ')',
    'history',
    45000
  )
  assert.ok(ag.chats.some(c => !c.title && c.grant === 'login' && !c.imageTool))

  // Failure paths. Each one must leave the sign-in, chats and tools as they were.
  ag.caps = { version: 1, pkce: 'S256', wallets: true }
  const baseline = await k.openVisuals()
  assert.equal(baseline.heading, t('生图授权'))
  assert.equal(baseline.renew, t('更新生图授权'))
  assert.deepEqual(baseline.group, { access: 'false', state: t('未授权生成'), generation: false })
  // The /image shortcut is a preference; when enabled it names the access.
  const shortcutOn = baseline.shortcut !== t('已停用')
  if (shortcutOn) assert.equal(baseline.shortcut, t('需要生图工具'))
  const tools = JSON.stringify([baseline.group, baseline.shortcut])
  const groupsBefore = JSON.stringify((await k.profile()).groups)
  async function kept(name) {
    const now = await k.stable(name + ' kept')
    assert.equal(JSON.stringify([now.group, now.shortcut]), tools, name + ': tools changed')
    const profile = await k.profile()
    assert.equal(profile.pending, false, name + ': renewal still pending')
    assert.equal(JSON.stringify(profile.groups), groupsBefore, name + ': groups changed')
    assert.deepEqual(await k.shell(), { account: true, issue: null, pairing: false }, name)
    assert.ok(!login.revoked, name + ': current grant revoked')
    assert.deepEqual(unexpected(), [], name + ': refused requests')
    assert.equal(ag.pictures, 0)
    // The current grant still works: reload its catalogue through the bridge.
    const before = ag.bearer.length
    assert.ok(!(await product(async () => (await window.__AG_PRODUCT__.connect(1)).error)), name)
    assert.ok(
      ag.bearer.slice(before).some(r => r.grant === 'login' && r.path === '/v1/models'),
      name
    )
    assert.ok(
      ag.bearer.slice(before).every(r => r.grant === 'login'),
      name
    )
  }
  async function attempt(name, outcome, during) {
    // Remount the panel so its result line starts empty.
    await product(() => document.querySelector('.ag-tools [data-ag-tab=skill]').click())
    await k.until(() => !document.querySelector('.ag-tools [data-ag-set="image-access"]'), 'leave Images')
    await product(() => document.querySelector('.ag-tools [data-ag-tab=visual]').click())
    await k.watch(p => p.renew && !p.disabled, name + ' ready')
    const ready = await k.stable(name + ' idle')
    assert.equal(ready.alert ?? ready.status, null)
    const seen = { chats: ag.chats.length, opened: (await k.browser()).opened, consents: ag.consents.length }
    await product(() => document.querySelector('[data-ag-action="renew-images"]').click())
    if (during) await during()
    const done = await k.watch(p => !p.cancel && flat(p.alert) === flat(outcome), name)
    assert.equal(ag.chats.length, seen.chats, name + ': model request')
    const step = {
      name,
      outcome: done.alert,
      browser: (await k.browser()).opened - seen.opened,
      consent: ag.consents.length - seen.consents
    }
    report.steps.push(step)
    await kept(name)
    say(step)
    return step
  }
  const opened0 = (await k.browser()).opened
  const tokens0 = ag.tokens
  const revocations0 = ag.revokes
  await product(observeRenewals)
  let step = await attempt('unsupported', t('AG 暂不支持为本机更新生图授权。现有授权保持不变。'))
  assert.deepEqual([step.browser, step.consent], [0, 0])
  await k.shoot('unsupported')
  // A signed installation renews only where AG also verifies installation keys.
  ag.caps = { ...supported, device_keys: false }
  step = await attempt('unsigned', t('AG 暂不支持为本机更新生图授权。现有授权保持不变。'))
  assert.deepEqual([step.browser, step.consent], [0, 0])
  assert.equal((await k.browser()).opened, opened0)
  assert.equal(ag.tokens, tokens0, 'No browser sign-in or exchange without support')

  ag.caps = supported
  ag.consent = 'hold'
  step = await attempt('cancel', t('已取消。现有授权保持不变。'), async () => {
    const pending = await k.watch(p => !!p.code, 'pairing code')
    // The app publishes the code before the synthetic browser reaches consent.
    await k.settle(() => ag.consents.length === 1, 'held consent')
    const page = ag.consents.at(-1)
    assert.deepEqual(page, {
      attempt: 'hold',
      responseType: 'code',
      client: 'ag-desktop',
      method: 'S256',
      challenge: true,
      state: true,
      wallets: '1',
      images: '1',
      loopback: true,
      pairing: pending.code
    })
    assert.match(pending.code, /^[A-Z0-9_-]{6}$/)
    assert.equal(pending.cancel, t('取消'))
    assert.equal(pending.busy, 'true')
    const [before, after] = t('请在浏览器中核对配对码 {code}，并为需要的分组勾选生图。').split('{code}')
    assert.equal(flat(pending.status), flat(before + pending.code + after))
    assert.equal(JSON.stringify([pending.group, pending.shortcut]), tools)
    assert.ok(await k.pairing(pending.code), 'Expected a fresh, cancellable pairing')
    // Replay the completed unsigned attempt through the bridge, without clicking
    // the new button. An unrelated error or an interrupted pairing must fail.
    const invalid = t('无法完成此操作。请检查当前选择。')
    const rejected = await product('() => window.__agRenewals.rejectStale(' + JSON.stringify(invalid) + ')')
    assert.ok(rejected, 'A stale Cancel must be rejected as invalid')
    await k.shoot('pending')
    assert.ok(await k.pairing(pending.code), 'Stale Cancel changed the active pairing')
    const still = await k.read()
    assert.equal(still.code, pending.code)
    assert.equal(still.cancel, pending.cancel)
    assert.equal(still.busy, 'true')
    assert.equal(still.alert, null)
    report.staleCancelRejected = rejected
    // Only the live rendered control should interrupt this consent.
    await product(() => document.querySelector('[data-ag-action="cancel-renewal"]').click())
  })
  assert.deepEqual([step.browser, step.consent], [1, 1])
  assert.deepEqual([ag.tokens, ag.revokes], [tokens0, revocations0], 'Cancel exchanged or revoked a grant')
  await k.shoot('cancelled')
  ag.consent = 'deny'
  step = await attempt('refused', t('已取消。现有授权保持不变。'))
  assert.deepEqual([step.browser, step.consent], [1, 1])
  ag.consent = 'approve'
  ag.exchange = 'other-account'
  await attempt(
    'other-account',
    t('浏览器中登录的是另一个 AG 账户。那次授权不会在本机使用，现有授权保持不变。')
  )
  assert.deepEqual(ag.revoked, ['other-account'])
  await k.shoot('mismatch')
  ag.exchange = 'drop'
  await attempt('interrupted', t('未能完成授权更新。现有授权保持不变，可稍后重试。'))
  ag.exchange = 'unusable'
  await attempt('unusable', t('未能完成授权更新。现有授权保持不变，可稍后重试。'))
  assert.deepEqual(ag.revoked, ['other-account', 'unusable'])
  await k.shoot('failed')
  const failures = ag.exchanges.filter(x => x.attempt !== 'login')
  assert.deepEqual(
    failures.map(x => [x.attempt, x.pkce, x.signed, x.sameInstallation]),
    [
      ['other-account', true, true, true],
      ['drop', true, true, true],
      ['unusable', true, true, true]
    ]
  )
  await k.closeTools()

  // Success while an answer still streams on the current grant's token, with
  // an unsent draft and the earlier answer on screen.
  let release
  ag.hold = { started: 0, done: new Promise(resolve => (release = resolve)) }
  ag.exchange = 'grant'
  ag.images = [base.group_id]
  await k.post(marks.held + ': keep this answer open while access changes.')
  await k.settle(() => ag.hold.started, 'held answer', 30000)
  const draft = marks.draft + ': keep this unsent while access changes.'
  await k.type(draft)
  const old = await k.openVisuals(' ')
  const typed = await k.composer()
  assert.ok(typed.includes(draft) && !typed.includes('/visuals'), 'Draft before renewal: ' + typed)
  assert.equal(JSON.stringify([old.group, old.shortcut]), tools)
  const bearerAtSwitch = ag.bearer.length
  await product(() => document.querySelector('[data-ag-action="renew-images"]').click())
  const updated = await k.watch(
    p => !p.cancel && flat(p.status) === flat(t('已更新授权。可生图的分组：') + base.group_name),
    'renewed',
    45000
  )
  const switched = Date.now()
  const exchange = ag.exchanges.at(-1)
  assert.deepEqual(exchange, { attempt: 'grant', pkce: true, signed: true, sameInstallation: true })
  const renewed = [...ag.grants.values()].find(g => g.label === 'grant')
  assert.equal(renewed.device, ag.login.id, 'Same installation')
  assert.deepEqual(renewed.images, [base.group_id])
  // Tools follow the new grant, and only now.
  const after = await k.watch(p => p.group?.access === 'true', 'image tools', 20000)
  assert.deepEqual(after.group, { access: 'true', state: t('生成前确认'), generation: true })
  assert.equal(after.shortcut, shortcutOn ? t('AG 可用') : t('已停用'))
  const adopted = await k.profile()
  assert.equal(adopted.pending, false, 'Successful renewal still pending')
  assert.deepEqual(
    adopted.groups.map(g => g.generation),
    [['gpt-image-2']]
  )
  assert.deepEqual(updated.alert, null)
  await k.shoot('updated')
  // The old grant stays usable while its answer is still streaming.
  await delay(4500)
  assert.ok(!login.revoked, 'Old grant revoked while busy')
  assert.ok(!ag.revoked.includes('login'))
  const heldFor = Date.now() - ag.hold.started
  release()
  const released = Date.now()
  await k.settle(() => login.revoked, 'old grant revoked when idle', 30000)
  const revokeAfterIdle = Date.now() - released
  assert.deepEqual(ag.revoked, ['other-account', 'unusable', 'login'])
  assert.ok(!renewed.revoked)
  const late = ag.bearer.slice(bearerAtSwitch)
  assert.ok(
    late.some(r => r.grant === 'grant' && r.path === '/v1/models'),
    'Replacement probed and loaded'
  )
  await k.closeTools()
  await k.until(
    '()=>document.body.innerText.includes(' + JSON.stringify(marks.heldAnswer) + ')',
    'held answer'
  )
  const preserved = {
    draft: (await k.composer()).includes(draft),
    history: await product(
      '()=>[' +
        JSON.stringify(marks.firstAnswer) +
        ',' +
        JSON.stringify(marks.heldAnswer) +
        '].every(s=>document.body.innerText.includes(s))'
    ),
    view: JSON.stringify(await k.view()) === JSON.stringify(start),
    page: (await product(() => window.__agRenewalView)) === marker
  }
  assert.deepEqual(preserved, { draft: true, history: true, view: true, page: true })
  assert.deepEqual(await k.shell(), { account: true, issue: null, pairing: false })
  await capture('renewal-after')
  // The next turn uses the replacement, which now offers the image tool.
  await k.post('')
  await k.until(
    '()=>document.body.innerText.includes(' + JSON.stringify(marks.draftAnswer) + ')',
    'next answer',
    45000
  )
  const turns = ag.chats.filter(c => !c.title)
  assert.deepEqual(
    turns.map(c => [c.grant, c.imageTool, c.held]),
    [
      ['login', false, false],
      ['login', false, true],
      ['grant', true, false]
    ]
  )
  const since = ag.bearer.slice(ag.bearer.findLastIndex(r => r.grant === 'login') + 1)
  assert.ok(since.length && since.every(r => r.grant === 'grant'), 'Only the replacement after revocation')
  assert.deepEqual(unexpected(), [])
  assert.equal(ag.pictures, 0)
  report.success = {
    exchange,
    heldMs: heldFor,
    revokedAfterIdleMs: revokeAfterIdle,
    switchedBeforeReleaseMs: released - switched,
    preserved,
    tools: { before: JSON.parse(tools), after: [after.group, after.shortcut] }
  }

  // Quit during a consent: nothing is exchanged, the replacement stays.
  ag.consent = 'hold'
  await k.openVisuals()
  const beforeQuit = [ag.tokens, ag.revokes]
  await product(() => document.querySelector('[data-ag-action="renew-images"]').click())
  const quitting = await k.watch(p => !!p.code, 'pairing before quit')
  await k.settle(() => ag.consents.length === 7, 'held consent before quit')
  assert.equal(ag.consents.at(-1).attempt, 'hold')
  assert.equal(ag.consents.at(-1).pairing, quitting.code)
  await k.shoot('quit-pending')
  await k.closeTools()
  assert.ok(await k.pairing(quitting.code), 'Closing Tools must leave the fresh pairing pending')
  const observed = await product(() => window.__agRenewals.finish())
  assert.deepEqual(observed, {
    valid: true,
    attempts: report.steps.length + 2,
    phases: ['waiting', 'saving']
  })
  report.renewals = observed
  assert.deepEqual([ag.tokens, ag.revokes], beforeQuit, 'Unexpected exchange or revocation before quit')
  const browser = await k.browser()
  assert.deepEqual(
    browser.dialogs.filter(d => d.buttons.some(b => /生成|Generate/.test(b))),
    []
  )
  report.browser = browser
  expected.tokens = ag.tokens
  expected.revocations = ag.revokes
  await finish(args, 'exercise')
  say('renewal flows passed', { english, steps: report.steps.length })
}

export async function restore(args) {
  const { product, capture } = args
  const k = kit(args)
  assert.equal(ag.tokens, expected.tokens, 'No exchange after quitting during consent')
  assert.equal(ag.revokes, expected.revocations, 'No revocation after quitting during consent')
  assert.deepEqual(await k.shell(), { account: true, issue: null, pairing: false })
  const profile = await k.profile()
  assert.equal(profile.pending, false)
  assert.deepEqual(
    profile.groups.map(g => g.generation),
    [['gpt-image-2']]
  )
  await k.openVisuals()
  const state = await k.watch(p => p.renew && p.group?.access === 'true', 'restored Images')
  assert.deepEqual([state.cancel, state.code, state.alert, state.status], [null, null, null, null])
  await k.shoot('restored')
  await k.closeTools()
  const grant = [...ag.grants.values()].find(g => g.label === 'grant')
  assert.ok(!grant.revoked)
  assert.ok(ag.bearer.at(-1).grant === 'grant')
  assert.deepEqual(unexpected(), [])
  assert.equal(ag.pictures, 0)
  report.restored = { grant: 'grant', pending: false, imageAccess: true }
  await finish(args, 'restore')
  say('restart after an interrupted consent kept the renewed grant')
}

// No token, code or verifier may reach a screen, the bridge, a log or a file.
async function finish(args, where) {
  const { tab, product, output: folder, english, home } = args
  const secrets = [...ag.secrets]
  const sources = {
    native: await product(surfaces),
    shell:
      (await tab.content()) + JSON.stringify(await tab.evaluate(() => window.ag.send({ type: 'state' }))),
    bridge: JSON.stringify(await product(async () => (await window.__AG_PRODUCT__.profile()).result)),
    electron: electronLog.join(''),
    lab: printed.join('\n')
  }
  for (const [name, text] of Object.entries(sources))
    assert.ok(!secrets.some(s => text.includes(s)), 'Secret on ' + name + ' at ' + where)
  const files = await sweep(home, secrets)
  assert.deepEqual(files.found, [], 'Secret in a profile file at ' + where)
  Object.assign(report, {
    platform: process.platform,
    english,
    transport: 'synthetic AG on loopback',
    paidCalls: 0,
    pictureRequests: ag.pictures,
    consents: ag.consents,
    exchanges: ag.exchanges,
    revoked: ag.revoked,
    chats: ag.chats,
    refused: ag.rejected,
    secretsChecked: secrets.length,
    scans: {
      ...report.scans,
      [where]: { surfaces: Object.keys(sources), files: files.read, unreadable: files.skipped }
    }
  })
  const text = JSON.stringify(report, null, 2) + '\n'
  assert.ok(!secrets.some(s => text.includes(s)))
  await writeFile(join(folder, (english ? 'en-' : '') + 'renewal.json'), text)
}
async function sweep(root, secrets) {
  const patterns = secrets.flatMap(s => [Buffer.from(s), Buffer.from(s, 'utf16le')])
  const result = { read: 0, skipped: 0, found: [] }
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    try {
      if ((await stat(path)).size > 64 << 20) {
        result.skipped++
        continue
      }
      const bytes = await readFile(path)
      result.read++
      if (patterns.some(p => bytes.includes(p))) result.found.push(relative(root, path))
    } catch {
      result.skipped++
    }
  }
  return result
}
