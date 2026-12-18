import assert from 'node:assert/strict'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { appearanceCheck } from '../../scripts/qa-appearance.mjs'
import { readPng } from '../../scripts/qa-approvals.mjs'
import { customerScratch } from '../../scripts/qa-customer.mjs'
import { bounded, running } from './owned-process.mjs'
import { completionFor } from './playwright-owner.cjs'
import { takeAppearanceStart } from './screen-launch.mjs'
const signIns = [],
  loaders = []
const label = dark => (dark ? 'dark' : 'light')
const frame = async (tab, output, name, extra = {}) =>
  writeFile(join(output, 'en-screen-appearance-' + name + '.png'), await tab.screenshot(extra), {
    flag: 'wx'
  })

// One disposable driver. Only the dark restore's actual page and fourth
// creation are eligible for the two native icon pairs. The screen owner
// independently joins each shutdown before permitting the next launch.
const starts = []
let restored
function observeStart(app, tab, phase) {
  if (process.platform !== 'win32') return
  const child = app.process()
  assert.equal(phase, ['login-light', 'login-dark', 'loading-light', 'loading-dark'][starts.length])
  assert.ok(running(child) && !tab.isClosed())
  const done = completionFor(child)
  assert.ok(!starts.some(s => s.child === child || s.app === app || s.tab === tab || s.done === done))
  const checkArt = takeAppearanceStart(phase)
  starts.push({ app, tab, child, done, checkArt })
  if (starts.length === 4) restored = starts.at(-1)
}

// Override the Electron process only, never an OS preference. This also
// exercises the login state before this profile has any authorization.
export async function loginAppearance({ app, tab, output }, name) {
  observeStart(app, tab, 'login-' + name)
  const apply = choice =>
    app.evaluate(({ nativeTheme }, v) => {
      nativeTheme.themeSource = v
      nativeTheme.emit('updated')
    }, choice)
  await apply(name)
  await tab.waitForFunction(
    dark =>
      document.documentElement.classList.contains('dark') === dark &&
      document.querySelector('.entry .ag-mark')?.dataset.phase === 'rest',
    name === 'dark'
  )
  const sample = await tab.evaluate(() => {
    const color = (css, property = 'color') => getComputedStyle(document.querySelector(css))[property]
    return {
      mark: color('.entry .ag-mark .ag-mark-glyph', 'fill'),
      caption: color('.identity .ag-mark'),
      paper: color('body', 'backgroundColor'),
      cover: color('.cover'),
      coverPaper: color('.cover', 'backgroundColor')
    }
  })
  signIns.push({ name, ...sample })
  await frame(tab, output, 'login-' + name)
  await apply('system')
}
async function loadingAppearance({ app, tab, output }, name) {
  try {
    observeStart(app, tab, 'loading-' + name)
    await tab.waitForFunction(
      () => document.querySelector('.start.native-loading .ag-mark')?.dataset.phase === 'rest'
    )
    const sample = await tab.evaluate(() => ({
      mark: getComputedStyle(document.querySelector('.start.native-loading .ag-mark-glyph')).fill,
      caption: getComputedStyle(document.querySelector('.identity .ag-mark')).color,
      paper: getComputedStyle(document.body).backgroundColor
    }))
    loaders.push({ name, ...sample })
    await frame(tab, output, 'loading-' + name)
  } finally {
    await app.evaluate(({ app }) => app.testBrand.continueLoading())
  }
}
// These four exclusive scratch files are outside the origin frame allowlist.
// A replay of shellFrames alone does not authenticate the artwork bytes.
async function windowIcons(app, tab, output, dark, customerSet, { body, host }) {
  assert.ok(body.theme === 'dark' && host.packaged === true && host.simulated === true)
  assert.ok(host.background === '#000000' && host.integrated === dark)
  assert.equal(host.icon, dark ? 'ag-dark.ico' : 'ag.ico')
  const check = () => {
    assert.ok(restored?.app === app && restored.tab === tab && !tab.isClosed())
    const child = app.process()
    assert.ok(child === restored.child && running(child) && completionFor(child) === restored.done)
  }
  assert.equal(output, join(import.meta.dirname, '../..', customerSet ? customerScratch : '.tmp-native'))
  assert.equal(await realpath(output), output)
  const limit = request => bounded(request, 5000, 'Unconfirmed window artwork')
  check()
  const target = await limit(app.browserWindow(tab))
  const icons = []
  try {
    for (const [size, kind] of ['small', 'large'].entries()) {
      check()
      const confirm = restored.checkArt(dark, size)
      const { png, ...sample } = await limit(
        app.evaluate(({ app }, { target, dark, size }) => app.testBrand.windowIcon(target, dark, size), {
          target,
          dark,
          size
        })
      )
      check()
      assert.ok(typeof png === 'string' && png.length > 0 && png.length <= 512 * 1024)
      const bytes = Buffer.from(png, 'base64')
      const file = join(output, 'window-art-' + label(dark) + '-' + kind + '.png')
      await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
      const stat = await lstat(file)
      assert.ok(
        stat.isFile() &&
          stat.nlink === 1 &&
          stat.size === bytes.length &&
          (await readFile(file)).equals(bytes)
      )
      assert.ok(
        bytes.toString('base64') === png &&
          bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND'
      )
      assert.deepEqual(readPng(bytes), { width: sample.width, height: sample.height })
      assert.ok(sample.width === sample.height && sample.width >= 16 && sample.width <= 256)
      if (size) assert.ok(icons[0].width <= sample.width)
      icons.push({ ...sample, label: kind, sha256: createHash('sha256').update(bytes).digest('hex') })
      check()
      confirm()
    }
  } finally {
    await limit(target.dispose())
  }
  check()
  return icons
}
const measure = () => {
  const hero = document.querySelector('.ag-hero span[aria-hidden]').shadowRoot.querySelector('svg.ag-mark')
  const word = document.querySelector('.ag-section-title').shadowRoot.querySelector('.ag-glitch-text')
  const glyph = hero.querySelector('.ag-mark-glyph')
  return {
    theme: document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light',
    hero: getComputedStyle(hero).color,
    glyph: glyph && getComputedStyle(glyph).fill,
    word: getComputedStyle(word).color,
    phase: hero.dataset.phase,
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    paper: getComputedStyle(document.body).getPropertyValue('--ag-paper').trim(),
    visible: hero.getBoundingClientRect().height > 24 && word.getBoundingClientRect().width > 16
  }
}
const caption = () => {
  const mark = document.querySelector('.caption-mark'),
    style = getComputedStyle(mark)
  return {
    mark: style.fill,
    paper: getComputedStyle(document.body).backgroundColor,
    visible: mark.getBoundingClientRect().height >= 18,
    viewBox: mark.getAttribute('viewBox')
  }
}

export async function appearance({
  app,
  tab,
  product,
  output,
  restart,
  snap,
  calls,
  until,
  wait,
  customerSet
}) {
  const records = {}
  const shellFrames = {}
  const read = async (name, dark, capture = false) => {
    // Keep the shared animated wordmark at rest for an unambiguous sample.
    if (name === 'system' || name.endsWith('-launch'))
      await app.evaluate(async ({ BrowserWindow }) => {
        const d = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.debugger
        if (!d.isAttached()) d.attach('1.3')
        await d.sendCommand('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
        })
      })
    await until(
      '()=>document.body.hasAttribute("data-ds-dark-theme")===' +
        dark +
        '&&document.querySelector(".ag-hero span[aria-hidden]")?.shadowRoot?.querySelector(".ag-mark")?.dataset.phase==="rest"'
    )
    await tab.waitForFunction(
      dark =>
        document.documentElement.classList.contains('dark') === dark &&
        !!document.querySelector('.caption-mark'),
      dark
    )
    const body = await product(measure)
    const front = await tab.evaluate(caption)
    const host = await app.evaluate(({ app, nativeTheme, BrowserWindow }) => ({
      integrated: nativeTheme.shouldUseDarkColorsForSystemIntegratedUI,
      effective: nativeTheme.shouldUseDarkColors,
      simulated: app.testBrand.simulated,
      background: BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase(),
      icon: app.testBrand.calls.at(-1),
      about: app.testBrand.about,
      packaged: app.isPackaged,
      dockAvailable: app.testBrand.dockAvailable,
      relaunch: app.testBrand.relaunch
    }))
    records[name] = { body, front, host }
    if (capture) {
      await frame(tab, output, name + '-caption', {
        clip: { x: 0, y: 0, width: Math.floor(await tab.evaluate(() => innerWidth)), height: 50 }
      })
      await snap('appearance-' + name)
    }
  }
  const pick = async choice => {
    const state = await tab.evaluate(async choice => {
      const { theme, dark } = await window.ag.send({ type: 'theme', theme: choice })
      return { theme, dark }
    }, choice)
    assert.equal(state.theme, choice)
    await wait(400)
    return state.dark
  }
  const natural = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors)
  await read('system', natural)
  for (const dark of [false, true]) {
    const name = label(dark)
    await pick(name)
    await read(name, dark, true)
    ;({ app, tab } = await restart(ctx => loadingAppearance(ctx, name)))
    await read(name + '-launch', dark)
  }
  // Exercise both independent shell signals while the content stays dark.
  // On macOS this records the icon request in the hidden QA bundle only.
  for (const dark of [false, true]) {
    await app.evaluate(({ app }, value) => app.testBrand.simulate(value), dark)
    await wait(220)
    await read('shell-' + label(dark), true)
    if (process.platform === 'win32') {
      const record = records['shell-' + label(dark)]
      shellFrames[label(dark)] = await windowIcons(app, tab, output, dark, customerSet, record)
    }
  }
  await pick('system')
  for (const dark of [false, true]) {
    await app.evaluate(({ nativeTheme, app }, value) => {
      nativeTheme.themeSource = value ? 'dark' : 'light'
      app.testBrand.simulate(value)
    }, dark)
    await wait(430)

    await read('follow-' + label(dark), dark)
  }
  const widths = []
  for (const width of [670, 890, 990, 1024, 1120, 1180, 1250]) {
    await app.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 680),
      width
    )
    await wait(230)
    const sample = await tab.evaluate(() => {
      const el = document.querySelector('.caption')
      const bounds = el.getBoundingClientRect()
      const balance = el.querySelector('.native-balance')
      return {
        width: innerWidth,
        space: el.clientWidth,
        overflow: el.scrollWidth - el.clientWidth,
        mark: el.querySelector('.caption-mark').getBoundingClientRect().left >= bounds.left,
        last: el.querySelector('.trailing').getBoundingClientRect().right - bounds.right,
        balance: balance ? !!balance.title && !!balance.ariaLabel : null
      }
    })
    widths.push({ requested: width, ...sample })
  }
  const result = { platform: process.platform, signIns, loaders, records, shellFrames, widths }
  appearanceCheck.verify(result, calls)
  return result
}
