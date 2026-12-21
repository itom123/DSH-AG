import assert from 'node:assert/strict'

let release
const read = () =>
  [...document.querySelectorAll('[data-row-key^="session:"]')].flatMap(row => {
    const dot = row.querySelector('[data-state][aria-hidden="true"]')
    if (!dot) return []
    const { width, height } = dot.getBoundingClientRect()
    return [
      {
        state: dot.dataset.state,
        text: dot.parentElement.textContent,
        selected: row.ariaSelected === 'true',
        width,
        height,
        row: row.getBoundingClientRect().width,
        colour: getComputedStyle(dot).backgroundColor,
        motion: dot
          .getAnimations({ subtree: true })
          .map(a => a.animationName)
          .sort(),
        radius: getComputedStyle(dot).borderRadius,
        legacy: !!dot.querySelector('[class*="_spinner"]'),
        square: dot.matches('.ag-live-dot')
      }
    ]
  })
export async function status({ product, app, input, send, until, wait, snap, click, theme, resizeSidebar }) {
  const states = () => product(read)
  const run = async tag => {
    release = undefined
    await send(tag)
    await until(() => !!document.querySelector('[data-row-key][aria-selected="true"] [data-state="ongoing"]'))
    for (let n = 0; n < 120 && !release; n++) await wait(70)
    assert.ok(release)
  }
  const next = async () => {
    const selected = await product(
      () => document.querySelector('[data-row-key^="session:"][aria-selected="true"]')?.dataset.rowKey
    )
    assert.ok(selected)
    const point = await product(() => {
      const row = document.querySelector('[data-row-key^="session:"][aria-selected="true"]')
      const button = [...document.querySelectorAll('button[aria-label^="New session in "]')]
        .filter(b => b.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
        .at(-1)
      if (!button) throw Error('No new session control')
      const { x, y, width, height } = button.closest('[data-row-key]').getBoundingClientRect()
      return { x: Math.floor(x + width / 2), y: Math.floor(y + height / 2) }
    })
    await input('', [{ ...point, type: 'mouseMove' }])
    await wait(250)
    await click(
      '()=>document.elementFromPoint(' +
        point.x +
        ',' +
        point.y +
        ').closest("[data-row-key]").querySelector(\'button[aria-label^="New session in "]\')'
    )
    await until(
      '()=>document.querySelector(\'[data-row-key^="session:"][aria-selected="true"]\')?.dataset.rowKey!==' +
        JSON.stringify(selected)
    )
    await wait(380)
  }
  const motion = async value =>
    app.evaluate(async ({ BrowserWindow }, value) => {
      const d = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.debugger
      if (!d.isAttached()) d.attach('1.3')
      await d.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }]
      })
    }, value)
  await theme('light')
  await motion('no-preference')
  for (const tag of ['finished', 'broken']) {
    await run(tag)
    await next()
    release()
    await until(
      '()=>!!document.querySelector(\'[data-row-key][aria-selected="false"] [data-state="' +
        (tag === 'broken' ? 'error' : 'done') +
        '"]\')'
    )
  }
  await run('working')
  const samples = {}
  const blink = await product(async () => {
    const dot = document.querySelector('.ag-session-state[data-state="ongoing"]')
    const opacity = []
    for (let i = 0; i < 12; i++) {
      opacity.push(Number(getComputedStyle(dot, '::after').opacity))
      await new Promise(resolve => setTimeout(resolve, 115))
    }
    return { min: Math.min(...opacity), max: Math.max(...opacity) }
  })
  assert.ok(blink.max - blink.min > 0.3, JSON.stringify(blink))
  for (const [label, width] of [
    ['narrow', 264],
    ['wide', 420],
    ['dark', 420],
    ['reduced', 264]
  ]) {
    if (label === 'dark') await theme('dark')
    if (label === 'reduced') await motion('reduce')
    await resizeSidebar(width)
    await snap('status-' + label)
    const rows = (samples[label] = await states())
    assert.deepEqual(rows.map(r => r.state).sort(), ['done', 'error', 'ongoing'])
    const dark = ['dark', 'reduced'].includes(label)
    const colors = dark
      ? { ongoing: 'rgb(103, 217, 157)', done: 'rgb(166, 166, 166)', error: 'rgb(255, 137, 151)' }
      : { ongoing: 'rgb(0, 119, 77)', done: 'rgb(96, 96, 96)', error: 'rgb(161, 0, 28)' }
    for (const r of rows) {
      assert.ok(
        r.square && !r.legacy && r.width === 8 && r.height === 8 && r.radius === '0px',
        JSON.stringify(r)
      )
      assert.equal(r.colour, colors[r.state])
      assert.deepEqual(r.motion, r.state === 'ongoing' && label !== 'reduced' ? ['ag-caret'] : [])
    }
  }
  const names = await app.evaluate(async ({ BrowserWindow }) => {
    const d = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.debugger
    await d.sendCommand('Accessibility.enable')
    const tree = await d.sendCommand('Accessibility.getFullAXTree')
    await d.sendCommand('Accessibility.disable')
    d.detach()
    return tree.nodes.filter(n => n.role.value === 'treeitem').map(n => n.name.value)
  })
  for (const text of ['Running', 'Run failed', 'Completed, unread'])
    assert.ok(
      names.some(n => n.includes(text)),
      text
    )
  assert.ok(samples.wide[0].row - samples.narrow[0].row > 120)
  await theme('light')
  release()
  await until(() => !document.querySelector('[data-row-key][aria-selected="true"] [data-state="ongoing"]'))
  await send('pending')
  await until(() => !!document.querySelector('[data-question-key] textarea'))
  await snap('status-pending')
  const pending = await states()
  assert.ok(pending.some(x => x.state === 'warning' && !x.square && x.text === 'Waiting for answer'))
  return { samples, pending, names, blink }
}
status.reply = ({ record, emit, end, res, tool }) => {
  if (record.tag === 'pending' && !record.afterTool) {
    tool('ask_user_question', { questions: [{ id: 'q', question: 'Which folder?' }] })
    return true
  }
  if (['finished', 'broken', 'working'].includes(record.tag)) {
    emit('Processing')
    release = () => (record.tag === 'broken' ? res.end() : end())
    return true
  }
}
