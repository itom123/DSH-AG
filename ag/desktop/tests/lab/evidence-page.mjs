// The review report must be usable as an offline document on a different
// machine. Load only local files. Do not attempt sign-in, upload or inference.
import assert from 'node:assert/strict'
import { launchOffline } from './offline.mjs'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { relative, join, isAbsolute } from 'node:path'
import { stat } from 'node:fs/promises'
import { output as release } from '../../scripts/runtime.mjs'
const portable = process.argv[2] === '--archive'
const output = portable ? process.argv[3] : release

const browser = await launchOffline()
try {
  const page = await browser.newPage({
    offline: true,
    serviceWorkers: 'block',
    locale: 'zh-CN',
    reducedMotion: 'reduce'
  })
  const metrics = []
  const problems = []
  const outbound = []
  const local = address => {
    const url = new URL(address)
    if (url.protocol !== 'file:' || url.host || url.search) return false
    const name = relative(output, fileURLToPath(url))
    return name && !name.startsWith('..') && !isAbsolute(name)
  }
  page.on('pageerror', () => problems.push('page'))
  page.on('request', req => {
    if (!local(req.url())) outbound.push('external')
  })
  await page.goto(pathToFileURL(join(output, 'report.html')).href, { waitUntil: 'load' })
  const images = await page.evaluate(async () => {
    const shots = [...document.images]
    await Promise.all(
      shots.map(image => {
        image.loading = 'eager'
        return image.decode()
      })
    )
    return shots.filter(image => image.naturalWidth > 0 && image.naturalHeight > 0 && image.alt.trim()).length
  })
  assert.ok(images >= 20)
  const links = await page.evaluate(() =>
    [...document.links].map(a => ({
      address: a.href,
      hash: a.hash,
      section: a.hash ? !!document.getElementById(a.hash.slice(1)) : true
    }))
  )
  for (const { address, section, hash } of links) {
    assert.ok(local(address) && section, 'Invalid link in local report')
    if (!hash) assert.ok((await stat(fileURLToPath(address))).isFile())
  }
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    for (const width of [390, 760, 820, 1280]) {
      await page.setViewportSize({ width, height: 850 })
      const layout = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        actual: document.documentElement.scrollWidth,
        clipped: [...document.querySelectorAll('img,video,figcaption,nav,h1,h2,footer')]
          .filter(e => e.scrollWidth > e.clientWidth + 1)
          .map(e => e.localName)
      }))
      assert.ok(
        layout.actual <= layout.viewport + 1 && layout.clipped.length === 0,
        JSON.stringify({ theme, width, ...layout })
      )
      metrics.push([theme, width])
    }
  }
  const video = await page.evaluate(async () => {
    const player = document.querySelector('video')
    if (!player) return false
    if (!player.paused || player.autoplay || !player.controls || !player.muted)
      throw Error('Unexpected playback')
    await player.play()
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Playback timed out')), 8500)
      player.onended = () => {
        clearTimeout(timeout)
        resolve()
      }
    })
    return player.ended && player.duration > 1 && player.videoWidth > 0
  })
  assert.equal(
    video,
    links.some(entry => entry.address.endsWith('.mp4'))
  )
  assert.deepEqual(problems, [])
  assert.deepEqual(outbound, [])
  console.log(
    'Offline document passed',
    JSON.stringify({
      layouts: metrics,
      images,
      links: links.length,
      played: video,
      external: outbound.length
    })
  )
} finally {
  await browser.close()
}
