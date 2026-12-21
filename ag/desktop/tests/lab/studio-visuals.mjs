import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile, readFile } from 'node:fs/promises'
import { reply, interaction } from './studio-media.mjs'

const fence = (lang, src) => '\n\n```' + lang + '\n' + src + '\n```\n\n'
const graph =
  'flowchart LR\n  A[Field notes] --> B[Catalogue]\n  B --> C{Rights}\n  C -->|Public| D[Exhibition]\n  C -->|Private| E[Research archive]'
const sample = {
  title: 'Studio visits by month',
  type: 'bar',
  unit: 'Visits',
  labels: ['Sep', 'Oct', 'Nov', 'Dec'],
  series: [
    { name: 'Workshop', values: [31, 23, 40, 34] },
    { name: 'Archive', values: [18, 26, 24, 28] }
  ]
}
const vector =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 84"><rect x="1" y="1" width="477" height="81" fill="#f3f5f4"/><rect width="84" height="84" fill="#007366"/><text x="106" y="51" font-size="21" fill="#233232">Archive • Exhibition</text></svg>'
const more = [
  'sequenceDiagram\n  participant Studio\n  participant Archive\n  Studio->>Archive: Index assets\n  Archive-->>Studio: Issue receipt',
  'classDiagram\n  Asset <|-- Photograph\n  Asset : +id',
  'erDiagram\n  PROJECT ||--o{ ARTWORK : owns',
  'stateDiagram-v2\n  [*] --> Draft\n  Draft --> Review\n  Review --> [*]',
  'xychart-beta\n  title "Visits"\n  x-axis [Oct, Nov, Dec]\n  y-axis "Visits" 0 --> 50\n  bar [23, 40, 34]'
]
export async function fixture() {}
export async function respond(req, res, events) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  const title = !body.tools?.length
  const n = events.filter(x => !x.title).length
  events.push({
    title,
    step: n,
    tools: body.tools?.length ?? 0,
    visualHelp: JSON.stringify(body.messages).includes('AG_> supports inline visuals')
  })
  const outputs = [
    'Each item has one review point before it enters either collection.' + fence('mermaid', graph),
    'The workshop peaked in November at 40 visits.' + fence('chart', JSON.stringify(sample)),
    'Local artwork' +
      fence('svg', vector) +
      'Two unsupported snippets' +
      fence('mermaid', 'flowchart LR\nA --> B\nclick A "https://example.invalid/unsafe"') +
      fence(
        'svg',
        '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__shouldNeverRun=true" width="10" height="10"></svg>'
      ),
    ...more.map(s => fence('mermaid', s))
  ]
  return reply(res, body, title ? 'Studio research' : (outputs[n] ?? 'Done'))
}
export async function exercise(args) {
  const { app, product, tab, output, folder, english } = args
  const { post, until, snap } = interaction(args)
  // Direct approved saves to the isolated test folder. Never open a save
  // sheet or write to a user's Downloads directory on either desktop.
  await app.evaluate(({ BrowserWindow }, base) => {
    const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
    wc.session.on('will-download', (event, item) => {
      const name = item.getFilename()
      if (!/^AG-(?:diagram|chart)\.(?:png|svg)$/.test(name)) return event.preventDefault()
      item.setSavePath(base + '/' + name)
    })
  }, folder)
  const check = async (lang, n = 1) => {
    await until(() => document.querySelector('.ag-visual:last-of-type[data-ready]') != null)
    for (let i = 0; i < 85; i++) {
      const state = await product(() =>
        Array.from(document.querySelectorAll('.ag-visual'), e => [e.dataset.visual, e.dataset.ready])
      )
      const records = state.filter(s => s[0] === lang)
      if (records[n - 1]?.[1] === 'yes') return
      if (records[n - 1]?.[1] === 'error') {
        console.log('Could not render', lang, n, state)
        await snap('error')
        throw Error('Visual render failed')
      }
      await tab.waitForTimeout(150)
    }
    throw Error('Missing diagram ' + lang + ' ' + n)
  }
  const files = []
  async function save(name) {
    const path = join(folder, 'AG-' + name)
    for (let i = 0; i < 70; i++) {
      const bytes = await readFile(path).catch(() => null)
      if (bytes?.length > 220) {
        if (name.endsWith('.png')) {
          assert.equal(bytes.readUInt32BE(0), 0x89504e47)
          files.push({ name, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) })
        } else {
          assert.match(bytes.toString(), /<svg /)
          assert.doesNotMatch(bytes.toString(), /@import|fonts\.google|<script|javascript:|<foreignObject/i)
          files.push({ name, offline: true })
        }
        return
      }
      await tab.waitForTimeout(110)
    }
    throw Error('Download not found ' + name)
  }
  await post('Map the review process, including both public and private outputs.')
  await check('mermaid')
  await snap('diagram')
  await product(() => document.querySelector('.ag-visual .ag-visual-actions button').click())
  await until(() => !!document.querySelector('dialog.ag-visual-zoom[open] img'))
  await snap('diagram-zoom')
  await product(() => document.querySelector('.ag-visual-zoom .ag-visual-bar button:last-of-type').click())
  await product(() => document.querySelector('.ag-visual-actions button:nth-child(2)').click())
  await save('diagram.png')
  await product(() => document.querySelector('.ag-visual-actions button:nth-child(3)').click())
  await save('diagram.svg')
  await product(() => document.querySelector('.ag-visual-bar>button:nth-of-type(2)').click())
  await until(() => document.querySelector('.ag-visual')?.textContent.includes('flowchart LR'))
  await product(() => document.querySelector('.ag-visual-bar>button').click())
  await post('Compare workshop and archive visits across the four months.')
  await check('chart')
  await snap('chart')
  await product(() =>
    document.querySelector('[data-visual=chart] .ag-visual-actions button:nth-child(2)').click()
  )
  await save('chart.png')
  await product(() =>
    document.querySelector('[data-visual=chart] .ag-visual-bar>button:nth-of-type(2)').click()
  )
  await until(() => document.querySelector('.ag-visual-grid')?.innerText.includes('40'))
  await snap('chart-table')
  await post('Preview the static sign and show the source if anything is unsupported.')
  await check('svg')
  await until(() => document.querySelectorAll('.ag-visual[data-ready=error]').length === 2)
  assert.equal(await product(() => !!window.__shouldNeverRun), false)
  await snap('safety')
  for (const [i, type] of ['sequence', 'class', 'er', 'state', 'xy'].entries()) {
    await post('Show the ' + type + ' view.')
    await check('mermaid', i + 3)
    await snap('diagram-' + type)
  }
  assert.ok(files.every(x => x.offline || (x.width > 300 && x.height > 100)))
  const guided = args.graphSteps.filter(x => !x.title && x.visualHelp).length
  assert.ok(guided >= 8)
  const report = {
    platform: process.platform,
    english,
    guided,
    mermaid: 6,
    chart: 1,
    svg: 1,
    blocked: 2,
    files
  }
  await writeFile(join(output, (english ? 'en-' : '') + 'tools-visual.json'), JSON.stringify(report))
  console.log('Chart and diagram delivery OK', report)
}
