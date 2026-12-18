// Deterministic renderer fixture, deliberately separate from native AG sign-in,
// the real local models, and provider receipts. No browser traffic is allowed.
import assert from 'node:assert/strict'
import { launchOffline } from './offline.mjs'
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { root, output } from '../../scripts/runtime.mjs'
import { hash } from '../../scripts/sources.mjs'
const evidence = join(output, 'evidence')
await mkdir(evidence, { recursive: true })
const dist = join(root, 'dist/ui')
const results = {
  environment: 'renderer-fixture',
  html: await hash(join(dist, 'index.html')),
  externalRequests: 0,
  modelRequests: 0,
  platforms: []
}
const browser = await launchOffline({ args: ['--disable-gpu'] })
const sample = [
  '## 项目进度',
  '',
  '| 工作组 | 已完成 | 本周变化 |',
  '| --- | ---: | ---: |',
  '| 研究 | 65% | +12 |',
  '| 设计 | 80% | -3 |',
  '| 交付 | 45% | +6 |',
  '',
  '```mermaid',
  'flowchart LR',
  'A[核对资料] --> B[整理进度] --> C[确认交付]',
  '```'
].join('\n')

async function run(platform) {
  const ctx = await browser.newContext({
    viewport: { width: 1290, height: 960 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block'
  })
  const page = await ctx.newPage()
  const errors = []
  page.setDefaultTimeout(5500)
  page.on('pageerror', e => errors.push(e.name))
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (
      url.origin === 'https://ag-renderer.test' &&
      /^\/(?:index\.html|assets\/[\w.-]+\.(?:woff2|css|js))$/.test(url.pathname)
    ) {
      await route.fulfill({ path: join(dist, url.pathname.slice(1)) })
      return
    }
    results.externalRequests++
    await route.abort()
  })
  await page.addInitScript(
    ({ platform, sample }) => {
      const at = Date.UTC(2026, 11, 12, 12, 15)
      const model = '本地示例'
      const task = {
        id: 'sample',
        title: '项目进度与交付流程',
        updated: at,
        turns: [
          {
            id: 'first',
            input: '整理进度，用流程图画出交付顺序。',
            answer: sample,
            at,
            model,
            phase: 'done',
            steps: 1,
            drafts: [],
            files: []
          }
        ]
      }
      const snapshot = {
        lab: true,
        account: { keyId: 1, name: '示例用户', platform: 'openai', group: '示例工作区' },
        workspace: '项目资料',
        tasks: [task],
        models: [{ id: model }],
        model,
        usage: { remaining: 10, requests: 0 },
        theme: 'light',
        dark: false,
        attachments: []
      }
      let push
      window.ag = {
        platform,
        async send(action) {
          if (action.type !== 'state') throw Error('Unexpected action')
          return structuredClone(snapshot)
        },
        listen(fn) {
          push = fn
          return () => {
            push = undefined
          }
        }
      }
      window.fixture = op => {
        if (op === 'dark') snapshot.dark = true
        if (op === 'long')
          for (let i = 0; i < 8; i++)
            task.turns.push({
              ...task.turns[0],
              id: 'turn-' + i,
              input: '第 ' + (i + 2) + ' 轮',
              answer: '补充的工作说明。'.repeat(12)
            })
        if (op === 'more') task.turns.at(-1).answer += '\n\n额外的文字。'.repeat(10)
        if (op === 'stopped') {
          task.turns.at(-1).phase = 'stopped'
          task.turns.at(-1).workflow = {
            profile: 'review',
            stages: [
              { state: 'stopped', label: '已开始', steps: 1, model: '本地 A' },
              { state: 'skipped', label: '定稿', steps: 0, model: '本地 B' }
            ]
          }
        }
        push(structuredClone(snapshot))
      }
    },
    { platform, sample }
  )
  await page.goto('https://ag-renderer.test/index.html')
  await page.locator('.recents button').click()
  await page.evaluate(() => document.fonts.ready)
  const button = name => page.getByRole('button', { name, exact: true })
  const shot = async name =>
    page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled', scale: 'css' })
  const settle = () =>
    page.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))
    )
  const fixture = async op => {
    await page.evaluate(op => window.fixture(op), op)
    await settle()
  }
  assert.equal(await page.locator('.file-row,.files').count(), 0)
  await page.locator('.reading table').waitFor()
  assert.equal(await page.locator('.diagram-step').count(), 3)
  await button('图表').click()
  assert.equal(await page.locator('.reading table').count(), 0)
  assert.deepEqual(await page.locator('.chart-view li strong').allTextContents(), ['65%', '80%', '45%'])
  assert.deepEqual(await page.locator('.bar-fill').evaluateAll(rows => rows.map(n => n.style.width)), [
    '65%',
    '80%',
    '45%'
  ])
  await page.getByLabel('图表数值列').selectOption('1')
  assert.deepEqual(await page.locator('.chart-view li strong').allTextContents(), ['+12', '-3', '+6'])
  const bar = await page
    .locator('.bar-fill')
    .nth(1)
    .evaluate(n => [n.style.left, n.style.width])
  assert.deepEqual(bar, ['0%', '20%'])
  await button('源码').click()
  assert.match(await page.locator('.visual-block pre').innerText(), /核对资料/)
  assert.equal(await page.locator('.diagram-step').count(), 0)
  await button('流程图').click()
  await page.getByLabel('图表数值列').selectOption('0')
  await page.evaluate(() => document.activeElement.blur())
  if (platform === 'win32') await shot('sample-visuals')
  await button('进度').click()
  await fixture('dark')
  if (platform === 'win32') await shot('sample-visuals-dark')
  await button('表格').click()
  assert.equal(await page.locator('.reading table tbody tr').count(), 3)
  assert.equal(await page.locator('.chart-view').count(), 0)
  const measure = async () => {
    await settle()
    return page.evaluate(() => {
      const q = selector => document.querySelector(selector)
      const box = s => q(s)?.getBoundingClientRect()
      const hiddenOverflow = [
        '.desktop',
        '.caption',
        '.mainpane',
        '.inspector',
        '.rail',
        '.actions',
        '.notes',
        '.compose',
        '.history',
        '.visual-block'
      ].filter(s => q(s) && q(s).scrollWidth > q(s).clientWidth + 1)
      const widths = box('.mainpane').width
      return {
        width: innerWidth,
        widthLeft: box('.caption').left,
        widthRight: innerWidth - box('.caption').right,
        hiddenOverflow,
        widths,
        compact: !!q('.compact')
      }
    })
  }
  const sizes = []
  for (const width of [1600, 1290, 1090, 992, 960, 959, 800, 670, 540, 448, 350, 1290]) {
    await page.setViewportSize({ width, height: width <= 670 ? 540 : 890 })
    const rec = await measure()
    console.log('Renderer layout', platform, width, rec.widths, rec.hiddenOverflow.join(','))
    assert.deepEqual(rec.hiddenOverflow, [])
    if (platform === 'darwin') assert.ok(rec.widthLeft >= 82)
    else assert.ok(rec.widthRight >= 130)
    if (!rec.compact) assert.ok(rec.widths >= 440)
    if (width === 960) {
      const grip = page.locator('.inspector-grip')
      await grip.press('End')
      assert.equal(await grip.getAttribute('aria-valuenow'), '296')
      assert.equal(await page.locator('.rail-grip').getAttribute('aria-valuenow'), '224')
      assert.equal((await measure()).widths, 440)
      await grip.press('0')
      await page.locator('.rail-grip').press('0')
    }
    sizes.push(rec)
  }
  await fixture('long')
  const read = page.locator('.history')
  await read.evaluate(el => {
    el.scrollTop = 0
  })
  await button('回到最新').waitFor()
  await fixture('more')
  assert.equal(await read.evaluate(el => el.scrollTop), 0)
  await button('回到最新').click()
  await settle()
  assert.ok(await read.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight <= 2))
  await fixture('stopped')
  assert.equal(await page.locator('.run-log [data-status=stopped]').count(), 1)
  assert.equal(await page.locator('.run-log [data-status=skipped]').count(), 1)
  assert.equal(await page.locator('.history article:last-child .trace .spin').count(), 0)
  await page.locator('.run-link').last().click()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.turn), 'first')
  await button('回到最新').click()
  await page.keyboard.press(platform === 'darwin' ? 'Meta+b' : 'Control+b')
  assert.equal(await page.locator('.rail').count(), 0)
  await page.keyboard.press(platform === 'darwin' ? 'Meta+b' : 'Control+b')
  await page.locator('.rail').waitFor()
  assert.equal(await page.locator('.file-row,.files').count(), 0)
  assert.deepEqual(errors, [])
  results.platforms.push({
    platform,
    sizes,
    charts: true,
    diagrams: true,
    scroll: true,
    stop: true,
    keyboard: true
  })
  await ctx.close()
}

try {
  await run('win32')
  await run('darwin')
  assert.equal(results.externalRequests, 0)
  await writeFile(join(evidence, 'renderer-layout.json'), JSON.stringify(results, null, 2) + '\n')
  console.log('Fixture-only presentation, no native macOS window or service requests')
} finally {
  await browser.close()
}
