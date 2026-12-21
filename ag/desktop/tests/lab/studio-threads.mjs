// The real Renderer, DSH runtime, native Session data and coordinator talk to
// this deterministic transport. Never connect this fixture to customer data.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function respondThreads(req, res, events) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  const { model, messages, tools = [] } = body
  const text = JSON.stringify(messages)
  const leaf = JSON.stringify(
    messages.filter(m => m.role === 'user' && JSON.stringify(m).includes('Thread-')).at(-1) ?? {}
  )
  const child =
    (text.includes('Thread-child-43') && !text.includes('Thread-graph')) || leaf.includes('Thread-child-43')
  const stage = text.includes('用户为本步骤指定的分工') || text.includes('Your assignment for this step')
  const prior = text.includes('ThreadOneResult')
  const tool = messages.some(m => m.role === 'tool')
  if (tool)
    console.log(
      'Thread result',
      /Error:/.test(JSON.stringify(messages.filter(m => m.role === 'tool').at(-1)?.content))
        ? 'failed'
        : 'accepted'
    )
  const next = text
    .match(
      /Thread-(?:first|handoff|reply|follow|graph|child-43|import|again|continue|adjusted|reopened|nested|detached)/g
    )
    ?.at(-1)
  const title = tools.length === 0 && !stage
  const record = {
    model,
    hasGraph: text.includes('ThreadGraphResult'),
    hasChild: text.includes('ThreadChildResult'),
    imported: text.includes('ImportedAnswer43'),
    private: /HiddenReasoning|NeverReplay|simulatedOnly/.test(text),
    effort: body.reasoning_effort,
    tools: tools.length,
    stage,
    prior,
    task: next,
    child,
    title,
    tool,
    max: body.max_tokens ?? body.max_completion_tokens
  }
  events.push(record)
  console.log('Thread transport', JSON.stringify(record))
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-session-' + events.length,
      created: 2345,
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason
        ? { usage: { prompt_tokens: 12840, completion_tokens: 76, total_tokens: 12916 } }
        : {})
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  let content = title
    ? 'Studio notes'
    : child && next === 'Thread-child-43'
      ? 'ThreadChildResult'
      : next === 'Thread-first'
        ? 'ThreadOneResult'
        : next === 'Thread-handoff'
          ? 'ThreadHandoffResult'
          : next === 'Thread-reply'
            ? 'ThreadReplyResult'
            : next === 'Thread-follow'
              ? 'ThreadFollowResult'
              : next === 'Thread-continue'
                ? 'ThreadContinueResult'
                : next === 'Thread-adjusted'
                  ? 'ThreadAdjustedResult'
                  : next === 'Thread-reopened'
                    ? 'ThreadReopenedResult'
                    : next === 'Thread-nested'
                      ? 'ThreadNestedResult'
                      : next === 'Thread-detached'
                        ? 'ThreadDetachedResult'
                        : stage
                          ? 'ThreadGraphResult'
                          : 'ThreadSessionResult'
  if (
    next === 'Thread-graph' &&
    !tool &&
    !title &&
    !child &&
    tools.some(t => t.function.name === 'subagent') &&
    !text.includes('ThreadChildResult') &&
    model === 'gpt-contract'
  ) {
    const args = {
      provider: 'ag-1',
      model: 'claude-contract',
      name: 'thread-child',
      description: 'Independent check',
      prompt: 'Thread-child-43. Check the two values.'
    }
    res.write(
      frame({
        tool_calls: [
          {
            index: 0,
            id: 'call-thread-' + events.length,
            type: 'function',
            function: { name: 'subagent', arguments: JSON.stringify(args) }
          }
        ]
      })
    )
    res.write(frame({}, 'tool_calls'))
  } else {
    res.write(frame({ content }))
    res.write(frame({}, 'stop'))
  }
  res.end('data: [DONE]\n\n')
}
function controls({ app, tab, capture, product }) {
  const check = async (f, tries = 100) => {
    for (let i = 0; i < tries; i++) {
      if (await product(f)) return
      await tab.waitForTimeout(120)
    }
    await capture('threads-failure')
    console.log(
      'Condition not reached',
      String(f).slice(0, 130),
      await product(() => document.body.innerText.slice(-680))
    )
    throw Error('Condition not reached')
  }
  const snap = async name => {
    await tab.waitForTimeout(260)
    await capture('threads-' + name)
  }
  const post = async value => {
    await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
    await app.evaluate(
      async ({ BrowserWindow }, v) =>
        BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(v),
      value
    )
    await check(
      () =>
        !!document.querySelector(
          'button[aria-label="' + window.railLabel('发送消息', 'Send message') + '"]:enabled'
        )
    )
    await product(() =>
      document
        .querySelector('button[aria-label="' + window.railLabel('发送消息', 'Send message') + '"]:enabled')
        .click()
    )
  }
  return { check, snap, post }
}
export async function exercise(args) {
  const { app, tab, product, graphSteps } = args
  const { check, snap, post } = controls(args)
  await check(
    () => !!document.querySelector('.ag-context .ag-pressure') && !!document.querySelector('.ag-shelf')
  )
  const active = await product(() => {
    const en = document.documentElement.lang.startsWith('en')
    window.railLabel = (zh, english) => (en ? english : zh)
    return en
  })
  assert.equal(active, !!args.english)
  await snap('ready')
  await product(() => document.querySelector('.ag-effort').click())
  await check(() => document.querySelectorAll('.ag-tuning select option').length === 8)
  assert.deepEqual(
    await product(() => Array.from(document.querySelector('.ag-tuning select').options, o => o.value)),
    ['', 'low', 'high', 'max']
  )
  await product(() => {
    function change(el, val) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, val)
      el.dispatchEvent(new Event(el.matches('select') ? 'change' : 'input', { bubbles: true }))
    }
    window.threadEdit = change
    change(document.querySelector('.ag-tuning select'), 'high')
    change(document.querySelectorAll('.ag-tuning select')[1], 'low')
    change(document.querySelector('.ag-tuning select[aria-label="上下文上限"]'), '64000')
  })
  await check(() => document.querySelector('.ag-tuning output').textContent.includes('44,800'))
  await snap('tuning')
  await product(() => document.querySelector('.ag-tuning .ag-apply').click())
  await check(
    () =>
      !document.querySelector('.ag-tuning') &&
      document.querySelector('.ag-pressure')?.innerText.includes('64K')
  )
  await post('Thread-first. What is 19 + 24?')
  await check(() => document.body.innerText.includes('ThreadOneResult'))
  await check(() => document.querySelector('.ag-pressure')?.innerText.includes('20%'))
  await product(() => document.querySelector('.ag-pressure').click())
  await check(() => document.querySelector('.ag-tuning')?.innerText.includes('12,840'))
  await snap('breakdown')
  await product(() => document.querySelector('.ag-tuning header button').click())
  await snap('usage')
  assert.ok(graphSteps.some(s => s.effort === 'high' && s.task === 'Thread-first' && s.max === 8192))
  console.log('effort and context verified')
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(() => !!document.querySelector('.ag-library[open] .ag-thread[aria-current]'))
  await snap('first')
  await product(() => document.querySelector('.ag-thread[aria-current] .ag-thread-actions button').click())
  await check(() => !!document.querySelector('.ag-pins button'))
  await product(() =>
    document.querySelector('.ag-thread[aria-current] .ag-thread-actions button:nth-child(2)').click()
  )
  await check(() => !!document.querySelector('.ag-fork'))
  await snap('fork')
  await product(() => document.querySelector('.ag-library .ag-apply').click())
  await check(
    () =>
      !document.querySelector('.ag-library') &&
      !!document.querySelector('.ag-context') &&
      !!document.querySelector('.ag-pins button:not([aria-current])')
  )
  await check(() => document.body.innerText.includes('ThreadOneResult'))
  await snap('forked')
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(
    () =>
      !!document.querySelector(
        '.ag-thread:not([aria-current]) .ag-thread-actions button:nth-child(3):enabled'
      )
  )
  await product(() =>
    document.querySelector('.ag-thread:not([aria-current]) .ag-thread-actions button:nth-child(3)').click()
  )
  await check(() => !!document.querySelector('.ag-transfer textarea'))
  await product(() =>
    window.threadEdit(
      document.querySelector('.ag-transfer textarea'),
      'Thread-handoff. Please review my work.'
    )
  )
  await check(() => !!document.querySelector('.ag-transfer .ag-apply:enabled'))
  await snap('transfer')
  await product(() => document.querySelector('.ag-transfer .ag-apply').click())
  await check(() => document.body.innerText.includes('ThreadHandoffResult'))
  await check(() => !!document.querySelector('.ag-pins button[aria-current]'))
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(() => !!document.querySelector('.ag-reply'))
  await product(() => document.querySelector('.ag-reply').click())
  await check(() => !!document.querySelector('.ag-transfer .ag-add-quote'))
  await product(() => {
    window.threadEdit(document.querySelector('.ag-transfer textarea'), 'Thread-reply. Explain this review.')
    document.querySelector('.ag-add-quote').click()
  })
  await check(() => !!document.querySelector('.ag-transfer .ag-apply:enabled'))
  assert.equal(
    await product(() => document.querySelectorAll('.ag-transfer textarea')[1].value),
    'ThreadHandoffResult'
  )
  await snap('reply')
  await product(() => document.querySelector('.ag-transfer .ag-apply').click())
  await check(() => document.body.innerText.includes('ThreadReplyResult'))
  console.log('fork, handoff and reply reached the target')
  await snap('delivered')
  const countBeforeDraft = graphSteps.length
  const transferDraft = async (replace = false) => {
    await product(() => document.querySelector('.ag-shelf>button').click())
    await check(
      () =>
        !!document.querySelector(
          '.ag-thread:not([aria-current]) .ag-thread-actions button:nth-child(3):enabled'
        )
    )
    await product(() =>
      document.querySelector('.ag-thread:not([aria-current]) .ag-thread-actions button:nth-child(3)').click()
    )
    await check(() => !!document.querySelector('.ag-transfer textarea'))
    await product(
      replace
        ? () => window.threadEdit(document.querySelector('.ag-transfer textarea'), 'Do not overwrite.')
        : () => window.threadEdit(document.querySelector('.ag-transfer textarea'), 'Keep this as a draft.')
    )
    await check(() => !!document.querySelector('.ag-transfer footer button:first-child:enabled'))
    await product(() => document.querySelector('.ag-transfer footer button:first-child').click())
  }
  await transferDraft()
  await check(
    () =>
      !document.querySelector('.ag-library') &&
      document.querySelector('[data-composer-input]')?.innerText.includes('Keep this as a draft.')
  )
  await snap('draft')
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(() => !!document.querySelector('.ag-thread:not([aria-current]) .ag-thread-open'))
  await product(() => document.querySelector('.ag-thread:not([aria-current]) .ag-thread-open').click())
  await check(
    () => document.body.innerText.includes('ThreadReplyResult') && !document.querySelector('.ag-library')
  )
  await transferDraft(true)
  await check(() => !!document.querySelector('.ag-transfer [role=alert]'))
  await snap('preserved')
  await product(() => document.querySelector('.ag-library header button').click())
  await check(
    () =>
      !document.querySelector('.ag-library') &&
      !document.querySelector('[data-composer-input]').innerText.includes('Keep this as a draft.')
  )
  assert.equal(graphSteps.length, countBeforeDraft)
  console.log('unsent handoff, isolation and collision verified')
  await product(() => {
    window.stopThreads = window.__AG_PRODUCT__.onRun(r => {
      window.threadRun = r
    })
    window.paper = () => document.querySelector('.ag-island')?.shadowRoot
    window.perms = () => window.paper()?.querySelector('.access-menu:popover-open')
    document.querySelector('[aria-label="' + window.railLabel('指挥画布', 'Command graph') + '"]').click()
  })
  await check(() => !!window.paper()?.querySelector('.command-editor[open]'))
  await product(() =>
    [...window.paper().querySelectorAll('.templates button')]
      .find(b => b.innerText.trim() === window.railLabel('起草与复核', 'Draft and review'))
      .click()
  )
  await check(() => !!window.paper()?.querySelector('#command-effort:enabled'))
  await product(() => {
    const g = window.paper()
    const m = g.querySelector('#command-model')
    window.threadEdit(m, 'gpt-contract')
  })
  await check(() => !!window.paper()?.querySelector('#command-effort option[value=xhigh]'))
  await product(() => window.threadEdit(window.paper().querySelector('#command-effort'), 'xhigh'))
  await snap('node')
  await product(() => {
    const select = Array.from(window.paper().querySelectorAll('select')).find(s =>
      s.options[0]?.textContent?.includes(window.railLabel('起草', 'Draft'))
    )
    window.threadEdit(select, select.options[1].value)
  })
  await check(() => !!window.paper()?.querySelector('#command-effort option[value=max]'))
  await product(() => window.threadEdit(window.paper().querySelector('#command-effort'), 'max'))
  await product(() => window.paper().querySelector('.graph-access').click())
  await check(() => !!window.perms())
  const size = async dimensions => {
    const before = await app.evaluate(({ BrowserWindow }, next) => {
      const w = BrowserWindow.getAllWindows()[0]
      const original = w.getContentSize()
      w.setContentSize(...next)
      return original
    }, dimensions)
    await tab.waitForTimeout(400)
    return before
  }
  const restoreSize = await size([772, 585])
  const layouts = []
  const measure = async name => {
    await tab.waitForTimeout(260)
    const info = await product(() => {
      const panel = window.perms()
      const r = panel.getBoundingClientRect()
      const rows = [...panel.querySelectorAll('[data-permission]')].map(x => x.getBoundingClientRect().height)
      const controls = [...panel.querySelectorAll('button:not([hidden]),input,select')].filter(
        e => e.clientWidth
      )
      return {
        width: innerWidth,
        height: innerHeight,
        panel: [r.left, r.top, r.width, r.height],
        rows,
        clipped: controls
          .filter(el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
          .map(el => el.tagName),
        fits: r.left >= 0 && r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
        horizontal: panel.scrollWidth - panel.clientWidth,
        vertical: panel.scrollHeight - panel.clientHeight
      }
    })
    console.log('Step controls', name, JSON.stringify(info))
    await snap(name)
    assert.ok(info.fits && info.horizontal <= 1)
    assert.deepEqual(info.clipped, [])
    if (layouts.length)
      assert.ok(Math.abs(layouts[0].panel[1] - info.panel[1]) <= 1, 'Permission tabs shifted')
    if (name === 'permissions') {
      assert.equal(info.rows.length, 6)
      assert.ok(info.rows.every(h => h >= 40))
      assert.ok(Math.max(...info.rows) - Math.min(...info.rows) <= 1)
      assert.ok(info.vertical <= 1)
    }
    layouts.push({ name, ...info })
  }
  await measure('permissions')
  await product(() => window.perms().querySelector('.access-tabs button:nth-child(2)').click())
  await check(() => !!window.perms()?.querySelector('.team-options .border:enabled'))
  await measure('team')
  await product(() => window.perms().querySelector('.team-options .border').click())
  await check(
    () =>
      !!window
        .perms()
        ?.querySelector(
          '[aria-label="' + window.railLabel('保存子智能体设置', 'Save subagent settings') + '"]:enabled'
        )
  )
  await product(() =>
    window
      .perms()
      .querySelector('[aria-label="' + window.railLabel('保存子智能体设置', 'Save subagent settings') + '"]')
      .click()
  )
  await check(() =>
    window.perms()?.innerText.includes(window.railLabel('已同步到子智能体插件', 'Synced with Subagents'))
  )
  await product(() => window.perms().querySelector('.access-tabs button:last-child').click())
  await check(() => !!window.perms().querySelector('[data-model-grant]:enabled'))
  await measure('model-grants')
  await size(restoreSize)
  await product(() => window.perms().querySelector('[data-model-grant]').click())
  await check(() => !!window.perms().querySelector('[data-model-revert]:enabled'))
  await product(() => window.perms().querySelector('.access-tabs button').click())
  await check(() => !!window.perms().querySelector('[data-permission=inherit]'))
  await product(() => window.perms().querySelector('[data-permission=inherit]').click())
  await product(() => window.paper().querySelector('footer .primary:enabled').click())
  await check(
    () => !window.paper() && document.querySelector('[data-composer-input]')?.innerText.includes('/ag')
  )
  await post('Thread-graph. Check the plan.')
  await check(() => window.threadRun?.done, 250)
  const result = await product(() => ({
    error: window.threadRun.error,
    rows: window.threadRun.rows.map(r => ({
      state: r.state,
      steps: r.steps,
      tokens: r.tokens,
      effort: r.effort,
      context: r.context,
      linked: !!r.sessionId,
      agents: r.agents?.map(a => ({
        model: a.model,
        effort: a.effort,
        state: a.state,
        tokens: a.tokens,
        context: a.context
      }))
    }))
  }))
  console.log('Thread graph', JSON.stringify(result))
  assert.ok(!result.error)
  assert.deepEqual(
    result.rows.map(r => [r.state, r.effort, r.context, r.tokens, r.linked]),
    [
      ['done', 'xhigh', 128000, 12840, true],
      ['done', 'max', 64000, 12840, true]
    ]
  )
  assert.ok(graphSteps.some(e => e.model === 'gpt-contract' && e.effort === 'xhigh'))
  assert.ok(graphSteps.some(e => e.model === 'claude-contract' && e.effort === 'max'))
  assert.ok(graphSteps.some(e => e.child && e.effort === 'low'))
  assert.equal(result.rows[0].agents[0].effort, 'low')
  await check(
    () =>
      !!document.querySelector(
        '.ag-progress [aria-label="' + window.railLabel('查看执行图', 'View run graph') + '"]'
      )
  )
  await product(() =>
    document
      .querySelector('.ag-progress [aria-label="' + window.railLabel('查看执行图', 'View run graph') + '"]')
      .click()
  )
  await check(() => !!window.paper()?.querySelector('#run-info'))
  await product(() =>
    window
      .paper()
      .querySelector('[aria-label="' + window.railLabel('上一个节点', 'Previous node') + '"]:enabled')
      ?.click()
  )
  await check(() => window.paper()?.querySelectorAll('#run-info .stage-chat').length > 1)
  const meters = await product(() => {
    const label = window.railLabel('上次输入', 'Last input')
    const limit = window.railLabel('上下文上限', 'Context limit')
    return [...window.paper().querySelectorAll('#run-info .request-usage')].map(span => ({
      text: span.innerText.startsWith(label + ' ') && span.innerText.endsWith(' tokens'),
      exact: span.title.includes(label + ' 12,840 tokens') && span.title.includes(limit + ' '),
      fits: span.getBoundingClientRect().right <= innerWidth + 1 && span.scrollWidth <= span.clientWidth + 1
    }))
  })
  assert.ok(meters.length > 1 && meters.every(m => m.text && m.exact && m.fits), JSON.stringify(meters))
  await snap('stage')
  await product(() => window.paper().querySelector('#run-info .stage-chat').click())
  await check(() => document.body.innerText.includes('ThreadGraphResult') && !window.paper())
  await snap('stage-chat')
  await post('Thread-follow. Check the reasoning on this step.')
  await check(() => document.body.innerText.includes('ThreadFollowResult'))
  assert.ok(
    graphSteps.some(
      e => e.task === 'Thread-follow' && e.model === 'gpt-contract' && e.hasGraph && e.effort === 'xhigh'
    )
  )
  await snap('stage-follow')
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(() => document.querySelectorAll('.ag-thread[data-child]').length >= 2)
  await snap('branches')
  await product(() =>
    document.querySelector('.ag-thread[data-child][aria-current] .ag-thread-actions button').click()
  )
  await check(() => document.querySelectorAll('.ag-pins button').length === 2)
  await product(() =>
    document.querySelector('.ag-thread[data-child]:not([aria-current]) .ag-thread-open').click()
  )
  await check(() => document.body.innerText.includes('ThreadChildResult'))
  await snap('child-chat')
  await post('Thread-continue. Explain the child answer.')
  await check(() => document.body.innerText.includes('ThreadContinueResult'))
  assert.ok(
    graphSteps.some(
      e => e.task === 'Thread-continue' && e.model === 'claude-contract' && e.hasChild && e.effort === 'low'
    )
  )
  await snap('continued')
  await product(() => document.querySelector('.ag-effort').click())
  await check(() => document.querySelector('.ag-tuning select')?.value === 'low')
  await product(() => window.threadEdit(document.querySelector('.ag-tuning select'), 'high'))
  await product(() => document.querySelector('.ag-tuning .ag-apply').click())
  await check(
    () =>
      !document.querySelector('.ag-tuning') &&
      document.querySelector('.ag-effort')?.innerText.includes(window.railLabel('高', 'High'))
  )
  await post('Thread-adjusted. Check your last answer.')
  await check(() => document.body.innerText.includes('ThreadAdjustedResult'))
  assert.ok(graphSteps.some(e => e.task === 'Thread-adjusted' && e.effort === 'high' && e.hasChild))
  await check(
    () =>
      document.querySelectorAll('.ag-branch button').length === 2 &&
      !!document.querySelector('.ag-branch button:last-child:enabled')
  )
  await snap('adjusted')
  await product(() => document.querySelector('.ag-branch button:last-child').click())
  await check(() => !!document.querySelector('.ag-fork'))
  await product(() => document.querySelector('.ag-fork .ag-apply').click())
  await check(
    () =>
      !document.querySelector('.ag-library') &&
      document.body.innerText.includes('ThreadContinueResult') &&
      document.body.innerText.includes(window.railLabel('每次询问', 'Always ask'))
  )
  await snap('child-fork')
  assert.ok(await product(() => !document.querySelector('.ag-branch')))
  const forkStart = graphSteps.length
  await post('Thread-detached. Check this answer independently.')
  await check(() => document.body.innerText.includes('ThreadDetachedResult'))
  await tab.waitForTimeout(480)
  const own = graphSteps.slice(forkStart).filter(e => !e.title)
  assert.equal(own.length, 1)
  assert.ok(own[0].task === 'Thread-detached' && own[0].hasChild)
  await snap('independent')
  const count = graphSteps.length
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(() => !!document.querySelector('.ag-local-open'))
  await product(() => document.querySelector('.ag-local-open').click())
  await check(() => document.querySelectorAll('.ag-origins button:enabled').length === 6)
  await snap('local')
  await product(() => document.querySelector('[data-source=codex]').click())
  await check(() => !!document.querySelector('.ag-local-entry'))
  await snap('files')
  await product(() => document.querySelector('.ag-local-entry').click())
  await check(() => !!document.querySelector('.ag-local-preview'))
  const fromDisk = await product(() => document.querySelector('.ag-local-preview').innerText)
  assert.match(fromDisk, /ImportedAnswer43/)
  assert.match(fromDisk, /\[redacted\]/)
  assert.doesNotMatch(fromDisk, /HiddenReasoning|BlockedDeveloper|NeverReplay|PrivateFolder|simulatedOnly/)
  await snap('preview')
  await product(() => document.querySelector('.ag-local .ag-apply').click())
  await check(
    () =>
      !document.querySelector('.ag-library') &&
      document.body.innerText.includes('ImportedAnswer43') &&
      document.body.innerText.includes(window.railLabel('每次询问', 'Always ask'))
  )
  await snap('imported')
  assert.equal(graphSteps.length, count)
  const duplicate = await product(async () => {
    const api = window.__AG_PRODUCT__
    const [row] = (await api.localSessions('codex')).result.items
    const { ticket } = (await api.localPreview(row.key)).result
    const copied = await api.localImport(ticket)
    const repeated = await api.localImport(ticket)
    return {
      prior: copied.result?.prior,
      noReplay: !!repeated.error,
      noPath: !('file' in row || 'ref' in row)
    }
  })
  assert.deepEqual(duplicate, { prior: true, noReplay: true, noPath: true })
  await post('Thread-import. Continue the previous work.')
  await check(() => document.body.innerText.includes('ThreadSessionResult'))
  assert.ok(
    graphSteps.some(row => row.task === 'Thread-import' && row.imported && !row.private && !row.title)
  )
  await snap('resumed')
  const beforeT3 = graphSteps.length
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(() => !!document.querySelector('.ag-local-open'))
  await product(() => document.querySelector('.ag-local-open').click())
  await check(() => !!document.querySelector('[data-source=t3]:enabled'))
  await product(() => document.querySelector('[data-source=t3]').click())
  await check(() => document.querySelectorAll('.ag-local-entry').length === 2)
  await snap('saved')
  await product(() =>
    Array.from(document.querySelectorAll('.ag-local-entry'))
      .find(el => el.innerText.includes('Studio plan'))
      .click()
  )
  await check(() => document.querySelector('.ag-local-preview')?.innerText.includes('ImportedAnswer43'))
  await snap('text')
  await product(() => document.querySelector('.ag-local .ag-apply').click())
  await check(
    () =>
      !document.querySelector('.ag-library') &&
      document.body.innerText.includes('ImportedAnswer43') &&
      !document.body.innerText.includes('ThreadSessionResult')
  )
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(
    () => !!document.querySelector('.ag-thread[aria-current] .ag-thread-actions button:nth-child(2):enabled')
  )
  await product(() =>
    document.querySelector('.ag-thread[aria-current] .ag-thread-actions button:nth-child(2)').click()
  )
  await check(() => !!document.querySelector('.ag-fork'))
  await product(() => document.querySelector('.ag-fork .ag-apply').click())
  await check(
    () =>
      !document.querySelector('.ag-library') &&
      document.body.innerText.includes('ImportedAnswer43') &&
      document.body.innerText.includes(window.railLabel('每次询问', 'Always ask'))
  )
  await snap('local-fork')
  assert.equal(graphSteps.length, beforeT3)
  await post('Thread-again. What number was recorded?')
  await check(() => document.body.innerText.includes('ThreadSessionResult'))
  assert.ok(graphSteps.some(row => row.task === 'Thread-again' && row.imported && !row.private && !row.title))
  await snap('local-fork-resumed')
  console.log('Native text import, redaction, deduplication and continuation passed')
  await writeFile(
    join(args.output, args.english ? 'en-threads.json' : 'threads.json'),
    JSON.stringify(
      {
        result,
        layouts,
        graphSteps,
        verified: {
          start: true,
          reply: true,
          continuation: true,
          draft: true,
          preserved: true,
          graphFollow: true,
          subagentFollow: true,
          codex: true,
          t3: true,
          localFork: true,
          duplicate
        }
      },
      null,
      2
    ) + '\n'
  )
}
export async function restore(args) {
  const { product } = args
  const { check, snap, post } = controls(args)
  await product(() => {
    window.railLabel = (zh, en) => (document.documentElement.lang.startsWith('en') ? en : zh)
  })
  await check(() => document.querySelectorAll('.ag-pins button').length === 2)
  assert.deepEqual(
    await product(async () => {
      const p = (await window.__AG_PRODUCT__.profile()).result
      const m = p.catalogs[1].find(m => m.id === 'claude-contract')
      return [m.cap, m.childEffort, p.pins.length]
    }),
    [64000, 'low', 2]
  )
  await snap('restored')
  await product(() =>
    Array.from(document.querySelectorAll('.ag-pins button'))
      .find(b => b.title.includes('Thread-follow'))
      .click()
  )
  await check(() => document.body.innerText.includes('ThreadFollowResult'))
  await check(() => !!document.querySelector('.ag-pins button[aria-current]'))
  await check(() => document.querySelector('.ag-branch')?.dataset.ready === 'true')
  await snap('reopened')
  await post('Thread-reopened. Recall the previous step.')
  await check(() => document.body.innerText.includes('ThreadReopenedResult'))
  assert.ok(args.graphSteps.some(e => e.task === 'Thread-reopened' && e.effort === 'xhigh' && e.hasGraph))
  await snap('after-restart')
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(() => !!document.querySelector('.ag-thread[data-child]:not([aria-current]) .ag-thread-open'))
  await product(() =>
    document.querySelector('.ag-thread[data-child]:not([aria-current]) .ag-thread-open').click()
  )
  await check(
    () =>
      document.body.innerText.includes('ThreadAdjustedResult') &&
      document.querySelector('.ag-branch')?.dataset.ready === 'true'
  )
  await post('Thread-nested. Recall our latest answer.')
  await check(() => document.body.innerText.includes('ThreadNestedResult'))
  assert.ok(args.graphSteps.some(e => e.task === 'Thread-nested' && e.effort === 'high' && e.hasChild))
  await snap('nested-restore')
  await product(() => document.querySelector('.ag-branch button:first-child').click())
  await check(
    () =>
      document.body.innerText.includes('ThreadReopenedResult') &&
      !!document.querySelector('.ag-pins button[aria-current]')
  )
  const path = join(args.output, args.english ? 'en-threads.json' : 'threads.json')
  const report = JSON.parse(await readFile(path, 'utf8'))
  report.verified.reopened = true
  report.verified.adjusted = true
  report.restarted = args.graphSteps.filter(e => e.task === 'Thread-reopened' || e.task === 'Thread-nested')
  await writeFile(path, JSON.stringify(report, null, 2) + '\n')
  console.log('profile preferences and links restored')
}
