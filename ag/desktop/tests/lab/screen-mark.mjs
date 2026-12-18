import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { AG_MARK_A, AG_MARK_G } from '../../../frontend/src/components/brand/agMark.ts'

const geometry = () => {
  const element = document.querySelector('.caption-mark')
  const label = document.querySelector('.caption .edition')
  const box = element.getBoundingClientRect(),
    text = label.getBoundingClientRect(),
    bar = document.querySelector('.titlebar').getBoundingClientRect()
  const transform = element.getScreenCTM()
  const art = element.getBBox()
  const { x, y } = new DOMPoint(art.x, art.y).matrixTransform(transform)
  const { x: right, y: bottom } = new DOMPoint(art.x + art.width, art.y + art.height).matrixTransform(
    transform
  )
  const style = getComputedStyle(element)
  return {
    dpr: devicePixelRatio,
    viewport: innerWidth,
    width: box.width,
    height: box.height,
    viewBox: element.getAttribute('viewBox'),
    flex: style.flexShrink,
    overflow: style.overflow,
    path: [...element.querySelectorAll('path')].map(p => p.getAttribute('d')),
    ink: { x, y, right, bottom },
    sx: transform.a,
    sy: transform.d,
    pad: [x - box.left, box.right - right, y - box.top, box.bottom - bottom],
    clearance: text.x - right,
    title: label.innerText,
    header: bar.height
  }
}
export async function mark({
  app,
  tab,
  product,
  wait,
  resizeSidebar,
  click,
  output,
  frameScale,
  theme,
  capture
}) {
  const results = []
  const read = async name => {
    const m = await tab.evaluate(geometry)
    assert.deepEqual(m.path, [AG_MARK_A, AG_MARK_G])
    delete m.path
    const id = 'mark-' + (frameScale ? Number(frameScale) * 100 : 'default') + '-' + name
    const shot = await tab.screenshot({ clip: { x: 0, y: 0, width: 265, height: Math.floor(m.header) } })
    await writeFile(join(output, 'en-screen-' + id + '.png'), shot)
    const raster = await app.evaluate(
      ({ nativeImage }, { png, ink, k }) => {
        const img = nativeImage.createFromBuffer(Buffer.from(png, 'base64'))
        const buf = img.toBitmap()
        const { width, height } = img.getSize()
        let minX = width,
          minY = height,
          maxX = -1,
          maxY = -1
        const light = buf[0] > 128
        for (
          let y = Math.max(0, Math.floor((ink.y - 4) * k));
          y < Math.min(height, Math.ceil((ink.bottom + 4) * k));
          y++
        ) {
          for (let x = Math.round((ink.x - 4) * k); x < Math.round((ink.right + 4) * k); x++) {
            const i = (x + y * width) * 4
            if (!buf[i + 3] || buf[i] > 128 === light) continue
            minX = Math.min(minX, x)
            minY = Math.min(minY, y)
            maxX = Math.max(maxX, x)
            maxY = Math.max(maxY, y)
          }
        }
        return {
          scale: k,
          inkWidth: maxX - minX + 1,
          inkHeight: maxY - minY + 1,
          light,
          left: minX - ink.x * k,
          right: maxX + 1 - ink.right * k,
          top: minY - ink.y * k,
          bottom: maxY + 1 - ink.bottom * k
        }
      },
      { png: shot.toString('base64'), ink: m.ink, k: m.dpr }
    )
    const sidebar = await product(() => ({
      panel:
        document.querySelector('[data-shortcut-modal=sidebar]')?.getBoundingClientRect().width ??
        parseFloat(document.querySelector('[data-side=sidebar]')?.style.left),
      drawer: !!document.querySelector('[data-sidebar-drawer]')
    }))
    assert.equal(m.viewBox, '-8 -8 213.53 116')
    assert.ok(m.flex === '0' && m.title === 'AG_>' && m.clearance >= 9)
    assert.ok(
      m.pad.every(n => n > 1.38 && n < 1.6),
      JSON.stringify(m)
    )
    assert.ok(Math.abs(m.sx - m.sy) < 0.00001 && Math.abs(m.sx - 0.18) < 0.0002)
    assert.equal(sidebar.panel, name.endsWith('minimum') ? 264 : 280)
    assert.equal(sidebar.drawer, name.startsWith('narrow'))
    assert.equal(raster.light, name !== 'dark')
    if (frameScale) {
      const zoom = name === 'zoom-out' ? 0.8 : name === 'zoom-in' ? 1.25 : 1
      assert.ok(Math.abs(m.dpr - Number(frameScale) * zoom) < 0.01)
    }
    assert.ok(
      ['left', 'right', 'top', 'bottom'].every(edge => Math.abs(raster[edge]) <= 1.25),
      JSON.stringify({ name, raster })
    )
    assert.ok(raster.inkWidth > 0 && raster.inkHeight > 0)
    if ((!frameScale || frameScale === '1.5') && !name.startsWith('zoom'))
      await capture('screen-' + id + '-workspace')
    results.push({ id, ...m, sidebar, raster })
  }
  const resize = async (width, zoom = 1) => {
    await app.evaluate(
      ({ BrowserWindow }, { width, zoom }) => {
        const win = BrowserWindow.getAllWindows()[0]
        win.webContents.setZoomFactor(zoom)
        win.setContentSize(width, width < 800 ? 540 : 822)
      },
      { width, zoom }
    )
    await wait(450)
  }
  // Windows can clamp the initial window to a smaller work area when
  // running unattended. Start the normal case at its declared width.
  await resize(1250)
  await theme('light')
  await read('normal-default')
  await resizeSidebar(264)
  await read('normal-minimum')
  await resize(670)
  await click(() => document.querySelector('[data-sidebar-opener]'))
  await wait(450)
  await read('narrow-minimum')
  await resize(1250)
  await resizeSidebar(280)
  await resize(670)
  await click(() => document.querySelector('[data-sidebar-opener]'))
  await wait(450)
  await read('narrow-default')
  await resize(1250, 0.8)
  await read('zoom-out')
  await resize(1250, 1.25)
  await read('zoom-in')
  await resize(1250)
  await theme('dark')
  await read('dark')
  return results
}
