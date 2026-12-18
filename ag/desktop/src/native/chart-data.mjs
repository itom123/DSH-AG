// Accept data only. Never merge model-provided Chart.js options, callbacks,
// URLs, plugins, HTML or CSS into a live chart.
const types = new Set(['bar', 'line', 'pie', 'doughnut', 'horizontalBar', 'scatter'])
const label = (s, max = 80) =>
  typeof s === 'string' && !!s.trim() && s.length <= max && !/[\0-\x1f\x7f]/.test(s)
const number = n => Number.isFinite(n) && Math.abs(n) <= 1e15
const matches = (v, keys) =>
  v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k))

export function chartData(source) {
  if (typeof source !== 'string' || source.length > 48000) throw Error()
  const data = JSON.parse(source)
  if (
    !matches(data, ['type', 'labels', 'series', 'title', 'unit']) ||
    !types.has(data.type) ||
    (data.title !== undefined && !label(data.title, 150)) ||
    (data.unit !== undefined && !label(data.unit, 25))
  )
    throw Error()
  const { type, title, series, unit } = data
  const scatter = type === 'scatter'
  const circular = type === 'pie' || type === 'doughnut'
  if (!Array.isArray(series) || !series.length || series.length > (circular ? 1 : 8)) throw Error()
  const labels = data.labels ?? (scatter ? [] : undefined)
  if (
    !Array.isArray(labels) ||
    labels.length > (circular ? 16 : 240) ||
    (scatter ? labels.length : !labels.length) ||
    !labels.every(s => label(s))
  )
    throw Error()
  const rows = series.map(item => {
    if (
      !matches(item, ['name', 'values']) ||
      !label(item.name) ||
      !Array.isArray(item.values) ||
      !item.values.length ||
      (scatter ? item.values.length > 300 : item.values.length !== labels.length)
    )
      throw Error()
    if (scatter) {
      if (!item.values.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(number)))
        throw Error()
    } else if (
      !item.values.every(n => number(n) && (!circular || n >= 0)) ||
      (circular && !item.values.some(n => n > 0))
    )
      throw Error()
    return { name: item.name, values: item.values }
  })
  return { type, labels, series: rows, title, unit, scatter, circular }
}

export function dimensions(width, height) {
  if (![width, height].every(x => Number.isFinite(x) && x >= 1 && x <= 65536)) throw Error()
  const pixels = 14000000
  const scale = Math.min(3, 6144 / width, 6144 / height, Math.sqrt(pixels / (width * height)))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  // Preserve normal rounding unless it would exceed the canvas budget.
  return w * h <= pixels ? [w, h] : [Math.floor(width * scale), Math.floor(height * scale)]
}
