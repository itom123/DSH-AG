import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

// HOLD. The shipped interactive helper can open its own browser and a
// debugger URL alone cannot establish direct ownership. Stop before any
// copied module import, stack or app launch. Keep the scenario for review.
export function requireOwnedReview() {
  throw Error('Review automation held: no owned offline attachment path')
}

// A private profile does not isolate the Windows desktop. Do not allow an
// environment variable, a package's own metadata or a caller to grant access.
// Revisit these holds only with independently reviewed isolation and exit proof.
export function requireWindowsLab(name, env = process.env) {
  if (env.AG_CHECK_READER === '1')
    throw Error('UNSUPPORTED: external reader readback is manual only in a disposable guest')
  if (env.AG_CHECK_DIALOGS === '1' || name === 'dialogs') nativePicker()
  if (env.AG_PACKAGED_TEST !== undefined) throw Error('BLOCKED: unverified review executable override')
  if (name.startsWith('package-'))
    throw Error('BLOCKED: unpinned review helpers and manual-only Windows picker or frame')
  throw Error('BLOCKED: review UI isolation and stack shutdown are unverified')
}

// No helper is armed while waiting for a click. Trigger failure or cancellation
// can never leave a pending UI Automation request searching other applications.
export function nativePicker() {
  throw Error('UNSUPPORTED: native Windows pickers are manual only in a disposable guest')
}

// Keep the scenario for a future fixture with a private application channel.
export async function exerciseWindows(ctx, child, page, siteUsage) {
  requireWindowsLab('dialogs')
  const { output: reviewRoot } = await import('../../scripts/runtime.mjs')
  const out = ctx.evidence ?? join(reviewRoot, 'evidence')
  const { temp, alias, call, userToken } = ctx
  const work = join(temp, 'documents')
  await mkdir(work)
  await mkdir(out, { recursive: true })
  const attachment = join(work, 'input.txt')
  await writeFile(attachment, '设计组例会记录\n准备图纸，给团队发邮件，预订会议室。\n')
  const button = name => page.getByRole('button', { name, exact: true })
  const state = () => page.evaluate(() => window.ag.send({ type: 'state' }))
  const choose = nativePicker(child, page)
  await choose('folder', '选择本地文件夹', '选择工作区', work)
  await page.locator('textarea').waitFor()
  assert.equal((await state()).workspace, work)
  await choose('attachment', '添加文件', '添加参考资料', attachment)
  await page.locator('.attachments').waitFor()
  assert.equal((await state()).attachments[0].name, 'input.txt')
  await page
    .locator('textarea')
    .fill(
      '请把附件中的会议记录整理成一份 Markdown 文件，文件名为 meeting.md。用简短的清单列出三件待办，保留中文，不要增加其他信息。'
    )
  await button('发送任务').click()
  await button('停止任务').waitFor()
  await button('发送任务').waitFor({ timeout: 160000 })
  const s = await state()
  const turn = s.tasks[0].turns[0]
  assert.equal(turn.phase, 'done')
  assert.deepEqual(turn.files, ['input.txt'])
  const result = turn.drafts.find(d => d.name === 'meeting.md')
  assert.ok(result && turn.steps >= 2, 'Expected the Markdown tool result')
  assert.ok(
    /图纸/.test(result.body) && /邮件/.test(result.body) && /会议室/.test(result.body),
    'Three facts from the selected document'
  )
  assert.deepEqual(await readdir(work), ['input.txt'])
  await page.locator('.history .file-row').first().click()
  await page.locator('dialog .reading').waitFor()
  await button('查看原文').click()
  assert.equal(await page.locator('dialog .document > pre').textContent(), result.body)
  await button('阅读预览').click()
  await page.locator('dialog .reading').waitFor()
  await button('确认保存').click()
  await page.locator('dialog').waitFor({ state: 'hidden' })
  assert.equal(await readFile(join(work, 'meeting.md'), 'utf8'), result.body)
  await page.locator('.history .file-row').first().click()
  await button('打开文件').waitFor()
  const exported = join(work, 'exported.md')
  await choose('export', '另存为', '另存为新文件', exported)
  await page.locator('dialog').waitFor({ state: 'hidden' })
  assert.equal(await readFile(exported, 'utf8'), result.body)
  await page.screenshot({ path: join(out, '13-native.png'), scale: 'css', animations: 'disabled' })
  let rows = [],
    usage
  for (let i = 0; i < 10; i++) {
    await button('同步模型与用量').click()
    await page.waitForFunction(() => !document.querySelector('[aria-label="同步模型与用量"]').disabled)
    usage = (await state()).usage
    rows = (await call('/usage?api_key_id=' + s.account.keyId, undefined, userToken)).items
    if (rows.length === turn.steps && usage.requests === turn.steps) break
    await delay(800)
  }
  assert.equal(usage.requests, turn.steps)
  assert.equal(rows.length, turn.steps)
  assert.ok(rows.every(r => r.model === alias))
  const total = rows.reduce((t, r) => t + r.actual_cost, 0)
  assert.ok(total > 0 && Math.abs(usage.cost - total) < 1e-8 && Math.abs(10 - total - usage.remaining) < 1e-8)
  assert.equal(
    usage.tokens,
    rows.reduce(
      (t, r) =>
        t + r.input_tokens + r.output_tokens + (r.cache_read_tokens ?? 0) + (r.cache_creation_tokens ?? 0),
      0
    )
  )
  console.log('Native task and desktop charges reconciled', usage.requests, usage.tokens, usage.cost)
  await page.getByRole('button', { name: /用量与额度/ }).click()
  await button('查看 AG 用量明细').click()
  const web = await Promise.race([siteUsage, delay(35000, null, { ref: false })])
  assert.ok(web, 'Expected AG usage page')
  assert.equal(new URL(web.url()).pathname, '/usage')
  await web.setViewportSize({ width: 1460, height: 1050 })
  const matching = web.getByText(alias, { exact: true })
  await matching.first().waitFor({ timeout: 18000 })
  await matching.first().scrollIntoViewIfNeeded()
  await web.evaluate(() => document.fonts.ready)
  await web.screenshot({ path: join(out, '14-site-usage.png'), scale: 'css', animations: 'disabled' })
  const receipt = {
    platform: 'Windows x64',
    engine: 'DeepSeek Harness 0.2.2-rc.5',
    model: alias,
    identity: 'temporary AG account and explicit consent',
    fileDialogs: ['folder', 'attachment', 'export'],
    artifact: 'exported.md',
    sha256: createHash('sha256').update(result.body).digest('hex'),
    confirmed: true,
    sourcePreviewMatches: true,
    usage: {
      requests: usage.requests,
      tokens: usage.tokens,
      cost: usage.cost,
      remaining: usage.remaining,
      matchedWebRows: rows.length,
      siteModelVisible: true,
      site: rows.map(r => ({
        model: r.model,
        cost: r.actual_cost,
        input: r.input_tokens,
        output: r.output_tokens,
        cacheRead: r.cache_read_tokens,
        cacheWrite: r.cache_creation_tokens
      }))
    }
  }
  await writeFile(join(out, 'exported.md'), result.body)
  // Only the outer runner can publish after all shutdown barriers.
  return receipt
}
