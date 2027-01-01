// Dev-tier VI matrix for the Personal review entry: each surface at three
// window sizes and in both themes, with the layout rules measured on each. It opens
// settings, menus and panels, and switches one bundled plugin on and off again in
// its temporary profile. It never installs, submits or contacts a service.
// A surface that cannot be reached is recorded with its reason, not substituted.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { titleHeight } from '../../src/chrome.ts'
import { layoutAudit } from './layout-audit.mjs'

// Material's medium, expanded and large breakpoints. The window cannot be narrower than medium.
export const viSizes = Object.freeze([
  [670, 540],
  [900, 640],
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

  async function openPage(names) {
    if (!(await clickLabel(names))) {
      if (!(await clickLabel(['Open sidebar', '打开侧边栏']))) throw Error('No sidebar button')
      await pause(520)
      if (!(await clickLabel(names))) throw Error('No entry for ' + names[0])
    }
    await pause(520)
  }
  async function openAutomation() {
    await openPage(['Automation tasks', '自动化任务', '自动任务'])
    await until(() => !!document.querySelector('[data-testid="task-manager-page"]'), null, 'Automation')
  }
  async function openPlugins() {
    await openPage(['Plugins', '插件'])
    await until(() => !!document.querySelector('[data-plugin-panel]'), null, 'Plugins page')
    await until(() => !document.querySelector('[data-plugin-loading]'), null, 'Plugins list', 20_000)
    await pause(700)
  }
  async function closePlugins() {
    if (!(await clickLabel(['New Session', '新建会话', '新会话']))) {
      await clickLabel(['Open sidebar', '打开侧边栏'])
      await pause(400)
      await clickLabel(['New Session', '新建会话', '新会话'])
    }
    await pause(420)
  }
  const bundlePage = titles => async () => {
    await openPlugins()
    // A narrow window shows the last opened page in place of the list.
    if (await clickLabel(['Back to plugins', '返回插件列表'])) await pause(520)
    const entry = () =>
      view(names => {
        const node = [...document.querySelectorAll('[data-plugin-panel] button')].find(
          e => e.offsetParent && names.some(name => e.innerText.trim().startsWith(name))
        )
        node?.scrollIntoView({ block: 'center' })
        node?.click()
        return !!node
      }, titles)
    // The list shows part of a long group until it is expanded.
    for (let i = 0; i < 6 && !(await entry()); i++) {
      const more = await view(n => {
        const nodes = [...document.querySelectorAll('[data-plugin-panel] button')].filter(
          e => e.offsetParent && /more|show all|更多|全部/i.test(e.innerText)
        )
        nodes[n]?.click()
        return nodes.length
      }, i)
      if (!more) throw Error('No entry for ' + titles[0])
      await pause(420)
    }
    await until(() => !!document.querySelector('[data-plugin-detail]'), null, titles[0])
    await pause(700)
  }
  // AG_DEV_ONLY=workspace,plugins captures those surfaces alone.
  const only = process.env.AG_DEV_ONLY?.split(',')
  const surfaces = [
    { name: 'workspace', open: async () => {} },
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
    // The other menus and cards of the main screen, each by the control that opens it.
    ...[
      ['menu-workspace', "[class$='_heroWorkspaceRow'] button"],
      ['menu-permission', "[data-composer-card] button[class$='_trigger']"],
      ['menu-add', "[data-composer-card] button[class$='_add']"],
      ['card-group', "[data-composer-card] button:has(svg[data-ag-icon='group'])"],
      ['card-context', '.ag-context > button']
    ].map(([name, css]) => ({
      name,
      open: async () => {
        if (!(await clickCss(css))) throw Error('No control for ' + name)
        await until(
          () =>
            [...document.querySelectorAll('[role=menu],[role=listbox],dialog[open]')].some(e => inView(e)),
          null,
          name
        )
        await pause(420)
      }
    })),
    { name: 'settings-general', open: section(['General', '通用设置']) },
    {
      name: 'settings-updates',
      open: async () => {
        await section(['General', '通用设置'])()
        await until(() => !!document.querySelector('.ag-updates'), null, 'Version and updates')
        await view(() => document.querySelector('.ag-updates').scrollIntoView({ block: 'center' }))
        await pause(520)
      }
    },
    {
      name: 'settings-close-window',
      open: async () => {
        await section(['General', '通用设置'])()
        await view(() =>
          document.querySelector('.ag-setting-row button')?.scrollIntoView({ block: 'center' })
        )
        await pause(200)
        if (!(await clickCss('.ag-setting-row button'))) throw Error('No close preference')
        await until(() => !!document.querySelector('[role=menu]'), null, 'Close preference menu')
        await pause(300)
      },
      close: async () => {
        await key('Escape')
        await pause(300)
      }
    },
    { name: 'settings-account', open: section(['AG_> Account', 'AG_> 账户']) },
    { name: 'settings-group-models', open: section(['Group models', '分组模型']) },
    { name: 'settings-instructions', open: section(['Global instructions', '全局指令']) },
    { name: 'settings-skills', open: toolTab('skill') },
    { name: 'settings-images', open: toolTab('visual') },
    { name: 'settings-connectors', open: toolTab('connector') },
    { name: 'settings-environment', open: toolTab('environment') },
    {
      name: 'sessions',
      open: async () => {
        await openPage(['Sessions and subtasks', '会话与子任务'])
        await until(() => !!document.querySelector('.ag-library .ag-thread'), null, 'Sessions')
      }
    },
    { name: 'automation', open: openAutomation, close: closePlugins },
    {
      name: 'automation-new',
      open: async () => {
        await openAutomation()
        if (!(await clickLabel(['New automation task', '新建自动化任务', '新建自动任务'])))
          throw Error('No new-task button')
        await until(
          () => !!document.querySelector('[data-testid="task-manager-page"] > aside'),
          null,
          'New task'
        )
        await pause(520)
      },
      close: async () => {
        await clickLabel(['Close creation form', '关闭新建表单'])
        await pause(300)
        await closePlugins()
      }
    },
    { name: 'plugins', open: openPlugins, close: closePlugins },
    {
      name: 'plugins-web-search',
      // AG's own link, through DSH's Plugins navigation.
      open: async () => {
        await toolTab('mcp')()
        await view(() =>
          [...document.querySelectorAll('.ag-tools button')]
            .find(b => /Open Web search and fetch|打开网页搜索与获取/.test(b.innerText))
            ?.scrollIntoView({ block: 'center' })
        )
        await pause(200)
        if (!(await clickLabel(['Open Web search and fetch', '打开网页搜索与获取'])))
          throw Error('No web search link')
        await until(() => !!document.querySelector('[data-plugin-item-detail]'), null, 'Web search page')
        await pause(520)
      },
      close: closePlugins
    },
    // Switching a bundle on is undone by the next surface or by close().
    { name: 'plugin-note', open: bundlePage(['Session auto-resume', '会话续跑']), close: closePlugins },
    {
      name: 'plugin-activation',
      open: async () => {
        await bundlePage(['Session auto-resume', '会话续跑'])()
        await clickCss('[data-plugin-panel] button[role="switch"][aria-checked="false"]')
        // A narrow window's closed sidebar is a dialog too, so wait for the notice's own button.
        await until(
          () =>
            [...document.querySelectorAll('button')].some(b => /^(Got it|知道了)$/.test(b.innerText.trim())),
          null,
          'Activation notice',
          30_000
        )
        await pause(520)
      },
      close: async () => {
        await clickLabel(['Got it', '知道了'])
        await pause(420)
        await clickCss('[data-plugin-panel] button[role="switch"][aria-checked="true"]')
        await pause(1_500)
        await closePlugins()
      }
    }
  ].filter(surface => !only || only.includes(surface.name))

  const captured = []
  const unreachable = []
  const layout = []
  const product0 = await product(() => document.documentElement.lang)
  for (const [width, height] of viSizes) {
    await reset()
    const actual = await size(width, height)
    await pause(430)
    for (const mode of process.env.AG_DEV_THEMES?.split(',') ?? viThemes) {
      await theme(mode)
      for (const surface of surfaces) {
        const name = ['vi', surface.name, width + 'x' + height, mode].join('-')
        await reset()
        try {
          await surface.open()
          // Closing a drawer returns focus to its button, whose tooltip then covers the title.
          if (!(await visible('[role=menu]'))) await view(() => document.activeElement?.blur?.())
          await pause(160)
          const measured = await view(layoutAudit, {
            titleHeight,
            buttons: process.platform === 'win32' ? 145 : 0
          })
          layout.push({ name, ...measured })
          // AG_DEV_DUMP=1 keeps the page beside its capture, for finding what to style.
          if (process.env.AG_DEV_DUMP)
            await writeFile(
              join(output, name + '.html'),
              await view(() => {
                const page = document.body.cloneNode(true)
                page.querySelectorAll('script,style,path,rect,circle').forEach(e => e.remove())
                return page.outerHTML
              })
            )
          for (const { rule, controls } of measured.findings)
            console.log('LAYOUT', name, rule + ':', controls.join(' | '))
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
  // Settings pages start alike: compare each title with the others at that window size.
  for (const [width] of viSizes) {
    const titles = layout.filter(l => l.settings && l.title && l.name.includes('-' + width + 'x'))
    const expected = titles.find(l => l.name.includes('settings-general'))?.title
    for (const { name, title } of titles)
      if (expected && title !== expected) {
        layout
          .find(l => l.name === name)
          .findings.push({ rule: 'one title position in Settings', controls: [title] })
        console.log('LAYOUT', name, 'one title position in Settings:', title, 'not', expected)
      }
  }
  await reset()
  await theme('light')
  await writeFile(
    join(output, 'vi-matrix.json'),
    JSON.stringify(
      { language: product0, sizes: viSizes, themes: viThemes, captured, unreachable, layout },
      null,
      2
    ) + '\n',
    { flag: 'wx' }
  )
  if (!captured.length) throw Error('No VI surface was captured')
  return { captured, unreachable }
}
