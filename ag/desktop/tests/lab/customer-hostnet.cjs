'use strict'
// Private QA. Loaded before the selected entry, and again only by the journal's
// --import in the staged Node Host. No global network or proxy configuration.
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createHash, randomUUID } = require('node:crypto')
const { AsyncLocalStorage } = require('node:async_hooks')
const { isDeepStrictEqual: same } = require('node:util')
const { syncBuiltinESMExports } = require('node:module')
const peer = require('./customer-peer.cjs')
// One reviewed protocol on cold preflight, main dispatch and Host preload.
// The Host imports the lock implementation separately from its own entry.
const HOST = 'fc7cc696dcb8ac0a7184e86bac6bad458d57c348b5a47802336e7c9f8e15b1c3'
const RECOVERY = '992f3fd4cc2a0b33d4bee733d553c340167f46141183c8219a8818e1ab0afd8f'
const WORKSPACE = 'b19b34507691e8e6eeed11a322783d4e2f52a8c969cc046e2d7f2cacfdebae5b'
const workspaceFile = 'node_modules/@deepseek-ai/dsh-workspace-changes/lib/index.js'
const PRELOAD = path.join(__dirname, 'customer-hostnet-preload.mjs')
const digest = data => createHash('sha256').update(data).digest('hex')
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const loop = '127.0.0.1'
const local = port => 'http://' + loop + ':' + port
const dynamic = n => Number.isInteger(n) && n >= 49152 && n <= 65535
const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
const chat = ['lifecycle', 'automatic', 'disconnected', 'status', 'branding', 'models', 'indicators']
const groups = [...chat, 'graph', 'mark', 'approvals', 'appearance']
function valid(ok) {
  if (!ok) throw Error('Unconfirmed customer network guard')
}
function pinned(file, expected) {
  valid(fs.realpathSync(file) === file && fs.lstatSync(file).isFile())
  valid(digest(fs.readFileSync(file)) === expected)
}
function checkHost(runtime, check = pinned) {
  check(path.join(runtime, 'host.mjs'), HOST)
  check(path.join(runtime, 'startup-recovery.mjs'), RECOVERY)
}
function adapterSHA() {
  return digest(Buffer.concat([fs.readFileSync(__filename), fs.readFileSync(PRELOAD)]))
}
function bindingFor(screen, attempt, id, nodeSHA, buildSHA, review) {
  valid(
    groups.includes(screen) &&
      Number.isSafeInteger(attempt) &&
      attempt > 0 &&
      attempt <= ({ appearance: 4, models: 3, branding: 3 }[screen] ?? 2)
  )
  valid(uuid(id) && hex(nodeSHA) && hex(buildSHA))
  return { screen, attempt, id, nodeSHA, buildSHA, guardSHA: adapterSHA(), ...(review && { review: true }) }
}
const canChat = (screen, attempt) =>
  attempt > 1 && chat.includes(screen) && !(screen === 'branding' && attempt === 3)
function spec(screen, attempt, id, nodeSHA, buildSHA, site, review = false) {
  valid(peer.localOrigin(site))
  const guard = pathToFileURL(PRELOAD)
  const binding = bindingFor(screen, attempt, id, nodeSHA, buildSHA, review)
  guard.search = new URLSearchParams({ ...binding, site }).toString()
  return { ...binding, guard: guard.href, site, allow: canChat(screen, attempt) }
}
function decode(href) {
  const q = new URL(href).searchParams
  const job = spec(
    q.get('screen'),
    Number(q.get('attempt')),
    q.get('id'),
    q.get('nodeSHA'),
    q.get('buildSHA'),
    q.get('site'),
    q.get('review') === 'true'
  )
  valid(href === job.guard)
  return job
}
function fileFor(home, job, role) {
  return path.join(home, 'screen-net-' + job.id + '-' + role + '.json')
}
function receipt(job, home, role, counts) {
  const file = fileFor(home, job, role)
  let failed = false
  function block(kind) {
    if (!failed) {
      failed = true
      // A caught rejection or even a refusal later in exit processing is fatal.
      fs.appendFileSync(file, 'refused-' + kind + '\n', { mode: 0o600 })
    }
    throw Error('Customer fixture refused ' + kind)
  }
  process.once('exit', code => {
    if (!failed && code === 0)
      fs.writeFileSync(file, JSON.stringify({ id: job.id, role, counts }), { flag: 'wx', mode: 0o600 })
  })
  return block
}
function verify(summary, screen, attempt, nodeSHA, buildSHA, calls, review = false) {
  const { id, main, host } = summary
  const binding = bindingFor(screen, attempt, id, nodeSHA, buildSHA, review)
  const allow = canChat(screen, attempt)
  const yes = +(attempt > 1)
  const count = n => Number.isSafeInteger(n) && n >= 0
  valid(count(main.chat) && count(main.fixture) && main.fixture >= main.chat && count(main.dials))
  valid(main.files > 0 && count(main.files) && count(main.view) && +(main.view > 0) === yes)
  valid(
    Boolean(main.fixture) === Boolean(main.dials) &&
      main.dials <= main.fixture + main.callback &&
      (allow ? main.chat > 0 : main.chat === 0)
  )
  if (!yes) valid(main.fixture === 0)
  if (attempt === 2) valid(main.fixture >= main.chat + 2)
  if (calls !== undefined) valid(main.chat === calls)
  valid(
    same(main, {
      files: main.files,
      view: main.view,
      fixture: main.fixture,
      callback: +(attempt === 2),
      ready: yes,
      chat: main.chat,
      dials: main.dials
    })
  )
  if (yes) {
    valid(host && count(host.dials) && host.dials <= host.chat && Boolean(host.dials) === allow)
    valid(
      same(host, { init: 1, web: 1, inventory: 1, git: 'unavailable', chat: main.chat, dials: host.dials })
    )
  } else valid(host === null)
  valid(same(summary, { ...binding, main, host, os: 'unverified' }))
}
function replay(launches, screen, nodeSHA, buildSHA, report, review, traffic = report.customer?.requests) {
  const ids = new Set()
  let chats = 0,
    fixture = 0
  for (const [i, { network }] of launches.entries()) {
    verify(network, screen, i + 1, nodeSHA, buildSHA, report.customer?.observations[i].traffic.chat, review)
    valid(!ids.has(network.id))
    ids.add(network.id)
    chats += network.main.chat
    fixture += network.main.fixture
  }
  valid(chats === report.calls.length)
  if (traffic)
    valid(
      traffic.token === 1 &&
        traffic.chat === chats &&
        traffic.refused === 0 &&
        fixture === Object.values(traffic).reduce((a, b) => a + b, 0)
    )
}
function arm({ home, screen, attempt, nodeSHA, buildSHA, site, review = false }) {
  const {
    guard,
    allow,
    site: ignored,
    ...binding
  } = spec(screen, attempt, randomUUID(), nodeSHA, buildSHA, site, review)
  const file = role => fileFor(home, binding, role)
  valid(!fs.existsSync(file('main')) && !fs.existsSync(file('host')))
  let used = false
  function read(role) {
    const f = file(role)
    const st = fs.lstatSync(f)
    valid(st.isFile() && st.nlink === 1 && st.size <= 2048 && fs.realpathSync(f) === f)
    const raw = fs.readFileSync(f, 'utf8')
    let counts
    try {
      counts = JSON.parse(raw).counts
    } catch {
      valid(false)
    }
    valid(raw === JSON.stringify({ id: binding.id, role, counts }))
    return counts
  }
  return {
    guard,
    confirm() {
      valid(!used)
      used = true
      if (attempt === 1) valid(!fs.existsSync(file('host')))
      const result = {
        ...binding,
        main: read('main'),
        host: attempt === 1 ? null : read('host'),
        os: 'unverified'
      }
      verify(result, screen, attempt, nodeSHA, buildSHA, undefined, review)
      return result
    }
  }
}

// Do not delegate arbitrary options (dispatcher, lookup, socketPath, redirects,
// agents, etc.). Keep native fetch, response streaming, cancellation and pooling.
function wire({ send, block, counts, net, dns, udp, tls, http2, globals }) {
  const scope = new AsyncLocalStorage()
  const dial = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    const token = scope.getStore()
    const a = Array.isArray(args[0]) ? args[0] : args
    const [o, cb] = a
    if (
      !token ||
      !token.live ||
      !o ||
      o.path != null ||
      o.host !== loop ||
      !(o.port === token.port || o.port === String(token.port)) ||
      (cb != null && typeof cb !== 'function')
    )
      return block('tcp')
    token.live = false
    counts.dials++
    return dial.call(this, { host: loop, port: token.port }, cb)
  }
  const deny = kind =>
    function () {
      return block(kind)
    }
  for (const api of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype])
    for (const key of Object.getOwnPropertyNames(api))
      if (/^(?:resolve|reverse|lookupService|setServers)/.test(key)) api[key] = deny('dns')
  // net.Server.listen can ask lookup to classify a literal. Never resolve a name.
  dns.lookup = (name, opts, cb) => {
    if (name !== loop) return block('dns')
    if (typeof opts === 'function') cb = opts
    return queueMicrotask(() => (opts?.all ? cb(null, [{ address: loop, family: 4 }]) : cb(null, loop, 4)))
  }
  dns.promises.lookup = async (name, opts) => {
    if (name !== loop) return block('dns')
    const row = { address: loop, family: 4 }
    return opts?.all ? [row] : row
  }
  for (const k of ['bind', 'connect', 'send', 'sendto']) udp.Socket.prototype[k] = deny('udp')
  udp.createSocket = udp.Socket = deny('udp')
  tls.connect = http2.connect = deny('transport')
  for (const key of ['WebSocket', 'EventSource']) if (key in globals) globals[key] = deny('transport')
  return async (address, opts) => {
    const token = { port: Number(new URL(address).port), live: true }
    try {
      const response = await scope.run(token, () =>
        send(address, {
          method: opts.method,
          headers: opts.headers,
          body: opts.body,
          signal: opts.signal,
          redirect: 'error'
        })
      )
      if (response.redirected || (response.status >= 300 && response.status < 400)) return block('redirect')
      return response
    } finally {
      token.live = false
    }
  }
}

function transports(block, counts) {
  const udp = require('node:dgram')
  const api = {
    send: globalThis.fetch,
    block,
    counts,
    globals: globalThis,
    net: require('node:net'),
    dns: require('node:dns'),
    udp,
    tls: require('node:tls'),
    http2: require('node:http2')
  }
  const send = wire(api)
  for (const mod of [require('node:http'), require('node:https')]) {
    mod.request =
      mod.get =
      mod.ClientRequest =
        function () {
          return block('http')
        }
  }
  syncBuiltinESMExports()
  return send
}

// Restrict the two shapes from loopback.ts and DSH host-webserver. The
// temporary port probe is not authority to publish a web origin.
function listeners(net, http, role, site, block) {
  const known = {}
  const listen = net.Server.prototype.listen
  net.Server.prototype.listen = function (arg, name, cb) {
    const probe =
      typeof arg === 'object' &&
      arg &&
      arg.host === loop &&
      arg.exclusive === true &&
      same(Object.keys(arg).sort(), ['exclusive', 'host', 'port']) &&
      arguments.length === 1
    const port = probe ? arg.port : arg
    const web =
      role === 'host' &&
      this instanceof http.Server &&
      !probe &&
      name === loop &&
      typeof cb === 'function' &&
      arguments.length === 3
    if ((!probe && !web) || !dynamic(port) || local(port) === site) return block('listen')
    if (this instanceof http.Server) {
      const key = web
        ? 'web'
        : role === 'host'
          ? null
          : this.headersTimeout === 10000 && this.requestTimeout === 30000
            ? 'route'
            : this.headersTimeout === 5000 && this.requestTimeout === 5000 && this.maxConnections === 8
              ? 'callback'
              : null
      if (!key || (known[key] && known[key] !== this)) return block('listener')
      known[key] = this
    } else if (role !== 'host') return block('listen')
    return web ? listen.call(this, port, loop, cb) : listen.call(this, { port, host: loop, exclusive: true })
  }
  return key => {
    const server = known[key]
    const addr = server?.listening && server.address()
    if (!addr || addr.address !== loop || !dynamic(addr.port)) return block('unbound')
    return local(addr.port)
  }
}
function renderer(details, origin, id, root) {
  if (details.webContentsId !== id) return false
  const u = new URL(details.url)
  if (u.username || u.password || u.href !== details.url) return false
  if (!origin) return u.protocol === 'file:' && !u.host && u.href.startsWith(root) && details.method === 'GET'
  if (u.protocol === 'blob:') return u.origin === origin
  return u.origin === origin || (u.origin === origin.replace('http:', 'ws:') && details.method === 'GET')
}
function profileDirectory(job, home) {
  const data = job.review ? (job.screen === 'branding' ? 'AG Desktop Review' : 'profile') : 'AG Desktop'
  return path.join(
    home,
    data,
    'harness',
    digest((job.review ? job.site : 'https://api.getag.org') + '\n100')
  )
}
function checkSpawn(job, runtime, home, command, args, opts) {
  const node = path.join(runtime, process.platform === 'darwin' ? 'node' : 'node.exe')
  const entry = path.join(runtime, 'host.mjs')
  const dir = profileDirectory(job, home)
  valid(
    job.attempt > 1 && command === node && same(args, ['--import', job.guard, '--expose-internals', entry])
  )
  valid(
    opts.cwd === dir &&
      opts.windowsHide === true &&
      same(opts.stdio, ['ignore', 'ignore', 'ignore', 'ipc']) &&
      same(Object.keys(opts).sort(), ['cwd', 'env', 'stdio', 'windowsHide'])
  )
  const env = opts.env
  valid(
    env.DSH_HOME === dir &&
      env.DSH_AGENTS_HOME === path.join(dir, 'agents') &&
      env.DSH_TELEMETRY_MODE === 'DISABLED' &&
      env.DSH_CLIENT_VERSION === '0.3.0-rc.1'
  )
  const profile = ['HOME', 'USERPROFILE', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA']
  for (const key of profile) valid(env[key] === home)
  for (const key of Object.keys(env))
    valid(
      /^(?:HOME|USERPROFILE|TEMP|TMP|TMPDIR|CFFIXED_USER_HOME|APPDATA|LOCALAPPDATA|LANG|PATH|SystemRoot|WINDIR|SYSTEMDRIVE|ProgramFiles|ProgramFiles\(x86\)|ProgramData|COMSPEC|PATHEXT|HOMEDRIVE|HOMEPATH|USERNAME|USER|USERDOMAIN|COMPUTERNAME|DSH_HOME|DSH_AGENTS_HOME|DSH_TELEMETRY_MODE|DSH_CLIENT_VERSION)$/.test(
        key
      )
    )
  // childEnvironment may expand PATH with discovered tools. Pass only the
  // original lab minimum and the checked DSH values into the disposable Host.
  const platform =
    process.platform === 'darwin'
      ? { TMPDIR: home + '/', CFFIXED_USER_HOME: home, LANG: 'en_US.UTF-8' }
      : { SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot }
  for (const [key, value] of Object.entries(platform)) valid(value && env[key] === value)
  if (process.platform !== 'darwin') valid(!env.TMPDIR && !env.CFFIXED_USER_HOME)
  const keys = [...profile, 'DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_TELEMETRY_MODE', 'DSH_CLIENT_VERSION']
  valid(fs.realpathSync(dir) === dir)
  pinned(node, job.nodeSHA)
  checkHost(runtime)
  pinned(path.join(runtime, workspaceFile), WORKSPACE)
  return {
    ...Object.fromEntries(keys.map(key => [key, env[key]])),
    ...platform,
    PATH:
      process.platform === 'darwin'
        ? '/usr/bin:/bin:/usr/sbin:/sbin'
        : path.join(platform.SystemRoot, 'System32')
  }
}
function initChannel(msg, job, route, home) {
  try {
    // Main sends credential: undefined. JSON drops it. Neither side may
    // accept the standalone Host's top-level secret, even alongside profile.
    const { proof, profile } = msg
    if (
      !(job.attempt > 1) ||
      msg.type !== 'init' ||
      msg.route !== route ||
      !peer.localOrigin(route) ||
      route === job.site ||
      msg.workspace !== path.join(home, 'Documents E') ||
      msg.recovery ||
      msg.toolLinks ||
      msg.primary !== 'ag-1' ||
      msg.language !== 'en' ||
      !Array.isArray(msg.providers) ||
      msg.providers.length !== 1 ||
      msg.providers[0]?.provider !== 'ag-1' ||
      !Array.isArray(msg.providers[0].models) ||
      !msg.providers[0].models.some(m => m.id === msg.model) ||
      'secret' in msg ||
      msg.credential !== undefined ||
      !Object.hasOwn(msg, 'profile') ||
      !profile ||
      Object.getPrototypeOf(profile) !== Object.prototype ||
      !same(Object.keys(profile).sort(), ['id', 'secret'])
    )
      return
    const { id, secret } = profile
    const nonce = s => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s)
    if (!nonce(proof) || !nonce(secret) || proof === secret) return
    // Metadata only. Opening and closing an active anchor can drop POSIX locks.
    const file = profileDirectory(job, home) + '.host'
    const info = fs.lstatSync(file, { bigint: true })
    if (!info.isFile() || info.nlink !== 1n || info.size !== 0n || !info.ino) return
    if (id === info.dev + '/' + info.ino) return { route, proof, secret }
  } catch {
    // Refuse through the guard without exposing paths or IPC data.
  }
}
function shell(electron, screen) {
  const { app } = electron
  // The journal consumes and erases its own challenge. Do not copy its key.
  const job = decode(JSON.parse(process.env.AG_LAB_JOURNAL).guard)
  const home = process.env.HOME
  valid(Boolean(job.review) === Object.hasOwn(process.env, 'AG_SHIPPED'))
  valid(
    job.screen === screen &&
      process.env.AG_REVIEW_ORIGIN === job.site &&
      /^[a-f0-9]{32}$/.test(process.env.AG_SCREEN_FIXTURE) &&
      /^ag-shell-[A-Za-z0-9]{6}$/.test(path.basename(home))
  )
  const counts = { files: 0, view: 0, fixture: 0, callback: 0, ready: 0, chat: 0, dials: 0 }
  const block = receipt(job, home, 'main', counts)
  const send = transports(block, counts)
  const bound = listeners(require('node:net'), require('node:http'), 'main', job.site, block)
  let web,
    init,
    spawned = false
  const cp = require('node:child_process')
  const spawn = cp.spawn
  // Under the journal. It alone validates the original command, inserts the
  // named preload and observes creation, stop, exit, disconnect and close.
  cp.spawn = function (cmd, args, options) {
    let env
    try {
      valid(!spawned && app.isPackaged === !job.review && app.getPath('home') === home)
      env = checkSpawn(
        job,
        job.review ? process.env.AG_SHIPPED : path.join(process.resourcesPath, 'runtime'),
        home,
        cmd,
        args,
        options
      )
      spawned = true
    } catch {
      return block('command')
    }
    return spawn.call(this, cmd, args, { ...options, env })
  }
  syncBuiltinESMExports()
  const sessions = new Set()
  app.on('web-contents-created', (_, wc) => {
    const isShell = wc.session === electron.session.defaultSession
    const base = job.review
      ? path.resolve(__dirname, '../../dist')
      : path.join(process.resourcesPath, 'app.asar')
    const preload = path.join(base, 'main', isShell ? 'preload.cjs' : 'harness.cjs')
    if (sessions.has(wc.session) || wc.getLastWebPreferences()?.preload !== preload || (!isShell && !web))
      return block('partition')
    sessions.add(wc.session)
    const id = wc.id
    const root = pathToFileURL(base + path.sep).href
    wc.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, done) => {
      let ok = false
      try {
        ok = isShell || !!web ? renderer(d, isShell ? null : web, id, root) : false
      } catch {}
      if (!ok) {
        done({ cancel: true })
        return block('renderer')
      }
      counts[isShell ? 'files' : 'view']++
      done({ cancel: false })
    })
  })
  const transmit = async (dst, opts) => {
    if (!(dst instanceof URL) || dst.username || dst.password || dst.hash || opts.redirect !== 'error')
      return block('peer')
    if (dst.origin === job.site) {
      if (
        dst.search ||
        !peer.allowed(dst.pathname, opts.method, job.allow) ||
        opts.headers?.get('x-ag-screen-fixture') !== process.env.AG_SCREEN_FIXTURE
      )
        return block('fixture')
      counts.fixture++
      if (dst.pathname === '/v1/chat/completions') counts.chat++
    } else {
      if (
        job.attempt !== 2 ||
        counts.callback ||
        dst.origin !== bound('callback') ||
        dst.pathname !== '/ag/callback' ||
        opts.method !== 'GET'
      )
        return block('callback')
      counts.callback++
    }
    return send(dst.href, opts)
  }
  return {
    transmit,
    watch(peer) {
      process.once('exit', () => {
        const { refused, chat, consent, exchanges, callback } = peer.counts
        if (
          refused ||
          chat !== counts.chat ||
          callback !== counts.callback ||
          consent !== callback ||
          exchanges !== callback
        )
          block('traffic')
      })
    },
    tap(child) {
      const sendIPC = child.send
      child.send = function (msg, ...rest) {
        if (msg?.type === 'init') {
          if (init || !initChannel(msg, job, bound('route'), home)) return block('route')
          init = msg.route
        }
        return sendIPC.call(this, msg, ...rest)
      }
      child.on('message', msg => {
        if (screen === 'automatic' && msg?.type === 'ag:waiting') app.graphWaits.push(msg.pending)
        if (msg?.type !== 'ready') return
        if (
          !init ||
          counts.ready ||
          msg.safe ||
          msg.plugins ||
          !peer.localOrigin(msg.url) ||
          msg.url === init ||
          msg.url === job.site
        )
          return block('ready')
        web = msg.url
        counts.ready++
      })
      child.once('exit', () => {
        web = undefined
      })
    }
  }
}

function chatOptions(job, channel, input, options) {
  valid(job.allow && channel && input === channel.route + '/ag-1/v1/chat/completions')
  valid(
    options &&
      Object.getPrototypeOf(options) === Object.prototype &&
      Object.keys(options).every(k => ['method', 'body', 'headers', 'signal', 'redirect'].includes(k)) &&
      options.method === 'POST' &&
      (!('redirect' in options) || options.redirect === 'error') &&
      typeof options.body === 'string' &&
      (!options.signal || options.signal instanceof AbortSignal)
  )
  const headers = new Headers(options.headers)
  valid(
    headers.get('authorization') === 'Bearer ' + channel.proof &&
      headers.get('content-type')?.toLowerCase() === 'application/json'
  )
  for (const k of [
    'host',
    'origin',
    'cookie',
    'proxy-authorization',
    'connection',
    'content-length',
    'transfer-encoding',
    'upgrade',
    'forwarded',
    'x-ag-screen-fixture'
  ])
    valid(!headers.has(k))
  const body = JSON.parse(options.body)
  const models =
    job.screen === 'models'
      ? [job.review ? 'gpt-6.1-sol-xhigh' : 'custom-max', 'gpt-6.1-sol']
      : job.screen === 'automatic'
        ? ['claude-contract', 'gpt-contract']
        : ['claude-contract']
  valid(
    models.includes(body.model) &&
      body.stream === true &&
      Array.isArray(body.messages) &&
      (body.n === undefined || body.n === 1) &&
      /Screen-[A-Za-z0-9]+/.test(JSON.stringify(body.messages))
  )
  // The service independently checks tag, model, foreground/tool status, order and counts.
  return {
    method: 'POST',
    headers: {
      authorization: headers.get('authorization'),
      'content-type': 'application/json',
      accept: 'text/event-stream'
    },
    body: options.body,
    signal: options.signal
  }
}
function inventory(req, res, origin, secret, counts, block) {
  if (!origin || req?.socket?.remoteAddress !== loop || req.headers.host !== new URL(origin).host)
    return block('web')
  if (!new URL(req.url, origin).pathname.startsWith('/open-in-app/')) return false
  // Only this startup catalogue read is a fixture. Never discover programs or
  // report a real installation. Same owner cookie as the local DSH server.
  if (
    req.url !== '/open-in-app/apps' ||
    req.method !== 'GET' ||
    counts.inventory ||
    req.headers.cookie !== 'dsh-desktop-session=' + secret ||
    (req.headers.origin && req.headers.origin !== origin)
  )
    return block('inventory')
  counts.inventory++
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end('{"apps":[]}')
  return true
}
// The reviewed DSH workspace plugin would otherwise resolve Git and, on
// Darwin, probe the developer tools. Simulate a missing Git only at this
// one lookup, in memory, in this disposable Host. No package file changes.
function noGit(url, source, counts, block) {
  const file = path.join(path.dirname(process.execPath), workspaceFile)
  const line = 'executable = await ctx.subprocess.resolveExecutable("git", void 0, signal);'
  const text = Buffer.from(source).toString('utf8')
  if (
    url !== pathToFileURL(file).href ||
    counts.git ||
    digest(text) !== WORKSPACE ||
    text.split(line).length !== 2
  )
    return block('workspace plugin')
  counts.git = 'unavailable'
  return text.replace(line, 'return null;')
}
function host(url) {
  const job = decode(url)
  const home = process.env.HOME
  valid(
    job.attempt > 1 &&
      process.connected &&
      process.version === 'v26.13.1' &&
      same(process.execArgv, ['--import', url, '--expose-internals']) &&
      process.argv.length === 2 &&
      process.argv[1] === path.join(path.dirname(process.execPath), 'host.mjs')
  )
  checkHost(path.dirname(process.execPath))
  const counts = { init: 0, web: 0, inventory: 0, chat: 0, dials: 0 }
  const block = receipt(job, home, 'host', counts)
  require('node:module').registerHooks({
    load(url, context, next) {
      const result = next(url, context)
      if (!url.includes('/dsh-workspace-changes/')) return result
      if (result.format !== 'module') return block('workspace plugin')
      return { ...result, source: noGit(url, result.source, counts, block) }
    }
  })
  const cp = require('node:child_process')
  for (const k of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'])
    cp[k] = () => block('helper')
  cp.ChildProcess.prototype.spawn = () => block('helper')
  require('node:worker_threads').Worker = function () {
    return block('worker')
  }
  const send = transports(block, counts)
  const http = require('node:http')
  const bound = listeners(require('node:net'), http, 'host', job.site, block)
  let channel, web
  // Do not become the first IPC consumer during module loading. Only attach as
  // host.mjs itself starts installing its listeners, preserving queued init.
  function inspect(msg) {
    if (msg?.type === 'init') {
      if (channel) return block('init')
      channel = initChannel(msg, job, msg.route, home)
      if (!channel) return block('init')
      counts.init++
    }
  }
  function onListener(name) {
    if (name !== 'message') return
    process.off('newListener', onListener)
    process.prependListener('message', inspect)
  }
  valid(process.listenerCount('message') === 0)
  process.on('newListener', onListener)
  const ipc = process.send
  process.send = function (msg, ...rest) {
    if (msg?.type === 'ready') {
      if (!channel || web || msg.url !== bound('web') || msg.url === channel.route || msg.safe || msg.plugins)
        return block('web')
      web = msg.url
      counts.web++
    }
    return ipc.call(this, msg, ...rest)
  }
  const emit = http.Server.prototype.emit
  http.Server.prototype.emit = function (event, ...args) {
    if (event === 'request' && inventory(args[0], args[1], web, channel?.secret, counts, block)) return true
    return emit.call(this, event, ...args)
  }
  globalThis.fetch = async (input, opts) => {
    let clean
    try {
      valid(web)
      clean = chatOptions(job, channel, input, opts)
    } catch {
      return block('chat')
    }
    counts.chat++
    return send(input, clean)
  }
  syncBuiltinESMExports()
}

module.exports = { arm, shell, host, verify, replay, checkHost, HOST, RECOVERY, WORKSPACE, workspaceFile }
