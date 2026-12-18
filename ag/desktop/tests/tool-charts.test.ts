import assert from 'node:assert/strict'
import test from 'node:test'

const source = '../src/native/chart-data.mjs'
const { chartData, dimensions } = await import(source)
const base = { type: 'bar', labels: ['A', 'B'], series: [{ name: 'Value', values: [1, 2] }] }
const query = (o: unknown) => chartData(JSON.stringify(o))

test('charts use a fixed data schema and preserve numeric values without interpreting style, HTML or code', () => {
  for (const type of ['bar', 'horizontalBar', 'line', 'pie', 'doughnut']) {
    const result = query({ ...base, type, title: 'Exhibition', unit: 'visits' })
    assert.equal(result.type, type)
    assert.deepEqual(result.series, base.series)
    assert.equal(result.unit, 'visits')
    assert.equal(result.circular, ['pie', 'doughnut'].includes(type))
  }
  const result = query({
    type: 'scatter',
    series: [
      {
        name: 'Input',
        values: [
          [1, 2],
          [2, 0],
          [4, -2]
        ]
      }
    ]
  })
  assert.equal(result.scatter, true)
  assert.equal(result.series[0].values[2][1], -2)
  for (const item of [
    null,
    [],
    { ...base, type: 'graph' },
    { ...base, options: { animation: true } },
    { ...base, labels: ['A'] },
    { ...base, labels: [1, 2] },
    { ...base, labels: ['', '\n'] },
    { ...base, series: [{ ...base.series[0], url: 'https://example.invalid' }] },
    { ...base, type: 'scatter' },
    { ...base, type: 'pie', series: [...base.series, ...base.series] },
    { ...base, type: 'doughnut', series: [{ name: 'A', values: [0, 0] }] },
    { ...base, type: 'pie', series: [{ name: 'A', values: [-1, 2] }] },
    { ...base, series: [{ name: 'A', values: ['1', 2] }] },
    { ...base, series: [{ name: 'A', values: [null, 2] }] },
    { ...base, series: [{ name: 'A', values: [1e16, 3] }] },
    { ...base, title: 'a'.repeat(151) },
    { ...base, series: Array(9).fill(base.series[0]) },
    { type: 'scatter', series: [{ name: 'A', values: [[0]] }] },
    { type: 'scatter', series: [{ name: 'A', values: Array(301).fill([1, 2]) }] },
    { type: 'bar', labels: Array(241).fill('a'), series: [{ name: 'A', values: Array(241).fill(3) }] }
  ])
    assert.throws(() => query(item))
  assert.throws(() => chartData('{'))
  assert.throws(() => chartData(' '.repeat(48001)))
  assert.throws(() =>
    chartData('{"__proto__":{},"type":"line","labels":["A"],"series":[{"name":"A","values":[1]}]}')
  )
})
test('raster exports are bounded even when an enormous diagram or a thin SVG is submitted', () => {
  for (const [w, h] of [
    [1, 1],
    [32, 1400],
    [820, 780],
    [65536, 4],
    [1, 65536],
    [65536, 65536],
    [60000, 50000],
    [50000, 60000],
    [65535.75, 42117.25],
    [7845, 5521]
  ]) {
    const [x, y] = dimensions(w, h)
    assert.ok(x >= 1 && x <= 6144 && y >= 1 && y <= 6144)
    assert.ok(Number.isInteger(x) && Number.isInteger(y) && x * y <= 14000000)
    assert.deepEqual(dimensions(h, w), [y, x])
  }
  for (const n of [0, NaN, 1e9, Infinity, 65537, -1, 0.5, '100%', null]) assert.throws(() => dimensions(n, 1))
})
