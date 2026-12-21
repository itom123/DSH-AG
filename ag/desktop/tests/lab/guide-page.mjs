// Open just the delivered HTML from a fresh folder and block all network requests.
import assert from 'node:assert/strict'
import { copyFile, readFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { launchOffline } from './offline.mjs'
import { createHash } from 'node:crypto'
const root = join(import.meta.dirname, '../..')
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+$/)
const source =
  process.argv[2] === '--archive'
    ? join(process.argv[3], 'start.html')
    : join(root, '../output/AG-Desktop-' + version + '-start.html')
const head = await realpath(tmpdir())
const folder = await mkdtemp(join(head, 'ag-guide-'))
try {
  assert.equal(await realpath(folder), folder)
  const html = join(folder, 'AG 图解.html')
  await copyFile(source, html)
  const address = pathToFileURL(html).href
  const browser = await launchOffline()
  try {
    let count = 0
    const images = new Set()
    for (const en of [false, true]) {
      const page = await browser.newPage({
        offline: true,
        locale: en ? 'en-GB' : 'zh-CN',
        serviceWorkers: 'block',
        viewport: { width: 1440, height: 900 },
        acceptDownloads: true
      })
      const errors = []
      page.on('pageerror', e => errors.push(e.name))
      page.on('request', r => {
        if (r.url() !== address && !r.url().startsWith('data:')) errors.push('non-local request')
      })
      page.setDefaultTimeout(4000)
      // Never use the machine clipboard. Check success, then the denied-permission fallback.
      await page.addInitScript(() =>
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async text => {
              if (window.blockCopy) throw Error('denied')
              window.received = text
            }
          }
        })
      )
      await page.goto(address)
      const language = code => page.locator('[data-language="' + code + '"]')
      assert.equal(await language(en ? 'en' : 'zh').getAttribute('aria-pressed'), 'true')
      const tabs = page.locator('nav button')
      assert.equal(await tabs.count(), 6)
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#csv').click()])
      assert.equal(download.suggestedFilename(), en ? 'flower counts #1.csv' : '花卉 数据 #1.csv')
      assert.equal(await readFile(await download.path(), 'utf8'), 'flower,items\norchid,17\niris,26\n')
      assert.equal(await page.locator('#prev').isDisabled(), true)
      await page.keyboard.press('ArrowRight')
      assert.equal(await page.locator('article:visible').getAttribute('data-key'), 'graph')
      await page.keyboard.press('ArrowLeft')
      assert.equal(await page.locator('article:visible').getAttribute('data-key'), 'group')
      assert.match(await page.locator('article:visible').innerText(), /AG_>/)
      for (const [platform, theme] of [
        ['native', 'light'],
        ['mac', 'dark'],
        ['native', 'dark'],
        ['mac', 'light']
      ]) {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
        await page.locator('[data-platform="' + platform + '"]').click()
        for (const w of [320, 390, 728, 980, 981, 1240, 1600]) {
          await page.setViewportSize({ width: w, height: w === 981 ? 640 : 844 })
          for (let i = 0; i < 6; i++) {
            await tabs.nth(i).click()
            const state = await page.evaluate(async () => {
              const img = document.querySelector('#photo')
              await img.decode()
              const shot = document.querySelector('article:not([hidden])').dataset.photo
              const platform = document.querySelector('[data-platform][aria-pressed=true]').textContent
              const alt = img.alt
              const bad = [
                ...document.querySelectorAll(
                  'nav,section,header,footer,.platform,button,article,p,.example,h1,h2,a'
                )
              ]
                .filter(e => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 2)
                .map(e => e.tagName + ' ' + e.innerText.slice(0, 18))
              return {
                untranslated: /\p{Script=Han}/u.test(
                  document.querySelector('main').innerText + ' ' + img.alt
                ),
                shot,
                os: platform,
                alt,
                errors: bad,
                fit: document.documentElement.scrollWidth <= innerWidth + 1,
                ratio: img.naturalWidth / img.naturalHeight,
                width: img.naturalWidth,
                selected: document.querySelectorAll('nav button[aria-current=step]').length
              }
            })
            assert.equal(state.selected, 1)
            assert.equal(state.untranslated, !en, JSON.stringify({ w, i, state }))
            assert.ok(
              state.fit && state.width > 680 && state.ratio > 1 && state.alt.startsWith(state.os),
              JSON.stringify({ w, i, state })
            )
            assert.deepEqual(state.errors, [], JSON.stringify({ w, i, state }))
            assert.equal(state.os, platform === 'mac' ? 'Apple Silicon' : 'Windows')
            assert.equal(await tabs.nth(i).getAttribute('aria-current'), 'step')
            images.add(platform + '/' + state.shot)
            count++
            if (w === 728) {
              await page.locator('.screenshot').click()
              assert.ok(await page.locator('dialog').isVisible())
              assert.ok(
                await page.locator('#original').evaluate(async img => {
                  await img.decode()
                  return img.src === document.getElementById('photo').src
                })
              )
              await page.keyboard.press('Escape')
              assert.ok(!(await page.locator('dialog').isVisible()))
            }
          }
        }
      }
      assert.equal(images.size, en ? 24 : 12)
      await page.locator('#copy').click()
      const copied = await page.evaluate(() => window.received)
      assert.ok(
        copied.includes(download.suggestedFilename()) &&
          copied.includes(en ? 'east-review.txt' : 'east·复核 01.txt') &&
          copied.includes(en ? 'west-review.txt' : 'west·复核 01.txt') &&
          !copied.includes('/ag')
      )
      await language(en ? 'zh' : 'en').click()
      assert.equal(await page.locator('article:visible').getAttribute('data-key'), 'run')
      assert.ok((await page.locator('#task').innerText()).includes(download.suggestedFilename()))
      assert.equal(await page.locator('#csv').getAttribute('download'), download.suggestedFilename())
      await language(en ? 'en' : 'zh').click()
      assert.equal(await page.locator('#task').innerText(), copied)
      await page.evaluate(() => {
        window.blockCopy = true
      })
      await page.locator('#copy').click()
      assert.equal((await page.evaluate(() => getSelection().toString())).trim(), copied.trim())
      await page.locator('#next').click()
      assert.equal(await page.locator('article:visible').getAttribute('data-key'), 'group')
      await page.emulateMedia({ media: 'print' })
      assert.equal(await page.locator('article:visible').count(), 6)
      assert.deepEqual(errors, [])
      await page.close()
    }
    assert.equal(count, 336)
    console.log(
      JSON.stringify({
        version,
        images: images.size,
        layouts: count,
        offline: true,
        remoteRequests: 0,
        clipboard: 'stub and fallback',
        sample: true,
        print: 6,
        sha256: createHash('sha256')
          .update(await readFile(html))
          .digest('hex')
      })
    )
  } finally {
    await browser.close()
  }
} finally {
  assert.equal(dirname(folder), head)
  assert.equal(await realpath(folder), folder)
  await rm(folder, { force: false, recursive: true })
}
