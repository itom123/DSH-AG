// Only for a disposable AG on loopback. Never linked by the customer build.
// scripts/review.mjs copies this file and live.mjs into the review host as they
// are, so neither may import anything else from tests/lab. The browser is
// chosen by the caller and never by default: automated runs pass launch (the
// sealed offline browser; tests/lab/review.mjs passes launchOffline), and only
// a person running the review (live.mjs) passes visible: true, for a visible
// installed Edge window in which they press Allow themselves. Anything else is
// refused before the app starts, so no automated run can fall back to Edge.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const browserTimeout = 30000

export async function runInteractive(context, options = {}) {
  const { site, userMail, password, temp, root } = context
  if (
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(site) ||
    !['reviewer@example.test', 'workflow@example.test'].includes(userMail)
  )
    throw Error('Expected the local fixture')
  if ('headless' in options || (typeof options.launch === 'function') === (options.visible === true))
    throw Error('Pass launch (the offline lab browser) or visible: true (a person at the review)')
  const profile = join(temp, 'windows')
  const exe = options.exe ?? resolve(root, '../app/AG Desktop Review.exe')
  const system = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(systemroot|windir|path|temp|tmp|comspec|pathext|lang|USERPROFILE|APPDATA|LOCALAPPDATA|programfiles|programdata|systemdrive)$/i.test(
        k
      )
    )
  )
  const child = spawn(exe, ['--user-data-dir=' + profile, '--lang=zh-CN', ...(options.args ?? [])], {
    cwd: temp,
    env: { ...system, AG_REVIEW_ORIGIN: site },
    windowsHide: false,
    stdio: ['ignore', 'ignore', options.diagnostics ? 'pipe' : 'ignore', 'ipc']
  })
  options.diagnostics?.(child)
  const exit = once(child, 'exit')
  let browser, scope, opening
  let stopped = false
  let reopen = false
  let callback
  const allow = async route => {
    const url = new URL(route.request().url())
    if (url.origin === site || (callback && url.origin + url.pathname === callback)) await route.continue()
    else await route.abort()
  }
  async function open(address) {
    const url = new URL(address)
    if (
      stopped ||
      url.origin !== site ||
      url.username ||
      url.password ||
      !['/usage', '/oauth/desktop/authorize'].includes(url.pathname)
    )
      return
    if (url.pathname === '/oauth/desktop/authorize') {
      const redirect = url.searchParams.get('redirect_uri')
      if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/ag\/callback$/.test(redirect ?? ''))
        throw Error('Invalid callback')
      callback = redirect
    }
    if (!browser?.isConnected()) {
      browser = options.launch
        ? await options.launch()
        : await chromium.launch({
            channel: 'msedge',
            headless: false,
            timeout: browserTimeout,
            args: [
              '--no-first-run',
              '--no-default-browser-check',
              '--disable-sync',
              '--disable-background-networking'
            ]
          })
      scope = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block', viewport: null })
      await scope.route('**/*', allow)
    }
    if (stopped) return
    const page = await scope.newPage()
    page.setDefaultTimeout(browserTimeout)
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    const email = page.locator('#email')
    const expected = url.pathname === '/usage' ? page.locator('main') : page.getByTestId('pairing')
    await email.or(expected).first().waitFor()
    if (await email.isVisible()) {
      const current = new URL(page.url())
      if (current.origin !== site || current.pathname !== '/login') throw Error('Unexpected test login URL')
      await email.fill(userMail)
      await page.locator('#password').fill(password)
      await page.locator('button[type=submit]').click()
    }
    if (url.pathname === '/usage') {
      await page.locator('main').waitFor()
      options.onUsage?.(page)
      return
    }
    await page.getByTestId('pairing').waitFor()
    await page.bringToFront()
    options.onConsent?.(page)
    // Only the reviewer presses Allow. Stay out of the consent decision.
    const target = callback
    void page
      .waitForURL(u => u.origin + u.pathname === target, { timeout: 185000 })
      .then(async () => {
        await delay(1000)
        await page.close()
      })
      .catch(() => {})
  }
  try {
    child.on('message', msg => {
      if (msg.type === 'ready') {
        console.log('Desktop ready')
        options.ready?.()
      }
      if (msg.type === 'reopen') reopen = true
      if (msg.type === 'open') {
        opening = Promise.resolve(opening)
          .then(() => open(msg.address))
          .catch(() => {
            if (!stopped) console.log('Browser unavailable')
          })
      }
    })
    if (options.scenario) await options.scenario(child)
    const [code] = await exit
    stopped = true
    if (code !== 0) throw Error('Review app stopped unexpectedly')
    return reopen
  } finally {
    stopped = true
    if (child.connected) child.disconnect()
    await browser?.close().catch(() => {})
    if (child.exitCode === null && !child.signalCode) {
      await Promise.race([exit, delay(8500, undefined, { ref: false })])
      if (child.exitCode === null && !child.signalCode) {
        child.kill()
        await exit
      }
    }
    await opening
    await browser?.close().catch(() => {})
  }
}

// Lets callers refuse a review host built before this rule (scripts/review.mjs
// copies this file); such a copy would ignore launch and start Edge.
runInteractive.offlineBrowser = true
