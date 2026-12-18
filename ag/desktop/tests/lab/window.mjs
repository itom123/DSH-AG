import { output as reviewRoot } from '../../scripts/runtime.mjs'
import playwright from './owned-playwright.cjs'
import { completionFor } from './playwright-owner.cjs'
import { bounded, running } from './owned-process.mjs'
import { closeReview, finishReview, requestPageClose } from './review-owner.mjs'
import { requireWindowsLab } from './windows.mjs'
import { pathToFileURL } from 'node:url'
import { launchOffline } from './offline.mjs'
import { join, resolve } from 'node:path'
import { mkdir, writeFile, readFile, copyFile, readdir } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

const desktop = resolve(import.meta.dirname, '..', '..')
const out = join(reviewRoot, 'evidence')
export default async function run({
  site,
  group,
  userMail,
  password,
  userToken,
  call,
  alias,
  temp,
  workflowScenario
}) {
  requireWindowsLab(workflowScenario ? 'workflow' : 'window')
  const expected = pathToFileURL(join(desktop, 'dist/ui/index.html')).href
  const work = join(temp, '设计小组')
  const profile = join(temp, 'profile')
  const attachment = join(work, 'minutes.txt')
  const receipt = { site: 'isolated localhost', engine: 'DeepSeek Harness 0.2.2-rc.5', model: alias }
  await mkdir(work)
  await mkdir(out, { recursive: true })
  await writeFile(attachment, 'Meeting notes\nPrepare drawings. Email the team. Reserve a room.\n', 'utf8')
  let app, main, page, browser, web, closing, sampleReceipt
  const button = name => page.getByRole('button', { name, exact: true })
  const state = () => page.evaluate(() => window.ag.send({ type: 'state' }))
  async function shot(name, target = page) {
    await target.evaluate(() => document.fonts.ready)
    if (target === page)
      await page.waitForFunction(
        () =>
          !!document.querySelector('.brand .ag-mark-glyph:not([data-outline])') &&
          !document.querySelector('.brand .ag-mark-ghost')
      )
    await target.screenshot({
      path: join(out, name + '.png'),
      animations: 'disabled',
      scale: 'css',
      ...(target === web ? { mask: [target.getByTestId('pairing')], maskColor: '#1d1d1b' } : {})
    })
  }
  async function start() {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(systemroot|windir|path|temp|tmp|comspec|pathext|lang|USERPROFILE|APPDATA|LOCALAPPDATA|programfiles|programdata|systemdrive)$/i.test(
          key
        )
      )
    )
    assert.ok(!app && !closing, 'Previous Electron launch is unresolved')
    page = undefined
    app = await playwright._electron.launch({
      executablePath: join(desktop, 'node_modules/electron/dist/electron.exe'),
      args: [
        join(desktop, 'dist/main/review.mjs'),
        '--user-data-dir=' + profile,
        '--disable-gpu',
        '--lang=zh-CN'
      ],
      env: { ...env, AG_REVIEW_ORIGIN: site },
      timeout: 20000
    })
    main = app.process()
    completionFor(main)
    assert.ok(running(main), 'Electron exited during launch')
    page = await app.firstWindow({ timeout: 15000 })
    page.setDefaultTimeout(10000)
    await page.waitForURL(expected)
    assert.ok(app.windows().length === 1 && app.windows()[0] === page, 'Ambiguous Electron page')
    page.on('pageerror', e => console.log('renderer error', e.name))
    await app.evaluate(
      ({ shell, dialog }, { work, attachment }) => {
        shell.openExternal = async address => {
          globalThis.loginTarget = address
        }
        dialog.showOpenDialog = async (_window, opts) => ({
          canceled: false,
          filePaths: [opts.properties.includes('openDirectory') ? work : attachment]
        })
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: work + '\\copy.md' })
      },
      { work, attachment }
    )
    await page.waitForSelector('.start.first, .entry-body, .welcome, .notice')
    assert.ok(
      await page.evaluate(
        () =>
          typeof window.ag.send === 'function' &&
          typeof window.require === 'undefined' &&
          typeof window.process === 'undefined'
      )
    )
    assert.equal((await state()).lab, true)
    console.log('Electron ready, isolated renderer')
  }
  function stop() {
    if (!app) return
    if (closing) return closing
    const current = app
    const child = main
    assert.ok(child && current.process() === child, 'Electron owner changed')
    closing = (async () => {
      if (!page || page.isClosed() || page.url() !== expected) {
        // Initialization failed. Only the launch's own application is known.
        // A best-effort quit never permits reuse or a success receipt.
        if (running(child))
          await bounded(
            current.evaluate(({ app }) => app.quit()),
            8000,
            'Electron quit unconfirmed'
          )
        throw Error('Electron page not established. Retain scratch.')
      }
      await closeReview({
        child,
        page,
        expected,
        ms: 15000,
        request() {
          const windows = current.windows()
          assert.ok(
            windows.length === 1 && windows[0] === page && page.url() === expected,
            'Electron page changed'
          )
          return requestPageClose(page)
        }
      })
      const result = await bounded(completionFor(child), 6000, 'Electron pipes unconfirmed')
      assert.ok(
        current.process() === child && result.code === 0 && result.signal === null,
        'Unexpected Electron completion'
      )
      app = main = undefined
      closing = undefined
    })()
    return closing
  }
  async function stopBrowser() {
    if (!browser) return
    const current = browser
    browser = undefined
    await bounded(current.close(), 8000, 'Browser close unconfirmed')
    assert.ok(!current.isConnected(), 'Browser still connected')
  }
  async function login() {
    await button('用 AG 账户登录').click()
    await page.locator('.pairing').waitFor()
    const address = await app.evaluate(() => globalThis.loginTarget)
    if (!address || new URL(address).origin !== site) throw Error('Missing system browser target')
    browser = await launchOffline({ args: ['--disable-gpu'] })
    web = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1024, height: 810 } })
    web.setDefaultTimeout(12000)
    await web.goto(address, { waitUntil: 'domcontentloaded' })
    await web.locator('#email').fill(userMail)
    await web.locator('#password').fill(password)
    await web.locator('button[type=submit]').click()
    await web.getByTestId('pairing').waitFor()
    assert.ok(
      (await web.getByTestId('pairing').textContent()).trim() ===
        (await page.locator('.pairing').textContent()).trim()
    )
    await web.waitForFunction(() => !document.querySelector('[data-testid="allow-device"]')?.disabled)
    if (!workflowScenario) await shot('02-consent', web)
    await web.getByTestId('allow-device').click()
    await page.locator('.shell').waitFor()
    assert.equal((await state()).account.groupId, group.id)
    assert.deepEqual(
      (await state()).models.map(m => m.id),
      workflowScenario ? ['Qwen3-0.6B', alias] : [alias]
    )
    console.log('AG browser sign-in, code pair, consent and scoped models verified')
    receipt.authorization = 'AG browser login, S256 and explicit consent'
    await stopBrowser()
  }
  try {
    await start()
    if (!workflowScenario) await shot('01-login')
    await login()
    await button('选择本地文件夹').click()
    await page.locator('textarea').waitFor()
    if (workflowScenario) {
      const result = await workflowScenario({ page, app, work, out, shot, button, state })
      await stop()
      return result
    }
    await shot('03-workspace')
    await button('选择模型').click()
    await page.locator('.menu button').first().click()
    await button('添加文件').click()
    await page.locator('.attachments').waitFor()
    const question =
      'Create a Markdown file named review.md using the draft_document tool exactly once. Use the attached meeting notes. It should have a heading Meeting and three short bullet points: prepare drawings, email the team, reserve a room. Once the draft is ready say Done.'
    await page.locator('textarea').fill(question)
    await button('发送任务').click()
    await button('停止任务').waitFor()
    await shot('04-working')
    await button('发送任务').waitFor({ timeout: 160000 })
    const s = await state()
    const turn = s.tasks[0].turns[0]
    console.log('Desktop task completed', turn.phase, turn.steps, turn.error || '', turn.drafts.length)
    assert.equal(turn.phase, 'done')
    assert.ok(turn.steps >= 2 && turn.drafts.length)
    const draft = turn.drafts[0]
    assert.equal(draft.name, 'review.md')
    assert.ok(/drawing/i.test(draft.body) && /room/i.test(draft.body) && /team/i.test(draft.body))
    assert.deepEqual(await readdir(work), ['minutes.txt'])
    assert.deepEqual(turn.files, ['minutes.txt'])
    await page.locator('.history .file-row').first().click()
    await shot('05-approval')
    await button('确认保存').click()
    await page.locator('dialog').waitFor({ state: 'hidden' })
    assert.ok((await readFile(join(work, draft.name), 'utf8')) === draft.body)
    await page.locator('.history .file-row').first().click()
    await button('打开文件').waitFor()
    await button('另存为').click()
    await page.locator('dialog').waitFor({ state: 'hidden' })
    assert.ok((await readFile(join(work, 'copy.md'), 'utf8')) === draft.body)
    await copyFile(join(work, draft.name), join(out, 'review.md'))
    await shot('06-complete')
    receipt.artifact = {
      name: draft.name,
      sha256: createHash('sha256').update(draft.body).digest('hex'),
      savedAfterApproval: true,
      exportReadback: true
    }
    let rows = [],
      usage
    for (let n = 0; n < 8; n++) {
      rows = (await call('/usage?api_key_id=' + s.account.keyId, undefined, userToken)).items
      await button('同步模型与用量').click()
      await page.waitForFunction(() => !document.querySelector('[aria-label="同步模型与用量"]').disabled)
      usage = (await state()).usage
      if (rows.length === turn.steps && usage.requests === turn.steps) break
      await wait(900)
    }
    assert.equal(rows.length, turn.steps)
    assert.equal(usage.requests, turn.steps)
    assert.ok(rows.every(r => r.model === alias))
    const sum = rows.reduce((a, r) => a + r.actual_cost, 0)
    assert.equal(
      rows.reduce(
        (t, r) =>
          t + r.input_tokens + r.output_tokens + (r.cache_read_tokens ?? 0) + (r.cache_creation_tokens ?? 0),
        0
      ),
      usage.tokens
    )
    assert.ok(sum > 0 && Math.abs(sum - usage.cost) < 1e-8)
    assert.ok(Math.abs(10 - sum - usage.remaining) < 1e-8)
    receipt.usage = {
      steps: turn.steps,
      requests: usage.requests,
      tokens: usage.tokens,
      cost: usage.cost,
      balance: usage.remaining,
      site: rows.map(r => ({
        model: r.model,
        cost: r.actual_cost,
        input: r.input_tokens,
        output: r.output_tokens,
        cacheRead: r.cache_read_tokens,
        cacheWrite: r.cache_creation_tokens
      }))
    }
    console.log('Artifact read back, usage reconciled', usage.requests, usage.tokens, usage.cost)
    await page.getByRole('button', { name: /用量与额度/ }).click()
    await shot('07-usage')
    await button('设置').click()
    await button('深色').click()
    await page.waitForSelector('html.dark')
    await shot('08-settings')
    await stop()
    await start()
    assert.ok(
      (await state()).account.keyId === s.account.keyId && (await state()).tasks[0].turns[0].drafts[0].saved
    )
    assert.equal((await state()).theme, 'dark')
    await page.locator('nav.recents button').first().click()
    await page.locator('.history').waitFor()
    await shot('09-restored')
    const reviewWindow = await app.browserWindow(page)
    await reviewWindow.evaluate(win => win.setSize(720, 580))
    await wait(300)
    await page.locator('.history .file-row').first().scrollIntoViewIfNeeded()
    await shot('10-compact')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await reviewWindow.evaluate(win => win.setSize(1250, 820))
    await reviewWindow.dispose()
    await page.waitForFunction(() => innerWidth >= 1000)
    if (process.env.AG_CHECK_SAMPLE === '1') {
      await page.getByRole('button', { name: /^新任务/ }).click()
      await button('试用示例任务').click()
      await button('发送任务').click()
      await button('停止任务').waitFor()
      await button('发送任务').waitFor({ timeout: 160000 })
      const sample = (await state()).tasks[0].turns[0]
      console.log('Review example', sample.phase, sample.steps, sample.drafts.length)
      assert.equal(sample.phase, 'done')
      const result = sample.drafts.find(d => d.name === 'meeting.md')
      assert.ok(result, 'The review example must produce meeting.md')
      assert.ok(/图纸/.test(result.body) && /邮件/.test(result.body) && /会议室/.test(result.body))
      assert.deepEqual((await readdir(work)).sort(), ['copy.md', 'minutes.txt', 'review.md'])
      await page.locator('.history .file-row').first().click()
      await shot('12-sample')
      await button('确认保存').click()
      await page.locator('dialog').waitFor({ state: 'hidden' })
      assert.equal(await readFile(join(work, result.name), 'utf8'), result.body)
      await copyFile(join(work, result.name), join(out, result.name))
      const stats = {
        model: alias,
        phase: sample.phase,
        steps: sample.steps,
        artifact: result.name,
        sha256: createHash('sha256').update(result.body).digest('hex')
      }
      sampleReceipt = stats
    }
    await button('设置').click()
    await button('退出并撤销本机授权').click()
    await button('确认退出').click()
    await button('用 AG 账户登录').waitFor()
    await page.waitForFunction(() => !document.querySelector('.entry-body button').disabled)
    assert.ok(!(await state()).account && !(await state()).tasks.length && !(await state()).offlineRevoke)
    const keys = (await call('/keys', undefined, userToken)).items
    assert.ok(keys.every(k => k.id !== s.account.keyId))
    receipt.restart = true
    receipt.encryptedFiles = 0
    const privateRoot = join(profile, 'local')
    for (const folder of await readdir(privateRoot))
      for (const name of await readdir(join(privateRoot, folder))) {
        const bytes = await readFile(join(privateRoot, folder, name))
        for (const needle of ['agd1.', 'agdr1.', draft.body, question, userMail, work])
          assert.ok(!bytes.includes(needle))
        receipt.encryptedFiles++
      }
    assert.ok(receipt.encryptedFiles >= 3)
    receipt.logout = 'no device key, local account and history cleared from view'
    await stop()
    return async () => {
      if (sampleReceipt)
        await writeFile(join(out, 'sample.json'), JSON.stringify(sampleReceipt, null, 2) + '\n')
      await writeFile(join(out, 'desktop.json'), JSON.stringify(receipt, null, 2) + '\n')
      console.log('Restart, isolated storage, compact window and logout verified')
    }
  } catch (error) {
    try {
      await finishReview([stopBrowser, stop], 17000)
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Window scenario and shutdown failed. Retain scratch.')
    }
    throw error
  }
}
