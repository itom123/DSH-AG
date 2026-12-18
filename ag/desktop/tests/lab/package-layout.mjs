// Exercise exactly the host, models, browser handoff and hardened application
// distributed in the offline review. Each run gets a new user profile and DB.
import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nativePicker, requireOwnedReview, requireWindowsLab } from './windows.mjs'

requireWindowsLab('package-layout')
requireOwnedReview()
const { output } = await import('../../scripts/runtime.mjs')
const { hash } = await import('../../scripts/sources.mjs')
const { checkUsage } = await import('./providers.mjs')
const { default: review } = await import('./review.mjs')

const pkg = join(output, 'Local')
const host = join(pkg, 'host')
const evidence = join(output, 'evidence')
const app = join(pkg, 'app')
const installed = name => import(pathToFileURL(join(host, name)).href)
const { withStack } = await installed('stack.mjs')
const { runInteractive } = await installed('interactive.mjs')
const small = 'Qwen3-0.6B'
const large = 'Qwen3-1.7B'
assert.equal(process.env.AG_PACKAGED_TEST, undefined, 'Do not override the packaged app')
const report = {
  environment: 'packaged-isolated',
  app: await hash(join(app, 'resources/app.asar')),
  server: await hash(join(host, 'ag-web.exe')),
  fixtures: await hash(join(host, 'seed.exe')),
  coverage: 'Renderer and viewport only. Native frame, picker and system menu are manual.',
  checks: {}
}
await mkdir(evidence, { recursive: true })

async function checkFrame(page, name) {
  await page.evaluate(() => document.fonts.ready)
  const view = await page.evaluate(() => {
    const one = selector => document.querySelector(selector)
    const box = selector => one(selector)?.getBoundingClientRect()
    const caption = navigator.windowControlsOverlay?.getTitlebarAreaRect()
    const details = [...document.querySelectorAll('.titlebar button')]
      .map(btn => {
        const r = btn.getBoundingClientRect()
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          visible: r.width > 0,
          region: getComputedStyle(btn).getPropertyValue('app-region')
        }
      })
      .filter(b => b.visible)
    const fonts = [
      '.titlebar',
      '.identity',
      '.rail .primary',
      '.footnav button',
      '.account',
      '.model',
      '.notes',
      '.location',
      '.keys'
    ]
    return {
      width: innerWidth,
      mark: box('.brand .ag-mark').width,
      word: one('.brand .ag-glitch-text')?.ariaLabel,
      wordWidth: box('.brand .ag-glitch-text').width,
      line: box('.location-title')?.left,
      rail: box('.rail')?.right,
      height: innerHeight,
      device: window.ag.platform,
      native: navigator.windowControlsOverlay?.visible ?? false,
      available: caption?.width,
      barHeight: caption?.height,
      noDrag: details.every(b => b.region === 'no-drag'),
      end: Math.max(...details.map(b => b.right)),
      captionHeight: box('.caption')?.height,
      aligned: details.every(b => Math.abs((b.bottom + b.top) / 2 - box('.caption').height / 2) < 1.1),
      fonts: fonts.filter(s => !!one(s)).map(s => getComputedStyle(one(s)).fontSize),
      footer: box('.notes')?.top,
      account: box('.account')?.top,
      scheme: getComputedStyle(document.body).backgroundColor,
      compact: !!one('.compact'),
      overflow: [
        '.desktop',
        '.caption',
        '.shell',
        '.mainpane',
        '.actions',
        '.notes',
        '.rail',
        '.inspector',
        '.router',
        '.compose'
      ].filter(s => one(s) && one(s).scrollWidth > one(s).clientWidth + 1)
    }
  })
  console.log(
    name,
    'window',
    view.width,
    view.height,
    'title',
    view.available,
    view.barHeight,
    view.end,
    view.aligned,
    view.noDrag,
    view.overflow.join(',')
  )
  assert.equal(view.device, 'win32')
  assert.ok(view.native)
  assert.ok(view.available > 0 && view.available < view.width)
  assert.ok(view.end <= view.available + 1)
  assert.ok(view.aligned && view.noDrag)
  assert.ok(view.mark >= 30)
  if (!view.compact) {
    assert.equal(view.word, 'AG_>')
    assert.ok(view.wordWidth >= 32)
    assert.ok(view.line > view.rail && view.line - view.rail <= 20)
  }
  assert.ok(Math.abs(view.barHeight - view.captionHeight) <= 2)
  assert.ok(view.fonts.every(f => f === '14px'))
  if (!view.compact) assert.ok(Math.abs(view.footer - view.account) < 1)
  assert.deepEqual(view.overflow, [])
  report.checks[name] = view
  return view
}
async function exercise(ctx) {
  assert.match(ctx.site, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
  assert.equal(ctx.userMail, 'workflow@example.test')
  const group = ctx.groups.find(g => g.platform === 'composite')
  await review(
    { ...ctx, group },
    {
      runInteractive,
      models: [small, large],
      async exercise({ child, page, account, usage }) {
        const button = name => page.getByRole('button', { name, exact: true })
        const state = () => page.evaluate(() => window.ag.send({ type: 'state' }))
        const folder = join(ctx.temp, 'documents')
        await mkdir(folder)
        await nativePicker(child, page)('folder', '选择本地文件夹', '选择工作区', folder)
        const input = page.getByLabel('任务内容', { exact: true })
        await input.waitFor()
        const handle = side => page.locator('.' + side + '-grip')
        const width = async side => Number(await handle(side).getAttribute('aria-valuenow'))
        const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem('ag.workspace.widths.v1')))
        const settle = () =>
          page.evaluate(
            () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))
          )
        const drag = async (side, delta, end = 'commit') => {
          const box = await handle(side).boundingBox()
          assert.ok(box && box.width >= 10 && box.height > 200)
          const x = box.x + box.width / 2,
            y = box.y + box.height / 2
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(x + delta, y, { steps: 9 })
          await settle()
          const read = await width(side)
          if (end === 'cancel') await page.keyboard.press('Escape')
          if (end === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
          if (end === 'lost')
            await handle(side).evaluate(el => el.dispatchEvent(new Event('lostpointercapture')))
          if (end === 'pointercancel')
            await handle(side).evaluate(el => el.dispatchEvent(new Event('pointercancel')))
          await page.mouse.up()
          await settle()
          return read
        }
        const theme = async option => {
          await button('设置').click()
          await button(option).click()
          await page.waitForFunction(
            dark => document.documentElement.classList.contains('dark') === dark,
            option === '深色'
          )
          await page.getByRole('button', { name: /^新任务/ }).click()
          await input.waitFor()
        }
        await theme('浅色')
        await checkFrame(page, 'light')
        await button('文件').click()
        assert.equal(await width('rail'), 256)
        assert.equal(await width('inspector'), 320)
        assert.equal(await drag('rail', 36), 292)
        assert.equal(await drag('inspector', -48), 368)
        assert.deepEqual(await prefs(), { rail: 292, inspector: 368 })
        for (const finish of ['cancel', 'blur', 'lost', 'pointercancel']) {
          assert.equal(await drag('inspector', 40, finish), 328)
          assert.equal(await width('inspector'), 368)
          assert.deepEqual(await prefs(), { rail: 292, inspector: 368 })
        }
        report.aborted = ['escape', 'blur', 'lostpointercapture', 'pointercancel']
        await handle('rail').press('ArrowLeft')
        await handle('inspector').press('Shift+ArrowRight')
        assert.deepEqual(await prefs(), { rail: 284, inspector: 336 })
        await page.reload()
        await input.waitFor()
        await button('进度').click()
        assert.equal(await width('rail'), 284)
        assert.equal(await width('inspector'), 336)
        await handle('rail').press('Home')
        assert.equal(await width('rail'), 224)
        await handle('inspector').press('End')
        assert.equal(
          await width('inspector'),
          Number(await handle('inspector').getAttribute('aria-valuemax'))
        )
        await handle('rail').dblclick()
        await handle('inspector').press('0')
        assert.deepEqual(await prefs(), { rail: 256, inspector: 320 })
        await handle('rail').press('Enter')
        assert.equal(await handle('rail').count(), 0)
        await page.keyboard.press('Control+b')
        assert.equal(await width('rail'), 256)
        await page.keyboard.press('Control+Alt+b')
        assert.equal(await handle('inspector').count(), 0)
        await page.keyboard.press('Control+Alt+b')
        assert.equal(await width('inspector'), 320)
        report.keyboardAndReload = true
        await page.setViewportSize({ width: 670, height: 540 })
        await page.waitForFunction(() => innerWidth < 760)
        await checkFrame(page, 'compact')
        assert.equal(await page.locator('[role="separator"]').count(), 0)
        await button('切换侧栏').click()
        assert.ok(await page.locator('.mainpane').evaluate(el => el.inert))
        await button('进度').click()
        assert.equal(await page.locator('.rail').count(), 0)
        await page.keyboard.press('Escape')
        assert.equal(await page.locator('.scrim').count(), 0)
        await page.setViewportSize({ width: 1250, height: 820 })
        await page.waitForFunction(() => innerWidth > 1100)
        assert.equal(await width('rail'), 256)
        assert.equal(await width('inspector'), 320)
        await checkFrame(page, 'restored')
        await theme('深色')
        await checkFrame(page, 'dark')
        await theme('浅色')
        assert.equal((await state()).usage.requests ?? 0, 0)
        await button('选择模型').click()
        await page.locator('.menu button').filter({ hasText: large }).click()
        await page.locator('.add-flow').click()
        await page.getByLabel('协作模型', { exact: true }).selectOption(small)
        await input.fill(
          'Compare two choices for a short project meeting: online or in person. In English, give one advantage of each, then a recommendation. Reply with at most 60 words. No file.'
        )
        assert.equal(await page.locator('.route-assignment').count(), 3)
        await button('进度').click()
        await button('发送任务').click()
        await button('停止任务').waitFor()
        await page.locator('.run-log [data-status=active]').first().waitFor()
        report.running = true
        await button('发送任务').waitFor({ timeout: 230000 })
        const s = await state()
        const turn = s.tasks[0].turns[0]
        assert.equal(turn.phase, 'done')
        assert.equal(turn.workflow.profile, 'compare')
        assert.deepEqual(turn.drafts, [])
        const stages = page.locator('.run-log [data-status=done]')
        assert.equal(await stages.count(), 3)
        assert.ok(
          turn.workflow.stages.every(t => t.wallet === account.groupId && t.walletName === account.group)
        )
        const ids = await stages.locator('.by-model').allTextContents()
        assert.deepEqual(
          ids,
          turn.workflow.stages.map(t => t.model + ' · ' + account.group)
        )
        report.stages = turn.workflow.stages.map(({ model, steps, state }) => ({ model, steps, state }))
        assert.equal(await page.locator('.files,.file-row').count(), 0)
        await page.locator('.run-link').click()
        assert.ok(await page.locator('.history article').evaluate(n => n === document.activeElement))
        await page.locator('.trace').click()
        assert.ok(await page.locator('.run-log .selected').count())
        assert.equal(await page.locator('.trace-list').count(), 0)
        const detail = page.locator('.run-log details summary').first()
        await detail.click()
        assert.ok(await page.locator('.run-log details[open] .reading').isVisible())
        await detail.click()
        await checkFrame(page, 'progress')
        await button('文件').click()
        await page.locator('.files p').waitFor()
        assert.equal(await page.locator('.trace-list').count(), 1)
        report.inlineOrPanel = true
        assert.equal(await page.locator('.file-row').count(), 0)
        assert.deepEqual(await readdir(folder), [])
        await button('进度').click()
        await button('关闭进度栏').click()
        await page.getByRole('button', { name: /^新任务/ }).click()
        await button('进度').click()
        assert.equal(await page.locator('.run-log section').count(), 0)
        report.switchedTask = true
        await page.locator('.recents button').first().click()
        await page.locator('.trace').click()
        assert.equal(await page.locator('.run-log section').count(), 1)
        const device = {
          session: { account },
          usage: async () => {
            await button('同步模型与用量').click()
            await page.waitForFunction(
              () => !document.querySelector('[aria-label="同步模型与用量"]').disabled
            )
            return (await state()).usage
          }
        }
        report.usage = await checkUsage(
          ctx,
          device,
          report.stages.flatMap(t => Array(t.steps).fill(t.model)),
          usage.remaining
        )
        console.log('Layout, shortcuts, inspector navigation, widths and per-model accounting verified')
      }
    }
  )
  report.rendererClosed = true
  report.revoked = true
}
try {
  await withStack(host, exercise, { workflow: true })
  await writeFile(join(evidence, 'layout.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('Packaged workspace verified')
} catch (e) {
  const line = String(e.stack).match(/(?:package-layout|review|windows|providers|interactive|stack)\.mjs:\d+/)
  console.error(
    'Layout test failed',
    line?.[0] ?? 'startup',
    e.name,
    e.code ?? '',
    String(e.message)
      .split('\n')[0]
      .slice(0, 115)
      .replace(/[a-zA-Z0-9_-]{24,}/g, '[opaque]')
  )
  process.exitCode = 1
}
