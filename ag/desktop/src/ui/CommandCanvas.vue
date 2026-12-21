<script setup lang="ts">
import { tr } from '../i18n.ts'

import { allowedEffort, contextBudget, tokenNumber } from '../capabilities.ts'
import type { Effort } from '../shared.ts'
import { effortName } from '../thinking.ts'
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch, toRaw } from 'vue'
import { AG_MARK_A, AG_MARK_G, AG_MARK_WIDTH, AG_MARK_HEIGHT } from '@brand/agMark'
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  CopyPlus,
  GitFork,
  Library,
  PanelRight,
  Plus,
  Redo2,
  RotateCw,
  Trash2,
  Undo2,
  X
} from './glyphs.ts'
import {
  arrange,
  canLink,
  cardHeight,
  cardWidth,
  ordered,
  blockedLinks,
  indexGraph,
  edgeLimit,
  exampleGraph,
  extent,
  newCommand,
  nodeLimit,
  terminals
} from '../commands.ts'
import type { CommandGraph, CommandNode, GraphTemplate, Model, Wallet } from '../shared.ts'
import PaneDivider from './PaneDivider.vue'
import NetworkStage from './NetworkStage.vue'
import {
  alignNodes,
  copyNodes,
  modelFamily,
  placeGraph,
  selectedGraph,
  refineMovement,
  type Point
} from './network.ts'
import { vendorSections } from '../model-policy.ts'
import { modelOptions } from '../model-options.ts'
import { uiLanguage } from './reactive-language.ts'
import { delegateOptions, diagramRoutes } from '../graph-models.ts'
import { defaultCap } from '../graph-access.ts'
import GraphPermissions from './GraphPermissions.vue'
import type { TeamLimits } from '../graph-access.ts'
import type { GraphAccess } from '../shared.ts'
import LayoutLibrary from './LayoutLibrary.vue'
// Only Studio supplies connection state. An absent flag leaves the existing handoff intact.
type CanvasWallet = Wallet & {
  linked?: boolean
  stale?: boolean
  paused?: boolean
  needsVerification?: boolean
  validUntil?: number
}
const props = defineProps<{
  saved?: CommandGraph
  templates: GraphTemplate[]
  wallets: CanvasWallet[]
  wallet: number
  model: string
  catalogs: Record<number, Model[]>
  preferences?: Record<number, { preferences?: { id: string; effort?: Effort | null }[] }>
  busy: boolean
  issue?: string
  hasImages: boolean
  native?: boolean
  employee?: boolean
  catalogIssue?: string
  changedPrices?: ReadonlySet<string>
  limits?: TeamLimits
  policy?: { preset: string; presets: string[]; depth: number; capacity: number }
}>()
const emit = defineEmits<{
  close: []
  limitsSaved: []
  save: [graph: CommandGraph, apply: boolean]
  catalog: [wallet: number]
  refreshModels: []
  store: [name: string, graph: CommandGraph]
  removeTemplate: [id: string]
}>()
const pane = ref<HTMLDialogElement>(),
  stage = ref<InstanceType<typeof NetworkStage>>()
const drawerBack = ref<HTMLButtonElement>()
const sidebar = ref<HTMLElement>()
const libraryButton = ref<HTMLButtonElement>()
const continueButton = ref<HTMLButtonElement>()
type Preset = Parameters<typeof exampleGraph>[2]
const preset = ref<{ mode: Preset; count: number; layout: string }>()
function initialEffort(wallet: number, model: string) {
  return props.preferences?.[wallet]?.preferences?.find(row => row.id === model)?.effort ?? undefined
}
function restoreEffort(node: CommandNode) {
  const effort = initialEffort(node.wallet, node.model)
  if (effort) node.effort = effort
  else delete node.effort
  return node
}
function graphChoices(rows: Model[] | undefined, saved?: string) {
  const graph = modelOptions(rows, 'graph', saved, uiLanguage.value)
  if (!props.hasImages) return graph
  const vision = modelOptions(rows, 'vision', saved, uiLanguage.value)
  const ids = new Set(vision.options.map(row => row.id))
  return {
    options: graph.options.filter(row => ids.has(row.id)),
    retained: graph.retained ?? vision.retained
  }
}
function allowedIn(wallet: number, model: string) {
  return graphChoices(props.catalogs[wallet]).options.some(m => m.id === model)
}
function template(mode: Preset) {
  const models = graphChoices(props.catalogs[props.wallet]).options.map(m => m.id)
  const primary = models.indexOf(props.model)
  if (primary > 0) models.unshift(...models.splice(primary, 1))
  const layout = exampleGraph(props.wallet, models, mode)
  for (const node of layout.nodes) restoreEffort(node)
  preset.value = { mode, count: layout.nodes.length, layout: JSON.stringify(layout) }
  return layout
}
const graph = ref<CommandGraph>(
  props.saved
    ? JSON.parse(JSON.stringify(props.saved))
    : props.employee
      ? {
          nodes: [
            restoreEffort(
              newCommand(props.wallet, allowedIn(props.wallet, props.model) ? props.model : '', 0)
            )
          ],
          links: []
        }
      : template('compare')
)
const initial = JSON.stringify(graph.value)
// VI-00165. Only the exact example opened here can be current. Never
// infer a template from a saved graph's labels, or persist presentation state.
const currentPreset = computed(() => {
  const last = preset.value
  if (!last || last.count !== graph.value.nodes.length) return
  if (JSON.stringify(graph.value) === last.layout) return last.mode
})
const library = ref(false)
const undo = ref<string[]>([]),
  redo = ref<string[]>([])
const windowWidth = ref(innerWidth)
const docked = computed(() => windowWidth.value >= 930)
const detail = ref(docked.value)
const panelWidth = ref(312),
  preview = ref<number>()
const inspectorMax = computed(() => Math.min(510, Math.floor(windowWidth.value * 0.45)))
const drawer = computed(() => detail.value && !docked.value)
watch(
  drawer,
  open => {
    if (open && !sidebar.value?.matches(':focus-within')) drawerBack.value?.focus({ preventScroll: true })
  },
  { flush: 'post' }
)
function hideInspector() {
  detail.value = false
  nextTick(() => {
    const target =
      pane.value?.querySelector<HTMLElement>('.drawing .board-node.current .drag-face') ??
      pane.value?.querySelector<HTMLElement>('.drawing .viewport')
    target?.focus({ preventScroll: true })
  })
}
watch(
  library,
  open => {
    if (!open) libraryButton.value?.focus({ preventScroll: true })
  },
  { flush: 'post' }
)
const selected = ref<string[]>(graph.value.nodes.slice(0, 1).map(n => n.id))
const index = computed(() => indexGraph(graph.value))
const active = computed({
  get: () => selected.value.at(-1),
  set: (id: string | undefined) => {
    selected.value = id ? [id] : []
  }
})
const chosen = computed(() => new Set(selected.value))
const members = computed(() => graph.value.nodes.filter(n => chosen.value.has(n.id)))
const current = computed(() => (active.value ? index.value.nodes.get(active.value) : undefined))
const family = computed(() => (current.value?.model ? modelFamily(current.value.model) : undefined))
const walletIndex = computed(() => new Map(props.wallets.map(w => [w.groupId, w])))
const assignmentIssue = computed(() => {
  if (!props.employee) return ''
  if (props.catalogIssue) return props.catalogIssue
  const group = walletIndex.value.get(props.wallet)
  if (props.wallets.length !== 1 || !group?.linked || graph.value.nodes.some(n => n.wallet !== props.wallet))
    return tr('此设备无权使用该分组。')
  return props.catalogs[props.wallet]?.length ? '' : tr('没有可用模型')
})
const changedPrice = computed(() =>
  props.employee && graph.value.nodes.some(n => props.changedPrices?.has(n.model))
    ? tr('费率已更新，请核对。')
    : ''
)
const currentGroup = computed(() => (current.value ? walletIndex.value.get(current.value.wallet) : undefined))
function walletLabel(w: CanvasWallet) {
  const name = w.group?.trim() || tr('不可用分组')
  const label = props.wallets.length > 1 ? name + ' · #' + w.groupId : name
  return w.linked === false ? label + ' · ' + tr('未连接') : label
}
function stepNumber(id: string) {
  const order = index.value.order.get(id)
  return order === undefined ? '' : String(order + 1).padStart(2, '0')
}
const catalog = computed(() =>
  current.value && !assignmentIssue.value ? props.catalogs[current.value.wallet] : undefined
)
const directory = computed(() => graphChoices(catalog.value, current.value?.model))
const modelList = computed(() => directory.value.options)
const sections = computed(() => vendorSections(modelList.value))
const bulkSections = computed(() =>
  vendorSections(
    graphChoices(bulkWallet.value && !assignmentIssue.value ? props.catalogs[bulkWallet.value] : undefined)
      .options
  )
)
function modelLabel(m: { name: string; detail?: string }) {
  return m.detail ? m.name + ' · ' + m.detail : m.name
}
const selectedModel = computed(() => catalog.value?.find(m => m.id === current.value?.model))
const modelBudget = computed(() => contextBudget(selectedModel.value))
const exits = computed(() => terminals(graph.value))
const connecting = ref<string>()
const incoming = computed(() => new Set(active.value ? index.value.prior.get(active.value) : []))
const blocked = computed(() =>
  active.value ? blockedLinks(index.value, active.value, true) : new Set<string>()
)
const filter = ref(''),
  maxSources = ref(36)
// Keep checkbox positions stable while the user edits several dependencies.
const prioritized = ref(new Set<string>())
watch(
  active,
  () => {
    prioritized.value = new Set(incoming.value)
    if (sidebar.value) sidebar.value.scrollTop = 0
  },
  { immediate: true }
)
const sources = computed(() => {
  const query = filter.value.trim().toLowerCase()
  const list = graph.value.nodes.filter(
    n =>
      n.id !== active.value &&
      (!query || [stepNumber(n.id), n.label, n.box, n.model].join(' ').toLowerCase().includes(query))
  )
  if (prioritized.value.size)
    list.sort((a, b) => Number(prioritized.value.has(b.id)) - Number(prioritized.value.has(a.id)))
  return list
})
const boxInput = ref<HTMLInputElement>(),
  boxName = ref('')
const bulkWallet = ref<number>(),
  bulkModel = ref('')
const bulkEffort = ref<Effort>()
const batchModel = computed(() =>
  bulkWallet.value && !assignmentIssue.value
    ? props.catalogs[bulkWallet.value]?.find(m => m.id === bulkModel.value)
    : undefined
)
const batchBlocked = computed(
  () =>
    !batchModel.value ||
    !allowedEffort(batchModel.value, bulkEffort.value) ||
    (props.employee && bulkWallet.value !== props.wallet)
)
watch(
  () => props.catalogs,
  () => {
    if (!props.employee || !bulkModel.value || !batchBlocked.value || props.catalogIssue) return
    // A stale bulk choice must not silently return with a later catalogue.
    bulkModel.value = ''
    bulkEffort.value = undefined
    notice.value = tr('分组、模型或费率已更新。请刷新并核对后再试。')
  }
)
watch(
  selected,
  () => {
    boxName.value = members.value.every(n => n.box === current.value?.box) ? (current.value?.box ?? '') : ''
    bulkWallet.value = props.employee ? props.wallet : undefined
    bulkEffort.value = undefined
    bulkModel.value = ''
    filter.value = ''
    maxSources.value = 36
  },
  { immediate: true }
)
watch(filter, () => {
  maxSources.value = 36
})
const discard = ref(false)
const linkNotices = {
  limit: () => tr('已达到连线上限。'),
  blocked: () => tr('不能重复连接或形成循环。')
}
const notice = ref<string | { link: keyof typeof linkNotices }>('')
const noticeText = computed(() =>
  typeof notice.value === 'string' ? notice.value : linkNotices[notice.value.link]()
)
const sending = computed(() => {
  if (assignmentIssue.value) return assignmentIssue.value
  try {
    if (
      graph.value.delegateRoutes?.some(
        row => !delegateList.value.some(valid => valid.wallet === row.wallet && valid.model === row.model)
      )
    )
      return uiLanguage.value === 'zh'
        ? '子智能体有不可用的模型，请核对「模型授权」。'
        : 'Review unavailable child models in Model access.'
    for (const node of graph.value.nodes) {
      const wallet = walletIndex.value.get(node.wallet)
      if (!wallet) return tr('分组已失效，请重新选择。')
      if (wallet.linked === false) return stepNumber(node.id) + ' · ' + walletLabel(wallet)
      if (!node.label.trim() || !node.instruction.trim()) return tr('请补全步骤名和分工。')
      if (!node.model) return tr('请为每个步骤选择模型。')
      if (wallet.paused) return tr('分组已暂停')
      if (wallet.stale) return tr('分组授权已变化，请核对分组和模型。')
      const known = props.catalogs[node.wallet]
      if (props.native && !known) return tr('请先载入模型')
      if (known && !known.some(m => m.id === node.model && (!props.hasImages || m.images)))
        return tr('所选模型不可用或不支持本次图片。')
      const selected = known?.find(m => m.id === node.model)
      if (selected && !allowedEffort(selected, node.effort)) return tr('推理强度已不可用，请检查步骤设置。')
    }
    if (!graph.value.nodes.length) return tr('请添加步骤。')
    if (!graph.value.separate && exits.value.length !== 1) return tr('请连至同一步，或选择并列输出。')
    ordered(graph.value, index.value)
    return ''
  } catch {
    return !graph.value.nodes.length
      ? tr('请添加步骤。')
      : exits.value.length > 1
        ? tr('请连至同一步，或选择并列输出。')
        : tr('请先移除循环连线。')
  }
})
function pickTemplate(t: GraphTemplate) {
  checkpoint()
  graph.value = JSON.parse(JSON.stringify(t.graph))
  library.value = false
  active.value = graph.value.nodes[0]?.id
  clearLink()
  nextTick(fit)
}
function saveTemplate(name: string, selection: boolean) {
  const value = JSON.parse(snapshot())
  emit('store', name, selection ? selectedGraph(value, chosen.value) : value)
}
function insertTemplate(t: GraphTemplate) {
  const block = placeGraph(graph.value, t.graph, nodeLimit, edgeLimit)
  library.value = false
  if (!block) {
    notice.value = tr('空间或容量不足。现有步骤未改变。')
    return
  }
  checkpoint()
  // Explicitly reconnect or choose parallel outputs before the graph can run.
  delete graph.value.separate
  graph.value.nodes.push(...block.nodes)
  graph.value.links.push(...block.links)
  select(block.nodes.map(n => n.id))
  clearLink()
  nextTick(fit)
}
const modelRoutes = computed(() =>
  assignmentIssue.value ? [] : diagramRoutes(graph.value, props.wallets, props.catalogs)
)
// Node assignments and the extra choices available to child agents are
// independent. Do not derive a grant from the diagram, the plugin's list,
// a model name, or a group that happens to be connected.
const delegateList = computed(() => {
  if (!props.native || props.employee) return []
  const linked = props.wallets.filter(g => g.linked && !g.paused && !g.stale)
  return delegateOptions(linked, props.catalogs, uiLanguage.value)
    .filter(row => allowedIn(row.wallet, row.model))
    .map(row => {
      const group = linked.find(g => g.groupId === row.wallet)
      const quote = props.catalogs[row.wallet]?.find(m => m.id === row.model)?.priceText
      const current =
        group && !group.needsVerification && (group.validUntil == null || group.validUntil > Date.now())
      return { ...row, priceText: current ? quote : undefined }
    })
})
function permitRoute(wallet: number, model: string, checked: boolean) {
  if (!props.native || props.employee || props.busy) return
  const routes = graph.value.delegateRoutes ?? []
  const matches = (row: { wallet: number; model: string }) => row.wallet === wallet && row.model === model
  if (checked === routes.some(matches)) return
  if (checked && (routes.length >= 512 || !delegateList.value.some(matches))) return
  checkpoint()
  const next = checked ? [...routes, { wallet, model }] : routes.filter(r => !matches(r))
  if (next.length) graph.value.delegateRoutes = next
  else delete graph.value.delegateRoutes
}
const protectedSteps = computed(() => members.value.filter(n => n.inputOnly).length)
function restrict(value: boolean) {
  checkpoint()
  for (const n of members.value) {
    if (value) n.inputOnly = true
    else delete n.inputOnly
  }
}
const cap = computed(() => graph.value.stepLimit ?? defaultCap)
function changeCap(n: NonNullable<CommandGraph['stepLimit']>) {
  if (n === cap.value) return
  checkpoint()
  if (n === defaultCap) delete graph.value.stepLimit
  else graph.value.stepLimit = n
}
function allowGroupModels(enable: boolean) {
  if (enable === !!graph.value.groupDelegation) return
  checkpoint()
  if (enable) graph.value.groupDelegation = true
  else delete graph.value.groupDelegation
}
function chooseAccess(value?: GraphAccess) {
  if (value === graph.value.access) return
  checkpoint()
  if (value) graph.value.access = value
  else delete graph.value.access
}
function separate() {
  checkpoint()
  if (graph.value.separate) delete graph.value.separate
  else graph.value.separate = true
}
function snapshot() {
  return JSON.stringify(toRaw(graph.value))
}
function retain(history: string[], snapshot: string) {
  history.push(snapshot)
  // Keep the edit buffer bounded for imported diagrams full of long briefs.
  let size = 0
  for (let i = history.length - 1; i >= 0; i--) {
    size += history[i].length
    if (i < history.length - 40 || size > 16 * 1024 * 1024) {
      history.splice(0, i + 1)
      break
    }
  }
}
function checkpoint(before = snapshot()) {
  if (undo.value.at(-1) !== before) retain(undo.value, before)
  redo.value = []
  notice.value = ''
}
function restore(back: boolean) {
  const past = back ? undo.value : redo.value,
    next = back ? redo.value : undo.value
  const saved = past.pop()
  if (saved === undefined) return
  // A change in step count or the subsequent fit can replace focused cards with the raster.
  const button = pane.value?.querySelector('.drawing .board-node button:focus')
  const viewport = button?.closest<HTMLElement>('.viewport')
  retain(next, snapshot())
  graph.value = JSON.parse(saved)
  selected.value = selected.value.filter(id => index.value.nodes.has(id))
  if (!selected.value.length) active.value = graph.value.nodes[0]?.id
  nextTick(async () => {
    stage.value?.fitAfterRestore()
    if (!button || !viewport) return
    await nextTick()
    if (
      !button.isConnected &&
      viewport.isConnected &&
      pane.value?.open &&
      !library.value &&
      !viewport.closest('[inert]') &&
      document.hasFocus() &&
      document.activeElement === document.body
    )
      viewport.focus({ preventScroll: true })
  })
  clearLink()
  notice.value = ''
}

function select(ids: string[], inspect = false) {
  selected.value = ids
  if (ids.length && (docked.value || inspect)) detail.value = true
  notice.value = ''
}
function show(n: CommandNode) {
  select([n.id], true)
  nextTick(() => stage.value?.show(n.id))
}
function move(ids: string[], delta: Point) {
  const nodes = ids.flatMap(id => index.value.nodes.get(id) ?? [])
  if (!nodes.length) return
  const d = refineMovement(nodes, delta)
  if (!d.x && !d.y) return
  checkpoint()
  for (const n of nodes) {
    n.x += d.x
    n.y += d.y
  }
}
function add() {
  if (assignmentIssue.value || graph.value.nodes.length >= nodeLimit) return
  checkpoint()
  const source = connecting.value ? index.value.nodes.get(connecting.value) : current.value
  const model = source?.model ?? props.model
  const available = allowedIn(source?.wallet ?? props.wallet, model)
  const node = newCommand(source?.wallet ?? props.wallet, available ? model : '', graph.value.nodes.length)
  if (source && source.model === node.model) node.effort = source.effort
  else restoreEffort(node)
  node.x = source ? Math.min(extent, source.x + 336) : 48
  node.y = source?.y ?? 64
  for (
    let i = 0;
    i < nodeLimit &&
    graph.value.nodes.some(
      n => Math.abs(n.x - node.x) < cardWidth + 24 && Math.abs(n.y - node.y) < cardHeight + 24
    );
    i++
  ) {
    node.y = node.y + 192 > extent ? 64 : node.y + 192
  }
  delete graph.value.separate
  graph.value.nodes.push(node)
  const from = connecting.value
  if (from && canLink(graph.value, from, node.id)) graph.value.links.push({ from, to: node.id })
  clearLink()
  select([node.id], true)
  nextTick(() => stage.value?.show(node.id, true))
}
function duplicate() {
  if (!current.value) return
  const copy = copyNodes(graph.value, chosen.value, nodeLimit, edgeLimit)
  if (!copy) {
    notice.value = tr('当前没有足够的空位，或复制后会超出画布容量。')
    return
  }
  checkpoint()
  delete graph.value.separate
  graph.value.nodes.push(...copy.nodes)
  graph.value.links.push(...copy.links)
  select(copy.nodes.map(n => n.id))
  clearLink()
  nextTick(() => {
    if (copy.nodes.length === 1) stage.value?.show(copy.nodes[0].id)
    else stage.value?.fit(true)
  })
}
function remove() {
  if (!active.value) return
  checkpoint()
  const drop = chosen.value
  delete graph.value.separate
  graph.value.nodes = graph.value.nodes.filter(n => !drop.has(n.id))
  graph.value.links = graph.value.links.filter(e => !drop.has(e.from) && !drop.has(e.to))
  active.value = graph.value.nodes[0]?.id
  clearLink()
}
function findStep() {
  if (!docked.value) detail.value = false
  stage.value?.find()
}
function rename() {
  detail.value = true
  nextTick(() => {
    boxInput.value?.focus()
    boxInput.value?.select()
  })
}
function confirmRegion(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
  e.preventDefault()
  group()
}
function group(clear = false) {
  const value = clear ? '' : boxName.value.trim()
  if (!current.value || (!clear && !value)) return
  checkpoint()
  for (const n of members.value)
    if (value) n.box = value
    else delete n.box
  boxName.value = value
  notice.value = value ? tr('分区已保存，可拖动标题一起移动。') : tr('已移出分区。')
}
function align(axis: 'x' | 'y', space = false) {
  checkpoint()
  alignNodes(members.value, axis, space)
  nextTick(() => stage.value?.fit(true))
}
function loadBatch() {
  bulkEffort.value = undefined
  bulkModel.value = ''
  // Changing the target does not request new upstream models.
}
function applyBatch() {
  const wallet = bulkWallet.value,
    model = bulkModel.value
  if (
    batchBlocked.value ||
    !wallet ||
    !allowedIn(wallet, model) ||
    !props.catalogs[wallet]?.some(m => m.id === model && (!props.hasImages || m.images))
  )
    return
  checkpoint()
  for (const n of members.value) {
    n.wallet = wallet
    n.model = model
    n.effort = bulkEffort.value
  }
  notice.value = props.employee
    ? tr('已更新所选步骤的模型。')
    : tr('已更新 ') + members.value.length + tr(' 步的分组和模型。', members.value.length)
}
function setWallet(e: Event) {
  const n = current.value
  if (!n) return
  checkpoint()
  n.wallet = Number((e.target as HTMLSelectElement).value)
  n.model = ''
  delete n.effort
  // Bind or sync only through the explicit group control.
}
function layout() {
  if (!graph.value.nodes.length) return
  try {
    checkpoint()
    arrange(graph.value)
    nextTick(fit)
  } catch {
    notice.value = tr('请先移除循环连线。')
  }
}
function load(mode: Preset) {
  checkpoint()
  graph.value = template(mode)
  active.value = graph.value.nodes[0]?.id
  clearLink()
  nextTick(fit)
}
function fit() {
  stage.value?.fit()
}
function clearLink() {
  connecting.value = undefined
}
function link(from: string, to: string) {
  if (!canLink(graph.value, from, to)) {
    notice.value = { link: graph.value.links.length >= edgeLimit ? 'limit' : 'blocked' }
    return
  }
  checkpoint()
  graph.value.links.push({ from, to })
  if (exits.value.length < 2) delete graph.value.separate
  if (active.value !== to) active.value = to
  clearLink()
}
function unlink(from: string, to: string) {
  checkpoint()
  graph.value.links = graph.value.links.filter(edge => edge.from !== from || edge.to !== to)
}
function toggleLink(id: string) {
  if (connecting.value === id) clearLink()
  else {
    connecting.value = id
    notice.value = ''
  }
}
function cancel() {
  stage.value?.cancel()
  clearLink()
}
function keys(e: KeyboardEvent) {
  if (library.value || discard.value || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
  if (stage.value?.handle(e)) {
    if (drawer.value) {
      const key = e.key.toLowerCase()
      if (key === 'f' && !e.ctrlKey && !e.metaKey) hideInspector()
      else if (['f', 't', '?', 'f1'].includes(key)) detail.value = false
    }
    e.preventDefault()
    return
  }
  if ((e.target as Element).closest('input,select,textarea,[contenteditable=true]')) return
  const key = e.key.toLowerCase(),
    mod = e.ctrlKey || e.metaKey
  if (mod && key === 'z') restore(!e.shiftKey)
  else if (mod && key === 'y') restore(false)
  else if (mod && key === 'a') select(graph.value.nodes.map(n => n.id))
  else if (mod && key === 'd') duplicate()
  else if (
    (e.key === 'Delete' || e.key === 'Backspace') &&
    !mod &&
    !e.altKey &&
    !e.shiftKey &&
    !e.repeat &&
    active.value
  )
    remove()
  else if (
    e.key.startsWith('Arrow') &&
    current.value &&
    !(e.target as Element).closest('[role="separator"]')
  ) {
    const step = e.altKey ? 1 : e.shiftKey ? 64 : 16
    move(selected.value, {
      x: step * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')),
      y: step * (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp'))
    })
    if (current.value && !stage.value?.visible(current.value)) stage.value?.focus(current.value.id)
  } else return
  e.preventDefault()
}
function close() {
  if (props.busy || library.value) return
  if (snapshot() === initial) return emit('close')
  discard.value = true
  nextTick(() => continueButton.value?.focus())
}
function resumeEditing() {
  discard.value = false
  nextTick(() => {
    const target = drawer.value ? drawerBack.value : pane.value?.querySelector<HTMLElement>('.viewport')
    target?.focus({ preventScroll: true })
  })
}
function dismiss() {
  if (discard.value) resumeEditing()
  else if (drawer.value) hideInspector()
  else close()
}
function save(apply: boolean) {
  if (props.busy || assignmentIssue.value || (apply && sending.value)) return
  emit('save', JSON.parse(snapshot()), apply)
}
function windowResize() {
  windowWidth.value = innerWidth
  cancel()
}
onMounted(() => {
  pane.value?.showModal()
  nextTick(fit)
  window.addEventListener('resize', windowResize)
  window.addEventListener('blur', cancel)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', windowResize)
  window.removeEventListener('blur', cancel)
  pane.value?.close()
})
</script>
<template>
  <dialog
    ref="pane"
    class="command-editor"
    aria-labelledby="command-title"
    @cancel.prevent="dismiss"
    @keydown="keys"
  >
    <div
      class="board-frame"
      :class="{ docked, detail, overlay: windowWidth < 620 }"
      :style="{ '--inspector-width': Math.min(preview ?? panelWidth, inspectorMax) + 'px' }"
    >
      <header class="row spread" :inert="discard">
        <h2 id="command-title" class="row">
          <svg
            class="studio-mark"
            aria-hidden="true"
            fill="currentColor"
            :viewBox="`0 0 ${AG_MARK_WIDTH} ${AG_MARK_HEIGHT}`"
          >
            <path :d="AG_MARK_A" />
            <path :d="AG_MARK_G" />
          </svg>
          {{ tr('指挥模式') }}
        </h2>
        <div class="row frame-actions">
          <GraphPermissions
            v-if="native"
            :access="graph.access"
            :policy="policy"
            :limits="limits"
            :routes="modelRoutes"
            :alternatives="
              !employee && (wallets.length > 1 || graph.delegateRoutes?.length) ? delegateList : undefined
            "
            :delegates="employee ? undefined : graph.delegateRoutes"
            :busy="busy"
            @permit="permitRoute"
            :group-delegation="graph.groupDelegation"
            @allow-group="allowGroupModels"
            @limits-saved="emit('limitsSaved')"
            :steps="graph.nodes.length"
            :locked="graph.nodes.filter(n => n.inputOnly).length"
            :selected="selected.length"
            :restricted="protectedSteps"
            :limit="cap"
            @limit="changeCap"
            @choose="chooseAccess"
            @restrict="restrict"
          />
          <button
            v-if="!employee"
            ref="libraryButton"
            class="library-button"
            :aria-label="tr('我的布局')"
            :title="tr('我的布局')"
            :disabled="busy"
            @click="library = true"
          >
            <Library /><span>{{ tr('我的布局') }}</span>
          </button>
          <button
            class="icon history-start"
            :title="tr('撤销')"
            :aria-label="tr('撤销上次调整')"
            :disabled="!undo.length"
            @click="restore(true)"
          >
            <Undo2 />
          </button>
          <button
            class="icon"
            :title="tr('重做')"
            :aria-label="tr('重做')"
            :disabled="!redo.length"
            @click="restore(false)"
          >
            <Redo2 />
          </button>
          <button
            class="icon"
            :title="tr('步骤设置')"
            :aria-label="tr('步骤设置')"
            :aria-expanded="detail"
            :aria-controls="detail ? 'step-editor' : undefined"
            @click="detail = !detail"
          >
            <PanelRight />
          </button>
          <button class="icon" :aria-label="tr('关闭画布')" :title="tr('关闭画布')" @click="close">
            <X />
          </button>
        </div>
      </header>
      <div class="row tools edit-tools" :inert="discard">
        <button
          class="primary"
          :disabled="!!assignmentIssue || graph.nodes.length >= nodeLimit"
          :title="graph.nodes.length >= nodeLimit ? tr('已达到步骤上限。') : undefined"
          @click="add()"
        >
          <Plus />{{ tr('添加步骤') }}
        </button>
        <div v-if="!employee" class="templates row">
          <button :aria-current="currentPreset === 'blank'" @click="load('blank')">{{ tr('空白') }}</button>
          <button
            :aria-current="currentPreset === 'symphony'"
            :title="tr('从当前分组挑选不同系列的模型，按需调整后应用')"
            @click="load('symphony')"
          >
            {{ tr('交响协作') }}
          </button>
          <button :aria-current="currentPreset === 'review'" @click="load('review')">
            {{ tr('起草与复核') }}
          </button>
          <button :aria-current="currentPreset === 'compare'" @click="load('compare')">
            {{ tr('双方案') }}
          </button>
          <button :aria-current="currentPreset === 'project'" @click="load('project')">
            {{ tr('项目评审') }}
          </button>
        </div>
        <button class="auto" :disabled="!graph.nodes.length" @click="layout">
          <GitFork />{{ tr('自动排版') }}
        </button>
      </div>
      <div class="board-body" :inert="discard">
        <NetworkStage
          ref="stage"
          :inert="detail && windowWidth < 620"
          :graph="graph"
          :index="index"
          :wallets="wallets"
          :selection="selected"
          :connecting="connecting"
          @select="select"
          @move="move"
          @add="add"
          @start-wire="toggleLink"
          @link="link"
          @unlink="unlink"
          @clear="clearLink"
          @box="rename"
        />
        <PaneDivider
          v-if="detail && docked"
          side="inspector"
          :label="tr('节点编辑栏')"
          controls="step-editor"
          :width="Math.min(preview ?? panelWidth, inspectorMax)"
          :max="inspectorMax"
          @preview="preview = $event"
          @commit="
            width => {
              panelWidth = width
              preview = undefined
            }
          "
          @reset="panelWidth = 312"
          @collapse="hideInspector"
        />
        <aside
          v-if="detail"
          id="step-editor"
          ref="sidebar"
          class="step-inspector"
          :aria-label="tr('步骤详情')"
        >
          <button
            v-if="drawer"
            ref="drawerBack"
            class="drawer-back"
            :aria-label="tr('返回画布')"
            @click="hideInspector"
          >
            <ChevronLeft />{{ tr('返回画布') }}
          </button>
          <div class="row spread inspector-tools">
            <strong>{{ tr('步骤设置') }}</strong>
            <div class="row">
              <button
                class="icon"
                :title="
                  graph.nodes.length + selected.length > nodeLimit
                    ? tr('当前没有足够的空位，或复制后会超出画布容量。')
                    : tr('复制步骤')
                "
                :aria-label="tr('复制步骤')"
                :disabled="!current || graph.nodes.length + selected.length > nodeLimit"
                @click="duplicate"
              >
                <CopyPlus />
              </button>
              <button
                class="icon"
                :title="tr('删除步骤')"
                :aria-label="tr('删除步骤')"
                :disabled="!current"
                @click="remove"
              >
                <Trash2 />
              </button>
            </div>
          </div>
          <template v-if="current"
            ><div v-if="selected.length > 1" class="batch">
              <b>{{ tr('已选择') }} {{ selected.length }} {{ tr('个步骤', selected.length) }}</b>
              <div class="row refine">
                <button @click="align('x')">{{ tr('左侧对齐') }}</button><button @click="align('y')">
                  {{ tr('顶部对齐') }}
                </button>
                <button @click="align('x', true)">{{ tr('横向均分') }}</button><button
                  @click="align('y', true)"
                >
                  {{ tr('纵向均分') }}
                </button>
              </div>
              <label v-if="!employee"
                >{{ tr('批量选择分组')
                }}<select :disabled="busy" v-model="bulkWallet" @change="loadBatch">
                  <option :value="undefined" disabled>{{ tr('选择分组') }}</option>
                  <option v-for="w in wallets" :key="w.groupId" :value="w.groupId">
                    {{ walletLabel(w) }}
                  </option>
                </select></label
              >
              <button
                v-if="!employee && bulkWallet"
                type="button"
                class="border"
                :disabled="busy"
                @click="emit('catalog', bulkWallet)"
              >
                {{
                  walletIndex.get(bulkWallet)?.linked === false
                    ? uiLanguage === 'zh'
                      ? '连接分组'
                      : 'Connect group'
                    : !catalogs[bulkWallet]
                      ? tr('载入模型')
                      : tr('同步')
                }}
              </button>
              <label
                >{{ tr('批量选择模型')
                }}<select
                  :disabled="busy || !!assignmentIssue || !bulkWallet || !bulkSections.length"
                  v-model="bulkModel"
                  @change="bulkEffort = bulkWallet ? initialEffort(bulkWallet, bulkModel) : undefined"
                >
                  <option value="" disabled>{{ busy ? tr('读取中…') : tr('选择模型') }}</option>
                  <optgroup v-for="section in bulkSections" :key="section.key" :label="section.name">
                    <option v-for="m in section.models" :key="m.id" :value="m.id">
                      {{ modelLabel(m) }}
                    </option>
                  </optgroup>
                </select></label
              >
              <label v-if="batchModel && native"
                >{{ tr('批量推理强度')
                }}<select
                  v-model="bulkEffort"
                  :disabled="busy || (!batchModel.efforts?.length && !bulkEffort)"
                >
                  <option
                    v-if="bulkEffort && !allowedEffort(batchModel, bulkEffort)"
                    :value="bulkEffort"
                    disabled
                  >
                    {{ tr('已不可用') }}
                  </option>
                  <option :value="undefined">{{ tr('服务默认') }}</option>
                  <option v-for="e in batchModel.efforts" :key="e" :value="e">
                    {{ effortName(e) }}
                  </option></select
                ><span class="muted"
                  >{{ tr('上下文') }} {{ tokenNumber(contextBudget(batchModel).window) }}</span
                ></label
              >
              <p v-if="native && batchModel && !assignmentIssue" role="status" class="muted">
                {{ tr('单价') }} · <bdi>{{ batchModel.priceText || tr('暂无费率') }}</bdi>
              </p>
              <button
                class="border"
                :disabled="busy || !bulkWallet || !bulkModel || batchBlocked"
                @click="applyBatch"
              >
                {{ tr('更新所选') }} {{ selected.length }} {{ tr('步', selected.length) }}
              </button>
            </div>
            <template v-else>
              <div class="step-key" :title="current.label || tr('未命名步骤')">
                <span class="step-number" aria-hidden="true">{{ stepNumber(current.id) }}</span>
                <b aria-hidden="true">{{ current.label || tr('未命名步骤') }}</b>
                <button
                  v-if="graph.nodes.length > 48"
                  class="jump-step"
                  @click="findStep"
                  :aria-label="
                    [tr('查找'), stepNumber(current.id), current.label || tr('未命名步骤')].join(' · ')
                  "
                >
                  {{ tr('查找') }}
                </button>
                <template v-else>
                  <ChevronDown />
                  <select
                    v-model="active"
                    class="step-picker"
                    :aria-label="tr('选择步骤')"
                    @change="current && show(current)"
                  >
                    <option v-for="n in graph.nodes" :key="n.id" :value="n.id">
                      {{ stepNumber(n.id) }} · {{ n.label || tr('未命名步骤') }}
                    </option>
                  </select>
                </template>
              </div>
              <label
                >{{ tr('步骤名称') }}<input v-model="current.label" maxlength="48" @focus="checkpoint()"
              /></label>
              <label v-if="!employee"
                >{{ tr('模型分组')
                }}<select
                  :value="current.wallet"
                  :title="currentGroup ? walletLabel(currentGroup) : tr('分组已失效')"
                  :disabled="busy"
                  @change="setWallet"
                >
                  <option v-if="!currentGroup" :value="current.wallet" disabled>
                    {{ tr('分组已失效') }}
                  </option>
                  <option v-for="w in wallets" :key="w.groupId" :value="w.groupId">
                    {{ walletLabel(w) }}
                  </option>
                </select></label
              >
              <div>
                <div class="row spread">
                  <label for="command-model">{{ tr('执行模型') }}</label>
                  <button
                    v-if="!assignmentIssue && currentGroup"
                    class="read-model"
                    :title="tr('刷新这个分组的可用模型')"
                    :disabled="busy"
                    @click="employee ? emit('refreshModels') : emit('catalog', current.wallet)"
                  >
                    <RotateCw />{{
                      busy
                        ? tr('读取中…')
                        : currentGroup?.linked === false
                          ? uiLanguage === 'zh'
                            ? '连接分组'
                            : 'Connect group'
                          : !employee && !catalogs[current.wallet]
                            ? tr('载入模型')
                            : tr('同步')
                    }}
                  </button>
                </div>
                <div class="model-field">
                  <i
                    v-if="family"
                    class="family-chip"
                    role="img"
                    :title="family.name"
                    :aria-label="family.name"
                    :style="{ backgroundColor: family.fill }"
                  />
                  <select
                    id="command-model"
                    v-model="current.model"
                    :title="family ? family.name + ' · ' + current.model : tr('请选择模型')"
                    @change="restoreEffort(current)"
                    :disabled="busy || !modelList?.length"
                    @focus="checkpoint()"
                  >
                    <option
                      v-if="current.model && !modelList?.some(m => m.id === current?.model)"
                      :value="current.model"
                      disabled
                    >
                      {{ directory.retained?.name ?? current.model }}
                      {{ selectedModel ? tr('· 已保存') : tr('· 待核对') }}
                    </option>
                    <option value="" disabled>{{ tr('请选择模型') }}</option>
                    <optgroup v-for="section in sections" :key="section.key" :label="section.name">
                      <option v-for="m in section.models" :key="m.id" :value="m.id">
                        {{ modelLabel(m) }}
                      </option>
                    </optgroup>
                  </select>
                </div>
                <p v-if="directory.retained" class="muted" role="status">{{ directory.retained.reason }}</p>
                <p v-if="native && selectedModel" role="status" class="muted">
                  {{ tr('单价') }} · <bdi>{{ selectedModel.priceText || tr('暂无费率') }}</bdi>
                </p>
              </div>
              <label v-if="native && selectedModel"
                >{{ tr('推理强度') }}
                <select
                  id="command-effort"
                  v-model="current.effort"
                  :disabled="busy || (!selectedModel.efforts?.length && !current.effort)"
                  @focus="checkpoint()"
                >
                  <option :value="undefined">{{ tr('服务默认') }}</option>
                  <option
                    disabled
                    v-if="current.effort && !allowedEffort(selectedModel, current.effort)"
                    :value="current.effort"
                  >
                    {{ tr('已不可用') }}
                  </option>
                  <option v-for="e in selectedModel.efforts" :key="e" :value="e">{{ effortName(e) }}</option>
                </select>
                <span class="muted" :title="modelBudget.window + ' tokens'"
                  >{{
                    selectedModel.contextSource
                      ? tr('参考容量')
                      : selectedModel.context
                        ? tr('上下文')
                        : tr('保守上限')
                  }}
                  {{ tokenNumber(modelBudget.window) }} {{ tr('· 自动压缩') }}
                  {{ tokenNumber(modelBudget.compact) }}</span
                >
              </label>
              <fieldset>
                <legend>{{ tr('接收哪些步骤的结果') }} · {{ incoming.size }}</legend>
                <p v-if="!incoming.size" class="muted">{{ tr('当前直接从用户任务开始。') }}</p>
                <input
                  v-if="graph.nodes.length > 36"
                  v-model="filter"
                  :aria-label="tr('筛选前序步骤')"
                  :placeholder="tr('按编号、名称或分区筛选')"
                />
                <div class="source-list" :key="current.id">
                  <label v-for="n in sources.slice(0, maxSources)" :key="n.id" class="row source">
                    <span class="source-number">{{ stepNumber(n.id) }}</span>
                    <span class="source-name">{{ n.label || tr('未命名步骤') }}</span>
                    <input
                      type="checkbox"
                      :checked="incoming.has(n.id)"
                      :disabled="
                        !incoming.has(n.id) && (blocked.has(n.id) || graph.links.length >= edgeLimit)
                      "
                      @change="
                        ($event.target as HTMLInputElement).checked
                          ? link(n.id, current.id)
                          : unlink(n.id, current.id)
                      "
                    />
                  </label>
                </div>
                <button class="border" v-if="sources.length > maxSources" @click="maxSources += 36">
                  {{ tr('更多步骤 · 余') }} {{ sources.length - maxSources }}
                </button>
              </fieldset>
              <label
                >{{ tr('本步分工')
                }}<textarea
                  v-model="current.instruction"
                  rows="4"
                  maxlength="2400"
                  :placeholder="tr('描述这一节点应交付的结果')"
                  @focus="checkpoint()"
                ></textarea>
              </label>
            </template>
            <label
              v-if="native"
              class="input-protection row"
              :title="tr('只处理输入和前序资料。禁止本步的工具调用及额外委派。')"
            >
              <input
                type="checkbox"
                :checked="protectedSteps === selected.length"
                :indeterminate="protectedSteps > 0 && protectedSteps < selected.length"
                @change="restrict(($event.target as HTMLInputElement).checked)"
              />
              {{
                selected.length > 1
                  ? tr('选中的 ') + selected.length + tr(' 步禁用工具')
                  : tr('本步骤禁用工具')
              }}
            </label>
            <div class="zone-settings">
              <label
                >{{ tr('分区名称')
                }}<input
                  ref="boxInput"
                  v-model="boxName"
                  maxlength="48"
                  :placeholder="tr('为相关步骤命名')"
                  @keydown.enter="confirmRegion"
              /></label>
              <div class="row spread">
                <button class="border" :disabled="!boxName.trim()" @click="group()">
                  {{ tr('设置分区') }}
                </button>
                <button :disabled="!members.some(n => n.box)" @click="group(true)">
                  {{ tr('移出分区') }}
                </button>
              </div>
              <p class="muted">{{ tr('同名分区可一起拖动，不改变执行顺序。') }}</p>
            </div>
          </template>
          <p v-else class="muted">
            {{
              employee ? tr('请选择画布中的步骤，再配置模型。') : tr('请选择画布中的步骤，再配置分组和模型。')
            }}
          </p>
        </aside>
      </div>
      <footer>
        <div v-if="discard" class="row spread discard">
          <span role="alert">{{ tr('放弃未保存的布局？') }}</span><button
            ref="continueButton"
            class="border"
            @click="resumeEditing"
          >
            {{ tr('继续编辑') }}</button
          ><button class="primary" :disabled="busy" @click="emit('close')">{{ tr('放弃修改') }}</button>
        </div>
        <template v-else>
          <div class="status">
            <b
              >{{ graph.nodes.length }} {{ tr('步 ·', graph.nodes.length) }} {{ graph.links.length }}
              {{ tr('条连线', graph.links.length) }}</b
            >
            <span v-if="graph.nodes.length >= nodeLimit" role="status">{{ tr('已达到步骤上限。') }}</span>
            <label v-if="exits.length > 1" class="row separate"
              ><input type="checkbox" :checked="graph.separate === true" @change="separate" />{{
                tr('并列输出')
              }}
              {{ exits.length }} {{ tr('份', exits.length) }}</label
            >
            <span v-if="changedPrice && !assignmentIssue" role="status">{{ changedPrice }}</span>
            <span v-if="assignmentIssue" class="issue" role="status">{{ assignmentIssue }}</span>
            <span
              v-else-if="notice || issue || sending"
              role="status"
              :class="{ issue: typeof notice !== 'string' || (!notice && (issue || sending)) }"
              >{{ noticeText || issue || sending }}</span
            >
            <span v-else-if="native"
              >{{ tr('全图最多') }} {{ graph.nodes.length * cap }} {{ tr('次请求 · 每步') }} {{ cap }}
              {{ tr('次，含子智能体') }}</span
            >
            <span v-else-if="graph.separate">{{ tr('各分支分别作答，按步骤顺序在本机合并。') }}</span>
            <span v-else>{{ tr('账户余额共享，订阅按适用额度结算。保存和应用不会发送任务。') }}</span>
          </div>
          <div class="row board-actions">
            <button v-if="assignmentIssue" class="border" :disabled="busy" @click="emit('refreshModels')">
              <RotateCw />{{ tr('刷新') }}
            </button>
            <button class="border" :disabled="busy || !!assignmentIssue" @click="save(false)">
              <Check />{{ tr('保存布局') }}
            </button>
            <button class="primary" :disabled="busy || !!sending" @click="save(true)">
              {{ tr('应用到本轮') }}<ArrowRight />
            </button>
          </div>
        </template>
      </footer>
    </div>
    <LayoutLibrary
      v-if="!employee && library"
      :items="templates"
      :empty="!graph.nodes.length"
      :selection="selected.length < graph.nodes.length ? selected.length : 0"
      :busy="busy"
      :issue="issue"
      @close="library = false"
      @pick="pickTemplate"
      @insert="insertTemplate"
      @store="saveTemplate"
      @remove="emit('removeTemplate', $event)"
    />
  </dialog>
</template>
<style scoped src="./command.css"></style>
