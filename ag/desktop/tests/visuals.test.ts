import test from 'node:test'
import assert from 'node:assert/strict'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import MarkdownText from '../src/ui/MarkdownText.ts'
import { bars, chartFor, diagramFor } from '../src/visuals.ts'
import { printable } from '../src/main/print.ts'

const render = (text: string) => renderToString(h(MarkdownText, { text }))
const flow = (code: string) => ['```mermaid', code, '```'].join('\n')
const table = '| 类别 | 变化 | 百分比 |\n| --- | ---: | ---: |\n| 设计 | -5 | 16.0% |\n| 研究 | 15 | 54% |'

test('a chart reads whole columns of comparable numbers and preserves signs, zeros and units', () => {
  const graph = chartFor(
    ['项目', '结余', '变化', '备注'],
    [
      ['教育', '£0.00', '-5%', '待查'],
      ['设计', '£125.65', '+15%', '已确认']
    ]
  )
  assert.deepEqual(
    graph?.series.map(s => s.title),
    ['结余', '变化']
  )
  assert.equal(graph?.series[0].rows[0].display, '£0.00')
  const completion = chartFor(
    ['组别', '进度'],
    [
      ['A', '65%'],
      ['B', '80%']
    ]
  )
  assert.deepEqual(
    bars(completion!.series[0].rows).items.map(i => i.width),
    [65, 80]
  )
  const signed = bars(graph!.series[1].rows)
  assert.equal(signed.zero, 25)
  assert.deepEqual(
    signed.items.map(r => [r.left, r.width, r.display]),
    [
      [0, 25, '-5%'],
      [25, 75, '+15%']
    ]
  )
  const flat = bars(graph!.series[0].rows.map(r => ({ ...r, value: 0 })))
  assert.ok(flat.items.every(b => b.width === 0 && b.left === 0))
  const losses = bars(graph!.series[0].rows.map(r => ({ ...r, value: -3 })))
  assert.equal(losses.zero, 100)
})

test('ambiguous values and excessive data never yield a partial chart series', () => {
  for (const bad of [
    '1,400',
    'May',
    'NaN',
    '',
    '£3',
    '$5%',
    '1e5',
    '4%',
    '2025-08',
    '010',
    '10/1',
    '</svg>',
    '0.1234567'
  ]) {
    assert.equal(
      chartFor(
        ['item', 'n'],
        [
          ['A', '3'],
          ['B', bad]
        ]
      ),
      undefined
    )
  }
  assert.equal(
    chartFor(
      ['item', 'n'],
      [
        ['A', '3'],
        ['A', '5']
      ]
    ),
    undefined
  )
  assert.equal(
    chartFor(
      ['item', 'n'],
      Array.from({ length: 37 }, (_, i) => [String(i), '5'])
    ),
    undefined
  )
})

test('flowchart projection retains every node and every edge in the source', async () => {
  const graph = 'flowchart TD\nA[收集资料] --> B[初稿]\nA --> C[核查]\nB --> D[交付]\nC --> D'
  const layout = diagramFor(graph)
  assert.ok(layout && !layout.across)
  assert.deepEqual(
    layout.nodes.map(n => n.label),
    ['收集资料', '初稿', '核查', '交付']
  )
  assert.equal(layout.links.length, 4)
  assert.ok(layout.links.every(e => e.from.y < e.to.y))
  assert.ok(diagramFor('graph LR; A --> B --> C')?.across)
  const view = await render(flow(graph))
  assert.match(view, /role="img"/)
  assert.match(view, /收集资料 → 初稿/)
  assert.doesNotMatch(view, /<pre>/)
})

test('uncertain diagrams, optional directives and active content stay inert in full', async () => {
  for (const code of [
    'A-->B\nB-->A',
    'A-->B\nA-->C\nB-->C',
    'A-->B\nclick A "https://example.test"',
    'A[<img src=x>]-->B',
    'A-->B\nstyle B fill:red',
    'A-.->B',
    'A-->A',
    'A-->B\nA-->B',
    'A-->B-->C\nA[标题]-->D\nA[替换]-->E',
    Array.from({ length: 13 }, (_, i) => 'n' + i).join('-->')
  ]) {
    const text = 'flowchart TD\n' + code
    assert.equal(diagramFor(text), undefined)
    const view = await render(flow(text))
    assert.match(view, /<pre>/)
    assert.doesNotMatch(view, /<(?:svg|img|iframe|a|button|script)[ />]/)
  }
})

test('table is the initial view and print/export stays passive and source-preserving', async () => {
  const chat = await render(table)
  assert.match(chat, /<table>/)
  assert.match(chat, /图表/)
  assert.doesNotMatch(chat, /bar-track/)
  const doc = printable(table + '\n\n' + flow('flowchart LR\nA --> B'))
  assert.match(doc, /<table>/)
  assert.match(doc, /16\.0%/)
  assert.match(doc, /A --&gt; B/)
  assert.doesNotMatch(doc, /<(?:button|svg|select|script|iframe)[ />]/)
})
