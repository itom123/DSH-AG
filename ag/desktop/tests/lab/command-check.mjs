// Renderer-only test of the editors and wallets. No models or AG credentials.
import assert from 'node:assert/strict'
import { launchOffline } from './offline.mjs'
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { root, output } from '../../scripts/runtime.mjs'
import { hash } from '../../scripts/sources.mjs'
import { commandPlan } from '../../src/commands.ts'
import { interruptWorkflow } from '../../src/workflow.ts'
const evidence = join(output, 'evidence'),
  dist = join(root, 'dist/ui')
await mkdir(evidence, { recursive: true })
const result = {
  environment: 'renderer-fixture',
  html: await hash(join(dist, 'index.html')),
  models: 0,
  external: 0,
  viewports: []
}
const browser = await launchOffline({ args: ['--disable-gpu'] })
try {
  const page = await browser.newPage({
    viewport: { width: 1300, height: 875 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block'
  })
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('dialog', async dialog => {
    errors.push('Unexpected browser dialog: ' + dialog.type())
    await dialog.dismiss()
  })
  page.setDefaultTimeout(4500)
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
  await page.addInitScript(() => {
    const wallets = [
      { groupId: 1, group: 'Claude 专属', platform: 'anthropic' },
      { groupId: 2, group: 'GPT 专属', platform: 'openai' },
      { groupId: 3, group: 'Composite · 项目分组', platform: 'composite' }
    ]
    const a = { id: 'Claude · 示例', images: true },
      b = { id: 'GPT · 示例', images: true }
    const models = { 1: [a], 2: [b], 3: [a, b] }
    // Both original labels intentionally fall back to the neutral family.
    models[2].push({ id: 'gpt-fixture-long-model-name-for-a-narrow-card', images: true })
    const at = Date.UTC(2026, 11, 12, 12, 45)
    const sample = {
      id: 'sample',
      title: '展览筹备方案',
      wallet: 1,
      updated: at,
      turns: [
        {
          id: 'first',
          input: '记一下团队的安排。',
          answer: '每周三下午复核进度，周五交付预览。',
          at,
          model: a.id,
          phase: 'done',
          steps: 1,
          drafts: [],
          files: []
        }
      ]
    }
    const s = {
      lab: true,
      wallets,
      walletId: 1,
      defaultWallet: 1,
      account: { keyId: 1, name: '示例用户', ...wallets[0] },
      workspace: '展览筹备',
      tasks: [sample],
      models: models[1],
      catalogs: { 1: models[1] },
      model: a.id,
      usage: { remaining: 10, requests: 0 },
      theme: 'light',
      dark: false,
      attachments: []
    }
    let push
    window.actions = []
    window.replies = []
    window.reviews = []
    document.addEventListener(
      'beforetoggle',
      event => {
        const dialog = event.target
        if (!(dialog instanceof HTMLDialogElement) || event.newState !== 'open') return
        if (dialog.querySelector('.request-check')) window.reviews.push('budget')
        if (dialog.matches('.act')) window.reviews.push('permission')
      },
      true
    )
    // Only the bridge supplies progress. Inspecting a trace, denying a tool or
    // requesting a stop must never submit another task or invent a terminal state.
    window.progress = ({ id, workflow, phase, steps, approval, error }) => {
      if (sample.turns.at(-1).id !== id)
        sample.turns.push({
          id,
          at: at + sample.turns.length * 1000,
          model: a.id,
          input: '核对展览安排。',
          answer: '',
          files: [],
          drafts: []
        })
      const turn = sample.turns.at(-1)
      Object.assign(turn, { workflow, phase, steps })
      if (error) turn.error = error
      else delete turn.error
      s.active = phase === 'thinking' ? sample.id : undefined
      s.approval = approval
      push(structuredClone(s))
    }
    window.ag = {
      platform: 'win32',
      onLanguage(fn) {
        window.applyLanguage = fn
        return () => {}
      },
      listen(fn) {
        push = fn
        return () => {}
      },
      async send(action) {
        window.actions.push(action.type)
        switch (action.type) {
          case 'focus':
            s.currentTask = action.task
            break
          case 'catalog':
            s.catalogs[action.wallet] = models[action.wallet]
            break
          case 'wallet':
            if (action.scope === 'default') s.defaultWallet = action.wallet
            else {
              sample.wallet = s.walletId = action.wallet
              s.catalogs[action.wallet] = s.models = models[action.wallet]
              s.model = s.models[0].id
            }
            break
          case 'memory':
            if (action.scope === 'task') sample.memory = action.book
            else s.personalMemory = action.book
            break
          case 'storeTemplate':
            s.templates = [{ id: 'fixture', name: action.name, graph: action.graph }]
            break
          case 'removeTemplate':
            s.templates = s.templates.filter(t => t.id !== action.id)
            break
          case 'graph':
            sample.graph = action.graph
            break
          case 'approve':
            window.replies.push(action)
            s.approval = undefined
            break
          case 'stop':
            window.replies.push(action)
            break
          case 'state':
            break
          default:
            throw Error('unexpected action: ' + action.type)
        }
        return structuredClone(s)
      }
    }
    window.preferences = ({ dark = s.dark, wallets = s.wallets }) => {
      s.dark = dark
      s.wallets = wallets
      push(structuredClone(s))
    }
  })
  const shot = name =>
    page.screenshot({ path: join(evidence, 'sample-' + name + '.png'), animations: 'disabled', scale: 'css' })
  const btn = name => page.getByRole('button', { name, exact: true }),
    label = name => page.getByLabel(name, { exact: true })
  const state = () => page.evaluate(() => window.ag.send({ type: 'state' }))
  const settle = () =>
    page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  const viewport = async (width, height) => {
    await page.setViewportSize({ width, height })
    await settle()
  }
  // Exercise the renderer's language subscription without changing the task data.
  const language = async code => {
    await page.evaluate(code => window.applyLanguage(code), code)
    await settle()
    assert.equal(await page.locator('html').getAttribute('lang'), code === 'en' ? 'en-GB' : 'zh-CN')
  }
  const preferences = async values => {
    await page.evaluate(values => window.preferences(values), values)
    await settle()
  }
  const inside = async selector => {
    const bounds = await page.locator(selector).first().boundingBox()
    const { width, height } = page.viewportSize()
    assert.ok(
      bounds &&
        bounds.x >= -1 &&
        bounds.x + bounds.width <= width + 1 &&
        bounds.y >= 42 &&
        bounds.y + bounds.height <= height + 1,
      selector + ' ' + JSON.stringify(bounds)
    )
  }
  await page.goto('https://ag-renderer.test/index.html')
  await page.locator('.recents button').click()
  await page.evaluate(() => document.fonts.ready)
  console.log('Wallet picker')
  await btn('切换分组').click()
  await label('新对话的默认分组').selectOption('2')
  assert.equal((await state()).walletId, 1)
  await label('本次会话分组').selectOption('3')
  await settle()
  await inside('#choose-wallet')
  await shot('wallet')
  assert.equal((await state()).walletId, 3)
  await label('本次会话分组').selectOption('1')
  await btn('收起分组').click()
  console.log('Memory scope, explicit import and privacy')
  await btn('记住').click()
  const answer = (await state()).tasks[0].turns[0].answer
  assert.equal(await label('记忆内容').inputValue(), answer)
  await btn('全局').click()
  assert.equal(await label('记忆内容').inputValue(), answer)
  await btn('加入记忆').click()
  await btn('AGENTS.md').click()
  const file = page.locator('.memory-editor input[type=file]')
  await file.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('excluded') })
  await page.locator('.memory-editor [role=alert]').waitFor()
  const instruction = '按重要性列出行动项，日期使用年、月、日。'
  await file.setInputFiles({ name: 'CLAUDE.md', mimeType: 'text/markdown', buffer: Buffer.from(instruction) })
  await page.waitForFunction(() => document.querySelector('.instructions').value.length > 0)
  assert.equal(await label('AGENTS.md 内容').inputValue(), instruction)
  await btn('本次会话').click()
  assert.equal(await label('AGENTS.md 内容').inputValue(), '')
  await label('AGENTS.md 内容').fill('给出面向策展团队的简短建议。')
  await btn('记忆库 · 0').click()
  const entry = label('记忆内容')
  await entry.fill('预览展在北厅举行。')
  await btn('加入记忆').click()
  await entry.fill('首场预览仅邀请项目团队。')
  await btn('加入记忆').click()
  await btn('编辑记忆 1').click()
  await entry.fill('首场预览仅邀请项目团队和参展人。')
  await btn('更新条目').click()
  await label('启用记忆 2').uncheck()
  await label('搜索记忆').fill('首场')
  assert.equal(await page.locator('.memory-editor li').count(), 1)
  await label('搜索记忆').clear()
  await shot('memory')
  await btn('保存').click()
  const saved = await state()
  assert.deepEqual(
    saved.personalMemory.entries.map(e => e.text),
    [answer]
  )
  assert.deepEqual(
    saved.tasks[0].memory.entries.map(e => e.enabled),
    [true, false]
  )
  assert.equal(saved.personalMemory.instructions, instruction)
  assert.notEqual(saved.tasks[0].memory.instructions, instruction)
  await btn('记忆与指令').click()
  await btn('删除记忆 2').click()
  await label('发送时使用').uncheck()
  await btn('关闭记忆').click()
  await btn('放弃修改').click()
  assert.equal((await state()).tasks[0].memory.entries.length, 2)
  console.log('Command editor')
  await btn('指挥画布').click()
  const nodes = page.locator('.board-node'),
    editor = page.locator('#step-editor'),
    edges = page.locator('.plane .edge')
  const apply = btn('应用到本轮')
  const view = page.locator('.command-editor .viewport')
  const node = i => nodes.nth(i),
    face = i => node(i).locator('.drag-face')
  const pressed = async (button, value) =>
    assert.equal(await button.getAttribute('aria-pressed'), String(value))
  const focused = async control => assert.ok(await control.evaluate(el => el === document.activeElement))
  const text = async control => (await control.innerText()).trim().replace(/\s+/g, ' ')
  const checkStep = async (inspector, index, name) => {
    const number = String(index + 1).padStart(2, '0')
    const key = inspector.locator('.step-key')
    assert.equal(await text(key.locator('.step-number:visible')), number)
    assert.equal(await text(key.locator('b:visible')), name)
    assert.equal(await text(node(index).locator('.name small')), number)
    assert.equal(await text(node(index).locator('.name b')), name)
    await pressed(face(index), true)
    assert.equal(await nodes.locator('.drag-face[aria-pressed=true]').count(), 1)
  }
  const positions = () =>
    nodes.evaluateAll(cards => cards.map(el => [el.dataset.node, el.offsetLeft, el.offsetTop]))
  const reviews = () => page.evaluate(() => window.reviews)
  const composing = (control, key) => control.dispatchEvent('keydown', { key, isComposing: true })
  const imeEnter = async control => {
    await composing(control, 'Enter')
    await focused(control)
    await control.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 })
    await focused(control)
  }
  async function selectedTitle() {
    const [one, two, three] = await nodes.locator('.name').evaluateAll(headings =>
      headings.map(el => {
        const { color, backgroundColor } = getComputedStyle(el)
        return { color, backgroundColor }
      })
    )
    assert.deepEqual(one, two, 'unselected titles must not be tinted by model family')
    assert.notEqual(three.backgroundColor, one.backgroundColor)
    assert.notEqual(three.color, one.color)
    await pressed(face(2), true)
    assert.equal(await nodes.locator('.drag-face[aria-pressed=true]').count(), 1)
  }
  async function centre(el) {
    const box = await el.boundingBox()
    assert.ok(box)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  async function drag(from, to, button = 'left') {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down({ button })
    await page.mouse.move(to.x, to.y, { steps: 12 })
    await page.mouse.up({ button })
    await settle()
  }
  await settle()
  assert.equal(await nodes.count(), 3)
  assert.equal(await nodes.locator('.node-requests').count(), 0)
  assert.equal(await edges.count(), 2)
  assert.equal(await page.locator('.plane .edge-hit').count(), 2)
  const ports = nodes.locator('.port')
  assert.equal(await ports.count(), 6)
  assert.ok(await ports.evaluateAll(all => all.every(el => el.offsetHeight >= 28 && el.offsetWidth >= 28)))
  const tips = view.locator('#arrow-route path')
  assert.equal(await tips.count(), 1, 'coincident curve arrivals share one tip')
  await shot('initial-board')
  const mid = await centre(page.locator('.viewport'))
  const initial = await centre(face(0))
  await drag({ x: mid.x, y: mid.y - 185 }, { x: mid.x + 60, y: mid.y - 165 })
  assert.ok((await centre(face(0))).x > initial.x + 50)
  // A manual view keeps the same world point at its centre across resizes.
  await view.press('0')
  await view.press('=')
  const offset = async () => {
    const p = await centre(face(0)),
      c = await centre(view)
    return { x: p.x - c.x, y: p.y - c.y }
  }
  const beforeResize = await offset()
  await viewport(1160, 810)
  const afterResize = await offset()
  assert.ok(Math.abs(afterResize.x - beforeResize.x) < 1 && Math.abs(afterResize.y - beforeResize.y) < 1)
  assert.equal(await page.locator('.percent').innerText(), '125%')
  await viewport(1300, 875)
  await btn('适应画布').click()
  await settle()
  const start = await centre(face(0))
  await drag(start, { x: start.x + 35, y: start.y + 19 })
  assert.ok((await centre(face(0))).x > start.x + 25)
  await btn('撤销上次调整').click()
  assert.ok(Math.abs((await centre(face(0))).x - start.x) < 1)
  await btn('重做').click()
  assert.ok((await centre(face(0))).x > start.x + 25)
  await face(0).press('ArrowRight')
  await btn('自动排版').click()
  console.log('Canvas keyboard, composition and view controls')
  const arranged = await positions()
  await composing(view, 'Delete')
  await composing(view, 'g')
  assert.deepEqual(await positions(), arranged)
  await pressed(btn('网格吸附'), true)
  await view.press('g')
  await pressed(btn('网格吸附'), false)
  await view.press('g')
  const path = () => edges.first().getAttribute('d')
  const curved = await path()
  await view.press('s')
  await pressed(btn('曲线连线'), false)
  assert.notEqual(await path(), curved)
  assert.equal(await tips.count(), 2, 'the straight arrivals have distinct tangents')
  await view.press('s')
  assert.equal(await path(), curved)
  assert.equal(await tips.count(), 1)
  await view.press('i')
  assert.equal(await page.locator('.plane .edge:visible').count(), 1)
  await view.press('i')
  await view.press('n')
  await pressed(btn('只看相邻连线'), true)
  await view.press('i')
  await view.press('Shift+h')
  assert.ok(Math.abs((await centre(face(0))).x - mid.x) < 1)
  await view.press('h')
  assert.ok(Math.abs((await centre(face(0))).x - start.x) < 1)
  await view.press('o')
  await page.getByRole('img', { name: '网络总览' }).waitFor()
  await view.press('o')
  await view.press('F1')
  await page.getByRole('region', { name: '画布操作' }).waitFor()
  await page.keyboard.press('Escape')
  await focused(view)
  await view.press('Shift+t')
  const search = label('查找步骤')
  await search.fill('方案 B')
  assert.equal(await text(page.locator('.result-list button > small:first-child')), '02')
  await search.dispatchEvent('compositionstart')
  await search.dispatchEvent('keydown', { key: 'Enter' })
  await focused(search)
  await search.dispatchEvent('compositionend')
  await imeEnter(search)
  await pressed(face(0), true)
  await search.press('Enter')
  await pressed(face(1), true)
  await view.press('Shift+b')
  const region = editor.getByLabel('分区名称')
  await focused(region)
  await region.fill('输入法候选')
  await imeEnter(region)
  assert.equal(await page.locator('.region-title').count(), 0)
  await region.clear()
  await view.press('h')
  assert.deepEqual(await positions(), arranged)
  await face(2).click()
  const sources = editor.locator('.source input')
  await sources.nth(0).uncheck()
  await sources.nth(1).uncheck()
  assert.equal(await edges.count(), 0)
  assert.ok(await apply.isDisabled())
  const output = i => node(i).locator('.outlet'),
    input = i => node(i).locator('.inlet')
  await drag(await centre(output(0)), await centre(input(2)))
  assert.equal(await edges.count(), 1)
  await output(1).click()
  await input(2).hover()
  assert.equal(await edges.count(), 1)
  assert.ok(await node(2).evaluate(el => el.matches('.canDrop.receiving:not(.refused)')))
  const ghost = page.locator('.plane .ghost')
  assert.notEqual(await ghost.evaluate(el => getComputedStyle(el).strokeDasharray), 'none')
  await shot('canvas-link')
  await input(2).click()
  assert.equal(await edges.count(), 2)
  assert.equal(await ghost.count(), 0)
  const rejected = '不能重复连接或形成循环。'
  const refusal = page.locator('.command-editor footer .status [role=status]')
  const checkRejected = async i => {
    assert.ok(await node(i).evaluate(el => el.matches('.refused:not(.canDrop)')))
    assert.equal(await input(i).getAttribute('aria-description'), rejected)
    assert.equal(await input(i).getAttribute('title'), rejected)
    assert.ok(await input(i).locator('svg').isVisible())
  }
  await output(0).press('Enter')
  await checkRejected(2)
  await input(2).press('Enter')
  assert.equal(await edges.count(), 2)
  assert.equal(await text(refusal), rejected)
  await page.keyboard.press('Escape')
  await output(2).click()
  await input(1).hover()
  await checkRejected(1)
  assert.ok(await ghost.evaluate(el => el.classList.contains('refused')))
  await input(1).click()
  assert.equal(await edges.count(), 2)
  assert.equal(await text(refusal), rejected)
  await shot('canvas-rejected')
  await language('en')
  const rejectedEn = 'Connections must be unique and cannot form loops.'
  if (await refusal.isVisible()) assert.equal(await text(refusal), rejectedEn)
  await page.keyboard.press('Escape')
  await output(2).press('Enter')
  assert.equal(await input(1).getAttribute('aria-description'), rejectedEn)
  await input(1).press('Enter')
  assert.equal(await text(refusal), rejectedEn)
  assert.equal(await edges.count(), 2)
  await page.keyboard.press('Escape')
  await face(0).click()
  await language('zh')
  const originalWallets = (await state()).wallets
  const unlink = group =>
    preferences({
      wallets: originalWallets.map(w => (w.groupId === 2 ? { ...w, linked: false, group } : w))
    })
  const groupOption = name => editor.getByLabel(name).locator('option[value="2"]').textContent()
  // An unused disconnected group must not block an otherwise valid layout.
  await unlink('   ')
  assert.ok(await apply.isEnabled())
  assert.equal(await groupOption('模型分组'), '不可用分组 · 未连接')
  await language('en')
  assert.equal(await groupOption('Model group'), 'Group unavailable · Not connected')
  await language('zh')
  await preferences({ wallets: originalWallets })
  await editor.getByLabel('步骤名称').fill('审阅场地与日程')
  await editor.getByLabel('本步分工').fill('核对开放时间，列出可能的布展冲突。')
  await face(1).click()
  await editor.getByLabel('步骤名称').fill('比较交通与预算')
  await editor.getByLabel('模型分组').selectOption('2')
  assert.ok(await apply.isDisabled())
  const longModel = (await state()).catalogs[2][1].id
  await label('执行模型').selectOption(longModel)
  await face(2).click()
  assert.equal(await node(1).getAttribute('data-provider'), 'OpenAI')
  assert.notEqual(await node(0).getAttribute('data-provider'), 'OpenAI')
  assert.ok((await face(1).getAttribute('title')).includes(longModel))
  await selectedTitle()
  await face(1).click()
  await label('执行模型').selectOption('GPT · 示例')
  await face(2).click()
  await editor.getByLabel('模型分组').selectOption('3')
  await label('执行模型').selectOption('Claude · 示例')
  await btn('复制步骤').click()
  assert.equal(await nodes.count(), 4)
  assert.ok(await apply.isDisabled())
  await page.getByLabel(/并列输出/).check()
  assert.ok(await apply.isEnabled())
  await page.getByLabel(/并列输出/).uncheck()
  assert.ok(await apply.isDisabled())
  await btn('删除步骤').click()
  assert.equal(await nodes.count(), 3)
  await btn('自动排版').click()
  await face(2).click()
  // Store a manual placement so an accidental second auto-layout cannot pass.
  await face(2).press('ArrowDown')
  await face(2).press('Enter')
  await settle()
  const placement = await positions()
  assert.notDeepEqual(placement, arranged)
  await focused(face(2))
  assert.ok(await face(2).evaluate(el => el.matches(':focus-visible')))
  assert.deepEqual(
    await face(2).evaluate(el => {
      const ring = getComputedStyle(el, '::before')
      const border = getComputedStyle(el.closest('.board-node'), '::after')
      return [ring.outlineStyle, ring.outlineWidth, ring.outlineOffset, border.borderTopWidth]
    }),
    ['solid', '2px', '2px', '2px']
  )
  assert.deepEqual(await nodes.locator('.name small').allInnerTexts(), ['01', '02', '03'])
  const outputName = '核对与定稿'
  await checkStep(editor, 2, outputName)
  assert.equal(await label('选择步骤').inputValue(), placement[2][0])
  const sourceLabels = ['审阅场地与日程', '比较交通与预算']
  const checkSources = async (rows, start = 1) => {
    assert.equal(await rows.count(), 2)
    for (const [i, name] of sourceLabels.entries()) {
      const row = rows.nth(i)
      assert.equal(await text(row.locator('.source-number:visible')), String(start + i).padStart(2, '0'))
      assert.equal(await text(row.locator('.source-name:visible, .branch-name:visible')), name)
    }
  }
  await checkSources(editor.locator('.source:has(input:checked)'))
  await selectedTitle()
  await shot('canvas')
  await preferences({ dark: true })
  await selectedTitle()
  await shot('canvas-dark')
  await preferences({ dark: false })
  await language('en')
  await checkStep(editor, 2, outputName)
  assert.equal(await label('Step name').inputValue(), outputName)
  assert.equal(await label('Select step').inputValue(), placement[2][0])
  assert.equal(await text(editor.locator('legend')), 'Inputs from other steps · 2')
  assert.equal(await text(node(2).locator('.node-role')), 'Output')
  assert.ok(await btn('Save layout').isEnabled())
  assert.ok(await btn('Apply to this run').isEnabled())
  await checkSources(editor.locator('.source:has(input:checked)'))
  await shot('canvas-en')
  await language('zh')
  await btn('缩小画布').click()
  assert.notEqual(await page.locator('.percent').innerText(), '100%')
  await btn('适应画布').click()
  await btn('我的布局').click()
  await label('布局名称').fill('展览筹备双线审阅')
  await btn('存入布局库').click()
  await btn('载入布局 展览筹备双线审阅').waitFor()
  const template = (await state()).templates[0].graph
  assert.deepEqual(
    template.nodes.map(n => [n.id, n.x, n.y]),
    placement
  )
  assert.deepEqual(
    template.links,
    template.nodes.slice(0, 2).map(n => ({ from: n.id, to: template.nodes[2].id }))
  )
  await shot('library')
  await btn('收起布局库').click()
  await btn('空白').click()
  assert.equal(await nodes.count(), 0)
  assert.ok(await apply.isDisabled())
  assert.ok(await btn('创建第一个步骤').isEnabled())
  const empty = await centre(page.locator('.empty-board'))
  const area = await centre(view)
  assert.ok(Math.abs(empty.x - area.x) < 1 && Math.abs(empty.y - area.y) < 1)
  await btn('我的布局').click()
  await btn('载入布局 展览筹备双线审阅').click()
  assert.equal(await nodes.count(), 3)
  await btn('撤销上次调整').click()
  assert.equal(await nodes.count(), 0)
  await btn('重做').click()
  assert.equal(await edges.count(), 2)
  await btn('我的布局').click()
  await btn('移除布局 展览筹备双线审阅').click()
  await btn('确认移除').click()
  assert.deepEqual((await state()).templates, [])
  await btn('收起布局库').click()
  // A cached model is not evidence that a referenced group is still connected.
  const catalogReads = () => page.evaluate(() => window.actions.filter(type => type === 'catalog').length)
  const beforeDisconnect = await catalogReads()
  assert.equal((await state()).catalogs[2][0].id, 'GPT · 示例')
  assert.ok(await apply.isEnabled())
  await unlink('  GPT 专属  ')
  await face(1).click()
  const checkUnlinked = async (status, single, bulk) => {
    const group = 'GPT 专属 · ' + status
    assert.ok(await page.locator('.board-actions .primary').isDisabled())
    assert.ok(await page.locator('.board-actions .border').isEnabled())
    assert.equal(await text(page.locator('.command-editor footer .status .issue')), '02 · ' + group)
    const wallet = node(1).locator('.wallet-text.missing')
    assert.equal(await text(wallet.locator('.ellipsis:visible')), 'GPT 专属')
    assert.equal(await text(wallet.locator('.wallet-unlinked:visible')), '· ' + status)
    for (const attr of ['title', 'aria-label']) {
      const description = await face(1).getAttribute(attr)
      assert.ok(description.includes('02 · ' + sourceLabels[1]) && description.includes(group), description)
    }
    assert.equal(await editor.getByLabel(single).getAttribute('title'), group)
    assert.equal(await groupOption(single), group)
    await view.press('Control+a')
    assert.equal(await groupOption(bulk), group)
    await face(1).click()
  }
  await checkUnlinked('未连接', '模型分组', '批量选择分组')
  await language('en')
  await checkUnlinked('Not connected', 'Model group', 'Group for selection')
  await language('zh')
  await apply.dispatchEvent('click')
  await settle()
  assert.ok(await editor.isVisible())
  await btn('保存布局').click()
  await editor.waitFor({ state: 'hidden' })
  assert.equal(await catalogReads(), beforeDisconnect)
  await preferences({ wallets: originalWallets })
  assert.equal(await page.locator('.picked-graph').count(), 0)
  assert.deepEqual((await state()).tasks[0].graph, template)
  assert.deepEqual(await reviews(), [])
  assert.deepEqual(
    (await state()).tasks[0].graph.nodes.map(n => n.wallet),
    [1, 2, 3]
  )
  await btn('指挥画布').click()
  await btn('项目评审').click()
  assert.match(await page.locator('.command-editor footer .status').innerText(), /10\s*步\s*·\s*12\s*条连线/)
  await btn('撤销上次调整').click()
  assert.deepEqual(await positions(), placement)
  assert.equal(await nodes.locator('.wallet-unlinked').count(), 0)
  assert.ok(await apply.isEnabled())
  await btn('空白').click()
  await btn('创建第一个步骤').click()
  await btn('添加步骤').click()
  assert.equal(await nodes.count(), 2)
  // At 50% the selected outlet's hit area covers the next inlet, 8 CSS px away.
  await view.press('0')
  const adjacent = [
    [0, 0],
    [240, 0]
  ]
  for (const [i, [left, top]] of adjacent.entries()) {
    const [, x, y] = (await positions())[i]
    const p = await centre(face(i))
    await drag(p, { x: p.x + left - x, y: p.y + top - y })
  }
  assert.deepEqual(
    (await positions()).map(row => row.slice(1)),
    adjacent
  )
  await face(0).click()
  const pivot = await centre(view)
  await drag({ x: pivot.x, y: pivot.y - 100 }, { x: pivot.x, y: pivot.y + 50 }, 'middle')
  assert.equal(await page.locator('.percent').innerText(), '50%')
  await pressed(face(0), true)
  const from = await centre(output(0))
  const to = await centre(input(1))
  assert.ok(Math.abs(to.x - from.x - 8) < 0.5 && Math.abs(to.y - from.y) < 0.5)
  await drag(from, to)
  assert.equal(await edges.count(), 1)
  await pressed(face(1), true)
  assert.ok(await sources.first().isChecked())
  await btn('关闭画布').click()
  await btn('放弃修改').click()
  await btn('指挥画布').click()
  assert.equal(await nodes.count(), 3)
  assert.deepEqual(await positions(), placement)
  await apply.click()
  await page.locator('.picked-graph').waitFor()
  assert.deepEqual((await state()).tasks[0].graph, template)
  assert.deepEqual(await reviews(), [])
  await shot('summary')
  // Only explicit submission opens the three-wallet review. Cancel it.
  const draft = label('任务内容')
  await draft.fill('核对展览安排。')
  await btn('发送任务').click()
  await page.locator('.request-check').waitFor()
  assert.match(await page.locator('.review-total').innerText(), /最多\s*12\s*次请求/)
  assert.equal(await page.locator('.review-rows [role=listitem]').count(), 3)
  await btn('返回检查').click()
  assert.equal(await draft.inputValue(), '核对展览安排。')
  await draft.clear()
  await btn('回到单模型').click()
  async function resizeInspector(pane) {
    const grip = page.locator('[role=separator][aria-controls="' + pane + '"]')
    const original = await grip.getAttribute('aria-valuenow')
    await view.press('0')
    await view.press('=')
    await grip.press('ArrowLeft')
    assert.ok(Number(await grip.getAttribute('aria-valuenow')) > Number(original))
    await grip.press('0')
    assert.equal(await grip.getAttribute('aria-valuenow'), original)
    assert.equal(await page.locator('.percent').innerText(), '125%')
    await view.press('h')
    await settle()
  }
  async function returnFromDrawer(pane, back, open) {
    assert.equal(await page.locator('[role=separator][aria-controls="' + pane + '"]').count(), 0)
    await focused(btn(back))
    const current = view.locator('.board-node.current')
    const id = await current.getAttribute('data-node')
    await btn(back).press('Enter')
    await page.locator('#' + pane).waitFor({ state: 'hidden' })
    assert.equal(await current.getAttribute('data-node'), id)
    await focused(current.locator('.drag-face'))
    for (const [key, target] of [
      ['f', current.locator('.drag-face')],
      ['F1', page.locator('.drawing .network-panel.help button')],
      [pane === 'step-editor' ? 'Control+f' : 'Shift+t', search]
    ]) {
      await btn(open).click()
      await focused(btn(back))
      await page.keyboard.press(key)
      await page.locator('#' + pane).waitFor({ state: 'hidden' })
      await focused(target)
      if (key !== 'f') {
        await page.keyboard.press('Escape')
        await focused(view)
      }
    }
    await view.press('h')
    await settle()
    assert.deepEqual(await positions(), placement)
  }
  for (const [width, height] of [
    [1090, 698],
    [930, 670],
    [929, 670],
    [910, 650],
    [670, 540],
    [540, 540],
    [410, 550]
  ]) {
    console.log('Commands viewport', width, height)
    await viewport(width, height)
    await btn('指挥画布').click()
    await settle()
    await inside('.command-editor')
    await inside('.command-editor footer button.primary')
    await btn('适应画布').click()
    await settle()
    assert.equal(await btn('步骤设置').getAttribute('aria-expanded'), String(width >= 930))
    if (width === 670) await shot('canvas-small')
    if (width < 930) await btn('步骤设置').click()
    await inside('#step-editor')
    const measure = await page.locator('.board-frame').evaluate(el => ({
      height: el.querySelector('.viewport').clientHeight,
      overflow: el.scrollWidth - el.clientWidth,
      inspector: el.querySelector('aside').scrollWidth - el.querySelector('aside').clientWidth
    }))
    assert.ok(measure.height > 96 && measure.overflow <= 1 && measure.inspector <= 1, JSON.stringify(measure))
    result.viewports.push({ width, height, ...measure })
    if (width === 930) await resizeInspector('step-editor')
    if (width === 929) await returnFromDrawer('step-editor', '返回画布', '步骤设置')
    await btn('关闭画布').click()
    await btn('记忆与指令').click()
    await inside('.memory-editor footer button.primary')
    await btn('关闭记忆').click()
    await btn('切换分组').click()
    await settle()
    await inside('#choose-wallet')
    await btn('收起分组').click()
  }
  console.log('Execution map on the stored layout with synthetic bridge updates')
  await viewport(1300, 875)
  const { tasks, wallets } = await state()
  const workflow = commandPlan(tasks[0].graph, wallets)
  const [first, second, last] = workflow.stages
  const run = page.locator('.run-inspection')
  const info = run.locator('#run-info')
  const follow = btn('跟随执行')
  const stop = run.getByRole('button', { name: '停止任务', exact: true })
  const replies = () => page.evaluate(() => window.replies)
  const publish = async (id, steps, phase = 'thinking', fields = {}) => {
    await page.evaluate(value => window.progress(value), { id, workflow, phase, steps, ...fields })
    await settle()
  }
  const openTrace = async (id, expectedPlacement = placement) => {
    await page.locator('[data-turn="' + id + '"] .map-execution').click()
    await run.waitFor()
    await settle()
    assert.equal(await run.locator('.port,.edge-hit,[aria-label="网格吸附"]').count(), 0)
    assert.equal(await edges.count(), 2)
    assert.deepEqual(await positions(), expectedPlacement)
  }
  const readings = []
  // Completion, phase and the turn's actual requests are separate readouts.
  const completed = run.locator('.tools > b[role=status]')
  const runState = run.locator('.tools .run-state[role=status]')
  const total = run.locator('footer .status > b')
  const stepResult = info.locator('.step-result[role=status]')
  const issue = run.locator('footer .status > .issue[role=status]:visible')
  const branches = info.locator('.relations').first().locator('.branch')
  const checkCard = async (index, state, label, requests) => {
    const card = run.locator('.board-node[data-node="' + placement[index][0] + '"]')
    assert.equal(await card.getAttribute('data-state'), state)
    const status = card.locator('.node-status:visible')
    const badge = status.locator('.node-requests')
    if (requests) {
      const number = requests.split(' ')[0]
      assert.ok(await badge.isVisible())
      assert.equal(await text(badge), number)
      assert.equal((await text(status)).replace(/\s*·\s*/g, ' · '), label + ' · ' + number)
    } else {
      assert.equal(await badge.count(), 0)
      assert.equal(await text(status), label)
    }
    for (const attr of ['aria-label', 'title']) {
      const details = await card.locator('.drag-face').getAttribute(attr)
      assert.ok(details?.includes(label), attr + ' ' + details)
      assert.deepEqual(details.match(/\S+ (?:次请求|requests?\b)/g) ?? [], requests ? [requests] : [])
    }
  }
  const checkProgress = async (done, requests, phase) => {
    assert.equal(await text(completed), '已完成 ' + done + ' / 3 步')
    assert.equal(await text(runState), phase)
    assert.equal(await text(total), requests + ' 次模型请求')
    assert.equal(await run.locator('.run-meter i').count(), 3)
    assert.equal(await run.locator('.run-meter .filled').count(), done)
    assert.deepEqual(await positions(), placement)
    readings.push({ phase, completed: done, requests })
  }
  Object.assign(first, { state: 'done', steps: 1, result: '场地时间已复核。' })
  Object.assign(second, { state: 'active', steps: 1 })
  await publish('progress', 2)
  await openTrace('progress')
  await checkProgress(1, 2, '执行中')
  await checkStep(info, 1, sourceLabels[1])
  await checkCard(0, 'done', '已完成', '1 次请求')
  await checkCard(2, 'waiting', '等待', '0 次请求')
  await language('en')
  await checkCard(2, 'waiting', 'Waiting', '0 requests')
  await language('zh')
  await follow.click()
  Object.assign(second, { state: 'done', result: '交通预算已复核。' })
  Object.assign(last, { state: 'active', steps: 1 })
  await publish('progress', 3)
  await pressed(follow, true)
  await selectedTitle()
  await checkProgress(2, 3, '执行中')
  await checkStep(info, 2, outputName)
  assert.equal(await text(run.locator('.now-step .source-number')), '03')
  await checkSources(branches)
  assert.equal(await info.locator('.relations .branch').count(), 2)
  await checkCard(2, 'active', '进行中', '1 次请求')
  assert.equal(await text(stepResult), '进行中 · 1 次模型请求')
  assert.ok(await stop.isEnabled())
  await shot('canvas-running')
  await language('en')
  await checkStep(info, 2, outputName)
  await checkSources(branches)
  assert.equal(await text(completed), 'Complete 2 / 3 steps')
  assert.equal(await text(runState), 'Running')
  assert.equal(await text(total), '3 model requests')
  await checkCard(2, 'active', 'In progress', '1 request')
  assert.equal(await text(stepResult), 'In progress · 1 model request')
  await pressed(btn('Follow run'), true)
  assert.ok(await run.getByRole('button', { name: 'Stop task', exact: true }).isEnabled())
  await shot('canvas-running-en')
  await language('zh')
  await info.locator('.branch').first().click()
  await pressed(follow, false)
  await checkStep(info, 0, sourceLabels[0])
  assert.equal(await branches.count(), 0)
  assert.equal(await text(info.locator('.relations .branch .source-number')), '03')
  assert.match(await info.locator('.output').innerText(), /场地时间已复核/)
  last.steps = 2
  await publish('progress', 4)
  await checkCard(2, 'active', '进行中', '2 次请求')
  await pressed(face(0), true)
  await follow.click()
  await pressed(face(2), true)
  interruptWorkflow(workflow, false)
  await publish('progress', 4, 'failed', { error: 'partial' })
  await checkProgress(2, 4, '失败')
  await checkStep(info, 2, outputName)
  await checkCard(2, 'failed', '未完成', '2 次请求')
  assert.equal(await text(stepResult), '失败 · 2 次模型请求')
  assert.ok(await stepResult.locator('svg').isVisible())
  assert.equal(await text(issue), '模型输出中断。请核对站内用量和已有的工具执行结果。')
  assert.equal(await follow.count(), 0)
  assert.equal(await stop.count(), 0)
  await shot('canvas-failed')
  await language('en')
  assert.equal(await text(completed), 'Complete 2 / 3 steps')
  assert.equal(await text(runState), 'Failed')
  await checkCard(2, 'failed', 'Incomplete', '2 requests')
  assert.equal(await text(stepResult), 'Failed · 2 model requests')
  assert.equal(await text(total), '4 model requests')
  assert.equal(
    await text(issue),
    'Model output was interrupted. Check usage on AG and review any tool results.'
  )
  await shot('canvas-failed-en')
  await language('zh')
  await branches.first().click()
  await btn('查看需核对的步骤').click()
  await checkStep(info, 2, outputName)
  await btn('返回对话').click()
  assert.deepEqual(await reviews(), ['budget'])
  assert.deepEqual(await replies(), [])

  // Native history can retain the failed phase and actual counts without a cause.
  await publish('phase-only', 4, 'failed')
  await openTrace('phase-only')
  assert.equal(await text(runState), '失败')
  assert.equal(await text(stepResult), '失败 · 2 次模型请求')
  assert.equal(await text(issue), '未完成 · 查看需核对的步骤')
  await language('en')
  assert.equal(await text(runState), 'Failed')
  assert.equal(await text(stepResult), 'Failed · 2 model requests')
  assert.equal(await text(issue), 'Incomplete · Review flagged steps')
  await language('zh')
  await btn('返回对话').click()

  Object.assign(last, { state: 'active', steps: 1 })
  await publish('cancel', 3)
  await viewport(930, 725)
  await openTrace('cancel')
  await resizeInspector('run-info')
  await btn('关闭执行图').click()
  await viewport(929, 725)
  await openTrace('cancel')
  assert.equal(await btn('执行详情').getAttribute('aria-expanded'), 'false')
  await checkCard(2, 'active', '进行中', '1 次请求')
  await btn('执行详情').click()
  await inside('#run-info')
  await returnFromDrawer('run-info', '返回执行图', '执行详情')
  const permission = {
    id: 'read',
    stage: last.label,
    model: last.model,
    tool: 'Read',
    target: '安排.txt',
    workdir: '展览筹备'
  }
  await publish('cancel', 3, 'thinking', { approval: permission })
  await btn('拒绝').click()
  const denial = { type: 'approve', id: permission.id, allow: false }
  assert.deepEqual(await replies(), [denial])
  await inside('.run-inspection footer .stop')
  await stop.click()
  assert.deepEqual(await replies(), [denial, { type: 'stop' }])
  interruptWorkflow(workflow, true)
  await publish('cancel', 3, 'stopped')
  await checkProgress(2, 3, '已停止')
  assert.equal(await info.count(), 0)
  await checkCard(2, 'stopped', '已停止', '1 次请求')
  assert.equal(await text(issue), '任务已停止。已产生的模型调用仍可能计费。')
  assert.equal(await stop.count(), 0)
  await language('en')
  assert.equal(await btn('Run details').getAttribute('aria-expanded'), 'false')
  await checkCard(2, 'stopped', 'Stopped', '1 request')
  assert.equal(await text(runState), 'Stopped')
  assert.equal(await text(issue), 'Task stopped. Earlier model requests may still incur charges.')
  await language('zh')
  await btn('返回对话').click()
  // A prior turn can store its output first. The inspector and direct input
  // numbers must use that frozen display order, even though it executes last.
  const [left, right, resultNode] = template.nodes
  const prior = commandPlan({ ...template, nodes: [resultNode, left, right] }, wallets)
  assert.deepEqual(
    prior.stages.map(s => s.layout.order),
    [1, 2, 0]
  )
  for (const stage of prior.stages) Object.assign(stage, { state: 'done', steps: 1 })
  await viewport(1300, 875)
  const priorPlacement = [placement[2], placement[0], placement[1]]
  await publish('prior', 3, 'done', { workflow: prior })
  await openTrace('prior', priorPlacement)
  await checkStep(info, 0, outputName)
  await checkSources(branches, 2)
  assert.equal(await issue.count(), 0)
  assert.equal(await text(completed), '已完成 3 / 3 步')
  assert.equal(await text(total), '3 次模型请求')
  await btn('返回对话').click()

  // No flagged step. Inherited issue keys and invalid counts must not supply data.
  const malformed = structuredClone(prior)
  delete malformed.stages[0].steps
  malformed.stages[1].steps = -1
  await publish('malformed', 3, 'failed', { workflow: malformed, error: 'constructor' })
  await openTrace('malformed', priorPlacement)
  await checkCard(0, 'done', '已完成')
  await checkCard(1, 'done', '已完成')
  await checkCard(2, 'done', '已完成', '1 次请求')
  assert.equal(await text(total), '3 次模型请求')
  assert.equal(await text(issue), '未完成 · 核对会话')
  await language('en')
  assert.equal(await text(issue), 'Incomplete · Check session')
  await language('zh')
  await btn('返回对话').click()
  assert.deepEqual((await state()).tasks[0].graph, template)
  assert.deepEqual(await reviews(), ['budget', 'permission'])
  const actions = await page.evaluate(() => window.actions)
  const setup = ['state', 'focus', 'wallet', 'memory', 'catalog', 'storeTemplate', 'removeTemplate']
  assert.deepEqual(
    actions.filter(s => !setup.includes(s)),
    ['graph', 'graph', 'approve', 'stop']
  )
  result.models = actions.filter(s => s === 'run').length
  assert.equal(result.models, 0)
  assert.equal(result.external, 0)
  assert.deepEqual(errors, [])
  Object.assign(result, {
    canvas: {
      platform: process.platform,
      locale: 'zh-CN',
      interfaceLanguages: ['zh-CN', 'en-GB'],
      source: 'synthetic bridge snapshots',
      readings,
      prompts: await reviews(),
      replies: await replies(),
      preservedPlacement: true,
      drawerWidths: [929, 930],
      keyboardAndSyntheticIME: true
    },
    clippedAnswerScopeMove: true,
    library: true,
    pan: true,
    multipleOutputs: true,
    legacyInstructionsImported: true,
    notesEdited: true,
    nativeScopePicker: true,
    wallets: 3,
    drag: true,
    undo: true,
    redo: true,
    connectByPointer: true,
    connectByClick: true,
    linkCycleRefused: true,
    layoutRestored: true,
    applyWithoutSend: true
  })
  await writeFile(join(evidence, 'renderer-commands.json'), JSON.stringify(result, null, 2) + '\n')
  console.log('Command graph and private scopes passed without network or inference')
} finally {
  await browser.close()
}
