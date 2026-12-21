<script setup lang="ts">
import { tr } from '../i18n.ts'

import { computed, onMounted, onUnmounted, ref, watchPostEffect } from 'vue'
import { bounds, cardWidth as W, cardHeight as H } from '../commands.ts'
import type { CommandGraph, CommandNode } from '../shared.ts'
import type { StatusMap } from './execution.ts'
import { modelFamily, wire, routePoint, wirePoints, type Camera } from './network.ts'

const props = defineProps<{
  graph: CommandGraph
  nodes: Map<string, CommandNode>
  statuses?: StatusMap
  selection: Set<string>
  straight: boolean
  compact: boolean
  moving: boolean
  isolate: boolean
  adjacent: Set<string>
  camera: Camera
  width: number
  height: number
}>()
const surface = ref<HTMLCanvasElement>()
const forced = window.matchMedia('(forced-colors: active)')
const styleRevision = ref(0)
const colors = computed(() => {
  void styleRevision.value
  const css = getComputedStyle(surface.value ?? document.documentElement)
  const read = (key: string) => css.getPropertyValue('--' + key).trim()
  return {
    text: read('ag-ink'),
    paper: read('ag-paper'),
    muted: read('muted'),
    inbound: read('ag-zone-connect'),
    outbound: read('ag-zone-observe'),
    active: read('ag-good-ink'),
    failed: read('ag-crit-ink'),
    forced: forced.matches,
    font: read('ag-font')
  }
})
const changes = new MutationObserver(() => styleRevision.value++)
const resized = () => styleRevision.value++
onMounted(() => {
  const root = surface.value?.getRootNode()
  const filters = { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] }
  changes.observe(document.documentElement, filters)
  if (root instanceof ShadowRoot) changes.observe(root.host, filters)
  forced.addEventListener('change', resized)
  window.addEventListener('resize', resized)
  document.fonts.ready.then(resized)
})
onUnmounted(() => {
  changes.disconnect()
  forced.removeEventListener('change', resized)
  window.removeEventListener('resize', resized)
})

// Retain quiet routes in world space while an editor drags the active
// selection. The cache is independent of camera, DPI and transient positions.
const routes = computed(() => {
  const base: string[] = [],
    live: CommandGraph['links'] = []
  const points = new Map(props.graph.nodes.map(n => [n.id, n]))
  for (const { from, to } of props.graph.links) {
    if (props.selection.has(from) || props.selection.has(to)) live.push({ from, to })
    else base.push(wire(points.get(from)!, points.get(to)!, props.straight))
  }
  return { base: new Path2D(base.join('')), live, baseCount: base.length }
})
const live = computed(() => {
  const prior: string[] = [],
    next: string[] = []
  for (const { from, to } of routes.value.live) {
    const a = props.nodes.get(from),
      b = props.nodes.get(to)
    if (a && b) (props.selection.has(to) ? prior : next).push(wire(a, b, props.straight))
  }
  return { prior: new Path2D(prior.join('')), next: new Path2D(next.join('')) }
})
// One cached fill, independent of the camera. At high density keep only
// the salient routes marked while the rest of the graph recedes.
const tips = computed(() => {
  const paths = new Path2D(),
    mark = new Path2D(routePoint)
  const focused = props.isolate || (props.graph.links.length > 500 && props.selection.size > 0)
  const links = focused ? routes.value.live : props.graph.links
  for (const { x, y, dx, dy } of wirePoints(links, props.nodes, props.straight)) {
    paths.addPath(mark, { a: dx, b: dy, c: -dy, d: dx, e: x, f: y })
  }
  return paths
})
// At overview scale, bound the backing store to 1920 × 1080. Very long
// diagrams and close inspection retain vector precision.
const backdrop = computed(() => {
  if (routes.value.baseCount < 520) return
  const r = bounds(props.graph.nodes)
  const x = r.left - 96,
    y = r.top - 96,
    w = r.width + 192,
    h = r.height + 192
  const k = Math.min(1920 / w, 1080 / h, 1)
  if (k < 0.07) return
  const image = new OffscreenCanvas(Math.floor(w * k), Math.floor(h * k))
  const ctx = image.getContext('2d')
  if (!ctx) return
  ctx.setTransform(k, 0, 0, k, -x * k, -y * k)
  ctx.lineWidth = 0.98 / k
  ctx.strokeStyle = colors.value.muted
  ctx.stroke(routes.value.base)
  return { image, x, y, w: image.width / k, h: image.height / k }
})
const captions = computed(
  () =>
    new Map(
      props.graph.nodes.map((n, i) => [
        n.id,
        { family: modelFamily(n.model), order: String(i + 1).padStart(2, '0') }
      ])
    )
)
function render(el: HTMLCanvasElement) {
  const ctx = el.getContext('2d')
  const c = colors.value,
    { x, y, z } = props.camera
  if (!ctx || !props.width || !props.height) return
  const ratio = Math.min(devicePixelRatio, 2)
  const width = Math.round(props.width * ratio),
    height = Math.round(props.height * ratio)
  if (el.width !== width) el.width = width
  if (el.height !== height) el.height = height
  ctx.resetTransform()
  ctx.clearRect(0, 0, width, height)
  ctx.setTransform(z * ratio, 0, 0, z * ratio, -x * z * ratio, -y * z * ratio)
  const dense = props.graph.links.length > 500
  if (!props.isolate) {
    const cached = dense && (props.compact || props.moving) ? backdrop.value : undefined
    ctx.globalAlpha = props.compact ? (dense ? 0.32 : 0.6) : dense && props.selection.size ? 0.17 : 0.64
    if (cached) ctx.drawImage(cached.image, cached.x, cached.y, cached.w, cached.h)
    else {
      ctx.strokeStyle = c.muted
      ctx.lineWidth = Math.max(2, 0.78 / z)
      ctx.stroke(routes.value.base)
    }
  }
  ctx.globalAlpha = 1
  ctx.lineWidth = Math.max(2, 1.75 / z)
  const showPoints = z >= 0.25 && !props.moving
  ctx.strokeStyle = showPoints || c.forced ? c.text : c.inbound
  ctx.stroke(live.value.prior)
  ctx.strokeStyle = showPoints || c.forced ? c.text : c.outbound
  ctx.stroke(live.value.next)
  if (showPoints) {
    ctx.fillStyle = c.text
    ctx.fill(tips.value)
  }
  if (!props.compact) return
  // At a distance keep the family silhouette. As soon as two lines fit,
  // show the real order and label without mounting hundreds of controls.
  const farX = x + props.width / z,
    farY = y + props.height / z
  const w = Math.max(W, 1.5 / z),
    h = Math.max(H, 1.5 / z)
  const fontSize = Math.max(20, 11 / z)
  ctx.font = '600 ' + fontSize + 'px ' + c.font
  ctx.textBaseline = 'middle'
  const paint = (n: CommandNode, active: boolean) => {
    if (n.x + W < x || n.x > farX || n.y + H < y || n.y > farY) return
    const dim = props.isolate && !props.adjacent.has(n.id)
    // Fade only unlabelled family fills. Forced colours use a hollow outline instead.
    const outlined = z >= 0.25 || (dim && c.forced)
    const status = props.statuses?.get(n.id)
    const { family, order } = captions.value.get(n.id)!
    ctx.fillStyle = active ? c.text : outlined ? c.paper : c.forced ? c.muted : family.fill
    ctx.globalAlpha = dim && !outlined ? 0.22 : 1
    ctx.fillRect(n.x, n.y, w, h)
    ctx.globalAlpha = 1
    if (outlined && !active) {
      ctx.strokeStyle = c.muted
      ctx.lineWidth = 1 / z
      if (dim) ctx.setLineDash([3 / z, 3 / z])
      ctx.strokeRect(n.x, n.y, w, h)
      if (dim) ctx.setLineDash([])
    }
    if (active || status === 'active' || status === 'failed') {
      const inset = (z < 0.046 ? 0.7 : 1.75) / z
      ctx.strokeStyle = c.paper
      ctx.lineWidth = inset * 1.8
      ctx.strokeRect(n.x - inset, n.y - inset, W + inset * 2, H + inset * 2)
      ctx.strokeStyle = active ? c.text : status === 'active' ? c.active : c.failed
      ctx.lineWidth = inset
      ctx.strokeRect(n.x - inset, n.y - inset, W + inset * 2, H + inset * 2)
    }
    if (z >= 0.25) {
      const ink = active ? c.paper : c.text
      const size = 7 / z
      ctx.fillStyle = c.forced ? ink : family.fill
      ctx.fillRect(n.x + 16, n.y + H / 4 - size / 2, size, size)
      ctx.fillStyle = ink
      const label = n.label || tr('未命名')
      const state = status
        ? { waiting: '□', active: '›', done: '✓', failed: '!', stopped: '■', skipped: '–' }[status]
        : ''
      ctx.fillText(order + (state ? ' ' + state : ''), n.x + 16 + 11 / z, n.y + H / 4, W - 32 - 11 / z)
      const chars = Array.from(label)
      const max = Math.max(2, Math.floor((W - 28) / fontSize))
      ctx.fillText(
        chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join(''),
        n.x + 16,
        n.y + H * 0.75,
        W - 32
      )
    }
  }
  for (const n of props.nodes.values()) if (!props.selection.has(n.id)) paint(n, false)
  for (const id of props.selection) {
    const n = props.nodes.get(id)
    if (n) paint(n, true)
  }
}
watchPostEffect(() => {
  if (surface.value) render(surface.value)
})
</script>
<template><canvas class="network-raster" aria-hidden="true" ref="surface"></canvas></template>
<style scoped>
.network-raster {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
