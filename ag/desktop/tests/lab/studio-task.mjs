// Test model protocol only. DSH discovers its own instructions, resolves the
// skill, reads a real temporary CSV, writes a real file and drives the UI.
import assert from 'node:assert/strict'
import { checkToolbar, chooseAsk } from './studio-toolbar.mjs'
import { writeFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
const report = '# AG native result\n\nOrchid and iris total 43.\n'
const calls = [
  ['skill', { name: 'ag-table' }],
  ['read', { file_path: 'counts.csv' }],
  ['write', { file_path: 'result.md', content: report }]
]
export async function respond(req, res, log) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const body = JSON.parse(Buffer.concat(chunks))
  const names = (body.tools ?? []).map(t => t.function.name)
  const messages = JSON.stringify(body.messages)
  const results = JSON.stringify(body.messages.filter(m => m.role === 'tool'))
  const regular = messages.includes('No more files')
  const recovered =
    body.model === 'gpt-alternate' &&
    messages.includes('这段未发送的补充说明') &&
    messages.includes('PlainNativeAnswer')
  const active = names.includes('skill') && messages.includes('RecordTaskAG') && !regular
  const index = body.messages.filter(m => m.role === 'tool').length
  const reviewing = messages.includes('ReviewRequest.') && names.includes('read')
  const direct = [
    ['read', { file_path: 'counts.csv' }],
    [
      'write',
      {
        file_path: 'proposal.md',
        content: Array.from(
          { length: 85 },
          (_, i) => 'Draft ' + i + ': Orchid and iris observations from row ' + (i + 1)
        ).join('\n')
      }
    ]
  ]
  const call = active ? calls[index] : reviewing ? direct[index] : undefined
  log.push({
    active,
    index,
    model: body.model,
    tool: call?.[0],
    advertised: names.length,
    rules: messages.includes('WorkspaceInstructionAG'),
    catalog: messages.includes('AGReceiptGuide'),
    body: results.includes('SkillBodyAG'),
    csv: results.includes('orchid,17'),
    regular
  })
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-native',
      created: 1234,
      model: body.model,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }]
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  if (call) {
    const [name, args] = call
    res.write(
      frame({
        tool_calls: [
          {
            index: 0,
            id: 'native_' + index,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) }
          }
        ]
      })
    )
    res.write(frame({}, 'tool_calls'))
  } else {
    res.write(
      frame({
        content: recovered
          ? 'ConfirmedNewRoute'
          : active
            ? 'SavedNativeResult'
            : regular
              ? 'PlainNativeAnswer'
              : reviewing
                ? 'Review stopped'
                : 'CSV reference'
      })
    )
    res.write(frame({}, 'stop'))
  }
  return res.end('data: [DONE]\n\n')
}

export async function execute({ app, tab, product, capture, output, graphSteps, folder }) {
  const check = async (f, ms = 14000) => {
    const start = Date.now()
    while (Date.now() - start < ms) {
      if (await product(f)) return
      await tab.waitForTimeout(140)
    }
    throw Error('Task ' + String(f).slice(0, 110))
  }
  const send = async text => {
    await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
    await app.evaluate(
      async ({ BrowserWindow }, text) =>
        BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(text),
      text
    )
    await check(() => !!document.querySelector('button[aria-label="发送消息"]:enabled'))
    await product(() => document.querySelector('button[aria-label="发送消息"]:enabled').click())
  }
  if (process.argv.includes('--direct'))
    return checkDirect({ app, tab, product, check, send, capture, folder, output, graphSteps })
  const files = async () => (await readdir(folder)).sort()
  const initial = await files()
  await send('RecordTaskAG. Use ag-table to read counts.csv. Please save result.md.')
  await check(() => document.body.innerText.includes('SavedNativeResult'))
  await tab.waitForTimeout(410)
  const turns = graphSteps.filter(r => r.active)
  console.log('Native task', turns)
  assert.equal(turns.length, 4)
  assert.ok(turns[0].rules && turns[0].catalog && turns[1].body && turns[2].csv)
  const after = await files()
  assert.deepEqual(
    after.filter(f => !initial.includes(f)),
    ['result.md']
  )
  const actual = await readFile(join(folder, 'result.md'), 'utf8')
  assert.equal(actual.replaceAll('\r\n', '\n'), report)
  await capture('task-delivered')
  await send('No more files. Give the short answer in this chat.')
  await check(() => document.body.innerText.includes('PlainNativeAnswer'))
  await tab.waitForTimeout(450)
  assert.deepEqual(await files(), after)
  assert.equal(await readFile(join(folder, 'result.md'), 'utf8'), actual)
  await product(() => document.querySelector('button[aria-label="打开右侧边栏"]')?.click())
  await tab.waitForTimeout(400)
  await product(() =>
    [...document.querySelectorAll('button,[role=button]')]
      .find(b => b.innerText?.trim().startsWith('工作区文件'))
      ?.click()
  )
  await check(() =>
    [...document.querySelectorAll('button,[role=treeitem]')].some(
      b => b.ariaLabel === 'result.md' || b.innerText?.trim() === 'result.md'
    )
  )
  await product(() =>
    [...document.querySelectorAll('button,[role=treeitem]')]
      .filter(b => b.ariaLabel === 'result.md' || b.innerText?.trim() === 'result.md')
      .at(-1)
      .click()
  )
  await check(() => document.body.innerText.includes('Orchid and iris total 43.'))
  await tab.waitForTimeout(600)
  await capture('task-opening')
  const layout = await product(() => {
    const markdown = [...document.querySelectorAll('svg[class*="_markdown"]')].filter(
      el => el.getBoundingClientRect().width
    )
    const changes = [...document.querySelectorAll('[data-changed-files] [class*="_statCounts"]>span')]
    const meter = document.querySelector(
      '[data-plugin="@deepseek-ai/dsh-client-ui-conversation"] button>svg[viewBox="0 0 14 14"] circle[stroke-dasharray]'
    )
    const meterStyle = meter && getComputedStyle(meter)
    return {
      markdown: markdown.filter(el => getComputedStyle(el).maskImage !== 'none').length,
      colors: changes.map(el => getComputedStyle(el).color),
      size: changes.map(el => parseFloat(getComputedStyle(el).fontSize)),
      gauge:
        !!meter &&
        getComputedStyle(meter.ownerSVGElement).clipPath === 'inset(2px)' &&
        meterStyle.strokeWidth === '11px' &&
        meterStyle.strokeLinecap === 'butt' &&
        meter.closest('button').ariaLabel.includes('%')
    }
  })
  console.log('File mark, diff and context meter', layout)
  assert.ok(layout.gauge && layout.markdown >= 2)
  assert.deepEqual(layout.colors, ['rgb(1, 116, 105)', 'rgb(156, 0, 24)'])
  assert.ok(layout.size.every(n => n >= 12))
  await checkToolbar({ product, output, capture })
  await writeFile(
    join(output, 'native-task.json'),
    JSON.stringify(
      {
        shipped: !!process.env.AG_SHIPPED,
        turns,
        report: {
          name: 'result.md',
          sha256: createHash('sha256').update(actual).digest('hex'),
          opened: true
        },
        layout,
        extraFiles: 0
      },
      null,
      2
    ) + '\n'
  )
}

// Ordinary sessions go through DSH's own approval flow. Exercise it with
// prior conversation, a small read and a long write the operator rejects.
async function checkDirect({ app, tab, product, check, send, capture, folder, output, graphSteps }) {
  await chooseAsk(product, check)
  await send('Start with the review checklist for the flower counts.')
  await check(() => document.body.innerText.includes('CSV reference'))
  await check(() => !!document.querySelector('button[aria-label="发送消息"]'))
  await checkToolbar({ product, output, capture, ask: true })
  await send('ReviewRequest. Read counts.csv first. Show the proposed draft before writing it.')
  const approval = () =>
    check(
      () =>
        !!document.querySelector('[data-approval-key]') &&
        Array.from(document.querySelectorAll('button')).some(b => b.innerText.trim() === '允许一次')
    )
  const inspect = () =>
    product(() => {
      const card = document.querySelector('[data-approval-key]')
      const box = card.getBoundingClientRect()
      const inner = card.querySelector('[data-approval-scroll]')
      const choices = [...card.querySelectorAll('button')].filter(el =>
        /^(拒绝|允许一次)$/.test(el.innerText.trim())
      )
      const rects = choices.map(el => el.getBoundingClientRect())
      const prompt = [...document.querySelectorAll('p,span,div')].filter(
        el =>
          el.innerText?.trim().startsWith('ReviewRequest.') &&
          !el.closest('[data-approval-key]') &&
          el.offsetWidth
      )
      return {
        promptShown: prompt.some(el => {
          const p = el.getBoundingClientRect()
          return p.bottom > 6 && p.top >= 0 && p.bottom <= box.top + 1
        }),
        region: !!document.querySelector('.ag-decision'),
        title: inner?.innerText?.slice(0, 85),
        previous: document.body.innerText.includes('CSV reference'),
        unique: document.querySelectorAll('[data-approval-key]').length === 1,
        visible:
          box.left >= 0 && box.top >= 0 && box.bottom <= innerHeight + 1 && box.right <= innerWidth + 1,
        choices:
          rects.length === 2 &&
          rects.every(
            r =>
              r.left >= 0 &&
              r.right <= innerWidth &&
              r.bottom <= innerHeight + 1 &&
              r.width >= 45 &&
              r.height >= 28
          ),
        scrolling:
          inner.scrollHeight > inner.clientHeight &&
          ['scroll', 'auto'].includes(getComputedStyle(inner).overflowY),
        height: Math.round(box.height),
        width: Math.round(box.width),
        viewport: innerHeight
      }
    })
  await approval()
  await tab.waitForTimeout(440)
  const read = await inspect()
  await capture('direct-read')
  console.log('Ordinary read approval', read)
  await product(() =>
    [...document.querySelectorAll('[data-approval-key] button')]
      .find(b => b.innerText.trim() === '允许一次')
      .click()
  )
  await check(() => document.querySelector('[data-approval-key]')?.innerText.includes('proposal.md'))
  await tab.waitForTimeout(460)
  const proposed = await inspect()
  await capture('direct-write')
  console.log('Ordinary write approval', proposed)
  assert.ok(
    proposed.scrolling && proposed.title.includes('proposal.md') && !proposed.title.includes('file_path')
  )
  const toggle = () => product(() => document.querySelector('.ag-request-format button').click())
  await toggle()
  await check(() =>
    document.querySelector('[data-approval-scroll]')?.innerText.includes('"file_path": "proposal.md"')
  )
  await capture('direct-raw')
  await toggle()
  await check(() => !document.querySelector('[data-approval-scroll]')?.innerText.includes('file_path'))
  const prev = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0],
      size = win.getContentSize()
    win.setContentSize(684, 562)
    return size
  })
  await tab.waitForTimeout(750)
  const narrow = await inspect()
  console.log('Ordinary narrow approval', narrow)
  await capture('direct-write-small')
  await product(() =>
    [...document.querySelectorAll('[data-approval-key] button')]
      .find(b => b.innerText.trim() === '拒绝')
      .click()
  )
  await check(() => !document.querySelector('[data-approval-key]'))
  await app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
    prev
  )
  await check(
    () =>
      document.body.innerText.includes('Review stopped') ||
      !!document.querySelector('button[aria-label="发送消息"]')
  )
  assert.ok(!(await readdir(folder)).includes('proposal.md'))
  assert.ok(graphSteps.some(m => m.csv))
  await writeFile(
    join(output, 'direct-approval.json'),
    JSON.stringify(
      { read, proposed, narrow, originalArguments: true, rejectedWritePrevented: true },
      null,
      2
    ) + '\n'
  )
  for (const state of [read, proposed, narrow])
    assert.ok(state.visible && state.region && state.choices && state.unique && state.promptShown)
  assert.ok(read.previous && read.title.includes('counts.csv'))
  console.log('Ordinary native allow and deny passed')
}
