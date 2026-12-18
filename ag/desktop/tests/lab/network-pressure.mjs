// Exercise a built AG renderer in isolation. The only allowed files are
// local build assets. The bridge records approvals but never runs a model.
import assert from 'node:assert/strict'
import playwright from './owned-playwright.cjs'
import { launchOffline } from './offline.mjs'
import { basename, join } from 'node:path'
import { realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { root, output } from '../../scripts/runtime.mjs'
import { hash } from '../../scripts/sources.mjs'
import { fixture, dispatchFixture, routes, syntheticModel, scenarios } from '../topologies.ts'
import { commandPlan } from '../../src/commands.ts'
const mac = process.platform === 'darwin'
const shell = process.env.AG_HEADLESS_SHELL
if (mac)
  assert.ok(
    process.arch === 'arm64' &&
      shell &&
      basename(shell) === 'chrome-headless-shell' &&
      realpathSync(shell) === shell
  )
const evidence = join(output, 'evidence', mac ? 'mac' : ''),
  dist = join(root, 'dist/ui')
await mkdir(evidence, { recursive: true })
const stats = values => {
  const sorted = values.slice().sort((a, b) => a - b)
  const at = p => Number((sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] || 0).toFixed(2))
  return { samples: values.length, medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1) }
}
const result = {
  environment: 'built-renderer-and-main-dispatcher/simulated-responses',
  at: new Date().toISOString(),
  html: await hash(join(dist, 'index.html')),
  external: 0,
  modelRequests: 0,
  platform: process.platform,
  shortcuts: mac ? 'Meta' : 'Control',
  images: {},
  dispatch: [],
  interruptions: [],
  interactions: {},
  viewports: []
}
for (const kind of scenarios) result.dispatch.push(await dispatchFixture(kind))
for (const reason of ['preflight', 'cancel', 'disconnect', 'node', 'persistence', 'revoke', 'overflow'])
  result.interruptions.push(await dispatchFixture('dense', reason))
result.interruptions.push(await dispatchFixture('funnel', 'join'))
// macOS keeps its checked AG_HEADLESS_SHELL launch. Windows uses the sealed
// offline shell; the heap figures below come from CDP, not performance.memory.
const browser = mac
  ? await playwright.chromium.launch({
      executablePath: shell,
      headless: true,
      args: ['--disable-gpu', '--no-first-run', '--enable-precise-memory-info']
    })
  : await launchOffline({ args: ['--disable-gpu'] })
try {
  result.engine = browser.version()
  const page = await browser.newPage({
    viewport: { width: 1660, height: 1020 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block'
  })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (
      u.origin === 'https://ag-renderer.test' &&
      /^\/(?:index\.html|assets\/[\w.-]+\.(?:woff2|css|js))$/.test(u.pathname)
    )
      return route.fulfill({ path: join(dist, u.pathname.slice(1)) })
    result.external++
    await route.abort()
  })
  const catalogs = Object.fromEntries(
    routes.map(w => [w.groupId, [{ id: syntheticModel(w.groupId), images: true }]])
  )
  await page.addInitScript(
    ({ wallets, catalogs }) => {
      const s = {
        lab: true,
        account: { keyId: 1, name: '示例用户', ...wallets[0] },
        wallets,
        catalogs,
        walletId: 1,
        defaultWallet: 1,
        models: catalogs[1],
        model: catalogs[1][0].id,
        tasks: [],
        theme: 'light',
        dark: false,
        usage: { remaining: 10, requests: 0 },
        workspace: '本地测试项目',
        attachments: [],
        draft: {}
      }
      let push
      window.approved = []
      window.ag = {
        platform: 'win32',
        listen(fn) {
          push = fn
          return () => {}
        },
        async send(action) {
          switch (action.type) {
            case 'graph':
              s.draft.graph = action.graph
              break
            case 'catalog':
            case 'state':
              break
            case 'run':
              window.approved.push({ max: action.confirmedRequests, steps: action.graph.nodes.length })
              break
            default:
              throw Error('unexpected action ' + action.type)
          }
          return structuredClone(s)
        }
      }
      window.swap = patch => {
        Object.assign(s, patch)
        push(structuredClone(s))
      }
      window.timing = []
      new PerformanceObserver(entries => {
        for (const e of entries.getEntries()) window.timing.push(e.duration)
      }).observe({ type: 'longtask' })
    },
    { wallets: routes, catalogs }
  )
  const at = sel => page.locator(sel)
  const btn = name => page.getByRole('button', { name, exact: true })
  const label = name => page.getByLabel(name, { exact: true })
  const settle = () =>
    page.evaluate(() => new Promise(y => requestAnimationFrame(() => requestAnimationFrame(() => y(true)))))
  const shot = async id => {
    await settle()
    await page.screenshot({
      path: join(evidence, 'network-' + id + '.png'),
      animations: 'disabled',
      scale: 'css'
    })
    const file = 'network-' + id + '.png'
    result.images[file] = await hash(join(evidence, file))
  }
  async function swap(patch) {
    await page.evaluate(patch => window.swap(patch), patch)
    await settle()
  }
  async function open(graph) {
    if (graph) await swap({ draft: { graph } })
    const start = performance.now()
    await btn('指挥画布').click()
    await at('.viewport').waitFor()
    await settle()
    return performance.now() - start
  }
  async function close() {
    await btn('关闭画布').click()
    if (await btn('放弃修改').isVisible()) await btn('放弃修改').click()
    await at('.command-editor').waitFor({ state: 'detached' })
  }
  async function center(el, x = 0.5, y = 0.5) {
    const b = await el.boundingBox()
    assert.ok(b)
    return { x: b.x + x * b.width, y: b.y + y * b.height }
  }
  async function drag(a, b, button = 'left') {
    await page.mouse.move(a.x, a.y)
    await page.mouse.down({ button })
    await page.mouse.move(b.x, b.y, { steps: 9 })
    await page.mouse.up({ button })
    await settle()
  }
  const board = at('.viewport'),
    status = at('.command-editor footer .status b')
  const counts = async (nodes, links) =>
    assert.equal(await status.innerText(), nodes + ' 步 · ' + links + ' 条连线')
  const key = async shortcut => {
    await board.focus()
    await page.keyboard.press(mac ? shortcut.replace(/^Control\+/, 'Meta+') : shortcut)
    await settle()
  }
  const snapshot = async () =>
    page.evaluate(async () => (await window.ag.send({ type: 'state' })).draft.graph)
  await page.goto('https://ag-renderer.test/index.html')
  await btn('指挥画布').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await open()
  await at('.templates').getByText('项目评审').click()
  await counts(10, 12)
  const card = i => at('.board-node').nth(i).locator('.drag-face')
  const box = i => at('.region-title').nth(i)
  const bulk = async i => {
    await box(i).click()
    console.log(
      'select region',
      i,
      await at('.board-node.selected').count(),
      await at('#step-editor .batch').count()
    )
    await page.getByRole('combobox', { name: '批量选择分组', exact: true }).selectOption(String(i + 1))
    await page
      .getByRole('combobox', { name: '批量选择模型', exact: true })
      .selectOption(syntheticModel(i + 1))
    await btn('更新所选 3 步').click()
  }
  await bulk(1)
  await bulk(2)
  await card(9).click()
  await page.getByRole('combobox', { name: '模型分组', exact: true }).selectOption('4')
  await page.getByRole('combobox', { name: '执行模型', exact: true }).selectOption(syntheticModel(4))
  await btn('自动排版').click()
  await shot('project')
  await swap({ dark: true })
  await shot('project-dark')
  await swap({ dark: false })
  console.log('Regional drag, Ctrl-add, Shift-box, named groups, safe branch copy and keyboard movement')
  const p1 = await center(card(0)),
    p2 = await center(card(1)),
    p3 = await center(card(3))
  const a = await center(box(0))
  await drag(a, { x: a.x + 39, y: a.y + 31 })
  const shift1 = (await center(card(0))).x - p1.x,
    shift2 = (await center(card(1))).x - p2.x
  assert.ok(shift1 > 20 && Math.abs(shift1 - shift2) < 0.6)
  assert.ok(Math.abs((await center(card(3))).x - p3.x) < 0.6)
  await btn('撤销上次调整').click()
  await key('h')
  await card(0).click()
  await card(1).click({ modifiers: [mac ? 'Meta' : 'Control'] })
  assert.ok(await btn('更新所选 2 步').isVisible())
  await key('Shift+b')
  assert.equal(await label('分区名称').evaluate(el => el === document.activeElement), true)
  await label('分区名称').fill('前期校核')
  await btn('设置分区').click()
  assert.equal(await at('.region-title').count(), 4)
  await btn('撤销上次调整').click()
  await box(0).click()
  await key('Control+d')
  await counts(13, 14)
  await btn('撤销上次调整').click()
  await key('h')
  await counts(10, 12)
  await drag({ x: p1.x - 7, y: p1.y - 7 }, { x: p2.x + 6, y: p2.y + 10 }, 'right')
  assert.equal(await at('.board-node.selected').count(), 2)
  await btn('顶部对齐').click()
  await key('h')
  await page.keyboard.down('Shift')
  await drag({ x: p1.x - 15, y: p1.y - 125 }, { x: p2.x + 18, y: p2.y + 20 })
  await page.keyboard.up('Shift')
  assert.equal(await at('.board-node.selected').count(), 2)
  await key('g')
  assert.equal(await btn('网格吸附').getAttribute('aria-pressed'), 'false')
  await key('s')
  assert.doesNotMatch(await at('.edge').first().getAttribute('d'), /C/)
  await key('s')
  await key('Control+a')
  assert.equal(await at('.board-node.selected').count(), 10)
  await key('Delete')
  await counts(0, 0)
  await key('Control+z')
  await counts(10, 12)
  await key('h')
  await key('Shift+t')
  await label('查找步骤').fill('核对资源')
  await label('查找步骤').press('Enter')
  await settle()
  assert.equal(await label('步骤名称').inputValue(), '核对资源')
  await key('o')
  if (!(await at('.overview').isVisible())) await key('o')
  const origin = await center(at('.overview'), 0.22, 0.51),
    dest = await center(at('.overview'), 0.79, 0.51)
  const pos = () =>
    at('.plane')
      .first()
      .evaluate(el => el.style.transform)
  const initial = await pos()
  await drag(origin, dest)
  assert.notEqual(await pos(), initial)
  await key('h')
  await btn('应用到本轮').click()
  const saved = await snapshot()
  assert.deepEqual(
    saved.nodes.map(n => n.wallet),
    [1, 1, 1, 2, 2, 2, 3, 3, 3, 4]
  )
  assert.equal(commandPlan(saved, routes).stages.length, 10)
  await label('任务内容').fill('请把项目评审汇总为一份 PDF 文件。')
  await btn('发送任务').click()
  await at('.request-check').waitFor()
  assert.match(await at('.review-total').innerText(), /41 次/)
  assert.equal(await at('.review-rows [role=listitem]').count(), 4)
  assert.deepEqual(await at('.review-rows b').allTextContents(), ['12 次', '12 次', '12 次', '5 次'])
  await shot('approval')
  await btn('返回检查').click()
  assert.deepEqual(await page.evaluate(() => window.approved), [])
  await label('任务内容').fill('提交不含文档的评审。')
  await btn('发送任务').click()
  await btn('确认并发送').click()
  assert.deepEqual(await page.evaluate(() => window.approved), [{ max: 40, steps: 10 }])
  await btn('回到单模型').click()
  await label('任务内容').clear()
  Object.assign(result.interactions, {
    groupDrag: true,
    scopeAssignment: true,
    marquee: true,
    shiftMarquee: true,
    search: true,
    copyInternalOnly: true,
    multiDeleteUndo: true,
    focusAndOverview: true,
    lineModes: true,
    maxConfirmedInRecorder: 40,
    documentMaximum: 41,
    cancelWithoutDispatch: true
  })

  console.log('Dense routes, partial rendering, list navigation, cycle-safe link changes')
  const dense = fixture('dense')
  const opened = [await open(dense)]
  await counts(512, 4096)
  assert.ok(await btn('添加步骤').isDisabled())
  assert.equal(await at('.board-node').count(), 0)
  await at('.network-raster').waitFor()
  const usedInk = () =>
    at('.network-raster').evaluate(el => {
      const a = el.getContext('2d').getImageData(0, 0, el.width, el.height).data
      let count = 0
      for (let i = 3; i < a.length; i += 4) if (a[i]) count++
      return count
    })
  result.overviewPixels = await usedInk()
  assert.ok(result.overviewPixels > 30000)
  const sampleSwatches = () =>
    at('.network-raster').evaluate(el => {
      const expected = [0x2a9d8f, 0xf9a03f, 0x6a4c93, 0xe84a5f, 0x424852, 0xa1a1a1]
      const counts = new Map(expected.map(code => [code, 0]))
      const a = el.getContext('2d').getImageData(0, 0, el.width, el.height).data
      for (let i = 0; i < a.length; i += 4) {
        if (a[i + 3] !== 255) continue
        const code = a[i] * 65536 + a[i + 1] * 256 + a[i + 2]
        const hits = counts.get(code)
        if (hits !== undefined) counts.set(code, hits + 1)
      }
      return Object.fromEntries([...counts].map(([code, count]) => ['#' + code.toString(16), count]))
    })
  await shot('dense')
  result.palette = { light: await sampleSwatches() }
  await swap({ dark: true })
  await shot('dense-dark')
  result.palette.dark = await sampleSwatches()
  for (const counts of Object.values(result.palette))
    assert.ok(
      Object.values(counts).every(n => n > 100),
      JSON.stringify(counts)
    )
  await swap({ dark: false })
  await key('Control+f')
  await label('查找步骤').fill('步骤 252')
  await label('查找步骤').press('Enter')
  await settle()
  const focused = at('[data-node=n252]')
  assert.ok(await focused.isVisible())
  assert.equal(await label('步骤名称').inputValue(), '步骤 252')
  assert.ok(await at('.overview').isVisible())
  result.focusCards = await at('.board-node').count()
  assert.ok(result.focusCards > 0 && result.focusCards < 100)
  await shot('detail')
  const beforeFocus = await usedInk()
  await key('i')
  assert.equal(await btn('只看相邻连线').getAttribute('aria-pressed'), 'true')
  assert.ok((await usedInk()) < beforeFocus)
  await shot('isolate')
  await key('n')
  await shot('neighbors')
  await key('i')
  await key('f')
  assert.equal(await btn('只看相邻连线').getAttribute('aria-pressed'), 'false')
  result.interactions.isolatedLinks = true
  const sources = at('#step-editor .source input')
  assert.equal(await sources.count(), 36)
  assert.equal(await sources.first().isChecked(), true)
  await sources.first().uncheck()
  await counts(512, 4095)
  await key('Control+z')
  await counts(512, 4096)
  await key('Shift+t')
  await label('查找步骤').fill('工作区 03')
  await btn('框选全部匹配').click()
  await btn('更新所选 128 步').waitFor()
  await key('h')
  await key('Control+a')
  await btn('更新所选 512 步').waitFor()
  assert.equal(await btn('复制步骤').isDisabled(), true)
  await key('ArrowRight')
  await key('ArrowDown')
  await key('Control+z')
  await key('Control+z')
  await key('Delete')
  await counts(0, 0)
  await key('Control+z')
  await key('h')
  await counts(512, 4096)
  await btn('应用到本轮').click()
  assert.deepEqual(await snapshot(), dense)
  await label('任务内容').fill('只核对分摊，不发送。')
  await btn('发送任务').click()
  assert.match(await at('.review-total').innerText(), /2048 次/)
  assert.deepEqual(
    await at('.review-rows b').allTextContents(),
    routes.map(() => '256 次')
  )
  assert.match(await at('.join-hint').innerText(), /汇入 9 份结果/)
  result.interactions.largeJoinWarning = true
  await shot('dense-budget')
  await page.keyboard.press('Escape')
  assert.deepEqual(await page.evaluate(() => window.approved), [{ max: 40, steps: 10 }])
  await btn('回到单模型').click()
  await label('任务内容').clear()
  result.interactions.roundTripAtLimit = true
  result.interactions.checkedEightWalletBudget = true
  const session = await page.context().newCDPSession(page)
  const measure = async () => {
    await session.send('HeapProfiler.collectGarbage')
    const heap = await session.send('Runtime.getHeapUsage')
    const dom = await session.send('Memory.getDOMCounters')
    return {
      heapMB: Number((heap.usedSize / 1048576).toFixed(2)),
      elements: await page.evaluate(() => document.querySelectorAll('*').length),
      nodes: dom.nodes,
      listeners: dom.jsEventListeners
    }
  }
  const before = await measure()
  const frameRuns = []
  for (const kind of ['chain', 'funnel', 'weave', 'single', 'islands', 'dense']) {
    console.log('Viewport stress', kind)
    const g = fixture(kind)
    opened.push(await open(g))
    await counts(g.nodes.length, g.links.length)
    assert.ok(await at('.network-raster').isVisible())
    if (kind === 'weave') await shot('weave')
    const frames = await page.evaluate(async () => {
      const view = document.querySelector('.viewport'),
        r = view.getBoundingClientRect()
      const next = () => new Promise(y => requestAnimationFrame(y))
      const durations = []
      let start = await next()
      for (let i = 0; i < 90; i++) {
        const p = i % 30
        const input = new WheelEvent('wheel', {
          clientX: r.left + r.width * 0.46,
          clientY: r.top + r.height * 0.57,
          deltaY: p < 10 ? -110 : p < 20 ? 110 : 0,
          deltaX: p < 20 ? 0 : p < 25 ? 22 : -22,
          cancelable: true,
          bubbles: true
        })
        view.dispatchEvent(input)
        const stop = await next()
        durations.push(stop - start)
        start = stop
      }
      return durations
    })
    frameRuns.push({ kind, ...stats(frames) })
    assert.ok(stats(frames).p95Ms < 100, kind + ' exceeded the interactive limit')
    await key('h')
    await key('f')
    await at('.board-node').first().waitFor()
    await key('h')
    await close()
  }
  const after = await measure()
  result.memory = { before, after, growthMB: Number((after.heapMB - before.heapMB).toFixed(2)) }
  assert.ok(result.memory.growthMB < 20, JSON.stringify(result.memory))
  assert.equal(before.elements, after.elements)
  result.frames = frameRuns
  result.openToTwoFrames = stats(opened)
  result.longTasks = stats(await page.evaluate(() => window.timing))
  console.log('Frame intervals', JSON.stringify(frameRuns))
  console.log('Open, GC and heap', JSON.stringify([result.openToTwoFrames, result.memory]))
  console.log('Stress at constrained window sizes and selection round trips')
  await open(dense)
  for (const [width, height] of [
    [1440, 878],
    [1280, 760],
    [1024, 680],
    [952, 680],
    [930, 600],
    [910, 630],
    [720, 550],
    [540, 540],
    [410, 550]
  ]) {
    await page.setViewportSize({ width, height })
    await settle()
    if (width < 930 && (await at('#step-editor').count())) await btn('步骤设置').click()
    await key('h')
    const m = await at('.board-frame').evaluate(el => {
      const board = el.querySelector('.viewport'),
        foot = el.querySelector('.canvas-foot'),
        btn = el.querySelector('footer .primary')
      const a = btn.getBoundingClientRect(),
        bar = foot.getBoundingClientRect()
      return {
        height: board.clientHeight,
        width: board.clientWidth,
        barHeight: bar.height,
        overflow: el.scrollWidth - el.clientWidth,
        footerOverflow: foot.scrollWidth - foot.clientWidth,
        actionVisible: a.right <= innerWidth && a.bottom <= innerHeight
      }
    })
    assert.ok(
      m.overflow <= 1 && m.actionVisible && m.height > 100 && m.width > 270 && m.footerOverflow <= 1,
      JSON.stringify({ width, height, ...m })
    )
    result.viewports.push({ window: [width, height], ...m })
    if (width === 720) await shot('small')
  }
  await page.setViewportSize({ width: 1560, height: 920 })
  await settle()
  if (!(await at('#step-editor').count())) await btn('步骤设置').click()
  await key('h')
  await key('f')
  const c = await center(at('[data-node=n001]'))
  await page.mouse.move(c.x, c.y)
  await page.mouse.down()
  await page.mouse.move(c.x + 60, c.y + 45, { steps: 10 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.ok(Math.abs((await center(at('[data-node=n001]'))).x - c.x) < 0.6)
  await key('h')
  await key('Control+a')
  await key('h')
  await board.focus()
  const moves = []
  for (let i = 0; i < 42; i++) {
    const start = performance.now()
    await page.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight')
    moves.push(performance.now() - start)
  }
  await counts(512, 4096)
  for (let i = 0; i < 40; i++) await page.keyboard.press(mac ? 'Meta+z' : 'Control+z')
  assert.equal(await btn('撤销上次调整').isDisabled(), true)
  for (let i = 0; i < 40; i++) await page.keyboard.press(mac ? 'Meta+Shift+z' : 'Control+y')
  assert.equal(await btn('重做').isDisabled(), true)
  await btn('保存布局').click()
  assert.deepEqual(await snapshot(), dense)
  result.selectAllNudges = stats(moves)
  result.interactions.cancelGesture = true
  result.interactions.undoRedoAtLimit = 40
  await open(fixture('weave'))
  await key('h')
  await key('Shift+t')
  await label('查找步骤').fill('步骤 259')
  await label('查找步骤').press('Enter')
  await key('n')
  await shot('cross-layer')
  await close()
  console.log('Bounded live progress, paging and following across 512 stages')
  const trace = commandPlan(dense, routes)
  function simulateTrace(active) {
    trace.stages.forEach((row, i) => {
      row.steps = Number(i <= active)
      row.state = i === active ? 'active' : i < active ? 'done' : 'waiting'
      if (i < active) row.result = '第 ' + (i + 1) + ' 步的测试结果。'
    })
    const at = Date.UTC(2026, 11, 12, 12, 45)
    const turn = {
      id: 'progress-sample',
      phase: 'thinking',
      model: 'AG · 示例',
      at,
      answer: '',
      input: '核对各工作区的任务进度。',
      steps: active + 1,
      files: [],
      drafts: [],
      workflow: trace
    }
    return swap({
      tasks: [{ id: 'inflight', wallet: 1, title: '项目进度示例', turns: [turn], updated: at }],
      active: 'inflight',
      currentTask: 'inflight'
    })
  }
  await simulateTrace(248)
  assert.equal(await at('.trace-list .step').count(), 12)
  assert.match(await at('.trace-list .step.active').innerText(), /249/)
  await btn('上一页步骤').click()
  await simulateTrace(261)
  assert.equal(await at('.trace-list .step.active').count(), 0)
  await btn('定位当前步骤').click()
  assert.match(await at('.trace-list .step.active').innerText(), /262/)
  await btn('进度').click()
  await at('.run-log .track').waitFor()
  assert.equal(await at('.run-log .track li').count(), 12)
  const active = at('.run-log .track li[data-status=active]')
  assert.match(await active.innerText(), /接收/)
  await active.scrollIntoViewIfNeeded()
  await shot('progress')
  await btn('查看执行图').click()
  const run = at('.run-inspection')
  await run.waitFor()
  assert.equal(await run.locator('.port,.edge-hit,[aria-label="网格吸附"]').count(), 0)
  const info = at('#run-info')
  assert.match(await info.innerText(), /步骤 262/)
  await btn('跟随执行').click()
  await simulateTrace(270)
  await settle()
  assert.match(await info.innerText(), /步骤 271/)
  assert.ok(await run.locator('[data-node=n271][data-state=active]').isVisible())
  assert.equal(await run.getByRole('button', { name: '停止任务', exact: true }).count(), 1)
  await shot('following')
  await info.locator('.branch').first().click()
  const stayed = await info.locator('.step-heading b').innerText()
  assert.notEqual(stayed, '271 · 步骤 271')
  await simulateTrace(289)
  assert.equal(await info.locator('.step-heading b').innerText(), stayed)
  assert.match(await info.locator('.output').innerText(), /测试结果/)
  assert.equal(await btn('跟随执行').getAttribute('aria-pressed'), 'false')
  await page.keyboard.press(mac ? 'Meta+f' : 'Control+f')
  await label('查找步骤').fill('进行中')
  await label('查找步骤').press('Enter')
  await settle()
  assert.match(await info.locator('.step-heading').innerText(), /步骤 290/)
  await board.focus()
  await page.keyboard.press('i')
  await page.keyboard.press('Delete')
  assert.ok(await at('[data-node=n290]').count())
  await page.keyboard.press('h')
  await page.keyboard.press('i')
  await shot('execution')
  for (const width of [1090, 930, 929, 670, 410]) {
    await page.setViewportSize({ width, height: width < 700 ? 540 : 725 })
    await settle()
    assert.equal(
      await run.evaluate(el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1),
      false
    )
    if (width === 670) {
      await btn('返回执行图').click()
      assert.equal(await info.count(), 0)
      await btn('执行详情').click()
      await info.waitFor()
    }
  }
  await page.setViewportSize({ width: 1560, height: 920 })
  await btn('关闭执行图').click()
  await run.waitFor({ state: 'hidden' })
  result.interactions.liveNetwork = true
  await simulateTrace(511)
  assert.equal(await at('.run-log .track li').count(), 8)
  assert.equal(await btn('下一页步骤').isDisabled(), true)
  result.interactions.followProgress = true
  result.interactions.tracePage = 12
  assert.deepEqual(errors, [])
  assert.equal(result.external, 0)
  await writeFile(join(evidence, 'pressure.json'), JSON.stringify(result, null, 2) + '\n')
  console.log('Pressure tests complete', JSON.stringify(result.interactions))
} finally {
  await browser.close()
}
