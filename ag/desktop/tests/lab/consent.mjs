import { launchOffline } from './offline.mjs'
import assert from 'node:assert/strict'
import { pair } from '../../src/main/pair.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Two real tabs share storage in one disposable browser. No personal profile or
// public origin is allowed. Both accounts are entitled to the same test group.
export default async function run({ site, userMail, password, evidence }) {
  assert.match(site, /^http:\/\/127\.0\.0\.1:\d{4,5}$/)
  assert.equal(userMail, 'reviewer@example.test')
  const browser = await launchOffline()
  const stop = new AbortController()
  let result
  try {
    const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' })
    context.setDefaultTimeout(15000)
    const opened = Promise.withResolvers()
    let pairing
    result = pair(
      site,
      async url => opened.resolve(url),
      code => {
        pairing = code
      },
      AbortSignal.any([stop.signal, AbortSignal.timeout(60000)])
    ).then(
      () => 'granted',
      e => e.code
    )
    const address = await Promise.race([opened.promise, result.then(() => null)])
    assert.ok(address)
    const consent = new URL(address)
    assert.equal(consent.origin, site)
    const callback = consent.searchParams.get('redirect_uri')
    assert.match(callback, /^http:\/\/127\.0\.0\.1:\d{4,5}\/ag\/callback$/)
    let returned = false
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin === site) return route.continue()
      if (
        url.origin + url.pathname === callback &&
        url.searchParams.get('error') === 'access_denied' &&
        !url.searchParams.has('code')
      ) {
        returned = true
        return route.continue()
      }
      return route.abort()
    })
    const login = async (tab, email) => {
      await tab.goto(address, { waitUntil: 'domcontentloaded' })
      await tab.locator('#email').waitFor()
      const loginPage = new URL(tab.url())
      assert.equal(loginPage.origin, site)
      assert.equal(loginPage.pathname, '/login')
      await tab.locator('#email').fill(email)
      await tab.locator('#password').fill(password)
      await tab.locator('button[type=submit]').click()
      await tab.getByTestId('pairing').waitFor()
      assert.ok((await tab.getByTestId('pairing').textContent()) === pairing)
      await tab.getByText(email, { exact: true }).first().waitFor()
      await tab.locator('[data-testid="allow-device"]:enabled').waitFor()
    }
    const first = await context.newPage()
    await login(first, userMail)
    const second = await context.newPage()
    await second.goto(site + '/login', { waitUntil: 'domcontentloaded' })
    // Reset only this disposable lab's saved sign-in and sign back in through
    // the form. The visible account in the first tab is still the original.
    await second.evaluate(() => localStorage.clear())
    await login(second, 'other@example.test')
    await first.bringToFront()
    await first.getByText(userMail, { exact: true }).first().waitFor()
    const response = first.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/desktop/authorize')
    await first.getByTestId('allow-device').click()
    const conflict = await response
    assert.equal(conflict.status(), 409)
    const json = await conflict.json()
    assert.equal(json.reason, 'DESKTOP_ACCOUNT_CHANGED')
    assert.ok(!json.data?.code)
    await first
      .locator('main [role="alert"]')
      .filter({ hasText: /登录账户已变更|account has changed/ })
      .waitFor()
    assert.ok(await first.getByTestId('allow-device').isDisabled())
    await first.getByRole('button', { name: /^(取消|Cancel)$/ }).click()
    assert.equal(await result, 'denied')
    assert.equal(returned, true)
    if (evidence) {
      await mkdir(evidence, { recursive: true })
      await writeFile(
        join(evidence, 'consent.json'),
        JSON.stringify(
          {
            sameGroup: true,
            tabs: 2,
            conflict: conflict.status(),
            codeIssued: false,
            confirmationDisabled: true,
            desktopReceivedCancellation: returned
          },
          null,
          2
        ) + '\n'
      )
    }
    console.log('Browser account switch blocked. Desktop received cancellation without a grant.')
  } finally {
    stop.abort()
    await result
    await browser.close()
  }
}
