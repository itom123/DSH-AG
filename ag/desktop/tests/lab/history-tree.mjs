// Use the real sidebar, transfer dialog and branch composer, not a direct
// invocation of the session API. Data and both providers are lab-only.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { until } from './desktop-fixture.mjs'
import { sendTurn } from './gateway-task.mjs'

export async function followTree(ctx, f, step) {
  const { product, snap } = f
  const check = (title, fn) => until(title, () => product(fn), 12000)
  const shots = async name => {
    await wait(360)
    await snap('tree-' + name, true)
  }
  const menu = async () => {
    await product(() => document.querySelector('.ag-shelf>button').click())
    await check('list', () => !!document.querySelector('.ag-thread[aria-current]'))
  }
  const start = ctx.peers.requests.length
  const forward = async reply => {
    const expect = reply ? 'ReviewedQuote43' : 'ResumedFromHarness43'
    const response = reply ? 'ReplyReturned43' : 'ReviewedQuote43'
    step(reply ? 'return quote to the imported session' : 'hand off one answer to the original graph')
    await menu()
    if (reply) {
      await check('reply available', () => !!document.querySelector('.ag-reply:enabled'))
      await product(() => document.querySelector('.ag-reply').click())
    } else {
      await check(
        'other root',
        () =>
          !!document.querySelector(
            '.ag-thread:not([data-child]):not([aria-current]) .ag-thread-actions button:nth-child(3):enabled'
          )
      )
      await product(() =>
        document
          .querySelector(
            '.ag-thread:not([data-child]):not([aria-current]) .ag-thread-actions button:nth-child(3)'
          )
          .click()
      )
    }
    await check('quote', () => !!document.querySelector('.ag-transfer .ag-add-quote'))
    await product(
      message => {
        const box = document.querySelector('.ag-transfer textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, message)
        box.dispatchEvent(new Event('input', { bubbles: true }))
        document.querySelector('.ag-add-quote').click()
      },
      reply ? 'ReturnDigestAG · 请收下复核结果。' : 'PassDigestAG · 请复核引用的结果。'
    )
    await check(
      'ready',
      () =>
        document.querySelectorAll('.ag-transfer textarea').length === 2 &&
        !!document.querySelector('.ag-transfer .ag-apply:enabled')
    )
    assert.equal(await product(() => document.querySelectorAll('.ag-transfer textarea')[1].value), expect)
    await shots(reply ? 'reply' : 'send')
    await product(() => document.querySelector('.ag-transfer .ag-apply').click())
    await until('arrived', () =>
      product(
        value => !document.querySelector('.ag-library') && document.body.innerText.includes(value),
        response
      )
    )
    await wait(690)
  }
  await forward(false)
  await forward(true)
  const transferred = ctx.peers.requests.slice(start)
  console.log(
    'Delivered',
    transferred.map(x => x.provider + ' ' + x.step)
  )
  assert.deepEqual(
    transferred.filter(x => x.tools).map(x => x.step),
    ['ReviewedQuote43', 'ReplyReturned43']
  )
  step('pin native step and both children on the left')
  await menu()
  await check('three children', () => document.querySelectorAll('.ag-thread[data-child]').length === 3)
  const pinned = ctx.peers.requests.length
  for (let n = 1; n <= 3; n++) {
    await check(
      'pin',
      () => !!document.querySelector('.ag-thread[data-child] .ag-thread-actions [title="固定到左栏"]:enabled')
    )
    await product(() =>
      document.querySelector('.ag-thread[data-child] .ag-thread-actions [title="固定到左栏"]').click()
    )
    await until('visible pin', () =>
      product(n => document.querySelectorAll('.ag-pins button').length === n, n)
    )
  }
  await shots('participants')
  const labels = () =>
    product(() => Array.from(document.querySelectorAll('.ag-pins button'), el => el.innerText.trim()))
  const initialNames = await labels()
  assert.equal(new Set(initialNames).size, 3)
  assert.ok(
    initialNames.some(s => s.includes('起草')) &&
      initialNames.some(s => s.includes('west')) &&
      initialNames.some(s => s.includes('east'))
  )
  const counts = await product(() =>
    Array.from(document.querySelectorAll('.ag-thread[data-child]'), e => ({
      readOnly: e.innerText.includes('只读'),
      busy: e.innerText.includes('执行中')
    }))
  )
  console.log('Pinned sessions', JSON.stringify(counts))
  assert.ok(counts.every(item => !item.readOnly && !item.busy))
  await product(() => document.querySelector('.ag-thread[aria-current] .ag-thread-open').click())
  await check('close', () => !document.querySelector('.ag-library'))
  assert.equal(ctx.peers.requests.length, pinned)
  const touched = []
  const order = ['step', 'east', 'west']
  for (let i = 0; i < 3; i++) {
    step('open pin ' + (i + 1))
    await product(i => document.querySelectorAll('.ag-pins button')[i].click(), i)
    await until('selected', () =>
      product(
        i =>
          !!document.querySelectorAll('.ag-pins button')[i].getAttribute('aria-current') &&
          !!document.querySelector('.ag-branch'),
        i
      )
    )
    await check(
      'loaded',
      () =>
        !!document.querySelector('[contenteditable=true][role=textbox]') &&
        /Observed-(west|east)-43|Baseline43/.test(document.body.innerText)
    )
    const side = await product(() =>
      document.body.innerText.includes('Baseline43')
        ? 'step'
        : document.body.innerText.includes('Observed-east-43')
          ? 'east'
          : 'west'
    )
    assert.ok(!touched.includes(side))
    touched.push(side)
    const offset = ctx.peers.requests.length
    step('continue ' + side + ' through its original provider')
    const response = 'Continued-' + side + '-43'
    await sendTurn(f, 'QuestionToPinAG · 复核本步的结果即可，不要再写文件。', response)
    await until(
      'one parent wake',
      () => ctx.peers.requests.slice(offset).some(x => x.step === 'NetworkDelivered43'),
      10000
    )
    const calls = ctx.peers.requests.slice(offset)
    assert.deepEqual(
      calls.filter(r => r.tools).map(r => r.step),
      [response, 'NetworkDelivered43']
    )
    const proof = calls.filter(r => r.step === response)
    assert.equal(proof.length, 1)
    assert.equal(proof[0].provider, side === 'west' ? 'openai' : 'anthropic')
    await shots('continued-' + side)
  }
  assert.deepEqual(touched.sort(), order.sort())
  assert.deepEqual(await labels(), initialNames)
  await menu()
  await check('stable list', () => document.querySelectorAll('.ag-thread[data-child]').length === 3)
  const branchLabels = await product(() =>
    Array.from(document.querySelectorAll('.ag-thread[data-child] .ag-thread-open strong'), el =>
      el.textContent.trim()
    )
  )
  assert.deepEqual(branchLabels.sort(), [...initialNames].sort())
  await shots('same-question')
  await product(() => document.querySelector('.ag-thread[aria-current] .ag-thread-open').click())
  await check('close', () => !document.querySelector('.ag-library'))
  step('fork from the final pin, then continue independently')
  await check('fork control', () => !!document.querySelector('.ag-branch button:last-child:enabled'))
  const detaching = ctx.peers.requests.length
  await product(() => document.querySelector('.ag-branch button:last-child').click())
  await check('fork review', () => !!document.querySelector('.ag-fork .ag-apply:enabled'))
  await shots('fork')
  await product(() => document.querySelector('.ag-fork .ag-apply').click())
  await check(
    'new root',
    () =>
      !document.querySelector('.ag-library') &&
      !document.querySelector('.ag-branch') &&
      document.body.innerText.includes('每次询问') &&
      /Continued-(step|east|west)-43/.test(document.body.innerText)
  )
  assert.equal(ctx.peers.requests.length, detaching)
  await sendTurn(f, 'DetachedFromPinAG · 独立确认刚才的结果。', 'DetachedFollow43')
  await shots('detached')
  await wait(1350)
  const fork = ctx.peers.requests.slice(detaching)
  assert.deepEqual(
    fork.filter(r => r.tools).map(r => r.step),
    ['DetachedFollow43']
  )
  const extra = ctx.peers.requests.slice(start)
  assert.equal(extra.filter(r => r.step === 'NetworkDelivered43').length, 3)
  assert.ok(
    extra.every(x =>
      [
        'ReviewedQuote43',
        'ReplyReturned43',
        'Continued-step-43',
        'Continued-east-43',
        'Continued-west-43',
        'DetachedFollow43',
        'NetworkDelivered43',
        'AG counts'
      ].includes(x.step)
    )
  )
  assert.deepEqual(await f.app.evaluate(({ app }) => app.fixtureGrants), [true])
  return {
    stableLabels: initialNames,
    transferred: 2,
    pinned: 3,
    continued: touched,
    confirmedOnce: true,
    parentWakes: 3,
    forkWakes: 0,
    extra
  }
}
