// Regression checks for the offline lab settings (offline.mjs). Static checks
// inventory every browser start in tests/lab, the review host's copied and
// bundled files, and the stack; option checks fail before any browser or app
// starts; the live check starts the pinned headless shell against a loopback
// page whose other origins are reserved names, so nothing can leave the PC.
// launchers.test.mjs runs the migrated launchers themselves.
//   node --test tests/lab/offline.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'
import { assertOfflineService, deadProxy, launchOffline, sealedArgs, serviceEgress } from './offline.mjs'
import * as egress from './service-egress.mjs'
import { runInteractive } from './interactive.mjs'
import runReview from './review.mjs'

const lab = import.meta.dirname
const desktop = join(lab, '../..')
const source = name => readFile(join(lab, name), 'utf8')

// Every browser start in a lab file. sealed counts launchOffline calls and
// launched counts direct Playwright launches: the helper's own, the checked
// AG_HEADLESS_SHELL launches on macOS (kept as they were) and two installed-Edge
// launches (edge), each behind an opt-in that only a person makes.
// interactive.mjs opens a visible Edge window when live.mjs passes
// visible: true, so that the reviewer can press Allow, and preflight.mjs uses
// Edge for the hand-run --public check of the production sign-in form. Every
// other lab file starts no browser. Electron launches start the AG app itself
// and are not counted.
const browsers = {
  'offline.mjs': { sealed: 1, launched: 1 },
  'catalog.mjs': { sealed: 1 },
  'command-check.mjs': { sealed: 1 },
  'consent.mjs': { sealed: 1 },
  'devices-ui.mjs': { sealed: 1 },
  'evidence-page.mjs': { sealed: 1 },
  'gallery-page.mjs': { sealed: 1 },
  'gateway-images.mjs': { sealed: 2 },
  'guide-page.mjs': { sealed: 1 },
  'harness-page.mjs': { sealed: 1, launched: 1 },
  'interactive.mjs': { launched: 1, edge: 1 },
  'launchers.test.mjs': { sealed: 1 },
  'managed-ui.mjs': { sealed: 1 },
  'native-probe.mjs': { sealed: 1 },
  'network-pressure.mjs': { sealed: 1, launched: 1 },
  'preflight.mjs': { sealed: 1, launched: 1, edge: 1 },
  'release-groups.mjs': { sealed: 1, launched: 1 },
  'review.mjs': { sealed: 1 },
  'search-choice.mjs': { sealed: 1 },
  'session-guide-page.mjs': { sealed: 1 },
  'visual-check.mjs': { sealed: 1 },
  'window.mjs': { sealed: 1 }
}
const count = (text, pattern) => text.match(pattern)?.length ?? 0

function problems(name, text, expected = {}) {
  const want = { sealed: 0, launched: 0, edge: 0, ...expected }
  const found = {
    sealed: count(text, /\blaunchOffline\(/g),
    launched: count(
      text,
      /\b(?:chromium|firefox|webkit)\s*\.\s*(?:launch|launchPersistentContext|launchServer)\s*\(/g
    ),
    edge: count(text, /\bchannel\s*:\s*['"]msedge['"]/g)
  }
  const out = Object.keys(want)
    .filter(key => found[key] !== want[key])
    .map(key => key + ' ' + found[key] + ' (expected ' + want[key] + ')')
  if (count(text, /\bchannel\s*:/g) !== found.edge) out.push('browser channel')
  // Installed browsers, unpinned builds and environment overrides, in any language.
  const named =
    /msedge|chrome\.exe|firefox\.exe|microsoft-edge:|webbrowser\.open|AG_LAB_CHROMIUM|\.executablePath\(\)/gi
  if (count(text, named) !== found.edge) out.push('names a browser or an unpinned build')
  if (name !== 'offline.mjs' && found.launched > found.edge && !text.includes('AG_HEADLESS_SHELL'))
    out.push('direct launch outside macOS')
  if (
    name !== 'offline.mjs' &&
    found.sealed &&
    !/^import \{[^}]*\blaunchOffline\b[^}]*\} from '\.\/offline\.mjs'$/m.test(text)
  )
    out.push('no offline.mjs import')
  return out.length ? name + ': ' + out.join(', ') : null
}

async function labFiles() {
  return (await readdir(lab, { withFileTypes: true, recursive: true }))
    .filter(e => e.isFile() && /\.(?:mjs|cjs|js|ts|ps1|py|cs|go)$/.test(e.name))
    .map(e => relative(lab, join(e.parentPath, e.name)).replaceAll('\\', '/'))
}

test('every browser a lab starts is sealed or an explicit opt-in', async () => {
  const names = await labFiles()
  const found = []
  for (const name of names)
    if (name !== 'offline.test.mjs') found.push(problems(name, await source(name), browsers[name]))
  assert.deepEqual(found.filter(Boolean), [])
  assert.deepEqual(
    Object.keys(browsers).filter(name => !names.includes(name)),
    []
  )
})

test('earlier launch code is rejected', () => {
  // Synthetic copies of launches this lab used before (A 0cad260f, aa730590f).
  const old = {
    'edge.mjs':
      "import { chromium } from 'playwright-core'\nawait chromium.launch({ channel: 'msedge', headless: true })",
    'default.mjs': "import { chromium } from 'playwright'\nawait chromium.launch({ headless: true })",
    'fallback.mjs':
      'if (process.env.AG_LAB_CHROMIUM) return process.env.AG_LAB_CHROMIUM\n' +
      'if (existsSync(chromium.executablePath())) return undefined\n' +
      'browser = await chromium.launch({ headless: true, executablePath: await browserPath() })',
    'persistent.mjs': "await chromium.launchPersistentContext(dir, { channel: 'chrome' })",
    'firefox.mjs': 'await firefox.launch()',
    'open.ps1': 'Start-Process msedge http://127.0.0.1:4321/'
  }
  assert.deepEqual(
    Object.entries(old).map(([name, text]) => problems(name, text)),
    [
      'edge.mjs: launched 1 (expected 0), edge 1 (expected 0)',
      'default.mjs: launched 1 (expected 0), direct launch outside macOS',
      'fallback.mjs: launched 1 (expected 0), names a browser or an unpinned build, direct launch outside macOS',
      'persistent.mjs: launched 1 (expected 0), browser channel, direct launch outside macOS',
      'firefox.mjs: launched 1 (expected 0), direct launch outside macOS',
      'open.ps1: names a browser or an unpinned build'
    ]
  )
})

test('installed Edge is reachable only through its opt-ins', async () => {
  const interactive = await source('interactive.mjs')
  assert.match(
    interactive,
    /browser = options\.launch\s*\?\s*await options\.launch\(\)\s*:\s*await chromium\.launch\(\{\s*channel: 'msedge',\s*headless: false,/
  )
  assert.match(interactive, /\nrunInteractive\.offlineBrowser = true\n$/)
  assert.match(await source('live.mjs'), /runInteractive\(context, \{ visible: true \}\)/)
  const review = await source('review.mjs')
  assert.match(review, /\n {4}launch: \(\) => launchOffline\(\{ args: \['--disable-gpu'\] \}\),\n/)
  assert.match(review, /if \(start\.offlineBrowser !== true\) throw/)
  assert.doesNotMatch(review, /\b(?:visible|headless):/)
  assert.match(
    await source('preflight.mjs'),
    /site === production\s*\?\s*await chromium\.launch\(\{\s*channel: 'msedge',[^}]*\}\)\s*:\s*await launchOffline\(\)/
  )
  // runInteractive refuses any other choice before it starts the app.
  const context = {
    site: 'http://127.0.0.1:4321',
    userMail: 'reviewer@example.test',
    password: 'lab',
    temp: tmpdir(),
    root: lab
  }
  const launch = async () => assert.fail('No browser may start')
  for (const options of [
    {},
    { headless: true },
    { headless: false },
    { visible: false },
    { visible: 'yes' },
    { launch: 'launchOffline' },
    { launch, visible: true },
    { launch, headless: true }
  ])
    await assert.rejects(
      runInteractive(context, { exe: join(lab, 'missing-review-app.exe'), ...options }),
      /^Error: Pass launch \(the offline lab browser\) or visible: true/
    )
  // review.mjs refuses a review host whose copy predates this rule.
  await assert.rejects(
    runReview(context, { runInteractive: async () => assert.fail('An old copy ran') }),
    /Rebuild the review host/
  )
})

test('the review host loads its bundled stack and copied launchers', async () => {
  // scripts/review.mjs bundles stack.mjs with esbuild and copies two lab files
  // as they are. The bundle must not carry playwright-core, which cannot load
  // there, and the copies may import only Node, playwright-core (copied into
  // the host) and each other.
  const script = await readFile(join(desktop, 'scripts/review.mjs'), 'utf8')
  const copied = JSON.parse(
    script
      .match(/for \(const file of (\[[^\]]+\])\) copyFileSync\(join\(source, file\), join\(host, file\)\)/)[1]
      .replaceAll("'", '"')
  )
  assert.deepEqual(copied, ['interactive.mjs', 'live.mjs'])
  assert.match(
    script,
    /entryPoints: \[join\(source, 'stack\.mjs'\)\],\s*outfile: join\(host, 'stack\.mjs'\),\s*format: 'esm',\s*platform: 'node',\s*bundle: true\s*\}/
  )
  // Inside desktop, so that the copies resolve the installed playwright-core.
  const host = await mkdtemp(join(desktop, '.tmp-review-host-'))
  try {
    const { metafile } = await build({
      entryPoints: [join(lab, 'stack.mjs')],
      outfile: join(host, 'stack.mjs'),
      format: 'esm',
      platform: 'node',
      bundle: true,
      logLevel: 'silent',
      metafile: true
    })
    assert.deepEqual(
      Object.keys(metafile.inputs).filter(input => input.includes('node_modules')),
      []
    )
    assert.equal(typeof (await import(pathToFileURL(join(host, 'stack.mjs')).href)).withStack, 'function')
    const allowed = ['playwright-core', './stack.mjs', ...copied.map(name => './' + name)]
    for (const name of copied) {
      const text = await source(name)
      const imports = [
        ...text.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm)
      ].map(m => m[1] ?? m[2])
      assert.ok(imports.length > 1, name)
      assert.deepEqual(
        imports.filter(s => !s.startsWith('node:') && !allowed.includes(s)),
        [],
        name
      )
      await copyFile(join(lab, name), join(host, name))
    }
    // live.mjs starts the stack when imported, so only interactive.mjs loads here.
    const copy = await import(pathToFileURL(join(host, 'interactive.mjs')).href)
    assert.equal(copy.runInteractive.offlineBrowser, true)
  } finally {
    await rm(host, { recursive: true, force: true })
  }
})

test('the local service keeps every client on loopback', async () => {
  assert.equal(assertOfflineService({ ...serviceEgress, LOG_LEVEL: 'warn' }).LOG_LEVEL, 'warn')
  assert.equal(serviceEgress, egress.serviceEgress)
  assert.equal(assertOfflineService, egress.assertOfflineService)
  // The proxy environment alone (the stack before round 14) is not enough.
  const before = {
    HTTP_PROXY: deadProxy,
    HTTPS_PROXY: deadProxy,
    NO_PROXY: 'localhost,127.0.0.1',
    TELEMETRY_ENABLED: 'false'
  }
  assert.throws(
    () => assertOfflineService(before),
    /UPDATE_PROXY_URL, SECURITY_PROXY_FALLBACK_ALLOW_DIRECT_ON_ERROR, PRICING_REMOTE_URL, PRICING_HASH_URL$/
  )
  for (const [key, value] of [
    ['UPDATE_PROXY_URL', ''],
    ['PRICING_REMOTE_URL', 'https://raw.githubusercontent.com/model_prices.json'],
    ['HTTPS_PROXY', undefined],
    ['SECURITY_PROXY_FALLBACK_ALLOW_DIRECT_ON_ERROR', 'true']
  ])
    assert.throws(() => assertOfflineService({ ...serviceEgress, [key]: value }), new RegExp(key))
  // The stack's own settings, evaluated from its source with synthetic values.
  const stack = await source('stack.mjs')
  assert.match(stack, /\nimport \{ assertOfflineService \} from '\.\/service-egress\.mjs'\n/)
  assert.doesNotMatch(await source('service-egress.mjs'), /^import\b/m)
  const literal = stack.match(/\n {4}const vars = (\{\r?\n[\s\S]*?\n {4}\})\r?\n/)?.[1]
  assert.ok(literal, 'stack settings literal')
  const vars = vm.runInNewContext('(' + literal + ')', {
    join: (...p) => p.join('/'),
    temp: 'temp',
    dataDir: 'data',
    port: 1,
    adminMail: 'a',
    admin: 'a',
    signing: 's',
    redisPort: 2,
    redis: 'r',
    dbPort: 3,
    pass: 'p'
  })
  assertOfflineService(vars)
  const checked = stack.indexOf('assertOfflineService(vars)')
  assert.ok(checked > stack.indexOf('const vars = {') && checked < stack.indexOf('launch(bin, [], vars)'))
})

test('unsupported browser settings fail before launch', async () => {
  for (const options of [
    { channel: 'msedge' },
    { headless: false },
    { executablePath: 'chrome.exe' },
    { env: {} },
    { args: ['--proxy-server=direct://'] },
    { args: ['--no-first-run'] },
    { proxy: 'http://10.0.0.1:3128' },
    { netLog: 'relative.json' },
    { executable: process.execPath }
  ])
    await assert.rejects(launchOffline(options), /Windows only|Unsupported|loopback|absolute|headless shell/)
  const args = sealedArgs()
  for (const flag of [
    '--proxy-server=' + deadProxy,
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
    '--disable-quic'
  ])
    assert.ok(args.includes(flag), flag)
})

// The page asks for loopback, a named fixture and reserved external names
// through every path that page routing does not see.
function page(port) {
  return `<!doctype html><meta charset="utf-8">
<link rel="preconnect" href="https://pre.canary.invalid">
<link rel="dns-prefetch" href="//dns.canary.invalid">
<script src="https://cdn.fixture.test/lib.js"></script>
<img src="https://img.canary.invalid/a.png">
<iframe src="https://frame.canary.invalid/"></iframe>
<script>
const settle = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r('timeout'), ms))])
const socket = url => new Promise(resolve => {
  const ws = new WebSocket(url)
  ws.onmessage = e => { resolve('message:' + e.data); ws.close() }
  ws.onerror = () => resolve('error')
})
const relay = () => new Promise(async resolve => {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: ['turn:turn.canary.invalid:3478?transport=udp', 'turn:turn.canary.invalid:3478?transport=tcp'], username: 'lab', credential: 'lab' }],
    iceTransportPolicy: 'relay'
  })
  const found = []
  pc.onicecandidate = e => e.candidate && found.push(e.candidate.type)
  pc.createDataChannel('lab')
  await pc.setLocalDescription(await pc.createOffer())
  setTimeout(() => { pc.close(); resolve(found) }, 2500)
})
window.result = (async () => ({
  fixture: globalThis.fixture ?? null,
  local: await fetch('/local').then(r => r.json()).then(j => j.ok, () => 'failed'),
  external: await fetch('https://api.canary.invalid/x').then(() => 'reached', () => 'blocked'),
  localSocket: await settle(socket('ws://127.0.0.1:${port}/ws'), 3000),
  aliasSocket: await settle(socket('ws://canary.localhost:${port}/ws'), 3000),
  externalSocket: await settle(socket('ws://ws.canary.invalid/'), 3000),
  relay: typeof RTCPeerConnection === 'undefined' ? 'unavailable' : await settle(relay(), 4000)
}))()
</script>`
}

test('live: the pinned shell stays on loopback', { skip: process.platform !== 'win32' }, async () => {
  const hosts = []
  const server = createServer((req, res) => {
    hosts.push(req.headers.host)
    if (req.url === '/local') return res.end(JSON.stringify({ ok: true }))
    res.setHeader('Content-Type', 'text/html')
    res.end(page(server.address().port))
  })
  const sockets = []
  server.on('upgrade', (req, socket) => {
    hosts.push(req.headers.host)
    sockets.push(socket)
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    socket.on('error', () => {})
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n')
    socket.write('Sec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    socket.write(Buffer.concat([Buffer.from([0x81, 5]), Buffer.from('local')]))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const site = 'http://127.0.0.1:' + server.address().port
  const browser = await launchOffline()
  try {
    await assert.rejects(browser.newContext({ serviceWorkers: 'allow' }), /owns proxy and workers/)
    const context = await browser.newContext({
      fixtures: {
        'https://cdn.fixture.test': route =>
          route.fulfill({ contentType: 'text/javascript', body: 'globalThis.fixture = "served"' })
      }
    })
    const tab = await context.newPage()
    await tab.goto(site)
    const result = await tab.evaluate(() => window.result)
    assert.deepEqual(result, {
      fixture: 'served',
      local: true,
      external: 'blocked',
      localSocket: 'message:local',
      aliasSocket: 'error',
      externalSocket: 'error',
      relay: 'unavailable'
    })
    await assert.rejects(tab.goto('https://nav.canary.invalid/'), /ERR_BLOCKED_BY_CLIENT/)
    assert.deepEqual([...new Set(context.offlineBlocked)].sort(), [
      'https://api.canary.invalid',
      'https://frame.canary.invalid',
      'https://img.canary.invalid',
      'https://nav.canary.invalid'
    ])
    // browser.newPage() is sealed too, and local rendering still works.
    const plain = await browser.newPage()
    const png = await plain.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = c.height = 64
      c.getContext('2d').fillRect(0, 0, 64, 64)
      return c.toDataURL('image/png')
    })
    assert.match(png, /^data:image\/png;base64,iVBOR/)
    assert.deepEqual(await plain.context().cookies(), [])
  } finally {
    await browser.close()
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => server.close(resolve))
  }
  assert.deepEqual([...new Set(hosts)], [new URL(site).host])
})

test(
  'live: requests a lab route settles are still recorded',
  { skip: process.platform !== 'win32' },
  async () => {
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html')
      res.end(`<!doctype html><script>
window.done = Promise.all([
  new Promise(resolve => {
    const image = new Image()
    image.onload = image.onerror = resolve
    image.src = 'https://img.canary.invalid/a.png'
  }),
  fetch('https://api.canary.invalid/x').catch(() => {})
])
</script>`)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const site = 'http://127.0.0.1:' + server.address().port
    const browser = await launchOffline()
    try {
      const context = await browser.newContext()
      // Like consent.mjs and catalog.mjs: a later catch-all route settles every
      // request itself, so the helper's own route never runs.
      await context.route('**/*', route =>
        new URL(route.request().url()).origin === site ? route.continue() : route.abort()
      )
      const tab = await context.newPage()
      await tab.goto(site)
      await tab.evaluate(() => window.done)
      assert.deepEqual([...new Set(context.offlineBlocked)].sort(), [
        'https://api.canary.invalid',
        'https://img.canary.invalid'
      ])
    } finally {
      await browser.close()
      await new Promise(resolve => server.close(resolve))
    }
  }
)
