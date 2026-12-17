<script setup lang="ts">
import ClosePreference from './ClosePreference.vue'
const closePreference = window.ag.closePreference
import { tr, dateLocale, graphSummary } from '../i18n.ts'
import { uiLanguage } from './reactive-language.ts'
async function switchLanguage() {
  try {
    languageError.value = false
    await window.ag.language?.(uiLanguage.value === 'en' ? 'zh' : 'en')
  } catch {
    languageError.value = true
  }
}
const languageError = ref(false)

import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Alert,
  Ellipsis,
  FileText,
  FolderOpen,
  FolderPlus,
  HardDrive,
  LogOut,
  Monitor,
  Moon,
  PanelLeft,
  Paperclip,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Square,
  Sun,
  X,
  ExternalLink,
  PanelRight,
  ListTree,
  ArrowDown,
  Activity,
  Copy,
  Download,
  MessagesSquare,
  FileCheck2,
  Cpu,
  Spinner,
  BookOpen,
  BookmarkPlus,
  Network
} from './glyphs.ts'
import { AG_MARK_A, AG_MARK_G, AG_MARK_WIDTH, AG_MARK_HEIGHT } from '@brand/agMark'
import AgGlitchMark from '@brand/AgGlitchMark.vue'
import GlitchText from '@brand/GlitchText.vue'
import {
  initial,
  issues,
  usageLabel,
  usageStatus,
  type Action,
  type Artifact,
  type Snapshot,
  type TaskHistoryChoice,
  type Turn
} from '../shared.ts'
import type { WorkflowChoice, MemoryBook, CommandGraph, Wallet } from '../shared.ts'
import { commandPlan, referencePlan, reviewThreshold, sdkGraphBudget } from '../commands.ts'
import MemoryEditor from './MemoryEditor.vue'
import CommandCanvas from './CommandCanvas.vue'
import { requestedDocument } from '../document.ts'
import { historyScope, lastFitsAlone, unsentTaskText } from '../task-history.ts'
import { exportableBody } from '../main/answer.ts'
import ApprovalIcon from './ApprovalIcon.vue'
import { approvalLabel } from '../approval.ts'
import PermissionPicker from './PermissionPicker.vue'
import DeliveryChoice from './DeliveryChoice.vue'
import ActionReview from './ActionReview.vue'
import { vendorSections } from '../model-policy.ts'
import { modelOptions } from '../model-options.ts'
import { graphModelName } from './network.ts'
import { permission, permissionNames, toolLabel } from '../workspace.ts'
import type { Permission, Operation } from '../shared.ts'
import { planWorkflow, workflowCeiling } from '../workflow.ts'
import { phases } from './progress.ts'
import { usePanes } from './usePanes.ts'
import PaneDivider from './PaneDivider.vue'
import RunLog from './RunLog.vue'
import RunNetwork from './RunNetwork.vue'
import WorkflowPicker from './WorkflowPicker.vue'
import WalletPicker from './WalletPicker.vue'
import WorkflowProgress from './WorkflowProgress.vue'
import Sheets from './Sheets.vue'
import MarkdownText from './MarkdownText.ts'
import { startupAdvice, type HarnessResult, type Recovery } from '../startup-recovery.ts'
import StartupStatus from './StartupStatus.vue'

// Match the eight-unit breathing room of the official logo.svg. Scale the
// viewport with it so both unchanged paths still occupy 18 CSS pixels high.
const markPad = 8
const markScale = 18 / AG_MARK_HEIGHT
const markWidth = AG_MARK_WIDTH + 2 * markPad
const markHeight = AG_MARK_HEIGHT + 2 * markPad
const state = ref(initial())
const ready = ref(false)
const surface = ref<'off' | 'opening' | 'ready' | 'error'>('off')
const inHarness = computed(() => surface.value !== 'off')
let generation = 0
const hostedRoute = ref('')
const canHost = computed(
  () => !!(window.ag.harness && state.value.account && state.value.workspace &&
    ((state.value.model && modelOptions(state.value.models, 'tools').options.some(m =>
      m.route?.tools && m.id === state.value.model)) ||
      (hostedRoute.value && hostedRoute.value === scopeKey())))
)
function scopeKey() {
  // The host handles catalogue changes in place. Returning from the archive
  // must preserve the current draft and the selected conversation.
  return JSON.stringify([state.value.workspace, state.value.account?.keyId])
}
// The last launch: a fixed category, an allowlisted code and the mode only.
const startup = ref<HarnessResult>({ ready: false })
const advice = computed(() => startupAdvice(startup.value))
// Keep the fallback action together when a narrow window wraps the advice.
const recoveryLines = computed(() => startup.value.failure === 'integration'
  ? advice.value.text.split(/\s*(?=If it still fails,|如仍失败，)/u).filter(Boolean)
  : [advice.value.text])
// A reset waits for consent in a native dialog. Keep this screen meanwhile.
const recovering = ref(false)
// Plugins stay paused until the running workbench is idle.
const resumeBusy = ref(false)
const pausedLabel = computed(() => (resumeBusy.value ? tr('任务完成后再恢复插件') : tr('插件已暂停')))
// What a paused launch changes, linked tools included. Nothing is unlinked.
const pausedHelp = computed(() =>
  tr(
    '本次启动暂停了添加的插件和手动配置的 MCP 服务器，也暂停了已链接的技能、MCP 服务器和经它们提供的网页搜索。工作台设置暂时只读。链接和设置都会保留，恢复插件时按已保存的选择正常重启。'
  )
)
async function enterHarness(again = false, recovery?: Recovery) {
  if (!canHost.value || running.value || recovering.value || !window.ag.harness) return
  const ticket = ++generation
  const key = scopeKey()
  const live = surface.value === 'ready'
  resumeBusy.value = false
  if (recovery === 'reset') recovering.value = true
  else surface.value = 'opening'
  closeDialog()
  closeInspection()
  const result = await window.ag
    .harness(true, again || (!!hostedRoute.value && hostedRoute.value !== key), recovery)
    .catch((): HarnessResult => ({ ready: false, failure: 'unknown' }))
  recovering.value = false
  if (ticket !== generation || result.declined) return
  if (live && result.failure === 'busy') {
    // The mounted workbench was not closed.
    surface.value = 'ready'
    resumeBusy.value = true
    return
  }
  startup.value = result
  if (result.ready) hostedRoute.value = key
  surface.value = result.ready ? 'ready' : 'error'
}
async function leaveHarness(next: 'settings' | 'tasks' | 'usage' = 'tasks') {
  ++generation
  resumeBusy.value = false
  await window.ag.harness?.(false)
  surface.value = 'off'
  panel.value = next
  if (next === 'tasks') nextTick(() => editor.value?.focus())
}

const panel = ref<'tasks' | 'usage' | 'settings'>('tasks')
const busy = ref(false)
const selected = ref<string>()
const text = ref('')
const chatOnly = ref(false)
const requested = computed(() => requestedDocument(text.value))
const labels = {
  md: 'Markdown',
  txt: 'TXT',
  pdf: 'PDF',
  get file() {
    return tr('文档')
  }
}
const history = ref<HTMLElement>()
const editor = ref<HTMLTextAreaElement>()
const windowLanguage = !!window.ag.language
const windowPlatform = window.ag.platform
const mac = windowPlatform === 'darwin'
const mod = mac ? '⌘' : 'Ctrl'
const platformName = mac ? 'macOS' : window.ag.platform === 'win32' ? 'Windows · x64' : 'Linux'
const inspectable = computed(
  () => !inHarness.value && !!state.value.account && panel.value === 'tasks' && !!state.value.workspace
)
const {
  style,
  panes,
  compact,
  rail,
  inspector,
  drawer,
  dragging,
  previewWidth,
  remember,
  toggleRail,
  openInspector,
  toggleInspector,
  closePanels,
  dismiss
} = usePanes(inspectable)
const railToggle = ref<HTMLButtonElement>()
const inspectorToggle = ref<HTMLButtonElement>()
const progressToggle = ref<HTMLButtonElement>()
const logElement = ref<HTMLElement>()
const focusRun = ref<string>()
const following = ref(true)
const modelMenu = ref(false)
const workflow = ref<WorkflowChoice>()
const hasImages = computed(() => state.value.attachments.some(item => item.image))
const plan = computed(() => {
  const choice = workflow.value
  const { account, model: primary } = state.value
  if (!choice || !primary) return
  const ids = menuModels.value.map(m => m.id)
  if (!ids.includes(primary)) return
  try {
    return planWorkflow(choice, text.value, primary, wallet.value?.platform ?? account?.platform, ids)
  } catch {
    return undefined
  }
})
const dialog = ref<HTMLDialogElement>()
const preview = ref<Artifact>()
const showSource = ref(false)
const confirming = ref(false)
const copied = ref('')
const pendingDevice = computed(() =>
  state.value.issue === 'deviceApproval' && !state.value.pairing && !state.value.revoking
    ? state.value.installation
    : undefined
)
const deviceCode = ref<HTMLInputElement>()
const deviceCopy = ref<'ready' | 'copied' | 'manual'>('ready')
watch(pendingDevice, () => {
  deviceCopy.value = 'ready'
})
async function copyDeviceCode() {
  const id = pendingDevice.value
  if (!id) return
  try {
    await navigator.clipboard.writeText(id)
    if (pendingDevice.value === id) deviceCopy.value = 'copied'
  } catch {
    if (pendingDevice.value === id) {
      deviceCode.value?.focus()
      deviceCode.value?.select()
      deviceCopy.value = 'manual'
    }
  }
}
const networkAvailable = ref(navigator.onLine)
const online = computed(() => state.value.lab || networkAvailable.value)
const notice = computed(() => {
  const code = state.value.issue
  if (code === 'cancelCleanup' || code === 'cancelPending' || code === 'cancelUnconfirmed') return code
  return online.value ? code : 'offline'
})
const unsent = new Map<string, { text: string; chatOnly: boolean }>()
const formats = { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' } as const
const time = (ms: number) => new Date(ms).toLocaleString(dateLocale(), formats)
const money = (value?: number, digits = 8) =>
  value == null
    ? '—'
    : '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits })
const remaining = computed(() => usageStatus(state.value.usage) ?? money(state.value.usage?.remaining, 2))
const number = (value?: number) => (value == null ? '—' : value.toLocaleString('en-US'))
const title = computed(
  () => ({ tasks: tr('任务'), usage: tr('用量与额度'), settings: tr('设置') })[panel.value]
)
const task = computed(() => state.value.tasks.find(t => t.id === selected.value))
const executionId = ref<string>()
const inspection = computed(() =>
  executionId.value ? task.value?.turns.find(t => t.id === executionId.value) : undefined
)
// The final phase can arrive while the host is still saving the active task.
const activeRunId = computed(() => {
  const turn = task.value?.turns.at(-1)
  if (!turn?.workflow || !state.value.active || state.value.active !== task.value?.id) return
  if (turn.phase !== 'done' && turn.phase !== 'stopped' && turn.phase !== 'failed') return turn.id
})
const runStop = shallowRef<{ status: 'pending' | 'failed' }>()
const inspectionStop = computed(() => {
  if (!activeRunId.value || inspection.value?.id !== activeRunId.value) return
  if (busy.value && runStop.value?.status !== 'pending') return 'disabled'
  return runStop.value?.status
})
watch(
  [() => state.value.account?.keyId, () => state.value.workspace, () => state.value.active, activeRunId],
  () => {
    runStop.value = undefined
  },
  { flush: 'sync' }
)
async function stopRun(id: string) {
  if (!id || id !== activeRunId.value || busy.value || runStop.value?.status === 'pending') return
  const request = { status: 'pending' } as const
  const fromMap = inspection.value?.id === id
  const priorIssue = state.value.issue
  runStop.value = request
  try {
    // An abort acknowledgement can precede the terminal snapshot. Keep the
    // same request pending across progress updates and reopening this turn.
    const next = await window.ag.send({ type: 'stop' })
    if (runStop.value !== request) return
    if (next.revision !== undefined && next.revision <= (state.value.revision ?? 0)) return
    const failed = next.issue && next.issue !== priorIssue && next.issue !== state.value.issue
    apply(next)
    if (failed && runStop.value === request) runStop.value = { status: 'failed' }
  } catch {
    if (runStop.value !== request) return
    runStop.value = { status: 'failed' }
    if (!fromMap) state.value.issue = 'service'
  }
}
const booksOpen = ref(false),
  boardOpen = ref(false),
  useBoard = ref(false)
const noteScope = ref<'account' | 'task'>('task'),
  seed = ref('')
const formError = ref('')
const wallets = computed<Wallet[]>(
  () => state.value.wallets ?? (state.value.account ? [state.value.account] : [])
)
const wallet = computed(() =>
  wallets.value.find(w => w.groupId === (state.value.walletId ?? state.value.account?.groupId))
)
// A previously authorised group can survive an upgrade without a linked
// device key. While the folder is still closed the session picker is absent.
// Offer only existing links here. Provisioning stays in the normal AG flow.
const restoreGroups = computed(() =>
  notice.value === 'noGroup' && !state.value.workspace && !state.value.deliveryChoice
    ? wallets.value.filter(group => group.keyId)
    : []
)
function restoreGroup(event: Event) {
  const id = Number((event.target as HTMLSelectElement).value)
  if (restoreGroups.value.some(group => group.groupId === id)) void switchWallet('default', id)
}
const personal = computed(() => state.value.personalMemory)
const prefs = computed(() => task.value ?? state.value.draft)
const defaultMode = computed(() => permission(state.value.defaultPermission))
const mode = computed(() => permission(prefs.value?.permission ?? defaultMode.value))
const toolStatus: Record<Operation['status'], string> = {
  get pending() {
    return tr('等待批准')
  },
  get allowed() {
    return tr('已批准')
  },
  get automatic() {
    return tr('处理中')
  },
  get denied() {
    return tr('已拒绝')
  },
  get done() {
    return tr('已完成')
  },
  get failed() {
    return tr('失败')
  },
  get stopped() {
    return tr('已停止')
  }
}
async function changeMode(scope: 'session' | 'default', value: Permission, acknowledged: boolean) {
  await send({ type: 'permission', scope, mode: value, task: task.value?.id, acknowledged })
}
const references = computed(() =>
  [personal.value, prefs.value?.memory].reduce(
    (n, b) => n + (b?.enabled ? (b.instructions ? 1 : 0) + b.entries.filter(e => e.enabled).length : 0),
    0
  )
)
const activeGraph = computed(() => (useBoard.value ? prefs.value?.graph : undefined))
const graphPlan = computed(() => {
  if (!activeGraph.value) return
  try {
    return commandPlan(activeGraph.value, wallets.value)
  } catch {
    return
  }
})
function openMemory(scope: 'account' | 'task' = 'task', value = '') {
  formError.value = ''
  seed.value = value
  noteScope.value = scope
  booksOpen.value = true
}
function openBoard() {
  formError.value = ''
  boardOpen.value = true
}
async function saveBooks(values: Partial<Record<'account' | 'task', MemoryBook>>) {
  for (const scope of ['account', 'task'] as const) {
    const book = values[scope]
    if (!book) continue
    await send({ type: 'memory', scope, task: selected.value, book })
    if (state.value.issue) {
      formError.value = issues[state.value.issue]
      return
    }
  }
  booksOpen.value = false
  seed.value = ''
}
async function saveGraph(graph: CommandGraph, applyGraph: boolean) {
  await send({ type: 'graph', task: selected.value, graph })
  if (state.value.issue) {
    formError.value = issues[state.value.issue]
    return
  }
  boardOpen.value = false
  if (applyGraph) workflow.value = undefined
  useBoard.value = applyGraph
}
async function storeTemplate(name: string, graph: CommandGraph) {
  formError.value = ''
  await send({ type: 'storeTemplate', name, graph })
  if (state.value.issue) formError.value = issues[state.value.issue]
}
async function removeTemplate(id: string) {
  formError.value = ''
  await send({ type: 'removeTemplate', id })
  if (state.value.issue) formError.value = issues[state.value.issue]
}
async function readCatalog(id: number) {
  formError.value = ''
  await send({ type: 'catalog', wallet: id })
  if (state.value.issue) formError.value = issues[state.value.issue]
}
async function switchWallet(scope: 'session' | 'default', id: number) {
  if (scope === 'session' || (!task.value && !prefs.value?.wallet)) {
    workflow.value = undefined
    useBoard.value = false
  }
  await send({ type: 'wallet', wallet: id, scope, task: selected.value })
}
const folderLabel = computed(() => state.value.workspace?.split(/[\\/]/).pop() || tr('选择工作区'))
const outputs = computed(() => task.value?.turns.flatMap(t => t.drafts).reverse() ?? [])
const running = computed(() => !!state.value.active)
const directory = computed(() => {
  const { models, model } = state.value
  const documentTool = requested.value && !chatOnly.value
  const purpose = workflow.value || useBoard.value ? 'graph' : mode.value === 'chat' && !documentTool ? 'chat' : 'tools'
  const source = modelOptions(models, purpose, model, uiLanguage.value)
  if (!hasImages.value) return source
  const vision = modelOptions(models, 'vision', model, uiLanguage.value)
  const ids = new Set(vision.options.map(m => m.id))
  return {
    options: source.options.filter(m => ids.has(m.id)),
    chatOnly: source.chatOnly.filter(m => ids.has(m.id)),
    retained: source.retained ?? vision.retained
  }
})
const menuModels = computed(() => directory.value.options)
const menuSections = computed(() => vendorSections(menuModels.value))
const currentOption = computed(() => menuModels.value.find(m => m.id === state.value.model))
const model = computed(() => state.value.models.find(m => m.id === state.value.model))
const historyUse = ref<TaskHistoryChoice['use'] | ''>('')
const prior = computed(() => graphPlan.value?.outputs ? undefined : historyScope(task.value?.turns ?? []))
const lastTooLarge = computed(() => prior.value && !prior.value.count && !lastFitsAlone(prior.value.latest))
const historyTarget = computed(() => {
  const final = (graphPlan.value ?? plan.value)?.stages.at(-1)
  const id = final?.wallet ?? wallet.value?.groupId
  const name = final?.model ?? state.value.model
  if (id && name) return { wallet: id, model: name }
})
const historyChoice = computed<TaskHistoryChoice | undefined>(() => {
  if (historyUse.value && prior.value && historyTarget.value)
    return { use: historyUse.value, turn: prior.value.latest.id, ...historyTarget.value }
})
// One send only. A change of task, destination or plan must not inherit a
// wider history choice, even if the model has the same name in both groups.
watch(() => JSON.stringify([selected.value, prior.value?.latest.id, historyTarget.value,
  mode.value, workflow.value, activeGraph.value, chatOnly.value, state.value.attachments.map(a => a.id)]),
  () => { historyUse.value = '' }, { flush: 'sync' })
const enabled = computed(
  () =>
    !busy.value &&
    !running.value &&
    (!prior.value || prior.value.count > 0 || !!historyChoice.value) &&
    !!model.value &&
    (!directory.value.retained || (!!useBoard.value && !!graphPlan.value)) &&
    !!text.value.trim() &&
    online.value &&
    (!workflow.value || !!plan.value) &&
    (!useBoard.value || !!graphPlan.value)
)
const sample = () =>
  tr(
    '请把下列会议记录整理成一份 Markdown 文件，文件名为 meeting.md，用简短的清单列出三件事。\n\n设计组例会记录\n准备图纸，给团队发邮件，预订会议室。'
  )
const examples = computed(() =>
  [
    ...(state.value.lab ? [[tr('试用示例任务'), sample()]] : []),
    [
      tr('整理会议纪要'),
      tr(
        '根据我附上的会议记录，按决定、待办和未解决的问题整理一份 Markdown 纪要。不要补写没有提到的负责人或日期。'
      )
    ],
    [
      tr('对照两份材料'),
      tr('请对照我附上的两份材料，整理共同点、差异和需要进一步核实的地方，输出 Markdown 文件。')
    ],
    [
      tr('起草项目简报'),
      tr('请根据以下信息写一页项目简报，包含目标、范围、时间和交付物。将缺失信息列为待确认项。\n\n项目背景：')
    ]
  ].slice(0, 3)
)
function closeInspection() {
  focusRun.value = undefined
  closePanels()
}
function collapse(side: 'rail' | 'inspector') {
  const control =
    side === 'rail' ? railToggle : inspector.value === 'progress' ? progressToggle : inspectorToggle
  if (side === 'rail') toggleRail()
  else toggleInspector()
  nextTick(() => control.value?.focus())
}
function openRun(id: string) {
  focusRun.value = id
  openInspector('progress')
  nextTick(() => {
    const row = logElement.value?.querySelector<HTMLElement>('[data-run].selected .run-link')
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  })
}
function jump(id: string) {
  focusRun.value = id
  dismiss()
  nextTick(() => {
    const item = [...(history.value?.querySelectorAll<HTMLElement>('article') ?? [])].find(
      el => el.dataset.turn === id
    )
    item?.focus({ preventScroll: true })
    item?.scrollIntoView({ block: 'start' })
    trackScroll()
  })
}
function trackScroll() {
  const el = history.value
  if (el) following.value = el.scrollHeight - el.scrollTop - el.clientHeight < 48
}
function apply(s: Snapshot) {
  if (s.revision !== undefined && s.revision <= (state.value.revision ?? 0)) return
  if (state.value.account?.keyId !== s.account?.keyId || s.workspace !== state.value.workspace) {
    unsent.clear()
    useBoard.value = false
    executionId.value = undefined
    boardOpen.value = false
    booksOpen.value = false
    seed.value = ''
    workflow.value = undefined
    selected.value = s.active
    chatOnly.value = false
    text.value = ''
    closeDialog()
    closeInspection()
    modelMenu.value = false
    copied.value = ''
    panel.value = 'tasks'
  }
  state.value = s
  if (s.active) selected.value = s.active
  document.documentElement.classList.toggle('dark', s.dark)
  ready.value = true
}
async function send(action: Action) {
  const interrupt = action.type === 'cancelDelivery'
  if (busy.value && !interrupt && action.type !== 'cancelLogin') return
  if (!interrupt) busy.value = true
  try {
    apply(await window.ag.send(action))
  } catch {
    state.value.issue = 'service'
    ready.value = true
  } finally {
    if (!interrupt) busy.value = false
  }
}
function choose(next: typeof panel.value, id?: string) {
  if (busy.value) return
  modelMenu.value = false
  panel.value = next
  if (next === 'tasks') {
    if (!running.value && id !== selected.value) {
      workflow.value = undefined
      useBoard.value = false
      closeInspection()
      const previous = selected.value ?? ''
      if (text.value) unsent.set(previous, { text: text.value, chatOnly: chatOnly.value })
      else unsent.delete(previous)
      const pending = unsent.get(id ?? '')
      text.value = pending?.text ?? ''
      chatOnly.value = pending?.chatOnly ?? false
      unsent.delete(id ?? '')
      selected.value = id
      if (state.value.wallets) void send({ type: 'focus', task: id })
      else if (state.value.attachments.length) void send({ type: 'clearInputs' })
    }
    if (!id) closeInspection()
    nextTick(() => editor.value?.focus())
  }
  dismiss()
}
const joining = computed(() => (graphPlan.value ? referencePlan(graphPlan.value) : undefined))
const quote = computed(() => {
  const tools = mode.value !== 'chat'
  if (graphPlan.value) return sdkGraphBudget(graphPlan.value, !!requested.value && !chatOnly.value, tools)
  if (plan.value && plan.value.profile !== 'graph' && wallet.value) {
    const total = workflowCeiling(plan.value.profile, tools)
    return { total, requiresReview: total > reviewThreshold, rows: [{ name: wallet.value.group, wallet: wallet.value.groupId, requests: total }] }
  }
})
const approval = ref<string>()
function reviewKey() {
  return JSON.stringify([
    task.value?.id,
    historyChoice.value,
    text.value,
    chatOnly.value,
    activeGraph.value,
    quote.value,
    mode.value,
    workflow.value,
    state.value.model,
    state.value.attachments.map(a => a.id)
  ])
}
async function submit() {
  if (!enabled.value || approval.value) return
  if (quote.value?.requiresReview) {
    approval.value = reviewKey()
    await nextTick()
    if (approval.value) dialog.value?.showModal()
    return
  }
  return runTask()
}
function authorizeRun() {
  const agreed = approval.value
  const total = quote.value?.total
  closeDialog()
  if (!agreed || !total || agreed !== reviewKey()) return
  return runTask(total)
}
async function runTask(confirmedRequests?: number) {
  if (!enabled.value) return
  const previous = task.value?.turns.length ?? 0
  const submitted = text.value
  const history = historyChoice.value
  historyUse.value = ''
  await send({
    type: 'run',
    history,
    confirmedRequests,
    text: submitted.trim(),
    task: task.value?.id,
    chatOnly: chatOnly.value,
    graph: activeGraph.value ? JSON.parse(JSON.stringify(activeGraph.value)) : undefined,
    workflow: workflow.value ? { ...workflow.value } : undefined
  })
  if (state.value.active || (task.value?.turns.length ?? 0) > previous) {
    if (text.value === submitted) {
      text.value = ''
      chatOnly.value = false
    }
    workflow.value = undefined
    useBoard.value = false
    unsent.delete(selected.value ?? '')
  }
  scrollEnd()
}
function restoreUnsentText(id: string) {
  if (busy.value || running.value) return
  const input = unsentTaskText(task.value, state.value.currentTask, id, text.value, state.value.attachments.length)
  if (!input) return
  historyUse.value = ''
  text.value = input
  nextTick(() => editor.value?.focus())
}
function scrollEnd() {
  following.value = true
  nextTick(() => {
    if (history.value) history.value.scrollTop = history.value.scrollHeight
  })
}
function resize() {
  if (editor.value) {
    editor.value.style.height = 'auto'
    editor.value.style.height = editor.value.scrollHeight + 'px'
  }
}
function pickExample(value: string) {
  chatOnly.value = false
  text.value = value
  editor.value?.focus()
}
function review(file: Artifact) {
  showSource.value = file.name.toLowerCase().endsWith('.txt')
  preview.value = file
  dialog.value?.showModal()
}
function chooseModel(id: string) {
  modelMenu.value = false
  if (menuModels.value.some(row => row.id === id)) return send({ type: 'model', id })
}
function confirmLogout() {
  closeDialog()
  return send({ type: 'logout' })
}
function closeDialog() {
  dialog.value?.close()
  approval.value = undefined
  preview.value = undefined
  confirming.value = false
}
function logout() {
  confirming.value = true
  dialog.value?.showModal()
}
async function save(file: Artifact, type: 'save' | 'export') {
  await send({ type, id: file.id })
  if (!state.value.issue && (type === 'save' || state.value.exported)) closeDialog()
}
async function copy(turn: Turn) {
  try {
    await navigator.clipboard.writeText(turn.answer)
    copied.value = turn.id
  } catch {
    state.value.issue = 'invalid'
  }
}
function network() {
  networkAvailable.value = navigator.onLine
  if (online.value && !state.value.lab && !busy.value && !running.value) {
    // Reconnecting does not ask for additional upstream models.
    if (state.value.offlineRevoke && !state.value.revoking) void send({ type: 'retryRevoke' })
  }
}
function hotkey(e: KeyboardEvent) {
  if (
    e.defaultPrevented ||
    e.isComposing ||
    document.querySelector('dialog[open]') ||
    inspection.value ||
    boardOpen.value ||
    booksOpen.value ||
    !state.value.account
  )
    return
  if (e.key === 'Escape') {
    if (modelMenu.value) modelMenu.value = false
    else if (drawer.value) collapse(drawer.value === 'rail' ? 'rail' : 'inspector')
    else if (inspector.value && logElement.value?.contains(document.activeElement)) collapse('inspector')
    return
  }
  if (!(mac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.repeat) return
  const key = e.key.toLowerCase()
  if (key === 'b') {
    e.preventDefault()
    if (e.altKey) toggleInspector()
    else toggleRail()
  }
  if (key === 'n' && !e.altKey && !running.value && state.value.workspace) {
    e.preventDefault()
    choose('tasks')
  }
}
watch(drawer, next => {
  if (next)
    nextTick(() => {
      const target = next === 'rail' ? '.rail' : '.inspector'
      document
        .querySelector<HTMLButtonElement>(target + ' button:not(:disabled)')
        ?.focus({ preventScroll: true })
    })
})
watch(
  () => task.value?.id,
  () => {
    executionId.value = undefined
    focusRun.value = undefined
    scrollEnd()
  }
)
watch(
  () => task.value?.turns.length,
  () => {
    focusRun.value = undefined
    if (inspector.value === 'progress' && logElement.value) logElement.value.scrollTop = 0
  }
)
watch(
  () => [panes.value.width, rail.value, inspector.value] as const,
  () => {
    nextTick(resize)
    if (following.value) scrollEnd()
  }
)
watch(text, () => {
  if (!text.value) chatOnly.value = false
  nextTick(resize)
})
watch(
  [
    () => task.value?.turns.at(-1)?.answer,
    () => task.value?.turns.at(-1)?.phase,
    () => task.value?.turns.at(-1)?.steps
  ],
  () => {
    if (following.value) scrollEnd()
    else nextTick(trackScroll)
  }
)
watch(
  () => [selected.value, outputs.value.length] as const,
  ([id, n], [prev, old]) => {
    if (id === prev && n > old && !inspector.value && innerWidth >= 1180) openInspector('files')
  }
)
watch(
  () => [state.value.account?.keyId, state.value.workspace] as const,
  ([owner, folder], [prior, priorFolder]) => {
    if (!owner || !folder) {
      ++generation
      surface.value = 'off'
      hostedRoute.value = ''
      return
    }
    if ((prior !== owner || folder !== priorFolder) && canHost.value && !state.value.lab) void enterHarness()
  }
)
let offArchive: (() => void) | undefined
let offHost: (() => void) | undefined
let off: (() => void) | undefined
onMounted(() => {
  off = window.ag.listen(apply)
  offArchive = window.ag.onArchive?.(() => {
    void leaveHarness('tasks')
  })
  offHost = window.ag.onExit?.(() => {
    if (inHarness.value) {
      surface.value = 'error'
      startup.value = { ready: false, failure: 'exited', safe: startup.value.safe }
    }
    hostedRoute.value = ''
  })
  window.addEventListener('keydown', hotkey)
  window.addEventListener('online', network)
  window.addEventListener('offline', network)
  void send({ type: 'state' })
})
onUnmounted(() => {
  off?.()
  offHost?.()
  offArchive?.()
  window.removeEventListener('keydown', hotkey)
  window.removeEventListener('online', network)
  window.removeEventListener('offline', network)
})
</script>

<template>
  <div
    class="desktop"
    :data-platform="windowPlatform"
    :style="style"
    :class="{ compact, dragging, 'rail-shown': !inHarness && rail && !compact && !!state.account }"
    @click="modelMenu = false"
  >
    <header
      class="titlebar"
      :data-zone="panel === 'usage' ? 'observe' : panel === 'settings' ? 'core' : 'apps'"
    >
      <div class="caption">
        <div class="identity">
          <!-- Keep the frame still during startup and recovery. Only a mounted
               workbench gets the native caption layout. -->
          <svg
            v-if="!ready || inHarness"
            :class="surface === 'ready' ? 'caption-mark' : 'ag-mark'"
            aria-hidden="true"
            :viewBox="`${-markPad} ${-markPad} ${markWidth} ${markHeight}`"
            :width="markWidth * markScale"
            :height="markHeight * markScale"
            preserveAspectRatio="xMidYMid meet"
            fill="currentColor"
          >
            <path :d="AG_MARK_A" />
            <path :d="AG_MARK_G" />
          </svg>
          <div v-else class="brand"><AgGlitchMark :size="39" /><GlitchText text="AG_&gt;" /></div>
          <span v-if="!ready || inHarness" class="edition">AG_&gt;</span>
        </div>
        <template v-if="ready && state.account && !state.restoreBlocked">
          <button
            v-if="!inHarness"
            ref="railToggle"
            class="icon"
            :aria-label="tr('切换侧栏')"
            :aria-keyshortcuts="mac ? 'Meta+B' : 'Control+B'"
            :title="tr('切换侧栏 · ') + mod + ' B'"
            :aria-expanded="rail"
            aria-controls="navigation"
            @click="toggleRail"
          >
            <PanelLeft />
          </button>
          <nav
            v-if="canHost && (!inHarness || state.lab || surface === 'error')"
            class="surface-tabs row"
            :aria-label="tr('工作方式')"
          >
            <button :aria-pressed="inHarness" :disabled="running" @click="!inHarness && enterHarness()">
              <MessagesSquare />{{ tr('工作台') }}
            </button>
            <button :aria-pressed="!inHarness && panel === 'tasks'" @click="leaveHarness('tasks')">
              <Network />{{ tr('指挥模式') }}
            </button>
          </nav>
          <div v-if="!inHarness" class="location-title row">
            <i class="square"></i><b>{{ title }}</b>
            <template v-if="panel === 'tasks'">
              <span class="muted slash">/</span>
              <span class="ellipsis">{{ task?.title || tr('新任务') }}</span>
            </template>
          </div>
        </template>
        <div class="trailing row">
          <ClosePreference v-if="ready && inHarness && surface === 'ready' && closePreference" :save="closePreference" :mac="mac" compact />
          <button
            v-if="!inHarness && windowLanguage"
            class="ag-language"
            type="button"
            :lang="uiLanguage === 'zh' ? 'en' : 'zh-CN'"
            :aria-label="uiLanguage === 'zh' ? 'Switch to English' : '切换到简体中文'"
            :title="uiLanguage === 'zh' ? 'Switch to English' : '切换到简体中文'"
            @click="switchLanguage"
          >
            {{ uiLanguage === 'zh' ? 'English' : '简体中文' }}
          </button>
          <span v-if="languageError" role="alert">{{
            tr('无法使用系统安全存储。请检查系统账户及磁盘权限。')
          }}</span>
          <span v-if="state.lab" class="lab">{{ tr('本机验收环境') }}</span>
          <template v-if="ready && state.account && !state.restoreBlocked">
            <span v-if="!online" class="row offline"><Alert />{{ tr('离线') }}</span>
            <template v-if="surface === 'ready' && startup.safe">
              <span
                class="row safe-mode"
                role="status"
                :title="pausedHelp"
                :aria-label="pausedLabel + ' ' + pausedHelp"
                ><Alert /><span>{{ pausedLabel }}</span></span
              >
              <button
                class="border"
                :title="tr('恢复插件并重新打开工作台')"
                :disabled="running"
                @click="enterHarness(true)"
              >
                {{ tr('恢复插件') }}
              </button>
            </template>
            <span
              v-else-if="surface === 'ready' && startup.plugins"
              class="row safe-mode"
              role="status"
              :title="tr('这些插件启动时出错，本次没有运行。可在工作台“插件”页更新、关闭或移除。')"
              :aria-label="
                tr('未能启动的插件：') +
                startup.plugins +
                ' ' +
                tr('这些插件启动时出错，本次没有运行。可在工作台“插件”页更新、关闭或移除。')
              "
              ><Alert /><span>{{ tr('未能启动的插件：') }}{{ startup.plugins }}</span></span
            >
            <template v-if="inHarness && (state.lab || surface === 'error')">
              <button
                class="native-group"
                :aria-label="tr('AG 分组和设置')"
                @click="leaveHarness('settings')"
                :title="'AG · ' + wallet?.group"
              >
                <Settings2 /><span class="ellipsis">{{ wallet?.group }}</span>
              </button>
              <button
                class="native-balance"
                :aria-label="tr('AG 用量与额度')"
                :title="usageLabel(state.usage) + ' ' + remaining"
                @click="leaveHarness('usage')"
              >
                <Activity /><span>{{ usageLabel(state.usage) }} {{ remaining }}</span>
              </button>
            </template>
            <button
              v-if="!inHarness"
              class="icon sync"
              :title="tr('同步模型与用量')"
              :aria-label="tr('同步模型与用量')"
              :disabled="busy || running"
              @click="send({ type: 'sync' })"
            >
              <RefreshCw :class="{ spin: busy }" />
            </button>
            <template v-if="inspectable">
              <button
                ref="progressToggle"
                :aria-label="tr('进度')"
                class="progress-toggle"
                :title="tr('任务进度')"
                :aria-keyshortcuts="
                  inspector !== 'files' ? (mac ? 'Meta+Alt+B' : 'Control+Alt+B') : undefined
                "
                :aria-expanded="inspector === 'progress'"
                aria-controls="inspection"
                @click="toggleInspector('progress')"
              >
                <ListTree /><span>{{ tr('进度') }}</span>
              </button>
              <button
                ref="inspectorToggle"
                :aria-label="tr('文件')"
                :aria-keyshortcuts="
                  inspector === 'files' ? (mac ? 'Meta+Alt+B' : 'Control+Alt+B') : undefined
                "
                class="files-toggle"
                :title="tr('任务文件 · 切换右栏 ') + mod + (mac ? ' ⌥ B' : ' Alt B')"
                :aria-expanded="inspector === 'files'"
                aria-controls="inspection"
                @click="toggleInspector('files')"
              >
                <PanelRight /><span>{{ tr('文件') }}</span
                ><span v-if="outputs.length" class="file-count">{{ outputs.length }}</span>
              </button>
            </template>
          </template>
        </div>
      </div>
    </header>
    <main v-if="!ready" class="start ag-startup">
      <StartupStatus role="status" :label="tr('正在打开工作区')" />
    </main>
    <main v-else-if="!state.account || state.restoreBlocked" class="login">
      <section class="cover">
        <div class="row spread">
          <span>AG_&gt; / Workspace</span><span class="chips"><i /><i /><i /><i /></span>
        </div>
        <Sheets />
        <div class="row spread">
          <span>DeepSeek Harness</span><span>{{ platformName }}</span>
        </div>
      </section>
      <section class="entry">
        <div v-if="!state.account && state.draftCleanupUnconfirmed" class="notice" role="alert">
          <Alert />{{ tr('AG 无法确认是否已清除未发送的草稿。本机可能仍保留加密副本。') }}
        </div>
        <div v-if="state.restoreBlocked" class="entry-body">
          <AgGlitchMark :size="82" label="AG STUDIO" />
          <h1>{{ tr('无法打开本机数据') }}</h1>
          <p>{{ tr('请先完全退出 AG。处理后重新打开应用。') }}</p>
          <div class="notice" role="alert"><Alert />{{ issues[state.issue ?? 'storage'] }}</div>
        </div>
        <div v-else-if="state.deliveryChoice" class="entry-body">
          <AgGlitchMark :size="82" label="AG STUDIO" />
          <DeliveryChoice :choice="state.deliveryChoice" :busy="busy" @send="send" />
        </div>
        <div v-else class="entry-body">
          <AgGlitchMark :size="82" label="AG STUDIO" />
          <h1>
            {{
              state.revoking
                ? tr('退出 AG')
                : state.pairing
                  ? tr('在浏览器中确认')
                  : pendingDevice
                    ? tr('等待主管分配')
                    : tr('登录 AG')
            }}
          </h1>
          <p v-if="pendingDevice" role="alert" class="enrollment-note">
            {{ tr('设备已登记。请把设备代号交给主管，为所选分组分配密钥后再登录。') }}
          </p>
          <p v-else>
            {{
              state.revoking
                ? tr('本机已退出。正在通知 AG 撤销这台设备的访问授权。')
                : state.pairing
                  ? tr('核对授权页上的配对码，确认使用的分组。授权后会自动返回这里。')
                  : state.lab
                    ? tr('浏览器会自动登录一次性测试账户。核对配对码后，授权本机使用测试模型。')
                    : tr('使用你的 AG 账户，自动同步可用模型和额度。')
            }}
          </p>
          <div v-if="state.pairing" class="row pairing" role="status">
            <Spinner class="spin" />{{ state.pairing }}
          </div>
          <div v-if="notice && (!pendingDevice || !online)" class="notice" role="alert">
            <Alert />{{ issues[notice] }}
          </div>
          <div v-if="pendingDevice" class="installation-code">
            <div class="row spread">
              <label for="installation-id">{{ tr('设备代号') }}</label>
              <span role="status" aria-live="polite">{{
                deviceCopy === 'copied'
                  ? tr('已复制')
                  : deviceCopy === 'manual'
                    ? tr('已选中，请手动复制')
                    : ''
              }}</span>
            </div>
            <div class="code-field">
              <input
                id="installation-id"
                ref="deviceCode"
                type="text"
                dir="ltr"
                readonly
                spellcheck="false"
                :value="pendingDevice"
                @focus="deviceCode?.select()"
              />
              <button
                type="button"
                @click="copyDeviceCode"
                :aria-label="tr('复制设备代号')"
                :title="tr('复制设备代号')"
              >
                <Check v-if="deviceCopy === 'copied'" /><Copy v-else />
              </button>
            </div>
          </div>
          <div v-if="state.revoking" role="status" aria-live="polite" class="row pairing">
            <Spinner class="spin" />{{ tr('正在撤销本机授权') }}
          </div>
          <button v-else-if="state.pairing" class="large border" @click="send({ type: 'cancelLogin' })">
            {{ tr('取消登录') }}
          </button>
          <button
            v-else
            class="primary large spread"
            :disabled="busy || !online"
            @click="send({ type: 'login' })"
          >
            {{
              busy
                ? state.offlineRevoke
                  ? tr('正在撤销本机授权')
                  : tr('正在连接 AG')
                : tr('用 AG 账户登录')
            }}<Spinner v-if="busy" class="spin" /><ArrowRight v-else />
          </button>
          <button
            v-if="state.offlineRevoke && !state.revoking && !busy"
            class="border"
            @click="send({ type: 'retryRevoke' })"
          >
            <RefreshCw />{{ state.issue === 'cancelCleanup' ? tr('重试清理') : tr('重试撤销') }}
          </button>
          <small class="row muted"
            ><ShieldCheck />{{
              state.lab ? tr('本地模型 · 不使用正式账户和余额') : tr('通过系统浏览器在 api.getag.org 授权')
            }}</small
          >
        </div>
      </section>
    </main>
    <main
      v-else-if="inHarness"
      class="start native-loading ag-startup"
      :aria-hidden="surface === 'ready' || undefined"
      aria-live="polite"
    >
      <template v-if="surface === 'error'">
        <Alert aria-hidden="true" />
        <h2>{{ tr('工作台未能打开') }}</h2>
        <p class="ag-recovery-advice"><span v-for="(part, i) in recoveryLines" :key="i">{{ part }}</span></p>
        <button class="primary" :disabled="recovering" @click="enterHarness(true)">
          {{ tr('重新打开工作台') }}
        </button>
        <button v-if="advice.safe" class="border" :disabled="recovering" @click="enterHarness(true, 'safe')">
          {{ tr('暂停插件并重新打开') }}
        </button>
        <button
          v-if="advice.reset"
          class="border"
          :disabled="recovering"
          @click="enterHarness(true, 'reset')"
        >
          <Spinner v-if="recovering" class="spin" />{{ tr('重置工作台插件设置…') }}
        </button>
        <button class="border" :disabled="recovering" @click="leaveHarness('settings')">
          {{ tr('AG 设置') }}
        </button>
        <small v-if="advice.safe" class="muted">{{
          tr('暂停只影响本次启动。正常重启时会使用已保存的设置和各项链接的开关状态。')
        }}</small>
        <small class="muted">{{ tr('参考：') }}{{ advice.reference }}</small>
      </template>
      <StartupStatus
        v-else-if="surface === 'opening'"
        role="status"
        :label="tr('正在打开工作区')"
      />
    </main>
    <div v-else class="shell">
      <div v-if="drawer" class="scrim" @click="collapse(drawer === 'rail' ? 'rail' : 'inspector')"></div>
      <aside v-if="rail" id="navigation" class="rail" :aria-label="tr('任务侧栏')">
        <div class="rail-top">
          <button class="primary" :disabled="running" @click="choose('tasks')">
            <Plus />{{ tr('新任务') }}<kbd>{{ mod }} N</kbd>
          </button>
        </div>
        <div class="section-title"><i class="square"></i>{{ tr('最近任务') }}</div>
        <nav :aria-label="tr('最近任务')" class="recents">
          <p v-if="!state.tasks.length" class="tiny muted">{{ tr('任务会保留在本机') }}</p>
          <button
            v-for="t in state.tasks"
            :key="t.id"
            :aria-current="task?.id === t.id && panel === 'tasks' ? 'page' : undefined"
            :disabled="running && t.id !== state.active"
            :title="t.title"
            @click="choose('tasks', t.id)"
          >
            <Spinner v-if="state.active === t.id" class="spin" /><MessagesSquare v-else /><span
              class="ellipsis"
              >{{ t.title }}</span
            >
          </button>
        </nav>
        <div class="footnav">
          <button
            data-zone="observe"
            :aria-current="panel === 'usage' ? 'page' : undefined"
            @click="choose('usage')"
          >
            <Activity /><span>{{ tr('用量与额度') }}</span
            ><span class="balance ellipsis" :title="remaining">{{ remaining }}</span>
          </button>
          <button :aria-current="panel === 'settings' ? 'page' : undefined" @click="choose('settings')">
            <Settings2 />{{ tr('设置') }}
          </button>
        </div>
        <button class="account" @click="choose('settings')">
          <span class="avatar">{{ state.account.name.slice(0, 1).toUpperCase() }}</span><span
            class="ellipsis"
            >{{ state.account.name }}</span
          ><Ellipsis />
        </button>
      </aside>
      <PaneDivider
        v-if="rail"
        side="rail"
        :label="tr('任务侧栏')"
        controls="navigation"
        :width="panes.width.rail"
        :max="panes.max.rail"
        @preview="previewWidth('rail', $event)"
        @commit="remember('rail', $event)"
        @reset="remember('rail')"
        @collapse="collapse('rail')"
      />
      <section class="mainpane" :inert="!!drawer">
        <DeliveryChoice
          v-if="state.deliveryChoice"
          :choice="state.deliveryChoice"
          :busy="busy"
          @send="send"
        />
        <div v-if="notice" role="alert" class="notice" :class="{ 'restore-group': restoreGroups.length }">
          <Alert />
          <span>{{
            restoreGroups.length && wallet && !wallet.keyId
              ? tr('当前分组尚未开通，请先载入模型或切换分组。')
              : issues[notice]
          }}</span>
          <label v-if="restoreGroups.length">
            {{ tr('默认分组') }}
            <select class="default-wallet" :disabled="running || busy" value="" @change="restoreGroup">
              <option value="" disabled>{{ tr('选择分组') }}</option>
              <option v-for="group in restoreGroups" :key="group.groupId" :value="group.groupId">
                {{ group.group }}
              </option>
            </select>
          </label>
          <button
            v-if="state.issue === 'noGroup' || state.issue === 'quota' || state.issue === 'noModels'"
            @click="send({ type: 'manage' })"
          >
            {{ tr('查看 AG') }}<ExternalLink />
          </button>
        </div>
        <div v-if="state.exported" class="row saved-note" role="status">
          <FileCheck2 />{{ tr('已另存为') }} {{ state.exported }}
        </div>
        <div v-if="panel === 'usage'" class="page">
          <div class="content">
            <h2>{{ tr('用量与额度') }}</h2>
            <p class="muted">
              {{ tr('账户余额由各分组共享。适用订阅时，按订阅额度结算。')
              }}{{ state.lab ? tr('测试账目不扣真实余额。') : '' }}
            </p>
            <section class="metric">
              <small data-zone="money" class="row"><i class="square" />{{ usageLabel(state.usage) }}</small>
              <strong>{{ remaining }}</strong><span v-if="state.usage?.remaining != null">USD</span>
              <p v-if="state.usage?.kind === 'subscription' && state.usage.plan">{{ state.usage.plan }}</p>
            </section>
            <h3>{{ tr('用量明细 ·') }} {{ wallet?.group }}</h3>
            <dl>
              <div v-for="period in state.usage?.windows" :key="period.name">
                <dt>{{ period.name }}{{ tr('已用 / 限额') }}</dt>
                <dd>{{ money(period.used) }} / {{ money(period.limit) }}</dd>
              </div>
              <div>
                <dt>{{ tr('今日请求') }}</dt>
                <dd>{{ number(state.usage?.today) }}</dd>
              </div>
              <div>
                <dt>{{ tr('累计请求') }}</dt>
                <dd>{{ number(state.usage?.requests) }}</dd>
              </div>
              <div>
                <dt>{{ tr('累计 Token') }}</dt>
                <dd>{{ number(state.usage?.tokens) }}</dd>
              </div>
              <div>
                <dt>{{ tr('累计实际费用') }}</dt>
                <dd>{{ money(state.usage?.cost) }}</dd>
              </div>
            </dl>
            <small class="muted"
              >{{ tr('按密钥 #') }}{{ wallet?.keyId ?? '—' }} {{ tr('统计 ·') }}
              {{ state.usage ? time(state.usage.at) + tr(' 同步') : tr('等待同步')
              }}{{ tr('。站内记账可能稍有延迟。') }}</small
            >
            <ul
              v-if="(state.wallets?.length ?? 0) > 1"
              class="wallet-ledgers"
              :aria-label="tr('已查询的各分组用量')"
            >
              <template v-for="item in wallets" :key="item.groupId">
                <li v-if="state.walletUsage?.[item.groupId]">
                  <b>{{ item.group }}</b>
                  <span
                    >{{ number(state.walletUsage[item.groupId].requests) }}
                    {{ tr('次请求 ·', state.walletUsage[item.groupId].requests) }}
                    {{ money(state.walletUsage[item.groupId].cost) }} ·
                    {{ time(state.walletUsage[item.groupId].at) }}</span
                  >
                </li>
              </template>
            </ul>
            <button class="border" @click="send({ type: 'manage' })">
              {{ tr('查看 AG 用量明细') }}<ExternalLink />
            </button>
          </div>
        </div>
        <div v-else-if="panel === 'settings'" class="page">
          <div class="content">
            <h2>{{ tr('设置') }}</h2>
            <ClosePreference v-if="closePreference" :save="closePreference" :mac="mac" />
            <dl>
              <div>
                <dt>{{ tr('外观') }}</dt>
                <dd class="row segments">
                  <button
                    v-for="option in ['system', 'light', 'dark'] as const"
                    :key="option"
                    :aria-pressed="state.theme === option"
                    @click="send({ type: 'theme', theme: option })"
                  >
                    <component :is="{ system: Monitor, light: Sun, dark: Moon }[option]" />{{
                      { system: tr('跟随系统'), light: tr('浅色'), dark: tr('深色') }[option]
                    }}
                  </button>
                </dd>
              </div>
              <div>
                <dt>{{ tr('指挥模式默认权限') }}</dt>
                <dd>
                  <PermissionPicker
                    settings
                    :value="defaultMode"
                    :default-mode="defaultMode"
                    :disabled="busy || running"
                    @change="changeMode"
                  />
                </dd>
              </div>
              <div>
                <dt>{{ tr('工作区') }}</dt>
                <dd>
                  <span class="ellipsis path" :title="state.workspace">{{
                    state.workspace ? folderLabel : tr('未选择')
                  }}</span><button class="border" :disabled="running" @click="send({ type: 'workspace' })">
                    <FolderOpen />{{ tr('选择文件夹') }}
                  </button>
                </dd>
              </div>
              <div>
                <dt>{{ tr('AG 账户') }}</dt>
                <dd>{{ state.account.name }}</dd>
              </div>
              <div>
                <dt>{{ tr('默认分组') }}</dt>
                <dd>
                  <select
                    class="default-wallet"
                    :aria-label="tr('默认分组')"
                    :disabled="running || busy"
                    :value="state.defaultWallet ?? state.account.groupId"
                    @change="switchWallet('default', Number(($event.target as HTMLSelectElement).value))"
                  >
                    <option v-for="w in wallets" :key="w.groupId" :value="w.groupId">{{ w.group }}</option>
                  </select>
                </dd>
              </div>
              <div>
                <dt>{{ tr('当前会话') }}</dt>
                <dd>{{ wallet?.group ?? tr('原分组已失效') }}</dd>
              </div>
              <div>
                <dt>{{ tr('记忆与指令') }}</dt>
                <dd>
                  <button class="border" :disabled="running || busy" @click="openMemory('account')">
                    <BookOpen />{{ tr('全局记忆') }}
                  </button>
                </dd>
              </div>
              <div>
                <dt>{{ tr('设备信任至') }}</dt>
                <dd>{{ new Date(state.account.expires).toLocaleDateString(dateLocale()) }}</dd>
              </div>
              <div>
                <dt>{{ tr('本地引擎') }}</dt>
                <dd>DeepSeek Harness · 0.3.0-rc.1</dd>
              </div>
            </dl>
            <p class="muted">
              {{
                tr(
                  '分组决定可选模型与路由。同一分组内可以搭配多个模型，余额统一结算。新建对话时使用默认分组。已固定的会话保留原选择。首次使用其他已授权分组时，AG 会为它建立一条设备记录。'
                )
              }}
            </p>
            <p class="muted">
              {{
                tr(
                  '关闭窗口后保留登录。退出会请求撤销本设备的全部分组授权。若要增加未授权的分组，请重新登录并核对授权范围。'
                )
              }}
            </p>
            <div v-if="state.lab" class="review-reopen">
              <button class="border" :disabled="busy || running" @click="send({ type: 'reopenReview' })">
                <RefreshCw />{{ tr('重开本机审阅') }}
              </button>
              <p class="muted">
                {{
                  tr(
                    '在同一次审阅中重开窗口，可验证设备信任、默认分组与本机记忆。直接关闭窗口会结束临时环境。'
                  )
                }}
              </p>
            </div>
            <button class="border" @click="logout"><LogOut />{{ tr('退出并撤销本机授权') }}</button>
          </div>
        </div>
        <div v-else-if="!state.workspace" class="start first">
          <FolderPlus />
          <h2>{{ tr('选择工作区') }}</h2>
          <p class="muted">
            {{ tr('选中的文件夹将作为 Harness 的工作目录。你可以在输入框下方切换访问权限。') }}
          </p>
          <button class="primary" @click="send({ type: 'workspace' })">
            {{ tr('选择本地文件夹') }}<ArrowRight />
          </button>
        </div>
        <div v-else class="work">
          <div class="chat" :class="{ empty: !task }">
            <div v-if="!task" class="welcome">
              <div class="row eyebrow" data-zone="connect">
                <i class="square" />{{ wallet?.group ?? tr('未授权的分组') }}
              </div>
              <h1>{{ tr('今天要完成什么？') }}</h1>
            </div>
            <div
              v-else
              ref="history"
              class="history"
              tabindex="0"
              role="region"
              :aria-label="tr('任务对话')"
              @scroll.passive="trackScroll"
            >
              <article v-for="turn in task.turns" :key="turn.id" tabindex="-1" :data-turn="turn.id">
                <div class="turn">
                  <small class="row muted"
                    ><span class="who">{{ tr('你') }}</span
                    >{{ time(turn.at) }}</small
                  >
                  <p class="written">{{ turn.input }}</p>
                  <div v-for="name in turn.files" :key="name" class="row tiny muted">
                    <Paperclip />{{ name }}
                  </div>
                </div>
                <div class="turn assistant">
                  <small class="row muted"
                    ><strong class="who">AG_&gt;</strong
                    ><span class="ellipsis" :title="turn.model">{{ turn.model }}</span>
                    <span v-if="turn.walletName" class="ellipsis" :title="turn.walletName"
                      >· {{ turn.walletName }}</span
                    >
                    <BookOpen v-if="turn.memoryUsed" :aria-label="tr('本轮已使用记忆或指令')" />
                  </small>
                  <div role="status" class="run-options">
                    <button
                      class="trace row"
                      :title="tr('查看本轮进度 · ') + phases[turn.phase]"
                      @click="openRun(turn.id)"
                    >
                      <Check v-if="turn.phase === 'done'" /><Square
                        v-else-if="turn.phase === 'stopped'"
                      /><Alert v-else-if="turn.error" /><Spinner v-else class="spin" /> {{ phases[turn.phase]
                      }}<span v-if="turn.steps > 0"
                        >· {{ turn.steps }} {{ tr('次模型请求', turn.steps) }}</span
                      ><ChevronRight />
                    </button>
                    <button
                      class="map-execution row"
                      v-if="turn.workflow?.profile === 'graph'"
                      @click="executionId = turn.id"
                    >
                      <Network />{{ tr('执行图') }}
                    </button>
                  </div>
                  <details v-if="turn.operations?.length" class="tool-summary">
                    <summary>
                      <ApprovalIcon
                        v-if="turn.permission && turn.permission !== 'chat'"
                        :mode="turn.permission"
                      />
                      {{
                        !turn.permission
                          ? tr('工具')
                          : turn.permission === 'chat'
                            ? permissionNames.chat
                            : approvalLabel(turn.permission)
                      }}
                      · {{ turn.operations.length }} {{ tr('次工具操作', turn.operations.length) }}
                    </summary>
                    <div v-for="op in turn.operations" :key="op.id" class="row">
                      <span class="ellipsis"
                        >{{ op.stage ? op.stage + ' · ' : '' }}{{ toolLabel(op.tool) }}</span
                      >
                      <span class="muted ellipsis">{{ op.model }}</span>
                      <span :class="{ error: op.status === 'failed' || op.status === 'denied' }">{{
                        toolStatus[op.status]
                      }}</span>
                    </div>
                  </details>
                  <WorkflowProgress
                    v-if="turn.workflow && (inspector !== 'progress' || compact)"
                    :flow="turn.workflow"
                  />
                  <MarkdownText v-if="turn.answer && turn.phase === 'done'" :text="turn.answer" />
                  <p v-else-if="turn.answer" class="written">{{ turn.answer }}</p>
                  <p v-if="turn.error" class="notice"><Alert />{{ issues[turn.error] }}</p>
                  <button
                    v-if="turn.error === 'firstRequestSize' && !turn.workflow && turn.steps === 0"
                    type="button"
                    :disabled="running || busy || !!text || !!state.attachments.length || task?.id !== state.currentTask"
                    @click="restoreUnsentText(turn.id)"
                  >{{ uiLanguage === 'zh' ? '取回文字编辑（不含附件）' : 'Edit original text without attachments' }}</button>
                  <button v-for="file in turn.drafts" :key="file.id" class="file-row" @click="review(file)">
                    <FileCheck2 v-if="file.saved" /><FileText v-else /><span class="ellipsis">{{
                      file.name
                    }}</span>
                    <small>{{ file.saved ? tr('已保存') : tr('检查并保存') }}</small><ChevronRight />
                  </button>
                  <div v-if="turn.answer && turn.phase === 'done'" class="row answer-actions">
                    <button class="copy" @click="copy(turn)">
                      <Copy />{{ copied === turn.id ? tr('已复制') : tr('复制答复') }}
                    </button>
                    <button
                      class="copy"
                      :disabled="running || busy"
                      @click="openMemory('task', turn.answer)"
                      :title="tr('编辑后再保存到记忆库')"
                    >
                      <BookmarkPlus />{{ tr('记住') }}
                    </button>
                    <button
                      v-if="!turn.drafts.length && exportableBody(turn.answer)"
                      :disabled="running || busy"
                      class="copy"
                      :title="tr('另存为 Markdown、PDF 或纯文本，不会再次请求模型')"
                      @click="send({ type: 'exportAnswer', id: turn.id })"
                    >
                      <Download />{{ tr('导出答复') }}
                    </button>
                    <span v-else-if="!turn.drafts.length" class="muted">
                      {{ uiLanguage === 'zh'
                        ? '此答复不符合文件要求（正文最多 128 KiB）。仍可复制原文。'
                        : 'This reply cannot be saved as a file (128 KiB text limit). You can still copy it.' }}
                    </span>
                  </div>
                </div>
              </article>
            </div>
            <div class="editor">
              <div class="compose">
                <p v-if="!running && !menuModels.length && directory.chatOnly.length" role="status" class="muted">
                  {{ uiLanguage === 'zh'
                    ? '当前分组仅支持对话。请在本次会话权限中选择「仅对话」，如有文件生成请求，请选择「仅在聊天中回复」。'
                    : 'Only chat models are available. Choose Chat only in session permissions. For a document request, also choose to reply in chat only.' }}
                </p>
                <p v-else-if="!running && !useBoard && directory.retained" role="status" class="muted">
                  <bdi>{{ directory.retained.name }}</bdi> · {{ directory.retained.reason }}
                </p>
                <div v-if="!running" class="command-strip" :class="{ planning: !!workflow || !!activeGraph }">
                  <div v-if="activeGraph" class="picked-graph">
                    <div class="row spread">
                      <b class="row"
                        ><Network />{{ tr('自定义指挥 ·') }} {{ activeGraph.nodes.length }}
                        {{ tr('步', activeGraph.nodes.length) }}</b
                      ><button @click="useBoard = false">{{ tr('回到单模型') }}<X /></button>
                    </div>
                    <div class="graph-summary">
                      <span v-for="(row, i) in graphPlan?.stages.slice(0, 4)" :key="row.id"
                        >{{ i + 1 }} {{ row.label }} · {{ row.walletName }} / {{ graphModelName(row.model) }}</span
                      >
                      <button class="more-steps" v-if="activeGraph.nodes.length > 4" @click="openBoard">
                        {{ tr('另有') }} {{ activeGraph.nodes.length - 4 }}
                        {{ tr('步 · 查看全部', activeGraph.nodes.length - 4) }}
                      </button>
                    </div>
                    <small class="muted">{{
                      graphSummary(quote?.total ?? activeGraph.nodes.length, !!graphPlan?.outputs)
                    }}</small>
                  </div>
                  <WorkflowPicker
                    v-if="!activeGraph && wallet?.platform"
                    v-model="workflow"
                    :models="menuModels"
                    :primary="state.model"
                    :text="text"
                    :plan="plan"
                    :tools="mode !== 'chat'"
                    :has-images="hasImages"
                    :disabled="busy"
                  />
                  <button
                    class="studio-button"
                    :aria-label="tr('指挥画布')"
                    :title="prefs?.graph ? tr('编辑此会话的指挥布局') : tr('自由安排模型和分组')"
                    :disabled="busy || !wallet || !model"
                    @click="openBoard"
                  >
                    <Network />{{ prefs?.graph ? tr('编辑画布') : tr('指挥画布') }}
                  </button>
                  <PermissionPicker
                    :value="mode"
                    :default-mode="defaultMode"
                    :disabled="busy"
                    @change="changeMode"
                  />
                  <button
                    class="book-button"
                    :aria-label="tr('记忆与指令')"
                    :disabled="busy"
                    :title="tr('全局及会话记忆、AGENTS.md')"
                    @click="openMemory()"
                  >
                    <BookOpen />{{ tr('记忆') }}<span v-if="references">{{ references }}</span>
                  </button>
                </div>
                <div v-if="state.attachments.length" class="row attachments">
                  <button
                    v-for="item in state.attachments"
                    :key="item.id"
                    :title="tr('移除 ') + item.name"
                    @click="send({ type: 'detach', id: item.id })"
                  >
                    <FileText /><span class="ellipsis">{{ item.name }}</span
                    ><X />
                  </button>
                </div>
                <div v-if="prior && !running" class="output-choice row">
                  <label>
                    {{ uiLanguage === 'zh' ? '本次带入' : 'Include this time' }}
                    <select v-model="historyUse" :disabled="busy">
                      <option value="">
                        {{ prior.count
                          ? (uiLanguage === 'zh' ? '最近 ' + prior.count + ' 轮（共 ' + prior.total + ' 轮已完成）'
                            : 'Most recent ' + prior.count + ' of ' + prior.total + ' completed turns')
                          : (uiLanguage === 'zh' ? '上一轮较长，请选择范围' : 'Long previous turn · choose what to include') }}
                      </option>
                      <option v-if="prior.count !== 1" value="last" :disabled="!!lastTooLarge">{{ uiLanguage === 'zh' ? '完整上一轮（最近完成）' : 'Last completed turn in full' }}</option>
                      <option value="none">{{ uiLanguage === 'zh' ? '只用本次输入和附件' : 'Current input and files only' }}</option>
                    </select>
                  </label>
                  <small role="status">
                    {{ uiLanguage === 'zh'
                      ? '不重传旧附件，记忆设置不变。' + (graphPlan || plan ? '仅末步带入。' : '')
                      : 'No past attachments. Memory settings stay in effect. ' + (graphPlan || plan ? 'History goes to the final step only. ' : '') }}
                    {{ lastTooLarge
                      ? (uiLanguage === 'zh'
                        ? '仅上一轮就超出 6 MiB 请求限制。可复制原文或选择只用本次输入。'
                        : 'The last turn alone exceeds 6 MiB. Copy the original text or choose current input only.')
                      : historyUse === 'last' || (!prior.count && !historyUse)
                      ? (uiLanguage === 'zh'
                        ? '带入全文可能增加用量和费用，仍受模型窗口和整包 6 MiB 限制。'
                        : 'Full text may increase usage and cost. The model window and 6 MiB request limit still apply.')
                      : '' }}
                  </small>
                </div>
                <div v-if="requested && !running" class="output-choice row">
                  <span>{{
                    chatOnly ? tr('仅在聊天中回复') : tr('本次可生成 ') + labels[requested] + tr(' 文件')
                  }}</span>
                  <button type="button" :disabled="busy" @click="chatOnly = !chatOnly">
                    {{ chatOnly ? tr('允许生成文件') : tr('仅在聊天中回复') }}
                  </button>
                </div>
                <textarea
                  ref="editor"
                  v-model="text"
                  :aria-label="tr('任务内容')"
                  rows="2"
                  maxlength="12000"
                  :placeholder="
                    task ? tr('继续提问，或补充一份文件…') : tr('描述你的任务，或添加需要处理的文件…')
                  "
                  @keydown.enter="
                    e => {
                      if (!e.shiftKey && !e.isComposing && e.keyCode !== 229) {
                        e.preventDefault()
                        submit()
                      }
                    }
                  "
                ></textarea>
                <div class="actions row">
                  <button
                    :title="tr('添加文件')"
                    :aria-label="tr('添加文件')"
                    class="icon"
                    :disabled="running || busy"
                    @click="send({ type: 'attach' })"
                  >
                    <Paperclip />
                  </button>
                  <WalletPicker
                    :wallets="wallets"
                    :selected="wallet"
                    :default-id="state.defaultWallet ?? state.account.groupId"
                    :pinned="!!prefs?.wallet"
                    :disabled="running || busy"
                    :issue="state.issue ? issues[state.issue] : undefined"
                    :custom="!!activeGraph"
                    @change="switchWallet"
                  />
                  <div class="picker" @click.stop>
                    <button
                      class="model"
                      :disabled="running || !menuModels.length"
                      :aria-expanded="modelMenu"
                      :aria-label="tr('选择模型')"
                      @click="modelMenu = !modelMenu"
                    >
                      <Cpu /><span class="ellipsis">{{
                        currentOption?.name || directory.retained?.name || (menuModels.length ? tr('请选择模型') : tr('没有可用模型'))
                      }}</span
                      ><ChevronDown />
                    </button>
                    <div v-if="modelMenu" class="menu" :aria-label="tr('可用模型')">
                      <small class="muted">{{ wallet?.group ?? tr('未授权的分组') }}</small>
                      <small v-if="directory.chatOnly.length" class="muted">
                        {{ uiLanguage === 'zh' ? '仅对话模型需在本次会话权限中选择「仅对话」，并关闭文件生成。'
                          : 'For chat-only models, choose Chat only in session permissions and turn off file generation.' }}
                      </small>
                      <template v-for="section in menuSections" :key="section.key">
                        <small class="muted" dir="auto">{{ section.name }}</small>
                      <button
                        v-for="m in section.models"
                        :key="m.id"
                        :title="m.id"
                        :aria-pressed="state.model === m.id"
                        @click="chooseModel(m.id)"
                      >
                        <bdi>{{ m.name }}{{ m.detail ? ' · ' + m.detail : '' }}</bdi>
                        <small v-if="m.chatOnly">{{ tr('仅对话') }}</small>
                        <small v-if="m.images">{{ tr('图片') }}</small>
                        <Check v-if="model?.id === m.id" />
                      </button>
                      </template>
                    </div>
                  </div>
                  <button
                    v-if="running"
                    class="primary square-button"
                    :title="tr('停止任务')"
                    :aria-label="tr('停止任务')"
                    :disabled="
                      runStop?.status === 'pending' || (!!task?.turns.at(-1)?.workflow && !activeRunId)
                    "
                    @click="activeRunId ? stopRun(activeRunId) : send({ type: 'stop' })"
                  >
                    <Square fill="currentColor" :size="14" />
                  </button>
                  <button
                    v-else
                    class="primary square-button"
                    :title="tr('发送任务')"
                    :aria-label="tr('发送任务')"
                    :disabled="!enabled"
                    @click="submit"
                  >
                    <ArrowUp />
                  </button>
                </div>
              </div>
              <div v-if="!task" class="examples">
                <button v-for="[name, prompt] in examples" :key="name" @click="pickExample(prompt)">
                  {{ name }}<ArrowRight />
                </button>
              </div>
            </div>
          </div>
        </div>
        <footer v-if="inspectable" class="row notes">
          <button class="location" :title="state.workspace" @click="choose('settings')">
            <HardDrive /><span class="ellipsis">{{ folderLabel }}</span>
          </button>
          <span v-if="state.attachments.length" class="ellipsis">{{ tr('发送时包含所选文件') }}</span>
          <button v-if="task && !following" class="latest border" @click="scrollEnd">
            <ArrowDown />{{ tr('回到最新') }}
          </button>
          <span v-else class="keys muted">{{ tr('Enter 发送 · Shift + Enter 换行') }}</span>
        </footer>
      </section>
      <PaneDivider
        v-if="inspector"
        side="inspector"
        :label="tr('任务检查栏')"
        controls="inspection"
        :width="panes.width.inspector"
        :max="panes.max.inspector"
        @preview="previewWidth('inspector', $event)"
        @commit="remember('inspector', $event)"
        @reset="remember('inspector')"
        @collapse="collapse('inspector')"
      />
      <aside
        v-if="inspector"
        id="inspection"
        :aria-label="tr('任务检查栏')"
        class="inspector"
        :class="{ files: inspector === 'files' }"
      >
        <div class="row spread inspector-title">
          <b>{{ inspector === 'files' ? tr('任务文件') : tr('任务进度') }}</b>
          <button
            :aria-label="inspector === 'files' ? tr('关闭文件栏') : tr('关闭进度栏')"
            class="icon"
            @click="collapse('inspector')"
          >
            <X />
          </button>
        </div>
        <div ref="logElement" :key="inspector" class="inspector-body" tabindex="0">
          <RunLog
            v-if="inspector === 'progress'"
            :turns="task?.turns ?? []"
            :focus="focusRun"
            @jump="jump"
            @inspect="executionId = $event"
          />
          <template v-else>
            <p class="muted">
              {{
                outputs.length
                  ? tr('点击文件查看内容和保存位置。')
                  : tr('对话不会自动生成附件。需要文件时，可明确指定格式，或点击答复下的「导出答复」。')
              }}
            </p>
            <button v-for="item in outputs" :key="item.id" class="file-row" @click="review(item)">
              <FileCheck2 v-if="item.saved" /><FileText v-else /><span class="ellipsis">{{ item.name }}</span>
              <ChevronRight />
            </button>
          </template>
        </div>
      </aside>
    </div>
    <RunNetwork
      v-if="inspection?.workflow && state.account"
      sdk
      :key="inspection.id"
      :turn="inspection"
      :flow="inspection.workflow"
      :running="activeRunId === inspection.id"
      :stop-state="inspectionStop"
      @close="executionId = undefined"
      @stop="stopRun"
    />
    <MemoryEditor
      v-if="booksOpen && state.account"
      :account="personal"
      :task="prefs?.memory"
      :allow-task="!!state.workspace"
      :scope="noteScope"
      :seed="seed"
      :disabled="busy"
      :issue="formError"
      @close="
        () => {
          booksOpen = false
          seed = ''
        }
      "
      @save="saveBooks"
    />
    <CommandCanvas
      v-if="boardOpen && state.account && wallet && model"
      :wallets="wallets"
      :wallet="wallet.groupId"
      :model="model.id"
      :catalogs="state.catalogs ?? { [wallet.groupId]: state.models }"
      :saved="prefs?.graph"
      :templates="state.templates ?? []"
      @store="storeTemplate"
      @remove-template="removeTemplate"
      :busy="busy"
      :has-images="hasImages"
      :issue="formError"
      @close="boardOpen = false"
      @save="saveGraph"
      @catalog="readCatalog"
    />
    <ActionReview
      v-if="state.approval || state.question"
      :key="state.approval?.id ?? state.question?.id"
      :action="state.approval"
      :form="state.question"
      :disabled="busy"
      @reply="send"
    />
    <dialog ref="dialog" @cancel="closeDialog">
      <div v-if="preview" class="modal">
        <div class="row spread">
          <h3 class="ellipsis">{{ preview.name }}</h3>
          <button :aria-label="tr('关闭')" class="icon" @click="closeDialog"><X /></button>
        </div>
        <div class="row spread">
          <small class="muted"
            >{{ preview.saved ? tr('已保存到') : tr('检查后可保存到') }}
            <span :title="state.workspace">{{ folderLabel }}</span></small
          >
          <button
            v-if="!preview.name.toLowerCase().endsWith('.txt')"
            class="copy view-mode"
            @click="showSource = !showSource"
          >
            {{ showSource ? tr('阅读预览') : tr('查看原文') }}
          </button>
        </div>
        <div class="document" tabindex="0">
          <pre v-if="showSource">{{ preview.body }}</pre>
          <MarkdownText v-else :text="preview.body" />
        </div>
        <p v-if="state.issue" role="alert" class="notice"><Alert />{{ issues[state.issue] }}</p>
        <div class="row end">
          <button v-if="preview.saved" class="border" @click="send({ type: 'show', id: preview.id })">
            <FolderOpen />{{ tr('定位文件') }}
          </button>
          <button class="border" :disabled="busy" @click="save(preview, 'export')">{{ tr('另存为') }}</button>
          <button
            v-if="preview.saved"
            class="primary"
            :disabled="busy"
            @click="send({ type: 'open', id: preview.id })"
          >
            <ExternalLink />{{ tr('打开文件') }}
          </button>
          <button v-else class="primary" :disabled="busy" @click="save(preview, 'save')">
            <Check />{{ tr('确认保存') }}
          </button>
        </div>
      </div>
      <div v-if="approval && quote" class="modal request-check">
        <h3>{{ tr('确认本轮指挥任务') }}</h3>
        <div class="row spread review-total">
          <span
            >{{ activeGraph?.nodes.length ?? plan?.stages.length }}
            {{ tr('个步骤 ·', activeGraph?.nodes.length ?? plan?.stages.length) }} {{ quote.rows.length }}
            {{ tr('个分组', quote.rows.length) }}</span
          ><b>{{ tr('最多') }} {{ quote.total }} {{ tr('次请求', quote.total) }}</b>
        </div>
        <div v-if="joining && joining.widest > 4" class="join-hint">
          <p v-if="joining.impossible" role="alert">{{ issues.graphInputs }}</p>
          <p v-else>
            {{ tr('「') }}{{ joining.step }}{{ tr('」汇入') }} {{ joining.widest }}
            {{ tr('份结果。单步可接收 48,000 个字符，平均每份约') }}
            {{ joining.average.toLocaleString(dateLocale()) }} {{ tr('字。超限会停止，建议分层汇总。') }}
          </p>
        </div>
        <div class="review-rows" role="list" :aria-label="tr('分组请求上限')">
          <div class="row spread" role="listitem" v-for="w in quote.rows" :key="w.wallet">
            <span>{{ w.name }}</span><b>{{ w.requests }} {{ tr('次', w.requests) }}</b>
          </div>
        </div>
        <p v-if="mode !== 'chat'" class="muted">
          <ApprovalIcon :mode="mode" /> {{ approvalLabel(mode) }}
          {{ tr('· 所有节点都可请求工具，已计入工具后续请求上限。')
          }}{{ mode === 'auto' ? tr('自动审核也会消耗请求次数。') : '' }}
        </p>
        <p v-if="requested && !chatOnly && graphPlan && !graphPlan.outputs" class="muted">
          {{ tr('已计入最后一步可能用于生成文件的额外一次请求。') }}
        </p>
        <p>
          {{
            tr(
              '各分组共享账户余额，适用订阅时使用订阅额度。输入、附件和已启用的记忆会传给所选模型。任务可随时停止，已发出的请求仍可能计费。'
            )
          }}
        </p>
        <div class="row end">
          <button class="border" autofocus @click="closeDialog">{{ tr('返回检查') }}</button>
          <button class="primary" :disabled="!enabled || joining?.impossible" @click="authorizeRun">
            {{ tr('确认并发送') }}
          </button>
        </div>
      </div>
      <div v-if="confirming" class="modal confirm">
        <h3>{{ tr('退出此设备？') }}</h3>
        <p>
          {{
            tr(
              '退出会停止任务、尝试清除未发送的草稿，并请求撤销本机所有分组的授权。工作区中已保存的文件会保留。此账户已保存的工作台会话及其中的反馈会留在本机。'
            )
          }}
        </p>
        <div class="row end">
          <button class="border" @click="closeDialog">{{ tr('取消') }}</button><button
            class="primary"
            @click="confirmLogout"
          >
            {{ tr('确认退出') }}
          </button>
        </div>
      </div>
    </dialog>
  </div>
</template>
