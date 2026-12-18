import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkToolbar } from './studio-toolbar.mjs'

function methods({ app, tab, product, capture }) {
  const key = keyCode =>
    app.evaluate(({ BrowserWindow }, code) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: code })
    }, keyCode)
  async function until(f, limit = 55) {
    for (let i = 0; i < limit; i++) {
      if (await product(f)) return
      await tab.waitForTimeout(135)
    }
    await capture('locale-failed')
    console.log(
      'Missing UI',
      f.toString().slice(0, 132),
      await product(() => document.body.innerText.slice(-420))
    )
    throw Error('Language check')
  }
  const snap = async name => {
    await tab.waitForTimeout(380)
    const diag = await product(() => {
      const root = document.querySelector('.ag-island')?.shadowRoot ?? document
      const all = [
        ...root.querySelectorAll('button,[role="menuitem"],[role="tab"],a,.ag-cut,input,select,output')
      ]
      const painted = all.filter(el => el.checkVisibility() && el.offsetWidth > 1)
      const han =
        (document.body.innerText + ' ' + (root.host ? root.textContent.slice(-320) : '')).match(
          /[\u3400-\u9FFF]+/g
        ) ?? []
      const clipped = painted
        .filter(
          el =>
            el.scrollWidth > el.clientWidth + 3 &&
            el.innerText?.length &&
            getComputedStyle(el).textOverflow !== 'ellipsis' &&
            !el.matches('select')
        )
        .map(el => [el.innerText.trim().slice(0, 30), el.clientWidth, el.scrollWidth])
        .slice(0, 8)
      return { lang: document.documentElement.lang, han: [...new Set(han)].slice(0, 16), clipped }
    })
    console.log('Surface', name, JSON.stringify(diag))
    await capture('locale-' + name)
    return diag
  }
  const resize = async (w, h) => {
    await app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
      [w, h]
    )
    await tab.waitForTimeout(320)
  }
  const click = async label => {
    const ok = await app.evaluate(async ({ BrowserWindow }, value) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      return wc.executeJavaScript(
        '(' +
          function (text) {
            const el = [
              ...document.querySelectorAll(
                'button,[role="button"],[role="tab"],[role="menuitem"],[role="menuitemradio"]'
              )
            ].find(e => e.offsetWidth && [e.ariaLabel, e.innerText?.trim(), e.title].includes(text))
            el?.click()
            return !!el
          } +
          ')(' +
          JSON.stringify(value) +
          ')'
      )
    }, label)
    if (!ok) {
      await snap('failed')
      console.log(
        'Buttons',
        await product(() =>
          Array.from(
            document.querySelectorAll('button,[role=tab],[role=menuitem]'),
            e => e.innerText || e.ariaLabel
          )
            .filter(Boolean)
            .slice(-25)
        )
      )
    }
    assert.ok(ok, 'Button ' + label)
    await tab.waitForTimeout(350)
  }
  return { key, until, snap, resize, click }
}

export async function exercise(args) {
  const { app, product, output, tab, graphSteps } = args
  const { key, until, snap, resize, click } = methods(args)
  const traces = {}
  const photo = async name => {
    traces[name] = await snap(name)
  }
  await until(() => !!document.querySelector('.ag-context button'))
  await photo('home')
  await checkToolbar(args)
  await product(() => document.querySelector('.ag-account').click())
  await until(() => !!document.querySelector('.ag-settings .ag-account-pages'))
  await photo('profile')
  await click('Devices and keys')
  await photo('devices')
  await resize(905, 670)
  await photo('devices-mid')
  await resize(696, 562)
  await photo('devices-small')
  // The narrow strip and the 1024px rail must both show every section name whole.
  for (const width of [670, 693, 733, 767, 1024]) {
    await resize(width, 562)
    if (width === 670) await photo('settings-minimum')
    assert.ok(
      await product(() => {
        const list = document.querySelector('[data-shortcut-modal=settings] >nav>div')
        return (
          !!list &&
          list.children.length >= 5 &&
          list.scrollWidth <= list.clientWidth + 1 &&
          Array.from(list.children).every(
            button =>
              button.scrollWidth <= button.clientWidth + 1 &&
              button.lastElementChild.scrollWidth <= button.lastElementChild.clientWidth + 1
          )
        )
      }),
      'Native settings navigation at ' + width
    )
  }
  await resize(1250, 822)
  await key('Escape')
  await until(() => !document.querySelector('.ag-settings'))
  await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(
      'Draft-43 • leave this unsent'
    )
  )
  await product(() => document.querySelector('.ag-launcher button[aria-label="Settings"]').click())
  await tab.waitForTimeout(520)
  await click('Orchestration')
  await photo('routes')
  await click('General')
  await photo('general')
  await click('English')
  await photo('options')
  await click('中文')
  await until(
    () => document.documentElement.lang.startsWith('zh') && document.body.innerText.includes('指挥模式')
  )
  assert.equal(await tab.evaluate(() => window.ag.language()), 'zh')
  await photo('chinese')
  await key('Escape')
  await until(() => !document.querySelector('[data-shortcut-modal=settings]'))
  await product(() => document.querySelector('[data-slot="conversation.input.permission"] button').click())
  await until(() => document.body.innerText.includes('每次询问'))
  await photo('modes-zh')
  await key('Escape')
  await product(() => document.querySelector('.ag-launcher button[aria-label="设置"]').click())
  await tab.waitForTimeout(420)
  await click('通用设置')
  await click('中文')
  await click('English')
  await until(
    () => document.documentElement.lang.startsWith('en') && document.body.innerText.includes('Orchestration')
  )
  assert.equal(await tab.evaluate(() => window.ag.language()), 'en')
  await click('Dark')
  await until(() => document.body.hasAttribute('data-ds-dark-theme'))
  await key('Escape')
  await until(() => !!document.querySelector('[contenteditable=true][role=textbox]'))
  assert.match(
    await product(() => document.querySelector('[contenteditable=true][role=textbox]').innerText),
    /Draft-43/
  )
  await photo('draft')
  await product(() => document.querySelector('.ag-pressure').click())
  await until(() => !!document.querySelector('.ag-tuning'))
  await photo('context-dark')
  assert.equal(await product(() => document.querySelector('.ag-tuning select').disabled), true)
  await resize(732, 550)
  await photo('context-small')
  await product(() => document.querySelector('.ag-tuning header button').click())
  await resize(1250, 822)
  await click('Session and global memory')
  await until(() => !!document.querySelector('.ag-island')?.shadowRoot?.querySelector('dialog[open]'))
  await photo('memory')
  await key('Escape')
  await until(() => !document.querySelector('.ag-island'))
  await product(() => document.querySelector('[data-slot="conversation.input.permission"] button').click())
  await until(() => document.body.innerText.includes('Always ask'))
  await photo('permission')
  await product(() =>
    [...document.querySelectorAll('[role="menuitem"],[role="menuitemradio"],span,div')]
      .filter(e => e.textContent.trim() === 'Always ask')
      .at(-1)
      .click()
  )
  await until(() =>
    document
      .querySelector('[data-slot="conversation.input.permission"] button')
      ?.ariaLabel?.includes('Always ask')
  )
  await checkToolbar({ ...args, ask: true })
  await photo('ask')
  await product(() => document.querySelector('.ag-launcher button[aria-label="Settings"]').click())
  await tab.waitForTimeout(500)
  await click('General')
  await click('Light')
  await key('Escape')
  await tab.waitForTimeout(380)
  const opening = performance.now()
  await click('Plugins')
  await until(() => document.querySelectorAll('[data-plugin-package],[data-plugin-item]').length >= 5, 380)
  console.log('Plugin list ready', Math.round(performance.now() - opening), 'ms')
  await photo('plugins')
  await key('Escape')
  assert.equal(graphSteps.length, 0)
  await writeFile(join(output, 'en-surfaces.json'), JSON.stringify(traces, null, 2) + '\n')
  console.log('Native English, Chinese, theme, drafting and English toolbar verified')
}
export async function restore(args) {
  const { tab, product } = args
  const { snap, until } = methods(args)
  await until(
    () => document.documentElement.lang.startsWith('en') && document.body.innerText.includes('Always ask')
  )
  assert.equal(await tab.evaluate(() => window.ag.language()), 'en')
  await until(() =>
    document.querySelector('[contenteditable=true][role=textbox]')?.innerText.includes('Draft-43')
  )
  await snap('restored')
}
