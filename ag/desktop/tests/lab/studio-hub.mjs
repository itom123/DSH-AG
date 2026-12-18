// Only inspect the isolated DSH profile. Do not install anything from the
// plugin catalogue or submit a job to a model or an outside service.
import { writeFile, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { inspectDetails } from './studio-details.mjs'
export async function hub({ product, app, tab, capture, output, folder }) {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.setSkipTaskbar(true)
    win.webContents.setBackgroundThrottling(false)
    win.showInactive()
  })
  const describe = () =>
    [...document.querySelectorAll('button,a,[role=tab],[role=menuitem]')]
      .filter(b => b.getBoundingClientRect().width > 0)
      .map(e => e.ariaLabel || e.innerText?.trim() || e.title || e.dataset.state || '–')
      .map(t => t?.slice(0, 44))
  const log = async name => {
    await tab.waitForTimeout(490)
    const labels = await product(describe)
    console.log('Surface ' + name, JSON.stringify(labels))
    await capture('hub-' + name)
    await writeFile(join(output, 'hub-' + name + '.json'), JSON.stringify(labels, null, 2) + '\n')
    return labels
  }
  const key = key =>
    app.evaluate(({ BrowserWindow }, keyCode) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode })
    }, key)
  const click = async name =>
    app.evaluate(async ({ BrowserWindow }, text) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      return wc.executeJavaScript(
        '(' +
          function (label) {
            const node = [
              ...document.querySelectorAll('button,[role=button],[role=tab],[role=menuitem]')
            ].find(
              e =>
                e.getBoundingClientRect().width > 0 &&
                (e.ariaLabel?.startsWith(label) || e.innerText?.trim().startsWith(label) || e.title === label)
            )
            node?.click()
            return !!node
          } +
          ')(' +
          JSON.stringify(text) +
          ')'
      )
    }, name)
  const summary = async () => console.log('Panel', await product(() => document.body.innerText.slice(-380)))
  await log('home')
  if (process.argv.includes('--reduced'))
    await app.evaluate(async ({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      wc.debugger.attach('1.3')
      await wc.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
      })
      await wc.reload()
    })
  if (process.argv.includes('--reduced')) {
    await tab.waitForTimeout(2200)
  }
  const phases = await product(async () => {
    const start = performance.now()
    const head = document.querySelector('.ag-hero span[aria-hidden]').shadowRoot
    const logo = head.querySelector('.ag-mark'),
      word = head.querySelector('.ag-glitch-text')
    const pixel = document.querySelector('.ag-section').shadowRoot.querySelector('.ag-pixel')
    const corner = document.querySelector('.ag-section-title').shadowRoot.querySelector('.ag-glitch-text')
    const result = {
      visibility: document.visibilityState,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
      phases: [],
      synchronized: true,
      ascii: false,
      stable: true
    }
    while (performance.now() - start < 8700) {
      const phase = word.dataset.phase
      if (result.phases.at(-1) !== phase) result.phases.push(phase)
      if ([logo, pixel, corner].some(el => phase !== el.dataset.phase)) result.synchronized = false
      if (phase === 'ascii' && (!pixel.textContent || corner.textContent !== word.textContent))
        result.synchronized = false
      if (phase === 'ascii' && /[~!@#$%^]/.test(word.textContent)) result.ascii = true
      if (word.getAttribute('aria-label') !== 'AG_>') result.stable = false
      if ((result.ascii && phase === 'rest') || (result.reduced && performance.now() - start > 2600)) break
      await new Promise(resolve => setTimeout(resolve, 12))
    }
    return result
  })
  console.log('Real logo', phases)
  await writeFile(
    join(output, process.argv.includes('--reduced') ? 'ag-reduced.json' : 'ag-brand.json'),
    JSON.stringify(phases, null, 2) + '\n'
  )
  assert.ok(
    phases.synchronized && phases.stable && (phases.reduced ? phases.phases.length === 1 : phases.ascii)
  )
  if (phases.reduced) {
    await capture('hub-rest')
  } else {
    await capture('hub-wordmark')
    if (process.argv.includes('--record-brand')) {
      const { recordBrand } = await import('./studio-record.mjs')
      await recordBrand({ app, folder, output })
    }
    const size = async (width, height) => {
      await app.evaluate(
        ({ BrowserWindow }, dims) => BrowserWindow.getAllWindows()[0].setContentSize(...dims),
        [width, height]
      )
      await tab.waitForTimeout(430)
    }
    const account = await product(() => {
      const button = document.querySelector('.ag-account')
      const bdi = button.querySelector('bdi')
      const info = {
        text: bdi?.textContent,
        fits: bdi?.scrollWidth <= bdi?.clientWidth + 1,
        hint: button.title.includes('$1,234.56789012')
      }
      button.click()
      return info
    })
    console.log('AG account', account)
    assert.deepEqual(account, { text: '$1,234.57', fits: true, hint: true })
    await tab.waitForTimeout(400)
    const widths = []
    for (const [width, height] of [
      [1250, 822],
      [935, 690],
      [684, 560]
    ]) {
      if (width !== 1250) await size(width, height)
      const info = await product(() => {
        const pane = document.querySelector('.ag-settings')
        const action = pane.querySelectorAll('button')
        const box = pane.querySelector('.ag-privacy input[type=checkbox]')
        const style = getComputedStyle(box)
        const checkbox =
          box.offsetWidth === 16 &&
          box.offsetHeight === 16 &&
          (matchMedia('(forced-colors: active)').matches ||
            (style.appearance === 'none' &&
              style.borderRadius === '0px' &&
              getComputedStyle(box, '::after').content !== 'none'))
        return {
          checkbox,
          sized: pane.clientWidth > 200 && pane.scrollWidth <= pane.clientWidth + 1,
          noClippedControls: [...action].every(b => b.scrollWidth <= b.clientWidth + 1),
          fields: [...pane.querySelectorAll('select')].map(s => s.offsetHeight),
          amount: pane.querySelector('.ag-usage strong').textContent,
          separate:
            pane.innerText.includes('用量明细') &&
            pane.innerText.includes('按当前密钥统计') &&
            !pane.innerText.includes('本设备用量') &&
            pane.innerText.includes('870,254') &&
            pane.innerText.includes('1,250') &&
            !pane.innerText.includes('钱包'),
          privateLinks: [...pane.querySelectorAll('.ag-who button,.ag-usage button')].map(b => b.innerText)
        }
      })
      console.log('Profile sizing', width, info)
      if (width === 684) await capture('hub-account-narrow')
      assert.ok(info.checkbox && info.sized && info.noClippedControls && info.separate)
      assert.equal(info.amount, '$1,234.56789012')
      assert.deepEqual(info.privateLinks, ['个人资料', '站内用量'])
      assert.ok(info.fields.length === 2 && info.fields[0] === info.fields[1])
      widths.push({ width, ...info })
    }
    await size(1250, 822)
    await capture('hub-account')
    await product(() => {
      for (const b of document.querySelectorAll('.ag-settings .ag-who button,.ag-settings .ag-usage button'))
        b.click()
    })
    await tab.waitForTimeout(450)
    const destinations = await app.evaluate(({ app }) => app.testLinks)
    assert.deepEqual(destinations, ['/profile', '/usage'])
    assert.equal(
      await product(() => document.querySelector('.ag-settings [role=alert]')?.innerText ?? ''),
      ''
    )
    await writeFile(
      join(output, 'hub-account.json'),
      JSON.stringify({ account, widths, destinations }, null, 2) + '\n'
    )
    assert.ok(await click('设备与密钥'))
    const waitDevice = async () => {
      for (let n = 0; n < 70; n++) {
        if (await product(() => !!document.querySelector('.ag-dev-keys input'))) return
        await tab.waitForTimeout(100)
      }
      throw Error('Device sheet failed')
    }
    await waitDevice()
    const baseline = await product(() => {
      const el = document.querySelector('.ag-identifiers input[readonly]')
      const note = document.querySelector('.ag-identifiers input:not([readonly])')
      const aligned = el.offsetHeight === note.offsetHeight && el.offsetWidth === note.offsetWidth
      const id = el.value
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(note, '编辑工作站')
      note.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('.ag-dev-keys input').click()
      return { valid: /^[a-f0-9]{32}$/.test(id), aligned }
    })
    assert.ok(baseline.valid && baseline.aligned)
    assert.ok(await click('保存更改'))
    await tab.waitForTimeout(400)
    const summaryDevice = await product(async () => {
      const { result: r } = await window.__AG_PRODUCT__.device()
      return { local: r.remote === false, edited: r.note === '编辑工作站', paused: r.keys[0].paused }
    })
    assert.ok(summaryDevice.local && summaryDevice.edited && summaryDevice.paused)
    await capture('hub-device')
    await size(684, 560)
    const dimensions = await product(() => {
      const pane = document.querySelector('.ag-settings')
      const list = pane.querySelector('.ag-device-list')
      const actions = pane.querySelector('.ag-device-actions')
      const buttons = [...actions.querySelectorAll('button')]
      const fits = [pane, list, ...pane.querySelectorAll('button')].every(
        el => el.scrollWidth <= el.clientWidth + 1
      )
      const measurements = []
      function visible() {
        const area = pane.getBoundingClientRect()
        const dock = actions.getBoundingClientRect()
        measurements.push({
          paneBottom: Math.round(area.bottom),
          listBottom: Math.round(list.getBoundingClientRect().bottom),
          actionsTop: Math.round(dock.top),
          actionsBottom: Math.round(dock.bottom),
          viewport: innerHeight
        })
        return (
          dock.top >= list.getBoundingClientRect().bottom - 1 &&
          dock.bottom <= Math.min(area.bottom, innerHeight) &&
          buttons.every(button => {
            const { x, y, width, height } = button.getBoundingClientRect()
            return height === 32 && actions.contains(document.elementFromPoint(x + width / 2, y + height - 2))
          })
        )
      }
      const initial = visible()
      // Stress just the scroll boundary in a disposable copy of the row.
      // No group, entitlement or click handler is created by this fixture.
      const row = pane.querySelector('.ag-dev-keys li')
      const extra = Array.from({ length: 63 }, () => row.cloneNode(true))
      let scrollable = false,
        final = false
      try {
        row.parentElement.append(...extra)
        list.scrollTop = list.scrollHeight
        scrollable = list.scrollTop > 0
        final = visible()
      } finally {
        for (const node of extra) node.remove()
        list.scrollTop = 0
      }
      return { fits, initial, scrollable, final, measurements }
    })
    const { fits } = dimensions
    console.log('Device scroll and footer', dimensions)
    assert.ok(fits && dimensions.initial && dimensions.scrollable && dimensions.final)
    await capture('hub-device-narrow')
    await size(1250, 822)
    await product(() => document.querySelector('.ag-dev-keys input').click())
    assert.ok(await click('保存更改'))
    await tab.waitForTimeout(460)
    assert.ok(await product(async () => !(await window.__AG_PRODUCT__.device()).result.keys[0].paused))
    await writeFile(
      join(output, 'device-layout.json'),
      JSON.stringify({ ...baseline, ...summaryDevice, ...dimensions, resumed: true }) + '\n'
    )
    await key('Escape')
    await tab.waitForTimeout(300)
  }
  await product(() => document.querySelector('.ag-launcher button[aria-label="设置"]').click())
  await log('settings')
  if (await click('通用设置')) {
    const general = await log('general')
    assert.ok(general.includes('深色') && general.includes('编辑快捷键'))
    await click('深色')
    await tab.waitForTimeout(380)
    const response = async () => ({
      action: await product(() => {
        const nodes = [
          ...document.querySelectorAll('[data-slot="sidebar.session.action"] button[aria-label]')
        ]
        const button = nodes[0]
        if (!button) return { count: 0 }
        const style = getComputedStyle(button)
        return {
          count: nodes.length,
          background: style.backgroundColor,
          text: style.color,
          radius: style.borderTopRightRadius,
          keys: button.getAttribute('aria-keyshortcuts')
        }
      }),
      preference: await product(async () => (await window.__AG_PRODUCT__.profile()).result.theme),
      view: await product(() => document.body.hasAttribute('data-ds-dark-theme')),
      shell: await tab.evaluate(() => document.documentElement.classList.contains('dark')),
      frame: await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase()
      )
    })
    const dark = await response()
    console.log('Native theme', dark)
    assert.ok(dark.view && dark.shell && dark.preference === 'dark' && dark.frame === '#000000')
    await capture('hub-dark')
    await click('浅色')
    await tab.waitForTimeout(420)
    const light = await response()
    assert.ok(!light.view && !light.shell && light.preference === 'light' && light.frame === '#ffffff')
    console.log('Platform button', JSON.stringify({ light: light.action, dark: dark.action }))
    for (const mode of [light, dark]) {
      assert.equal(mode.action.count, 1)
      assert.equal(mode.action.radius, '0px')
      assert.equal(mode.action.text, mode.view ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)')
      assert.equal(mode.action.background, mode.view ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)')
    }
    await writeFile(join(output, 'hub-theme.json'), JSON.stringify({ light, dark }, null, 2) + '\n')
  }
  await key('Escape')
  await tab.waitForTimeout(350)
  assert.ok(await click('打开右侧边栏'))
  await log('side')
  const guide = await product(() => {
    const panel = document.querySelector('[data-sidebar-right-guide]')
    const marks = [...panel.querySelectorAll('svg')].filter(el => el.getBoundingClientRect().width)
    const entries = [
      ...panel.querySelectorAll('[data-sidebar-right-guide-entry],[class*="_moreAnchor"]>button')
    ]
    return {
      masked: marks.filter(el => getComputedStyle(el).maskImage !== 'none').length,
      total: marks.length,
      widths: entries.map(el => el.offsetWidth),
      heights: entries.map(el => el.offsetHeight)
    }
  })
  console.log('Sidebar panel grid', guide)
  assert.ok(guide.total >= 5 && guide.total === guide.masked)
  assert.ok(
    guide.heights.length === 4 && new Set(guide.heights).size === 1 && new Set(guide.widths).size === 1
  )
  await summary()
  if (await click('工作区文件')) {
    const files = await log('workspace')
    assert.ok(files.includes('counts.csv') && files.includes('receipt.txt'))
    await summary()
  }
  if (await click('新标签页')) {
    await log('tabs')
    await summary()
  }
  if (await click('新建终端')) {
    await tab.waitForTimeout(1300)
    await log('terminal')
    await summary()
    const marker = join(folder, 'cwd-test.txt')
    const mac = process.platform === 'darwin'
    const sessionHome = dirname(folder)
    const safeMarker = mac ? /^\/[a-z0-9 ./_-]+$/i : /^[a-z]:[\\a-z0-9 ._-]+$/i
    if (
      !safeMarker.test(marker) ||
      dirname(sessionHome) !== (await realpath(tmpdir())) ||
      !/^ag-shell-[a-z0-9]{6}$/i.test(basename(sessionHome)) ||
      folder !== join(sessionHome, 'Documents E') ||
      (await realpath(folder)) !== folder
    )
      throw Error('Not a test directory')
    const shell = await product(() =>
      [...document.querySelectorAll('button,[role=tab]')]
        .map(b => b.innerText)
        .find(s => /cmd\.exe|powershell|pwsh|zsh|bash/i.test(s))
    )
    const command =
      (mac ? 'pwd -P' : shell?.toLowerCase().includes('cmd.exe') ? 'echo %CD%' : '(Get-Location).Path') +
      ' > "' +
      marker +
      '"'
    await app.evaluate(async ({ BrowserWindow }, command) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      await wc.insertText(command)
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Enter' })
    }, command)
    let cwd = ''
    for (let i = 0; i < 35; i++) {
      const file = await readFile(marker).catch(() => null)
      if (file?.length) {
        cwd = file.toString(file[0] === 255 ? 'utf16le' : 'utf8').trim()
        break
      }
      await tab.waitForTimeout(100)
    }
    const correct = cwd.toLowerCase() === folder.toLowerCase()
    console.log('Isolated native terminal', shell, correct, cwd.length)
    if (!correct) await capture('hub-pty-diagnostic')
    assert.ok(correct)
    await writeFile(join(output, 'hub-pty.json'), JSON.stringify({ correct, isolated: true }) + '\n')
    console.log(
      'Terminal state',
      await product(() => [
        !!document.querySelector('.xterm'),
        document.activeElement?.tagName,
        document.activeElement?.className,
        document.querySelectorAll('iframe').length
      ])
    )
  }
  if (await click('新标签页')) {
    await tab.waitForTimeout(310)
  }
  if (await click('浏览器')) {
    const labels = await log('browser')
    assert.ok(labels.includes('前往'))
    await summary()
  }
  await key('Escape')
  await click('收起右侧边栏')
  await click('插件')
  for (let i = 0; i < 100; i++) {
    if (
      await product(() =>
        [...document.querySelectorAll('button')].some(b => b.textContent.trim() === '添加插件' && !b.disabled)
      )
    )
      break
    await tab.waitForTimeout(180)
  }
  const plugins = await log('plugins')
  assert.ok(plugins.includes('查看 终端') && plugins.includes('查看 子智能体'))
  await summary()
  if (await click('选择添加插件方式')) {
    await log('add')
    await summary()
  }
  await key('Escape')
  const inspectLogos = () =>
    product(() =>
      [...document.querySelectorAll('li[data-plugin-package],li[data-plugin-item]')].map(row => {
        const tile = row.querySelector(':scope > div:first-child > span:first-child')
        const logo = getComputedStyle(tile, '::before')
        const title = row.querySelector('button[aria-describedby]')
        const desc = title && document.getElementById(title.getAttribute('aria-describedby'))
        return {
          id: row.dataset.pluginPackage || row.dataset.pluginItem,
          sign:
            logo.maskImage.includes('data:image/svg+xml') &&
            parseFloat(logo.width) >= 22 &&
            parseFloat(logo.height) >= 22,
          square: tile.clientWidth === tile.clientHeight && getComputedStyle(tile).borderRadius === '0px',
          overflow: row.scrollWidth - row.clientWidth,
          aligned: row.clientWidth >= row.scrollWidth - 1 && row.clientHeight >= tile.offsetHeight,
          type: getComputedStyle(title).fontSize,
          hint: desc && getComputedStyle(desc).fontSize,
          size: Math.round(row.getBoundingClientRect().height)
        }
      })
    )
  const basic = (await inspectLogos()).filter(i => !i.id.startsWith('@'))
  await product(() => document.querySelector('[data-plugin-group="extensions"] button')?.click())
  await log('more')
  const extensions = await inspectLogos()
  const official = [...basic.filter(i => i.id !== 'connectors'), ...extensions]
  const missing = official.filter(i => !i.sign || !i.square || !i.aligned)
  const resize = async width => {
    await app.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 715),
      width
    )
    await tab.waitForTimeout(450)
  }
  await resize(795)
  await capture('hub-extensions-narrow')
  const compressed = await inspectLogos()
  await resize(1250)
  assert.ok(await click('返回插件'))
  await tab.waitForTimeout(300)
  await click('查看 子智能体')
  await log('subagent')
  const detail = await product(() => {
    const cell = document.querySelector(
      '[data-plugin-item-detail] [data-window-drag] > div > span:first-child'
    )
    return !!cell && getComputedStyle(cell, '::before').maskImage.includes('data:image/svg+xml')
  })
  const sections = await inspectDetails(product, resize, capture)
  const connectors = await inspectConnectors({ click, tab, product, capture })
  const failures = compressed.filter(i => !i.aligned || !i.square || !i.sign)
  await writeFile(
    join(output, 'studio-icons.json'),
    JSON.stringify({ official, compressed, detail, guide, connectors, sections }, null, 2) + '\n'
  )
  console.log('Plugin visual checks', official.length, missing.slice(0, 1), failures.slice(0, 1), detail)
  assert.deepEqual(missing, [])
  assert.deepEqual(failures, [])
  assert.ok(official.length >= 21 && detail)
  assert.equal(new Set(official.map(i => i.type)).size, 1)
  assert.ok(official.every(i => parseFloat(i.hint) >= 12))
  for (const group of [official, compressed]) {
    const heights = group.map(i => i.size)
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, heights.join(','))
  }
}

// Only enable the local catalogue in this disposable profile. No installer,
// connection, third-party account, workspace discovery or external login.
async function inspectConnectors({ click, tab, product, capture }) {
  await tab.waitForTimeout(400)
  assert.ok(await click('启用 连接器'))
  const wait = async fn => {
    for (let i = 0; i < 100; i++) {
      if (await product(fn)) return
      await tab.waitForTimeout(120)
    }
    console.log(
      'Plugin controls',
      await product(() =>
        [...document.querySelectorAll('[role=tab],button,[role=menuitem]')]
          .map(e => e.ariaLabel || e.innerText.trim())
          .filter(Boolean)
          .slice(-34)
      )
    )
    throw Error('Connector panel not ready')
  }
  await wait(() =>
    Array.from(document.querySelectorAll('button,[role=tab]')).some(
      el => el.innerText?.trim() === '连接器' && !el.closest('[data-plugin-package]')
    )
  )
  await product(() =>
    Array.from(document.querySelectorAll('button,[role=tab]'))
      .find(el => el.innerText?.trim() === '连接器' && !el.closest('[data-plugin-package]'))
      .click()
  )
  await wait(
    () =>
      document.querySelectorAll('[data-connector]').length === 7 &&
      !!document.querySelector('[data-connector=feishu]>div:nth-child(2)>button')
  )
  await tab.waitForTimeout(460)
  const figures = await product(() => {
    const rows = [...document.querySelectorAll('[data-connector]')]
    const marks = rows.map(
      row => getComputedStyle(row.querySelector(':scope>span:first-child'), '::before').maskImage
    )
    return {
      count: rows.length,
      distinct: new Set(marks).size,
      drawn: marks.every(m => m.includes('data:image/svg+xml')),
      heights: rows.map(row => row.offsetHeight),
      aligned: rows.every(
        row => row.scrollWidth <= row.clientWidth + 1 && getComputedStyle(row).borderRadius === '0px'
      ),
      buttons: rows.filter(row => row.querySelector(':scope>div:last-child>button')?.offsetHeight >= 32)
        .length
    }
  })
  console.log('Connector rows', figures)
  await capture('hub-connectors')
  assert.ok(
    figures.count === 7 &&
      figures.distinct === 7 &&
      figures.drawn &&
      figures.aligned &&
      new Set(figures.heights).size === 1
  )
  await product(() => document.querySelector('[data-connector=feishu]>div:nth-child(2)>button').click())
  await wait(() => !!document.querySelector('[data-connector-page=feishu]'))
  figures.detail = await product(() => {
    const tile = document.querySelector('[data-connector-page=feishu]>div:first-child>span:first-child')
    return (
      tile.offsetHeight === tile.offsetWidth &&
      getComputedStyle(tile, '::before').maskImage.includes('data:image/svg+xml')
    )
  })
  assert.ok(figures.detail)
  return figures
}
