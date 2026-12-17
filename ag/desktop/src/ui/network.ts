import { modelPolicy } from '../model-policy.ts'
import { modelOptions } from '../model-options.ts'
import index from '../model-index.json' with { type: 'json' }
import { tr } from '../i18n.ts'
import type { CommandGraph, CommandNode } from '../shared.ts'
import { bounds, cardWidth as W, cardHeight as H, extent } from '../commands.ts'

export type Point = { x: number; y: number }
export type Camera = { x: number; y: number; z: number }
export const minZoom = 0.00025
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
export function fitView(nodes: CommandNode[], width: number, height: number, extra = false): Camera {
  if (!nodes.length) return { x: -width / 2, y: -height / 2, z: 1 }
  const r = bounds(nodes)
  const border = extra ? 120 : 36
  const z = clamp(
    Math.min((width - 42) / (r.width + border), (height - 34) / (r.height + border)),
    minZoom,
    1
  )
  return {
    x: (r.left + r.right) / 2 - width / (2 * z),
    y: (r.top + r.bottom) / 2 - height / (2 * z) - (extra ? 12 : 0),
    z
  }
}
export function zoomAt(c: Camera, p: Point, z: number) {
  const next = clamp(z, minZoom, 2.2)
  return { x: c.x + p.x * (1 / c.z - 1 / next), y: c.y + p.y * (1 / c.z - 1 / next), z: next }
}
export function world(c: Camera, p: Point): Point {
  return { x: c.x + p.x / c.z, y: c.y + p.y / c.z }
}
export function refineMovement(nodes: CommandNode[], delta: Point) {
  const r = bounds(nodes)
  return {
    x: clamp(Math.round(delta.x), -extent - r.left, extent - r.right + W),
    y: clamp(Math.round(delta.y), -extent - r.top, extent - r.bottom + H)
  }
}
export function intersect(a: Point, b: Point, n: CommandNode) {
  return (
    n.x + W >= Math.min(a.x, b.x) &&
    n.x <= Math.max(a.x, b.x) &&
    n.y + H >= Math.min(a.y, b.y) &&
    n.y <= Math.max(a.y, b.y)
  )
}
// The last short horizontal run keeps the point on the terminal tangent,
// even when several steep curves arrive at the same socket.
const tail = 22
export const routePoint = 'M-9 -6H-4L2 -.5V.5L-4 6H-9L-3 0Z'
export function wire(a: Point, b: Point, straight: boolean, loose = false) {
  const x = a.x + W,
    y = a.y + H / 2,
    tx = b.x,
    ty = b.y + (loose ? 0 : H / 2)
  if (straight) return 'M' + x + ' ' + y + 'L' + tx + ' ' + ty
  const end = loose ? tx + ' ' + ty : tx - tail + ' ' + ty + 'H' + tx
  if (tx <= x + (loose ? 10 : tail)) {
    const m = Math.abs(ty - y) < H + 20 ? Math.max(y, ty) + H * 0.75 : (y + ty) / 2
    return (
      'M' +
      x +
      ' ' +
      y +
      'C' +
      (x + 52) +
      ' ' +
      y +
      ' ' +
      (x + 52) +
      ' ' +
      m +
      ' ' +
      x +
      ' ' +
      m +
      'H' +
      tx +
      'C' +
      (tx - 52) +
      ' ' +
      m +
      ' ' +
      (tx - 52) +
      ' ' +
      ty +
      ' ' +
      end
    )
  }
  const span = tx - x - (loose ? 0 : tail)
  const half = Math.min(264, Math.max(40, (tx - x) * 0.47))
  const lead = loose ? half : Math.min(half, span / 2)
  const bend = loose ? tx - half : Math.max(x + lead, tx - half)
  return 'M' + x + ' ' + y + 'C' + (x + lead) + ' ' + y + ' ' + bend + ' ' + ty + ' ' + end
}

// SVG and Path2D use the same unit tangent and origin. Coalesce coincident
// arrivals after filtering, so isolation never hides a surviving edge's tip.
export function wirePoints(
  links: CommandGraph['links'],
  nodes: ReadonlyMap<string, Point>,
  straight: boolean
) {
  const tips: { x: number; y: number; dx: number; dy: number }[] = []
  const arrivals = new Map<string, Point[]>()
  for (const { from, to } of links) {
    const a = nodes.get(from),
      b = nodes.get(to)
    if (!a || !b) continue
    const vx = b.x - a.x - W,
      vy = b.y - a.y
    // Do not stamp a mark over the outlet when ports are nearly touching.
    if (!straight && vx >= 8 && vx < 32 && Math.abs(vy) <= 12) continue
    const key = b.x + ':' + b.y
    const here = arrivals.get(key)
    if (here && !straight) continue
    let dx = 1,
      dy = 0,
      inset = 16
    if (straight) {
      const distance = Math.hypot(vx, vy)
      if (!distance) continue
      dx = vx / distance
      dy = vy / distance
      // A straight return crosses both cards. Position the mark on the
      // exposed part of the line, before it disappears under the destination.
      const covered = dx > 0 ? 0 : Math.min(W / Math.abs(dx), H / 2 / Math.abs(dy))
      if (distance - 2 * covered < 32) continue
      inset += covered
    }
    const x = b.x - dx * inset,
      y = b.y + H / 2 - dy * inset
    if (here?.some(p => Math.hypot(x - p.x, y - p.y) < 16)) continue
    const tip = { x, y, dx, dy }
    tips.push(tip)
    if (here) here.push(tip)
    else arrivals.set(key, [tip])
  }
  return tips
}
export function miniGeometry(g: CommandGraph, width: number, height: number) {
  const r = bounds(g.nodes),
    scale = Math.min((width - 16) / Math.max(1, r.width), (height - 16) / Math.max(1, r.height))
  return { x: (width / scale - r.width) / 2 - r.left, y: (height / scale - r.height) / 2 - r.top, scale }
}
// Classification for display only. A model's colour must not change when
// its billing group, the order of the directory or the run status changes.
export const graphPalette = [
  { name: 'OpenAI', fill: '#2a9d8f', ink: '#000000' },
  { name: 'Anthropic', fill: '#f9a03f', ink: '#000000' },
  { name: 'DeepSeek', fill: '#6a4c93', ink: '#ffffff' },
  { name: 'Moonshot', fill: '#e84a5f', ink: '#000000' },
  { name: 'JEV', fill: '#424852', ink: '#ffffff' },
  { name: 'Google', fill: '#3f70af', ink: '#ffffff' },
  { name: 'Qwen', fill: '#b2bf61', ink: '#000000' }
] as const
const neutral = {
  get name() {
    return tr('其他模型')
  },
  fill: '#a1a1a1',
  ink: '#000000'
} as const
// History can contain arbitrary aliases. Only a literal reference ID has a
// known family. Cache bounded presentation data, never a catalogue or route.
const captions = new Map<string, { name: string; family: string }>()
function caption(id: string) {
  if (!Object.hasOwn(index, id)) return
  if (!captions.has(id)) {
    const prior = modelOptions([], 'graph', id).retained
    captions.set(id, {
      name: prior?.name ?? id,
      family: prior && prior.brandKey !== 'other' ? prior.brandName : modelPolicy(id).family
    })
  }
  return captions.get(id)
}
export function graphModelName(model: string) {
  return caption(model)?.name ?? model
}
export function modelFamily(model: string) {
  const family = caption(model)?.family
  return graphPalette.find(entry => entry.name === family) ?? neutral
}

export function laneColor(id: number) {
  return ['var(--ag-zone-connect)', 'var(--ag-zone-apps)', 'var(--ag-zone-observe)', 'var(--ag-zone-money)'][
    Math.abs(id) % 4
  ]
}

// Keep only edges internal to a saved selection. A library entry never
// retains a link into a different conversation or inherits a prompt.
export function selectedGraph(graph: CommandGraph, ids: Set<string>): CommandGraph {
  const nodes = graph.nodes.filter(n => ids.has(n.id))
  const links = graph.links.filter(e => ids.has(e.from) && ids.has(e.to))
  return {
    nodes: nodes.map(n => ({ ...n })),
    links: links.map(e => ({ ...e })),
    ...(graph.separate ? { separate: true as const } : {})
  }
}

export function copyNodes(graph: CommandGraph, ids: Set<string>, maxNodes: number, maxLinks: number) {
  return placeGraph(graph, selectedGraph(graph, ids), maxNodes, maxLinks, true)
}

// Clone into fresh IDs, map any colliding group names and shift the whole
// selection as a unit. A failed placement changes neither of the source maps.
export function placeGraph(
  graph: CommandGraph,
  source: CommandGraph,
  maxNodes: number,
  maxLinks: number,
  duplicate = false
) {
  const { nodes, links } = source
  if (
    !nodes.length ||
    nodes.length + graph.nodes.length > maxNodes ||
    links.length + graph.links.length > maxLinks
  )
    return
  const named = new Set(graph.nodes.map(n => n.box)),
    names = new Map<string, string>()
  for (const node of nodes) {
    const name = node.box
    if (!name || names.has(name)) continue
    let suffix = 2
    let alias = !duplicate && !named.has(name) ? name : name.slice(0, 40) + ' · ' + suffix
    while (named.has(alias)) alias = name.slice(0, 40) + ' · ' + ++suffix
    names.set(name, alias)
    named.add(alias)
  }
  const rect = bounds(nodes),
    all = bounds(graph.nodes)
  const step = (distance: number) => Math.ceil(distance / 16) * 16
  const candidates = [
    ...(!duplicate ? [{ x: 0, y: 0 }] : []),
    { x: 0, y: step(rect.height + 96) },
    { x: 0, y: step(all.bottom - rect.top + 96) },
    { x: step(all.right - rect.left + 80), y: 0 },
    { x: 0, y: -step(rect.bottom - all.top + 96) },
    { x: -step(rect.right - all.left + 80), y: 0 }
  ]
  const shift = candidates.find(s => {
    if (
      rect.left + s.x < -extent ||
      rect.right + s.x - W > extent ||
      rect.top + s.y < -extent ||
      rect.bottom + s.y - H > extent
    )
      return false
    return !graph.nodes.some(
      n =>
        n.x + W + 32 > rect.left + s.x &&
        n.x < rect.right + s.x + 32 &&
        n.y + H + 80 > rect.top + s.y &&
        n.y < rect.bottom + s.y + 80
    )
  })
  if (!shift) return
  const newIds = new Map(nodes.map(n => [n.id, crypto.randomUUID()]))
  return {
    nodes: nodes.map(n => ({
      ...n,
      id: newIds.get(n.id)!,
      x: n.x + shift.x,
      y: n.y + shift.y,
      label: duplicate ? n.label.slice(0, 44) + tr(' 副本') : n.label,
      ...(n.box ? { box: names.get(n.box) } : {})
    })),
    links: links.map(e => ({ from: newIds.get(e.from)!, to: newIds.get(e.to)! }))
  }
}
export function alignNodes(rows: CommandNode[], axis: 'x' | 'y', distribute: boolean) {
  if (rows.length < 2) return
  const sorted = rows.slice().sort((a, b) => a[axis] - b[axis])
  const low = sorted[0][axis],
    high = sorted.at(-1)![axis]
  const spacing = distribute ? Math.max((high - low) / (rows.length - 1), axis === 'x' ? 272 : 176) : 0
  const first = Math.min(low, extent - Math.round(spacing * (rows.length - 1)))
  sorted.forEach((n, i) => {
    n[axis] = first + Math.round(i * spacing)
  })
}
