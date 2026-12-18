// Runs lab launchers that use the offline browser (offline.mjs) on synthetic
// inputs only: a loopback sign-in site for preflight.mjs; a stand-in review
// app for interactive.mjs (a Node single executable that speaks the app's IPC
// and opens no window); and generated pictures, an H.264 clip and a session
// guide built by the real generator for the offline page checks. No account,
// model, AG service, installed Edge or address other than 127.0.0.1 is used.
// The browser requests must come from the pinned shell. Windows only, like the
// offline browser.
//   node --test --test-concurrency=1 tests/lab/launchers.test.mjs
import { waitChild } from './owned-process.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { headlessShell, launchOffline } from './offline.mjs'
import { runInteractive } from './interactive.mjs'
import preflight from './preflight.mjs'
import { requireOwnedReview } from './review.mjs'

const lab = import.meta.dirname
const desktop = join(lab, '../..')
const skip = process.platform !== 'win32'
const shellAgent = 'HeadlessChrome/' + headlessShell.version
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const temporary = async prefix => mkdtemp(join(await realpath(tmpdir()), prefix))
const remove = dir => rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
function within(promise, ms, message) {
  let timer
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(Error(message)), ms)))
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

// Launchers run as they do by hand, but without proxy, Node or Playwright
// settings and without the variables Playwright searches for installed Edge
// (Program Files, HOMEDRIVE), so a regressed Edge launch fails to find it.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => /^(systemroot|windir|temp|tmp|localappdata)$/i.test(k))
)
async function node(args, timeout = 240000) {
  const child = spawn(process.execPath, args, { cwd: desktop, env, windowsHide: true })
  let out = ''
  let overflow = false
  const capture = bytes => {
    if (out.length + bytes.length > 1024 * 1024) overflow = true
    else out += bytes
  }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  const { code } = await waitChild(child, timeout)
  if (overflow) throw Error('Excessive launcher diagnostics')
  return { code, out }
}

// An RGB picture: a seeded noise band (each one distinct, none blank) above a
// flat colour.
function png(width, height, seed) {
  const row = 1 + width * 3
  const raw = Buffer.alloc(row * height)
  let x = Math.imul(seed, 2654435761) >>> 0 || 1
  for (let y = 0; y < height; y++)
    for (let i = 0; i < width * 3; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0
      raw[y * row + 1 + i] = y < 8 ? x >>> 24 : (seed * 53 + (i % 3) * 85) & 255
    }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// A loopback site; records which browser asked for each page.
async function site(handle) {
  const agents = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/v1/models')
      agents.push(req.method + ' ' + url.pathname + ' ' + (req.headers['user-agent'] ?? ''))
    handle(req, res, url)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    agents,
    close: () => new Promise(resolve => server.close(resolve))
  }
}
const html = (res, body) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end('<!doctype html><meta charset="utf-8">' + body)
}
const external = '<img alt="" src="https://img.canary.invalid/a.png">'
// Every page request came from the pinned shell; favicon requests aside, in order.
function browserOnly(agents, paths) {
  const asked = agents.map(a => a.split(' ').slice(0, 2).join(' ')).filter(p => p !== 'GET /favicon.ico')
  assert.deepEqual(asked, paths)
  for (const agent of agents) assert.ok(agent.includes(shellAgent) && !/\bEdg\//.test(agent), agent)
}

test('live: an isolated preflight reaches the sign-in form in the sealed shell', { skip }, async () => {
  const fixture = await site((req, res, url) => {
    if (url.pathname === '/api/v1/desktop/capabilities') {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify({ version: 1, pkce: 'S256' }))
    }
    if (['/api/v1/desktop/authorize', '/v1/models'].includes(url.pathname)) {
      res.statusCode = 401
      return res.end()
    }
    if (url.pathname === '/oauth/desktop/authorize') {
      res.writeHead(302, { Location: '/login?redirect=' + encodeURIComponent(url.pathname + url.search) })
      return res.end()
    }
    if (url.pathname === '/login')
      return html(res, '<form><input id="email"><input id="password" type="password"></form>' + external)
    res.statusCode = 404
    res.end()
  })
  const evidence = await temporary('ag-preflight-')
  try {
    await preflight({ site: fixture.origin, evidence })
    const report = JSON.parse(await readFile(join(evidence, 'preflight.json'), 'utf8'))
    assert.deepEqual(
      [report.environment, report.loginForm, report.edgeLoginForm, report.submittedCredentials],
      ['isolated', true, false, false]
    )
    browserOnly(fixture.agents, ['GET /oauth/desktop/authorize', 'GET /login'])
  } finally {
    await fixture.close()
    await remove(evidence)
  }
})

// Speaks the review app's IPC and echoes what the test asks it to send.
const reviewApp = `process.send({ type: 'ready', argv: process.argv.slice(2) })
process.on('message', m => (m && m.type === 'quit' ? process.exit(0) : process.send(m)))
setTimeout(() => process.exit(3), 90000).unref()
`

test('live: an automated review signs in with the sealed shell only', { skip, timeout: 180000 }, async () => {
  requireOwnedReview()
  const userMail = 'reviewer@example.test'
  const password = 'synthetic-' + Date.now()
  let signed = false
  const fixture = await site((req, res, url) => {
    if (url.pathname === '/oauth/desktop/authorize') {
      if (!signed || req.headers.cookie !== 'lab=signed') {
        res.writeHead(302, { Location: '/login?redirect=' + encodeURIComponent(url.pathname + url.search) })
        return res.end()
      }
      return html(res, '<p data-testid="pairing">LAB123</p>' + external)
    }
    if (url.pathname === '/login' && req.method === 'GET')
      return html(
        res,
        '<form method="post"><input id="email" name="email"><input id="password" name="password" type="password"><button type="submit">Sign in</button></form>'
      )
    if (url.pathname === '/login' && req.method === 'POST') {
      let body = ''
      req.on('data', d => (body += d))
      return req.on('end', () => {
        const form = new URLSearchParams(body)
        signed = form.get('email') === userMail && form.get('password') === password
        res.writeHead(302, { Location: url.searchParams.get('redirect'), 'Set-Cookie': 'lab=signed; Path=/' })
        res.end()
      })
    }
    res.statusCode = 404
    res.end()
  })
  const temp = await temporary('ag-review-')
  try {
    await writeFile(join(temp, 'app.cjs'), reviewApp)
    await writeFile(
      join(temp, 'sea.json'),
      JSON.stringify({ main: 'app.cjs', output: 'review-app.exe', disableExperimentalSEAWarning: true })
    )
    const built = spawnSync(process.execPath, ['--build-sea', 'sea.json'], {
      cwd: temp,
      env,
      windowsHide: true,
      encoding: 'utf8'
    })
    assert.equal(built.status, 0, built.stderr)
    const ready = Promise.withResolvers()
    const consent = Promise.withResolvers()
    const browsers = []
    const seen = {}
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: 'ag-desktop',
      redirect_uri: 'http://127.0.0.1:4321/ag/callback',
      state: 'lab'
    })
    const reopen = await runInteractive(
      { site: fixture.origin, userMail, password, temp, root: lab },
      {
        exe: join(temp, 'review-app.exe'),
        args: ['--disable-gpu'],
        async launch() {
          const browser = await launchOffline({ args: ['--disable-gpu'] })
          browsers.push(browser.version())
          return browser
        },
        ready: () => ready.resolve(),
        onConsent: page => consent.resolve(page),
        async scenario(child) {
          child.on('message', m => m.type === 'ready' && (seen.argv = m.argv))
          await within(ready.promise, 30000, 'No ready message')
          child.send({ type: 'open', address: fixture.origin + '/oauth/desktop/authorize?' + params })
          const page = await within(consent.promise, 45000, 'No pairing page')
          seen.pairing = await page.getByTestId('pairing').textContent()
          seen.cookies = (await page.context().cookies()).map(c => c.name + '@' + c.domain)
          child.send({ type: 'quit' })
        }
      }
    )
    assert.equal(reopen, false)
    assert.deepEqual(browsers, [headlessShell.version])
    assert.deepEqual(seen, {
      argv: ['--user-data-dir=' + join(temp, 'windows'), '--lang=zh-CN', '--disable-gpu'],
      pairing: 'LAB123',
      cookies: ['lab@127.0.0.1']
    })
    browserOnly(fixture.agents, [
      'GET /oauth/desktop/authorize',
      'GET /login',
      'POST /login',
      'GET /oauth/desktop/authorize'
    ])
  } finally {
    await fixture.close()
    await remove(temp)
  }
})

test('live: the offline report check plays a synthetic H.264 clip', { skip, timeout: 240000 }, async t => {
  const dir = await temporary('ag-report-')
  try {
    await mkdir(join(dir, 'evidence/native'), { recursive: true })
    const figures = []
    for (let i = 1; i <= 21; i++) {
      await writeFile(join(dir, 'evidence/native/shot-' + i + '.png'), png(640, 400, i))
      figures.push(
        `<figure><img src="evidence/native/shot-${i}.png" alt="合成截图 ${i}" width="640" height="400"><figcaption>合成截图 ${i}，仅用于离线检查。</figcaption></figure>`
      )
    }
    // Encoded as the native suite records its clip (studio-record.mjs), on two threads.
    const clip = join(dir, 'evidence/native/ag-motion.mp4')
    const encoder = spawnSync(
      'ffmpeg',
      [
        ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi'],
        ...['-i', 'testsrc=size=320x240:rate=30', '-t', '2', '-an', '-c:v', 'libx264', '-preset', 'veryfast'],
        ...['-threads', '2', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', clip]
      ],
      { windowsHide: true, timeout: 60000 }
    )
    const video = encoder.status === 0
    if (!video) t.diagnostic('ffmpeg is unavailable; the report is checked without its clip')
    await writeFile(
      join(dir, 'report.html'),
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>合成报告</title>
<style>:root{color-scheme:light dark}body{margin:0 auto;max-width:1080px;padding:16px;font:16px/1.5 system-ui,sans-serif}
img,video{display:block;max-width:100%;height:auto}figure{margin:0 0 16px}h1,h2,nav,figcaption,footer{overflow-wrap:anywhere}</style>
<h1 id="top">合成审阅报告</h1><nav><a href="#shots">截图</a> <a href="#motion">录屏</a></nav>
<h2 id="shots">截图</h2>${figures.join('\n')}
<h2 id="motion">录屏</h2>${
        video
          ? '<figure><video controls muted playsinline preload="metadata" src="evidence/native/ag-motion.mp4"></video><figcaption><a href="evidence/native/ag-motion.mp4">打开无声录屏</a></figcaption></figure>'
          : '<p>无录屏。</p>'
      }
<footer><a href="#top">返回顶部</a></footer>`
    )
    const run = await node(['tests/lab/evidence-page.mjs', '--archive', dir])
    assert.equal(run.code, 0, run.out)
    const result = JSON.parse(run.out.match(/^Offline document passed (\{.*\})$/m)[1])
    assert.deepEqual(
      [result.images, result.layouts.length, result.played, result.external],
      [21, 8, video, 0]
    )
  } finally {
    await remove(dir)
  }
})

test('live: a generated session guide passes its offline check', { skip, timeout: 600000 }, async () => {
  const tree = await temporary('ag-guide-')
  try {
    const { version } = JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8'))
    const scripts = join(tree, 'desktop/scripts')
    await mkdir(scripts, { recursive: true })
    await copyFile(join(desktop, 'package.json'), join(tree, 'desktop/package.json'))
    for (const name of ['session-guide.mjs', 'guide-assets.mjs', 'sessions.html'])
      await copyFile(join(desktop, 'scripts', name), join(scripts, name))
    const generator = await readFile(join(scripts, 'session-guide.mjs'), 'utf8')
    const pages = [...generator.matchAll(/\n {2}\[\n {4}'([a-z-]+)',\n/g)].map(m => m[1])
    assert.equal(pages.length, 12)
    // The paired release inventory the generator accepts, with synthetic screens.
    const release = join(tree, 'output/AG-Desktop-' + version)
    const sums = {}
    const put = async (name, bytes) => {
      await mkdir(join(release, name, '..'), { recursive: true })
      await writeFile(join(release, name), bytes)
      sums[name] = sha(bytes)
    }
    await put(
      'evidence/cross-platform.json',
      JSON.stringify({ version, service: { isolated: true, paidRequests: 0 } })
    )
    let seed = 0
    for (const id of pages)
      for (const host of ['native', 'mac'])
        for (const prefix of ['', 'en-'])
          await put('evidence/' + host + '/' + prefix + 'threads-' + id + '.png', png(720, 405, ++seed))
    await writeFile(
      join(release, 'SHA256SUMS'),
      Object.entries(sums)
        .map(([name, hash]) => hash + '  ' + name + '\n')
        .join('')
    )
    const built = await node([join(scripts, 'session-guide.mjs')])
    const guide = await readFile(join(tree, 'output/AG-Desktop-' + version + '-sessions.html'))
    assert.equal(
      built.out.trim(),
      'Guide sessions ' + version + ' 48 screens ' + guide.length + ' bytes ' + sha(guide)
    )
    await mkdir(join(tree, 'review'))
    await writeFile(join(tree, 'review/sessions.html'), guide)
    const run = await node(['tests/lab/session-guide-page.mjs', '--archive', join(tree, 'review')], 540000)
    assert.equal(run.code, 0, run.out)
    const result = JSON.parse(run.out.trim().split('\n').at(-1))
    assert.deepEqual(
      [result.offline, result.layouts, result.images, result.remoteRequests, result.sha256],
      [true, 336, 48, 0, sha(guide)]
    )
  } finally {
    await remove(tree)
  }
})
