// The offline comparison must work without network, a project checkout,
// a running Harness instance or access to a user's browser profile.
import { launchOffline } from './offline.mjs'
import assert from 'node:assert/strict'
import { join, relative, isAbsolute } from 'node:path'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { verifyModelPage } from './gallery-models.mjs'
import { output as release } from '../../scripts/runtime.mjs'
const portable = process.argv[2] === '--archive'
const output = portable ? process.argv[3] : release
const pair = JSON.parse(await readFile(join(output, 'evidence/cross-platform.json'), 'utf8'))
let scope, models
const addresses = new Set(),
  errors = [],
  viewports = []
const local = address => {
  const url = new URL(address)
  assert.equal(url.protocol, 'file:')
  assert.ok(!url.host && !url.search)
  const rel = relative(output, fileURLToPath(url))
  assert.ok(rel && !isAbsolute(rel) && !rel.startsWith('..'))
  return rel
}
const browser = await launchOffline()
try {
  const page = await browser.newPage({
    offline: true,
    serviceWorkers: 'block',
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    viewport: { width: 1440, height: 960 }
  })
  page.on('pageerror', e => errors.push(e.message.slice(0, 110)))
  page.on('request', req => {
    try {
      local(req.url())
    } catch {
      errors.push('Remote or unrecognized request')
    }
  })
  page.on('requestfailed', req => errors.push(req.failure()?.errorText || 'request failed'))
  const link = pathToFileURL(join(output, 'gallery.html')).href
  await page.goto(link + '#diagram-authorize')
  assert.equal(await page.locator('#file').innerText(), 'diagram-authorize')
  const total = await page.locator('#cases button').count()
  assert.equal(total, pair.scenes)
  const shots = await page.evaluate(async () => {
    const seen = []
    for (const button of document.querySelectorAll('#cases button')) {
      button.click()
      const content = document.querySelector('#photos')
      if (
        document.querySelector('#file').innerText !== button.dataset.id ||
        !button.matches('[aria-current=true]') ||
        !content.childElementCount
      )
        throw Error('Unreachable scene')
      for (const img of content.querySelectorAll('img')) {
        await img.decode()
        if (
          !img.alt ||
          img.src !== img.closest('a').href ||
          img.naturalWidth !== Number(img.getAttribute('width')) ||
          img.naturalHeight !== Number(img.getAttribute('height'))
        )
          throw Error('Invalid screenshot ' + img.alt)
        seen.push(img.src)
      }
    }
    return seen
  })
  for (const src of shots) addresses.add(local(src))
  assert.equal(addresses.size, shots.length)
  assert.equal(shots.length, pair.screenshots)
  for (const url of await page.locator('nav a').evaluateAll(links => links.map(a => a.href))) {
    local(url)
    assert.ok((await stat(fileURLToPath(url))).isFile())
  }
  for (const part of ['mac', 'win', 'both']) {
    await page.locator('[data-mode="' + part + '"]').click()
    const present = part === 'mac' ? pair.paired + 2 : part === 'win' ? pair.scenes - 2 : pair.scenes
    assert.equal(await page.locator('#cases button').count(), present)
    for (const shot of ['launcher', 'launcher-en'])
      assert.equal(await page.locator('[data-id="' + shot + '"]').count(), part === 'win' ? 0 : 1)
    await page.locator('#search').fill('diagram-parallel-children')
    assert.equal(await page.locator('#cases button').count(), 1)
    assert.equal(await page.locator('#photos img').count(), part === 'both' ? 2 : 1)
    await page.locator('#search').fill('')
  }
  await page.locator('#group').selectOption({ label: '图纸权限' })
  await page.locator('#search').fill('图外模型')
  assert.equal(await page.locator('#file').innerText(), 'diagram-audit-model')
  await page.locator('#search').fill('no such item')
  assert.equal(await page.locator('#photos img').count(), 0)
  assert.ok(await page.locator('#prev').isDisabled())
  await page.locator('#search').fill('')
  await page.locator('#group').selectOption('')
  await page.locator('#prev').focus()
  const previous = await page.locator('#file').innerText()
  await page.keyboard.press('ArrowLeft')
  assert.notEqual(await page.locator('#file').innerText(), previous)
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.locator('#file').innerText(), previous)
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const width of [320, 390, 680, 840, 841, 1024, 1280, 1600]) {
      await page.setViewportSize({ width, height: Math.min(940, Math.max(590, Math.floor(width * 0.75))) })
      if (width <= 840) await page.locator('#jump').selectOption('diagram-child-approve')
      else await page.locator('[data-id="diagram-child-approve"]').click()
      const info = await page.evaluate(async () => {
        await Promise.all([...document.images].map(im => im.decode()))
        const failed = [
          ...document.querySelectorAll(
            'header,footer,nav,button,h1,.modes,fieldset,#photos,figcaption,figure,.stepper,#file'
          )
        ].filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
        const images = [...document.images].map(el => el.getBoundingClientRect())
        return {
          width: innerWidth,
          content: document.documentElement.scrollWidth,
          hidden: failed.map(el => el.tagName + ' ' + el.innerText.slice(0, 25)),
          pair:
            images.length === 2 &&
            images.every(r => r.width >= 225 && r.left >= 0 && r.right <= innerWidth + 1),
          side: images.length === 2 && images[1].left > images[0].right
        }
      })
      assert.ok(info.content <= width + 1 && info.pair && !info.hidden.length, JSON.stringify(info))
      if (width >= 1280) assert.ok(info.side)
      viewports.push({ scheme, width, sideBySide: info.side })
    }
  }
  // Every coverage link must resolve in the private review ZIP on its own.
  const validIds = await page.locator('#cases button').evaluateAll(nodes => nodes.map(n => n.dataset.id))
  assert.equal(validIds.length, pair.scenes)
  await page.goto(pathToFileURL(join(output, 'scope.html')).href)
  const routes = await page.locator('a').evaluateAll(links => links.map(a => a.href))
  for (const address of routes) {
    const key = local(address)
    const fragment = new URL(address).hash.slice(1)
    assert.ok((await stat(fileURLToPath(address))).isFile())
    if (key === 'gallery.html' && fragment) assert.ok(validIds.includes(fragment), fragment)
    if (key === 'scope.html' && fragment) assert.equal(await page.locator('#' + fragment).count(), 1)
  }
  if (pair.service) {
    assert.equal(pair.service.paidRequests, 0)
    assert.ok(pair.service.isolated && pair.service.paired >= 20)
    for (const p of pair.service.runs) {
      assert.deepEqual(
        p.upgrades.map(r => r.from),
        ['0.6.1', '0.7.0']
      )
      for (const row of p.upgrades) {
        assert.deepEqual([row.links, row.pairings, row.extraModelCalls], [3, 0, 0])
        assert.ok(row.rows > 0)
        const id = 'upgrade-' + row.from.replaceAll('.', '')
        assert.ok(validIds.includes(id + '-gateway-read') && validIds.includes(id + '-updated-chat'))
        const label = await page.locator('#' + id).innerText()
        assert.ok(label.includes((p.platform === 'darwin' ? 'Mac' : 'Windows') + ' 3 组，重新配对 0 次'))
      }
      assert.equal(p.english.delegates, 2)
      assert.equal(p.english.scopeConfirmations, 1)
      assert.equal(validIds.filter(id => id.startsWith('english-')).length, 15)
      assert.equal(p.conversation.imports, 0)
      assert.deepEqual(
        [p.conversation.pins, p.conversation.linkedWakes, p.conversation.detachedWakes],
        [3, 3, 0]
      )
      assert.ok(
        (await page.locator('#history').innerText()).includes(
          p.conversation.messages + ' 条消息，导入 0 次请求'
        )
      )
      assert.ok(
        (await page.locator('#history-usage').innerText()).includes(
          p.conversation.rows + ' 笔，' + p.conversation.tokens.toLocaleString('en-US') + ' tokens'
        )
      )
      assert.ok((await page.locator('#refresh').innerText()).includes(p.closed + ' 秒后续期 1 次'))
      assert.ok(
        (await page.locator('#reconcile').innerText()).includes(
          p.protocol.rows + ' 笔，图内 ' + p.protocol.taskCalls + ' 笔'
        )
      )
    }
  } else assert.equal(await page.locator('#service').count(), 0)
  const inventory = page.locator('#results details')
  assert.equal(await inventory.count(), 225)
  for (const [filter, number] of [
    ['host', 7],
    ['conditional', 10],
    ['disabled by profile', 25],
    ['registered', 190],
    ['', 225]
  ]) {
    await page.locator('#filter').selectOption(filter)
    assert.equal(await inventory.count(), number)
  }
  await page.locator('#search').fill('workspace-dependencies')
  assert.equal(await inventory.count(), 1)
  await inventory.first().locator('summary').click()
  assert.match(await inventory.first().innerText(), /SHA-256\s+[a-f0-9]{64}/)
  await page.locator('#search').fill('unrecognized-payload')
  assert.equal(await inventory.count(), 0)
  await page.locator('#search').fill('')
  await inventory.first().locator('summary').click()
  const scopeLayouts = []
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    for (const width of [320, 390, 738, 741, 920, 1440]) {
      await page.setViewportSize({ width, height: 910 })
      const oversize = await page.evaluate(() =>
        [...document.querySelectorAll('html,header,nav,section,summary,.key,output,footer,.field,article')]
          .filter(e => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 2)
          .map(e => e.tagName)
      )
      assert.deepEqual(oversize, [], theme + ' ' + width + 'px')
      scopeLayouts.push({ theme, width })
      if (!portable && (width === 1440 || width === 390)) {
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.screenshot({
          path: join(output, '../../desktop/.tmp-native', 'scope-' + theme + '-' + width + '.png')
        })
      }
    }
  }
  scope = { definitions: await inventory.count(), linked: routes.length, viewports: scopeLayouts }
  if (pair.service)
    models = await verifyModelPage(
      page,
      output,
      local,
      validIds,
      portable ? undefined : join(output, '../../desktop/.tmp-native')
    )
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
const proof = 'evidence/gallery-check.json'
const body =
  JSON.stringify(
    {
      scenes: pair.scenes,
      decoded: addresses.size,
      networkRequests: 0,
      errors: [],
      viewports,
      scope,
      models
    },
    null,
    2
  ) + '\n'
if (portable) {
  assert.deepEqual(JSON.parse(await readFile(join(output, proof), 'utf8')), JSON.parse(body))
} else {
  await writeFile(join(output, proof), body)
  const manifest = join(output, 'SHA256SUMS')
  const hashes = (await readFile(manifest, 'utf8'))
    .trimEnd()
    .split(/\r?\n/)
    .filter(row => !row.endsWith('  ' + proof))
  hashes.push(createHash('sha256').update(body).digest('hex') + '  ' + proof)
  await writeFile(manifest, hashes.join('\n') + '\n')
}
console.log(
  'Verified offline gallery',
  addresses.size,
  'images',
  viewports.length,
  'layouts, search, links, navigation and theme'
)
