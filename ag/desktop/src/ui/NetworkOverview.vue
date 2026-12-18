<script setup lang="ts">
import { tr } from '../i18n.ts'

import { computed, ref } from 'vue'
import type { CommandGraph } from '../shared.ts'
import { cardWidth as W, cardHeight as H } from '../commands.ts'
import { clamp, miniGeometry, modelFamily, type Point, type Camera } from './network.ts'
const props = defineProps<{
  graph: CommandGraph
  selection: Set<string>
  camera: Camera
  width: number
  height: number
}>()
const emit = defineEmits<{ center: [point: Point] }>()
const mini = ref<SVGSVGElement>()
const w = 180,
  h = 110
const scale = computed(() => miniGeometry(props.graph, w, h))
const paths = computed(() => {
  const { x, y, scale: k } = scale.value
  const base = new Map<string, string[]>(),
    active: string[] = []
  const width = Math.max(1, W * k),
    height = Math.max(1, H * k)
  for (const node of props.graph.nodes) {
    const fill = modelFamily(node.model).fill
    const path =
      'M' + (x + node.x) * k + ' ' + (y + node.y) * k + 'h' + width + 'v' + height + 'h-' + width + 'z'
    if (!base.has(fill)) base.set(fill, [])
    base.get(fill)!.push(path)
    if (props.selection.has(node.id)) active.push(path)
  }
  return { base: Array.from(base, ([fill, items]) => ({ fill, d: items.join('') })), active: active.join('') }
})
const frame = computed(() => {
  const { x, y, scale: k } = scale.value,
    c = props.camera
  const left = clamp((x + c.x) * k, 1, w - 5),
    top = clamp((y + c.y) * k, 1, h - 5)
  const right = clamp((x + c.x + props.width / c.z) * k, left + 4, w - 1)
  const bottom = clamp((y + c.y + props.height / c.z) * k, top + 4, h - 1)
  return { x: left, y: top, width: right - left, height: bottom - top }
})
function pan(e: PointerEvent) {
  const el = mini.value
  if (!el || !e.isPrimary || !el.hasPointerCapture(e.pointerId)) return
  const r = el.getBoundingClientRect(),
    { x, y, scale: k } = scale.value
  emit('center', {
    x: (clamp((e.clientX - r.left) / r.width, 0, 1) * w) / k - x,
    y: (clamp((e.clientY - r.top) / r.height, 0, 1) * h) / k - y
  })
}
function grab(e: PointerEvent) {
  if (e.isPrimary && e.button === 0) {
    mini.value?.setPointerCapture(e.pointerId)
    pan(e)
  }
}
</script>
<template>
  <svg
    class="overview"
    viewBox="0 0 180 110"
    ref="mini"
    :aria-label="tr('网络总览')"
    role="img"
    @pointerdown.prevent="grab"
    @pointermove="pan"
    @pointerup="pan"
  >
    <title>{{ tr('拖动以浏览网络 · O 收起') }}</title>
    <path v-for="item in paths.base" :key="item.fill" :d="item.d" :fill="item.fill" />
    <path :d="paths.active" fill="var(--frame-ink)" stroke="var(--frame-paper)" stroke-width="3" />
    <path :d="paths.active" fill="none" stroke="var(--frame-ink)" />
    <rect class="view-isolation" v-bind="frame" />
    <rect class="view-box" v-bind="frame" />
  </svg>
</template>
<style scoped>
.overview {
  position: absolute;
  right: 14px;
  bottom: 14px;
  width: min(180px, 32%);
  height: auto;
  aspect-ratio: 18/11;
  max-height: none;
  background: var(--frame-paper);
  border: 1px solid var(--field-edge);
  touch-action: none;
  cursor: grab;
  z-index: 3;
}
.overview:hover {
  border-color: var(--frame-ink);
}
.overview:active {
  cursor: grabbing;
}
.view-isolation,
.view-box {
  stroke: var(--frame-paper);
  stroke-width: 3;
  fill: none;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}
.view-box {
  stroke: var(--frame-ink);
  stroke-width: 1.5;
}
@media (forced-colors: active) {
  .overview {
    forced-color-adjust: none;
    --frame-paper: Canvas;
    --frame-ink: Highlight;
    --field-edge: CanvasText;
  }
  .overview path:not([stroke]) {
    fill: CanvasText;
  }
}
</style>
