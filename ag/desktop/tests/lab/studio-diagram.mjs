// Exercise the real DSH scheduler, permission service, native subagents and file tools.
// Only the remote completion endpoint and the operating-system confirmation are fixtures.
import assert from 'node:assert/strict'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function replyDiagram(req, res, events) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const { messages, model, tools = [] } = JSON.parse(Buffer.concat(chunks).toString())
  const text = JSON.stringify(messages)
  const names = tools.map(t => t.function.name)
  const recent = messages.findLast(m => m.role === 'user')
  const tail = JSON.stringify(recent ?? {})
  const child = text
    .match(/NestedAudit-(\w+)-43/g)
    ?.at(-1)
    ?.slice(12, -3)
  // Only a case marker identifies a parent step. AG's visual context in the
  // system prompt names Mermaid types such as stateDiagram-v2.
  const cases = text.match(
    /Diagram-(inherit|resume|outside|cancel|locked|ask|auto|read|overflow|follow|explicit|twins|batchwrite|dualwrite|fork|isolated|stop|denychild)/g
  )
  const nested = !!child && (!cases || tail.includes('NestedAudit-' + child + '-43'))
  const task = nested ? child : cases?.at(-1)?.slice(8)
  const writes = task === 'batchwrite' || task === 'dualwrite'
  const paired = task === 'twins' || writes
  const first = model === 'gpt-contract'
  const reviewed = !names.length && text.includes('authorization reviewer')
  const title = !names.length && !reviewed
  const toolMessages = messages.slice(messages.lastIndexOf(recent) + 1).filter(m => m.role === 'tool')
  const tool = JSON.stringify(toolMessages)
  const prior = events.filter(
    e => e.task === task && e.model === model && e.nested === nested && !e.reviewed && !e.title
  )
  const sent = prior.length
  const available = names.includes('subagent')
  const observed = tool.includes('orchid,17')
  const blocked = tool.includes('disabled tools')
  const returned = text.includes('ChildEvidence43-' + task)
  const outside = tool.includes('does not authorize')
  const outOfStep = tool.includes('outside this diagram step')
  const rechecked = text.includes('RecheckedEvidence43')
  const canMessage = names.includes('send_message')
  const event = {
    task,
    model,
    first,
    nested,
    title,
    reviewed,
    sent,
    available,
    observed,
    blocked,
    returned,
    outside,
    outOfStep,
    rechecked,
    canMessage,
    tools: names.length
  }
  events.push(event)
  console.log('Diagram request', JSON.stringify(event))
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-fixture-' + events.length,
      created: 2000,
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta, finish_reason }]
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  let call, parallel
  let answer = 'Diagram fixture'
  if (reviewed) answer = '{"risk":"low","decision":"allow"}'
  else if (title) answer = 'Diagram review'
  else if (nested) {
    if (paired) {
      event.overlap = events.some(e => e.inflight && e.task === task && e.nested && e.model !== model)
      event.inflight = true
    }
    await new Promise(resolve =>
      setTimeout(resolve, task === 'stop' ? 2300 : paired ? (first ? 830 : 1380) : 240)
    )
    if (paired) event.inflight = false
    if (task === 'stop' && res.destroyed) {
      event.disconnected = true
      return
    }
    if (task === 'stop') call = ['write', { file_path: 'late.txt', content: 'This write must not run.' }]
    else if (writes && !sent) {
      const side = first ? 'left' : 'right'
      call = ['write', { file_path: task + '-' + side + '.txt', content: 'Result ' + side + ' 43\n' }]
    } else if (paired) answer = first ? 'LeftVerified43' : 'RightVerified43'
    else if (task === 'resume' && sent) answer = 'RecheckedEvidence43'
    else if (task === 'denychild' && !sent)
      call = ['write', { file_path: 'declined-nested.txt', content: 'Do not write this.' }]
    else if (['explicit', 'fork'].includes(task) && !sent) call = ['read', { file_path: 'counts.csv' }]
    else
      answer =
        observed || !['explicit', 'fork'].includes(task) ? 'ChildEvidence43-' + task : 'UnexpectedResult'
  } else if (first) {
    if (task === 'denychild' || writes) answer = 'IndependentBaseline'
    else if (task === 'overflow' || (task === 'follow' && sent < 6) || (!sent && task !== 'follow'))
      call = ['read', { file_path: 'counts.csv' }]
    else answer = observed ? 'VerifiedCounts43' : blocked ? 'RestrictedStep' : 'Summary'
  } else if (paired) {
    if (!sent) {
      const peer = (model, label) => [
        'subagent',
        {
          provider: 'ag-1',
          model,
          description: '独立核验 ' + label,
          name: task + '-' + label,
          prompt: 'NestedAudit-' + task + '-43. Independently verify the sum in ' + label + '.'
        }
      ]
      call = peer('gpt-contract', 'left')
      parallel = peer('claude-contract', 'right')
    } else
      answer =
        text.includes('LeftVerified43') && text.includes('RightVerified43')
          ? 'DeliveredChild43-' + task
          : 'Awaiting both branches'
  } else if (task === 'outside') {
    if (!sent) call = ['send_message', { agent: 'diagram-resume', message: 'Please recheck.' }]
    else answer = outOfStep ? 'Previous step stayed closed' : 'Missing isolation'
  } else if (task === 'resume' && returned) {
    if (rechecked) answer = 'DeliveredChild43-resume'
    else if (!prior.some(r => r.returned))
      call = [
        'send_message',
        { agent: 'diagram-resume', message: 'NestedAudit-resume-43. Please recheck the sum.' }
      ]
    else answer = 'Awaiting second result'
  } else if (['inherit', 'resume', 'explicit', 'fork', 'isolated', 'stop', 'denychild'].includes(task)) {
    if (!sent)
      call = [
        'subagent',
        {
          description: '复核表格总数',
          name: 'diagram-' + task,
          ...(task === 'explicit' ? { provider: 'ag-1', model: 'gpt-contract' } : {}),
          prompt: 'NestedAudit-' + task + '-43. Validate 17 plus 26 and report.'
        }
      ]
    else
      answer = outside ? 'Rejected by group policy' : returned ? 'DeliveredChild43-' + task : 'Awaiting audit'
  } else {
    if (task === 'locked' && !sent) call = ['read', { file_path: 'counts.csv' }]
    else answer = 'DiagramDone-' + task
  }
  if (call) {
    res.write(
      frame({
        tool_calls: [
          ...[call, parallel].filter(Boolean).map(([name, args], index) => ({
            index,
            id: 'call_' + events.length + '_' + index,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) }
          }))
        ]
      })
    )
    res.write(frame({}, 'tool_calls'))
  } else {
    res.write(frame({ content: answer }))
    res.write(frame({}, 'stop'))
  }
  res.end('data: [DONE]\n\n')
}

export async function diagram({ app, tab, product, capture, output, graphSteps, folder }) {
  const report = { platform: process.platform, cases: [], menus: [] }
  const check = async (fn, timeout = 12000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await product(fn)) return
      await tab.waitForTimeout(120)
    }
    console.log(
      'Diagram timeout',
      await product(() => [window.diagramRun, document.body.innerText.slice(-470)])
    )
    throw Error('Timed out ' + String(fn).slice(0, 105))
  }
  const size = async (width, height) => {
    const before = await app.evaluate(
      ({ BrowserWindow }, size) => {
        const w = BrowserWindow.getAllWindows()[0]
        const before = w.getContentSize()
        w.setContentSize(...size)
        return before
      },
      [width, height]
    )
    await tab.waitForTimeout(360)
    return before
  }
  const photo = async name => {
    await tab.waitForTimeout(290)
    await capture('diagram-' + name)
  }
  await product(() => {
    window.stopDiagram = window.__AG_PRODUCT__.onRun(e => {
      window.diagramRun = e
    })
    window.canvas = () => document.querySelector('.ag-island')?.shadowRoot
    window.picker = () => window.canvas()?.querySelector('.access-menu:popover-open')
  })
  const open = async first => {
    await check(() => !!document.querySelector('[aria-label="指挥画布"]:enabled'))
    await product(() => document.querySelector('[aria-label="指挥画布"]').click())
    await check(() => !!window.canvas()?.querySelector('.command-editor[open]'))
    if (first)
      await product(() =>
        [...window.canvas().querySelectorAll('.templates button')]
          .find(b => b.innerText.trim() === '起草与复核')
          .click()
      )
    await check(() => !!window.canvas()?.querySelector('.graph-access'))
    await product(() => window.canvas().querySelector('.graph-access').click())
    await check(() => !!window.picker())
  }
  const layout = async name => {
    const data = await product(() => {
      const menu = window.picker()
      const bounds = menu.getBoundingClientRect()
      const buttons = [...menu.querySelectorAll('[data-permission]')]
      return {
        width: innerWidth,
        height: innerHeight,
        count: buttons.length,
        available: buttons.filter(e => !e.disabled).length,
        current: buttons.find(e => e.getAttribute('aria-pressed') === 'true')?.dataset.permission,
        fits:
          bounds.right <= innerWidth &&
          bounds.bottom <= innerHeight &&
          bounds.x >= 0 &&
          bounds.y >= 0 &&
          menu.scrollWidth <= menu.clientWidth + 1,
        noScroll: menu.scrollHeight <= menu.clientHeight + 1,
        uniform: buttons.every(
          b => b.getBoundingClientRect().height >= 40 && b.scrollWidth <= b.clientWidth + 1
        ),
        selection: menu.querySelector('.selection-guard')?.innerText,
        session: buttons[0].innerText.split('\n').at(-1)
      }
    })
    report.menus.push(data)
    console.log('Permission controls', data)
    await photo(name)
    assert.ok(data.available === 6 && data.uniform && data.fits && data.noScroll)
  }
  const pick = async mode => {
    await app.evaluate(async ({ BrowserWindow }, mode) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      return wc.executeJavaScript(
        "window.picker().querySelector('[data-permission=" + mode + "]:enabled')?.click()"
      )
    }, mode)
    await check(() => !window.picker())
    await product(() => window.canvas().querySelector('footer .primary:enabled').click())
    await check(
      () => !window.canvas() && document.querySelector('[data-composer-input]')?.innerText.includes('/ag')
    )
  }
  const submit = async (task, decline = false) => {
    const start = graphSteps.length
    const pre = await app.evaluate(({ app }, deny) => {
      app.declineNext = deny
      return app.testApprovals.length
    }, decline)
    await product(() => {
      window.diagramRun = null
      document.querySelector('[contenteditable="true"][role="textbox"]').focus()
    })
    await app.evaluate(
      async ({ BrowserWindow }, text) =>
        BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(text),
      'Diagram-' +
        task +
        ' · 核对 counts.csv，总计应为 43。' +
        (['dualwrite', 'batchwrite'].includes(task) ? '左右两组分别提交核对记录。' : '')
    )
    await check(() => !!document.querySelector('button[aria-label="发送消息"]:enabled'))
    await product(() => document.querySelector('button[aria-label="发送消息"]:enabled').click())
    if (task === 'twins') {
      await check(() => window.diagramRun?.rows.at(-1)?.delegates === 2)
      await photo('overlap')
    }
    if (task === 'stop') {
      const startAt = Date.now()
      while (!graphSteps.some(e => e.task === 'stop' && e.nested) && Date.now() - startAt < 14000)
        await tab.waitForTimeout(80)
      const actual = graphSteps.filter(e => e.task === 'stop' && e.nested)
      assert.equal(actual.length, 1)
      await check(() => !!document.querySelector('[aria-label="停止指挥任务"]'))
      await photo('stopping')
      await product(() => document.querySelector('[aria-label="停止指挥任务"]').click())
      await check(() => !!window.diagramRun?.done)
      const stopped = graphSteps.length
      await tab.waitForTimeout(2560)
      assert.equal(graphSteps.length, stopped)
      await assert.rejects(readFile(join(folder, 'late.txt')), { code: 'ENOENT' })
      report.cancelledChild = { observedBeforeStop: true, requestsAfterStop: 0, fileWritten: false }
    }
    await check(() => !!window.diagramRun?.done || !!document.querySelector('.ag-decision'), 27000)
    if (task === 'dualwrite') {
      const reviewed = []
      const deadline = Date.now() + 32000
      while (Date.now() < deadline) {
        const question = await product(() => ({
          done: !!window.diagramRun?.done,
          text: document.querySelector('.ag-decision .ag-prompt-context')
            ? document.querySelector('.ag-decision').innerText
            : ''
        }))
        if (question.done) break
        const side = question.text.match(/dualwrite-(left|right)/)?.[1]
        const writing = question.text.includes('.txt')
        const operation = (writing ? 'write-' : 'delegate-') + side
        if (!side || reviewed.includes(operation)) {
          await tab.waitForTimeout(120)
          continue
        }
        assert.match(question.text, /Diagram-dualwrite/)
        assert.ok(question.text.includes('核对与定稿'))
        assert.ok(question.text.includes(side === 'left' ? 'gpt-contract' : 'claude-contract'))
        assert.ok(
          writing ? question.text.includes('Result ' + side + ' 43') : question.text.includes('委派子智能体')
        )
        const decline = writing && side === 'right'
        if (writing) await photo('concurrent-' + side)
        const current = await product(() => document.querySelector('.ag-decision')?.innerText)
        assert.equal(current, question.text)
        const submitDecision = decline
          ? () =>
              [...document.querySelectorAll('.ag-decision button')]
                .find(b => b.innerText.trim() === '拒绝')
                .click()
          : () =>
              [...document.querySelectorAll('.ag-decision button')]
                .find(b => b.innerText.trim() === '允许一次')
                .click()
        await product(submitDecision)
        reviewed.push(operation)
        await tab.waitForTimeout(150)
      }
      console.log('Independent decisions', reviewed)
      assert.deepEqual([...reviewed].sort(), ['delegate-left', 'delegate-right', 'write-left', 'write-right'])
      await check(() => !!window.diagramRun?.done)
      report.concurrentApprovals = reviewed
    } else if (task === 'denychild') {
      const reviewed = []
      for (let index = 0; index < 2; index++) {
        await check(
          () => !!document.querySelector('.ag-decision .ag-prompt-context') || window.diagramRun?.done
        )
        const question = await product(() => document.querySelector('.ag-decision')?.innerText ?? '')
        console.log('Nested review', index, JSON.stringify(question.slice(0, 280)))
        assert.match(question, /Diagram-denychild/)
        const write = question.includes('declined-nested.txt')
        if (write) {
          assert.ok(question.includes('gpt-contract'))
          assert.ok(question.includes('核对与定稿'))
          await photo('child-deny')
          await product(() =>
            [...document.querySelectorAll('.ag-decision button')]
              .find(b => b.innerText.trim() === '拒绝')
              .click()
          )
          reviewed.push('denied-write')
          break
        }
        assert.equal(index, 0)
        assert.ok(question.includes('复核表格总数') && question.includes('claude-contract'))
        assert.ok(
          question.includes('委派子智能体') &&
            question.includes('gpt-contract') &&
            !question.includes('"prompt"')
        )
        await photo('child-approve')
        await product(() => document.querySelector('.ag-request-format [aria-label="查看原始参数"]').click())
        await check(() => document.querySelector('.ag-decision')?.innerText.includes('"prompt"'))
        await photo('child-raw')
        await product(() => document.querySelector('.ag-request-format [aria-label="查看原始参数"]').click())
        await product(() =>
          [...document.querySelectorAll('.ag-decision button')]
            .find(b => b.innerText.trim() === '允许一次')
            .click()
        )
        reviewed.push('allowed-delegation')
        await check(() => !document.querySelector('.ag-decision')?.innerText.includes('复核表格总数'))
      }
      assert.deepEqual(reviewed, ['allowed-delegation', 'denied-write'])
      await check(() => !!window.diagramRun?.done)
      await assert.rejects(readFile(join(folder, 'declined-nested.txt')), { code: 'ENOENT' })
      report.nestedDecision = { reviewed, fileWritten: false }
    } else if (await product(() => !!document.querySelector('.ag-decision'))) {
      await photo('ask')
      assert.equal(task, 'ask')
      await product(() =>
        [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '允许一次').click()
      )
      await check(() => !!window.diagramRun?.done)
    }
    await tab.waitForTimeout(320)
    const result = await product(async () => {
      const api = window.__AG_PRODUCT__,
        { session, done, error, rows } = window.diagramRun
      const settings = (await api.session(session, true)).result
      const current = (await api.trace(session, true)).result
      const trace = current?.summary.command === window.diagramRun.command ? current : undefined
      return {
        done,
        error,
        rows,
        summaryMatches: !!trace && JSON.stringify(trace.summary.rows) === JSON.stringify(rows),
        policy: settings.policy,
        access: settings.graph.access,
        cap: settings.graph.stepLimit,
        locked: settings.graph.nodes.map(n => !!n.inputOnly),
        returned: document.body.innerText.match(/DeliveredChild43-\w+/g)?.at(-1),
        trace: trace?.flow?.stages?.map(s => [s.steps, s.delegates ?? null]),
        audits: trace?.flow?.stages?.map(s => s.audit ?? null)
      }
    })
    result.returned = result.returned === 'DeliveredChild43-' + task
    const dialogs = await app.evaluate(({ app }, pre) => app.testApprovals.slice(pre), pre)
    console.log('Diagram case', task, JSON.stringify(result), dialogs.length)
    const requests = graphSteps.slice(start).filter(e => !e.title)
    report.cases.push({ task, ...result, dialogs: dialogs.length, requests })
    assert.equal(result.policy.preset, 'workspace-write')
    if (decline) {
      assert.ok(result.error && requests.length === 0 && !result.trace)
    } else if (task === 'stop') {
      assert.ok(result.error && result.rows.at(-1).delegates === 1)
    } else if (task === 'overflow') {
      assert.ok(result.error?.includes('上限'))
      assert.equal(requests.length, 4)
      assert.ok(requests.every(e => e.first))
    } else {
      assert.ok(!result.error, result.error)
      assert.ok(result.summaryMatches)
      assert.equal(
        requests.length,
        result.rows.reduce((n, r) => n + r.steps, 0)
      )
      assert.deepEqual(
        result.trace,
        result.rows.map(r => [r.steps, r.delegates ?? null])
      )
      assert.deepEqual(
        result.audits,
        result.rows.map(s => s.audit ?? null)
      )
    }
    assert.equal(dialogs.length, ['inherit', 'outside'].includes(task) ? 0 : 1)
    if (dialogs.length) {
      assert.match(dialogs[0], /本轮全图和子智能体/)
      if (['batchwrite', 'dualwrite'].includes(task)) assert.match(dialogs[0], /每步最多 16 次请求/)
      if (task === 'batchwrite') assert.match(dialogs[0], /工作区内修改/)
      else if (task === 'resume') assert.match(dialogs[0], /16 次模型请求/)
      else assert.match(dialogs[0], /仅此次执行/)
    }
    return { result, requests, dialogs }
  }
  const inspect = async (shot, message) => {
    await check(() => document.querySelector('.ag-progress button')?.innerText.includes('需核对'))
    await product(() => document.querySelector('[aria-label="查看执行图"]').click())
    await check(() => !!window.canvas()?.querySelector('[aria-label="查看需核对的步骤"]'))
    await product(() => window.canvas().querySelector('[aria-label="查看需核对的步骤"]').click())
    await check(() => !!window.canvas()?.querySelector('.audit-notes'))
    const details = await product(() => window.canvas().querySelector('.audit-notes').innerText)
    assert.ok(details.includes(message), details)
    await photo(shot)
    await product(() => window.canvas().querySelector('[aria-label="关闭执行图"]').click())
    await check(() => !window.canvas())
  }
  await open(true)
  await layout('menu')
  let teamReady = false
  const showTeam = async () => {
    await product(() => window.picker().querySelector('[aria-label="子智能体设置"]').click())
    await tab.waitForTimeout(400)
    console.log('Subagent plugin in diagram', await product(() => window.picker()?.innerText?.slice(-210)))
    if (!teamReady) await photo('team')
    teamReady = true
    await check(() => !!window.picker()?.querySelector('[data-limit=depth]'))
  }
  await showTeam()
  const firstLimits = await product(() =>
    [...window.picker().querySelectorAll('.team-fields input')].map(e => e.value)
  )
  assert.deepEqual(firstLimits, ['1', '8'])
  await product(() => {
    const input = window.picker().querySelector('[data-limit=depth]')
    input.value = '-2'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await check(() => !!window.picker()?.querySelector('[role=alert]'))
  assert.ok(await product(() => window.picker().querySelector('[aria-label="保存子智能体设置"]').disabled))
  await product(() => window.picker().querySelector('.access-tabs button').click())
  await check(() => !!window.picker()?.querySelector('[data-cap]'))
  const original = await size(772, 585)
  await layout('compact')
  await size(...original)
  await product(() => window.picker().hidePopover())
  await check(() => !window.picker())
  const keyboard = await product(async () => {
    const doc = window.canvas(),
      editor = doc.querySelector('.command-editor')
    const key = async (value, element = editor, extra = {}) => {
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...extra })
      )
      await Promise.resolve()
      return doc.querySelector('footer .status b').innerText
    }
    const edit = editor.querySelector('.step-inspector input:not([type=checkbox]), .step-inspector textarea')
    if (!edit) throw Error('Missing editable step')
    return [
      await key('Backspace', edit),
      await key('Backspace', editor, { repeat: true }),
      await key('Backspace'),
      await key('z', editor, navigator.platform.includes('Mac') ? { metaKey: true } : { ctrlKey: true })
    ]
  })
  assert.deepEqual(
    keyboard.map(row => parseInt(row, 10)),
    [2, 2, 1, 2]
  )
  report.keyboard = keyboard.map(row => parseInt(row, 10))
  await product(() =>
    window
      .canvas()
      .querySelector('.command-editor')
      .dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key: 'a',
          ctrlKey: !navigator.platform.includes('Mac'),
          metaKey: navigator.platform.includes('Mac')
        })
      )
  )
  await product(() => window.canvas().querySelector('.graph-access').click())
  await check(() => !!window.picker()?.querySelector('.selection-guard')?.innerText.includes('2'))
  await product(() => window.picker().querySelector('.selection-guard input').click())
  await check(() => window.picker().querySelector('.selection-guard input').checked)
  await photo('batch')
  await product(() => window.picker().querySelector('.selection-guard input').click())
  await check(() => !window.picker().querySelector('.selection-guard input').checked)
  report.batch = 2
  await pick('inherit')
  const run = await submit('inherit')
  assert.ok(
    run.requests.some(e => e.observed) &&
      run.requests.some(e => e.nested) &&
      run.requests.some(e => e.returned)
  )
  assert.ok(run.result.rows[1].delegates === 1 && run.result.returned)
  assert.equal(run.result.rows[1].audit?.completed, 1)
  await photo('delegated')
  await product(() => document.querySelector('[aria-label="查看执行图"]').click())
  await check(() => !!window.canvas()?.querySelector('#run-title'))
  await photo('execution')
  await product(() => window.canvas().querySelector('[aria-label="关闭执行图"]').click())
  await open()
  await product(() => window.picker().querySelector('[data-cap="8"]').click())
  await pick('inherit')
  const resumed = await submit('resume')
  assert.ok(resumed.requests.some(x => x.canMessage && x.rechecked && !x.nested))
  assert.equal(resumed.result.rows[1].delegates, 1)
  assert.equal(resumed.result.rows[1].audit?.resumed, 1)
  assert.equal(resumed.result.rows[1].audit?.completed, 2)
  assert.ok(resumed.result.returned)
  await product(() => document.querySelector('[aria-label="查看执行图"]').click())
  await check(() => !!window.canvas()?.querySelector('.agent-events')?.innerText.includes('续接'))
  await photo('resumed')
  await product(() => window.canvas().querySelector('[aria-label="关闭执行图"]').click())
  await open()
  await product(() => window.picker().querySelector('[data-cap="4"]').click())
  await pick('inherit')
  const outside = await submit('outside')
  assert.ok(!outside.requests.some(x => x.nested) && outside.requests.some(x => x.outOfStep))
  assert.equal(outside.result.rows[1].audit?.outsideStep, 1)
  await inspect('outside', '超出本步骤委派范围')
  await open(true)
  await pick('full')
  await submit('cancel', true)
  await check(
    () => !!document.querySelector('.ag-progress button[aria-label="未启动，未发出模型请求"]:disabled')
  )
  await photo('before-start')
  await open()
  await product(() => window.picker().querySelector('.selection-guard input').click())
  await photo('restricted')
  await pick('full')
  const lock = await submit('locked')
  assert.deepEqual(lock.result.locked, [true, false])
  assert.equal(lock.result.rows[0].audit?.restricted, 1)
  await inspect('audit-tools', '禁用工具')
  assert.ok(lock.requests.some(e => e.first && e.blocked) && !lock.requests.some(e => e.first && e.observed))
  assert.ok(lock.requests.some(e => !e.first && e.observed) && lock.dialogs[0].includes('完全访问'))
  await open()
  await product(() => window.picker().querySelector('.selection-guard input').click())
  await pick('ask')
  const ask = await submit('ask')
  assert.ok(ask.requests.some(e => e.observed))
  for (const mode of ['read', 'auto']) {
    await open()
    await pick(mode)
    const checked = await submit(mode)
    assert.ok(checked.requests.some(e => e.observed))
    if (mode === 'auto') assert.ok(checked.requests.some(e => e.reviewed))
  }
  await open()
  await pick('read')
  await submit('overflow')
  await open()
  await product(() => window.picker().querySelector('[data-cap="8"]').click())
  await layout('expanded')
  await pick('read')
  const follow = await submit('follow')
  assert.equal(follow.result.cap, 8)
  assert.equal(follow.result.rows[0].steps, 7)
  assert.ok(follow.dialogs[0].includes('16 次模型请求'))
  // Change the plugin from within the canvas, then independently read
  // the native form. A discarded, invalid draft must not persist.
  await open()
  await showTeam()
  assert.equal(await product(() => window.picker().querySelector('[data-limit=depth]').value), '1')
  await product(() => window.picker().querySelector('.team-options .border').click())
  await check(() => !!window.picker()?.querySelector('[aria-label="保存子智能体设置"]:enabled'))
  await product(() => window.picker().querySelector('[aria-label="保存子智能体设置"]').click())
  await check(() => window.picker()?.innerText.includes('已同步到子智能体插件'))
  await photo('team-saved')
  // Grant the exact two routes in this diagram through the official
  // configuration service. Restore the old setting, then exercise it for
  // real before a default route has been chosen in the DSH plugin.
  const showRoutes = async () => {
    await product(() => window.picker().querySelector('.access-tabs button:last-child').click())
    await tab.waitForTimeout(290)
    console.log('Diagram routes', await product(() => window.picker()?.innerText.slice(-420)))
    await check(() => window.picker()?.querySelectorAll('.choice-list label').length === 2)
  }
  await showRoutes()
  const beforeSize = await size(772, 585)
  await check(() => window.picker()?.querySelector('[data-model-grant]:enabled')?.innerText.includes('2'))
  await photo('authorize')
  const grantLayout = await product(() => {
    const p = window.picker()
    const bounds = p.getBoundingClientRect()
    return {
      width: innerWidth,
      height: innerHeight,
      noScroll: p.scrollHeight <= p.clientHeight + 1,
      visible:
        bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight,
      routes: [...p.querySelectorAll('.choice-list b')].map(b => b.innerText).sort(),
      default: p.querySelector('.model-default').innerText
    }
  })
  console.log('Grant controls', grantLayout)
  assert.ok(grantLayout.visible && grantLayout.noScroll)
  assert.deepEqual(grantLayout.routes, ['claude-contract', 'gpt-contract'])
  assert.match(grantLayout.default, /跟随/)
  await product(() => window.picker().querySelector('.choice-list input').click())
  await check(() => window.picker()?.querySelector('[data-model-grant]')?.innerText.includes('1'))
  await product(() => window.picker().querySelector('.choice-list input').click())
  const grantModels = async () => {
    await check(() => window.picker()?.querySelector('[data-model-grant]:enabled')?.innerText.includes('2'))
    await product(() => window.picker().querySelector('[data-model-grant]').click())
    await check(() => !!window.picker()?.querySelector('[data-model-revert]:enabled'))
    await check(() => window.picker()?.querySelector('[aria-label="本图允许同组委派"]')?.checked)
    assert.equal(await product(() => window.picker().querySelectorAll('.choice-list .granted').length), 2)
  }
  await grantModels()
  await photo('authorized')
  await product(() => window.picker().querySelector('[data-model-revert]').click())
  await check(() => window.picker()?.innerText.includes('已还原插件'))
  assert.equal(
    await product(() => window.picker().querySelector('[aria-label="本图允许同组委派"]').checked),
    false
  )
  await photo('restored')
  assert.ok(
    await product(() => window.picker().querySelector('.choice-heading').innerText.includes('未开启'))
  )
  await grantModels()
  report.modelGrant = { ...grantLayout, undone: true }
  await size(...beforeSize)
  await product(() => window.picker().querySelector('.access-tabs button').click())
  await pick('read')
  const explicit = await submit('explicit')
  assert.deepEqual(explicit.result.rows[1].delegateModels, ['gpt-contract'])
  assert.ok(
    explicit.result.returned &&
      explicit.requests.some(e => e.nested && e.model === 'gpt-contract' && e.observed)
  )
  for (const task of ['batchwrite', 'dualwrite']) {
    await open()
    await product(() => window.picker().querySelector('[data-cap="16"]').click())
    await pick(task === 'batchwrite' ? 'workspace' : 'ask')
    const { result, requests } = await submit(task)
    assert.ok(result.returned)
    assert.deepEqual([...result.rows[1].delegateModels].sort(), ['claude-contract', 'gpt-contract'])
    assert.equal(result.rows[1].audit?.completed, 2)
    assert.equal(result.rows[1].audit?.declined ?? 0, task === 'dualwrite' ? 1 : 0)
    assert.equal(requests.filter(e => e.nested).length, 4)
    if (task === 'batchwrite') assert.ok(requests.some(e => e.overlap))
    const saved = []
    for (const side of ['left', 'right']) {
      const artifact = join(folder, task + '-' + side + '.txt')
      if (task === 'dualwrite' && side === 'right')
        await assert.rejects(readFile(artifact), { code: 'ENOENT' })
      else {
        assert.equal((await readFile(artifact, 'utf8')).replace(/\r\n/g, '\n'), 'Result ' + side + ' 43\n')
        saved.push(side)
      }
    }
    report[task] = { saved, deniedAbsent: task === 'dualwrite' }
    if (task === 'dualwrite') await inspect('concurrent-audit', '拒绝审批')
  }
  await open()
  await product(() => window.picker().querySelector('[data-cap="8"]').click())
  await pick('read')
  const twins = await submit('twins')
  assert.deepEqual([...twins.result.rows[1].delegateModels].sort(), ['claude-contract', 'gpt-contract'])
  assert.equal(twins.result.rows[1].delegates, 2)
  assert.equal(twins.result.rows[1].audit?.completed, 2)
  assert.ok(
    twins.result.returned &&
      twins.requests.some(e => e.overlap) &&
      twins.requests.filter(e => e.nested).length === 2
  )
  await product(() => document.querySelector('[aria-label="查看执行图"]').click())
  await check(() => window.canvas()?.querySelector('.agent-events')?.innerText.includes('2'))
  await photo('parallel-children')
  await product(() => window.canvas().querySelector('[aria-label="关闭执行图"]').click())
  await open()
  await showRoutes()
  assert.equal(await product(() => window.picker().querySelectorAll('.choice-list .granted').length), 2)
  assert.equal(await product(() => !!window.picker().querySelector('[data-model-revert]')), false)
  await product(() => window.picker().hidePopover())
  await check(() => !window.picker())
  await product(() => window.canvas().querySelector('footer .border').click())
  await check(() => !window.canvas())
  // Configure parallelism through the existing DSH interface.
  await product(() =>
    [...document.querySelectorAll('button,[role=tab]')]
      .find(b => b.innerText.trim() === '插件' || b.ariaLabel === '插件')
      .click()
  )
  await check(() => !!document.querySelector('[aria-label="查看 子智能体"]'))
  await product(() => document.querySelector('[aria-label="查看 子智能体"]').click())
  // The same settings form also exposes the model permissions as checkboxes.
  await check(
    () => document.querySelectorAll('[data-plugin-item-detail] input:not([type=checkbox])').length === 2
  )
  const limits = await product(() =>
    [...document.querySelectorAll('[data-plugin-item-detail] input:not([type=checkbox])')].map(e => e.value)
  )
  assert.deepEqual(limits, ['2', '8'])
  report.limits = { before: firstLimits, fromCanvas: limits }
  await product(() => {
    const input = document.querySelectorAll('[data-plugin-item-detail] input:not([type=checkbox])')[1]
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '6')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.blur()
  })
  await check(() =>
    [...document.querySelectorAll('[data-plugin-item-detail] button:enabled')].some(
      b => b.innerText.trim() === '保存'
    )
  )
  await product(() =>
    [...document.querySelectorAll('[data-plugin-item-detail] button:enabled')]
      .find(b => b.innerText.trim() === '保存')
      .click()
  )
  await check(
    () =>
      !![...document.querySelectorAll('[data-plugin-item-detail] button:disabled')].some(
        b => b.innerText.trim() === '保存'
      ) && !!document.querySelector('[data-plugin-item-detail] input:enabled')
  )
  await check(() =>
    [...document.querySelectorAll('[data-plugin-item-detail] button:enabled')].some(b =>
      b.innerText.includes('与父')
    )
  )
  await photo('limits')
  await product(() =>
    [...document.querySelectorAll('[data-plugin-item-detail] button')]
      .find(b => b.innerText.includes('与父'))
      .click()
  )
  await tab.waitForTimeout(380)
  console.log(
    'Model choices',
    await product(() =>
      [...document.querySelectorAll('[role=option],[role=menuitem],span[title]')]
        .map(e => [e.getAttribute('role'), e.title, e.innerText?.slice(0, 26)])
        .slice(-11)
    )
  )
  await check(() => !!document.querySelector('[title="gpt-contract"]'))
  await product(() => document.querySelector('[title="gpt-contract"]').click())
  await check(() =>
    [...document.querySelectorAll('[data-plugin-item-detail] button:enabled')].some(
      b => b.innerText.trim() === '保存'
    )
  )
  await product(() =>
    [...document.querySelectorAll('[data-plugin-item-detail] button:enabled')]
      .find(b => b.innerText.trim() === '保存')
      .click()
  )
  await check(
    () =>
      !![...document.querySelectorAll('[data-plugin-item-detail] button:disabled')].some(
        b => b.innerText.trim() === '保存'
      ) && !!document.querySelector('[data-plugin-item-detail] input:enabled')
  )
  await check(() =>
    [...document.querySelectorAll('[data-plugin-item-detail] button:enabled')].some(b =>
      b.innerText.includes('gpt-contract')
    )
  )
  await photo('models')
  await product(() =>
    [...document.querySelectorAll('button')]
      .find(b => b.innerText.trim() === '新建会话' || b.ariaLabel === '新建会话')
      .click()
  )
  await open(true)
  await product(() => window.picker().querySelector('[data-cap="8"]').click())
  await showTeam()
  const after = await product(() =>
    [...window.picker().querySelectorAll('.team-fields input')].map(e => e.value)
  )
  assert.deepEqual(after, ['2', '6'])
  await product(() => window.picker().querySelector('[aria-label="允许图内同组模型"]').click())
  await photo('team-group')
  await product(() => window.picker().querySelector('.access-tabs button').click())
  await pick('read')
  const fork = await submit('fork')
  assert.equal(fork.result.policy.depth, 2)
  assert.equal(fork.result.policy.capacity, 6)
  report.limits.fromPlugin = after
  assert.deepEqual(fork.result.rows[1].delegateModels, ['gpt-contract'])
  assert.ok(
    fork.result.rows[1].delegates === 1 &&
      fork.requests.some(e => e.nested && e.observed) &&
      fork.requests.some(e => !e.nested && e.returned)
  )
  await photo('fork')
  assert.ok(fork.result.returned)
  await open()
  await pick('ask')
  const deny = await submit('denychild')
  assert.deepEqual(deny.result.rows.at(-1).delegateModels, ['gpt-contract'])
  assert.equal(deny.result.rows.at(-1).audit?.declined, 1)
  await inspect('audit-decision', '拒绝审批')
  await open()
  await showTeam()
  await product(() => window.picker().querySelector('[aria-label="允许图内同组模型"]').click())
  await product(() => window.picker().querySelector('.access-tabs button').click())
  await pick('read')
  const blocked = await submit('isolated')
  assert.ok(!blocked.requests.some(e => e.nested) && blocked.requests.some(e => e.outside))
  assert.ok(!blocked.result.rows[1].delegates)
  assert.equal(blocked.result.rows[1].audit?.routeDenied, 1)
  await inspect('audit-model', '超出图纸模型范围')
  await product(async () => await window.__AG_PRODUCT__.theme('dark'))
  await check(() => document.body.hasAttribute('data-ds-dark-theme'))
  await open()
  await layout('dark')
  await showTeam()
  await product(() => window.picker().querySelector('[aria-label="允许图内同组模型"]').click())
  await photo('team-dark')
  await showRoutes()
  await check(() => window.picker()?.querySelector('.model-default')?.innerText.includes('gpt-contract'))
  await photo('authorized-dark')
  await product(() => window.picker().querySelector('.access-tabs button').click())
  await pick('full')
  await submit('stop')
  await photo('stopped')
  await product(async () => await window.__AG_PRODUCT__.theme('light'))
  assert.equal(await readFile(join(folder, 'counts.csv'), 'utf8'), 'label,count\norchid,17\niris,26\n')
  await product(() => window.stopDiagram())
  await writeFile(join(output, 'diagram.json'), JSON.stringify(report, null, 2) + '\n')
}
