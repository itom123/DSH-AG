import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
export async function probe({ product, app, tab, capture, output, graphSteps }) {
  const check = async (f, timeout = 6000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await product(f)) return
      await tab.waitForTimeout(125)
    }
    throw Error('Timed out at ' + String(f).slice(0, 120))
  }
  const send = async (text, key) =>
    app.evaluate(
      async ({ BrowserWindow }, { text, key }) => {
        const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
        if (text) await wc.insertText(text)
        if (key) for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: key })
      },
      { text, key }
    )
  const snap = async name => {
    await tab.waitForTimeout(260)
    await capture('studio-' + name)
  }
  const info = await product(async () => {
    const data = (await window.__AG_PRODUCT__.profile()).result
    return {
      groups: data.groups.length,
      default: data.defaultGroup,
      private: !/agd1\.|agdr1\.|access_token|keyId|owner|key_id/.test(JSON.stringify(data)),
      amount: document.querySelector('.ag-account-label bdi')?.textContent,
      hero: !!document
        .querySelector('.ag-hero span[aria-hidden]')
        ?.shadowRoot?.querySelector('.ag-glitch-text'),
      tools: document.querySelectorAll('.ag-composer>button').length,
      unknown: !!(await window.__AG_PRODUCT__.connect(777)).error
    }
  })
  console.log('native plugin', info)
  assert.deepEqual(info, {
    groups: 2,
    default: 1,
    private: true,
    amount: '$28.53',
    hero: true,
    tools: 3,
    unknown: true
  })
  await snap('home')
  if (process.argv.includes('--studio-ask')) {
    await product(() =>
      Array.from(document.querySelectorAll('button,button *'))
        .find(e => e.textContent.trim() === '工作区内修改')
        .click()
    )
    await check(() => document.body.innerText.includes('每次询问'))
    await product(() =>
      Array.from(document.querySelectorAll('button,span,div'))
        .filter(e => e.textContent.trim() === '每次询问')
        .at(-1)
        .click()
    )
    await check(
      () => document.body.innerText.includes('每次询问') && !document.body.innerText.includes('工作区内修改')
    )
  }
  await product(() => document.querySelector('.ag-account').click())
  await check(() => !!document.querySelector('.ag-settings h2'))
  assert.equal(await product(() => document.querySelector('.ag-settings').innerText.includes('钱包')), false)
  await snap('profile')
  await product(() => {
    const group = document.querySelector('.ag-settings select')
    group.value = '2'
    group.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await product(() => document.querySelector('.ag-settings .ag-controls button').click())
  await check(
    () =>
      document.querySelector('.ag-settings select:nth-last-of-type(1)') &&
      document.querySelector('.ag-settings')?.innerText.includes('订阅额度'),
    12000
  )
  await snap('subscription')
  await check(() => document.querySelectorAll('.ag-account-label bdi').length === 2)
  assert.deepEqual(
    await product(() => Array.from(document.querySelectorAll('.ag-account-label bdi'), b => b.textContent)),
    ['$28.53', '$7.80']
  )
  await product(() => document.querySelector('.ag-privacy input').click())
  await check(
    () =>
      !document.querySelector('.ag-account-label bdi') &&
      !document.querySelector('.ag-account')?.title.includes('$')
  )
  assert.equal(
    await product(async () => (await window.__AG_PRODUCT__.profile()).result.hideSidebarUsage),
    true
  )
  console.log('distinct balance, subscription and privacy OK')
  await product(() => document.querySelector('.ag-settings .ag-primary').click())
  await check(async () => (await window.__AG_PRODUCT__.profile()).result.defaultGroup === 2)
  console.log('default changed')
  await send('', 'Escape')
  await check(() => !document.querySelector('.ag-settings'))
  await product(() => document.querySelector('[aria-label="本次会话分组"]').click())
  await check(() => document.querySelector('.ag-group-popover')?.open)
  assert.equal(await product(() => document.querySelector('.ag-group-popover select').value), '1')
  await product(() => {
    const group = document.querySelector('.ag-group-popover select')
    group.value = '2'
    group.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await snap('group')
  await product(() => document.querySelector('.ag-group-popover .ag-primary').click())
  await check(
    () => !document.querySelector('.ag-group-popover') && document.body.innerText.includes('gpt-only')
  )
  await product(() => document.querySelector('[aria-label="本次会话分组"]').click())
  await check(() => document.querySelector('.ag-group-popover select')?.value === '2')
  await product(() => {
    const group = document.querySelector('.ag-group-popover select')
    group.value = '1'
    group.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await product(() => document.querySelector('.ag-group-popover .ag-primary').click())
  await check(
    () => !document.querySelector('.ag-group-popover') && document.body.innerText.includes('claude-contract')
  )
  assert.equal(await product(async () => (await window.__AG_PRODUCT__.profile()).result.defaultGroup), 2)
  console.log('live group switch OK')
  await product(() => document.querySelector('[aria-label="会话与全局记忆"]').click())
  await check(() => !!document.querySelector('.ag-island')?.shadowRoot?.querySelector('.memory-editor[open]'))
  await product(() => {
    const root = document.querySelector('.ag-island').shadowRoot
    const input = root.querySelector('textarea')
    input.value = 'AGBook-B'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    root.querySelector('nav button').click()
  })
  await product(() => {
    const root = document.querySelector('.ag-island').shadowRoot
    const input = root.querySelector('textarea')
    input.value = 'AGBook-A'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    root.querySelector('footer .primary').click()
  })
  await check(() => !document.querySelector('.ag-island'))
  await product(() => document.querySelector('[aria-label="指挥画布"]').click())
  await check(
    () => !!document.querySelector('.ag-island')?.shadowRoot?.querySelector('.command-editor[open]')
  )
  await product(() =>
    Array.from(document.querySelector('.ag-island').shadowRoot.querySelectorAll('.templates button'))
      .find(b => b.textContent.trim() === '交响协作')
      .click()
  )
  await snap('canvas')
  await product(() =>
    Array.from(document.querySelector('.ag-island').shadowRoot.querySelectorAll('.templates button'))
      .find(b => b.textContent.trim() === '起草与复核')
      .click()
  )
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('footer .primary').click()
  )
  await check(() => !document.querySelector('.ag-island'))
  await check(() => document.body.innerText.includes('/ag'))
  console.log('canvas claimed')
  await snap('armed')
  await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
  await send('Inspect counts.csv and check the sum.')
  await check(() =>
    document
      .querySelector('[data-composer-input]')
      ?.innerText.trim()
      .endsWith('Inspect counts.csv and check the sum.')
  )
  await check(() => !!document.querySelector('button[aria-label="发送消息"]:enabled'))
  await product(() => document.querySelector('button[aria-label="发送消息"]:enabled').click())
  await check(() => !!document.querySelector('.ag-progress'), 12000)
  await snap('progress')
  if (process.argv.includes('--studio-ask')) {
    await check(
      () => [...document.querySelectorAll('button')].some(b => b.innerText.trim() === '允许一次'),
      11000
    )
    await check(() => document.querySelector('.ag-prompt-context')?.innerText.includes('Inspect counts.csv'))
    await snap('approve')
    const layout = () =>
      product(() => {
        const box = document.querySelector('.ag-decision')
        const active = box.querySelector('[data-approval-key]')
        const buttons = Array.from(active.querySelectorAll('button'), b => b.getBoundingClientRect())
        const frame = box.getBoundingClientRect()
        return {
          original: box
            .querySelector('.ag-prompt-context')
            .innerText.trim()
            .endsWith('Inspect counts.csv and check the sum.'),
          step: box.querySelector('.ag-request-stage').innerText.includes('起草 · gpt-contract'),
          target: active.innerText.includes('counts.csv') && active.innerText.includes('读取文件'),
          width: frame.width,
          height: frame.height,
          visible: frame.width > 250 && frame.top >= 0 && frame.bottom <= innerHeight + 1,
          decisions:
            buttons.length >= 2 &&
            buttons.every(
              b =>
                b.left >= 0 &&
                b.bottom <= innerHeight &&
                b.right <= innerWidth &&
                b.width > 28 &&
                b.height >= 28
            )
        }
      })
    const review = await layout()
    const previous = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const saved = win.getContentSize()
      win.setContentSize(685, 570)
      return saved
    })
    await tab.waitForTimeout(450)
    await snap('approve-narrow')
    const small = await layout()
    assert.ok(small.original && small.step && small.target && small.visible && small.decisions)
    await app.evaluate(
      ({ BrowserWindow }, dimensions) => BrowserWindow.getAllWindows()[0].setContentSize(...dimensions),
      previous
    )
    await tab.waitForTimeout(400)
    console.log('Approval context', review, small)
    assert.ok(review.original && review.step && review.target && review.visible && review.decisions)
    await writeFile(
      join(output, 'decision-layout.json'),
      JSON.stringify({ ...review, small }, null, 2) + '\n'
    )
    await product(() =>
      [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '允许一次').click()
    )
    console.log('native spawned step approved')
  }
  await check(() => document.body.innerText.includes('VerifiedGraph43'), 25000)
  await snap('complete')
  await product(() => document.querySelector('[aria-label="查看执行图"]').click())
  await check(() => !!document.querySelector('.ag-island')?.shadowRoot.querySelector('#run-title'))
  await snap('execution')
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="关闭执行图"]').click()
  )
  console.log('stage traffic', graphSteps)
  const stages = graphSteps.filter(row => row.stage)
  assert.equal(stages.length, 3)
  assert.equal(stages[0].model, 'gpt-contract')
  assert.ok(stages[1].observed && stages[2].prior)
  assert.equal(stages[2].model, 'claude-contract')
  assert.ok(stages.every(row => row.tools > 0 && row.globalBook && row.sessionBook))
  await writeFile(join(output, 'studio.json'), JSON.stringify({ info, stages }, null, 2) + '\n')
}

export async function parallel({ product, app, tab, capture, output, graphSteps }) {
  const check = async (f, timeout = 8000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await product(f)) return
      await tab.waitForTimeout(140)
    }
    const problem = await product(
      () => document.querySelector('.ag-island')?.shadowRoot?.querySelector('[role="status"]')?.innerText
    )
    throw Error('Parallel test ' + String(f).slice(0, 110) + ' ' + String(problem))
  }
  await product(() => document.querySelector('[aria-label="指挥画布"]').click())
  await check(
    () => !!document.querySelector('.ag-island')?.shadowRoot?.querySelector('.command-editor[open]')
  )
  await product(() => {
    const root = document.querySelector('.ag-island').shadowRoot
    const select = root.querySelector('#step-editor select')
    if (select.options.length !== 2) throw Error('Lost prior canvas after restart')
    select.selectedIndex = 1
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await product(() => {
    const root = document.querySelector('.ag-island').shadowRoot
    root.querySelector('.source input:checked').click()
    const select = root.querySelectorAll('#step-editor select')[1]
    select.value = '2'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await check(
    () =>
      !!document
        .querySelector('.ag-island')
        .shadowRoot.querySelector('#command-model:enabled option[value="gpt-only"]')
  )
  await product(() => {
    const root = document.querySelector('.ag-island').shadowRoot
    const select = root.querySelector('#command-model')
    select.value = 'gpt-only'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    root.querySelector('.separate input').click()
  })
  await check(
    () => !!document.querySelector('.ag-island').shadowRoot.querySelector('footer .primary:enabled')
  )
  await tab.waitForTimeout(260)
  await capture('studio-parallel')
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('footer .primary').click()
  )
  await check(() => !document.querySelector('.ag-island'))
  await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
  await app.evaluate(async ({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText('Concurrent evidence.')
  )
  await check(
    () =>
      document.body.innerText.includes('Concurrent evidence.') &&
      !!document.querySelector('button[aria-label="发送消息"]:enabled')
  )
  const before = graphSteps.length
  await product(() => document.querySelector('button[aria-label="发送消息"]:enabled').click())
  await check(
    () => document.body.innerText.includes('RightBranch') && document.body.innerText.includes('LeftBranch'),
    12500
  )
  const changes = graphSteps.slice(before)
  assert.equal(changes.length, 2)
  assert.ok(
    changes.some(c => c.second && c.model === 'gpt-only') &&
      changes.some(c => !c.second && c.model === 'gpt-contract')
  )
  assert.ok(changes.every(c => c.globalBook && c.sessionBook && !c.prior))
  await capture('studio-separate')
  await writeFile(
    join(output, 'parallel.json'),
    JSON.stringify({ restored: true, separate: true, requests: changes }, null, 2) + '\n'
  )
  console.log('separate group outputs joined in conversation', changes.length)
}

// Drive the actual native rejection, interruption and interactive-answer
// controls after a device/session restart. Only the isolated directory exists.
export async function guard({ product, app, tab, capture, output, graphSteps }) {
  const check = async (f, timeout = 13000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await product(f)) return
      await tab.waitForTimeout(110)
    }
    throw Error('Guard test ' + String(f).slice(0, 120))
  }
  const snap = async name => {
    await tab.waitForTimeout(230)
    await capture('studio-' + name)
  }
  const arm = async mode => {
    await check(
      () =>
        document.body.innerText.includes('每次询问') && !document.querySelector('[aria-label="停止指挥任务"]')
    )
    await product(() => document.querySelector('[aria-label="指挥画布"]').click())
    await check(
      () => !!document.querySelector('.ag-island')?.shadowRoot?.querySelector('.command-editor[open]')
    )
    await product(() =>
      Array.from(document.querySelector('.ag-island').shadowRoot.querySelectorAll('.templates button'))
        .find(b => b.textContent.trim() === '起草与复核')
        .click()
    )
    await check(
      () => !!document.querySelector('.ag-island').shadowRoot.querySelector('footer .primary:enabled')
    )
    await product(() =>
      document.querySelector('.ag-island').shadowRoot.querySelector('footer .primary').click()
    )
    await check(() => !document.querySelector('.ag-island') && document.body.innerText.includes('/ag'))
    await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
    await app.evaluate(
      ({ BrowserWindow }, text) =>
        BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(text),
      'Boundary-' + mode
    )
    await check(() => !!document.querySelector('button[aria-label="发送消息"]:enabled'))
    await product(() => document.querySelector('button[aria-label="发送消息"]:enabled').click())
    await check(() => [...document.querySelectorAll('button')].some(b => b.innerText.trim() === '允许一次'))
    await snap(mode)
    if (mode !== 'question')
      assert.ok(
        await product(
          () => document.body.innerText.includes('子任务') && document.body.innerText.includes('gpt-contract')
        )
      )
  }
  const rows = []
  for (const mode of ['deny', 'cancel', 'question']) {
    const before = graphSteps.length
    await arm(mode)
    if (mode !== 'question') assert.ok(await product(() => document.body.innerText.includes('protected.csv')))
    if (mode === 'deny')
      await product(() =>
        [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '拒绝').click()
      )
    if (mode === 'cancel') {
      await check(() => !!document.querySelector('[aria-label="停止指挥任务"]'), 2000)
      await product(() => document.querySelector('[aria-label="停止指挥任务"]').click())
    }
    if (mode === 'question') {
      await product(() =>
        [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '允许一次').click()
      )
      await check(
        () =>
          document.body.innerText.includes('Only numeric total') &&
          !document.body.innerText.includes('允许一次')
      )
      await snap('answers')
      await product(() =>
        [...document.querySelectorAll('button,span,div')]
          .filter(e => e.textContent.trim() === 'Only numeric total')
          .at(-1)
          .click()
      )
      await tab.waitForTimeout(200)
      await product(() =>
        [...document.querySelectorAll('button')]
          .find(b => b.innerText.includes('提交') || b.innerText.includes('确认答案'))
          ?.click()
      )
    }
    await check(
      () =>
        !document.body.innerText.includes('允许一次') &&
        /已停止|已完成|需核对/.test(document.querySelector('.ag-progress')?.innerText)
    )
    await tab.waitForTimeout(350)
    const changes = graphSteps.slice(before)
    const summary = await product(() => document.querySelector('.ag-progress').innerText)
    console.log(mode, summary, changes)
    assert.ok(
      changes.length >= 1 &&
        changes.every(c => !c.privateRead) &&
        changes[0][mode === 'deny' ? 'denied' : mode]
    )
    if (mode === 'cancel') {
      assert.equal(changes.length, 1)
      assert.ok(summary.includes('已停止'))
    }
    if (mode === 'deny') assert.ok(summary.includes('需核对'))
    if (mode === 'question') assert.ok(changes.some(c => c.hadTool && c.choice) && summary.includes('已完成'))
    rows.push({ mode, summary, changes })
    await writeFile(join(output, 'guard.json'), JSON.stringify(rows, null, 2) + '\n')
  }
}
