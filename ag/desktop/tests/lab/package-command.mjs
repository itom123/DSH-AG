// Exercise the packaged loopback service, actual Edge consent page, OS store,
// DeepSeek SDK processes, two Qwen servers and underlying per-group ledgers.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { nativePicker, requireOwnedReview, requireWindowsLab } from './windows.mjs'

requireWindowsLab('package-command')
requireOwnedReview()
const { output } = await import('../../scripts/runtime.mjs')
const { hash } = await import('../../scripts/sources.mjs')
const { default: review } = await import('./review.mjs')
const { fixture } = await import('../topologies.ts')

const host = join(output, 'Local/host'),
  app = join(output, 'Local/app'),
  evidence = join(output, 'evidence')
const { withStack } = await import(pathToFileURL(join(host, 'stack.mjs')).href)
const { runInteractive } = await import(pathToFileURL(join(host, 'interactive.mjs')).href)
assert.equal(process.env.AG_PACKAGED_TEST, undefined)
const small = 'Qwen3-0.6B',
  large = 'Qwen3-1.7B'
const personal = 'Review every submitted date before publication.'
const sessionNote = 'This conversation is for a public exhibition.'
const publicRule = 'Answer in concise English.'
const localRule = 'Use one very short sentence without formatting.'
const question =
  'Why verify a date before announcing a public exhibition? Answer in a single brief sentence. No file.'
const report = {
  environment: 'packaged-isolated',
  app: await hash(join(app, 'resources/app.asar')),
  server: await hash(join(host, 'ag-web.exe')),
  fixtures: await hash(join(host, 'seed.exe')),
  consents: 0,
  ledgers: []
}
await mkdir(evidence, { recursive: true })
function controls(page) {
  const button = name => page.getByRole('button', { name, exact: true })
  const label = name => page.getByLabel(name, { exact: true })
  const state = () => page.evaluate(() => window.ag.send({ type: 'state' }))
  const wait = () => page.locator('.session-wallet:enabled').waitFor()
  const shot = name =>
    page.screenshot({
      path: join(evidence, 'command-' + name + '.png'),
      animations: 'disabled',
      scale: 'css'
    })
  return { state, button, label, wait, shot }
}
async function examine(ctx) {
  assert.match(ctx.site, /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/)
  assert.equal(ctx.userMail, 'workflow@example.test')
  const wallet = tag => ctx.groups.find(g => g.platform === tag)
  const primary = wallet('anthropic'),
    other = wallet('openai'),
    mix = wallet('composite')
  const big = fixture('weave')
  big.nodes.forEach((n, i) => {
    n.wallet = [primary.id, other.id, mix.id][i % 3]
    n.model = i % 3 === 0 ? small : large
  })
  const context = { ...ctx, group: primary }
  const directory = join(ctx.temp, 'documents')
  const api = async path => (await ctx.call(path, undefined, ctx.userToken)).items
  const keys = async () => (await api('/keys')).map(({ id, group_id }) => ({ keyId: id, groupId: group_id }))
  const requests = () => api('/usage')
  const settings = {
    runInteractive,
    observeConsent() {
      report.consents++
    }
  }
  let taskId, keyIDs, graph
  const reopen = await review(context, {
    ...settings,
    models: [small],
    reopen: true,
    async consent(web) {
      const checks = web.getByTestId('desktop-wallets').getByRole('checkbox')
      assert.equal(await checks.count(), 2)
      for (const box of await checks.all()) assert.equal(await box.isChecked(), true)
      await checks.first().uncheck()
      await checks.first().check()
      assert.equal((await keys()).length, 0)
    },
    async exercise({ child, page }) {
      const { state, button, label, wait, shot } = controls(page)
      const first = await state()
      assert.equal(first.wallets.length, 3)
      assert.equal(first.walletId, primary.id)
      assert.equal(first.defaultWallet, primary.id)
      assert.equal((await keys()).length, 1)
      assert.equal(first.wallets.filter(w => w.keyId).length, 1)
      await mkdir(directory)
      await nativePicker(child, page)('folder', '选择本地文件夹', '选择工作区', directory)
      await wait()
      console.log('Creating independent session and default wallet selections')
      await button('切换分组').click()
      await label('本次会话分组').selectOption(String(other.id))
      await wait()
      assert.equal((await state()).model, large)
      assert.equal((await keys()).length, 2)
      await label('新对话的默认分组').selectOption(String(mix.id))
      await wait()
      assert.equal((await state()).walletId, other.id)
      assert.equal((await state()).defaultWallet, mix.id)
      assert.equal((await keys()).length, 2)
      await shot('wallet')
      await button('收起分组').click()
      console.log('Creating private notes and instructions')
      await button('记忆与指令').click()
      await label('记忆内容').fill(sessionNote)
      await button('加入记忆').click()
      await button('AGENTS.md').click()
      await label('AGENTS.md 内容').fill(localRule)
      await button('全局').click()
      await label('AGENTS.md 内容').fill(publicRule)
      await button('记忆库 · 0').click()
      await label('记忆内容').fill(personal)
      await button('保存').click()
      await page.locator('.memory-editor').waitFor({ state: 'detached' })
      await wait()
      const prepared = await state()
      assert.equal(prepared.draft.memory.instructions, localRule)
      assert.equal(prepared.personalMemory.entries[0].text, personal)
      console.log('Planning a cross-wallet fork and join')
      await button('指挥画布').click()
      const editor = page.locator('#step-editor')
      const selectStep = async index => {
        if (!(await editor.isVisible())) await button('步骤设置').click()
        await editor.getByLabel('选择步骤').selectOption({ index })
      }
      const assign = async (index, group, model, name, prompt) => {
        await selectStep(index)
        await editor.getByLabel('步骤名称').fill(name)
        await editor.getByLabel('本步分工').fill(prompt)
        const ledger = editor.getByLabel('模型分组')
        if ((await ledger.inputValue()) !== String(group.id)) await ledger.selectOption(String(group.id))
        await label('执行模型').selectOption(model)
        assert.equal(await label('执行模型').inputValue(), model)
      }
      await assign(0, primary, small, '核对场地', 'Name one scheduling risk in a few English words.')
      await assign(1, other, large, '考虑访客', 'Name one visitor risk in a few English words.')
      await assign(
        2,
        mix,
        large,
        '汇总建议',
        'Based on both views, explain the reason in one short English sentence.'
      )
      await button('自动排版').click()
      if (await button('返回画布').isVisible()) await button('返回画布').click()
      await button('适应画布').click()
      await shot('graph')
      await button('我的布局').click()
      await label('布局名称').fill('展览 · 双线复核')
      await button('存入布局库').click()
      await button('载入布局 展览 · 双线复核').waitFor()
      await button('收起布局库').click()
      await button('应用到本轮').click()
      await page.locator('.picked-graph').waitFor()
      const ready = await state()
      graph = ready.draft.graph
      assert.deepEqual(
        graph.nodes.map(n => n.wallet),
        [primary.id, other.id, mix.id]
      )
      assert.equal(graph.links.length, 2)
      assert.equal((await requests()).length, 0)
      keyIDs = await keys()
      assert.equal(keyIDs.length, 3)
      assert.equal(new Set(keyIDs.map(k => k.keyId)).size, 3)
      assert.equal(report.consents, 1)
      report.preflight = { wallets: 3, keys: [1, 2, 2, 3], requests: 0 }
      await label('任务内容').fill(question)
      console.log('Starting packaged graph')
      await button('发送任务').click()
      await button('停止任务').waitFor()
      await button('发送任务').waitFor({ timeout: 260000 })
      await wait()
      let current = await state()
      const turn = current.tasks[0].turns[0]
      taskId = current.tasks[0].id
      console.log(
        'Command result',
        turn.phase,
        turn.error ?? 'ok',
        turn.workflow?.stages.map(s => s.state).join(',')
      )
      assert.equal(turn.phase, 'done')
      assert.ok(turn.answer.trim())
      assert.deepEqual(turn.memoryUsed, { account: true, task: true })
      assert.equal(turn.steps, 3)
      assert.deepEqual(turn.drafts, [])
      assert.deepEqual(await readdir(directory), [])
      assert.equal(await page.locator('.files,.file-row,.output-choice').count(), 0)
      assert.equal(turn.wallet, mix.id)
      const trace = turn.workflow
      assert.equal(trace.profile, 'graph')
      assert.deepEqual(
        trace.stages.map(s => s.wallet),
        [primary.id, other.id, mix.id]
      )
      assert.deepEqual(
        trace.stages.map(s => s.model),
        [small, large, large]
      )
      assert.ok(trace.stages.every(s => s.state === 'done' && s.steps === 1))
      assert.deepEqual(
        trace.stages[2].from,
        trace.stages.slice(0, 2).map(s => s.id)
      )
      assert.ok(trace.stages[0].result && trace.stages[1].result)
      assert.doesNotMatch(JSON.stringify(turn), /<\/?(?:thinking|think|reasoning)>/i)
      report.task = {
        models: trace.stages.map(s => s.model),
        wallets: ['anthropic', 'openai', 'composite'],
        links: graph.links.length,
        steps: turn.steps,
        usedBothBooks: true,
        answer: turn.answer,
        files: 0
      }
      await shot('result')
      await button('执行图').click()
      const run = page.locator('.run-inspection')
      await run.waitFor()
      assert.equal(await run.locator('[data-state=done]').count(), 3)
      assert.equal(await run.locator('.port,.edge-hit').count(), 0)
      const picked = i => run.locator('[data-node="' + graph.nodes[i].id + '"]')
      for (const [i, n] of graph.nodes.entries()) {
        const xy = await picked(i).evaluate(el => [parseFloat(el.style.left), parseFloat(el.style.top)])
        assert.deepEqual(xy, [n.x, n.y])
        const stage = trace.stages.find(s => s.id === n.id)
        assert.equal(stage.layout.order, i)
        await picked(i).locator('.drag-face').click()
        const heading = await run.locator('.step-heading').innerText()
        assert.ok(
          heading.includes(n.label) && heading.includes(n.model) && heading.includes(stage.walletName)
        )
        const answer = await run.locator('.output .reading').innerText()
        assert.ok(answer.trim().length > 0)
      }
      await shot('execution')
      await button('返回对话').click()
      assert.equal((await requests()).length, 3)
      report.inspection = { steps: 3, readOnly: true, sameLayout: true, extraRequests: 0 }
      console.log('Reconciling the three website ledgers')
      let items
      for (let i = 0; i < 16; i++) {
        items = await requests()
        if (items.length === 3) break
        await delay(500)
      }
      assert.equal(items.length, 3)
      const cost = items.reduce((sum, r) => sum + r.actual_cost, 0)
      for (const step of trace.stages) {
        const receipt = keyIDs.find(k => k.groupId === step.wallet)
        assert.ok(receipt)
        const rows = await api('/usage?api_key_id=' + receipt.keyId)
        assert.equal(rows.length, 1)
        const row = rows[0]
        assert.equal(row.model, step.model)
        assert.equal(row.group_id, step.wallet)
        assert.equal(row.api_key_id, receipt.keyId)
        const tokens =
          row.input_tokens +
          row.output_tokens +
          (row.cache_read_tokens ?? 0) +
          (row.cache_creation_tokens ?? 0)
        assert.ok(row.actual_cost > 0 && tokens > 0)
        if (current.walletUsage[step.wallet]?.requests !== 1) {
          await button('切换分组').click()
          await label('本次会话分组').selectOption(String(step.wallet))
          await wait()
          await button('收起分组').click()
          await button('同步模型与用量').click()
          await wait()
          current = await state()
        }
        const seen = current.walletUsage[step.wallet]
        assert.equal(seen.tokens, tokens)
        assert.equal(seen.requests, 1)
        assert.ok(Math.abs(seen.cost - row.actual_cost) < 1e-8)
        report.ledgers.push({
          platform: ctx.groups.find(g => g.id === step.wallet).platform,
          model: row.model,
          requests: seen.requests,
          tokens,
          cost: seen.cost,
          siteMatched: true
        })
      }
      if (current.walletId !== other.id) {
        await button('切换分组').click()
        await label('本次会话分组').selectOption(String(other.id))
        await wait()
        await button('收起分组').click()
      }
      await button('同步模型与用量').click()
      await wait()
      const refreshed = await state()
      assert.ok(Math.abs(10 - refreshed.usage.remaining - cost) < 1e-8)
      assert.equal(refreshed.tasks[0].wallet, other.id)
      report.totalCost = cost
      await page.getByRole('button', { name: /用量与额度/ }).click()
      assert.equal(await page.locator('.wallet-ledgers li').count(), 3)
      await shot('usage')
      console.log('Persisting the 512-node cross-layer layout in the encrypted account profile')
      const stored = await page.evaluate(async graph => {
        const snapshot = await window.ag.send({ type: 'storeTemplate', name: '复杂编排 · 路线核对', graph })
        return { count: snapshot.templates?.length, issue: snapshot.issue }
      }, big)
      assert.deepEqual(stored, { count: 2, issue: undefined })
      assert.equal((await requests()).length, 3)
    }
  })
  assert.equal(reopen, true)
  console.log('Review process closed; checking OS storage')
  const sealed = join(ctx.temp, 'windows/local')
  const folders = await readdir(sealed)
  assert.equal(folders.length, 1)
  const folder = join(sealed, folders[0])
  const files = await readdir(folder)
  assert.equal(files.filter(n => /^(profile-|tasks-|device$)/.test(n)).length, 3)
  for (const name of files) {
    const data = await readFile(join(folder, name))
    for (const phrase of [
      personal,
      sessionNote,
      publicRule,
      localRule,
      question,
      'TASK_n001',
      'TASK_n512',
      'agd1.',
      'agdr1.'
    ]) {
      assert.ok(!data.includes(phrase) && !data.includes(Buffer.from(phrase, 'utf16le')))
    }
  }
  report.storedEncrypted = true
  const again = await review(context, {
    ...settings,
    models: [small, large],
    restored: true,
    async exercise({ page }) {
      const { state, button, label, wait, shot } = controls(page)
      await wait()
      const s = await state()
      assert.equal(report.consents, 1)
      assert.equal(s.workspace, directory)
      assert.equal(s.defaultWallet, mix.id)
      assert.equal(s.walletId, mix.id)
      assert.equal(s.draft?.memory, undefined)
      assert.equal(s.draft?.graph, undefined)
      assert.equal(s.templates.length, 2)
      assert.deepEqual(s.templates[0].graph, big)
      assert.deepEqual(s.templates[1].graph, graph)
      assert.ok(!JSON.stringify(s.templates).includes(sessionNote))
      await button('指挥画布').click()
      await button('我的布局').click()
      await button('载入布局 展览 · 双线复核').click()
      await button('保存布局').click()
      await wait()
      assert.deepEqual((await state()).draft.graph, graph)
      assert.equal((await state()).draft.memory, undefined)
      report.templateRecoveredWithoutConversation = true
      assert.equal(s.personalMemory.instructions, publicRule)
      assert.equal(s.personalMemory.entries[0].text, personal)
      assert.deepEqual((await keys()).map(k => k.keyId).sort(), keyIDs.map(k => k.keyId).sort())
      assert.equal(s.tasks.length, 1)
      console.log('Loading a 4,096-link graph and cancelling the request check')
      await button('指挥画布').click()
      await button('我的布局').click()
      await button('载入布局 复杂编排 · 路线核对').click()
      await page.locator('.network-raster').waitFor()
      const board = page.locator('.viewport')
      await board.press('h')
      await page
        .locator('.command-editor .status')
        .getByText(/512 步 · 4096 条连线/)
        .waitFor()
      await shot('network')
      await board.press('Shift+t')
      await label('查找步骤').fill('步骤 252')
      await label('查找步骤').press('Enter')
      await page.locator('[data-node="n252"]').waitFor()
      await board.press('i')
      await shot('focus')
      await board.press('h')
      await button('应用到本轮').click()
      await page.locator('.picked-graph').waitFor()
      await wait()
      assert.deepEqual((await state()).draft.graph, big)
      await label('任务内容').fill('本机检查分组分摊。')
      await button('发送任务').click()
      await page.locator('.request-check').waitFor()
      const rows = await page.locator('.review-rows b').allTextContents()
      assert.deepEqual(
        rows.map(r => Number.parseInt(r)).sort((a, b) => a - b),
        [170, 171, 171]
      )
      assert.match(await page.locator('.review-total').innerText(), /512 次/)
      await shot('budget')
      await button('返回检查').click()
      await button('回到单模型').click()
      await label('任务内容').clear()
      assert.equal((await state()).active, undefined)
      assert.equal((await requests()).length, 3)
      report.stress = {
        nodes: big.nodes.length,
        links: big.links.length,
        rows: 3,
        templateRecovered: true,
        confirmed: false,
        extraRequests: 0
      }
      assert.equal(s.tasks[0].id, taskId)
      await page.locator('.recents button').first().click()
      await wait()
      const restored = await state()
      assert.equal(restored.walletId, other.id)
      assert.equal(restored.model, large)
      assert.equal(restored.tasks[0].memory.instructions, localRule)
      assert.equal(restored.tasks[0].memory.entries[0].text, sessionNote)
      assert.deepEqual(restored.tasks[0].graph, graph)
      assert.equal(await page.locator('.picked-graph').count(), 0)
      await button('记忆与指令').click()
      await button('AGENTS.md').click()
      assert.equal(await label('AGENTS.md 内容').inputValue(), localRule)
      await shot('memory')
      await button('全局').click()
      assert.equal(await label('AGENTS.md 内容').inputValue(), publicRule)
      await button('关闭记忆').click()
      await button('指挥画布').click()
      assert.equal(await page.locator('.board-node').count(), 3)
      assert.equal(await page.locator('.plane .edge').count(), 2)
      await button('关闭画布').click()
      assert.equal((await requests()).length, 3)
      report.reopen = {
        processes: 2,
        noPairing: true,
        sameDeviceRecords: true,
        globalOnlyOnNew: true,
        sessionPin: true,
        graphRestored: true,
        autoRun: false
      }
    }
  })
  assert.equal(again, false)
  assert.equal(report.consents, 1)
  assert.equal((await keys()).length, 0)
  report.revocation = { keysBefore: 3, keysAfter: 0, offlinePending: false }
  console.log('Both launches, one consent, three ledgers and revocation passed')
}
try {
  await withStack(host, examine, { workflow: true })
  await writeFile(join(evidence, 'command.json'), JSON.stringify(report, null, 2) + '\n')
} catch (e) {
  const frames = String(e.stack).match(/(?:package-command|review|interactive|stack|windows)\.mjs:\d+/g)
  console.error(
    'Packaged command test failed',
    e.name,
    frames?.slice(0, 3).join(' '),
    e.code === 'ERR_ASSERTION' ? 'assertion' : 'see step'
  )
  process.exitCode = 1
}
