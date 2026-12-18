// Headless review of Plugins → Web search and fetch on the real Host, with the
// staged settings client (scripts/ui-copy.mjs webSettings) served in place of
// the stock module, in English and Chinese, light and dark, at the app's
// minimum width and a wide window. Scenarios: Automatic beside several
// candidates (a linked MCP tool and a third-party plugin); an explicit choice
// saved and then deselected; DeepSeek choices saved before the withdrawal; a
// chosen provider that is no longer loaded. The profile patch is compared byte
// for byte, so nothing may be written before Save. Nothing may leave loopback,
// and a planted DeepSeek key and sign-in must reach neither page nor service.
// The browser is the sealed offline headless shell (offline.mjs).
//   node tests/lab/search-choice.mjs <output-folder>
import { hostScope } from './owned-process-host.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join, resolve, basename, dirname } from 'node:path'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { guardSource } from './loopback-guard.mjs'
import { launchOffline } from './offline.mjs'
import { parse } from 'yaml'
import { webSettings } from '../../scripts/ui-copy.mjs'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(process.argv[2] ?? join(root, '.tmp-native', 'search-choice'))
const sha = data => createHash('sha256').update(data).digest('hex')
const stock = readFileSync(
  join(root, 'node_modules/@deepseek-ai/dsh-client-ui-settings-web-search/lib/client.js'),
  'utf8'
)
// dsh-client-modules strips this trailer before it joins modules into a combo.
const TRAILER = /(?:\r?\n)?\/\/# sourceMappingURL=[^\r\n]*(?:\r?\n)?$/
const stockCode = stock.replace(TRAILER, '')
const staged = webSettings(stock)
const stagedCode = staged.replace(TRAILER, '')
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-search-choice-'))
const folder = join(work, 'Documents E')
const egress = join(work, 'egress.jsonl')
const guard = join(work, 'loopback-only.mjs')
const secret = randomBytes(32).toString('base64url')
const proof = randomBytes(32).toString('base64url')
const planted = {
  storedKey: 'sk-' + randomBytes(16).toString('hex'),
  accountToken: 'dsa_' + randomBytes(24).toString('base64url')
}
const scrub = text => {
  let out = String(text)
  for (const [label, value] of Object.entries({ ...planted, secret, proof }))
    out = out.replaceAll(value, '[' + label + ']')
  return out.replaceAll(work, '[temp]')
}
const carried = text => Object.keys(planted).filter(label => String(text).includes(planted[label]))
await mkdir(folder)
await mkdir(output, { recursive: true })
await writeFile(guard, guardSource({ egress, planted }))

const models = [{ id: 'ag-gpt', images: true, context: 400000, efforts: ['low', 'high'] }]
const profile = theme => ({
  name: 'AG lab',
  theme,
  expires: Date.now() + 86400000,
  groups: [{ groupId: 3, group: 'Studio', platform: 'openai', linked: true, paused: false }],
  catalogs: { 3: models },
  usage: {},
  defaultGroup: 3,
  selected: 3,
  model: 'ag-gpt',
  imageShortcut: true,
  hideSidebarUsage: true,
  routes: {},
  layouts: [],
  preferred: {},
  pins: [],
  replies: [],
  lab: false
})
const credentials = [
  'version: 1',
  'refs:',
  '  DEEPSEEK_API_KEY: ' + planted.storedKey,
  'records:',
  '  deepseek-account-platform/default:',
  '    kind: grant',
  '    payload:',
  '      version: 1',
  '      token: ' + planted.accountToken,
  '      issuer: https://platform.deepseek.com',
  ''
].join('\n')
// Several candidates: a third-party plugin and a linked MCP search tool.
const candidates =
  '- insert:\n    - id: lab-search-plugin\n      name: ' +
  JSON.stringify(pathToFileURL(join(root, 'tests/lab/search-plugin-fixture.mjs')).href) +
  '\n- id: mcp-manager\n  config:\n    servers:\n      fixture:\n        transport: stdio\n        command: ' +
  JSON.stringify(process.execPath) +
  '\n        args: [' +
  JSON.stringify(join(root, 'tests/lab/mcp-search-fixture.mjs')) +
  ']\n        toolLoading: eager\n'
const scenarios = {
  automatic: '',
  choice: '',
  withdrawn:
    '- id: web\n  config:\n    searchProvider: deepseek-official\n    fetchProvider: deepseek-fetch-api\n',
  removed:
    '- id: web\n  config:\n    fetchProvider: http\n    searchProvider: ag-mcp:mcp__gone__gone_web_search\n'
}
const views = [
  { name: 'narrow-light', width: 670, height: 760, theme: 'light' },
  { name: 'narrow-dark', width: 670, height: 760, theme: 'dark' },
  { name: 'wide-light', width: 1280, height: 860, theme: 'light', only: ['automatic', 'withdrawn'] }
]
const copy = {
  en: {
    settings: 'Settings',
    general: 'General',
    plugins: 'Plugins',
    title: 'Web search and fetch',
    auto: 'Automatic: no web search',
    save: 'Save',
    plugin: 'Lab search plugin',
    off: 'No web search'
  },
  zh: {
    settings: '设置',
    general: '通用设置',
    plugins: '插件',
    title: '网页搜索与获取',
    auto: '自动选择：不使用网页搜索',
    save: '保存',
    plugin: 'Lab search plugin',
    off: '不使用网页搜索'
  }
}

function env(home) {
  const value = {
    DSH_HOME: home,
    DSH_AG_CONTRACT_TEST: '1',
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '0.3.0-rc.1',
    DSH_AGENTS_HOME: join(home, 'agents'),
    HOME: work,
    USERPROFILE: work,
    TEMP: work,
    TMP: work,
    LOCALAPPDATA: work,
    APPDATA: work
  }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PATHEXT', 'ProgramFiles', 'PATH'])
    if (process.env[key]) value[key] = process.env[key]
  return value
}
let log = ''
const hosts = hostScope()
async function boot(home, language) {
  const owner = hosts.spawn(
    preload =>
      spawn(
        process.execPath,
        [
          '--expose-internals',
          '--import',
          preload,
          '--import',
          pathToFileURL(guard).href,
          join(root, 'runtime/host.mjs')
        ],
        { cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: env(home) }
      ),
    300000,
    { work, node: process.execPath }
  )
  const { child } = owner
  for (const stream of [child.stdout, child.stderr]) stream.on('data', v => (log = (log + v).slice(-32000)))
  const message = await owner.start({
    type: 'init',
    secret,
    proof,
    workspace: folder,
    route: 'http://127.0.0.1:6',
    primary: 'ag-3',
    model: 'ag-gpt',
    language,
    providers: [{ provider: 'ag-3', name: 'Studio', models }]
  })
  owner.send({ type: 'ag:connected', language })
  return {
    url: message.url,
    stop: owner.stop
  }
}
function bridge({ profile, language }) {
  const ok = result => Promise.resolve({ result })
  const known = {
    platform: 'win32',
    health() {},
    language: code => ok({ code: code ?? language, explicit: true }),
    onLanguage: () => () => {},
    profile: () => ok(profile),
    onProfile: () => () => {},
    onRun: () => () => {}
  }
  window.__AG_PRODUCT__ = new Proxy(known, { get: (t, k) => (k in t ? t[k] : () => ok(undefined)) })
  window.__DSH_LOCALE__ = {
    read: async () => ({ languages: [language, ...navigator.languages], preference: language }),
    onChange() {}
  }
}

// The saved Web search and fetch section, as the settings service writes it.
// (Opening the page also records the theme preference from the AG profile.)
const webRow = async file => {
  const row = (parse(await readFile(file, 'utf8')) ?? []).findLast(r => r?.id === 'web' && 'config' in r)
  return JSON.stringify(row?.config ?? null)
}
const read = page =>
  page.evaluate(() => {
    const section = id => {
      const node = document.querySelector(`[aria-labelledby="plugin-config-web-${id}-section"]`)
      return {
        value: node?.querySelector('button[aria-haspopup=menu]')?.textContent.trim() ?? null,
        notes: [...(node?.querySelectorAll('p') ?? [])].map(p => p.innerText.replace(/\s+/g, ' ').trim()),
        links: [...(node?.querySelectorAll('a') ?? [])].map(a => a.href)
      }
    }
    return {
      search: section('search'),
      fetch: section('fetch'),
      secretFields: document.querySelectorAll('input[type=password]').length,
      dark: document.body.hasAttribute('data-ds-dark-theme')
    }
  })
const menu = async (page, id) => {
  await page.locator('#' + id).click()
  await page.waitForTimeout(300)
  return page.evaluate(() =>
    [...document.querySelectorAll('[role=option],[role=menuitemradio],[role=menuitem]')]
      .map(e => e.textContent.trim())
      .filter(Boolean)
  )
}
const pick = (page, label) =>
  page
    .locator('[role=option],[role=menuitemradio],[role=menuitem]')
    .filter({ hasText: label })
    .first()
    .click()

const report = { module: { stock: sha(stock), staged: sha(staged), swapped: 0 }, languages: {} }
let host, browser
try {
  browser = await launchOffline()
  const only = process.env.AG_LAB_ONLY?.split(',')
  for (const language of process.env.AG_LAB_LANGS?.split(',') ?? ['en', 'zh']) {
    const c = copy[language]
    const row = (report.languages[language] = { blocked: [], renderer: [] })
    for (const [scenario, extra] of Object.entries(scenarios)) {
      if (only && !only.includes(scenario)) continue
      const home = join(work, language + '-' + scenario)
      const patchFile = join(home, 'profiles', 'desktop', 'cordis.patch.yml')
      await mkdir(dirname(patchFile), { recursive: true })
      await writeFile(join(home, '.credentials.yaml'), credentials, { mode: 0o600 })
      await writeFile(patchFile, candidates + extra)
      host = await boot(home, language)
      const origin = host.url
      const result = (row[scenario] = {})
      await new Promise(done => setTimeout(done, 3000))
      result.bootUnchanged = (await readFile(patchFile, 'utf8')) === candidates + extra
      if (!result.bootUnchanged) result.bootPatch = await readFile(patchFile, 'utf8')
      for (const view of views) {
        if (view.only && !view.only.includes(scenario)) continue
        // Navigate at a wide size, where the Plugins entry shows its label,
        // then take the view's size.
        const context = await browser.newContext({
          viewport: { width: 1280, height: 860 },
          locale: language === 'en' ? 'en-US' : 'zh-CN',
          colorScheme: view.theme
        })
        await context.route('**/*', async route => {
          const url = new URL(route.request().url())
          if (url.hostname !== '127.0.0.1') {
            row.blocked.push(url.origin)
            return route.abort('blockedbyclient')
          }
          const name = decodeURIComponent(url.pathname + url.search)
          // Everything else goes to the sealed context's own routing.
          if (!name.includes('dsh-client-ui-settings-web-search/client.js') || name.includes('client.js.map'))
            return route.fallback()
          // Serve the staged rendering in place of the stock module, as the
          // packaged runtime does after ui-copy staging.
          const response = await route.fetch()
          const body = await response.text()
          assert.equal(body.split(stockCode).length - 1, 1, 'stock settings module in ' + name)
          report.module.swapped++
          const headers = { ...response.headers() }
          for (const key of ['content-length', 'content-encoding', 'etag']) delete headers[key]
          return route.fulfill({
            status: response.status(),
            headers,
            body: body.replace(stockCode, stagedCode)
          })
        })
        await context.addCookies([{ name: 'dsh-desktop-session', value: secret, url: origin }])
        await context.addInitScript(bridge, { profile: profile(view.theme), language })
        const page = await context.newPage()
        const seen = []
        page.on('response', async response => {
          if (!response.url().startsWith(origin)) return
          seen.push(await response.text().catch(() => ''))
        })
        page.on('websocket', socket => socket.on('framereceived', frame => seen.push(String(frame.payload))))
        await page.goto(origin)
        if (view.theme === 'dark')
          await page.waitForFunction(() => document.body.hasAttribute('data-ds-dark-theme'), null, {
            timeout: 60000
          })
        await page.getByText(c.plugins, { exact: true }).first().click({ timeout: 90000 })
        await page.getByText(c.title, { exact: true }).first().click()
        const searchMenu = page.locator('#plugin-config-web-search-provider')
        await searchMenu.waitFor()
        await page.setViewportSize({ width: view.width, height: view.height })
        // Provider lists arrive after the first render; MCP tools after connect.
        await page.waitForTimeout(1500)
        const state = (result[view.name] = await read(page))
        await page.screenshot({ path: join(output, `${language}-${scenario}-${view.name}.png`) })
        if (scenario === 'automatic' && view.name !== 'wide-light') {
          state.options = await menu(page, 'plugin-config-web-search-provider')
          await page.screenshot({ path: join(output, `${language}-${scenario}-${view.name}-menu.png`) })
          await page.keyboard.press('Escape')
        }
        if (scenario === 'withdrawn' && view.name === 'narrow-light') {
          const written = JSON.stringify({
            searchProvider: 'deepseek-official',
            fetchProvider: 'deepseek-fetch-api'
          })
          const same = async () => (await webRow(patchFile)) === written
          state.steps = { loaded: await same() }
          state.options = await menu(page, 'plugin-config-web-search-provider')
          state.steps.searchOpen = await same()
          await page.keyboard.press('Escape')
          await page.waitForTimeout(500)
          state.steps.searchClosed = await same()
          state.fetchOptions = await menu(page, 'plugin-config-web-fetch-provider')
          state.steps.fetchOpen = await same()
          await page.keyboard.press('Escape')
          await page.waitForTimeout(500)
          state.unchanged = await same()
        }
        if (scenario === 'choice' && view.name === 'narrow-light') {
          const before = await webRow(patchFile)
          state.options = await menu(page, 'plugin-config-web-search-provider')
          await pick(page, c.plugin)
          const save = page.getByRole('button', { name: c.save, exact: true })
          await save.waitFor()
          state.staged = await read(page)
          await page.waitForTimeout(500)
          state.stagedUnchanged = (await webRow(patchFile)) === before
          await page.screenshot({ path: join(output, `${language}-${scenario}-${view.name}-staged.png`) })
          await save.click()
          for (let i = 0; i < 100 && (await webRow(patchFile)) === before; i++) await page.waitForTimeout(100)
          state.saved = JSON.parse(await webRow(patchFile))?.searchProvider ?? null
          await page.waitForTimeout(500)
          state.afterSave = await read(page)
          await page.screenshot({ path: join(output, `${language}-${scenario}-${view.name}-saved.png`) })
          // Deselect: back to Automatic, staged until Save.
          await menu(page, 'plugin-config-web-search-provider')
          await pick(page, c.auto)
          const chosen = await webRow(patchFile)
          await save.waitFor()
          await page.waitForTimeout(500)
          state.deselectUnchanged = (await webRow(patchFile)) === chosen
          await save.click()
          for (let i = 0; i < 100 && (await webRow(patchFile)) === chosen; i++) await page.waitForTimeout(100)
          state.deselected = JSON.parse(await webRow(patchFile))?.searchProvider ?? null
          state.webAfterDeselect = JSON.parse(await webRow(patchFile))
          await page.waitForTimeout(500)
          state.afterDeselect = await read(page)
          await page.screenshot({ path: join(output, `${language}-${scenario}-${view.name}-deselected.png`) })
        }
        row.renderer.push(...carried(seen.join('\n') + (await page.content())))
        row.blocked.push(...context.offlineBlocked)
        await context.close()
      }
      await host.stop()
      host = undefined
    }
  }
  await browser.close()
  browser = undefined
  report.egress = existsSync(egress)
    ? (await readFile(egress, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
    : []
  await writeFile(join(output, 'search-choice.json'), scrub(JSON.stringify(report, null, 1)) + '\n')
  console.log(scrub(JSON.stringify(report, null, 1)))

  assert.deepEqual(report.egress, [])
  assert.ok(report.module.swapped >= 14, 'staged module served ' + report.module.swapped)
  for (const language of ['en', 'zh']) {
    const c = copy[language]
    const row = report.languages[language]
    assert.deepEqual(row.blocked, [], language + ' browser egress')
    assert.deepEqual(row.renderer, [], language + ' renderer')
    const shown = s => Object.values(s).filter(v => v && typeof v === 'object' && 'search' in v)
    for (const scenario of Object.keys(scenarios))
      assert.equal(row[scenario].bootUnchanged, true, 'boot wrote')
    const all = Object.keys(scenarios).flatMap(scenario => shown(row[scenario]))
    for (const view of all) {
      assert.equal(view.secretFields, 0)
      assert.deepEqual([...view.search.links, ...view.fetch.links], [], 'no guide link')
    }
    for (const view of shown(row.automatic)) {
      assert.equal(view.search.value, c.auto)
      assert.equal(view.search.notes.length, 1)
      assert.doesNotMatch(view.search.notes[0], /DeepSeek/)
      assert.match(view.search.notes[0], /\/mcp/)
    }
    const options = row.automatic['narrow-light'].options
    for (const want of [c.auto, c.off, c.plugin, 'MCP · fixture · fixture_web_search'])
      assert.ok(options.includes(want), language + ' options ' + options.join(' | '))
    assert.ok(!options.some(o => /DeepSeek/i.test(o)), language + ' options ' + options.join(' | '))
    const choice = row.choice['narrow-light']
    assert.equal(choice.stagedUnchanged, true, 'nothing written before Save')
    assert.equal(choice.staged.search.value, c.plugin)
    assert.equal(choice.saved, 'lab-plugin-search')
    assert.equal(choice.deselectUnchanged, true, 'nothing written before Save')
    assert.equal(choice.deselected, null)
    assert.equal(choice.afterDeselect.search.value, c.auto)
    for (const view of shown(row.withdrawn)) {
      assert.match(view.search.value, language === 'en' ? /\(withdrawn\)$/ : /（已停用）$/)
      assert.match(view.fetch.value, language === 'en' ? /\(withdrawn\)$/ : /（已停用）$/)
      assert.equal(view.search.notes.length, 1)
      assert.equal(view.fetch.notes.length, 1)
    }
    assert.equal(row.withdrawn['narrow-light'].unchanged, true, 'saved DeepSeek choice left as written')
    for (const view of shown(row.removed)) {
      assert.match(view.search.value, language === 'en' ? /\(not available\)$/ : /（不可用）$/)
      assert.equal(view.search.notes.length, 1)
    }
    for (const view of ['narrow-dark'])
      for (const scenario of Object.keys(scenarios)) assert.ok(row[scenario][view].dark)
  }
  console.log(JSON.stringify({ ok: true, output: scrub(output) }))
} catch (error) {
  process.exitCode = 1
  console.log(scrub(JSON.stringify(report, null, 1)))
  console.error(scrub(error?.stack ?? error))
  console.error(
    scrub(log)
      .split('\n')
      .filter(l => l.trim())
      .slice(-25)
      .join('\n')
  )
} finally {
  try {
    await browser?.close()
  } finally {
    await hosts.finish()
  }
  if (!process.exitCode && dirname(work) === temp && basename(work).startsWith('agh-search-choice-'))
    await rm(work, { force: true, recursive: true, maxRetries: 5 })
}
