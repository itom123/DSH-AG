// Verify the public server's normal (unmanaged) configuration against the
// original production ASAR, native settings and DSH model selection. This
// lab only accepts the loopback service built from the reviewed release.
import assert from 'node:assert/strict'
import { readFile, writeFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import playwright from './owned-playwright.cjs'
import { launchOffline } from './offline.mjs'
import { output, packageInfo } from '../../scripts/runtime.mjs'
import { hash } from '../../scripts/sources.mjs'
import { oldBuilds } from '../../scripts/upgrade-baselines.mjs'
import { desktopFixture, until } from './desktop-fixture.mjs'
import { withStack } from './stack.mjs'

const mac = process.platform === 'darwin'
const lab = resolve(import.meta.dirname, '../../../.tmp-ag-lab')
const evidenceRoot = resolve(
  output,
  '../AG-Desktop-site-check/group-language/desktop-' + packageInfo.version.replaceAll('.', ''),
  ...(mac ? ['mac'] : [])
)
const bundle = mac ? 'macOS/AG Desktop.app/Contents/Resources' : 'Windows/AG Desktop/resources'
const resources = join(output, bundle)
const from = Object.keys(oldBuilds).filter(v =>
  process.argv.includes('--upgrade-from-' + v.replaceAll('.', ''))
)
const upgrading = from[0]
assert.equal(process.argv.filter(arg => arg.startsWith('--upgrade-from-')).length, from.length)
assert.ok(from.length <= 1 && upgrading !== packageInfo.version)
const historyCheck = process.argv.includes('--read-native-history')
const englishRun = process.argv.includes('--english')
const evidence = englishRun
  ? join(evidenceRoot, 'english')
  : historyCheck
    ? join(evidenceRoot, 'history-written')
    : upgrading
      ? join(evidenceRoot, 'upgrade-' + upgrading.replaceAll('.', ''))
      : evidenceRoot
const previousResources = upgrading ? resolve(output, '../AG-Desktop-' + upgrading, bundle) : undefined
const server = join(lab, mac ? 'co06/ag-server' : 'co06/ag-server.exe')
const read = async path => JSON.parse(await readFile(path, 'utf8'))
const afterExpiry = process.argv.includes('--after-expiry')
const gateway = process.argv.includes('--through-gateway')
assert.ok(!gateway || !afterExpiry)
if (historyCheck) assert.ok(gateway && !upgrading)
if (englishRun) assert.ok(gateway && !upgrading && !historyCheck)
if (upgrading)
  assert.ok(
    gateway &&
      ['darwin', 'win32'].includes(process.platform) &&
      /^0\.(?:7\.[01]|8\.0)$/.test(packageInfo.version)
  )
const account = gateway ? 'workflow@example.test' : 'catalog@example.test'
const launchButton = '用 AG 账户登录'
const main = '.ag-settings .ag-selector'
const local = '.ag-group-popover .ag-selector'
let phase = 'prerequisites'
const step = name => {
  phase = name
  console.log('Checking', name)
}

async function consent({ site, password }, fixture, groups, only) {
  const locale = englishRun || only === 'openai' ? 'en-US' : 'zh-CN'
  const browser = mac
    ? await playwright.chromium.launch({
        executablePath: process.env.AG_HEADLESS_SHELL,
        headless: true,
        args: [
          '--disable-sync',
          '--no-first-run',
          '--disable-background-networking',
          '--use-mock-keychain',
          '--mute-audio'
        ]
      })
    : await launchOffline()
  try {
    const { app, tab } = fixture
    const code = locale === 'en-US' ? 'en' : 'zh'
    const precedingLanguageSelector = upgrading === '0.6.1'
    if (precedingLanguageSelector) {
      assert.equal(code, 'zh')
      assert.equal(await tab.evaluate(() => typeof window.ag.language), 'undefined')
    } else if ((await tab.evaluate(() => window.ag.language())) !== code)
      await tab.locator('.ag-language').click()
    await tab
      .getByRole('button', { name: code === 'en' ? 'Sign in with AG' : launchButton, exact: true })
      .click()
    if (!precedingLanguageSelector) assert.equal(await tab.evaluate(() => window.ag.language()), code)
    const q = await until('pair', () =>
      app.evaluate(({ app }) => {
        const q = app.authorization
        delete app.authorization
        return q
      })
    )
    assert.ok(q.wallets === '1' && q.client_id === 'ag-desktop' && q.code_challenge_method === 'S256')
    assert.match(q.redirect_uri, /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/ag\/callback$/)
    // The site starts in zh unless a language preference is saved.
    const web = await browser.newContext({
      locale,
      serviceWorkers: 'block',
      storageState: {
        cookies: [],
        origins:
          locale === 'en-US'
            ? [{ origin: site, localStorage: [{ name: 'sub2api_locale', value: 'en' }] }]
            : []
      }
    })
    web.setDefaultTimeout(15000)
    let callbacks = 0,
      attempts = 0
    await web.route('**/*', route => {
      const u = new URL(route.request().url())
      if (u.origin === site) {
        if (u.pathname === '/api/v1/desktop/authorize' && route.request().method() === 'POST') attempts++
        return route.continue()
      }
      if (
        route.request().method() === 'GET' &&
        u.origin + u.pathname === q.redirect_uri &&
        u.searchParams.get('state') === q.state &&
        /^[\w-]{43}$/.test(u.searchParams.get('code') || '') &&
        !callbacks
      ) {
        callbacks++
        return route.continue()
      }
      return route.abort()
    })
    const page = await web.newPage()
    await page.goto(site + '/oauth/desktop/authorize?' + new URLSearchParams(q), {
      waitUntil: 'domcontentloaded'
    })
    await page.locator('#email').fill(account)
    await page.locator('#password').fill(password)
    await page.locator('button[type=submit]').click()
    await page.getByTestId('pairing').waitFor()
    assert.ok(
      (await page.getByTestId('pairing').textContent()) === (await tab.locator('.pairing').innerText()).trim()
    )
    const group = page.locator('#desktop-group')
    const others = page.getByTestId('desktop-wallets')
    const checked = others.locator('input:checked')
    const allow = page.locator('[data-testid="allow-device"]:enabled')
    await allow.waitFor()
    const checkedCatalogs = []
    for (const p of only ? [only] : ['anthropic', 'openai', 'composite']) {
      const name = groups[p].name
      if (!(await group.innerText()).includes(name)) {
        await group.click()
        await page.getByRole('option').filter({ hasText: name }).click()
      }
      await allow.waitFor()
      assert.ok((await group.innerText()).includes(name))
      checkedCatalogs.push(p)
    }
    assert.equal(await checked.count(), 2)
    await others.getByRole('button').click()
    assert.equal(await checked.count(), 0)
    if (!only) {
      await others.getByRole('button').click()
      assert.equal(await checked.count(), 2)
      assert.match(await allow.innerText(), /3/)
    }
    const terms = await page.locator('main').innerText()
    assert.ok(
      !/钱包|wallet/i.test(terms) &&
        /账户余额|account balance/i.test(terms) &&
        /订阅额度|subscription/i.test(terms)
    )
    assert.match(terms, locale === 'en-US' ? /Starting group/ : /初始分组/)
    await page
      .getByText(/登录成功|Welcome back/i)
      .first()
      .waitFor({ state: 'hidden', timeout: 9000 })
    const widths = []
    for (const width of [390, 1240]) {
      await page.setViewportSize({ width, height: 875 })
      await page.evaluate(() => document.fonts.ready.then(() => true))
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll('main button')].every(
              el => el.getBoundingClientRect().right <= innerWidth + 1
            )
        )
      )
      if (!afterExpiry && (!gateway || englishRun))
        await page.screenshot({
          path: join(evidence, (only ? 'site-' + only + '-' : 'site-') + width + '.png'),
          fullPage: true,
          mask: [page.locator('main dd')],
          maskColor: '#333'
        })
      widths.push(width)
    }
    await allow.click()
    if (only) await until('new grant', () => callbacks === 1 && attempts === 1)
    else
      await tab
        .getByRole('button', { name: code === 'en' ? 'Choose local folder' : '选择本地文件夹', exact: true })
        .waitFor()
    assert.ok(callbacks === 1 && attempts === 1)
    return {
      locale,
      checkedCatalogs,
      widths,
      pairingMatched: true,
      callbacks,
      attempts,
      groupTerminology: true
    }
  } finally {
    await browser.close()
  }
}

async function program(ctx, data) {
  const { site, call, password } = ctx
  assert.match(site, /^http:\/\/127\.0\.0\.1:\d{4,5}$/)
  step('unmanaged site')
  const caps = await call('/desktop/capabilities')
  assert.ok(caps.version === 1 && caps.pkce === 'S256' && caps.wallets === true && !caps.device_keys)
  const token = (await call('/auth/login', { email: account, password })).access_token
  ctx.secrets.push(token)
  const keys = async () => (await call('/keys', undefined, token)).items.map(x => x.id).sort((a, b) => a - b)
  const list = await call('/groups/available', undefined, token)
  const groups = Object.fromEntries(list.map(g => [g.platform, g]))
  assert.deepEqual(Object.keys(groups).sort(), ['anthropic', 'composite', 'openai'])
  assert.ok(list.every(g => g.is_exclusive) && !(await keys()).length)
  const f = await desktopFixture(ctx, { resources, evidence, previousResources, englishRun })
  let english = englishRun
  const { product, btn } = f
  const snap = afterExpiry || (gateway && !englishRun) ? async () => {} : f.snap
  const snapshot = () =>
    product(async () => {
      const { result: p } = await window.__AG_PRODUCT__.profile()
      return {
        defaultGroup: p.defaultGroup,
        linked: p.groups.filter(x => x.linked).length,
        groups: p.groups.length,
        catalogs: Object.fromEntries(
          Object.entries(p.catalogs).map(([k, ms]) => [k, ms.map(m => m.id).sort()])
        ),
        costs: Object.values(p.usage).map(u => [u.requests, u.cost, u.remaining]),
        balanceLabels: document.querySelectorAll('.ag-account bdi').length,
        noWallet: !/钱包|wallet/i.test(document.body.innerText)
      }
    })
  const workspace = async () => {
    await until(
      'workspace',
      () =>
        product(
          () =>
            !!document.querySelector('.ag-account') &&
            !!document.querySelector('[aria-label="本次会话分组"],[aria-label="Session group"]') &&
            !!document.querySelector('[data-composer-input]')
        ),
      68000
    )
    await wait(500)
  }
  const open = async mode => {
    const selector =
      mode === local
        ? english
          ? '[aria-label="Session group"]'
          : '[aria-label="本次会话分组"]'
        : '.ag-account'
    await product(s => document.querySelector(s).click(), selector)
    await until('group selector', () => product(s => !!document.querySelector(s + ' select:enabled'), mode))
  }
  const dismiss = async () => {
    await f.app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' })
    })
    await until('close settings', () => product(() => !document.querySelector('.ag-settings')))
  }
  const select = async (mode, p, refresh = true) => {
    const id = groups[p].id
    await product(
      ({ s, id }) => {
        const el = document.querySelector(s + ' select')
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, String(id))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      },
      { s: mode, id }
    )
    await until('choice', () =>
      product(({ s, id }) => Number(document.querySelector(s + ' select')?.value) === id, { s: mode, id })
    )
    if (refresh) await product(s => document.querySelector(s + ' .ag-controls button').click(), mode)
    await until('model list', () =>
      product(
        s =>
          !!document.querySelector(s + ' .ag-primary:enabled') &&
          (!document.querySelector(s + ' [role="status"]') ||
            !/正在同步|Syncing/.test(document.querySelector(s + ' [role="status"]').textContent)),
        mode
      )
    )
    const info = await snapshot()
    const models = info.catalogs[id]
    assert.ok(info.noWallet && info.groups === 3 && models?.length)
    if (!gateway || ctx.peers.requests.length === 0)
      assert.ok(info.costs.every(([n, c]) => n === 0 && c === 0))
    return { info, models }
  }
  const sessionName = () =>
    product(
      () =>
        document.querySelector('[aria-label="本次会话分组"] .ag-cut,[aria-label="Session group"] .ag-cut')
          ?.textContent
    )
  const change = async p => {
    await product(s => document.querySelector(s + ' .ag-primary').click(), local)
    await until(
      'applied',
      async () =>
        (await sessionName()) === groups[p].name &&
        (await product(() => !document.querySelector('.ag-group-popover')))
    )
  }
  const logout = async () => {
    await btn(english ? 'Sign out of AG' : '退出 AG')
    await btn(english ? 'Sign out and revoke' : '确认退出并撤销')
    await f.tab
      .getByRole('button', { name: english ? 'Sign in with AG' : launchButton, exact: true })
      .waitFor()
    await until('revoked', () => f.app.evaluate(({ app }) => app.deviceChecks.revoked === 1))
  }
  const { anthropic, composite } = groups
  try {
    await f.launch()
    step('web PKCE and three group choices')
    data.consent = await consent(ctx, f, groups)
    data.keyCounts = [(await keys()).length]
    assert.equal(data.keyCounts[0], 1)
    await f.tab
      .getByRole('button', { name: english ? 'Choose local folder' : '选择本地文件夹', exact: true })
      .click()
    step('composite launch')
    await workspace()
    const first = await snapshot()
    assert.equal(first.linked, 1)
    assert.equal(first.defaultGroup, composite.id)
    const all = first.catalogs[composite.id]
    assert.ok(all.some(m => m.startsWith('gpt-')) && all.some(m => m.startsWith('claude-')))
    await open(main)
    await btn(english ? 'Devices and keys' : '设备与密钥')
    const device = await until('device', () =>
      product(() => {
        const p = document.querySelector('.ag-device')
        const id = p?.querySelector('input[readonly]')?.value
        return (
          id && {
            local: /仅本机|Local only/.test(p.innerText),
            count: p.querySelectorAll('.ag-dev-keys input').length,
            valid: /^[a-f0-9]{32}$/.test(id)
          }
        )
      })
    )
    assert.ok(device.local && device.valid && device.count === 3)
    await btn(english ? 'Account and usage' : '账户与用量')
    await until('selector', () => product(() => !!document.querySelector('.ag-settings .ag-selector select')))
    step('first bind and account default')
    const { info: second, models: claude } = await select(main, 'anthropic')
    assert.ok(claude.every(m => m.startsWith('claude-')) && second.linked === 2)
    data.keyCounts.push((await keys()).length)
    await btn(english ? 'Set as default' : '设为默认')
    await until('preference saved', async () => (await snapshot()).defaultGroup === anthropic.id)
    await snap('account-claude', true)
    await dismiss()
    step('native conversation override')
    await open(local)
    const { info: third, models: gpt } = await select(local, 'openai')
    assert.ok(gpt.every(m => m.startsWith('gpt-')) && third.linked === 3)
    assert.deepEqual([...gpt, ...claude].sort(), all)
    assert.equal(third.balanceLabels, 1)
    assert.ok(
      third.costs.length === 3 && new Set(third.costs.map(c => c[2])).size === 1 && third.costs[0][2] > 0
    )
    const ids = await keys()
    data.keyCounts.push(ids.length)
    assert.deepEqual(data.keyCounts, [1, 2, 3])
    await snap('session-gpt', true)
    await change('openai')
    await wait(300)
    assert.equal((await snapshot()).defaultGroup, anthropic.id)
    await snap('conversation-gpt', true)
    await open(local)
    await select(local, 'composite', false)
    await change('composite')
    assert.equal((await snapshot()).defaultGroup, anthropic.id)
    assert.deepEqual(await keys(), ids)
    data.groups = {
      default: 'anthropic',
      session: ['openai', 'composite'],
      independent: true,
      oneBalance: true,
      onlyLocalDeviceSettings: true
    }
    data.models = { anthropic: claude.length, openai: gpt.length, composite: all.length, union: true }
    const initial = await f.app.evaluate(({ app }) => app.deviceChecks)
    assert.ok(initial.paired === 1 && initial.bindings === 2 && initial.blocked === 0)
    assert.ok(initial.lifetime > 0 && initial.lifetime <= 600 && Number.isSafeInteger(initial.exchangeAt))
    if (gateway) {
      const { exercise } = await import('./gateway-task.mjs')
      // Installers preserve the profile. Switch ASAR + runtime pairs only after
      // the first instance has closed, in the same disposable profile.
      const upgrade = async () => {
        step('upgrade a real ' + upgrading + ' chat to ' + packageInfo.version)
        assert.equal(await sessionName(), groups.openai.name)
        const calls = ctx.peers.requests.length
        await f.close()
        await f.launch()
        assert.equal(await f.tab.evaluate(() => window.ag.language()), 'zh')
        await workspace()
        const info = await snapshot()
        const logs = await f.app.evaluate(({ app }) => app.deviceChecks)
        console.log('Upgrade checks', logs.paired, logs.bindings, logs.refreshes, logs.blocked, info.linked)
        assert.ok(
          !logs.blocked &&
            !logs.paired &&
            !logs.bindings &&
            !logs.refreshes &&
            info.linked === 3 &&
            info.defaultGroup === anthropic.id
        )
        assert.deepEqual(await keys(), ids)
        await wait(900)
        await f.snap('updated', true)
        // Harness starts a blank session on cold launch. Open the old title
        // exactly as a returning user would, without synthesizing a session ID.
        await until('find saved title', () =>
          product(() => {
            if (document.body.innerText.includes('ReadOkay43')) return true
            const title = [...document.querySelectorAll('span,div,button,a')].find(
              el => el.childElementCount === 0 && el.textContent?.trim() === 'AG counts' && el.offsetWidth > 0
            )
            if (!title) return false
            title.click()
            return true
          })
        )
        await until('restored prior chat', () =>
          product(
            () => document.body.innerText.includes('ReadOkay43') && !!document.querySelector('.ag-effort')
          )
        )
        assert.equal(await sessionName(), groups.openai.name)
        assert.equal(ctx.peers.requests.length, calls)
        await open(main)
        for (const p of ['composite', 'anthropic', 'openai']) {
          const { models } = await select(main, p)
          assert.deepEqual(models, third.catalogs[groups[p].id])
        }
        await dismiss()
        assert.deepEqual(await keys(), ids)
        data.upgrade = {
          ...data.upgrade,
          pairings: logs.paired,
          newRecords: logs.bindings,
          refreshes: logs.refreshes,
          links: info.linked,
          retainedGroup: true,
          priorMessage: true,
          extraModelCalls: ctx.peers.requests.length - calls
        }
        assert.equal(data.upgrade.extraModelCalls, 0)
        await f.snap('updated-chat', true)
      }
      data.protocol = await exercise({
        ctx,
        f,
        groups,
        select,
        open,
        change,
        local,
        main,
        snapshot,
        step,
        token,
        dismiss,
        english,
        upgrade: upgrading ? upgrade : undefined
      })
      if (historyCheck) {
        const { written } = await import('./history-written.mjs')
        data.history = await written(ctx, f, step, token)
      }
      assert.deepEqual(await keys(), ids)
      await open(main)
      await logout()
      const result = await f.app.evaluate(async ({ app }) => {
        await app.probeAfterLogout()
        return app.deviceChecks
      })
      assert.deepEqual(result.rejectedAfterLogout, [401, 401, 401])
      assert.equal(result.blocked, 0)
      await until('revoke every scripted key', async () => !(await keys()).length)
      data.keyCounts.push((await keys()).length)
      data.logout = { revoked: result.revoked, refused: result.rejectedAfterLogout }
      return
    }
    await f.close()
    if (afterExpiry) {
      step('wait for real AG access expiry with app closed')
      await wait(Math.max(0, initial.exchangeAt + initial.lifetime * 1000 + 2000 - Date.now()))
    }
    step('reopen original profile')
    data.elapsedSeconds = Math.floor((Date.now() - initial.exchangeAt) / 1000)
    data.accessSeconds = initial.lifetime
    assert.equal(data.elapsedSeconds >= initial.lifetime, afterExpiry)
    await f.launch()
    await workspace()
    assert.deepEqual(await keys(), ids)
    const restored = await snapshot()
    assert.ok(restored.defaultGroup === anthropic.id && restored.linked === 3)
    data.keyCounts.push(ids.length)
    await open(main)
    for (const p of ['composite', 'anthropic', 'openai']) {
      const { models } = await select(main, p)
      assert.deepEqual(models, third.catalogs[groups[p].id])
    }
    const counts = await f.app.evaluate(({ app }) => app.deviceChecks)
    console.log('Restart checks', counts.paired, counts.bindings, counts.refreshes, counts.blocked)
    assert.ok(!counts.blocked && counts.paired === 0 && counts.bindings === 0)
    assert.equal(counts.refreshes, afterExpiry ? 1 : 0)
    assert.deepEqual(await keys(), ids)
    data.restore = {
      refreshes: counts.refreshes,
      pairings: counts.paired,
      newRecords: counts.bindings,
      existingRecordsPreserved: true
    }
    await snap('restored-groups', true)
    step('revoke and verify three authorizations')
    await logout()
    const status = await f.app.evaluate(({ app }) => app.probeAfterLogout())
    assert.deepEqual(status, [401, 401, 401])
    await until('key retirement', async () => !(await keys()).length)
    data.keyCounts.push((await keys()).length)
    await f.close()
    await f.launch()
    await f.tab.getByRole('button', { name: launchButton, exact: true }).waitFor()
    assert.ok(
      await f.app.evaluate(
        ({ app }) => !app.deviceChecks.paired && !app.deviceChecks.refreshes && !app.deviceChecks.blocked
      )
    )
    data.logout = { revoked: 1, previousAccess: status, noAutoPairing: true, loginVisible: true }
    if (afterExpiry) return
    // Reuse both the encrypted preferences and the native DSH store.
    // A narrower grant must not re-expose a previous default or any other route.
    data.narrower = []
    for (const provider of ['openai', 'anthropic']) {
      step('new consent for ' + provider + ' only')
      const current = groups[provider]
      const receipt = await consent(ctx, f, groups, provider)
      english = receipt.locale === 'en-US'
      const pick = f.tab.getByRole('button', {
        name: english ? 'Choose local folder' : '选择本地文件夹',
        exact: true
      })
      await until(
        'workspace or picker',
        async () =>
          (await pick.isVisible()) || (await product(() => !!document.querySelector('.ag-account'))),
        46000
      )
      if (await pick.isVisible()) await pick.click()
      await workspace()
      const single = await snapshot()
      const issued = await keys()
      assert.ok(issued.length === 1 && !ids.includes(issued[0]))
      assert.ok(single.groups === 1 && single.linked === 1 && single.defaultGroup === current.id)
      assert.deepEqual(Object.keys(single.catalogs), [String(current.id)])
      assert.deepEqual(single.catalogs[current.id], third.catalogs[current.id])
      await until('blank session under new grant', async () => (await sessionName()) === current.name)
      await snap('check-' + provider, true)
      await open(local)
      const shown = await product(s => {
        const list = Array.from(document.querySelectorAll(s + ' select'))
        return list.map(el => ({ count: el.options.length, value: el.value }))
      }, local)
      assert.deepEqual(shown[0], { count: 1, value: String(current.id) })
      assert.ok(
        shown[1].count === single.catalogs[current.id].length &&
          single.catalogs[current.id].includes(shown[1].value)
      )
      assert.ok(
        await product(
          () =>
            !!document.querySelector('.ag-group-popover .ag-primary:enabled') &&
            !document.querySelector('.ag-group-popover [role=note]')
        )
      )
      await snap('only-' + provider, true)
      await change(provider)
      await open(main)
      await logout()
      const revoked = await f.app.evaluate(({ app }) => app.probeAfterLogout())
      assert.deepEqual(revoked, [401])
      await until('single group revoked', async () => !(await keys()).length)
      data.narrower.push({
        provider,
        consent: receipt,
        groups: shown[0].count,
        models: shown[1].count,
        revoked
      })
      await f.close()
      if (provider === 'openai') await f.launch()
    }
  } finally {
    await f.close()
  }
}

async function run() {
  const source = await read(join(evidenceRoot, 'source-check.json'))
  const asar = join(resources, 'app.asar')
  const client = join(resources, 'runtime/ag-ui/client.js')
  assert.ok(process.platform === 'win32' || mac)
  if (mac) {
    assert.equal(process.arch, 'arm64')
    assert.ok(process.env.AG_HEADLESS_SHELL?.endsWith('/chrome-headless-shell'))
    assert.equal(await realpath(process.env.AG_HEADLESS_SHELL), process.env.AG_HEADLESS_SHELL)
    assert.ok(process.env.AG_QA_ELECTRON?.endsWith('/AG Capture.app/Contents/MacOS/Electron'))
    assert.equal(await hash(join(lab, 'redis')), source.mockRedisDarwinDigest)
    assert.equal(await hash(join(lab, 'co06/seed-routes')), source.seedDarwinDigest)
  }
  assert.equal(await realpath(resources), resources)
  assert.match(packageInfo.version, /^\d+\.\d+\.\d+$/)
  assert.ok(source.rawAssetsMatched && source.sourceDigestsMatched)
  const serverDigest = mac ? source.serverDarwinDigest : source.serverWindowsDigest
  assert.equal(await hash(server), serverDigest)
  const adapterHashes = async () =>
    Object.fromEntries(
      await Promise.all(
        [
          'host.mjs',
          'ag-ui/orchestra.mjs',
          'presets.mjs',
          'node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml'
        ].map(async entry => [entry, await hash(join(resources, 'runtime', entry))])
      )
    )
  const data = {
    version: packageInfo.version,
    adapterHashes: await adapterHashes(),
    siteCommit: source.commit,
    appArchive: await hash(asar),
    client: await hash(client),
    server: serverDigest,
    assetInventory: source.frontendAssetsDigest,
    environment: 'isolated',
    platform: process.platform,
    modelRequests: 0
  }
  if (upgrading) {
    assert.equal(await realpath(previousResources), previousResources)
    const receipt = resolve(output, '../AG-Desktop-' + upgrading, 'evidence/cross-platform.json')
    assert.equal(await hash(receipt), oldBuilds[upgrading].proof)
    const files = (await read(receipt)).sharedFiles
    assert.equal(files['app.asar'], oldBuilds[upgrading].asar)
    assert.equal(Object.keys(files).length, oldBuilds[upgrading].files)
    for (const [file, digest] of Object.entries(files))
      assert.equal(await hash(join(previousResources, file)), digest)
    data.upgrade = {
      from: upgrading,
      previous: files['app.asar'],
      verifiedSharedFiles: Object.keys(files).length
    }
  }
  step('disposable PostgreSQL and miniredis')
  await withStack(lab, ctx => program(ctx, data), {
    withoutModel: true,
    nativeCatalog: !gateway,
    workflow: gateway,
    scripted: gateway,
    historyCheck,
    releaseGroups: true
  })
  assert.deepEqual(await adapterHashes(), data.adapterHashes)
  assert.equal(await hash(asar), data.appArchive)
  assert.equal(await hash(client), data.client)
  assert.equal(await hash(server), data.server)
  data.finishedAt = new Date().toISOString()
  await writeFile(
    join(evidence, gateway ? 'gateway.json' : afterExpiry ? 'groups-expired.json' : 'groups.json'),
    JSON.stringify(data, null, 2) + '\n'
  )
  console.log(
    gateway
      ? 'Isolated site + gateway, dual protocol, file, ledger and logout passed'
      : 'Isolated PKCE, group directories, one balance, native preferences, restore and logout passed'
  )
}
try {
  await run()
} catch (e) {
  const lines = [
    ...String(e.stack).matchAll(
      /(?:release-groups|stack|desktop-fixture|gateway-task|gateway-diagram|protocol-peers|history-written|history-tree)\.mjs:(\d+)/g
    )
  ].map(m => m[0])
  console.error('Failure', phase, lines.slice(0, 4), e.name, typeof e.actual === 'number' ? e.actual : '')
  process.exitCode = 1
}
