// The renderer measurements below use only the supplied Electron fixture.
// Reject native capture before the importing driver prepares its scratch.
import assert from 'node:assert/strict'
if (process.platform === 'win32' && process.argv.includes('--record-window'))
  throw Error('UNSUPPORTED: Windows frame capture requires isolated manual review')

export async function frameMatrix(app, tab, surface) {
  const mac = process.platform === 'darwin'
  const frame = await app.browserWindow(tab)
  const size = await frame.evaluate(win => win.getContentSize())
  const resize = async dims => {
    await frame.evaluate((win, dims) => {
      if (win.isDestroyed() || win.getOpacity() !== 0 || (process.platform === 'win32' && win.isFocusable()))
        throw Error('Window is not isolated')
      win.setContentSize(...dims)
    }, dims)
    await tab.waitForTimeout(375)
  }
  const cases = []
  const measure = async state => {
    const m = await tab.evaluate(() => {
      const bar = document.querySelector('.titlebar'),
        cap = bar.querySelector('.caption')
      const native = navigator.windowControlsOverlay
      const usable = native?.getTitlebarAreaRect()
      const rect = cap.getBoundingClientRect()
      const controls = [...cap.querySelectorAll('button')].filter(b => b.offsetWidth > 0)
      const items = [cap.querySelector('.identity'), ...controls].map(el => el.getBoundingClientRect())
      const end = Math.max(...items.map(r => r.right))
      const region = e =>
        getComputedStyle(e).getPropertyValue('app-region') ||
        getComputedStyle(e).getPropertyValue('-webkit-app-region')
      return {
        width: innerWidth,
        height: innerHeight,
        start: rect.left,
        inside: cap.scrollWidth <= cap.clientWidth + 1 && rect.right <= innerWidth + 1,
        visible: !!native?.visible,
        inset: usable ? Math.round(innerWidth - usable.right) : 0,
        clearance: usable ? Math.floor(usable.right - end) : -1,
        heightDelta: usable ? Math.abs(usable.height - rect.height) : 999,
        bar: bar.offsetHeight,
        contentEnd: Math.round(rect.right),
        count: controls.length,
        alignment: items.every(r => Math.abs((r.top + r.bottom - rect.top - rect.bottom) / 2) < 1.25),
        separate: items.every((r, i) => i === 0 || items[i - 1].right <= r.left + 1),
        fits: cap.scrollWidth <= cap.clientWidth + 1 && !!usable && rect.right <= usable.right + 1,
        drag: region(bar) === 'drag' && controls.every(e => region(e) === 'no-drag'),
        font: getComputedStyle(bar).fontSize,
        mark: cap.querySelectorAll('.caption-mark > path').length,
        animated: !!cap.querySelector('.brand [data-phase]'),
        editionVisible: (cap.querySelector('.edition')?.offsetWidth ?? 0) > 0,
        word:
          cap.querySelector('.edition')?.innerText ?? cap.querySelector('.brand .ag-glitch-text')?.ariaLabel,
        caption: getComputedStyle(cap.querySelector('.edition') ?? cap.querySelector('.identity')).fontSize
      }
    })
    const view = await app.evaluate(async ({ screen }, win) => {
      const native = win.contentView.children[0]
      if (!native?.getVisible()) return null
      const r = native.getBounds()
      const [w, h] = win.getContentSize()
      // Blink rounds layout viewports outward to whole CSS pixels.
      // The child View must still fill the parent exactly and must never
      // render less than a device pixel's worth of the intended area.
      const rendered = await native.webContents.executeJavaScript(
        '({w:innerWidth,h:innerHeight,css:devicePixelRatio})'
      )
      // Chromium returns 25.000001907... for a 25px centre at 175%.
      // Report thousandths of a CSS pixel. Keep View bounds exact.
      const panes = await native.webContents.executeJavaScript(`(()=>{
        const unit=n=>Math.round(n*1000)/1000
        function read(selector){
          return Array.from(document.querySelectorAll(selector)).map(button=>button.getBoundingClientRect())
            .filter(r=> r.width > 0 && r.x >=0 && r.right<=innerWidth+0.5)
            .map(r=>({x:unit(r.x+r.width/2),y:unit(r.y+r.height/2),w:unit(r.width),h:unit(r.height)}))[0]??null
        }
        return {left:read('[data-sidebar-toggle],[data-sidebar-opener]'),right:read('[data-sidebar-right-expand]')}
      })()`)
      const extent = win.contentView.getBounds()
      const cover = (a, b) => a >= b && a <= Math.ceil(Math.ceil(b * rendered.css) / rendered.css)
      const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor
      return {
        starts: r.y,
        width: r.width,
        height: r.height,
        scale,
        panes,
        rendered,
        extent,
        w,
        h,
        fills:
          r.x === 0 &&
          r.width === extent.width &&
          r.y + r.height === extent.height &&
          cover(rendered.w, r.width) &&
          cover(rendered.h, r.height)
      }
    }, frame)
    if (mac) {
      const traffic = await frame.evaluate(win => {
        if (win.isVisible() || win.isFocused() || win.getOpacity() > 0)
          throw Error('Expected an invisible window')
        return win.getWindowButtonPosition()
      })
      assert.ok(traffic && traffic.x === 15 && traffic.y === 18)
      // These are real BrowserWindow coordinates. The hidden test never
      // composites, photographs or pretends to draw Apple title buttons.
      m.traffic = traffic
      m.clearance = m.start - (traffic.x + 54)
      m.heightDelta = Math.abs(traffic.y + 7 - m.bar / 2)
      m.fits = m.inside
      m.inset = m.start
    }
    const result = { surface, state, ...m, view }
    console.log('Frame', JSON.stringify(result))
    assert.ok(
      (mac || m.visible) &&
        m.inset > 0 &&
        m.clearance >= 0 &&
        m.heightDelta <= 2 &&
        m.alignment &&
        m.fits &&
        m.drag &&
        m.separate
    )
    assert.ok(m.font === '14px' && m.caption === m.font)
    assert.equal(m.word, 'AG_>')
    if (surface === 'native') assert.ok(m.mark === 2 && !m.animated && m.editionVisible)
    if (surface === 'history') assert.ok(m.mark === 0 && m.animated)
    if (surface === 'native') assert.ok(view?.fills && Math.abs(view.starts - m.bar) <= 1)
    if (surface === 'native') {
      const { left, right } = view.panes
      assert.ok(
        left &&
          right &&
          left.y === right.y &&
          (left.x > 56 || left.x === 26 || left.x === 28) &&
          Math.min(left.w, left.h, right.w, right.h) >= 28
      )
    }
    if (surface === 'history') assert.ok(!view && m.count >= 3)
    cases.push(result)
  }
  try {
    for (const w of [680, 812, 968, 1250]) {
      await resize([w, w < 900 ? 604 : 770])
      await measure('normal')
    }
    if (!mac && surface === 'native') {
      // The disposable BrowserWindow is non-focusable, transparent and off
      // the taskbar. No input or controls are sent to another window.
      await frame.evaluate(win => {
        if (win.isDestroyed() || win.isFocusable() || win.getOpacity() !== 0)
          throw Error('Window is not isolated')
        win.maximize()
      })
      await tab.waitForTimeout(600)
      assert.ok(await frame.evaluate(win => win.isMaximized()))
      await measure('maximized')
      await frame.evaluate(win => win.unmaximize())
      await tab.waitForTimeout(410)
      await frame.evaluate(win => win.minimize())
      await tab.waitForTimeout(410)
      assert.ok(await frame.evaluate(win => win.isMinimized()))
      await frame.evaluate(win => win.restore())
      await tab.waitForTimeout(510)
      assert.ok(await frame.evaluate(win => !win.isDestroyed() && win.isNormal()))
      await measure('restored')
    }
  } finally {
    try {
      await resize(size)
    } finally {
      await frame.dispose()
    }
  }
  return cases
}
