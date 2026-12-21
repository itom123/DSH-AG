// Real Windows renderer, sealed browser login, local AG and two independent offline models.
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import windowTest from './window.mjs'
import { checkUsage } from './providers.mjs'

export default async function workflow(ctx) {
  assert.match(ctx.site, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(ctx.userMail, 'workflow@example.test')
  const group = ctx.groups.find(g => g.platform === 'composite')
  const primary = 'Qwen3-1.7B',
    partner = 'Qwen3-0.6B'
  const result = await windowTest({
    ...ctx,
    group,
    workflowScenario: async ({ page, app, work, out, shot, button, state }) => {
      const receipt = {
        site: 'isolated',
        ui: 'Windows Electron + offline browser',
        mode: 'auto',
        platform: 'composite'
      }
      const first = await state()
      assert.equal(first.account.platform, 'composite')
      const input = page.getByLabel('任务内容', { exact: true })
      await button('选择模型').click()
      await page.locator('.menu button').filter({ hasText: primary }).click()
      await page.locator('.add-flow').click()
      await input.fill('Write a brief in English.')
      assert.ok(await button('发送任务').isDisabled())
      await page.getByLabel('协作模型', { exact: true }).selectOption(partner)
      const rows = page.locator('.route-assignment')
      assert.equal(await rows.count(), 2)
      await input.fill(
        'Compare two choices for a short project meeting: online or in person. In English, give one advantage of each, then a recommendation. Reply with at most 60 words. No file.'
      )
      await page.getByLabel('方案 B 模型').waitFor()
      assert.equal(await rows.count(), 3)
      assert.ok((await rows.nth(0).innerText()).includes(partner))
      assert.ok((await rows.nth(1).innerText()).includes(primary))
      assert.ok((await rows.nth(2).innerText()).includes(primary))
      receipt.automaticPlanPreview = true
      await shot('workflow-plan')
      const reviewWindow = await app.browserWindow(page)
      await reviewWindow.evaluate(win => win.setSize(710, 640))
      await page.waitForFunction(() => innerWidth < 760)
      await page.evaluate(() => document.fonts.ready)
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll('.router,.router-controls, .route-detail, .compose, .actions')].some(
          n => n.scrollWidth > n.clientWidth + 1
        )
      )
      assert.ok(!overflow)
      receipt.narrowWidth = await page.evaluate(() => innerWidth)
      await page.locator('.router').scrollIntoViewIfNeeded()
      await shot('workflow-narrow')
      await reviewWindow.evaluate(win => win.setSize(1250, 820))
      await reviewWindow.dispose()
      await page.waitForFunction(() => innerWidth > 1100)
      await button('发送任务').click()
      await button('停止任务').waitFor()
      await page.locator('.trace-list').waitFor()
      await button('发送任务').waitFor({ timeout: 230000 })
      const s = await state()
      const turn = s.tasks[0].turns[0]
      console.log('Workflow response', turn.phase, turn.steps, turn.error ?? '')
      assert.equal(turn.phase, 'done')
      assert.equal(turn.workflow.profile, 'compare')
      assert.deepEqual(
        turn.workflow.stages.map(r => r.model),
        [partner, primary, primary]
      )
      assert.ok(turn.workflow.stages.every(s => s.state === 'done' && s.steps >= 1))
      assert.ok(turn.answer.trim().length > 0)
      assert.deepEqual(turn.drafts, [])
      assert.equal(await page.locator('.file-row, .files').count(), 0)
      assert.deepEqual(await readdir(work), ['minutes.txt'])
      receipt.automaticDrafts = turn.drafts.length
      assert.equal(await page.locator('details summary').count(), 2)
      assert.equal(await page.locator('.router').count(), 0)
      receipt.stages = turn.workflow.stages.map(({ label, model, state, steps }) => ({
        label,
        model,
        state,
        steps
      }))
      receipt.resetToSingle = true
      const models = receipt.stages.flatMap(s => Array(s.steps).fill(s.model))
      assert.equal(models.length, turn.steps)
      const device = {
        session: { account: s.account },
        usage: async () => {
          await button('同步模型与用量').click()
          await page.waitForFunction(() => !document.querySelector('[aria-label="同步模型与用量"]').disabled)
          return (await state()).usage
        }
      }
      receipt.usage = await checkUsage(ctx, device, models, first.usage.remaining)
      await button('导出答复').click()
      await page.locator('.saved-note').waitFor()
      const file = join(work, 'copy.md')
      assert.equal(await readFile(file, 'utf8'), turn.answer)
      assert.equal((await state()).tasks[0].turns[0].drafts.length, 0)
      assert.equal(await page.locator('.file-row, .files').count(), 0)
      assert.equal((await state()).usage.requests, turn.steps)
      await copyFile(file, join(out, 'workflow-result.md'))
      receipt.saved = {
        artifact: 'workflow-result.md',
        trigger: 'exportAnswer',
        sha256: createHash('sha256').update(turn.answer).digest('hex'),
        readBack: true
      }
      await page.locator('.trace-list').scrollIntoViewIfNeeded()
      await shot('workflow-done')
      await page.locator('.trace-list details summary').first().click()
      assert.ok(await page.locator('.trace-list details[open]').isVisible())
      await page.locator('.trace-list details summary').first().click()
      await button('设置').click()
      await button('退出并撤销本机授权').click()
      await button('确认退出').click()
      await button('用 AG 账户登录').waitFor()
      for (let i = 0; i < 15 && (await state()).offlineRevoke; i++) await delay(300)
      const cleared = await state()
      assert.ok(!cleared.account && !cleared.tasks.length && !cleared.offlineRevoke)
      const keys = (await ctx.call('/keys', undefined, ctx.userToken)).items
      assert.ok(!keys.some(k => k.id === s.account.keyId))
      receipt.signedOutAndRevoked = true
      return { receipt, out }
    }
  })
  return async () => {
    await writeFile(join(result.out, 'workflow.json'), JSON.stringify(result.receipt, null, 2) + '\n')
    console.log(
      'Composite workflow, UI, file and billing passed',
      result.receipt.usage.requests,
      result.receipt.usage.tokens
    )
  }
}
