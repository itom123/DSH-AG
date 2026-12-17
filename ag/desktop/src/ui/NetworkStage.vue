<script setup lang="ts">
import { tr, dateLocale } from '../i18n.ts'

import { computed, onMounted, onUnmounted, nextTick, ref, shallowRef, watch } from 'vue'
import {
  BookOpen,
  Region,
  Grid2X2,
  Route,
  List,
  Map as MapIcon,
  Maximize,
  Minus,
  Network,
  Plus,
  Scan,
  Search,
  Spline,
  X
} from './glyphs.ts'
import type { CommandGraph, CommandNode, Wallet } from '../shared.ts'
import {
  cardWidth as W,
  cardHeight as H,
  boxes,
  blockedLinks,
  edgeLimit,
  snap,
  grid,
  type NetworkIndex
} from '../commands.ts'
import {
  fitView,
  world,
  zoomAt,
  refineMovement,
  intersect,
  wire,
  wirePoints,
  routePoint,
  laneColor,
  graphModelName,
  modelFamily,
  type Camera,
  type Point
} from './network.ts'
import { stageStates } from './progress.ts'
import type { StatusMap } from './execution.ts'
import NetworkOverview from './NetworkOverview.vue'
import NetworkRaster from './NetworkRaster.vue'
const props = defineProps<{
  graph: CommandGraph
  index: NetworkIndex
  selection: string[]
  wallets: (Wallet & { linked?: boolean })[]
  connecting?: string
  statuses?: StatusMap
  requestCounts?: ReadonlyMap<string, number>
}>()
function stateLabel(id: string) {
  const status = props.statuses?.get(id)
  return status ? stageStates[status] : ''
}
// Steady, distinct silhouettes survive a monochrome palette.
const statePaths = {
  waiting: 'M2 2H14V14H2ZM8 4V8H11',
  done: 'M2 8L6 12L14 4',
  failed: 'M5 2H11L14 5V11L11 14H5L2 11V5ZM8 4V9M8 11V12',
  stopped: 'M3 3H13V13H3Z',
  skipped: 'M2 3L8 8L2 13M12 2V14'
}
const emit = defineEmits<{
  select: [ids: string[], inspect?: boolean]
  move: [ids: string[], delta: Point]
  add: []
  startWire: [id: string]
  link: [from: string, to: string]
  unlink: [from: string, to: string]
  clear: []
  box: []
}>()
const view = ref<HTMLElement>()
const camera = shallowRef<Camera>({ x: 0, y: 0, z: 1 })
const width = ref(1),
  height = ref(1)
const straight = ref(false),
  snapGrid = ref(true),
  overview = ref<boolean>()
const center = computed(() => ({ x: width.value / 2, y: height.value / 2 }))
const showOverview = computed(
  () => props.graph.nodes.length > 0 && (overview.value ?? (props.graph.nodes.length >= 9 && !framed.value))
)
const framed = ref(true)
const isolate = ref(false)
const adjacent = computed(() => {
  const all = new Set(props.selection)
  for (const id of props.selection) {
    for (const input of props.index.prior.get(id) ?? []) all.add(input)
    for (const output of props.index.next.get(id) ?? []) all.add(output)
  }
  return all
})
const isolated = computed(() => isolate.value && props.selection.length > 0)
function neighbors() {
  if (!props.selection.length) return
  framed.value = false
  camera.value = fitView(
    props.graph.nodes.filter(n => adjacent.value.has(n.id)),
    width.value,
    height.value,
    true
  )
  isolate.value = true
}

const transform = computed(() => {
  const { x, y, z } = camera.value
  return {
    transform: 'translate(' + -x * z + 'px,' + -y * z + 'px) scale(' + z + ')',
    '--port-hit': Math.max(28, 28 / z) + 'px',
    '--ring': `calc(var(--graph-focus-width) / ${z})`,
    '--isolation': `calc(var(--graph-focus-offset) / ${z})`
  }
})
const gridStyle = computed(() => {
  const { x, y, z } = camera.value
  let step = grid * z
  while (step < 11) step *= 2
  return {
    backgroundSize: step + 'px ' + step + 'px',
    backgroundPosition: ((-x * z - step / 2) % step) + 'px ' + ((-y * z - step / 2) % step) + 'px'
  }
})
const marked = computed(() => new Set(props.selection))
const picked = computed(() => props.graph.nodes.filter(n => marked.value.has(n.id)))
const walletIndex = computed(() => {
  const groups = new Map<number, { name: string; unlinked: boolean }>()
  for (const w of props.wallets)
    groups.set(w.groupId, { name: w.group?.trim(), unlinked: w.linked === false && !props.statuses })
  return groups
})
const families = computed(() => [...new Set(props.graph.nodes.map(n => modelFamily(n.model)))])
const rejected = computed(() => (props.connecting ? blockedLinks(props.index, props.connecting) : undefined))
function refusal(id: string) {
  if (!props.connecting) return ''
  if (props.graph.links.length >= edgeLimit) return tr('已达到连线上限。')
  return rejected.value?.has(id) ? tr('不能重复连接或形成循环。') : ''
}
function ordinal(id: string) {
  const i = props.index.order.get(id)
  return i === undefined ? '' : String(i + 1).padStart(2, '0')
}
function groupName(n: CommandNode) {
  const wallet = walletIndex.value.get(n.wallet)
  const name = wallet?.name || tr('不可用分组')
  return wallet?.unlinked ? name + ' · ' + tr('未连接') : name
}
const ends = computed(
  () => new Set(props.graph.nodes.filter(n => !props.index.next.get(n.id)?.length).map(n => n.id))
)
const compact = computed(() => camera.value.z < (props.graph.nodes.length > 5 ? 0.53 : 0.24))
const raster = computed(() => compact.value || props.graph.links.length > 100)
const floating = shallowRef<Point>()
const destination = ref<string>()
const delta = shallowRef<Point>()
const displayed = computed(() => {
  const move = delta.value
  if (!move) return props.graph
  return {
    ...props.graph,
    nodes: props.graph.nodes.map(n =>
      marked.value.has(n.id) ? { ...n, x: n.x + move.x, y: n.y + move.y } : n
    )
  }
})
const points = computed(() =>
  !delta.value ? props.index.nodes : new Map(displayed.value.nodes.map(n => [n.id, n]))
)
const regions = computed(() => boxes(displayed.value))
const cards = computed(() => {
  if (compact.value) return []
  const { x, y, z } = camera.value
  const a = { x: x - W, y: y - H },
    b = { x: x + width.value / z + W, y: y + height.value / z + H }
  return displayed.value.nodes
    .filter(n => intersect(a, b, n))
    .map(n => {
      const family = modelFamily(n.model)
      const title = n.label || tr('未命名步骤')
      const wallet = walletIndex.value.get(n.wallet)
      const order = ordinal(n.id)
      const output = (ends.value.size === 1 || props.graph.separate) && ends.value.has(n.id)
      const state = props.statuses?.get(n.id)
      const requests = state ? props.requestCounts?.get(n.id) : undefined
      const reason = refusal(n.id)
      const details = [
        order,
        title,
        stateLabel(n.id),
        requests === undefined ? '' : requests + ' ' + tr('次请求', requests),
        output ? tr('输出') : '',
        n.model ? family.name : '',
        graphModelName(n.model) || tr('请选择模型'),
        groupName(n),
        n.inputOnly ? tr('禁用工具') : '',
        reason
      ]
        .filter(Boolean)
        .join(' · ')
      return { n, family, title, wallet, order, output, state, requests, reason, details }
    })
})
const edges = computed(() =>
  raster.value
    ? []
    : props.graph.links.map(({ from, to }) => ({
        from,
        to,
        path: wire(points.value.get(from)!, points.value.get(to)!, straight.value),
        related: marked.value.has(from) || marked.value.has(to)
      }))
)
const tipsOnStage = computed(() =>
  wirePoints(isolated.value ? edges.value.filter(e => e.related) : edges.value, points.value, straight.value)
)
const ghost = computed(() => {
  const source = props.connecting && points.value.get(props.connecting)
  const target = destination.value && points.value.get(destination.value)
  if (source && target) return wire(source, target, straight.value)
  return source && floating.value ? wire(source, floating.value, straight.value, true) : ''
})
watch(() => props.connecting, clearPreview)
const percent = computed(() =>
  new Intl.NumberFormat(dateLocale(), {
    style: 'percent',
    maximumFractionDigits: camera.value.z < 0.1 ? 2 : 0
  }).format(camera.value.z)
)
function fit(selection = false) {
  const size = view.value?.getBoundingClientRect()
  if (!size?.width || !size.height) return
  width.value = size.width
  height.value = size.height
  const nodes = selection ? picked.value : props.graph.nodes
  if (selection && !nodes.length) return
  framed.value = !selection
  camera.value = fitView(
    nodes,
    width.value,
    height.value,
    nodes.some(n => n.box)
  )
}
function navigate(p: Point, z = camera.value.z) {
  framed.value = false
  camera.value = { x: p.x - center.value.x / z, y: p.y - center.value.y / z, z }
}
function focus(id: string) {
  const n = props.index.nodes.get(id)
  if (n) navigate({ x: n.x + W / 2, y: n.y + H / 2 }, Math.min(1, Math.max(0.6, (width.value - 36) / W)))
}
function visible(n: CommandNode) {
  const { x, y, z } = camera.value
  return n.x >= x && n.y >= y && n.x + W <= x + width.value / z && n.y + H <= y + height.value / z
}
function fitAfterRestore() {
  // Refit the restored graph in whole-graph mode. Keep a manual view if it still shows a full step.
  if (framed.value || !props.graph.nodes.some(visible)) fit()
}
function show(id: string, added = false) {
  if (added && framed.value) return fit()
  const n = props.index.nodes.get(id)
  if (n && (!visible(n) || compact.value)) focus(id)
}
function scale(by: number, p = center.value) {
  framed.value = false
  camera.value = zoomAt(camera.value, p, camera.value.z * by)
}
function local(e: MouseEvent): Point {
  const r = view.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}
// Retain one level of detail across a wheel burst. Rebuild full card
// controls as soon as motion settles, or immediately on direct interaction.
const zooming = ref(false)
let release: ReturnType<typeof setTimeout> | undefined
function endZoom() {
  clearTimeout(release)
  zooming.value = false
}
function wheel(e: WheelEvent) {
  if (motion) return
  if (props.graph.links.length > 500) {
    zooming.value = true
    clearTimeout(release)
    release = setTimeout(endZoom, 105)
  }
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    const c = camera.value
    framed.value = false
    camera.value = { ...c, x: c.x + (e.deltaX || e.deltaY) / c.z, y: c.y + (e.deltaX ? e.deltaY : 0) / c.z }
  } else
    scale(
      Math.pow(
        2,
        -Math.sign(e.deltaY) * Math.min(0.6, Math.abs(e.deltaY) * (e.deltaMode === 0 ? 0.0035 : 0.13))
      ),
      local(e)
    )
}
let resize: ResizeObserver | undefined
onMounted(() => {
  resize = new ResizeObserver(([entry]) => {
    const size = entry.contentRect
    if (!size.width || !size.height) return
    if (framed.value) return fit()
    const p = world(camera.value, center.value)
    width.value = size.width
    height.value = size.height
    navigate(p)
  })
  resize.observe(view.value!)
})
onUnmounted(() => {
  endZoom()
  resize?.disconnect()
  cancel()
})

type Motion = {
  pointer: number
  start: Point
  initial: Camera
  kind: 'pan' | 'move' | 'wire' | 'marquee' | 'zoom'
  ids: string[]
  node?: string
  additive: boolean
  moved: boolean
}
let motion: Motion | undefined
const pressed = ref<string>()
const marquee = shallowRef<{ left: string; top: string; width: string; height: string }>()
// Pointer capture retargets events to the viewport. Use the same physical
// target for the preview and the drop, including in the Studio shadow root.
function underPointer(e: MouseEvent, wire = false) {
  const root = view.value?.getRootNode()
  const surface = root instanceof ShadowRoot ? root : document
  const el = surface.elementFromPoint(e.clientX, e.clientY)
  if (!el || !view.value?.contains(el)) return
  if (!wire || !el.closest('.port')) return el

  // At low zoom the transparent hit areas overlap. Compare their actual
  // centres, stopping at the first solid surface. An outlet wins a tie.
  let nearest: { port: Element; x: number; y: number; distance: number } | undefined
  for (const port of surface.elementsFromPoint(e.clientX, e.clientY)) {
    if (!view.value.contains(port) || !port.closest('.port')) break
    if (!port.matches('.port')) continue
    const rect = port.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const distance = Math.hypot(e.clientX - x, e.clientY - y)
    if (!nearest || distance < nearest.distance || (distance === nearest.distance && port.matches('.outlet')))
      nearest = { port, x, y, distance }
  }
  if (nearest?.port.matches('.inlet')) {
    // A hidden inlet's padding can protrude past an overlapping card.
    const { port, x, y } = nearest
    if (surface.elementsFromPoint(x, y).find(hit => hit === port || !hit.closest('.port')) !== port) return
  }
  return nearest?.port
}
function hit(e: MouseEvent) {
  const target = (e.target as Element).closest<HTMLElement>('[data-node]')?.dataset.node
  if (target) return target
  if (!compact.value) return
  const p = world(camera.value, local(e))
  const nodes = displayed.value.nodes
  for (let i = nodes.length - 1; i >= 0; i--) if (intersect(p, p, nodes[i])) return nodes[i].id
}
function receive(id: string) {
  if (props.connecting) emit('link', props.connecting, id)
  else emit('select', [id], true)
}
function begin(e: PointerEvent) {
  if (!view.value || !e.isPrimary || motion || ![0, 1, 2].includes(e.button)) return
  const target = e.target as Element
  if (target.closest('.inlet,.edge-hit')) return
  e.preventDefault()
  view.value.focus({ preventScroll: true })
  const node = hit(e)
  const box = target.closest<HTMLElement>('[data-box]')?.dataset.box
  const additive = e.ctrlKey || e.metaKey
  let ids = props.selection.slice()
  let kind: Motion['kind']
  if (e.button === 1) kind = 'zoom'
  else if (props.statuses) kind = 'pan'
  else if (e.button === 2 || (!node && !box && e.shiftKey)) kind = 'marquee'
  else if (node && target.closest('.outlet')) {
    emit('startWire', node)
    kind = 'wire'
  } else if (props.connecting && node) {
    receive(node)
    return
  } else if (node || box) {
    const items = node ? [node] : props.graph.nodes.filter(n => n.box === box).map(n => n.id)
    if (additive && items.every(id => marked.value.has(id))) {
      const drop = new Set(items)
      emit(
        'select',
        ids.filter(v => !drop.has(v))
      )
      return
    }
    if (additive || e.shiftKey) ids = [...new Set([...ids, ...items])]
    else if (!node || !marked.value.has(node)) ids = items
    emit('select', ids, false)
    kind = 'move'
  } else {
    if (props.connecting) emit('clear')
    kind = 'pan'
  }
  view.value.setPointerCapture(e.pointerId)
  if (kind === 'move' || (kind === 'pan' && props.statuses)) pressed.value = node
  motion = {
    pointer: e.pointerId,
    start: local(e),
    initial: camera.value,
    kind,
    ids,
    node,
    additive: additive || (e.shiftKey && e.button === 2),
    moved: false
  }
}
function drag(e: PointerEvent) {
  const g = motion
  if (g && e.pointerId !== g.pointer) return
  if (props.connecting) {
    const el = g ? underPointer(e, g.kind === 'wire') : (e.target as Element)
    const id = el?.closest<HTMLElement>('[data-node]')?.dataset.node
    destination.value = id !== props.connecting && !el?.closest('.outlet') ? id : undefined
    floating.value = id ? undefined : world(camera.value, local(e))
  }
  if (!g) return
  const p = local(e),
    dx = p.x - g.start.x,
    dy = p.y - g.start.y
  if (!g.moved && Math.abs(dx) + Math.abs(dy) < 3) return
  g.moved = true
  if (g.kind === 'move') {
    const nodes = picked.value
    const anchor = (g.node ? props.index.nodes.get(g.node) : undefined) ?? nodes[0]
    if (!anchor) return
    const adjust = (offset: number, distance: number) =>
      snapGrid.value && !e.altKey ? snap(offset + distance / g.initial.z) - offset : distance / g.initial.z
    delta.value = refineMovement(nodes, { x: adjust(anchor.x, dx), y: adjust(anchor.y, dy) })
  } else if (g.kind === 'pan') {
    const { x, y, z } = g.initial
    framed.value = false
    camera.value = { x: x - dx / z, y: y - dy / z, z }
  } else if (g.kind === 'zoom') {
    framed.value = false
    camera.value = zoomAt(g.initial, g.start, g.initial.z * Math.pow(2, -dy / 150))
  } else if (g.kind === 'marquee') {
    marquee.value = {
      left: Math.min(p.x, g.start.x) + 'px',
      top: Math.min(p.y, g.start.y) + 'px',
      width: Math.abs(dx) + 'px',
      height: Math.abs(dy) + 'px'
    }
  }
}
function finish(e?: PointerEvent) {
  const g = motion
  if (!g || (e && e.pointerId !== g.pointer)) return
  if (e) drag(e)
  motion = undefined
  pressed.value = undefined
  if (view.value?.hasPointerCapture(g.pointer)) view.value.releasePointerCapture(g.pointer)
  const move = delta.value
  delta.value = undefined
  marquee.value = undefined
  if (!e) {
    if (g.kind === 'pan' || g.kind === 'zoom') camera.value = g.initial
    if (g.kind === 'wire') emit('clear')
    return
  }
  if (g.kind === 'move') {
    if (move && (move.x || move.y)) {
      framed.value = false
      emit('move', g.ids, move)
    } else if (!g.moved && g.node && !e.ctrlKey && !e.metaKey && !e.shiftKey)
      emit('select', [g.node], !compact.value)
  } else if (g.kind === 'marquee') {
    if (!g.moved) return
    const a = world(g.initial, g.start),
      b = world(g.initial, local(e))
    const ids = props.graph.nodes.filter(n => intersect(a, b, n)).map(n => n.id)
    emit('select', g.additive ? [...new Set([...g.ids, ...ids])] : ids, false)
  } else if (g.kind === 'pan' && !g.moved && props.statuses) {
    if (g.node) emit('select', [g.node], true)
  } else if (g.kind === 'pan' && !g.moved) emit('select', [], false)
  else if (g.kind === 'wire' && g.node && g.moved) {
    if (destination.value) emit('link', g.node, destination.value)
    else emit('clear')
  }
}
function clearPreview() {
  floating.value = undefined
  destination.value = undefined
}
function cancel() {
  finish()
  clearPreview()
}
function double(e: MouseEvent) {
  const id = hit(e) ?? underPointer(e)?.closest<HTMLElement>('[data-node]')?.dataset.node
  if (id) {
    focus(id)
    emit('select', [id], true)
  }
}

const help = ref(false),
  helpClose = ref<HTMLButtonElement>(),
  listing = ref(false),
  query = ref(''),
  filter = ref<HTMLInputElement>(),
  page = ref(0)
const chunk = 30
const matches = computed(() => {
  const q = query.value.trim().toLowerCase()
  return !q
    ? props.graph.nodes
    : props.graph.nodes.filter(n =>
        [ordinal(n.id), n.label, n.box, n.model, groupName(n), stateLabel(n.id)]
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
})
watch(query, () => {
  page.value = 0
})
function dismiss() {
  help.value = false
  listing.value = false
  view.value?.focus({ preventScroll: true })
}
function toggleHelp() {
  listing.value = false
  help.value = !help.value
}
function find() {
  if (listing.value) {
    dismiss()
    return
  }
  help.value = false
  page.value = 0
  query.value = ''
  listing.value = true
  nextTick(() => filter.value?.focus())
}
function pick(id: string) {
  dismiss()
  focus(id)
  emit('select', [id], !!props.statuses)
}
function pickAll() {
  if (!matches.value.length) return
  emit(
    'select',
    matches.value.map(n => n.id),
    false
  )
  dismiss()
  nextTick(() => fit(true))
}
const composing = ref(false)
function searchKey(e: KeyboardEvent) {
  // Let the IME own Enter, Escape and navigation, including the boundary
  // events where Chromium reports Process (229) without isComposing.
  if (composing.value || e.isComposing || e.keyCode === 229) {
    e.stopPropagation()
    return
  }
  if (e.key !== 'Enter') return
  e.preventDefault()
  if (matches.value.length) pick(matches.value[0].id)
}
function handle(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return false
  const key = e.key.toLowerCase()
  if (key === 'escape' && (listing.value || help.value)) {
    dismiss()
    return true
  }
  if (key === 'escape' && (motion || props.connecting)) {
    cancel()
    emit('clear')
    return true
  }
  if ((e.ctrlKey || e.metaKey) && key === 'f') {
    find()
    return true
  }
  if (listing.value || help.value || (e.target as Element).closest('input,textarea,select')) return false
  if (motion) return true
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  if (key === 'h') fit(e.shiftKey)
  else if (key === 'f' && props.selection.length) focus(props.selection.at(-1)!)
  else if (key === 'i' && props.selection.length) isolate.value = !isolate.value
  else if (key === 'n') neighbors()
  else if (key === 'o') overview.value = !showOverview.value
  else if (!props.statuses && key === 'g') snapGrid.value = !snapGrid.value
  else if (key === 's') straight.value = !straight.value
  else if (key === '?' || key === 'f1') {
    help.value = true
    nextTick(() => helpClose.value?.focus({ preventScroll: true }))
  } else if (key === 't' && e.shiftKey) find()
  else if (!props.statuses && key === 'b' && e.shiftKey && props.selection.length) emit('box')
  else if (key === '+' || key === '=') scale(1.25)
  else if (key === '-') scale(0.8)
  else if (key === '0') scale(1 / camera.value.z)
  else return false
  return true
}
const tips = () => [
  [tr('空白处拖动'), tr('平移画布')],
  [tr('滚轮 · 中键拖动'), tr('以指针为中心缩放')],
  [tr('右键拖动 · ⇧ 拖动空白处'), tr('框选步骤')],
  [tr('Ctrl / ⌘ + 单击'), tr('增减选中项')],
  [tr('从右侧端口拖出'), tr('连接下一步')],
  [tr('输入清单取消勾选'), tr('移除连线')],
  ['⇧ B', tr('命名选中步骤的分区')],
  ['Ctrl / ⌘ + D', tr('复制选区及内部连线')],
  ['H / ⇧ H', tr('查看全图 / 选区')],
  [tr('F · 双击步骤'), tr('聚焦单步')],
  ['O / ⇧ T', tr('总览 / 查找步骤')],
  ['N / I', tr('聚焦相邻步骤 / 只看相邻连线')],
  ['G / S', tr('吸附网格 / 切换线型')],
  [tr('Alt · ⌥ 拖动'), tr('临时关闭吸附')],
  ['Esc', tr('取消操作')]
]
const guides = computed(() =>
  props.statuses
    ? [
        [tr('单击步骤'), tr('查看状态与结果')],
        [tr('拖动'), tr('平移画布')],
        [tr('滚轮 · 中键拖动'), tr('以指针为中心缩放')],
        ['H / ⇧ H', tr('查看全图 / 选区')],
        [tr('F · 双击步骤'), tr('聚焦单步')],
        ['O / ⇧ T', tr('总览 / 查找步骤与状态')],
        ['N / I', tr('聚焦相邻步骤 / 只看相邻连线')],
        ['S', tr('切换线型')]
      ]
    : tips()
)
defineExpose({ handle, fit, fitAfterRestore, focus, show, visible, cancel, find })
</script>
<template>
  <section class="drawing" :aria-label="tr('绘图区域')">
    <div class="network-window">
      <div
        ref="view"
        tabindex="0"
        class="viewport"
        role="group"
        :aria-label="tr('网络画布，按问号查看快捷键')"
        :class="{ compact, connecting, readingRun: !!statuses }"
        :style="gridStyle"
        @contextmenu.prevent
        @wheel.prevent="wheel"
        @pointerdown="begin"
        @pointermove="drag"
        @pointerleave="clearPreview"
        @pointerup="finish"
        @pointercancel="cancel"
        @lostpointercapture="finish()"
        @dblclick="double"
      >
        <div class="plane backdrops" :style="transform">
          <div
            v-for="(box, i) in regions"
            :key="box.name"
            class="region"
            :style="{
              left: box.x + 'px',
              top: box.y + 'px',
              width: box.width + 'px',
              height: box.height + 'px',
              '--lane': laneColor(i)
            }"
          ></div>
        </div>
        <NetworkRaster
          v-if="raster"
          :graph="graph"
          :statuses="statuses"
          :nodes="points"
          :isolate="isolated"
          :adjacent="adjacent"
          :selection="marked"
          :straight="straight"
          :compact="compact"
          :moving="zooming"
          :camera="camera"
          :width="width"
          :height="height"
        />
        <div class="plane" :style="transform">
          <svg width="1" height="1" aria-hidden="true">
            <g v-for="edge in edges" v-show="!isolated || edge.related" :key="edge.from + ':' + edge.to">
              <path
                class="edge"
                :class="{ related: edge.related, secondary: selection.length && !edge.related }"
                :d="edge.path"
              />
              <path
                v-if="!statuses"
                class="edge-hit"
                :d="edge.path"
                @dblclick.stop="emit('unlink', edge.from, edge.to)"
              />
            </g>
            <path
              v-if="ghost"
              class="ghost"
              :class="{ refused: destination && refusal(destination) }"
              :d="ghost"
            />
            <g id="arrow-route" fill="var(--frame-ink)">
              <path
                v-for="({ x, y, dx, dy }, i) in tipsOnStage"
                :key="i"
                :d="routePoint"
                :transform="`matrix(${dx} ${dy} ${-dy} ${dx} ${x} ${y})`"
              />
            </g>
          </svg>
          <template v-if="camera.z >= 0.25">
            <button
              v-for="(r, i) in regions"
              :key="r.name"
              class="region-title"
              :data-box="r.name"
              :style="{ left: r.x + 'px', top: r.y + 'px', maxWidth: r.width + 'px', '--lane': laneColor(i) }"
              :title="statuses ? r.name : r.name + tr(' · 拖动整个分区')"
              :disabled="!!statuses"
              @click="
                e => {
                  if (e.detail === 0)
                    emit(
                      'select',
                      r.nodes.map(n => n.id),
                      false
                    )
                }
              "
            >
              <span class="ellipsis">{{ r.name }}</span><small
                >/ {{ String(r.nodes.length).padStart(2, '0') }}</small
              >
            </button>
          </template>
          <article
            v-for="{ n, family, title, wallet, order, output, state, requests, reason, details } in cards"
            :key="n.id"
            :data-node="n.id"
            :data-state="state"
            :data-provider="family.name"
            class="board-node"
            :class="{
              selected: marked.has(n.id),
              current: selection.at(-1) === n.id,
              pressed: pressed === n.id,
              dim: isolated && !adjacent.has(n.id) && destination !== n.id,
              linking: n.id === connecting,
              canDrop: connecting && !reason,
              receiving: destination === n.id,
              refused: !!reason
            }"
            :style="{
              left: n.x + 'px',
              top: n.y + 'px',
              width: W + 'px',
              height: H + 'px',
              '--provider': family.fill
            }"
          >
            <button
              class="drag-face"
              :title="details"
              :aria-pressed="marked.has(n.id)"
              :aria-label="
                (statuses ? tr('查看步骤 ') : connecting ? tr('连接到 ') : tr('编辑步骤 ')) + details
              "
              @click="
                e => {
                  if (e.detail === 0) receive(n.id)
                }
              "
            >
              <span class="row name">
                <small>{{ order }}</small>
                <b class="ellipsis">{{ title }}</b>
                <svg
                  v-if="!statuses && selection.at(-1) === n.id"
                  class="step-point"
                  viewBox="-9 -6 11 12"
                  aria-hidden="true"
                >
                  <path :d="routePoint" fill="currentColor" />
                </svg>
              </span>
              <span class="node-line">
                <span class="ellipsis model-text" :title="n.model"
                  ><i aria-hidden="true" class="provider-swatch" />{{ graphModelName(n.model) || tr('请选择模型') }}</span
                >
                <span v-if="n.inputOnly" class="node-role">{{ tr('禁用工具') }}</span>
              </span>
              <span
                class="node-line"
                :class="{ 'split-role': wallet?.unlinked && (output || connecting === n.id) }"
              >
                <span class="ellipsis wallet-text" :class="{ missing: !wallet?.name || wallet.unlinked }">
                  <span class="ellipsis">{{ wallet?.name || tr('不可用分组') }}</span>
                  <span v-if="wallet?.unlinked" class="wallet-unlinked">· {{ tr('未连接') }}</span>
                </span>
                <i v-if="state" class="node-status">
                  <svg v-if="state === 'active'" viewBox="0 0 22 16" aria-hidden="true">
                    <path d="M0 11H7V13H0Z" fill="currentColor" />
                    <path :d="routePoint" transform="translate(19 8)" fill="currentColor" />
                  </svg>
                  <svg v-else viewBox="0 0 16 16" aria-hidden="true">
                    <path
                      :d="statePaths[state]"
                      :fill="state === 'stopped' ? 'currentColor' : 'none'"
                      stroke="currentColor"
                      stroke-width="1.7"
                    />
                  </svg>
                  <span>
                    {{ stateLabel(n.id) }}
                    <template v-if="requests !== undefined">
                      · <span class="node-requests">{{ requests }}</span>
                    </template>
                  </span>
                </i>
                <span v-else-if="!statuses && connecting === n.id" class="node-role">
                  {{ tr('从 {node} 连线').replace('{node}', order) }}
                </span>
                <span v-else-if="!statuses && output" class="node-role">{{ tr('输出') }}</span>
              </span>
            </button>
            <button
              v-if="!statuses"
              class="port inlet"
              :aria-label="tr('连接到 ') + title"
              :aria-description="reason || order"
              @click="receive(n.id)"
              :title="reason || tr('输入端口')"
            >
              <X v-if="reason" />
            </button>
            <button
              v-if="!statuses"
              class="port outlet"
              :aria-label="tr('从 {node} 连线').replace('{node}', () => title)"
              :aria-pressed="connecting === n.id"
              :title="tr('拖到下一步，或点选后再点目标步骤')"
              @click="
                e => {
                  if (e.detail === 0) emit('startWire', n.id)
                }
              "
            ></button>
          </article>
        </div>
        <div class="marquee" v-if="marquee" :style="marquee"></div>
      </div>
      <NetworkOverview
        v-if="showOverview"
        :graph="displayed"
        :camera="camera"
        :selection="marked"
        :width="width"
        :height="height"
        @center="navigate"
      />
      <div v-if="!graph.nodes.length && !statuses" class="empty-board">
        <Network /><b>{{ tr('从一个步骤开始') }}</b>
        <button class="border primary" @click="emit('add')"><Plus />{{ tr('创建第一个步骤') }}</button>
      </div>
      <div v-if="listing || help" class="panel-overlay" @click.self="dismiss">
        <div v-if="listing" class="network-panel" role="region" :aria-label="tr('步骤列表')">
          <div class="row search-row">
            <Search /><input
              ref="filter"
              v-model="query"
              :placeholder="
                statuses ? tr('查找步骤、分区、模型、分组或状态') : tr('编号、步骤、分区、模型或分组')
              "
              :aria-label="tr('查找步骤')"
              @compositionstart="composing = true"
              @compositionend="composing = false"
              @blur="composing = false"
              @keydown="searchKey"
            />
            <button class="icon" @click="dismiss" :aria-label="tr('关闭查找')"><X /></button>
          </div>
          <div class="row spread search-actions">
            <span role="status">{{ matches.length }} {{ tr('个匹配', matches.length) }}</span>
            <button v-if="!statuses" @click="pickAll" :disabled="!matches.length">
              {{ tr('框选全部匹配') }}
            </button>
            <div v-if="matches.length > chunk" class="row">
              <button :disabled="page === 0" @click="page--">{{ tr('上一页') }}</button>{{ page + 1 }} /
              {{ Math.ceil(matches.length / chunk)
              }}<button :disabled="(page + 1) * chunk >= matches.length" @click="page++">
                {{ tr('下一页') }}
              </button>
            </div>
          </div>
          <div class="result-list" :key="page + '-' + query">
            <button
              v-for="n in matches.slice(page * chunk, (page + 1) * chunk)"
              :key="n.id"
              @click="pick(n.id)"
              :class="{ chosen: marked.has(n.id) }"
            >
              <small :title="stateLabel(n.id)">{{ ordinal(n.id) }}</small><span class="ellipsis"
                >{{ n.label || tr('未命名步骤') }}<small v-if="statuses"> · {{ stateLabel(n.id) }}</small
                ><small v-if="n.box"> · {{ n.box }}</small></span
              ><small class="ellipsis">{{ groupName(n) }} / {{ n.model || tr('未选择') }}</small>
            </button>
          </div>
        </div>
        <div v-else class="network-panel help" role="region" :aria-label="tr('画布操作')">
          <div class="row spread">
            <b>{{ tr('画布操作') }}</b>
            <button ref="helpClose" class="icon" :aria-label="tr('收起画布操作')" @click="dismiss">
              <X />
            </button>
          </div>
          <div class="family-index" :aria-label="tr('模型配色')">
            <span v-for="family in families" :key="family.name"
              ><i aria-hidden="true" class="provider-swatch" :style="{ '--provider': family.fill }" />{{
                family.name
              }}</span
            >
          </div>
          <dl>
            <div v-for="tip in guides" :key="tip[0]">
              <dt>{{ tip[0] }}</dt>
              <dd>{{ tip[1] }}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
    <div class="canvas-foot row">
      <button class="icon" :title="tr('缩小 (-)')" :aria-label="tr('缩小画布')" @click="scale(0.8)">
        <Minus />
      </button>
      <button class="percent" :title="tr('实际大小 (0)')" @click="scale(1 / camera.z)">{{ percent }}</button>
      <button class="icon" :title="tr('放大 (+)')" :aria-label="tr('放大画布')" @click="scale(1.25)">
        <Plus />
      </button>
      <button class="icon" :title="tr('适应画布 (H)')" :aria-label="tr('适应画布')" @click="fit()">
        <Maximize />
      </button>
      <button
        class="icon"
        :title="tr('查看选区 (Shift H)')"
        :disabled="!selection.length"
        :aria-label="tr('查看选区')"
        @click="fit(true)"
      >
        <Scan />
      </button>
      <div class="split"></div>
      <button
        class="icon"
        :aria-label="tr('步骤列表')"
        :title="tr('查找步骤 (Shift T)')"
        :aria-pressed="listing"
        @click="find"
      >
        <List />
      </button>
      <button
        class="icon"
        :aria-label="tr('网络总览')"
        :title="tr('网络总览 (O)')"
        :aria-pressed="showOverview"
        @click="overview = !showOverview"
      >
        <MapIcon />
      </button>
      <button
        class="icon"
        v-if="!statuses"
        :aria-label="tr('网格吸附')"
        :title="tr('网格吸附 (G)')"
        :aria-pressed="snapGrid"
        @click="snapGrid = !snapGrid"
      >
        <Grid2X2 />
      </button>
      <button
        class="icon"
        :aria-label="tr('曲线连线')"
        :title="tr('曲线与直线 (S)')"
        :aria-pressed="!straight"
        @click="straight = !straight"
      >
        <Spline />
      </button>
      <button
        class="icon"
        :aria-label="tr('只看相邻连线')"
        :title="tr('只看相邻连线 (I) · N 聚焦相邻步骤')"
        :disabled="!selection.length"
        :aria-pressed="isolated"
        @click="isolate = !isolated"
      >
        <Route />
      </button>
      <button
        v-if="!statuses && selection.length > 1"
        class="icon"
        :aria-label="tr('选区命名')"
        :title="tr('命名分区 (Shift B)')"
        @click="emit('box')"
      >
        <Region />
      </button>
      <span v-if="statuses" class="muted">{{
        isolated ? tr('仅相邻连线 · I 恢复') : tr('只读 · 单击查看步骤')
      }}</span>
      <span v-else-if="connecting" class="muted">{{ tr('选择下一步 · Esc 取消') }}</span>
      <span v-else-if="selection.length > 1" class="muted"
        >{{ tr('已选择') }} {{ selection.length }} {{ tr('步 · ⇧ B 分区') }}</span
      >
      <span v-else-if="isolated" class="muted">{{ tr('仅相邻连线 · N 聚焦') }}</span><span
        v-else-if="compact"
        class="muted"
        >{{ tr('双击聚焦 · 右键框选') }}</span
      >
      <span v-else class="muted">{{ tr('拖动端口连线 · 右键框选') }}</span>
      <button
        class="icon guide"
        :aria-label="tr('画布操作')"
        :title="tr('画布操作 (?)')"
        :aria-pressed="help"
        @click="toggleHelp"
      >
        <BookOpen />
      </button>
    </div>
  </section>
</template>
<style scoped src="./network.css"></style>
