import { hostScope } from './owned-process-host.mjs'
import { launchOffline } from './offline.mjs'
import { spawn } from 'node:child_process'
import { join, resolve, basename, dirname } from 'node:path'
import { mkdtemp, realpath, rm, mkdir, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const root = resolve(import.meta.dirname, '../..')
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-probe-'))
const folder = join(work, 'Documents E')
await mkdir(folder)
await writeFile(join(folder, 'todo.md'), 'apricot-45')
const secret = randomBytes(32).toString('base64url')
const proof = randomBytes(32).toString('base64url')
const env = {
  DSH_HOME: join(work, 'home'),
  DSH_AG_CONTRACT_TEST: '1',
  DSH_TELEMETRY_MODE: 'DISABLED',
  DSH_CLIENT_VERSION: '0.3.0-rc.1',
  DSH_AGENTS_HOME: join(work, 'agents'),
  HOME: work,
  USERPROFILE: work,
  TEMP: work,
  TMP: work,
  LOCALAPPDATA: work,
  APPDATA: work
}
for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PATHEXT', 'ProgramFiles', 'PATH'])
  if (process.env[key]) env[key] = process.env[key]
const hosts = hostScope()
const owner = hosts.spawn(
  () =>
    spawn(process.execPath, ['--expose-internals', join(root, 'runtime/host.mjs')], {
      cwd: work,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env
    }),
  60000
)
const { child } = owner
let text = ''
for (const stream of [child.stdout, child.stderr])
  stream.on('data', value => {
    text = (text + value).slice(-32000)
  })
const init = {
  type: 'init',
  secret,
  proof,
  workspace: folder,
  route: 'http://127.0.0.1:6',
  primary: 'ag-1',
  model: 'ag-gpt',
  providers: [
    {
      provider: 'ag-1',
      name: '交响',
      models: [
        { id: 'ag-gpt', images: true },
        { id: 'ag-claude', images: false }
      ]
    }
  ]
}
let browserClosed = false
try {
  const { url } = await owner.start(init)
  assert.equal(new URL(url).hostname, '127.0.0.1')
  assert.ok(Number(new URL(url).port) >= 49152)
  const head = await fetch(url, { headers: { Cookie: 'dsh-desktop-session=' + secret } })
  const page = await head.text()
  console.log(
    JSON.stringify({
      ready: true,
      status: head.status,
      page: page.length,
      hasToken: page.includes(secret),
      hasProof: page.includes(proof)
    })
  )
  assert.ok(head.ok && !page.includes(secret) && !page.includes(proof))
  const browser = await launchOffline()
  try {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1320, height: 835 } })
    await context.addCookies([
      { name: 'dsh-desktop-session', value: secret, url, httpOnly: true, sameSite: 'Strict' }
    ])
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === url ? route.continue() : route.abort()
    )
    const tab = await context.newPage()
    const errors = []
    tab.on('pageerror', e => errors.push(e.name + ':' + e.message.slice(0, 180)))
    tab.on('response', r => {
      if (r.status() >= 400)
        errors.push('HTTP ' + r.status() + ' ' + new URL(r.url()).pathname.split('/').slice(0, 3).join('/'))
    })
    await tab.addInitScript(() => {
      Object.defineProperty(globalThis, 'dshDesktop', { value: Object.freeze({ protocolVersion: 1 }) })
    })
    await tab.goto(url)
    await tab
      .locator('[contenteditable="true"], textarea')
      .first()
      .waitFor({ timeout: 12000, state: 'visible' })
      .catch(() => {})
    await tab.waitForTimeout(1500)
    const summary = (await tab.locator('body').innerText())
      .slice(0, 630)
      .replaceAll(secret, '[secret]')
      .replaceAll(proof, '[proof]')
    console.log(JSON.stringify({ summary, errors: errors.slice(0, 6) }))
    const ag = tab.locator('.ag-hero')
    await ag.waitFor({ timeout: 2500 })
    assert.ok(!summary.includes('预览版') && !summary.includes('探索未至之境'))
    assert.equal(errors.length, 0)
    const log = join(root, '.tmp-native')
    await mkdir(log, { recursive: true })
    await tab.screenshot({ path: join(log, 'native.png') })
    await tab.getByText('工作区内修改', { exact: true }).first().click({ timeout: 5000 })
    await tab.waitForTimeout(450)
    console.log('modes', (await tab.locator('body').innerText()).slice(-480))
    await tab.screenshot({ path: join(log, 'permission.png') })
  } finally {
    await browser.close()
    browserClosed = true
  }
} finally {
  await hosts.finish()
  console.log(
    text
      .replaceAll(secret, '[private]')
      .replaceAll(proof, '[private]')
      .replace(/[\w-]{42,}/g, '[id]')
      .replaceAll(work, '[temp]')
      .split('\n')
      .filter(l => l.trim())
      .slice(-20)
      .map(l => l.slice(0, 320))
      .join('\n')
  )
  if (
    browserClosed &&
    !process.exitCode &&
    dirname(work) === temp &&
    basename(work).startsWith('agh-probe-') &&
    (await realpath(work)) === work
  )
    await rm(work, { force: true, recursive: true, maxRetries: 5 })
}
