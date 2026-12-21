import assert from 'node:assert/strict'

const question = () => !!document.querySelector('[data-question-key] textarea:enabled')
const editor = () => document.querySelector('[contenteditable="true"][role="textbox"]:not([inert] *)')
const verify = () =>
  [...document.querySelectorAll('.ag-recovery button')].find(b => b.textContent === 'Check session')
const idle = () => document.querySelector('.ag-recovery [role=status]')?.textContent.includes('Session idle')
const ask = tool =>
  tool('ask_user_question', {
    questions: ['Which folder?', 'Optional detail?', 'Which items?', 'What next?'].map((question, i) => ({
      id: 'ask' + i,
      question
    }))
  })
const long =
  'Choose a scope before continuing.\n\n' +
  Array.from({ length: 50 }, (_, i) => 'Sample line ' + (i + 1)).join('\n\n')

async function controls({ product, click, input, until, wait, snap }, label) {
  await until(question, 25000)
  await wait(380)
  const state = await product(() => {
    const card = document.querySelector('[data-question-key]')
    const root = document.querySelector('[data-conversation-scroll]')
    const box = root.getBoundingClientRect()
    const cancel = [...document.querySelectorAll('button[aria-label^="Stop"]')].filter(
      b => b.getBoundingClientRect().height && !b.disabled
    )
    return {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 4),
      start: root.scrollTop,
      enabled: !!card.querySelector('textarea:enabled') && !card.closest('[inert]'),
      focused: document.activeElement === card.querySelector('textarea'),
      nextDisabled: [...card.querySelectorAll('button')].some(b => b.innerText === 'Next' && b.disabled),
      first: card.innerText.includes('1 / 4'),
      stop: cancel.map(b => b.ariaLabel),
      height: cancel[0]?.getBoundingClientRect().height
    }
  })
  assert.ok(state.enabled && state.first && state.nextDisabled)
  assert.ok(state.start > 0 && state.height >= 24, JSON.stringify(state))
  assert.deepEqual(state.stop, [label.startsWith('auto') ? 'Stop graph' : 'Stop this turn'])
  await snap(label)
  await input('', [{ type: 'mouseWheel', x: state.x, y: state.y, deltaX: 0, deltaY: 350, canScroll: true }])
  await until('()=>document.querySelector("[data-conversation-scroll]").scrollTop<' + state.start)
  state.scrolled = await product(() => document.querySelector('[data-conversation-scroll]').scrollTop)
  await click(() => document.querySelector('[data-question-key] button[aria-expanded="true"]'))
  await until(() => !document.querySelector('[data-question-key] textarea'))
  await click(() => document.querySelector('button[aria-label="Focus current question"]'))
  await until(() => document.activeElement === document.querySelector('[data-question-key] textarea'))
  return state
}

async function answer({ click, input, until, product, snap }, label) {
  const type = async text => {
    await until(question)
    await click(() => document.querySelector('[data-question-key] textarea:enabled'))
    await input(text)
    await until(() => document.querySelector('[data-question-key] textarea:enabled')?.value.length > 0)
  }
  const action = label =>
    click(
      '()=>Array.from(document.querySelectorAll("[data-question-key] button:enabled")).find(b=>b.innerText.trim()===' +
        JSON.stringify(label) +
        ')'
    )
  await type('Keep the originals')
  await action('Next')
  await click(() => document.querySelector('[data-question-key] button[aria-label="Previous question"]'))
  assert.equal(
    await product(() => document.querySelector('[data-question-key] textarea')?.value),
    'Keep the originals'
  )
  await action('Next')
  await action('Skip')
  await type('Only the sample')
  await action('Next')
  await type('Final test')
  await snap(label)
  await action('Submit')
}

async function diagnostics({ app, press, wait }) {
  // Only the isolated fixture accepts the dialog and mocks writeText.
  await press('D', [process.platform === 'darwin' ? 'meta' : 'control', 'alt', 'shift'])
  await wait(260)
  const text = await app.evaluate(({ app }) => app.testDiagnostic)
  assert.ok(text, 'diagnostic shortcut')
  assert.doesNotMatch(
    text,
    /Screen-|Keep the originals|Sample line|Which folder|claude-|[0-9a-f]{8}-[0-9a-f]{4}/i
  )
  const { records } = JSON.parse(text)
  assert.ok(records.length && records.length <= 48)
  const last = records.findLast(r => r.pending === 'question')
  assert.ok(
    last?.questions === 4 && last.request > 0 && last.running && last.session > 0,
    JSON.stringify(last)
  )
  return { count: records.length, last }
}

export async function lifecycle(ctx) {
  const { product, wait, until, snap, click, send, calls } = ctx
  await send('questions')
  const state = await controls(ctx, 'four')
  const diagnostic = await diagnostics(ctx)
  await answer(ctx, 'answers')
  await until(() => document.body.innerText.includes('Received-questions'))
  await send('after')
  await until(() => document.body.innerText.includes('Received-after'))
  await snap('recovered')
  assert.equal(calls.filter(c => !c.title && c.tag === 'questions').length, 2)
  await send('dismiss')
  await until(question)
  await click(() => document.querySelector('button[aria-label="Dismiss all questions"]'))
  await until(() => !document.querySelector('[data-question-key]'))
  await wait(450)
  await send('lost')
  await until(() => !!document.querySelector('.ag-recovery summary'))
  await click(() => document.querySelector('.ag-recovery summary'))
  assert.match(
    await product(() => document.querySelector('.ag-recovery pre').innerText),
    /Partial output remains/
  )
  const count = calls.length
  await click(verify)
  await until(idle)
  await snap('lost')
  assert.equal(count, calls.length)
  await send('rejected')
  await until(
    () =>
      document.body.innerText.includes('AUTH') &&
      document.querySelector('.ag-recovery')?.innerText.includes('Turn interrupted')
  )
  await snap('rejected')
  await send('hanging')
  await until(() => document.body.innerText.includes('Waiting for more'))
  await snap('hanging')
  await click(() => document.querySelector('button[aria-label="Stop generating"]'))
  await until(() => !document.querySelector('button[aria-label="Stop generating"]'))
  await send('done')
  await until(() => document.body.innerText.includes('Received-done'))
  await snap('done')
  return {
    answered: true,
    dismissed: true,
    partialVisible: true,
    rejected: true,
    cancelled: true,
    state,
    diagnostic
  }
}
lifecycle.reply = ({ record, emit, tool, res }) => {
  if (record.tag === 'lost') {
    emit('Partial output remains')
    setTimeout(() => res.end(), 400)
    return true
  }
  if (record.tag === 'hanging') {
    emit('Waiting for more')
    return true
  }
  if (['questions', 'dismiss'].includes(record.tag) && !record.afterTool) {
    emit(long)
    ask(tool)
    return true
  }
}

export async function automatic(ctx) {
  const { app, send, click, until, snap, product, wait, calls } = ctx
  await send('intro')
  await until(() => document.body.innerText.includes('Received-intro'))
  await wait(350)
  const session = () => document.querySelector('[data-conversation-session]')?.dataset.conversationSession
  const id = await product(session)
  assert.ok(id)
  await send('', '/ag-auto ')
  await until(() => document.body.innerText.includes('Add a task, e.g. /ag-auto '))
  const auto = async tag => {
    const n = await app.evaluate(({ app }) => app.testApprovals.length)
    await send(tag, '/ag-auto ')
    const observed = await controls(ctx, tag === 'autoAbort' ? 'auto-abort' : 'auto-answer')
    assert.equal(await product(session), id)
    assert.equal(await app.evaluate(({ app }, i) => app.testApprovals[i]?.includes('Auto route'), n), true)
    assert.ok(calls.some(c => c.foreground && c.tag === tag && !c.title && !c.afterTool))
    return observed
  }
  const aborted = await auto('autoAbort')
  const diagnostic = await diagnostics(ctx)
  await ctx.input('Preserve this draft')
  await until(() => document.querySelector('[data-question-key] textarea')?.value === 'Preserve this draft')
  await click(() => document.querySelector('button[aria-label="Stop graph"]'))
  await until(
    () =>
      !document.querySelector('[data-question-key]') &&
      document.querySelector('.ag-progress')?.innerText.includes('Stopped')
  )
  await wait(300)
  await snap('auto-stopped')
  const draft = await product('()=>(' + editor + ')()?.textContent')
  assert.equal(
    draft?.split('Preserve this draft').length,
    2,
    'A stopped question must restore the unsent answer once'
  )
  await product('()=>(' + editor + ')().focus()')
  await ctx.press('A', [process.platform === 'darwin' ? 'meta' : 'control'])
  await ctx.press('Backspace')
  await until('()=>!(' + editor + ')()?.textContent.trim()')
  await send('resumed')
  await until(() => document.body.innerText.includes('Received-resumed'))
  await wait(380)
  const answered = await auto('autoAnswer')
  await answer(ctx, 'auto-submit')
  await until(
    () =>
      document.querySelector('.ag-progress')?.innerText.includes('Complete') &&
      document.body.innerText.includes('Received-autoAnswer'),
    18000
  )
  await send('complete')
  await until(() => document.body.innerText.includes('Received-complete'))
  await snap('auto-done')
  assert.equal(await product(session), id)
  assert.equal(calls.filter(c => c.tag === 'autoAbort' && c.afterTool).length, 0)
  assert.equal(calls.filter(c => c.tag === 'autoAnswer' && c.afterTool).length, 1)
  const waits = await app.evaluate(({ app }) => app.graphWaits)
  assert.deepEqual(waits, [true, false, true, false])
  return {
    automatic: true,
    sameSession: true,
    draftRestored: true,
    aborted,
    answered,
    diagnostic,
    waits,
    continued: true
  }
}
automatic.reply = ({ record, tool, emit }) => {
  if (
    record.foreground &&
    record.model === 'claude-contract' &&
    ['autoAbort', 'autoAnswer'].includes(record.tag) &&
    !record.afterTool
  ) {
    emit(long)
    ask(tool)
    return true
  }
}

export async function disconnected(ctx) {
  const { product, send, click, wait, calls, until, snap } = ctx
  await send('baseline')
  await until(() => document.body.innerText.includes('Received-baseline'))
  await wait(300)
  // Drop a single pre-admission request in the throwaway page. Leave the
  // ordinary gateway, native input and all subsequent requests untouched.
  await product(() => {
    const original = window.fetch
    window.fetch = (url, init) => {
      if (!String(url).endsWith('session/prompt')) return original(url, init)
      window.fetch = original
      window.intercepted = performance.now()
      return new Promise((_, reject) =>
        init.signal.addEventListener(
          'abort',
          () => {
            window.elapsed = performance.now() - window.intercepted
            reject(init.signal.reason)
          },
          { once: true }
        )
      )
    }
  })
  await send('receipt')
  await until(() => !!window.intercepted)
  await until(() => document.querySelector('.ag-recovery')?.innerText.includes('Delivery unconfirmed'), 23000)
  const elapsed = await product(() => window.elapsed)
  assert.ok(elapsed >= 14950 && elapsed < 22000, String(elapsed))
  assert.equal(calls.filter(c => c.tag === 'receipt').length, 0)
  await snap('uncertain')
  // Moving off the uncertain chat must neither clear the gate nor replay it.
  const previous = await product(
    () => document.querySelector('[data-conversation-session]').dataset.conversationSession
  )
  await click(() => document.querySelector('[data-slot="sidebar.session.action"] button[aria-label]'))
  await until(
    () => !document.body.innerText.includes('Received-baseline') && !document.querySelector('.ag-recovery')
  )
  assert.ok(
    await product(
      () =>
        !document
          .querySelector('[contenteditable="true"][role=textbox]')
          ?.innerText?.includes('Screen-receipt')
    )
  )
  await click(() =>
    [...document.querySelectorAll('[data-row-key^="session:"]')].find(r =>
      r.innerText.includes('Screen tests')
    )
  )
  await until(() => document.body.innerText.includes('Received-baseline'))
  assert.equal(
    await product(() => document.querySelector('[data-conversation-session]').dataset.conversationSession),
    previous
  )
  await until(() => document.querySelector('.ag-recovery')?.innerText.includes('Delivery unconfirmed'))
  await snap('returned-uncertain')
  assert.ok(await product(() => !document.body.innerText.includes('gateway/cancelled')))
  assert.equal(calls.filter(c => c.tag === 'receipt').length, 0)
  await click(() =>
    Array.from(document.querySelectorAll('.ag-recovery button')).find(b => b.innerText.includes('Reconnect'))
  )
  await wait(1100)
  await click(verify)
  await until(idle)
  assert.ok(await product('()=>(' + editor + ')()?.textContent.includes("Screen-receipt")'))
  await snap('reconciled')
  assert.equal(calls.filter(c => c.tag === 'receipt').length, 0)
  await click(() => document.querySelector('[aria-label="Send message"]:enabled'))
  await until(() => document.body.innerText.includes('Received-receipt'))
  assert.equal(calls.filter(c => c.tag === 'receipt').length, 1)
  // The host accepts this second prompt, but its acknowledgement goes
  // missing. Native inbox acceptance must win without another prompt.
  await product(() => {
    const original = window.fetch
    window.fetch = async (url, init) => {
      if (!String(url).endsWith('session/prompt')) return original(url, init)
      window.fetch = original
      await original(url, init)
      window.lost = true
      throw new Error('Simulated lost response')
    }
  })
  await send('accepted')
  await until(() => window.lost && document.body.innerText.includes('Received-accepted'))
  await wait(500)
  if (await product(() => !!document.querySelector('.ag-recovery'))) {
    await click(verify)
    await until(idle)
  }
  await snap('lost-receipt')
  assert.equal(calls.filter(c => c.tag === 'accepted').length, 1)
  assert.ok(
    !(await product('()=>(' + editor + ')()?.textContent.includes("Screen-accepted")')),
    'Accepted draft restored'
  )
  await send('next')
  await until(() => document.body.innerText.includes('Received-next'))
  assert.equal(calls.filter(c => c.tag === 'accepted').length, 1)
  return {
    admissionDeadlineMs: elapsed,
    manualRetry: 1,
    automaticRetry: 0,
    historyConfirmed: true,
    switchedWithUnconfirmedDraft: true
  }
}
