// Only the loopback SSE service is synthetic. DSH selects the history,
// decides when to compact and writes its own checkpoints.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function respond(req, res, events) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  const text = JSON.stringify(body.messages)
  const step = text
    .match(/Budget-(\d+)/g)
    ?.at(-1)
    ?.split('-')[1]
  const summary = text.includes('CONTEXT CHECKPOINT COMPACTION')
  const checkpoints = [...new Set(text.match(/SavedBudget\d+/g) ?? [])]
  const number = 1 + events.filter(e => e.summary).length
  const title = !summary && !body.tools?.length
  const record = {
    step,
    summary,
    title,
    checkpoints,
    max: body.max_tokens ?? body.max_completion_tokens,
    model: body.model
  }
  events.push(record)
  console.log('Budget transport', record)
  const system = 'The test sum of 19 and 24 is 43. Keep checking the budget.'
  const long = Array.from(
    { length: 162 },
    (_, i) => 'Row ' + i + ' of sample ' + step + ' carries 19 + 24 = 43.'
  ).join('\n')
  const content = summary
    ? 'SavedBudget' + number + ' · ' + system
    : title
      ? 'Context check'
      : 'BudgetAnswer' + step + '\n\n' + (Number(step) < 6 ? long : system)
  const prompt_tokens = summary ? 6900 : Number(step) === 5 ? 25100 : 8400
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-budget-' + events.length,
      created: 2345,
      object: 'chat.completion.chunk',
      model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason
        ? { usage: { prompt_tokens, completion_tokens: 128, total_tokens: prompt_tokens + 128 } }
        : {})
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  res.write(frame({ content }))
  res.write(frame({}, 'stop'))
  res.end('data: [DONE]\n\n')
}

export async function compact(args) {
  const { app, tab, product, capture, graphSteps: events, output } = args
  async function until(f) {
    for (let i = 0; i < 96; i++) {
      if (await product(f)) return
      await tab.waitForTimeout(120)
    }
    await capture('compact-failure')
    console.log('check', f.toString().slice(0, 125), await product(() => document.body.innerText.slice(-340)))
    throw Error('Compaction check failed')
  }
  async function snap(name) {
    await tab.waitForTimeout(300)
    await capture('compact-' + name)
  }
  async function post(n) {
    await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
    await app.evaluate(async ({ BrowserWindow }, v) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      await wc.executeJavaScript('window.budgetTarget=' + JSON.stringify('BudgetAnswer' + v))
      await wc.insertText('Budget-' + v + ' Check the sample total and keep the current count.')
    }, n)
    await until(() => !!document.querySelector('button[aria-label="Send message"]:enabled'))
    await product(() => document.querySelector('button[aria-label="Send message"]:enabled').click())
    await until(() => document.body.innerText.includes(window.budgetTarget))
    await tab.waitForTimeout(395)
  }
  await until(() => !!document.querySelector('.ag-context .ag-pressure'))
  await product(() => document.querySelector('.ag-pressure').click())
  await until(() => !!document.querySelector('.ag-tuning input'))
  await product(() => {
    const el = document.querySelector('.ag-tuning input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '32000')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await until(() => document.querySelector('.ag-tuning output').textContent.includes('22,400'))
  assert.equal(await product(() => document.querySelector('.ag-compact').disabled), true)
  await product(() => document.querySelector('.ag-tuning .ag-apply').click())
  await until(
    () =>
      !document.querySelector('.ag-tuning') &&
      document.querySelector('.ag-pressure')?.innerText.includes('32K')
  )
  await post(1)
  await post(2)
  await post(3)
  await product(() => document.querySelector('.ag-pressure').click())
  await until(() => !!document.querySelector('.ag-compact:enabled'))
  await product(() => document.querySelector('.ag-compact').click())
  await until(() => !!document.querySelector('.ag-tuning .ag-compact.ag-apply'))
  await snap('confirm')
  assert.ok(
    await product(() => {
      const bounds = document.querySelector('.ag-compact').getBoundingClientRect()
      const host = document.querySelector('.ag-tuning').getBoundingClientRect()
      return bounds.bottom <= host.bottom && bounds.top >= host.top && bounds.bottom <= window.innerHeight
    })
  )
  assert.equal(events.filter(e => e.summary).length, 0)
  await product(() => document.querySelector('.ag-compact').click())
  await until(() => !document.querySelector('.ag-tuning'))
  await snap('manual')
  assert.equal(events.filter(e => e.summary).length, 1)
  await post(4)
  assert.ok(
    events.some(e => !e.summary && !e.title && e.step === '4' && e.checkpoints.includes('SavedBudget1'))
  )
  await post(5)
  await snap('threshold')
  await post(6)
  await snap('automatic')
  const summaries = events.filter(e => e.summary)
  // Pressure is checked after each useful pass. The native engine may
  // request more than one summary when the retained tail is still large.
  const high = events.findIndex(e => !e.summary && !e.title && e.step === '5')
  const next = events.findIndex(e => !e.summary && !e.title && e.step === '6')
  const automatic = events.slice(high + 1, next).filter(e => e.summary)
  assert.ok(high > 0 && next > high && automatic.length >= 1 && automatic.length <= 3)
  assert.equal(summaries.length, 1 + automatic.length)
  assert.ok(summaries.every(e => e.max === 4096))
  assert.ok(automatic[0].checkpoints.includes('SavedBudget1'))
  assert.ok(
    events.some(
      e => !e.summary && !e.title && e.step === '6' && e.checkpoints.some(c => /^SavedBudget[2-4]$/.test(c))
    )
  )
  const record = {
    limit: 32000,
    threshold: 22400,
    pressure: 25100,
    manual: 1,
    automatic: automatic.length,
    events,
    continued: true
  }
  await writeFile(join(output, 'compact.json'), JSON.stringify(record, null, 2) + '\n')
  console.log('Native manual and automatic summaries verified')
}
