import { output as reviewRoot } from '../../scripts/runtime.mjs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import playwright from './owned-playwright.cjs'
import { running } from './owned-process.mjs'
import { closeReview, finishReview, requestPageClose, reviewEndpoint, reviewPage } from './review-owner.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { requireOwnedReview, requireWindowsLab } from './windows.mjs'
import { runInteractive } from './interactive.mjs'
import { launchOffline } from './offline.mjs'

export { requireOwnedReview }

// This launch exercises the actual app-to-browser handoff, with the sealed
// offline browser in place of the system browser. The inspector is attached
// only to an isolated, freshly created test profile on loopback.
export default async function run(context, check) {
  const start = check?.runInteractive ?? runInteractive
  // Reject old hosts independently of the stricter isolation requirement.
  if (start.offlineBrowser !== true) throw Error('Rebuild the review host (scripts/review.mjs)')
  requireWindowsLab('review')
  requireOwnedReview()
  const exe = resolve(reviewRoot, 'Local/app/AG Desktop Review.exe')
  const expected = pathToFileURL(resolve(dirname(exe), 'resources/app.asar/ui/index.html')).href
  let output = ''
  let ready = 0
  let launch,
    shutdownConfirmed = false
  const pending = Promise.withResolvers()
  const options = {
    launch: () => launchOffline({ args: ['--disable-gpu'] }),
    exe,
    args: ['--remote-debugging-port=0', '--disable-gpu'],
    diagnostics(child) {
      launch = child
      child.stderr.on('data', bytes => {
        if (output.length <= 65536) output += bytes
      })
    },
    ready() {
      ready++
    },
    onConsent(page) {
      check?.observeConsent?.()
      pending.resolve(page)
    },
    async scenario(child) {
      assert.ok(child === launch && !shutdownConfirmed, 'Unexpected review child')
      for (let i = 0; i < 150 && (!ready || !/DevTools listening on [^\r\n]+\r?\n/.test(output)); i++) {
        assert.ok(running(child) && child.connected, 'Review exited before ready')
        await delay(150)
      }
      assert.ok(
        ready === 1 && output.length <= 65536 && running(child) && child.connected,
        'IPC ready signal'
      )
      const endpoint = reviewEndpoint(output)
      let scenarioError
      const site = await playwright.chromium.connectOverCDP(endpoint, { timeout: 12000 })
      try {
        assert.ok(running(child) && child.connected, 'Review ended during attachment')
        const page = reviewPage(site, expected)
        page.setDefaultTimeout(14000)
        async function expectShutdown(request, ms) {
          assert.ok(
            ready === 1 && output.length <= 65536 && reviewEndpoint(output) === endpoint,
            'Review endpoint changed'
          )
          await closeReview({ child, page, site, expected, request, ms, reopen: check?.reopen === true })
          shutdownConfirmed = true
        }
        if (!check?.restored) {
          await page.getByRole('button', { name: '用 AG 账户登录' }).click()
          await page.locator('.pairing').waitFor()
          const web = await Promise.race([pending.promise, delay(38000, null, { ref: false })])
          assert.ok(web, 'No device approval screen')
          assert.ok(
            (await web.getByTestId('pairing').textContent()) ===
              (await page.locator('.pairing').textContent()).trim()
          )
          if (check) {
            const group = web.locator('#desktop-group')
            await group.waitFor()
            if (!(await group.innerText()).includes(context.group.name)) {
              await group.click()
              await web.getByRole('option').filter({ hasText: context.group.name }).click()
            }
            await web.locator('[data-testid="allow-device"]:enabled').waitFor()
            assert.ok((await group.innerText()).includes(context.group.name))
            assert.equal((await context.call('/keys', undefined, context.userToken)).items.length, 0)
          }
          if (check?.consent) await check.consent(web)
          await web.getByTestId('allow-device').click()
        }
        await page.locator('.shell').waitFor()
        const { account, usage, models } = await page.evaluate(() => window.ag.send({ type: 'state' }))
        assert.equal(account.groupId, context.group.id)
        if (!check?.restored) assert.equal(usage.remaining, 10)
        assert.deepEqual(
          models.map(m => m.id),
          check?.models ?? [context.alias]
        )
        console.log(
          check?.restored
            ? 'Reopened with trusted device'
            : 'Launcher IPC, automatic offline-browser fixture login and explicit approval verified'
        )
        if (check) {
          assert.equal(account.platform, context.group.platform)
          await check.exercise({ page, child, account, usage })
          if (check.reopen) {
            await page.getByRole('button', { name: '设置', exact: true }).click()
            await expectShutdown(
              () => page.getByRole('button', { name: '重开本机审阅' }).click({ timeout: 8000 }),
              10000
            )
            return
          }
        }
        await page.getByRole('button', { name: '设置', exact: true }).click()
        await page.getByRole('button', { name: '退出并撤销本机授权' }).click()
        await page.getByRole('button', { name: '确认退出' }).click()
        await page.getByRole('button', { name: '用 AG 账户登录' }).waitFor()
        const s = await page.evaluate(() => window.ag.send({ type: 'state' }))
        assert.ok(!s.account && !s.offlineRevoke)
        if (check) assert.equal((await context.call('/keys', undefined, context.userToken)).items.length, 0)
        // The endpoint came from this child's own stderr. Never rediscover a
        // window by PID to send a native close command.
        await expectShutdown(() => requestPageClose(page), 8000)
      } catch (error) {
        scenarioError = error
        throw error
      } finally {
        // The launcher owns IPC disconnect. Only release this CDP connection
        // after the command's independent verdict has settled.
        try {
          await finishReview([() => site.close()])
        } catch (error) {
          if (scenarioError) throw new AggregateError([scenarioError, error], 'Review and CDP cleanup failed')
          throw error
        }
      }
    }
  }
  const reopen = await start(context, options)
  assert.ok(shutdownConfirmed, 'Review did not confirm shutdown')
  assert.equal(reopen, check?.reopen === true, 'Unexpected review result')
  return reopen
}
