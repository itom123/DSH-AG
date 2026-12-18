import playwright from './owned-playwright.cjs'
import { launchOffline } from './offline.mjs'
import { pair } from '../../src/main/pair.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const { chromium } = playwright
const production = 'https://api.getag.org'

// Reach the real sign-in boundary with the desktop's own PKCE implementation.
// Deliberately never fill a form, request a model or follow a device callback.
export default async function preflight({ site, evidence }) {
  if (site === production) throw Error('Public preflight held outside the isolated lab')
  if (site !== production && !/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(site)) throw Error('Unexpected origin')
  const check = (path, post = false) =>
    fetch(site + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      ...(post ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' } : {})
    })
  const cap = await check('/api/v1/desktop/capabilities')
  assert.equal(cap.status, 200)
  assert.match(cap.headers.get('Cache-Control') ?? '', /no-store/)
  const data = await cap.json()
  assert.equal(data.version, 1)
  assert.equal(data.pkce, 'S256')
  const anonymous = await check('/api/v1/desktop/authorize', true)
  await anonymous.body?.cancel()
  assert.equal(anonymous.status, 401)
  const gateway = await check('/v1/models')
  await gateway.body?.cancel()
  assert.equal(gateway.status, 401)
  // An isolated (loopback) site gets the sealed offline browser. Installed Edge
  // is kept only for the public check, which a person starts with --public to
  // see the production sign-in form in the browser customers use; its pages may
  // load nothing but GET and HEAD from that origin (route below).
  const browser =
    site === production
      ? await chromium.launch({
          channel: 'msedge',
          headless: true,
          args: ['--disable-sync', '--no-first-run', '--disable-background-networking']
        })
      : await launchOffline()
  const stop = new AbortController()
  let pending
  try {
    const scope = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' })
    await scope.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === site && ['HEAD', 'GET'].includes(request.method())) return route.continue()
      return route.abort()
    })
    const page = await scope.newPage()
    page.setDefaultTimeout(65000)
    const open = Promise.withResolvers()
    let paired = false
    pending = pair(
      site,
      async uri => open.resolve(uri),
      code => {
        paired = code.length === 6
      },
      AbortSignal.any([stop.signal, AbortSignal.timeout(95000)])
    ).then(
      () => 'granted',
      e => e.code
    )
    const address = await Promise.race([open.promise, pending.then(() => null)])
    assert.ok(address && paired)
    const consent = new URL(address)
    assert.ok(consent.origin === site && consent.pathname === '/oauth/desktop/authorize')
    assert.ok(consent.searchParams.get('code_challenge_method') === 'S256')
    await page.goto(address, { waitUntil: 'domcontentloaded' })
    await page.locator('#email').waitFor()
    await page.locator('#password').waitFor()
    const login = new URL(page.url())
    assert.ok(login.origin === site && login.pathname === '/login')
    assert.ok(login.searchParams.get('redirect') === consent.pathname + consent.search)
    assert.equal(await page.getByTestId('allow-device').count(), 0)
    stop.abort()
    assert.equal(await pending, 'denied')
    const report = {
      checkedAt: new Date().toISOString(),
      environment: site === production ? 'public' : 'isolated',
      capabilities: { status: cap.status, version: data.version, pkce: data.pkce, noStore: true },
      anonymousAuthorization: anonymous.status,
      anonymousModels: gateway.status,
      loginForm: true,
      edgeLoginForm: site === production,
      consentReturnPathPreserved: true,
      submittedCredentials: false,
      modelRequests: 0
    }
    if (evidence) {
      await mkdir(evidence, { recursive: true })
      await writeFile(join(evidence, 'preflight.json'), JSON.stringify(report, null, 2) + '\n')
    }
    console.log(JSON.stringify(report))
  } finally {
    stop.abort()
    await pending
    await browser.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== '--public') throw Error('Pass --public to test the public sign-in boundary')
  try {
    await preflight({
      site: production,
      evidence: resolve(import.meta.dirname, '../../../output/AG-Desktop-site-check')
    })
  } catch (error) {
    // Never echo a browser address, proof, response body or account.
    const location = /preflight\.mjs:\d+/.exec(String(error.stack))?.[0]
    console.error(
      'Public sign-in preflight failed',
      location,
      error.name,
      typeof error.actual === 'number' ? error.actual : ''
    )
    process.exitCode = 1
  }
}
