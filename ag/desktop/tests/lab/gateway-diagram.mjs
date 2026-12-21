import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { until } from './desktop-fixture.mjs'
import { aliases } from './protocol-peers.mjs'

export async function runDiagram(f, group, peers, step, english = false) {
  const { app, product, folder, snap } = f
  step('same-group delegation in the native command editor')
  const view = (label, fn, timeout) => until(label, () => product(fn), timeout)
  const photo = async name => {
    await wait(400)
    await snap('gateway-' + name, true)
  }
  const start = peers.requests.length
  peers.setGroup(group)
  await product(() => {
    window.agReview = {
      root: () => document.querySelector('.ag-island')?.shadowRoot,
      menu: () => window.agReview.root()?.querySelector('.access-menu:popover-open')
    }
    const current = window.agReview
    current.stop = window.__AG_PRODUCT__.onRun(e => {
      current.run = e
    })
    document.querySelector('[aria-label="指挥画布"]:enabled,[aria-label="Command graph"]:enabled').click()
  })
  await view('canvas', () => !!window.agReview.root()?.querySelector('.command-editor[open]'))
  await product(() =>
    [...window.agReview.root().querySelectorAll('.templates button')]
      .find(b => ['起草与复核', 'Draft and review'].includes(b.innerText.trim()))
      .click()
  )
  await wait(340)
  await product(() => window.agReview.root().querySelector('.graph-access').click())
  await view('access menu', () => !!window.agReview.menu())
  await product(() => window.agReview.menu().querySelector('[data-cap="16"]').click())
  await product(() => window.agReview.menu().querySelector('.access-tabs button:last-child').click())
  await view('two models', () =>
    window.agReview.menu()?.querySelector('[data-model-grant]:enabled')?.innerText.includes('2')
  )
  await product(() => window.agReview.menu().querySelector('[data-model-grant]').click())
  await view(
    'both active',
    () =>
      window.agReview.menu()?.querySelectorAll('.choice-list .granted').length === 2 &&
      !!window.agReview
        .menu()
        ?.querySelector('[aria-label="本图允许同组委派"],[aria-label="Allow same-group delegation"]')?.checked
  )
  await photo('delegation')
  await product(() => window.agReview.menu().querySelector('.access-tabs button').click())
  await view(
    'workspace option',
    () => !!window.agReview.menu()?.querySelector('[data-permission=workspace]:enabled')
  )
  await photo('bounds')
  await product(() => window.agReview.menu().querySelector('[data-permission=workspace]').click())
  await view(
    'selected',
    () => !window.agReview.menu() && !!window.agReview.root().querySelector('footer .primary:enabled')
  )
  await product(() => window.agReview.root().querySelector('footer .primary').click())
  await view(
    'attached',
    () =>
      !window.agReview.root() && document.querySelector('[data-composer-input]')?.innerText.includes('/ag')
  )
  step('one workspace confirmation for graph and two native agents')
  await product(() => document.querySelector('[contenteditable=true][role=textbox]').focus())
  await app.evaluate(
    async ({ BrowserWindow }, text) =>
      BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(text),
    english
      ? 'NetworkRoundAG · Check the total of 43. Ask two subagents to save their results to west.txt and east.txt.'
      : 'NetworkRoundAG · 核对统计结果 43，委派两名子智能体分别记录到 west.txt 和 east.txt。'
  )
  await view(
    'ready to issue',
    () =>
      !!document.querySelector(
        'button[aria-label="发送消息"]:enabled,button[aria-label="Send message"]:enabled'
      )
  )
  await product(() =>
    document
      .querySelector('button[aria-label="发送消息"]:enabled,button[aria-label="Send message"]:enabled')
      .click()
  )
  await until('single run confirmation', () => app.evaluate(({ app }) => app.fixtureGrants.length === 1))
  assert.deepEqual(await app.evaluate(({ app }) => app.fixtureGrants), [true])
  const state = await view(
    'two running agents',
    () => {
      const run = window.agReview.run
      return run?.done
        ? 'done'
        : document.querySelector('.ag-decision')
          ? 'waiting'
          : run?.rows.at(-1)?.delegates === 2
            ? 'delegated'
            : false
    },
    45000
  )
  console.log('Parallel execution', state)
  if (state === 'delegated') await photo('parallel')
  assert.notEqual(state, 'waiting')
  await view('both returned', () => !!window.agReview.run?.done, 45000)
  const result = await product(async () => {
    const api = window.__AG_PRODUCT__,
      { error, session, command, rows } = window.agReview.run
    const settings = (await api.session(session, true)).result
    const trace = (await api.trace(session, true)).result
    return {
      ok: !error,
      steps: rows.map(r => r.steps),
      delegates: rows.at(-1)?.delegates,
      models: rows.at(-1)?.delegateModels,
      completed: rows.at(-1)?.audit?.completed,
      matches:
        trace?.summary?.command === command && JSON.stringify(trace.summary.rows) === JSON.stringify(rows),
      sameGroup: settings.graph.nodes.every(n => n.wallet === settings.graph.nodes[0].wallet),
      group: settings.graph.nodes[0].wallet,
      cap: settings.graph.stepLimit,
      scope: settings.graph.access,
      session: settings.policy.preset
    }
  })
  console.log(
    'Agent receipts',
    result.ok,
    result.steps,
    result.delegates,
    result.completed,
    result.matches,
    result.scope
  )
  assert.ok(result.ok && result.matches && result.sameGroup)
  assert.equal(result.group, group)
  delete result.group
  assert.equal(result.cap, 16)
  assert.equal(result.session, 'workspace-write')
  assert.equal(result.scope, 'workspace')
  assert.equal(result.delegates, 2)
  assert.equal(result.completed, 2)
  assert.deepEqual([...result.models].sort(), Object.values(aliases).sort())
  const calls = peers.requests.slice(start).filter(r => r.tools)
  // DSH resumes the parent when one or both child notifications arrive.
  // All intermediate responses count towards the budget and the AG bill.
  const wakes = calls.filter(r => r.step === 'WaitingForBranches').length
  assert.ok(wakes >= 1 && wakes <= 2)
  assert.equal(calls.at(-1).step, 'NetworkDelivered43')
  assert.deepEqual(result.steps, [1, 6 + wakes])
  assert.equal(calls.length, 7 + wakes)
  assert.ok(calls.some(r => r.overlap))
  for (const side of ['west', 'east']) {
    assert.equal(
      (await readFile(join(folder, side + '.txt'), 'utf8')).replaceAll('\r\n', '\n'),
      'Verified ' + side + ' 43\n'
    )
  }
  await view('delivered', () => document.body.innerText.includes('NetworkDelivered43'))
  assert.deepEqual(await app.evaluate(({ app }) => app.fixtureGrants), [true])
  await photo('completed')
  await product(() =>
    document.querySelector('[aria-label="查看执行图"],[aria-label="View run graph"]').click()
  )
  await view('trace', () => !!window.agReview.root())
  await photo('trace')
  await product(() =>
    window.agReview.root().querySelector('[aria-label="关闭执行图"],[aria-label="Close run graph"]').click()
  )
  await view('back to conversation', () => !window.agReview.root())
  await product(() => {
    window.agReview.stop?.()
    delete window.agReview
  })
  return {
    ...result,
    parentUpdates: wakes,
    overlap: true,
    scopeConfirmations: 1,
    writes: ['west.txt', 'east.txt'],
    delivered: true
  }
}
