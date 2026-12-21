// Run with the reviewed optional image delta applied to the public source.
// Real AG web consent, PKCE, PostgreSQL, grant rotation, image gateway and
// ledger. A strict loopback peer supplies a synthetic PNG, never a paid call.
import assert from 'node:assert/strict'
import { readFile, writeFile, realpath, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { launchOffline } from './offline.mjs'
import { hash } from '../../scripts/sources.mjs'
import { pair } from '../../src/main/pair.ts'
import { Connection, revoke } from '../../src/main/client.ts'
import { generatePicture } from '../../src/main/images.ts'
import { withStack } from './stack.mjs'
import { rejects } from '../fixture.ts'

const lab = resolve(import.meta.dirname, '../../../.tmp-ag-lab')
const evidence = resolve(lab, '../output/AG-Desktop-site-check/images')
const candidate = join(lab, 'image-service08')
let phase = 'preflight'
function step(name) {
  phase = name
  console.log('Checking', name)
}
const read = async p => JSON.parse(await readFile(p, 'utf8'))
const attempt = async (ctx, language, enable) => {
  const { site, groups, password } = ctx
  const browser = await launchOffline()
  try {
    const web = await browser.newContext({
      locale: language === 'en' ? 'en-US' : 'zh-CN',
      serviceWorkers: 'block',
      storageState: {
        cookies: [],
        origins: [{ origin: site, localStorage: [{ name: 'sub2api_locale', value: language }] }]
      }
    })
    web.setDefaultTimeout(14000)
    let callbacks = 0,
      actions = 0,
      pin,
      completed,
      accepted
    const selected = groups.filter(g => ['openai', 'composite'].includes(g.platform))
    assert.equal(selected.length, 2)
    let problem
    const controller = new AbortController()
    const session = await pair(
      site,
      async url => {
        completed = (async () => {
          const u = new URL(url)
          assert.equal(u.origin, site)
          assert.equal(u.searchParams.get('images'), '1')
          const callback = u.searchParams.get('redirect_uri')
          assert.match(callback, /^http:\/\/127\.0\.0\.1:[0-9]{4,5}\/ag\/callback$/)
          await web.route('**/*', route => {
            const target = new URL(route.request().url())
            if (target.origin === site) {
              if (target.pathname === '/api/v1/desktop/authorize' && route.request().method() === 'POST') {
                actions++
                accepted = route.request().postDataJSON()?.image_group_ids ?? []
              }
              return route.continue()
            }
            if (
              callbacks === 0 &&
              target.origin + target.pathname === callback &&
              target.searchParams.get('state') === u.searchParams.get('state') &&
              route.request().method() === 'GET' &&
              /^[\w-]{43}$/.test(target.searchParams.get('code') || '')
            ) {
              callbacks++
              return route.continue()
            }
            return route.abort()
          })
          const page = await web.newPage()
          await page.goto(url, { waitUntil: 'domcontentloaded' })
          await page.locator('#email').fill('workflow@example.test')
          await page.locator('#password').fill(password)
          await page.locator('button[type=submit]').click()
          const pairing = page.getByTestId('pairing')
          await pairing.waitFor()
          assert.ok((await pairing.textContent()).trim() === pin)
          await page.locator('[data-testid=allow-device]:enabled').waitFor()
          const heading = language === 'zh' ? '授权 AG_>' : 'Authorise AG_>'
          assert.equal((await page.locator('#desktop-title').innerText()).trim(), heading)
          assert.ok((await page.title()).startsWith(heading))
          const all = page.getByTestId('desktop-wallets')
          const images = page.getByTestId('desktop-images')
          await images.waitFor()
          const toggles = images.locator('input[type=checkbox]')
          assert.equal(await toggles.count(), 2)
          assert.equal(await images.locator('input:checked').count(), 0)
          assert.ok(!/anthropic|钱包|wallet/i.test(await images.innerText()))
          const openai = images.locator('label').filter({ hasText: 'OpenAI' }).locator('input')
          await openai.check()
          await all.getByRole('button').click()
          assert.equal(await toggles.count(), 1)
          await all.getByRole('button').click()
          assert.equal(await toggles.count(), 2)
          assert.equal(await images.locator('input:checked').count(), 0)
          if (enable) for (const box of await toggles.all()) await box.check()
          assert.equal(await images.locator('input:checked').count(), enable ? 2 : 0)
          await page
            .getByText(/登录成功|Welcome back/i)
            .first()
            .waitFor({ state: 'hidden', timeout: 9000 })
          for (const width of [390, 1240]) {
            await page.setViewportSize({ width, height: 875 })
            await page.evaluate(() => document.fonts.ready.then(() => true))
            assert.ok(
              await page.evaluate(
                () =>
                  document.documentElement.scrollWidth <= innerWidth &&
                  [...document.querySelectorAll('main input,main button')].every(
                    el => el.getBoundingClientRect().right <= innerWidth + 1
                  )
              )
            )
            await page.screenshot({
              path: join(evidence, language + '-consent-' + width + '.png'),
              fullPage: true,
              mask: [page.locator('main dd')],
              maskColor: '#444'
            })
          }
          await page.getByTestId('allow-device').click()
        })()
        try {
          await completed
        } catch (e) {
          problem = e
          controller.abort()
        }
      },
      code => {
        pin = code
      },
      AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
    ).catch(e => {
      throw problem ?? e
    })
    await completed
    assert.equal(actions, 1)
    assert.equal(callbacks, 1)
    const expected = enable ? selected.map(g => g.id).sort() : []
    assert.deepEqual(accepted.sort(), expected)
    assert.deepEqual((session.imageGroupIds ?? []).sort(), expected)
    return new Connection(site, session, async () => {})
  } finally {
    await browser.close()
  }
}
async function exercise(ctx, report) {
  const { site, groups, peers, temp, call, userToken } = ctx
  assert.equal(new URL(site).hostname, '127.0.0.1')
  const first = groups.find(g => g.platform === 'composite').id
  const other = groups.find(g => g.platform === 'openai').id
  const inactive = groups.find(g => g.platform === 'anthropic').id
  const folder = join(temp, 'Images')
  await mkdir(folder)
  const direct = async (token, changes = {}) => {
    const r = await fetch(site + '/v1/images/generations', {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        n: 1,
        prompt: 'Workshop poster',
        size: '1024x1024',
        response_format: 'b64_json',
        model: 'gpt-image-2',
        ...changes
      })
    })
    await r.body?.cancel()
    return r.status
  }
  step('web consent without images')
  const original = await attempt(ctx, 'zh', false)
  assert.equal(await direct(await original.access(first)), 403)
  await revoke(site, original.session.refresh)
  await original.stop()
  step('explicit image choices for two groups')
  const connection = await attempt(ctx, 'en', true)
  const ids = [first, other]
  assert.equal(connection.session.account.groupId, first)
  assert.equal(await direct(await connection.access(inactive)), 403)
  for (const group of ids) {
    const models = await connection.models(undefined, group)
    assert.ok(models.length && !models.some(m => m.id === 'gpt-image-2'))
    assert.ok(connection.imageAccess(group)?.includes('gpt-image-2'))
  }
  const old = await connection.access(first)
  assert.equal(await direct(old, { n: 2 }), 400)
  assert.equal(await direct(old, { image: 'never' }), 400)
  connection.session.renewAt = 0
  const fresh = await connection.access(first)
  assert.ok(fresh !== old)
  assert.equal(await direct(old), 401)
  const usages = []
  const config = { connection, workspace: folder, onUsage: (group, status) => usages.push({ group, status }) }
  const make = (group, confirm) =>
    generatePicture(
      config,
      {
        approve: async request => request.prompt === 'Workshop poster' && confirm,
        normalize: v => v
      },
      {
        requester: 'chat',
        group,
        workspace: folder,
        model: 'gpt-image-2',
        size: '1024x1024',
        prompt: 'Workshop poster'
      },
      AbortSignal.timeout(35000),
      { valid: async () => true, submitted: () => {} }
    )
  await assert.rejects(() => make(first, false), rejects('cancelled'))
  assert.equal(peers.requests.length, 0)
  const before = (await connection.usage()).remaining
  for (const group of ids) {
    step('gateway ' + groups.find(s => s.id === group).platform)
    const result = await make(group, true).catch(e => {
      console.log('Image gateway', usages.at(-1)?.status, e.code, peers.requests.length)
      throw e
    })
    assert.equal(result.width, 1024)
    assert.equal(result.height, 1024)
    assert.equal((await readFile(result.path)).toString('base64'), await picture())
  }
  assert.equal(usages.length, 2)
  assert.ok(usages.every(r => r.status === 200))
  assert.equal(peers.errors.length, 0)
  assert.equal(peers.requests.length, 2)
  step('ledger and revocation')
  let rows = []
  for (let i = 0; i < 60; i++) {
    rows = (await call('/usage?page_size=100', undefined, userToken)).items
    if (rows.length >= 2) break
    await delay(250)
  }
  const keys = [connection.session.account, ...connection.session.wallets]
    .filter(w => ids.includes(w.groupId))
    .map(w => w.keyId)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(r => r.api_key_id).sort(), keys.sort())
  const issued = (await call('/keys', undefined, userToken)).items.filter(k => keys.includes(k.id))
  assert.equal(issued.length, 2)
  assert.ok(issued.every(k => /^AG_> · [\w-]{8}( · #\d+)?$/.test(k.name)))
  assert.equal(issued.filter(k => k.name.endsWith(' · #' + other)).length, 1)
  assert.ok(rows.every(r => r.image_count === 1 && r.model === 'gpt-image-2'))
  const price = rows.reduce((s, r) => s + r.actual_cost, 0)
  const after = (await connection.usage()).remaining
  assert.ok(price > 0 && Math.abs(before - after - price) < 1e-7)
  const tokens = await Promise.all(ids.map(g => connection.access(g)))
  await revoke(site, connection.session.refresh)
  for (const proof of tokens) assert.equal(await direct(proof), 401)
  await connection.stop()
  assert.equal(peers.requests.length, 2)
  Object.assign(report, {
    paidCalls: 0,
    syntheticPictures: 2,
    fakeLedger: { rows: 2, groupKeys: 2, balanced: true },
    groups: ['composite', 'openai'],
    verified: [
      'bilingual AG_> heading and document title',
      'AG_> records for the initial and additional group',
      'opt-in only',
      'removed group reset',
      'PKCE rotation',
      'no permission crossover',
      'extra parameters denied',
      'cancel sends nothing',
      'two issued keys revoked'
    ],
    web: ['en', 'zh'],
    widths: [390, 1240]
  })
}
let png
async function picture() {
  if (!png) {
    const browser = await launchOffline()
    try {
      const page = await browser.newPage()
      png = await page.evaluate(() => {
        const c = document.createElement('canvas')
        c.width = c.height = 1024
        const g = c.getContext('2d')
        g.fillStyle = '#146859'
        g.fillRect(0, 0, 1024, 1024)
        return c.toDataURL('image/png').split(',')[1]
      })
    } finally {
      await browser.close()
    }
  }
  return png
}
async function run() {
  assert.equal(process.platform, 'win32')
  assert.equal(await realpath(evidence), evidence)
  assert.equal(await realpath(candidate), candidate)
  const source = await read(join(evidence, 'source.json'))
  assert.equal(await hash(join(evidence, 'candidate.diff')), source.patch)
  for (const [name, digest] of Object.entries(source.files))
    assert.equal(await hash(join(candidate, name)), digest)
  const report = {
    source: source.base,
    patch: source.patch,
    server: await hash(join(candidate, 'ag-server.exe'))
  }
  await picture()
  await withStack(lab, ctx => exercise(ctx, report), {
    withoutModel: true,
    scripted: true,
    workflow: true,
    releaseGroups: true,
    images: picture
  })
  report.utc = new Date().toISOString()
  await writeFile(join(evidence, 'consent-gateway.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('Image consent, isolated gateway, ledger and revocation passed.')
}
try {
  await run()
} catch (e) {
  const lines = [
    ...String(e.stack).matchAll(/(?:gateway-images|stack|protocol-peers|images\.ts|pair\.ts)[^:]*:(\d+)/g)
  ].map(m => m[1])
  console.error('Failure', phase, lines.slice(0, 4), e.name, typeof e.actual === 'number' ? e.actual : '')
  process.exitCode = 1
}
