// Hidden native WebContentsView. Only switch this disposable, idle QA session.
// No prompts, commands with tool effects or changes to the user's defaults.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { approvalModes, approvalOrder, approvalWeight } from '../../src/approval.ts'
import { approvalNear } from '../../scripts/qa-approvals.mjs'
const trigger = () => document.querySelector('[data-slot="conversation.input.permission"] button')
const state = () => {
  const button = document.querySelector('[data-slot="conversation.input.permission"] button')
  const menu = document.querySelector('[role="menu"].ag-approval-menu')
  const measure = el => {
    const icon = el.querySelector('svg[data-ag-approval]')
    const r = el.getBoundingClientRect()
    const g = icon?.getBoundingClientRect()
    const css = getComputedStyle(el)
    const style = icon && getComputedStyle(icon)
    const label = el.querySelector(':scope >span:nth-child(2)')
    return {
      mode: icon?.dataset.agApproval,
      count: el.querySelectorAll('svg[data-ag-approval]').length,
      label: el.innerText.replace(/\s+/g, ' ').trim(),
      spoken: el.ariaLabel,
      marker: el.querySelectorAll(':scope>svg[data-icon="dsw-icon-check-outline-regular"]').length,
      current: el.getAttribute('aria-current'),
      focus: el === document.activeElement,
      fit:
        r.x >= 0 &&
        r.y >= 0 &&
        r.right <= innerWidth &&
        r.bottom <= innerHeight &&
        (!label || label.scrollWidth <= label.clientWidth + 1),
      size: [r.width, r.height],
      padding: css.padding,
      gap: css.gap,
      icon: g && [g.width, g.height],
      weight: style?.strokeWidth,
      path: icon?.querySelector('path')?.getAttribute('d'),
      visible:
        !!icon &&
        style.visibility === 'visible' &&
        style.opacity === '1' &&
        style.stroke !== 'none' &&
        icon.getBBox().width > 0,
      offset: g && [g.x - r.x, g.y + g.height / 2 - r.y - r.height / 2],
      labelLeft: label && label.getBoundingClientRect().left - r.x
    }
  }
  return {
    trigger: measure(button),
    open: button.getAttribute('aria-expanded'),
    has: button.getAttribute('aria-haspopup'),
    rows: Array.from(menu?.querySelectorAll('button[role=menuitem]') || [], measure)
  }
}
// At device scale 1 every geometry check is exact. At a forced fractional scale
// Chromium reports device-pixel layout through float32 (28 reads 28.000001907348633
// at 1.75): a reading must then round to the same device pixel. The raw readings
// go to the receipt unchanged.
function verify(current, opened, s, scale) {
  const same = (actual, expected, info) =>
    scale === 1
      ? assert.equal(actual, expected, info)
      : assert.ok(approvalNear(actual, expected, scale), info)
  const { trigger: t, rows } = s
  assert.equal(s.has, 'menu')
  assert.equal(s.open, String(opened))
  assert.equal(t.mode, current)
  assert.ok(t.spoken.endsWith(approvalModes[current].en))
  same(t.size[1], 28, JSON.stringify(t))
  assert.deepEqual(
    rows.map(r => r.mode),
    opened ? approvalOrder : []
  )
  for (const row of [t, ...rows]) {
    const info = JSON.stringify(row)
    assert.equal(row.count, 1, info)
    if (scale === 1) assert.deepEqual(row.icon, [16, 16], info)
    else assert.ok(row.icon?.length === 2 && row.icon.every(n => approvalNear(n, 16, scale)), info)
    assert.equal(row.path, approvalModes[row.mode].path, info)
    assert.equal(row.weight, approvalWeight + 'px', info)
    assert.ok(row.fit && row.visible && Math.abs(row.offset[1]) <= 0.5, info)
    if (row === t) continue
    assert.equal(row.label, approvalModes[row.mode].en + (row.mode === 'auto' ? ' EXP' : ''), info)
    assert.equal(row.marker, Number(row.mode === current), info)
    assert.equal(row.current, row.mode === current ? 'true' : null, info)
    assert.equal(row.padding, '6px 8px', info)
    assert.equal(row.gap, '6px', info)
    same(row.size[1], 34, info)
    same(row.offset[0], 8, info)
    same(row.labelLeft, rows[0].labelLeft, info)
  }
}
export async function approvals({
  app,
  product,
  click,
  press,
  snap,
  wait,
  input,
  until,
  theme,
  calls,
  frameScale
}) {
  // Size the view to 1250x769 CSS px below the shell bar. Windows sizes the window
  // and the view in whole device pixels, so at a forced fractional scale one resize
  // can land a DIP off (1251 at 1.25, 1249 at 1.75 and 2 in the 0.8.0 package runs)
  // and 769 CSS px cannot be exact at 1.25 (961.25 device rows). Correct the content
  // size, at most 3 DIP per axis, until the view is exactly 1250x769 at device scale
  // 1 and otherwise the floor or the ceiling of 1250x769 CSS px in device pixels
  // (scaledView in qa-approvals.mjs). Every attempt goes to the receipt.
  const base = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const { width, height } = win.contentView.children[0].getBounds()
    const [w, h] = win.getContentSize()
    return [w + 1250 - width, h + 769 - height]
  })
  const resize = offset =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      base.map((n, i) => n + offset[i])
    )
  // Settled once the window, its view and the renderer read the same three times running.
  const reading = async () => {
    let last,
      repeats = 0
    for (let n = 0; n < 40 && repeats < 2; n++) {
      await wait(120)
      const next = {
        ...(await app.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0]
          return { content: win.getContentSize(), view: win.contentView.children[0].getBounds() }
        })),
        ...(await product(() => ({
          css: [innerWidth, innerHeight],
          visual: [visualViewport.width, visualViewport.height],
          dpr: devicePixelRatio
        })))
      }
      repeats = JSON.stringify(next) === JSON.stringify(last) ? repeats + 1 : 0
      last = next
    }
    return { ...last, device: last.visual.map(n => Math.round(n * last.dpr)) }
  }
  const miss = r => r.device.map((n, i) => n - [1250, 769][i] * r.dpr)
  const fits = r =>
    r.dpr === 1 ? r.css[0] === 1250 && r.css[1] === 769 : miss(r).every(d => Math.abs(d) < 1)
  const offset = [0, 0]
  await resize(offset)
  await theme('light')
  const resized = [{ offset: [...offset], ...(await reading()) }]
  while (!fits(resized.at(-1)) && resized.length < 7) {
    miss(resized.at(-1)).forEach((d, i) => {
      if (Math.abs(d) >= 1) offset[i] -= Math.sign(d)
    })
    if (offset.some(n => Math.abs(n) > 3) || resized.some(r => String(r.offset) === String(offset))) break
    await resize(offset)
    resized.push({ offset: [...offset], ...(await reading()) })
  }
  // The raw attempts also reach the log, so a guard that times out keeps its evidence.
  console.log('Viewport attempts', JSON.stringify(resized))
  await until(() =>
    devicePixelRatio === 1
      ? innerWidth === 1250 && innerHeight === 769
      : [visualViewport.width, visualViewport.height].every(
          (n, i) => Math.abs(Math.round(n * devicePixelRatio) - [1250, 769][i] * devicePixelRatio) < 1
        )
  )
  const env = await product(() => ({
    viewport: [innerWidth, innerHeight],
    visual: [visualViewport.width, visualViewport.height],
    dpr: devicePixelRatio,
    lang: document.documentElement.lang,
    theme: document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
  }))
  // The view in whole device pixels, and how the harness reached it.
  env.device = env.visual.map(n => Math.round(n * env.dpr))
  env.resized = resized
  // Compare effective clients as well as the integration build revision.
  env.electron = await app.evaluate(() => process.versions.electron)
  env.version = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version
  if (process.env.AG_SHIPPED) {
    const hash = createHash('sha256')
    for (const name of ['permission-presets', 'commands', 'primitives']) {
      hash.update(
        await readFile(
          join(
            process.env.AG_SHIPPED,
            'node_modules',
            '@deepseek-ai',
            'dsh-client-ui-' + name,
            'lib',
            'client.js'
          )
        )
      )
    }
    env.clientsSHA256 = hash.digest('hex')
  }
  if (frameScale) assert.equal(env.dpr, Number(frameScale))
  assert.ok(env.lang.startsWith('en'))
  const results = [],
    gates = []
  const open = async () => {
    await click(trigger)
    await until(() => !!document.querySelector('[role=menu].ag-approval-menu'))
    // Remove hover and tooltip differences from pointer coordinates.
    await input('', [{ type: 'mouseMove', x: 320, y: 130 }])
    await wait(180)
  }
  const escape = async () => {
    await press('Escape')
    await until(
      () =>
        !document.querySelector('[role=menu].ag-approval-menu') &&
        document.activeElement ===
          document.querySelector('[data-slot="conversation.input.permission"] button')
    )
  }
  const settled = async mode => {
    await until(
      '()=>!!document.querySelector(\'[data-slot="conversation.input.permission"] button:enabled[aria-expanded="false"] svg[data-ag-approval="' +
        mode +
        '"]\')&&!document.querySelector(\'[role="dialog"]\')'
    )
    await wait(130)
  }
  await settled('workspace')
  await open()
  await press('End')
  await wait(85)
  assert.equal((await product(state)).rows.find(r => r.focus)?.mode, 'auto')
  await press('Up')
  await wait(85)
  assert.equal((await product(state)).rows.find(r => r.focus)?.mode, 'full')
  await press('Tab', ['shift'])
  await until(() => !document.querySelector('[role=menu].ag-approval-menu'))
  const choose = async (mode, key = 'Enter') => {
    await open()
    await press('Home')
    for (let i = 0; i < approvalOrder.indexOf(mode); i++) await press('Down')
    await wait(80)
    assert.equal((await product(state)).rows.find(r => r.focus)?.mode, mode)
    // An HTML button's native Enter activation needs the char phase too.
    if (key === 'Enter')
      await input('', [
        { type: 'keyDown', keyCode: 'Enter' },
        { type: 'char', keyCode: '\r' },
        { type: 'keyUp', keyCode: 'Enter' }
      ])
    else await press(key)
  }
  let current = 'workspace'
  for (const mode of approvalOrder) {
    console.log('Selecting', mode)
    await choose(mode, mode === 'ask' ? 'Tab' : 'Enter')
    if (['full', 'auto'].includes(mode)) {
      const gate = () =>
        !!document.querySelector('[role="dialog"] input[type=checkbox]:not(:checked)') &&
        !!document.querySelector('[role="dialog"] button:disabled')
      await until(gate)
      await snap('approval-' + mode + '-guard')
      await click(() =>
        [...document.querySelectorAll('[role=dialog] button')].find(b => b.innerText.trim() === 'Cancel')
      )
      await settled(current)
      await choose(mode)
      await until(gate)
      await click(() => document.querySelector('[role=dialog] label:has(input[type=checkbox])'))
      await click(() =>
        [...document.querySelectorAll('[role=dialog] button:enabled')].find(b =>
          b.innerText.trim().startsWith('Enable ')
        )
      )
      gates.push({ mode, cancelPreserved: current, confirmationRequired: true })
    }
    await settled(mode)
    current = mode
    await open()
    const opened = await product(state)
    verify(mode, true, opened, env.dpr)
    await snap('approval-' + mode + '-open')
    await escape()
    const closed = await product(state)
    verify(mode, false, closed, env.dpr)
    assert.ok(closed.trigger.focus)
    // The accessible keyboard tooltip is tested above. Capture the same
    // neutral pointer state without it obscuring the editor.
    await product(() => document.activeElement.blur())
    await snap('approval-' + mode + '-closed')
    results.push({ mode, opened, closed })
  }
  await choose('workspace')
  await settled('workspace')
  await product(() => document.querySelector('[contenteditable=true][role=textbox]').focus())
  await input('/permission')
  await until(
    () => !!document.querySelector('[role=option]') && document.body.innerText.includes('/permission')
  )
  await press('Enter')
  await until(() =>
    Array.from(document.querySelectorAll('[role=listbox] [role=option]')).some(el =>
      el.innerText.includes('Always ask')
    )
  )
  const slash = await product(() =>
    Array.from(document.querySelectorAll('[role=listbox] [role=option]'), el => ({
      mode: el.querySelector('[data-ag-approval]')?.dataset.agApproval,
      label: el.innerText
    }))
  )
  await snap('approval-command')
  assert.deepEqual(
    slash.map(r => r.mode),
    approvalOrder
  )
  await press('Escape')
  await theme('dark')
  await open()
  const dark = await product(state)
  verify('workspace', true, dark, env.dpr)
  await snap('approval-dark')
  await escape()
  const widths = results.map(r => r.opened.rows[0].size[0])
  if (env.dpr === 1) assert.equal(new Set(widths).size, 1)
  else assert.ok((Math.max(...widths) - Math.min(...widths)) * env.dpr < 0.5, String(widths))
  await theme('light')
  await click(() => document.querySelector('.ag-launcher button[aria-label="Settings"]'))
  await until(() => !!document.querySelector('[data-shortcut-modal=settings]'))
  await wait(350)
  await click(() =>
    Array.from(
      document.querySelectorAll(
        '[data-shortcut-modal=settings] button,[data-shortcut-modal=settings] [role=tab]'
      )
    ).find(b => b.innerText.trim() === 'General')
  )
  await until(() => !!document.querySelector('[data-shortcut-modal=settings] button [data-ag-approval]'))
  await product(() =>
    document
      .querySelector('[data-shortcut-modal=settings] button [data-ag-approval]')
      .closest('button')
      .scrollIntoView({ block: 'center' })
  )
  await wait(160)
  await click(() =>
    document.querySelector('[data-shortcut-modal=settings] button [data-ag-approval]').closest('button')
  )
  await until(() => !!document.querySelector('.ag-approval-menu[role=menu]'))
  const settings = (await product(state)).rows
  assert.deepEqual(
    settings.map(r => r.mode),
    approvalOrder.slice(0, 4)
  )
  assert.ok(
    settings.every(
      r => r.visible && r.fit && approvalNear(r.icon[0], 16, env.dpr) && r.label === approvalModes[r.mode].en
    )
  )
  await snap('approval-settings')
  await press('Escape')
  await until(() => !document.querySelector('.ag-approval-menu[role=menu]'))
  await press('Escape')
  await until(() => !document.querySelector('[data-shortcut-modal=settings]'))
  await click(() => document.querySelector('button[aria-label="Command graph"]'))
  await until(() => !!document.querySelector('.ag-island')?.shadowRoot?.querySelector('.graph-access'))
  await click(() => document.querySelector('.ag-island').shadowRoot.querySelector('.graph-access'))
  await until(
    () =>
      !!document
        .querySelector('.ag-island')
        .shadowRoot.querySelector('.access-menu:popover-open [data-permission=ask]:enabled')
  )
  const graph = await product(() =>
    Array.from(document.querySelector('.ag-island').shadowRoot.querySelectorAll('[data-permission]'), b => ({
      key: b.dataset.permission,
      mode: b.querySelector('svg[data-ag-approval]')?.dataset.agApproval,
      fit: b.scrollWidth <= b.clientWidth + 1 && b.offsetHeight >= 40
    }))
  )
  assert.deepEqual(
    graph.map(r => r.key),
    ['inherit', ...approvalOrder]
  )
  assert.ok(graph.slice(1).every(r => r.key === r.mode && r.fit))
  await snap('approval-graph')
  await click(() => document.querySelector('.ag-island').shadowRoot.querySelector('[data-permission=ask]'))
  await until(
    () =>
      !!document
        .querySelector('.ag-island')
        .shadowRoot.querySelector('.graph-access svg[data-ag-approval=ask]')
  )
  await snap('approval-graph-ask')
  assert.equal(calls.length, 0)
  return { env, results, gates, slash, dark, settings, graph }
}
