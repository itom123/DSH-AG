import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exampleGraph } from '../../src/commands.ts'

export async function routeProbe({ product, app, tab, capture, output, graphSteps, retire }) {
  const check = async (f, ms = 8000) => {
    const start = Date.now()
    while (Date.now() - start < ms) {
      if (await product(f)) return
      await tab.waitForTimeout(120)
    }
    throw Error('Router: ' + String(f).slice(0, 115))
  }
  const beforeSettings = await product(async () => {
    const api = window.__AG_PRODUCT__
    const graph = (await api.session(window.testConversation)).result.graph
    if (!graph.separate) throw Error('Missing cross-group layout')
    const saved = await api.addTemplate('两路核对', graph)
    if (saved.error) throw Error(saved.error)
    return JSON.stringify(graph)
  })
  const compare = exampleGraph(1, ['claude-contract', 'gpt-contract', 'deepseek-contract'], 'compare')
  assert.ok(
    await app.evaluate(async ({ BrowserWindow }, g) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      return !(
        await wc.executeJavaScript('window.__AG_PRODUCT__.addTemplate("三方会审",' + JSON.stringify(g) + ')')
      ).error
    }, compare)
  )
  // The editor must combine an existing network and a reusable subgraph
  // without silently opting in to the new output branches.
  const initialCount = graphSteps.length
  await product(() => document.querySelector('[aria-label="指挥画布"]').click())
  await check(
    () => !!document.querySelector('.ag-island')?.shadowRoot?.querySelector('.command-editor[open]')
  )
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="我的布局"]').click()
  )
  await check(
    () => !!document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="加入画布 三方会审"]')
  )
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="加入画布 三方会审"]').click()
  )
  await check(() =>
    document
      .querySelector('.ag-island')
      .shadowRoot.querySelector('footer .status b')
      ?.textContent.startsWith('5 步')
  )
  assert.ok(
    await product(
      () => document.querySelector('.ag-island').shadowRoot.querySelector('footer .primary').disabled
    )
  )
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="我的布局"]').click()
  )
  await check(() =>
    document
      .querySelector('.ag-island')
      .shadowRoot.querySelector('.layout-library[open]')
      ?.innerText.includes('仅保存所选 3 步')
  )
  await product(() => {
    const view = document.querySelector('.ag-island').shadowRoot
    view.querySelector('.selection input').click()
    const text = view.querySelector('[aria-label="布局名称"]')
    text.value = '独立模块'
    text.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('.layout-library form button').click()
  )
  await check(
    () => !!document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="加入画布 独立模块"]')
  )
  await capture('studio-subgraph')
  const isolated = await product(async () => {
    const settings = (await window.__AG_PRODUCT__.session(window.testConversation)).result
    return settings.templates.find(t => t.name === '独立模块').graph
  })
  assert.equal(isolated.nodes.length, 3)
  assert.equal(isolated.links.length, 2)
  assert.ok(isolated.nodes.every(n => !compare.nodes.some(other => other.id === n.id)))
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="收起布局库"]').click()
  )
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="撤销上次调整"]').click()
  )
  await check(() =>
    document
      .querySelector('.ag-island')
      .shadowRoot.querySelector('footer .status b')
      ?.textContent.startsWith('2 步')
  )
  await product(() =>
    document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="关闭画布"]').click()
  )
  await check(() => !document.querySelector('.ag-island'))
  assert.equal(graphSteps.length, initialCount)
  await writeFile(
    join(output, 'studio-subgraph.json'),
    JSON.stringify(
      {
        original: 2,
        merged: 5,
        selected: isolated.nodes.length,
        internal: isolated.links.length,
        undo: true,
        requests: 0
      },
      null,
      2
    ) + '\n'
  )
  const steps = []
  const send = async (tag, number, decline = false) => {
    const before = graphSteps.length
    const prompts = await app.evaluate(({ app }, decline) => {
      app.declineNext = decline
      return app.testApprovals.length
    }, decline)
    await check(() => !!document.querySelector('[contenteditable="true"][role="textbox"]'))
    await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
    await app.evaluate(async ({ BrowserWindow }, text) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      await wc.insertText('/ag-auto ' + text)
    }, 'RouteTask-' + tag)
    await check(() => !!document.querySelector('button[aria-label="发送消息"]:enabled'))
    await product(() => document.querySelector('button[aria-label="发送消息"]:enabled').click())
    const start = Date.now()
    let prompt
    while (Date.now() - start < 7000) {
      prompt = await app.evaluate(({ app }, index) => app.testApprovals[index], prompts)
      if (prompt) break
      await tab.waitForTimeout(100)
    }
    assert.ok(prompt?.includes('自动匹配'), 'Automatic command did not reach preflight')
    if (number) {
      while (graphSteps.length < before + number && Date.now() - start < 12000) await tab.waitForTimeout(140)
      await check(
        () =>
          document.querySelector('.ag-progress')?.innerText.includes('已完成') &&
          document.body.innerText.includes('RouterResult-')
      )
    } else if (decline) await check(() => document.body.innerText.includes('任务已停止'))
    else await check(() => document.body.innerText.includes('该模型已不可用'))
    await tab.waitForTimeout(360)
    const calls = graphSteps.slice(before).map(c => c.model)
    console.log('Router', tag, calls, prompt.split('\n')[0])
    assert.equal(calls.length, number)
    assert.ok(calls.every(m => prompt.includes(m)))
    const snapshot = await product(async () =>
      JSON.stringify((await window.__AG_PRODUCT__.session(window.testConversation)).result.graph)
    )
    assert.equal(snapshot, beforeSettings)
    steps.push({ tag, calls, summary: prompt.split('\n').slice(0, 2), manualIntact: true })
    return calls
  }
  assert.deepEqual(await send('draft', 2), ['gpt-contract', 'claude-contract'])
  await product(() => document.querySelector('.ag-account').click())
  await check(() => !!document.querySelector('.ag-settings h2'))
  await product(() =>
    [...document.querySelectorAll('button,span,div')]
      .filter(e => e.textContent.trim() === '指挥模式')
      .at(-1)
      .click()
  )
  await check(() => !!document.querySelector('.ag-director'))
  for (const label of ['两路核对', '三方会审']) {
    await app.evaluate(async ({ BrowserWindow }, label) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      return wc.executeJavaScript(
        '(' +
          function (label) {
            const select = document.querySelectorAll('.ag-director select')[label === '两路核对' ? 0 : 1]
            select.value = Array.from(select.options).find(o => o.textContent.includes(label)).value
            select.dispatchEvent(new Event('change', { bubbles: true }))
          } +
          ')(' +
          JSON.stringify(label) +
          ')'
      )
    }, label)
  }
  await product(() => document.querySelector('.ag-director button.ag-primary').click())
  await check(() => document.querySelector('.ag-director [role=status]')?.innerText.includes('已保存'))
  const bounds = await product(() =>
    Array.from(document.querySelectorAll('.ag-director select'), el => {
      const { top, height } = el.getBoundingClientRect()
      return { top, height }
    })
  )
  assert.deepEqual(bounds[0], bounds[1])
  await capture('studio-router')
  assert.ok(
    await product(async () => {
      const api = window.__AG_PRODUCT__
      const p = (await api.profile()).result
      return (
        p.routes.review !== p.routes.compare &&
        !!(await api.removeTemplate(p.routes.review)).error &&
        !!(await api.setRoutes({ compare: 'does-not-exist' })).error
      )
    })
  )
  await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' })
  })
  await check(() => !document.querySelector('.ag-settings'))
  assert.deepEqual((await send('draft-again', 2)).sort(), ['gpt-contract', 'gpt-only'])
  assert.deepEqual(await send('compare two proposals', 3), [
    'gpt-contract',
    'deepseek-contract',
    'claude-contract'
  ])
  await capture('studio-auto')
  await send('compare decline', 0, true)
  retire(true)
  try {
    await send('compare stale', 0)
  } finally {
    retire(false)
  }
  await capture('studio-unavailable')
  await writeFile(join(output, 'studio-route.json'), JSON.stringify(steps, null, 2) + '\n')
}
