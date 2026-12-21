import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { desktopIdentity } from '../../src/branding.ts'

export async function branding({
  app,
  tab,
  product,
  send,
  until,
  output,
  capture,
  restart,
  baseline,
  calls,
  customer
}) {
  const identity = desktopIdentity(!customer)
  assert.ok(!customer || !baseline)
  const frame = async (instance, label) => {
    const { app, tab } = instance
    const info = await app.evaluate(({ app, BrowserWindow, Menu }) => {
      const win = BrowserWindow.getAllWindows()[0]
      return {
        name: app.getName(),
        title: win.getTitle(),
        about: app.testAbout,
        callback: app.testCallback,
        stable:
          app.getPath('sessionData') === app.getPath('userData') &&
          app.getPath('userData').endsWith(app.getName()),
        menu: Menu.getApplicationMenu()?.items[0]?.label
      }
    })
    const dom = await tab.evaluate(async () => {
      await document.fonts.ready
      const caption = document.querySelector('.caption')
      const word = caption.querySelector('.edition')
      return {
        title: document.title,
        word: word?.innerText,
        single: caption.querySelectorAll('.edition,.brand').length === 1,
        width: word?.getBoundingClientRect().width,
        fits: caption.scrollWidth <= caption.clientWidth + 1,
        language: document.documentElement.lang,
        account: !!(await window.ag.send({ type: 'state' })).account
      }
    })
    const clip = await tab.locator('.titlebar').boundingBox()
    await writeFile(join(output, 'en-screen-brand-' + label + '.png'), await tab.screenshot({ clip }))
    assert.ok(info.stable && info.name === identity.internal && dom.account && dom.language === 'en-GB')
    if (!baseline || label !== 'previous') {
      assert.equal(info.title, customer ? 'AG_>' : 'AG_> · Local review')
      assert.equal(info.about, identity.display)
      if (process.platform === 'darwin') assert.equal(info.menu, identity.display)
      assert.equal(dom.title, 'AG_>')
      assert.equal(dom.word, 'AG_>')
      assert.ok(dom.single && dom.width > 28 && dom.fits, JSON.stringify(dom))
    } else assert.equal(dom.title, desktopIdentity(false).internal)
    return { ...info, ...dom, windowTitle: info.title }
  }
  const previous = await frame({ app, tab }, 'previous')
  if (!baseline) assert.equal(previous.callback, true)
  await send('remember')
  await until(
    () =>
      document.body.innerText.includes('Received-remember') &&
      !!document.querySelector('[data-row-key^="session:"]')
  )
  await until(
    () =>
      !!document.querySelector('button[aria-label="Send message"]') &&
      !document.querySelector('[data-row-key][aria-selected="true"] [data-state="ongoing"]')
  )
  await tab.waitForTimeout(450)
  const saved = await product(
    () => document.querySelector('[aria-selected="true"][data-row-key^="session:"]').dataset.rowKey
  )
  const current = await restart()
  await until('()=>!!document.querySelector(\'[data-row-key="' + saved + '"]\')')
  await product('()=>document.querySelector(\'[data-row-key="' + saved + '"]\').click()')
  await until(() => document.body.innerText.includes('Received-remember'))
  assert.ok(await product(() => !document.body.innerText.includes('Stopped')))
  assert.equal(calls.filter(c => !c.title).length, 1)
  await capture('screen-brand-history')
  const wide = await frame(current, 'wide')
  await current.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(670, 540))
  await current.tab.waitForTimeout(540)
  const narrow = await frame(current, 'narrow')
  return { baseline, previous, wide, narrow, restoredSession: true, newLogins: 0 }
}
