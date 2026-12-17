<script setup lang="ts">
import { englishUI, tr, joinNames } from '../i18n.ts'

import { tokenNumber } from '../capabilities.ts'
import { effortName } from '../thinking.ts'
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { AG_MARK_A, AG_MARK_G, AG_MARK_WIDTH, AG_MARK_HEIGHT } from '@brand/agMark'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  ErrorOctagon,
  PanelRight,
  Square,
  Warning,
  X
} from './glyphs.ts'
import { strikePath } from '../turn-activity.ts'
import '../native/turn-activity.css'
import { issues, type Turn, type WorkflowTrace } from '../shared.ts'
import ApprovalIcon from './ApprovalIcon.vue'
import { approvalLabel } from '../approval.ts'
import { attention, details } from '../graph-audit.ts'
import { plannedModels } from '../graph-access.ts'
import { phases, stageStates } from './progress.ts'
import { currentStage, executionMap } from './execution.ts'
import { graphModelName, modelFamily } from './network.ts'
import NetworkStage from './NetworkStage.vue'
import PaneDivider from './PaneDivider.vue'
import MarkdownText from './MarkdownText.ts'

// Each value belongs to the actor's most recent request. It is not the
// sum of all input tokens billed to this step, or a keyboard instruction.
type Usage = { tokens?: number; context?: number }
const exact = new Intl.NumberFormat('en-GB')
const count = (value?: number) => (value === undefined ? '—' : exact.format(value))
const meterHint = (usage: Usage) =>
  tr('上次输入') +
  ' ' +
  count(usage.tokens) +
  ' tokens · ' +
  tr('上下文上限') +
  ' ' +
  count(usage.context) +
  ' tokens'
const meterText = (usage: Usage) =>
  tr('上次输入') + ' ' + tokenNumber(usage.tokens) + ' / ' + tokenNumber(usage.context) + ' tokens'

const props = defineProps<{
  turn: Turn
  flow: WorkflowTrace
  sdk?: boolean
  running: boolean
  hostIssue?: string
  stopState?: 'pending' | 'failed' | 'disabled'
  viewSession?: (id: string) => void
}>()
const emit = defineEmits<{ close: []; stop: [id: string] }>()
// VI-00192. Only the host can end the run. Keep the same focusable control
// through a request and a possible retry, including in Studio's shadow root.
const stopping = computed(() => props.running && props.stopState === 'pending')
const stopFailed = computed(() => props.running && props.stopState === 'failed')
const stopDisabled = computed(() => stopping.value || props.stopState === 'disabled')
const stopButton = ref<HTMLButtonElement>()
const returnButton = ref<HTMLButtonElement>()
function requestStop() {
  if (props.running && !stopDisabled.value) emit('stop', props.turn.id)
}
watch(
  () => props.running,
  running => {
    if (!running && stopButton.value?.matches(':focus'))
      nextTick(() => returnButton.value?.focus({ preventScroll: true }))
  }
)
// One mount per turn. Reuse the original geometry and route cache across streamed snapshots.
const sheet = executionMap(props.flow)
const groups = props.flow.groupDelegation === true ? plannedModels(props.flow) : undefined
const pane = ref<HTMLDialogElement>()
const plane = ref<InstanceType<typeof NetworkStage>>()
const sidebar = ref<HTMLElement>()
const drawerBack = ref<HTMLButtonElement>()
const list = computed(() => props.flow.stages)
const timeline = computed(() => new Map(list.value.map(s => [s.id!, s])))
const status = computed(() => new Map(list.value.map(s => [s.id!, s.state])))
const requestCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const { id, steps } of list.value) {
    if (id && Number.isSafeInteger(steps) && steps >= 0) counts.set(id, steps)
  }
  return counts
})
const runningSteps = computed(() => list.value.filter(s => s.state === 'active'))
const done = computed(() => list.value.filter(s => s.state === 'done').length)
const focusId = computed(() => currentStage(list.value)?.id)
const cursor = ref(focusId.value)
const selection = computed(() => (cursor.value ? [cursor.value] : []))
const pick = computed(() => (cursor.value ? timeline.value.get(cursor.value) : undefined))
const family = computed(() => (pick.value?.model ? modelFamily(pick.value.model) : undefined))
const flagged = computed(() => list.value.filter(s => s.id && (s.state === 'failed' || attention(s.audit))))
const runLabel = computed(() => {
  if (stopping.value) return tr('停止中')
  if (props.running) return tr('执行中')
  if (props.turn.phase === 'failed') return tr('失败')
  if (props.turn.phase === 'done' && flagged.value.length) return tr('执行结束')
  return phases[props.turn.phase]
})
const runIssue = computed(() => {
  const { error, phase } = props.turn
  if (typeof error === 'string' && Object.hasOwn(issues, error)) return issues[error]
  // The live host supplies a localized issue. Stored traces may only have the phase.
  if (props.running) return
  if (props.hostIssue) return props.hostIssue
  if (phase === 'stopped') return issues.cancelled
  if (phase === 'failed')
    return phases.failed + ' · ' + (sheet && flagged.value.length ? tr('查看需核对的步骤') : tr('核对会话'))
})
const audit = computed(() => details(pick.value?.audit))
const delegation = computed(() => {
  const step = pick.value
  if (!step?.wallet || step.inputOnly || props.flow.groupDelegation === undefined) return
  if (props.flow.groupDelegation === false) return step.model
  return joinNames([...(groups?.get(step.wallet) ?? [])])
})
function nextAlert() {
  const list = flagged.value
  if (!list.length) return
  const next = (list.findIndex(s => s.id === cursor.value) + 1) % list.length
  jump(list[next].id!)
}
const place = computed(() => (cursor.value ? sheet?.index.order.get(cursor.value) : undefined))
const links = computed(() => {
  if (!cursor.value || !sheet) return []
  return [
    { label: tr('接收自'), ids: sheet.index.prior.get(cursor.value) ?? [] },
    { label: tr('传给'), ids: sheet.index.next.get(cursor.value) ?? [] }
  ]
})
const answer = computed(() => {
  if (!pick.value || pick.value.state !== 'done') return ''
  if (pick.value.result) return pick.value.result
  if (!props.flow.outputs && pick.value.id === list.value.at(-1)?.id && props.turn.phase === 'done')
    return props.turn.answer
  return ''
})
// VI-00190. Browsing suspends camera follow only. The host still owns the run.
const followMode = ref<'off' | 'following' | 'paused'>('off')
const watching = computed(() => followMode.value === 'following')
function pauseFollow() {
  if (watching.value) followMode.value = 'paused'
}
const pageHidden = ref(document.hidden)
function visibilityChanged() {
  pageHidden.value = document.hidden
}
const size = ref(innerWidth)
const docked = computed(() => size.value >= 930)
const detail = ref(docked.value)
const drawer = computed(() => detail.value && !docked.value)
watch(
  drawer,
  open => {
    if (open && !sidebar.value?.matches(':focus-within')) drawerBack.value?.focus({ preventScroll: true })
  },
  { flush: 'post' }
)
function focusGraph() {
  const target =
    pane.value?.querySelector<HTMLElement>('.drawing .board-node.current .drag-face') ??
    pane.value?.querySelector<HTMLElement>('.drawing .viewport')
  target?.focus({ preventScroll: true })
}
function hideInspector() {
  detail.value = false
  nextTick(focusGraph)
}
const panelWidth = ref(335)
const preview = ref<number>()
const maximum = computed(() => Math.min(510, Math.floor(size.value * 0.45)))
const width = computed(() => Math.min(preview.value ?? panelWidth.value, maximum.value))
const branchPage = ref([0, 0])
const batch = 8
function stepNumber(id: string) {
  const order = sheet?.index.order.get(id)
  return order === undefined ? '' : String(order + 1).padStart(2, '0')
}
function choose(id: string, inspect = true, reveal = false) {
  if (!sheet?.index.nodes.has(id)) return
  cursor.value = id
  if (inspect) detail.value = true
  if (reveal) nextTick(() => plane.value?.show(id))
}
function inspect(ids: string[]) {
  pauseFollow()
  const id = ids.at(-1)
  if (id) choose(id)
}
function jump(id: string) {
  pauseFollow()
  choose(id, true, true)
}
function follow() {
  followMode.value = watching.value ? 'off' : 'following'
  if (watching.value && focusId.value) choose(focusId.value, docked.value, true)
}
watch(focusId, id => {
  if (id && watching.value) choose(id, docked.value, true)
})
watch(cursor, () => {
  branchPage.value = [0, 0]
  if (sidebar.value) sidebar.value.scrollTop = 0
  // The selected branch button can disappear from the new dependency list.
  // Retain keyboard navigation in the dialog after that DOM replacement.
  nextTick(() => {
    const root = pane.value?.getRootNode()
    if (
      pane.value?.open &&
      !pane.value.contains(root instanceof ShadowRoot ? root.activeElement : document.activeElement)
    ) {
      if (sidebar.value) sidebar.value.querySelector<HTMLElement>('.step-key')?.focus({ preventScroll: true })
      else focusGraph()
    }
  })
})
function windowSize() {
  size.value = innerWidth
  plane.value?.cancel()
}
function keys(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
  if (plane.value?.handle(e)) {
    if (drawer.value) {
      const key = e.key.toLowerCase()
      if (key === 'f' && !e.ctrlKey && !e.metaKey) hideInspector()
      else if (['f', 't', '?', 'f1'].includes(key)) detail.value = false
    }
    e.preventDefault()
    pauseFollow()
  }
}
onMounted(() => {
  pane.value?.showModal()
  nextTick(() => plane.value?.fit())
  window.addEventListener('resize', windowSize)
  document.addEventListener('visibilitychange', visibilityChanged)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', visibilityChanged)
  window.removeEventListener('resize', windowSize)
  pane.value?.close()
})
</script>
<template>
  <dialog
    ref="pane"
    class="command-editor run-inspection"
    aria-labelledby="run-title"
    @cancel.prevent="drawer && sheet ? hideInspector() : emit('close')"
    @keydown="keys"
  >
    <div
      class="board-frame"
      :class="{ docked, detail, overlay: size < 620 }"
      :style="{ '--inspector-width': width + 'px' }"
    >
      <header class="row spread">
        <h2 id="run-title" class="row">
          <svg
            class="studio-mark"
            aria-hidden="true"
            fill="currentColor"
            :viewBox="`0 0 ${AG_MARK_WIDTH} ${AG_MARK_HEIGHT}`"
          >
            <path :d="AG_MARK_A" />
            <path :d="AG_MARK_G" />
          </svg>
          {{ tr('执行图') }}<span>{{ tr('只读') }}</span>
        </h2>
        <div class="row frame-actions">
          <button
            v-if="sheet"
            class="icon"
            :aria-label="tr('执行详情')"
            :title="tr('执行详情')"
            :aria-expanded="detail"
            :aria-controls="detail ? 'run-info' : undefined"
            @click="detail = !detail"
          >
            <PanelRight />
          </button>
          <button
            class="icon"
            :aria-label="tr('关闭执行图')"
            :title="tr('关闭执行图')"
            @click="emit('close')"
          >
            <X />
          </button>
        </div>
      </header>
      <div class="row tools">
        <b role="status">{{ tr('已完成') }} {{ done }} / {{ list.length }} {{ tr('步', list.length) }}</b>
        <span v-if="list.length && list.length <= 8" class="run-meter" aria-hidden="true">
          <i v-for="n in list.length" :key="n" :class="{ filled: n <= done }" />
        </span>
        <button
          class="attention"
          v-if="sheet && flagged.length"
          @click="nextAlert"
          :title="tr('查看需核对的步骤')"
          :aria-label="tr('查看需核对的步骤')"
        >
          <Warning />{{ tr('需核对') }} {{ flagged.length }}
        </button>
        <div v-if="sheet && runningSteps.length" class="row now">
          <button
            v-for="s in runningSteps"
            :key="s.id"
            class="now-step"
            :title="stageStates[s.state] + ' · ' + s.label"
            @click="jump(s.id!)"
          >
            <span class="source-number">{{ stepNumber(s.id!) }}</span><span class="ellipsis">{{
              s.label
            }}</span>
          </button>
        </div>
        <button
          class="auto"
          v-if="sheet && running"
          :aria-label="tr('跟随执行')"
          :title="tr('跟随执行')"
          :aria-pressed="watching"
          :aria-description="followMode === 'paused' ? tr('跟随已暂停') : undefined"
          @click="follow"
        >
          <Crosshair />
          <span class="follow-label" aria-hidden="true">
            <span :class="{ inactive: followMode === 'paused' }">{{ tr('跟随执行') }}</span>
            <span :class="{ inactive: followMode !== 'paused' }">{{ tr('跟随已暂停') }}</span>
          </span>
        </button>
        <span
          class="run-state"
          :class="{ auto: !running || !sheet, issue: turn.phase === 'failed' }"
          role="status"
        >
          <svg
            v-if="running"
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 14 14"
            :data-ag-activity="pageHidden ? 'hidden' : 'running'"
          >
            <path :d="strikePath" fill="currentColor" />
          </svg>
          <ErrorOctagon v-else-if="turn.phase === 'failed'" />
          {{ runLabel }}
        </span>
      </div>
      <div v-if="sheet" class="board-body">
        <NetworkStage
          ref="plane"
          :inert="detail && size < 620"
          :graph="sheet.graph"
          :index="sheet.index"
          :wallets="sheet.wallets"
          :selection="selection"
          :statuses="status"
          :request-counts="requestCounts"
          @select="inspect"
          @pointerdown.capture="pauseFollow"
          @click.capture="pauseFollow"
          @wheel.capture.passive="pauseFollow"
        />
        <PaneDivider
          v-if="docked && detail"
          :label="tr('执行详情栏')"
          side="inspector"
          controls="run-info"
          :width="width"
          :max="maximum"
          @preview="preview = $event"
          @commit="
            w => {
              panelWidth = w
              preview = undefined
            }
          "
          @reset="panelWidth = 335"
          @collapse="hideInspector"
        />
        <aside
          v-if="detail"
          id="run-info"
          ref="sidebar"
          class="step-inspector"
          :aria-label="tr('步骤记录')"
          @wheel.passive="pauseFollow"
          @click.capture="pauseFollow"
        >
          <button
            v-if="drawer"
            ref="drawerBack"
            class="drawer-back"
            :aria-label="tr('返回执行图')"
            @click="hideInspector"
          >
            <ChevronLeft />{{ tr('返回执行图') }}
          </button>
          <div class="row spread inspector-tools">
            <strong>{{ tr('步骤记录') }}</strong>
            <div class="row">
              <button
                class="icon"
                :aria-label="tr('上一个节点')"
                :title="tr('上一个节点')"
                :disabled="!place"
                @click="jump(sheet.graph.nodes[place! - 1].id)"
              >
                <ChevronLeft />
              </button>
              <button
                class="icon"
                :aria-label="tr('下一个节点')"
                :title="tr('下一个节点')"
                :disabled="place === undefined || place === list.length - 1"
                @click="jump(sheet.graph.nodes[place! + 1].id)"
              >
                <ChevronRight />
              </button>
            </div>
          </div>
          <template v-if="pick && cursor">
            <div class="step-heading">
              <div class="step-key" tabindex="-1">
                <span class="step-number">{{ stepNumber(cursor) }}</span>
                <b>{{ pick.label }}</b>
              </div>
              <div class="step-result" :class="pick.state" role="status">
                <ErrorOctagon v-if="pick.state === 'failed'" />
                <Check v-else-if="pick.state === 'done'" />
                <Square v-else-if="pick.state === 'stopped'" fill="currentColor" />
                <span
                  >{{ pick.state === 'failed' ? tr('失败') : stageStates[pick.state] }} · {{ pick.steps }}
                  {{ tr('次模型请求', pick.steps) }}</span
                >
              </div>
              <div class="model-detail">
                <strong :title="pick.model"
                  ><i
                    v-if="family"
                    class="family-chip"
                    role="img"
                    :title="family.name"
                    :aria-label="family.name"
                    :style="{ backgroundColor: family.fill }"
                  />{{ graphModelName(pick.model) }}</strong
                >
                <div class="muted">{{ pick.walletName }}</div>
              </div>
              <div class="muted" v-if="sdk && pick.sdkLimit">
                {{ englishUI() ? 'Request limit for this step' : '本步请求上限' }} {{ pick.sdkLimit }}
              </div>
              <div class="muted" v-else-if="!sdk && flow.stepLimit">{{ tr('每步请求上限') }} {{ flow.stepLimit }}</div>
              <div v-if="pick.context || pick.effort" class="stage-usage">
                <span>{{ tr('推理 ·') }} {{ effortName(pick.effort) }}</span>
                <span class="request-usage" :title="meterHint(pick)">{{ meterText(pick) }}</span>
              </div>
            </div>
            <button
              type="button"
              v-if="pick.sessionId && viewSession"
              class="border stage-chat"
              @click="viewSession(pick.sessionId)"
            >
              {{ tr('打开步骤会话') }} <ArrowRight />
            </button>
            <div v-for="(group, j) in links" :key="group.label" class="relations">
              <div class="row spread">
                <strong>{{ group.label }} · {{ group.ids.length }}</strong>
                <div v-if="group.ids.length > batch" class="row">
                  <button
                    class="icon"
                    :aria-label="group.label + tr('上一页')"
                    :disabled="!branchPage[j]"
                    @click="branchPage[j]--"
                  >
                    <ChevronLeft />
                  </button>
                  {{ branchPage[j] + 1 }} / {{ Math.ceil(group.ids.length / batch) }}
                  <button
                    class="icon"
                    :aria-label="group.label + tr('下一页')"
                    :disabled="(branchPage[j] + 1) * batch >= group.ids.length"
                    @click="branchPage[j]++"
                  >
                    <ChevronRight />
                  </button>
                </div>
              </div>
              <span class="muted" v-if="!group.ids.length">{{
                j ? tr('输出到对话') : tr('直接接收本轮任务')
              }}</span>
              <button
                v-for="id in group.ids.slice(batch * branchPage[j], batch * (branchPage[j] + 1))"
                :key="id"
                class="branch"
                :title="timeline.get(id)?.label"
                @click="jump(id)"
              >
                <span class="source-number">{{ stepNumber(id) }}</span>
                <span class="branch-name">{{ timeline.get(id)?.label }}</span>
                <small :class="status.get(id)">{{
                  status.get(id) === 'failed' ? tr('失败') : stageStates[status.get(id)!]
                }}</small><ArrowRight />
              </button>
            </div>
            <div v-if="pick.inputOnly || pick.delegates || flow.access">
              <ApprovalIcon v-if="!pick.inputOnly && flow.access" :mode="flow.access" />
              {{
                pick.inputOnly ? tr('禁用工具') : flow.access ? approvalLabel(flow.access) : tr('跟随会话')
              }}
              <template v-if="pick.delegates">
                {{ tr('· 委派') }} {{ pick.delegates }} {{ tr('个子智能体', pick.delegates) }}</template
              >
            </div>
            <details v-if="delegation" :key="'delegation-' + cursor">
              <summary>{{ tr('本轮委派模型范围') }}</summary>
              <p class="written">{{ delegation }}</p>
            </details>
            <div
              v-if="audit.agents.length"
              class="agent-events"
              :class="{ interrupted: pick.audit?.failed || pick.audit?.stopped }"
            >
              {{ audit.agents.join(' · ') }}
            </div>
            <template v-if="viewSession && pick.agents?.length">
              <button
                class="border stage-chat"
                type="button"
                v-for="(child, i) in pick.agents"
                :key="child.id"
                @click="viewSession?.(child.id)"
              >
                <span
                  ><strong>{{ tr('子智能体', 1) }} {{ i + 1 }} · {{ child.model }}</strong>
                  <span class="muted stage-usage">
                    <span>{{ tr('推理 ·') }} {{ effortName(child.effort) }}</span>
                    <span class="request-usage" :title="meterHint(child)">{{ meterText(child) }}</span>
                  </span> </span
                ><ArrowRight />
              </button>
            </template>
            <div class="muted" v-else-if="pick.delegateModels?.length">
              {{ tr('子智能体模型 ·', pick.delegateModels.length) }} {{ joinNames(pick.delegateModels) }}
            </div>
            <div v-if="audit.issues.length" class="audit-notes" role="note">
              <div v-for="entry in audit.issues" :key="entry">{{ entry }}</div>
            </div>
            <details v-if="pick.instruction" :key="cursor">
              <summary>{{ tr('本步分工') }}</summary>
              <p class="written">{{ pick.instruction }}</p>
            </details>
            <div v-if="answer" class="output">
              <b>{{ tr('步骤结果') }}</b><MarkdownText :text="answer" />
            </div>
            <p v-else-if="pick.state === 'done' && turn.drafts.length" class="muted">
              {{ tr('本轮文件请回到对话预览。') }}
            </p>
          </template>
        </aside>
      </div>
      <div v-else class="no-run">{{ tr('这份执行记录缺少布局信息，请返回进度列表查看。') }}</div>
      <footer>
        <div class="status">
          <b>{{ turn.steps }} {{ tr('次模型请求', turn.steps) }}</b>
          <span v-if="runIssue" class="issue" role="status">{{ runIssue }}</span>
          <span v-if="stopFailed" id="run-stop-error" class="issue" role="alert">{{
            tr('未能确认停止请求。请检查任务状态后重试。')
          }}</span>
          <span v-else>{{ tr('打开执行图不会重复运行任务。') }}</span>
        </div>
        <button
          v-if="running"
          ref="stopButton"
          class="primary stop"
          :aria-busy="stopping"
          :aria-disabled="stopDisabled"
          :aria-describedby="stopFailed ? 'run-stop-error' : undefined"
          @keydown.enter="$event.repeat && $event.preventDefault()"
          @click="requestStop"
        >
          <Square :size="13" fill="currentColor" />
          {{ stopping ? tr('停止中') : stopFailed ? tr('重试停止') : tr('停止任务') }}
        </button>
        <button
          v-else
          ref="returnButton"
          class="border"
          @keydown.enter="$event.repeat && $event.preventDefault()"
          @click="emit('close')"
        >
          {{ tr('返回对话') }}
        </button>
      </footer>
    </div>
  </dialog>
</template>
<style scoped src="./command.css"></style>
<style scoped>
.run-inspection {
  --drawer-width: 335px;
}
.tools {
  gap: 8px 12px;
}
.tools b {
  font-variant-numeric: tabular-nums;
}
.run-meter,
.run-state,
.step-result,
.model-detail strong {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.run-meter {
  gap: 4px;
  max-width: min(17%, 172px);
}
.run-meter i {
  flex: 1 1 28px;
  width: 28px;
  height: 6px;
  border: 1px solid var(--field-edge);
}
.run-meter .filled {
  border-color: var(--frame-ink);
  background: var(--frame-ink);
}
.run-state,
.step-result {
  font-weight: 600;
}
.run-state {
  color: var(--ag-vi-run, var(--frame-ink));
  gap: 6px;
}
.run-state svg[data-ag-activity] {
  flex: none;
  width: var(--ag-vi-body-size, 14px);
  height: var(--ag-vi-body-size, 14px);
}
.run-inspection footer .stop[aria-disabled='true'] {
  color: var(--ag-vi-disabled, var(--muted));
  background: var(--frame-plane);
  box-shadow: inset 0 0 0 1px var(--field-edge);
  cursor: default;
}
.run-state svg:not([data-ag-activity]),
.step-result svg {
  width: var(--ag-vi-icon, 16px);
  height: var(--ag-vi-icon, 16px);
  flex: none;
}
/* A pointer-down can pause follow. Reserve both caption widths so the
   viewport cannot shift under the pointer halfway through a pan. */
.follow-label {
  display: grid;
}
.follow-label span {
  grid-area: 1 / 1;
}
.follow-label .inactive {
  visibility: hidden;
}
.tools .attention {
  color: var(--ag-vi-warn, var(--frame-issue));
  border: 1px solid currentColor;
}
.now {
  min-width: 0;
  flex: 1 1 96px;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: thin;
}
.now-step {
  max-width: 214px;
  padding-inline: 6px;
  flex: none;
}
.now-step:focus-visible {
  outline-offset: calc(-1 * var(--ag-vi-focus-width, 2px));
}
#run-info .step-heading {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.step-result {
  border-left: 3px solid currentColor;
  padding-inline-start: 10px;
  margin-block: 4px;
  font-variant-numeric: tabular-nums;
}
.step-result.failed,
.branch .failed {
  color: var(--frame-issue);
}
.step-result.done,
.branch .done,
.agent-events:not(.interrupted) {
  color: var(--ag-vi-ok, var(--ag-good-ink));
}
.model-detail strong {
  font: 520 var(--ag-vi-body-size, 14px) / var(--ag-vi-body-line, 23px) var(--frame-mono);
}
.audit-notes,
.stage-usage {
  display: flex;
  gap: 2px 10px;
  justify-content: space-between;
  flex-wrap: wrap;
  font-variant-numeric: tabular-nums;
}
.request-usage {
  cursor: help;
  text-wrap: pretty;
}
.stage-chat {
  width: 100%;
  text-align: left;
  justify-content: space-between;
  white-space: normal;
  overflow-wrap: anywhere;
}
.stage-chat > span {
  min-width: 0;
  display: grid;
  gap: 2px;
}
.agent-events.interrupted,
.audit-notes {
  border-left: 3px solid var(--ag-vi-warn, var(--frame-issue));
  padding-left: 10px;
}
#run-info details {
  margin: 0;
}
#run-info details p {
  white-space: pre-wrap;
}
#run-info summary {
  cursor: pointer;
  font-weight: 600;
  min-height: var(--ag-vi-compact-hit, 28px);
  line-height: var(--ag-vi-compact-hit, 28px);
}
.output,
.relations {
  border-top: 1px solid var(--fine);
  padding-top: 10px;
}
.output :deep(.reading) {
  font: var(--ag-vi-body-weight, 400) var(--ag-vi-body-size, 14px) / var(--ag-vi-body-line, 23px)
    var(--frame-font);
}
.relations .spread {
  flex-wrap: wrap;
  gap: 4px;
}
.relations .muted,
.relations strong,
.branch small {
  color: var(--muted);
  font: var(--meta-type);
}
.branch {
  width: 100%;
  justify-content: flex-start;
  text-align: left;
  white-space: normal;
  gap: 6px;
  padding: 5px 0;
}
#run-info .branch:active:enabled {
  background: var(--ag-vi-press, var(--fine));
}
.branch-name {
  flex: 1;
  min-width: 0;
}
.branch small {
  flex: none;
}
.no-run {
  display: grid;
  place-items: center;
  padding: 24px;
  text-align: center;
  overflow: auto;
  background: var(--frame-plane);
}
@media (max-width: 930px) {
  .tools {
    gap: 4px 8px;
  }
  .run-meter {
    display: none;
  }
}
@media (max-width: 650px) {
  .now {
    order: 3;
    flex-basis: 100%;
  }
  footer .status {
    flex: 1;
  }
}
@media (forced-colors: active) {
  .run-meter .filled {
    border: 3px solid CanvasText;
  }
}
</style>
