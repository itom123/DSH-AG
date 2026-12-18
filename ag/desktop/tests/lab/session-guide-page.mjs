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
    ? join(process.argv[3], 'sessions.html')
    : join(root, '../output/AG-Desktop-' + version + '-sessions.html')
const head = await realpath(tmpdir())
const folder = await mkdtemp(join(head, 'ag-sessions-guide-'))
try {
  assert.equal(await realpath(folder), folder)
  const html = join(folder, 'AG 会话 · Sessions.html')
  await copyFile(source, html)
  const address = pathToFileURL(html).href
  const browser = await launchOffline()
  try {
    const page = await browser.newPage({
      offline: true,
      locale: 'zh-CN',
      serviceWorkers: 'block',
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true
    })
    const errors = []
    page.on('pageerror', e => errors.push(e.name))
    page.on('request', r => {
      if (r.url() !== address && !r.url().startsWith('data:')) errors.push('non-local request')
    })
    page.setDefaultTimeout(7000)

    await page.goto(address)
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN')
    const photos = new Set()
    const chapters = page.locator('#chapters button')
    const total = await chapters.count()
    assert.equal(total, 12)
    assert.equal(await page.locator('#jump option').count(), total)
    let count = 0
    for (const width of [320, 390, 680, 960, 1024, 1280, 1630]) {
      await page.setViewportSize({ width, height: width <= 680 ? 780 : 870 })
      await page.emulateMedia({
        colorScheme: width === 320 || width === 680 || width === 1024 ? 'dark' : 'light'
      })
      for (const os of ['native', 'mac']) {
        await page.locator('[data-platform="' + os + '"]').click()
        assert.equal(await page.locator('#platform [aria-pressed=true]').getAttribute('data-platform'), os)
        for (const language of ['0', '1']) {
          await page.locator('[data-language="' + language + '"]').click()
          const lang = language === '1' ? 'en' : 'zh-CN'
          for (let i = 0; i < total; i++) {
            if (width > 960) await chapters.nth(i).click()
            else await page.locator('#jump').selectOption({ index: i })
            const frame = await page.evaluate(async () => {
              const $ = id => document.getElementById(id)
              const img = $('shot')
              await img.decode()
              const key = img.src.length + '-' + img.src.slice(1024, 1216) + '-' + img.src.slice(-512, -256)
              const copy = ['title', 'body', 'topic', 'more', 'privacy', 'caption', 'prev', 'next'].map(
                name => $(name).textContent
              )
              const overflow = [
                ...document.querySelectorAll('main,header,figure,section,.foot,button,p,h1,h2')
              ]
                .filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
                .map(e => e.id || e.className || e.tagName)
              return {
                key,
                width: img.naturalWidth,
                lang: document.documentElement.lang,
                step: $('jump').selectedIndex,
                selected: [...document.querySelectorAll('nav button')].indexOf(
                  document.querySelector('[aria-current=step]')
                ),
                prev: $('prev').disabled,
                next: $('next').disabled,
                missing: copy.some(x => !x),
                han: copy.some(x => /\p{Script=Han}/u.test(x)),
                overflow,
                delta: document.documentElement.scrollWidth - innerWidth,
                platform: $('caption').textContent,
                hash: location.hash,
                nav: $('jump').value
              }
            })
            assert.equal(frame.lang, lang)
            assert.ok(frame.width >= 650)
            assert.equal(frame.step, i)
            assert.equal(frame.selected, i)
            assert.equal(frame.prev, i === 0)
            assert.equal(frame.next, i === total - 1)
            assert.equal(frame.missing, false)
            assert.equal(frame.han, lang !== 'en')
            assert.ok(frame.platform.startsWith(os === 'mac' ? 'Mac' : 'Windows'))
            assert.equal(frame.hash, '#' + frame.nav)
            assert.deepEqual(frame.overflow, [], [width, lang, frame.nav, frame.overflow].join(' / '))
            assert.equal(frame.delta, 0)
            if (
              process.argv.includes('--capture') &&
              [390, 1024, 1280].includes(width) &&
              i === (os === 'mac' ? 7 : 0)
            ) {
              await page.evaluate(() => window.scrollTo(0, 0))
              await page.screenshot({
                path: join(root, '.tmp-native', 'walkthrough-' + os + '-' + language + '-' + width + '.png'),
                fullPage: true
              })
            }
            photos.add(frame.key)
            count++
          }
        }
      }
    }
    assert.equal(photos.size, total * 4)
    await page.locator('#prev').click()
    assert.equal(await page.locator('#jump').inputValue(), 'local')
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.locator('#jump').inputValue(), 'preview')
    await page.locator('#inspect').click()
    assert.ok(await page.locator('#detail').isVisible())
    assert.equal(
      await page.evaluate(() => document.getElementById('zoom').src === document.getElementById('shot').src),
      true
    )
    await page.keyboard.press('ArrowLeft')
    assert.equal(await page.locator('#jump').inputValue(), 'preview')
    await page.keyboard.press('Escape')
    assert.ok(await page.locator('#detail').isHidden())
    await page.reload()
    assert.equal(await page.locator('#jump').inputValue(), 'preview')
    await page.emulateMedia({ media: 'print' })
    assert.ok(await page.locator('#shot').isVisible())
    assert.deepEqual(errors, [])
    console.log(
      JSON.stringify({
        version,
        offline: true,
        layouts: count,
        images: photos.size,
        languages: ['en', 'zh'],
        systems: ['win', 'mac'],
        remoteRequests: 0,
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
