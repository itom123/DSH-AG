import assert from 'node:assert/strict'
const measure = () => {
  const view = document.querySelector('.ag-island')?.shadowRoot
  const box = el => {
    if (!el) return null
    const { x, y, width, height } = el.getBoundingClientRect()
    return { x, y, width, height }
  }
  const viewport = box(view.querySelector('.viewport'))
  const side = box(view.querySelector('.step-inspector'))
  const empty = view.querySelector('.empty-board')
  const nodes = Array.from(view.querySelectorAll('.board-node'), box)
  const group = box(empty)
  const percent = view.querySelector('.percent').textContent
  const style = view.querySelector('.plane').style.transform
  const camera = new DOMMatrix(getComputedStyle(view.querySelector('.plane')).transform)
  const right = side ? Math.min(side.x, viewport.x + viewport.width) : viewport.x + viewport.width
  const center = nodes.length
    ? {
        x: (Math.min(...nodes.map(n => n.x)) + Math.max(...nodes.map(n => n.x + n.width))) / 2,
        y: (Math.min(...nodes.map(n => n.y)) + Math.max(...nodes.map(n => n.y + n.height))) / 2
      }
    : { x: group.x + group.width / 2, y: group.y + group.height / 2 }
  return {
    window: [innerWidth, innerHeight],
    collapsed: !!document.querySelector('[data-sidebar-collapsed]'),
    drawer: !!document.querySelector('[data-sidebar-drawer]'),
    layout: Array.from(view.querySelectorAll('.board-node'), n => [n.style.left, n.style.top]),
    viewport,
    side,
    group,
    style,
    percent,
    count: nodes.length,
    overlap: viewport.x + viewport.width - right,
    dx: center.x - (viewport.x + right) / 2,
    dy: center.y - (viewport.y + viewport.height / 2),
    parts: empty
      ? Array.from(empty.children, el => {
          const r = box(el)
          return r.x + r.width / 2 - center.x
        })
      : [],
    world: [
      (viewport.width / 2 - camera.e) / camera.a,
      (viewport.height / 2 - camera.f) / camera.d,
      camera.a
    ],
    gaps: nodes.length
      ? [
          Math.min(...nodes.map(n => n.x - viewport.x)),
          Math.min(...nodes.map(n => right - n.x - n.width)),
          Math.min(...nodes.map(n => n.y - viewport.y)),
          Math.min(...nodes.map(n => viewport.y + viewport.height - n.y - n.height))
        ]
      : []
  }
}
export async function graph({ app, product, until, wait, click, input, snap }) {
  const rows = {}
  const resize = async (w, h) => {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [w, h]
    )
    await wait(280)
  }
  const button = label =>
    click(
      '()=>[...document.querySelector(".ag-island").shadowRoot.querySelectorAll("button")].find(b=>b.ariaLabel===' +
        JSON.stringify(label) +
        '||b.textContent.trim()===' +
        JSON.stringify(label) +
        ')'
    )
  const read = async (name, count, manual = false, capture = true) => {
    await wait(125)
    const data = (rows[name] = await product(measure))
    const { viewport: v, dx, dy, overlap, parts, group, gaps } = data
    console.log(name, [data.window, v.width, v.height, dx, dy, overlap, data.percent, data.collapsed])
    assert.equal(data.count, count)
    assert.ok(Math.abs(overlap) < 1, name + ' under inspector')
    if (!manual) {
      assert.ok(Math.abs(dx) < 1 && Math.abs(dy) < 1, name + ' not centred')
      if (count) assert.ok(Math.min(...gaps) >= 14, name + ' clipped')
      else {
        assert.ok(parts.length === 3 && parts.every(n => Math.abs(n) < 1))
        assert.ok(group.width <= v.width && group.height <= v.height)
      }
    }
    if (capture) await snap('graph-' + name)
    return data
  }
  const open = async () => {
    await click(() => document.querySelector('button[aria-label="Command graph"]'))
    await until(() => !!document.querySelector('.ag-island')?.shadowRoot?.querySelector('.viewport'))
  }
  const pane = async visible => {
    if (!!(await product(measure)).side !== visible) await button('Step settings')
    assert.equal(!!(await product(measure)).side, visible)
  }
  const drag = async (x, y, dx, dy) => {
    const at = (type, delta) => ({
      type,
      button: 'left',
      clickCount: 1,
      x: Math.round(x + dx * delta),
      y: Math.round(y + dy * delta),
      modifiers: type === 'mouseMove' ? ['leftButtonDown'] : []
    })
    await input('', [at('mouseDown', 0), at('mouseMove', 0.4), at('mouseMove', 1), at('mouseUp', 1)])
    await wait(160)
  }
  const atMinimum = () => resize(670, 540)
  const normal = () => resize(1250, 820)
  await open()
  const original = await read('default', 3)
  await button('Blank')
  const empty = await read('empty', 0)
  const grip = await product(() => {
    const rect = document
      .querySelector('.ag-island')
      .shadowRoot.querySelector('[role="separator"][aria-controls="step-editor"]')
      .getBoundingClientRect()
    return [rect.x + rect.width / 2, rect.y + rect.height / 2]
  })
  await drag(...grip, -64, 0)
  const wider = await read('split', 0)
  assert.ok(wider.viewport.width + 50 < empty.viewport.width)
  await pane(false)
  await read('empty-wide', 0)
  await pane(true)
  await resize(960, 680)
  await read('resizing', 0, false, false)
  await atMinimum()
  await read('empty-small', 0)
  await pane(false)
  await read('empty-small-wide', 0)
  await button('Create first step')
  await read('one-small', 1)
  await pane(false)
  await read('one-small-wide', 1)
  await normal()
  await read('one-wide', 1)
  await pane(true)
  const one = await read('one', 1)
  await button('Zoom in')
  const zoomed = await product(measure)
  assert.ok(zoomed.world[2] > one.world[2])
  await drag(one.viewport.x + 45, one.viewport.y + 55, 42, 34)
  const manual = await read('pan', 1, true)
  assert.ok(Math.abs(manual.world[0] - one.world[0]) > 10, 'did not pan')
  await pane(false)
  await resize(1030, 710)
  const resized = await read('manual-resize', 1, true)
  assert.ok(
    manual.world.every((n, i) => Math.abs(resized.world[i] - n) < 0.1),
    'manual view reset'
  )
  await button('Fit graph')
  await read('fit', 1)
  await button('Draft and review')
  await pane(true)
  await atMinimum()
  await read('many-small', 2)
  await pane(false)
  await read('many-small-wide', 2)
  await normal()
  await pane(true)
  const multi = await read('many', 2)
  const node = await product(() => {
    const r = document
      .querySelector('.ag-island')
      .shadowRoot.querySelector('.drag-face')
      .getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })
  await drag(...node, 0, 48)
  const moved = await product(measure)
  assert.notDeepEqual(moved.layout, multi.layout)
  await button('Fit graph')
  await read('edited', 2)
  await button('Save layout')
  await until(() => !document.querySelector('.ag-island'))
  const wasCollapsed = await product(() => !!document.querySelector('[data-sidebar-collapsed]'))
  if (wasCollapsed === original.collapsed)
    await click(
      () => document.querySelector('[data-sidebar-opener]') ?? document.querySelector('[data-sidebar-toggle]')
    )
  await wait(425)
  await open()
  const reopened = await read('saved', 2)
  assert.notEqual(reopened.collapsed, original.collapsed)
  assert.deepEqual(reopened.layout, moved.layout)
  await button('Blank')
  await read('rail-empty', 0)
  await button('Create first step')
  await read('rail-one', 1)
  await atMinimum()
  await button('Blank')
  // Below 768px the native drawer masks the underlying launch button.
  // Exercise the layout behind this modal by toggling the real DSH action
  // programmatically. Do not claim that a pointer passes through the modal.
  await product(() => document.querySelector('[data-sidebar-opener]').click())
  await wait(400)
  const drawer = await read('drawer-empty', 0)
  assert.ok(drawer.drawer && !drawer.collapsed)
  await button('Create first step')
  await read('drawer-one', 1)
  await button('Draft and review')
  await read('drawer-many', 2)
  assert.equal(rows['drawer-many'].collapsed, false)
  return rows
}
