import { launchOffline } from './offline.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'

// Exercise a real human session on the disposable service. Keep the browser
// confined to this one origin, including authentication and screenshots.
export async function editDevices({ site, userMail, adminMail, adminPass, group, user }, id, key) {
  assert.match(site, /^http:\/\/127\.0\.0\.1:\d{4,5}$/)
  assert.equal(adminMail, 'operator@example.test')
  assert.equal(userMail, 'reviewer@example.test')
  const browser = await launchOffline()
  const dir = join(import.meta.dirname, '../../.tmp-native')
  await mkdir(dir, { recursive: true })
  let phase = 'initial'
  try {
    const context = await browser.newContext({
      viewport: { width: 1420, height: 900 },
      locale: 'zh-CN',
      serviceWorkers: 'block'
    })
    context.setDefaultTimeout(12000)
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === site ? route.continue() : route.abort()
    )
    const tab = await context.newPage()
    let rawKeys = false
    let initialSelfLookups = 0
    let deviceEdits = 0
    const endpoint = '/api/v1/admin/users/' + user.id + '/desktop-devices'
    tab.on('request', r => {
      const path = new URL(r.url()).pathname
      if (/\/api\/v1\/(admin\/users\/\d+\/)?(?:api-)?keys(?:\/|$)/.test(path)) {
        // Site navigation may load the operator's own key list before any
        // dialog opens. Never permit the target user's raw key endpoint.
        if (path === '/api/v1/keys' && r.method() === 'GET' && ['login', 'users'].includes(phase))
          initialSelfLookups++
        else rawKeys = true
      }
      if (path === endpoint && r.method() === 'PUT') deviceEdits++
    })
    phase = 'login'
    await tab.goto(site + '/login?redirect=%2Fadmin%2Fusers', { waitUntil: 'domcontentloaded' })
    await tab.locator('#email').fill(adminMail)
    await tab.locator('#password').fill(adminPass)
    await tab.locator('button[type=submit]').click()
    await tab.waitForURL(site + '/admin/**')
    phase = 'users'
    assert.equal(new URL(tab.url()).pathname, '/admin/users')
    await tab
      .getByText(/登录成功|Welcome back/)
      .first()
      .waitFor({ state: 'hidden' })
    const row = tab.locator('[data-testid="row-actions"][aria-label*="' + userMail + '"]:visible')
    await row.locator('.action-menu-trigger').click()
    phase = 'dialog'
    await tab.getByTestId('open-desktop-policy').click()
    const panel = tab.getByTestId('desktop-policy')
    const modal = tab.getByRole('dialog').filter({ has: panel })
    await tab.getByTestId('managed').waitFor()
    assert.ok((await panel.textContent()).includes(id))
    assert.ok((await panel.textContent()).includes('审阅台 A'))
    assert.ok(!(await tab.getByTestId('managed').isChecked()))
    await tab.getByTestId('managed').check()
    const input = panel.locator('[data-group="' + group.id + '"]')
    await input.selectOption(String(key))
    phase = 'review'
    await tab.getByTestId('review').click()
    await tab.getByTestId('confirm').waitFor()
    assert.equal(deviceEdits, 0)
    for (const [suffix, width, height] of [
      ['admin', 1420, 900],
      ['admin-mobile', 390, 760]
    ]) {
      await tab.setViewportSize({ width, height })
      await tab.evaluate(() => document.fonts.ready)
      await tab.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      const check = await modal.evaluate(el =>
        [el, ...el.querySelectorAll('.device-policy,.pair,.modal-content,.modal-body,.modal-footer')].every(
          e => e.scrollWidth <= e.clientWidth + 1
        )
      )
      assert.ok(check, 'No horizontal overflow')
      await modal
        .locator('.modal-content')
        .screenshot({ path: join(dir, 'device-' + suffix + '.png'), animations: 'disabled' })
    }
    await tab.setViewportSize({ width: 1420, height: 900 })
    phase = 'confirm'
    const response = tab.waitForResponse(
      r => r.request().method() === 'PUT' && new URL(r.url()).pathname === endpoint
    )
    await tab.getByTestId('confirm').click()
    assert.equal((await response).status(), 200)
    await panel.locator('[role="status"]').waitFor()
    assert.ok(await tab.getByTestId('managed').isChecked())
    assert.equal(await input.inputValue(), String(key))
    assert.equal(rawKeys, false)
    assert.equal(deviceEdits, 1)
    return {
      desktopWidth: 1420,
      phoneWidth: 390,
      reviewRequired: true,
      oneVersionedUpdate: true,
      noUserKeyFetch: true,
      initialSelfLookups,
      noKeyFetchByDialog: true
    }
  } catch (error) {
    console.error(
      'Device policy UI',
      phase,
      error.name,
      browser
        .contexts()
        .flatMap(c => c.pages())
        .map(p => new URL(p.url()).pathname.replace(/[a-z0-9_-]{16,}/gi, '[path]'))
    )
    throw error
  } finally {
    await browser.close()
  }
}
