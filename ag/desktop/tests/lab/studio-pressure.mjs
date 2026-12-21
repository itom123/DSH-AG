// The real isolated Electron profile and packaged plugin, including encrypted
// preference IPC, live editor, filtering, renderer and execution snapshot.
// Never run a stress graph against a model. The transport must remain idle.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, scenarios } from '../topologies.ts'

export async function pressure({ product, app, tab, capture, output, graphSteps }) {
  const apply = graph =>
    app.evaluate(({ BrowserWindow }, graph) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      return wc.executeJavaScript(
        'window.__AG_PRODUCT__.save(window.testConversation,' + JSON.stringify(graph) + ')'
      )
    }, graph)
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.webContents.setBackgroundThrottling(false)
    win.contentView.children[0].webContents.setBackgroundThrottling(false)
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.setSkipTaskbar(true)
    win.showInactive()
  })
  const count = graphSteps.length
  const base = await product(async () => {
    const api = window.__AG_PRODUCT__
    const id = window.testConversation
    const settings = (await api.session(id)).result
    const trace = (await api.trace(id, true)).result
    return { graph: settings.graph, command: trace.summary.command, steps: trace.flow.stages.length }
  })
  assert.equal(base.steps, 2)
  const results = []
  for (const kind of scenarios) {
    const graph = fixture(kind)
    for (const [i, node] of graph.nodes.entries()) {
      node.wallet = kind !== 'single' && i % 4 === 1 ? 2 : 1
      node.model =
        node.wallet === 2 ? 'gpt-only' : ['gpt-contract', 'deepseek-contract', 'claude-contract'][i % 3]
    }
    const changed = await apply(graph)
    assert.equal(changed.error, undefined)
    const record = await product(async () => {
      const api = window.__AG_PRODUCT__,
        id = window.testConversation
      const { graph } = (await api.session(id)).result
      const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve))
      const start = performance.now()
      document.querySelector('[aria-label="指挥画布"]').click()
      const surface = () => document.querySelector('.ag-island')?.shadowRoot
      while (
        !surface()?.querySelector('.command-editor[open] .viewport') &&
        performance.now() - start < 10000
      )
        await new Promise(resolve => setTimeout(resolve, 12))
      const root = surface()
      await nextFrame()
      await nextFrame()
      const opened = performance.now() - start
      const viewport = root.querySelector('.viewport')
      const footer = root.querySelector('footer .status b')?.textContent
      const frame = viewport.getBoundingClientRect(),
        x = frame.left + frame.width * 0.5,
        y = frame.top + frame.height * 0.5
      const visible = () => root.querySelectorAll('[data-node]').length
      const cards = [visible()],
        periods = []
      let last = performance.now()
      const initial = root.querySelector('.plane').style.transform
      for (let i = 0; i < 24; i++) {
        viewport.dispatchEvent(
          new WheelEvent('wheel', {
            clientX: x,
            clientY: y,
            deltaY: i < 18 ? -110 : 80,
            bubbles: true,
            cancelable: true
          })
        )
        await nextFrame()
        const now = performance.now()
        if (i > 1) periods.push(now - last)
        last = now
        cards.push(visible())
      }
      const moved = root.querySelector('.plane').style.transform !== initial
      root.querySelector('[aria-label="适应画布"]').click()
      await nextFrame()
      const dialog = root.querySelector('.command-editor')
      const overflows = dialog.scrollWidth > dialog.clientWidth + 2
      const raster = root.querySelector('.network-raster')
      const { data } = raster.getContext('2d').getImageData(0, 0, raster.width, raster.height)
      const faces = [0x2a9d8f, 0x6a4c93, 0xf9a03f]
      const pixels = [0, 0, 0]
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 255) continue
        const index = faces.indexOf((data[i] << 16) + (data[i + 1] << 8) + data[i + 2])
        if (index >= 0) pixels[index]++
      }
      const trace = (await api.trace(id, true)).result
      return {
        pixels,
        visibility: document.visibilityState,
        vertices: graph.nodes.length,
        links: graph.links.length,
        footer,
        opened: Math.round(opened),
        p95: Math.round(periods.sort((a, b) => a - b)[Math.ceil(periods.length * 0.95) - 1]),
        overflows,
        visibleCards: Math.max(...cards),
        moved,
        command: trace.summary.command,
        stages: trace.flow.stages.length
      }
    })
    assert.equal(record.command, base.command)
    delete record.command
    console.log('Native graph', kind, record)
    assert.equal(record.vertices, 512)
    assert.equal(record.links, graph.links.length)
    assert.equal(record.footer, record.vertices + ' 步 · ' + record.links + ' 条连线')
    assert.ok(record.moved && record.opened < 6000 && record.p95 < 100 && !record.overflows)
    assert.equal(record.stages, 2)
    if (kind === 'dense' || kind === 'weave') {
      assert.ok(
        record.pixels.every(count => count > 100),
        'all three providers painted as solid nodes'
      )
      await tab.waitForTimeout(320)
      await capture('studio-' + kind)
    }
    await product(() =>
      document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="关闭画布"]').click()
    )
    await tab.waitForTimeout(100)
    assert.ok(await product(() => !document.querySelector('.ag-island')))
    results.push({ kind, ...record })
  }
  assert.ok((await apply({ ...base.graph, nodes: base.graph.nodes.map(n => ({ ...n, wallet: 404 })) })).error)
  assert.equal((await apply(base.graph)).error, undefined)
  assert.equal(graphSteps.length, count)
  await writeFile(
    join(output, 'editor-pressure.json'),
    JSON.stringify(
      { runtime: !!process.env.AG_SHIPPED, requests: 0, retainsSnapshot: true, results },
      null,
      2
    ) + '\n'
  )
}
