// Exercise exactly the host, models, browser handoff and hardened application
// distributed in the offline review. Each run gets a new user profile and DB.
import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nativePicker, requireOwnedReview, requireWindowsLab } from './windows.mjs'

requireWindowsLab('package-groups')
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
  runs: []
}
await mkdir(evidence, { recursive: true })
async function examine(ctx, platform) {
  assert.match(ctx.site, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
  assert.equal(ctx.userMail, 'workflow@example.test')
  const group = ctx.groups.find(g => g.platform === platform)
  assert.ok(group?.is_exclusive)
  const composite = platform === 'composite'
  const models = composite ? [small, large] : [platform === 'openai' ? large : small]
  const item = { platform, models }
  await review(
    { ...ctx, group },
    {
      models,
      runInteractive,
      async consent(web) {
        const wallets = web.getByTestId('desktop-wallets')
        await wallets.getByRole('button').click()
        assert.equal(await wallets.locator('input:checked').count(), 0)
      },
      async exercise({ child, page, account, usage }) {
        item.pairedAndApproved = true
        const state = () => page.evaluate(() => window.ag.send({ type: 'state' }))
        const button = name => page.getByRole('button', { name, exact: true })
        const directory = join(ctx.temp, 'documents')
        await mkdir(directory)
        await nativePicker(child, page)('folder', '选择本地文件夹', '选择工作区', directory)
        const input = page.getByLabel('任务内容', { exact: true })
        await input.waitFor()
        assert.equal((await state()).workspace, directory)
        assert.deepEqual(
          (await state()).wallets.map(w => w.groupId),
          [account.groupId]
        )
        item.scopeSize = 1
        await button('选择模型').click()
        await page
          .locator('.menu button')
          .filter({ hasText: models.at(-1) })
          .click()
        assert.equal(await page.locator('.add-flow').count(), 1)
        await page.locator('.add-flow:enabled').waitFor()
        assert.ok(await page.locator('.add-flow').isEnabled())
        if (!composite) {
          await page.locator('.add-flow').click()
          assert.equal(await page.locator('.route-assignment').count(), 2)
          await button('回到单模型').click()
        }
        if (composite) {
          await page.locator('.add-flow').click()
          await page.getByLabel('协作模型', { exact: true }).selectOption(small)
          await input.fill(
            'Summarise why a team should check a date before sending an invitation. Use a single short English sentence. Do not create a file.'
          )
          assert.equal(await page.locator('.route-assignment').count(), 2)
        } else {
          await input.fill('Reply with the single English word READY and nothing else.')
        }
        await button('发送任务').click()
        await button('停止任务').waitFor()
        await button('发送任务').waitFor({ timeout: 210000 })
        const turn = (await state()).tasks[0].turns[0]
        assert.equal(turn.phase, 'done')
        assert.equal(turn.model, models.at(-1))
        if (composite) {
          assert.equal(turn.workflow.profile, 'review')
          item.stages = turn.workflow.stages.map(({ label, model, state, steps }) => ({
            label,
            model,
            state,
            steps
          }))
          assert.deepEqual(
            item.stages.map(s => s.model),
            models
          )
          assert.ok(item.stages.every(s => s.state === 'done' && s.steps > 0))
        } else assert.equal(turn.workflow, undefined)
        assert.ok(turn.answer.trim())
        assert.deepEqual(turn.drafts, [])
        assert.equal(await page.locator('.file-row, .files, .output-choice').count(), 0)
        assert.equal(await button('导出答复').count(), 1)
        assert.deepEqual(await readdir(directory), [])
        assert.doesNotMatch(JSON.stringify(turn), /<\/?(?:think(?:ing)?|reasoning)>/i)
        if (!composite) assert.match(turn.answer.trim(), /^READY[.!]?$/i)
        item.chat = { text: turn.answer, drafts: 0, cards: 0, files: 0 }
        const device = {
          session: { account },
          async usage() {
            await button('同步模型与用量').click()
            await page.waitForFunction(
              () => !document.querySelector('[aria-label="同步模型与用量"]').disabled
            )
            return (await state()).usage
          }
        }
        const expected = composite
          ? item.stages.flatMap(s => Array(s.steps).fill(s.model))
          : Array(turn.steps).fill(models[0])
        item.usage = await checkUsage(ctx, device, expected, usage.remaining)
        await page.screenshot({
          path: join(evidence, 'packaged-' + platform + '.png'),
          animations: 'disabled',
          scale: 'css'
        })
        if (!composite) {
          await page.locator('.add-flow:enabled').click()
          await input.fill(
            'Give one short reason to verify event dates before printing an invitation. Reply with a single English sentence. No file.'
          )
          assert.equal(await page.locator('.route-assignment').count(), 2)
          await button('发送任务').click()
          await button('停止任务').waitFor()
          await button('发送任务').waitFor({ timeout: 210000 })
          const follow = (await state()).tasks[0].turns[1]
          assert.equal(follow.phase, 'done')
          assert.equal(follow.workflow.profile, 'review')
          const stages = follow.workflow.stages
          assert.equal(stages.length, 2)
          assert.ok(
            stages.every(
              s =>
                s.state === 'done' &&
                s.steps === 1 &&
                s.model === models[0] &&
                s.wallet === account.groupId &&
                s.walletName === account.group
            )
          )
          assert.ok(follow.answer.trim())
          assert.equal(follow.drafts.length, 0)
          assert.equal(await page.locator('.file-row').count(), 0)
          assert.deepEqual(await readdir(directory), [])
          const cumulative = await checkUsage(
            ctx,
            device,
            [...expected, models[0], models[0]],
            usage.remaining
          )
          item.sameWallet = {
            profile: follow.workflow.profile,
            stages: stages.map(({ state, model, steps }) => ({ state, model, steps })),
            files: 0,
            cumulative
          }
          await page.screenshot({
            path: join(evidence, 'single-review-' + platform + '.png'),
            animations: 'disabled',
            scale: 'css'
          })
        }
      }
    }
  )
  item.revoked = true
  report.runs.push(item)
  console.log('Packaged route passed', platform, item.usage.requests, item.usage.tokens)
}
try {
  for (const platform of ['anthropic', 'openai', 'composite']) {
    console.log('Opening packaged application', platform)
    await withStack(host, ctx => examine(ctx, platform), { workflow: true })
  }
  await writeFile(join(evidence, 'packaged.json'), JSON.stringify(report, null, 2) + '\n')
} catch (err) {
  const frame = String(err.stack).match(
    /(?:package-groups|review|interactive|stack|windows|providers)\.mjs:\d+/
  )
  console.error(
    'Packaged group check failed',
    err.name,
    frame?.[0] ?? 'startup',
    err.code === 'ERR_ASSERTION' ? 'assertion' : 'see the failing step'
  )
  process.exitCode = 1
}
