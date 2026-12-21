// Dev-tier VI matrix for the Personal review entry: each surface at two window
// sizes and in both themes. It only opens settings, menus and panels; it never
// installs, submits, saves a setting other than the theme, or contacts a service.
// A surface that cannot be reached is recorded with its reason, not substituted.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const viSizes = Object.freeze([
  [670, 540],
  [1250, 769]
])
export const viThemes = Object.freeze(['light', 'dark'])

const pause = ms => new Promise(done => setTimeout(done, ms))

export async function viScreens({ app, tab, product, capture, output }) {
  // Page functions may call inView(element): on screen and not collapsed.
  const inView = String(e => {
    const r = e.getBoundingClientRect()
    return (
      r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
    )
  })
  const view = (fn, arg) =>
    app.evaluate(
      async ({ BrowserWindow }, [source, value, helper]) => {
        const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
        return wc.executeJavaScript(
          '((inView) => (' + source + ')(' + JSON.stringify(value) + '))(' + helper + ')'
        )
      },
      [String(fn), arg ?? null, inView]
    )
  const until = async (fn, arg, what, ms = 8000) => {
    const end = Date.now() + ms
    for (;;) {
      if (await view(fn, arg)) return
      if (Date.now() > end) throw Error(what + ' did not appear')
      await pause(120)
    }
  }
  const key = keyCode =>
    app.evaluate(({ BrowserWindow }, keyCode) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode })
    }, keyCode)
  // The first visible control whose accessible name or text is one of the labels.
  const clickLabel = labels =>
    view(names => {
      const node = [
        ...document.querySelectorAll(
          'button,a,[role=button],[role=tab],[role=menuitem],[role=option],[role=treeitem],[role=link]'
        )
      ].find(e => {
        if (!inView(e)) return false
        const text = [e.getAttribute('aria-label'), e.innerText, e.title].map(t => t?.trim())
        return names.some(name => text.includes(name))
      })
      node?.click()
      return !!node
    }, labels)
  const clickCss = css =>
    view(selector => {
      const node = [...document.querySelectorAll(selector)].find(e => inView(e))
      node?.click()
      return !!node
    }, css)
  const visible = css => view(selector => [...document.querySelectorAll(selector)].some(e => inView(e)), css)
  const labels = () =>
    view(() =>
      [...document.querySelectorAll('button,[role=tab],[role=menuitem],[role=button]')]
        .filter(b => inView(b))
        .map(e => (e.getAttribute('aria-label') || e.innerText?.trim() || e.title || '–').slice(0, 40))
    )

  async function size(width, height) {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [width, height]
    )
    const end = Date.now() + 8000
    for (;;) {
      const b = await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        return { size: win.getContentSize(), view: win.contentView.children[0]?.getBounds() }
      })
      // The window's minimum (670×540) can round to a content height up to 2 px larger.
      const near = (a, b) => Math.abs(a - b) <= 2
      if (near(b.size[0], width) && near(b.size[1], height) && b.view?.width === b.size[0]) return b.size
      if (Date.now() > end)
        throw Error('Window did not reach ' + width + '×' + height + ': ' + JSON.stringify(b))
      await pause(100)
    }
  }
  async function theme(name) {
    await tab.evaluate(async choice => window.ag.send({ type: 'theme', theme: choice }), name)
    await until(
      dark => document.body.hasAttribute('data-ds-dark-theme') === dark,
      name === 'dark',
      'Theme ' + name
    )
    await pause(380)
  }
  async function reset() {
    for (let n = 0; n < 3; n++) {
      await key('Escape')
      await pause(160)
    }
    if ((await settingsOpen()) || (await visible('[role=menu]'))) {
      await key('Escape')
      await pause(300)
    }
    // No focus ring or tooltip from the previous surface carries into the next capture.
    await view(() => document.activeElement?.blur?.())
    await app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      wc.sendInputEvent({ type: 'mouseMove', x: 0, y: 0 })
    })
    await pause(200)
  }

  const settingsOpen = () =>
    view(() =>
      [...document.querySelectorAll('[role=dialog]')].some(
        d => inView(d) && /^(Settings|设置)/.test(d.innerText.trim())
      )
    )
  const launcher = '.ag-launcher button[aria-label="Settings"],.ag-launcher button[aria-label="设置"]'
  async function openSettings() {
    if (await settingsOpen()) return
    // A narrow window keeps the sidebar, and its settings launcher, in a closed drawer.
    if (!(await clickCss(launcher))) {
      if (!(await clickLabel(['Open sidebar', '打开侧边栏'])))
        throw Error('No settings launcher or sidebar button')
      await until(
        css => [...document.querySelectorAll(css)].some(e => inView(e)),
        launcher,
        'Sidebar settings launcher'
      )
      if (!(await clickCss(launcher))) throw Error('No settings launcher in the sidebar')
    }
    const end = Date.now() + 8000
    while (!(await settingsOpen())) {
      if (Date.now() > end) throw Error('Settings dialog did not appear')
      await pause(120)
    }
    await pause(300)
  }
  const section = names => async () => {
    await openSettings()
    if (!(await clickLabel(names))) throw Error('No settings section ' + names[0])
    await pause(520)
  }
  const toolTab = id => async () => {
    await section(['Tools', '工具'])()
    await until(() => !!document.querySelector('.ag-tools'), null, 'Tools settings')
    if (!(await clickCss('.ag-tools [data-ag-tab=' + id + ']'))) throw Error('No tools tab ' + id)
    await until(
      tab =>
        document.querySelector('.ag-tools [data-ag-tab=' + tab + ']')?.getAttribute('aria-pressed') ===
        'true',
      id,
      'Tools tab ' + id
    )
    await until(
      () => document.querySelector('.ag-tools')?.getAttribute('aria-busy') !== 'true',
      null,
      'Tools load'
    )
    if (id === 'skill') await stageSkill()
    await pause(520)
  }

  // A2 (settings tools): the Skills tab shows linked, quick-workflow and discovered skills with one
  // checkbox each, and a change is only staged until Apply. Seed a few discovered skills in the
  // disposable lab profile's home before the first Tools open, then stage (never apply) one change
  // per capture, a discovered skill when one is on screen, so the Apply/Cancel bar is visible.
  const home = await app.evaluate(() => process.env.USERPROFILE || process.env.HOME)
  if (!home || !/[\\/]\.tmp-native[\\/]/.test(home))
    throw Error('Refusing to seed skills outside the lab profile')
  for (const [name, description] of [
    ['release-notes', 'Draft release notes from merged changes'],
    ['table-summary', 'Summarise one CSV table with counts and caveats'],
    ['meeting-minutes', 'Turn a transcript into minutes and actions'],
    ['translation-check', 'Compare a translation with its source text'],
    ['diagram-style', 'Apply the house style to a Mermaid diagram'],
    ['citation-check', 'Check citations against a reference list']
  ]) {
    const folder = join(home, '.agents', 'skills', name)
    await mkdir(folder, { recursive: true })
    await writeFile(
      join(folder, 'SKILL.md'),
      '---\nname: ' + name + '\ndescription: ' + description + '\n---\n\nLab fixture.\n'
    )
  }
  async function stageSkill() {
    const found = '.ag-tools [data-ag-set="sources"] input[type=checkbox]:enabled:not(:checked)'
    const quick = '.ag-tools [data-ag-set="ag"] input[type=checkbox]:checked'
    const box = (await visible(found)) ? found : quick
    if (!(await visible(box))) throw Error('No skill checkbox to stage')
    await clickCss(box)
    await until(
      () => !!document.querySelector('.ag-tools .ag-tool-selection [data-ag-apply]'),
      null,
      'Staged change'
    )
  }

  const surfaces = [
    { name: 'workspace', open: async () => {} },
    {
      name: 'window-controls',
      open: async () => {
        if (!(await visible('.ag-window-tools'))) throw Error('No AG window controls (.ag-window-tools)')
      },
      crop: () =>
        view(() => {
          const r = document.querySelector('.ag-window-tools').getBoundingClientRect()
          const height = Math.min(innerHeight, Math.ceil(r.bottom) + 8)
          return { x: 0, y: 0, width: innerWidth, height }
        })
    },
    {
      name: 'window-controls-menu',
      open: async () => {
        if (!(await clickCss('.ag-window-preference-trigger'))) throw Error('No close preference trigger')
        await until(
          () => !!document.querySelector('.ag-window-preference-menu[role=menu]'),
          null,
          'Close preference menu'
        )
        await pause(420)
      },
      close: async () => {
        await key('Escape')
        await pause(300)
      },
      crop: () =>
        view(() => {
          const r = document.querySelector('.ag-window-preference-menu').getBoundingClientRect()
          const left = Math.max(0, Math.floor(r.left - 8))
          const top = Math.max(0, Math.floor(r.top - 8))
          return {
            x: left,
            y: top,
            width: Math.min(innerWidth - left, Math.ceil(r.width) + 16),
            height: Math.min(innerHeight - top, Math.ceil(r.height) + 16)
          }
        })
    },
    {
      name: 'sidebar-left',
      open: async () => {
        if (await visible(launcher)) return
        if (!(await clickLabel(['Open sidebar', '打开侧边栏']))) throw Error('No sidebar button')
        await until(css => [...document.querySelectorAll(css)].some(e => inView(e)), launcher, 'Sidebar')
        // The opening click leaves focus, and its tooltip, on the collapse button.
        await view(() => document.activeElement?.blur?.())
        await pause(520)
      },
      close: async () => {
        await key('Escape')
        await pause(300)
      }
    },
    {
      name: 'sidebar-right',
      open: async () => {
        if (!(await clickLabel(['Open right sidebar', '打开右侧边栏'])))
          throw Error('No right sidebar button')
        await until(
          names =>
            [...document.querySelectorAll('button')].some(
              b => b.getBoundingClientRect().width > 0 && names.includes(b.getAttribute('aria-label'))
            ),
          ['Collapse right sidebar', '收起右侧边栏'],
          'Right sidebar'
        )
        await pause(520)
      },
      close: async () => {
        await clickLabel(['Collapse right sidebar', '收起右侧边栏'])
        await pause(300)
      }
    },
    {
      name: 'model-popover',
      open: async () => {
        if (!(await clickCss('button[aria-haspopup="menu"]:has([data-model-id])')))
          throw Error('No model button')
        await until(() => !!document.querySelector('[role=menu]'), null, 'Model menu')
        await pause(420)
      }
    },
    {
      name: 'model-list',
      open: async () => {
        if (!(await clickCss('button[aria-haspopup="menu"]:has([data-model-id])')))
          throw Error('No model button')
        await until(
          () => !!document.querySelector('[role=menuitem]:has([data-model-id])'),
          null,
          'Model menu'
        )
        if (!(await clickCss('[role=menuitem]:has([data-model-id])'))) throw Error('No model menu item')
        await until(
          () => !!document.querySelector('[role=menuitemradio] [data-model-id]'),
          null,
          'Model list'
        )
        await pause(420)
      }
    },
    { name: 'settings-general', open: section(['General', '通用设置']) },
    { name: 'settings-account', open: section(['AG_> Account', 'AG_> 账户']) },
    { name: 'settings-group-models', open: section(['Group models', '分组模型']) },
    { name: 'settings-instructions', open: section(['Global instructions', '全局指令']) },
    { name: 'settings-skills', open: toolTab('skill') },
    { name: 'settings-images', open: toolTab('visual') },
    { name: 'settings-environment', open: toolTab('environment') }
  ]

  const captured = []
  const unreachable = []
  const product0 = await product(() => document.documentElement.lang)
  for (const [width, height] of viSizes) {
    await reset()
    const actual = await size(width, height)
    await pause(430)
    for (const mode of viThemes) {
      await theme(mode)
      for (const surface of surfaces) {
        const name = ['vi', surface.name, width + 'x' + height, mode].join('-')
        await reset()
        try {
          await surface.open()
          const crop = await surface.crop?.()
          const receipt = await capture(name, crop)
          if (
            receipt.theme !== mode ||
            receipt.window.width !== actual[0] ||
            receipt.window.height !== actual[1]
          )
            throw Error('Captured state differs: ' + JSON.stringify([receipt.theme, receipt.window]))
          captured.push({ name, surface: surface.name, width, height, actual, theme: mode })
          console.log('VI', name)
        } catch (error) {
          const reason = String(error.message).split('\n')[0].slice(0, 200)
          unreachable.push({ name, surface: surface.name, width, height, theme: mode, reason })
          console.log(
            'VI unreachable',
            name,
            reason,
            JSON.stringify((await labels().catch(() => [])).slice(0, 40))
          )
        } finally {
          await surface.close?.().catch(() => {})
        }
      }
    }
  }
  await reset()
  await theme('light')
  await writeFile(
    join(output, 'vi-matrix.json'),
    JSON.stringify({ language: product0, sizes: viSizes, themes: viThemes, captured, unreachable }, null, 2) +
      '\n',
    { flag: 'wx' }
  )
  if (!captured.length) throw Error('No VI surface was captured')
  return { captured, unreachable }
}
