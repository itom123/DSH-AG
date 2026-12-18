// A full, non-billable rehearsal of a real desktop task. The only doubles are
// the two upstream AI protocols. The AG services use their normal user APIs.
import assert from 'node:assert/strict'
import { writeFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { runDiagram } from './gateway-diagram.mjs'
import { aliases, report } from './protocol-peers.mjs'
import { until } from './desktop-fixture.mjs'

export async function sendTurn(f, text, expected) {
  const { product } = f

  await product(() => document.querySelector('[contenteditable=true][role=textbox]').focus())
  await f.app.evaluate(
    async ({ BrowserWindow }, text) =>
      BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(text),
    text
  )
  await until('send', () =>
    product(
      () =>
        !!document.querySelector(
          'button[aria-label="发送消息"]:enabled,button[aria-label="Send message"]:enabled'
        )
    )
  )
  await product(() =>
    document
      .querySelector('button[aria-label="发送消息"]:enabled,button[aria-label="Send message"]:enabled')
      .click()
  )
  try {
    await until(
      'expected answer',
      () => product(key => document.body.innerText.includes(key), expected),
      26000
    )
  } catch (e) {
    console.log(
      'Task state',
      await product(() => ({
        issue: /错误|失败|无效|暂不可用/.test(document.body.innerText),
        approval: /批准|本次允许|允许一次|拒绝/.test(document.body.innerText),
        denied: /超出|权限|受限/.test(document.body.innerText),
        alert: document.querySelectorAll('[role=alert]').length
      }))
    )
    throw e
  }
  await wait(720)
}

export async function exercise({
  ctx,
  f,
  groups,
  open,
  select,
  local,
  main,
  change,
  step,
  snapshot,
  token,
  english = false,
  upgrade
}) {
  const { product, folder, snap } = f
  const { peers, call } = ctx
  const before = (await snapshot()).costs[0][2]
  assert.equal(before, 10)
  const keyMap = (await call('/keys', undefined, token)).items
  assert.equal(keyMap.length, 3)
  assert.equal(peers.requests.length, 0)
  const route = async (p, provider = p) => {
    await open(local)
    const { models } = await select(local, p, false)
    const model = aliases[provider]
    assert.ok(models.includes(model))
    await product(
      ({ s, model }) => {
        const el = document.querySelectorAll(s + ' select')[1]
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, model)
        el.dispatchEvent(new Event('change', { bubbles: true }))
      },
      { s: local, model }
    )
    await until('model chosen', () =>
      product(({ s, model }) => document.querySelectorAll(s + ' select')[1]?.value === model, {
        s: local,
        model
      })
    )
    await change(p)
    await wait(420)
  }
  const send = (text, expected) => sendTurn(f, text, expected)
  await writeFile(join(folder, 'counts.csv'), 'flower,items\norchid,17\niris,26\n', { flag: 'wx' })
  const files = async () => (await readdir(folder)).sort()
  const initial = await files()
  step('OpenAI protocol via sole provider group and DSH read')
  await route('openai')
  await send(
    english
      ? 'ReadBlock · Read counts.csv and tell me the total.'
      : 'ReadBlock · 请读取 counts.csv，告诉我总数。',
    'ReadOkay43'
  )
  assert.deepEqual(await files(), initial)
  assert.ok(peers.requests.some(r => r.provider === 'openai' && r.step === 'read'))
  assert.ok(peers.requests.some(r => r.provider === 'openai' && r.step === 'ReadOkay43' && r.csv))
  await snap('gateway-read', true)
  if (upgrade) await upgrade()
  step('Anthropic protocol via sole provider group and DSH write')
  await route('anthropic')
  await send(
    english
      ? 'WriteBlock · Save the previous total in result.md.'
      : 'WriteBlock · 把刚才的统计结果写入 result.md。',
    'FileOkay43'
  )
  assert.ok(peers.requests.some(r => r.provider === 'anthropic' && r.priorRead && r.step === 'write'))
  assert.deepEqual(await files(), [...initial, 'result.md'].sort())
  const actual = await readFile(join(folder, 'result.md'), 'utf8')
  assert.equal(actual.replaceAll('\r\n', '\n'), report)
  await snap('gateway-write', true)
  for (const p of ['anthropic', 'openai']) {
    step('Composite group / ' + p)
    await route('composite', p)
    const count = peers.requests.length
    await send(
      'SummaryBlock · ' +
        p +
        (english ? ' Check the last two steps. Reply in this chat only.' : ' 核对前两步。仅在对话中回答。'),
      'SummaryOkay43'
    )
    await until('same context', () =>
      peers.requests
        .slice(count)
        .some(r => r.provider === p && r.priorRead && r.priorWrite && r.step === 'SummaryOkay43')
    )
    await wait(800)
    assert.deepEqual(await files(), [...initial, 'result.md'].sort())
    assert.equal(await readFile(join(folder, 'result.md'), 'utf8'), actual)
  }
  assert.equal(await product(() => document.body.innerText.split('SummaryOkay43').length - 1), 2)
  await snap('gateway-followup', true)
  const diagram = await runDiagram(f, groups.composite.id, peers, step, english)
  assert.deepEqual(await files(), [...initial, 'result.md', 'west.txt', 'east.txt'].sort())
  await product(() =>
    document
      .querySelector('button[aria-label="打开右侧边栏"],button[aria-label="Open right sidebar"]')
      ?.click()
  )
  await wait(430)
  await product(() =>
    [...document.querySelectorAll('button,[role=button]')]
      .find(b => /^(?:工作区文件|Workspace files)/.test(b.innerText?.trim()))
      ?.click()
  )
  await until('result tree', () =>
    product(() => {
      const file = [...document.querySelectorAll('button,[role=treeitem]')]
        .filter(b => b.ariaLabel === 'result.md' || b.innerText?.trim() === 'result.md')
        .at(-1)
      file?.click()
      return !!file
    })
  )
  await until('report visible', () =>
    product(() => document.body.innerText.includes('Orchid and iris total 43.'))
  )
  await wait(530)
  await snap('gateway-preview', true)

  step('reconcile site and desktop by group')
  const rows = await until('asynchronous billing receipts', async () => {
    const items = (await call('/usage?page_size=100', undefined, token)).items
    if (items.length === peers.requests.length) return items
  })
  assert.equal(peers.errors.length, 0)
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length)
  const rowOf = r => [r.model, r.input_tokens, r.output_tokens].join('/')
  const sig = r => [r.model, r.input, r.output].join('/')
  assert.deepEqual(rows.map(rowOf).sort(), peers.requests.map(sig).sort())
  const expected = peers.requests.reduce((n, r) => n + r.input + 2 * r.output, 0) / 1e6
  const charged = rows.reduce((n, r) => n + r.actual_cost, 0)
  const matches = (a, b) => assert.ok(Math.abs(a - b) < 1e-8)
  matches(expected, charged)
  const receipt = {}
  for (const p of ['openai', 'anthropic', 'composite']) {
    const id = groups[p].id
    const key = keyMap.find(k => k.group_id === id)
    const entries = rows.filter(r => r.api_key_id === key.id)
    const calls = entries
      .map(row => peers.requests.find(req => sig(req) === rowOf(row)))
      .sort((a, b) => a.index - b.index)
    const relevant = calls.filter(r => r.tools && !r.diagram && !r.leaf).map(r => r.step)
    const diagramSteps = calls.filter(r => r.diagram || r.leaf).map(r => r.step)
    assert.deepEqual(
      diagramSteps.filter(s => s !== 'WaitingForBranches').sort(),
      p === 'composite'
        ? [
            'Baseline43',
            'subagent',
            'write',
            'write',
            'Observed-east-43',
            'Observed-west-43',
            'NetworkDelivered43'
          ].sort()
        : []
    )
    assert.deepEqual(
      relevant,
      p === 'openai'
        ? ['read', 'ReadOkay43']
        : p === 'anthropic'
          ? ['write', 'FileOkay43']
          : ['SummaryOkay43', 'SummaryOkay43']
    )
    const price = entries.reduce((n, r) => n + r.actual_cost, 0)
    const tokens = calls.reduce((n, r) => n + r.input + r.output, 0)
    const usage = await product(async id => (await window.__AG_PRODUCT__.connect(id)).result?.usage[id], id)
    assert.equal(usage.kind, 'balance')
    assert.equal(usage.requests, entries.length)
    assert.equal(usage.tokens, tokens)
    matches(price, usage.cost)
    matches(before - charged, usage.remaining)
    receipt[p] = {
      requests: entries.length,
      tokens,
      price,
      steps: relevant,
      diagramSteps,
      models: [...new Set(calls.map(r => r.model))].sort()
    }
  }
  assert.deepEqual(receipt.composite.models, Object.values(aliases).sort())
  const after = await snapshot()
  assert.equal(after.defaultGroup, groups.anthropic.id)
  assert.equal(after.balanceLabels, 1)
  after.costs.forEach(u => matches(before - charged, u[2]))
  await open(main)
  await select(main, 'composite')
  await snap('gateway-ledger', true)
  await f.app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' })
  })
  await until('closed', () => product(() => !document.querySelector('.ag-settings')))
  return {
    scripted: true,
    external: 0,
    customerCharges: 0,
    read: 'counts.csv',
    written: 'result.md',
    opened: true,
    chatOnly: 2,
    diagram,
    requests: peers.requests.slice(),
    receipt,
    ledger: { rows: rows.length, before, charged, remaining: after.costs[0][2], exact: true }
  }
}
