// Passive projections of already-visible text. No execution, external data
// or model-supplied attributes. Unsupported input uses its original view.
type Point = { label: string; display: string; value: number }
export type Series = { title: string; rows: Point[] }
export type Chart = { kind: 'chart'; category: string; series: Series[] }
type Box = { id: string; label: string; x: number; y: number }
export type Diagram = {
  kind: 'diagram'
  nodes: Box[]
  links: { from: Box; to: Box }[]
  across: boolean
  width: number
  height: number
}
export type Visual = Chart | Diagram

function numberCell(value: string) {
  // Keep the original representation next to the bar. Ambiguous locale
  // formats, dates, and mixed units stay in the table.
  const match = /^([-+−]?)([$£€¥￥]?)(0|[1-9]\d{0,11})(\.\d{1,6})?([%％]?)$/u.exec(value)
  if (!match || (match[2] && match[5])) return
  const number = Number((match[1] === '−' ? '-' : match[1]) + match[3] + (match[4] ?? ''))
  if (!Number.isFinite(number) || (match[3] + (match[4] ?? '')).replace('.', '').length > 15) return
  return { value: number, unit: match[2] + match[5] }
}

export function chartFor(header: string[], values: string[][]): Chart | undefined {
  if (header.length < 2 || header.length > 10 || values.length < 2 || values.length > 36) return
  if (values.some(r => r.length !== header.length)) return
  const titles = header.map(t => t.trim())
  const labels = values.map(r => r[0].trim())
  if ([...titles, ...labels].some(v => !v || v.length > 64 || /[<>\r\n]/.test(v))) return
  if (new Set(labels).size !== labels.length || new Set(titles).size !== titles.length) return
  const series: Series[] = []
  for (let col = 1; col < header.length; col++) {
    const rows: Point[] = []
    let unit: string | undefined
    for (const [index, row] of values.entries()) {
      const display = row[col].trim()
      const n = numberCell(display)
      if (!n || (unit !== undefined && unit !== n.unit)) break
      unit = n.unit
      rows.push({ label: labels[index], display, value: n.value })
    }
    if (rows.length === values.length) series.push({ title: titles[col], rows })
  }
  if (series.length) return { kind: 'chart', category: titles[0], series }
}

export function bars(rows: Point[]) {
  const min = Math.min(0, ...rows.map(r => r.value))
  const percent = min === 0 && rows.every(r => /[%％]$/.test(r.display) && r.value <= 100)
  const max = percent ? 100 : Math.max(0, ...rows.map(r => r.value))
  const range = max - min || 1
  const zero = min === 0 ? 0 : (-min / range) * 100
  return {
    zero,
    items: rows.map(row => ({
      ...row,
      left: ((Math.min(0, row.value) - min) / range) * 100,
      width: (Math.abs(row.value) / range) * 100
    }))
  }
}

export const nodeWidth = 152
export const nodeHeight = 76
// A small Mermaid flowchart subset. One plain edge chain per statement.
// Only adjacent ranks. Cycles, styling, and all other directives fall back
// to source in full, never a misleading partial layout.
export function diagramFor(code: string): Diagram | undefined {
  if (code.length > 2400 || /[<>&%{}()|\x00-\x08\x0e-\x1f]/u.test(code.replaceAll('-->', ''))) return
  const statements = code
    .split(/[\n;]/)
    .map(s => s.trim())
    .filter(Boolean)
  const mode = /^(?:flowchart|graph)\s+(LR|TD|TB)$/i.exec(statements.shift() ?? '')
  if (!mode || !statements.length || statements.length > 24) return
  const across = mode[1].toUpperCase() === 'LR'
  const nodes = new Map<string, string>()
  const edges: { from: string; to: string }[] = []
  for (const statement of statements) {
    const parts = statement.split('-->')
    if (parts.length < 2 || parts.length > 12) return
    let previous: string | undefined
    for (const part of parts) {
      const match = /^([A-Za-z][A-Za-z0-9_]{0,15})(?:\[([^\[\]\r\n]{1,27})\])?$/u.exec(part.trim())
      if (!match) return
      const [, id, raw] = match
      const title = raw?.trim().replace(/^"([^"]+)"$/u, '$1')
      if (raw !== undefined && (!title || title.includes('"'))) return
      if (title && nodes.get(id) && nodes.get(id) !== title) return
      nodes.set(id, title || nodes.get(id) || '')
      if (previous) {
        if (previous === id || edges.some(e => e.from === previous && e.to === id)) return
        edges.push({ from: previous, to: id })
      }
      previous = id
    }
  }
  if (nodes.size > 12 || edges.length > 16) return
  const levels = new Map<string, number>()
  const ranks: string[][] = []
  while (levels.size < nodes.size) {
    const next = [...nodes.keys()].filter(
      id => !levels.has(id) && edges.every(e => e.to !== id || levels.has(e.from))
    )
    if (!next.length || next.length > 4) return
    for (const id of next) levels.set(id, ranks.length)
    ranks.push(next)
  }
  if (edges.some(e => levels.get(e.to) !== levels.get(e.from)! + 1)) return
  const breadth = Math.max(...ranks.map(r => r.length))
  const dx = nodeWidth + (across ? 52 : 18),
    dy = nodeHeight + (across ? 14 : 42)
  const boxes = new Map<string, Box>()
  for (const [rank, ids] of ranks.entries()) {
    for (const [i, id] of ids.entries()) {
      const cross = (breadth - ids.length) / 2 + i
      const x = 10 + (across ? rank : cross) * dx
      const y = 10 + (across ? cross : rank) * dy
      boxes.set(id, { id, label: nodes.get(id) || id, x, y })
    }
  }
  return {
    kind: 'diagram',
    across,
    nodes: [...boxes.values()],
    links: edges.map(e => ({ from: boxes.get(e.from)!, to: boxes.get(e.to)! })),
    width: 20 + nodeWidth + ((across ? ranks.length : breadth) - 1) * dx,
    height: 20 + nodeHeight + ((across ? breadth : ranks.length) - 1) * dy
  }
}
