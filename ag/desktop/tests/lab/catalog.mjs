import { launchOffline } from './offline.mjs'
import { pair } from '../../src/main/pair.ts'
import { Connection, revoke, request } from '../../src/main/client.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// The disposable "choice" account has an empty group first and a listed group second.
export default async function run({ site, userMail, password, evidence, group, alias }) {
  assert.match(site, /^http:\/\/127\.0\.0\.1:\d{4,5}$/)
  assert.equal(userMail, 'reviewer@example.test')
  const browser = await launchOffline()
  const stop = new AbortController()
  let grant, result, conn
  const report = { environment: 'isolated', catalogChecks: 0, grants: 0 }
  try {
    const open = Promise.withResolvers()
    let pairing
    result = pair(
      site,
      async url => open.resolve(url),
      code => {
        pairing = code
      },
      AbortSignal.any([stop.signal, AbortSignal.timeout(70000)])
    ).then(
      session => {
        grant = session
        return true
      },
      () => false
    )
    const address = await Promise.race([open.promise, result.then(() => null)])
    assert.ok(address)
    const origin = new URL(address)
    const callback = origin.searchParams.get('redirect_uri')
    assert.equal(origin.origin, site)
    assert.match(callback, /^http:\/\/127\.0\.0\.1:\d{4,5}\/ag\/callback$/)
    const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' })
    context.setDefaultTimeout(20000)
    await context.route('**/*', async route => {
      const r = route.request()
      const url = new URL(r.url())
      if (url.origin === site) {
        if (url.pathname === '/api/v1/desktop/catalog') report.catalogChecks++
        if (url.pathname === '/api/v1/desktop/authorize') report.grants++
        return route.continue()
      }
      if (url.origin + url.pathname === callback && url.searchParams.has('code')) return route.continue()
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(address, { waitUntil: 'domcontentloaded' })
    await page.locator('#email').fill('choice@example.test')
    await page.locator('#password').fill(password)
    await page.locator('button[type=submit]').click()
    const empty = page.locator('#desktop-catalog button')
    await empty.waitFor()
    assert.equal(await page.getByTestId('pairing').textContent(), pairing)
    assert.match(await page.locator('#desktop-group').innerText(), /No accounts choice/)
    const allow = page.getByTestId('allow-device')
    assert.ok(await allow.isDisabled())
    assert.equal(report.grants, 0)
    report.emptyCannotAuthorize = true
    const retry = page.waitForResponse(res => new URL(res.url()).pathname === '/api/v1/desktop/catalog')
    await empty.click()
    assert.equal((await retry).status(), 200)
    await empty.waitFor()
    assert.ok(await allow.isDisabled())
    assert.equal(report.grants, 0)
    report.retryWithoutGrant = true
    await page.locator('#desktop-group').click()
    await page.getByRole('option').filter({ hasText: '桌面验收' }).click()
    await page.locator('[data-testid="allow-device"]:enabled').waitFor()
    assert.equal(await page.getByTestId('pairing').textContent(), pairing)
    assert.equal(report.catalogChecks, 3)
    assert.equal(report.grants, 0)
    await allow.click()
    assert.equal(await result, true)
    assert.equal(report.grants, 1)
    assert.equal(grant.account.groupId, group.id)
    conn = new Connection(site, grant, async () => {})
    assert.deepEqual(
      (await conn.models()).map(m => m.id),
      [alias]
    )
    report.selectedGroupMatches = true
    report.modelRequests = (await conn.usage()).requests
    assert.equal(report.modelRequests, 0)
  } finally {
    stop.abort()
    await result
    try {
      if (grant) {
        await conn?.stop()
        await revoke(site, grant.refresh)
        await assert.rejects(
          request(site, '/v1/models', new AbortController().signal, undefined, grant.access),
          error => error.code === 'expired'
        )
        report.revoked = true
      }
    } finally {
      await browser.close()
    }
  }
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    await writeFile(join(evidence, 'catalog.json'), JSON.stringify(report, null, 2) + '\n')
  }
  console.log(JSON.stringify(report))
}
