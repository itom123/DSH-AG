// Headless check of the managed settings pages in English and Chinese on the
// real Host and the AG client built from this tree (runtime/ag-ui/client.js,
// `node scripts/identity.mjs`). Settings → Group models must show each
// group's models, context window, output cap and thinking levels exactly as
// the Host registers them. Plugins → Web search and fetch must offer no
// DeepSeek provider, billing menu or key field. A DeepSeek key and account
// sign-in planted in the credential store must reach neither the page nor any
// service, and nothing may leave loopback.
//
// The account profile normally comes from the shell through the
// `__AG_PRODUCT__` bridge (src/main/harness.ts). This lab answers that bridge
// with a synthetic profile; everything else is the real Host and client. The
// browser is the sealed offline shell (offline.mjs), and its pages may reach
// nothing but 127.0.0.1. There is no other browser to fall back to.
//   node tests/lab/managed-ui.mjs [output-folder]
import { hostScope } from './owned-process-host.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join, resolve, basename, dirname } from 'node:path'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { launchOffline } from './offline.mjs'
import { guardSource } from './loopback-guard.mjs'
import { tuneModels, tokenNumber } from '../../src/capabilities.ts'
import { effortName } from '../../src/thinking.ts'
import { setLanguage, tr } from '../../src/i18n.ts'
import { groupModels } from '../../src/native/model-summary.mjs'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(process.argv[2] ?? join(root, '.tmp-native', 'managed-ui'))
assert.ok(
  existsSync(join(root, 'runtime/ag-ui/client.js')),
  'Build the AG client first: node scripts/identity.mjs'
)
const linkedSearch = existsSync(join(root, 'runtime/ag-ui/web-search.mjs'))
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-managed-ui-'))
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

// The profile the shell would publish: one loaded group with a personal
// context cap, one paused group and one group not loaded on this device.
const studio = tuneModels(
  3,
  [
    {
      id: 'ag-gpt',
      images: true,
      context: 400000,
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium'
    },
    { id: 'ag-claude', images: false, context: 200000, cap: 64000 },
    { id: 'ag-mini', images: false, context: 16384, efforts: ['off', 'high'], defaultEffort: 'off' },
    {
      id: 'ag-ref',
      images: false,
      context: 131072,
      contextSource: 'reference',
      effortSource: 'reference',
      efforts: ['high']
    },
    { id: 'ag-unsized', images: false }
  ],
  { '3/ag-gpt': { cap: 128000 } }
)
const profile = {
  name: 'AG lab',
  theme: 'light',
  expires: Date.now() + 86400000,
  groups: [
    { groupId: 3, group: 'Studio', platform: 'openai', linked: true, paused: false },
    { groupId: 9, group: 'Night', platform: 'anthropic', linked: true, paused: true },
    { groupId: 11, group: 'Later', platform: 'openai', linked: false, paused: false }
  ],
  catalogs: { 3: studio, 9: [] },
  usage: {},
  defaultGroup: 3,
  selected: 3,
  model: 'ag-claude',
  imageShortcut: true,
  hideSidebarUsage: true,
  routes: {},
  layouts: [],
  preferred: { 3: 'ag-mini' },
  pins: [],
  replies: [],
  lab: false
}
const home = join(work, 'home')
await mkdir(join(home, 'profiles', 'desktop'), { recursive: true })
await writeFile(
  join(home, '.credentials.yaml'),
  [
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
  ].join('\n'),
  { mode: 0o600 }
)
// A hand-written provider that AG does not load, and a linked search tool.
await writeFile(
  join(home, 'profiles', 'desktop', 'cordis.patch.yml'),
  '- id: llm-pi-ai\n  config:\n    providers:\n      relay:\n        api: openai-completions\n' +
    '        baseURL: http://127.0.0.1:9/v1\n        apiKeyEnv: RELAY_API_KEY\n        models:\n          - id: relay-model\n' +
    (linkedSearch
      ? '- id: mcp-manager\n  config:\n    servers:\n      fixture:\n        transport: stdio\n        command: ' +
        JSON.stringify(process.execPath) +
        '\n        args: [' +
        JSON.stringify(join(root, 'tests/lab/mcp-search-fixture.mjs')) +
        ']\n        toolLoading: eager\n'
      : '')
)

function env() {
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
async function boot(language) {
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
        { cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: env() }
      ),
    240000,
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
    model: 'ag-claude',
    language,
    providers: [{ provider: 'ag-3', name: 'Studio', models: studio }]
  })
  owner.send({ type: 'ag:connected', language })
  return {
    url: message.url,
    stop: owner.stop
  }
}

// Answers the shell bridge with the synthetic profile. Every other product
// call resolves to nothing, as for an account without saved data.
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

const report = { linkedSearch, languages: {} }
let host, browser
try {
  browser = await launchOffline()
  for (const language of ['en', 'zh']) {
    setLanguage(language)
    const row = (report.languages[language] = { blocked: [] })
    host = await boot(language)
    const origin = host.url
    const context = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      locale: language === 'en' ? 'en-US' : 'zh-CN'
    })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.hostname === '127.0.0.1') return route.continue()
      row.blocked.push(url.origin)
      return route.abort('blockedbyclient')
    })
    await context.addCookies([{ name: 'dsh-desktop-session', value: secret, url: origin }])
    await context.addInitScript(bridge, { profile, language })
    const page = await context.newPage()
    const seen = []
    page.on('response', async response => {
      if (!response.url().startsWith(origin)) return
      seen.push(await response.text().catch(() => ''))
    })
    page.on('websocket', socket => socket.on('framereceived', frame => seen.push(String(frame.payload))))
    await page.goto(origin)
    const settings = tr('设置')
    await page.locator(`.ag-launcher button[aria-label="${settings}"]`).click({ timeout: 90000 })
    const dialog = page.locator('[data-shortcut-modal=settings]')
    await dialog.getByText(tr('分组模型'), { exact: true }).first().click()
    await page.locator('.ag-models .ag-model-group').first().waitFor()
    row.models = await page.evaluate(() => ({
      headers: [...document.querySelectorAll('.ag-models [role=columnheader]')]
        .slice(0, 4)
        .map(c => c.textContent.trim()),
      groups: [...document.querySelectorAll('.ag-model-group')].map(g => ({
        name: g.querySelector('h3')?.textContent.trim(),
        tags: [...g.querySelectorAll('.ag-model-tag')].map(t => t.textContent.trim()),
        rows: [...g.querySelectorAll('[role=rowgroup]:not(.ag-model-columns) [role=row]')].map(r =>
          [...r.children].map(c => c.innerText.replace(/\s+/g, ' ').trim())
        )
      })),
      unloaded: document.querySelector('.ag-model-unloaded')?.textContent.trim() ?? null
    }))
    await page.screenshot({ path: join(output, 'models-' + language + '.png') })
    // The note naming unloaded providers reads the native settings forms,
    // which can arrive after the first render. Read it again after reopening.
    await dialog
      .getByText(language === 'en' ? 'General' : '通用设置', { exact: true })
      .first()
      .click()
    await dialog.getByText(tr('分组模型'), { exact: true }).first().click()
    await page.locator('.ag-models .ag-model-group').first().waitFor()
    row.models.unloadedReopened = await page.evaluate(
      () => document.querySelector('.ag-model-unloaded')?.textContent.trim() ?? null
    )
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' }).catch(() => {})

    // Plugins → Web search and fetch, with its provider menu open.
    await page
      .getByText(language === 'en' ? 'Plugins' : '插件', { exact: true })
      .first()
      .click()
    const title = language === 'en' ? 'Web search and fetch' : '网页搜索与获取'
    await page.getByText(title, { exact: true }).first().click()
    const auto = language === 'en' ? 'Automatic' : '自动选择'
    await page.getByRole('button', { name: auto }).first().waitFor()
    // The card is the nearest block around the provider menu with a heading.
    row.web = await page.evaluate(auto => {
      let card = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === auto)
      for (let i = 0; card && i < 12 && !card.querySelector('h1,h2,h3'); i++) card = card.parentElement
      return {
        text: card?.innerText.replace(/\s+/g, ' ').trim() ?? '',
        secretFields: document.querySelectorAll('input[type=password]').length
      }
    }, auto)
    await page.getByRole('button', { name: auto }).first().click()
    await page.waitForTimeout(400)
    row.web.options = await page.evaluate(() =>
      [...document.querySelectorAll('[role=option],[role=menuitemradio],[role=menuitem]')]
        .map(e => e.textContent.trim())
        .filter(Boolean)
    )
    await page.screenshot({ path: join(output, 'web-' + language + '.png') })
    await page.keyboard.press('Escape')
    row.renderer = carried(seen.join('\n') + (await page.content()))
    await context.close()
    await host.stop()
    host = undefined
  }
  await browser.close()
  browser = undefined
  report.egress = existsSync(egress)
    ? (await readFile(egress, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
    : []
  console.log(scrub(JSON.stringify(report, null, 1)))

  assert.deepEqual(report.egress, [])
  const expected = groupModels(profile)
  for (const language of ['en', 'zh']) {
    setLanguage(language)
    const { models, web, renderer, blocked } = report.languages[language]
    assert.deepEqual(renderer, [], language + ' renderer')
    assert.deepEqual(blocked, [], language + ' browser egress')
    assert.deepEqual(models.headers, [tr('模型'), tr('上下文'), tr('输出上限'), tr('推理强度')])
    assert.deepEqual(
      models.groups.map(g => g.name),
      ['Studio', 'Night', 'Later']
    )
    assert.deepEqual(models.groups[1].tags, [tr('已暂停')])
    assert.deepEqual(models.groups[2].tags, [tr('未载入')])
    const shown = models.groups[0].rows
    assert.deepEqual(
      shown.map(r => r[0].split(' ')[0]),
      expected[0].models.map(m => m.id)
    )
    for (const [i, model] of expected[0].models.entries()) {
      const [, window, output, levels] = shown[i]
      assert.ok(window.startsWith(tokenNumber(model.window)), model.id + ' window ' + window)
      assert.equal(output, tokenNumber(model.output), model.id + ' output')
      const offered = model.efforts.filter(e => e !== 'off')
      if (!offered.length) assert.equal(levels, '—', model.id)
      else assert.ok(levels.startsWith(offered.map(effortName).join(' · ')), model.id + ' levels ' + levels)
    }
    assert.match(models.unloadedReopened, /relay/)
    // No DeepSeek provider, billing menu, key, endpoint or result-count field.
    // (The stock Automatic hint still describes DeepSeek search; see report.)
    for (const label of language === 'en'
      ? ['Billing', 'API key', 'Base URL', 'Results per search', 'Maximum searches per request']
      : ['计费方式', 'API Key', 'Base URL', '每次搜索结果数', '单次请求最多搜索次数'])
      assert.ok(!web.text.includes(label), language + ' shows ' + label)
    assert.equal(web.secretFields, 0)
    const off = language === 'en' ? 'No web search' : '不使用网页搜索'
    assert.ok(web.options.includes(off), language + ' options ' + web.options.join(' | '))
    assert.ok(!web.options.some(o => /DeepSeek/i.test(o)), language + ' options ' + web.options.join(' | '))
    if (linkedSearch) assert.ok(web.options.includes('MCP · fixture · fixture_web_search'))
  }
  console.log(JSON.stringify({ ok: true, linkedSearch, output: scrub(output) }))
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
  if (!process.exitCode && dirname(work) === temp && basename(work).startsWith('agh-managed-ui-'))
    await rm(work, { force: true, recursive: true, maxRetries: 5 })
}
