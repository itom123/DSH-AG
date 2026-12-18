// No web credentials, personal profile or external model service is used here.
// Run this against the actual hardened review executable and its local host.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nativePicker, requireOwnedReview, requireWindowsLab } from './windows.mjs'

requireWindowsLab('package-chat')
requireOwnedReview()
const { verifyPdfViewer } = await import('./review-owner.mjs')
const { output, sha } = await import('../../scripts/runtime.mjs')
const { hash } = await import('../../scripts/sources.mjs')
const { checkUsage } = await import('./providers.mjs')
const { default: review } = await import('./review.mjs')

const host = join(output, 'Local/host')
const evidence = join(output, 'evidence')
const installed = name => import(pathToFileURL(join(host, name)).href)
const { withStack } = await installed('stack.mjs')
const { runInteractive } = await installed('interactive.mjs')
const report = {
  environment: 'packaged-isolated',
  app: await hash(join(output, 'Local/app/resources/app.asar')),
  server: await hash(join(host, 'ag-web.exe')),
  turns: []
}
assert.equal(process.env.AG_PACKAGED_TEST, undefined)
await mkdir(evidence, { recursive: true })
async function chat(ctx) {
  assert.match(ctx.site, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
  const group = ctx.groups.find(g => g.platform === 'openai')
  const model = 'Qwen3-1.7B'
  await review(
    { ...ctx, group },
    {
      models: [model],
      runInteractive,
      async exercise({ child, page, account, usage }) {
        const state = () => page.evaluate(() => window.ag.send({ type: 'state' }))
        const button = name => page.getByRole('button', { name, exact: true })
        const choose = nativePicker(child, page)
        const shot = async name => {
          await page.evaluate(() => document.fonts.ready)
          await page.waitForFunction(
            () =>
              !!document.querySelector('.brand .ag-mark-glyph:not([data-outline])') &&
              !document.querySelector('.brand .ag-mark-ghost')
          )
          await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled', scale: 'css' })
        }
        const folder = join(ctx.temp, 'documents')
        await mkdir(folder)
        await choose('folder', '选择本地文件夹', '选择工作区', folder)
        const input = page.getByLabel('任务内容', { exact: true })
        async function ask(text, expect, suppress = false) {
          await input.fill(text)
          assert.equal(await page.locator('.output-choice').count(), expect || suppress ? 1 : 0)
          if (suppress) await button('仅在聊天中回复').click()
          await button('发送任务').click()
          await button('停止任务').waitFor()
          await button('发送任务').waitFor({ timeout: 165000 })
          const s = await state()
          const turn = s.tasks[0].turns.at(-1)
          console.log(
            'Chat turn',
            s.tasks[0].turns.length,
            turn.phase,
            turn.error || '',
            turn.steps,
            'drafts',
            turn.drafts.length
          )
          assert.equal(turn.phase, 'done')
          assert.equal(turn.model, model)
          assert.equal(turn.drafts.length, expect)
          assert.equal(await page.locator('.history article:last-child .file-row').count(), expect)
          if (!expect) {
            assert.ok(turn.answer.trim())
            assert.equal(turn.steps, 1)
          }
          report.turns.push({ drafts: turn.drafts.length, steps: turn.steps, answer: !!turn.answer.trim() })
          return turn
        }
        const first = await ask('请用一句话说明开会前为什么要核对日期。', 0)
        assert.deepEqual(await readdir(folder), [])
        assert.equal(await page.locator('.files, .file-row').count(), 0)
        await shot('chat-only')
        const exports = ['exported.md', 'exported.pdf', 'exported.txt']
        for (const ext of ['md', 'txt', 'pdf']) {
          const destination = join(folder, 'exported.' + ext)
          await choose('export', '导出答复', '另存为新文件', destination)
          await page.getByText('已另存为 exported.' + ext, { exact: true }).waitFor()
          if (ext !== 'pdf') assert.equal(await readFile(destination, 'utf8'), first.answer)
          else {
            const pdf = await readFile(destination)
            assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
            await writeFile(join(evidence, 'chat-export.pdf'), pdf)
            report.exportedPDF = sha(pdf)
          }
        }
        assert.equal((await state()).usage.requests, first.steps)
        assert.equal(await page.locator('.file-row').count(), 0)
        report.manualExport = {
          formats: ['md', 'txt', 'pdf'],
          readBack: true,
          extraRequests: 0,
          extraCards: 0
        }
        const doc = await ask(
          '请生成一份 PDF 文件，文件名为 meeting.pdf。标题为「例会」，只列三项待办，保留中文。准备图纸，给团队发邮件，预订会议室。',
          1
        )
        const proposal = doc.drafts[0]
        assert.equal(proposal.name, 'meeting.pdf')
        assert.ok(!proposal.saved && doc.answer.trim() !== proposal.body.trim())
        for (const word of ['图纸', '邮件', '会议室'])
          assert.ok(proposal.body.includes(word), 'missing document content')
        assert.doesNotMatch(proposal.body, /核对日期|检查日期|确认日期/)
        const items = proposal.body.split('\n').filter(line => /图纸|邮件|会议室/.test(line))
        assert.equal(items.length, 3, 'The current three items must appear on separate lines')
        assert.deepEqual((await readdir(folder)).sort(), exports)
        await page.locator('.history .file-row').click()
        await page.locator('dialog .reading').waitFor()
        await button('查看原文').click()
        assert.equal(await page.locator('dialog .document > pre').textContent(), proposal.body)
        await button('阅读预览').click()
        await shot('chat-pdf')
        await button('确认保存').click()
        await page.locator('dialog').waitFor({ state: 'hidden' })
        const file = join(folder, proposal.name)
        const bytes = await readFile(file)
        assert.equal(bytes.subarray(0, 5).toString(), '%PDF-')
        assert.ok(bytes.subarray(-32).toString().trimEnd().endsWith('%%EOF'))
        const saved = (await state()).tasks[0].turns.at(-1).drafts[0]
        assert.ok(saved.saved && saved.pdfHash === sha(bytes))
        await writeFile(join(evidence, 'meeting.pdf'), bytes)
        report.pdf = { name: proposal.name, sha256: sha(bytes), bytes: bytes.length, confirmed: true }
        await page.locator('.history .file-row').click()
        const browser = page.context().browser()
        const client = await browser.newBrowserCDPSession()
        await verifyPdfViewer(client, pathToFileURL(file).href, () =>
          button('打开文件').click({ timeout: 7000 })
        )
        assert.equal((await state()).issue, undefined)
        report.pdf.opened = true
        report.pdf.closed = true
        await page.locator('dialog').getByRole('button', { name: '关闭', exact: true }).click()
        const followUp = await ask('请用一句话概括上面的任务。', 0)
        for (const word of ['图纸', '邮件', '会议室'])
          assert.ok(followUp.answer.includes(word), 'the follow-up must cover the three document items')
        assert.doesNotMatch(followUp.answer, /核对日期|检查日期|确认日期/)
        report.followUp = { referencesDocument: true, items: 3 }
        await ask('请生成一份 Markdown 文件，写下今天讨论的主题。', 0, true)
        assert.equal(await page.locator('.history .file-row').count(), 1)
        assert.deepEqual((await readdir(folder)).sort(), [...exports, 'meeting.pdf'])
        assert.deepEqual(
          (await state()).tasks[0].turns.map(t => t.drafts.length),
          [0, 1, 0, 0]
        )
        report.suppression = true
        await shot('chat-followup')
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
        report.usage = await checkUsage(
          ctx,
          device,
          report.turns.flatMap(t => Array(t.steps).fill(model)),
          usage.remaining
        )
      }
    }
  )
  report.revoked = true
}
try {
  await withStack(host, chat, { workflow: true })
  await writeFile(join(evidence, 'chat.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('Packaged chat, manual export, PDF, follow-up, opt-out, usage and revocation verified')
} catch (e) {
  const line = String(e.stack).match(/(?:package-chat|review|windows|providers|interactive|stack)\.mjs:\d+/)
  console.error('Chat test failed', line?.[0] ?? 'startup', e.name, e.code ?? '')
  process.exitCode = 1
}
