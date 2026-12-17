<script setup lang="ts">
import ClosePreference from '../ClosePreference.vue'
const closePreference = window.employeeLanguage.closePreference
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { AG_MARK_A, AG_MARK_G, AG_MARK_WIDTH, AG_MARK_HEIGHT } from '@brand/agMark'
import { titleHeight } from '../../chrome.ts'
import { tr } from '../../i18n.ts'
import { modelOptions } from '../../model-options.ts'
import { vendorSections } from '../../model-policy.ts'
import { uiLanguage } from '../reactive-language.ts'
import StartupStatus from '../StartupStatus.vue'
import type { EmployeeModel, EmployeeView, DeviceAction } from '../../managed-desktop.ts'
import type { Entry, Action } from './view.ts'
import { translate } from './copy.ts'
import ManagedDevice from './ManagedDevice.vue'

const api = window.employee
const mac = window.employeeLanguage.mac
const state = shallowRef<EmployeeView>()
const selected = ref('')
const pending = ref<Action | Entry | null>(null)
const failed = ref(false)
const reading = ref(false)
const now = ref(NaN)
const en = computed(() => uiLanguage.value === 'en')
const active = computed(() => state.value?.status.phase === 'active')
const opening = computed(() =>
  active.value && state.value?.busy === 'workspace' && !state.value.problem && !failed.value
)
const initialLabel = computed(() => {
  const view = state.value
  if (!view) return reading.value ? tr('正在读取设备…') : ''
  const status = view.status
  if (
    status.phase === 'starting' &&
    !view.busy &&
    !view.problem &&
    !failed.value &&
    !status.lastError &&
    !status.retirement &&
    status.revocation === 'none'
  )
    return translate(uiLanguage.value)('starting')
  return ''
})
// The presentation supplies labels only. Keep the assigned IDs and first
// occurrence order, including legacy models with no vendor disclosure.
type Choice = EmployeeModel & { name: string; detail?: string }
const directory = computed(() => {
  const view = state.value
  const display = active.value && view?.catalog
    ? view.catalog.models.filter(row => view.models.includes(row.id)) : []
  const { options, retained, chatOnly } = modelOptions(display, 'tools', selected.value || view?.selected, uiLanguage.value)
  const byId = new Map(options.map(model => [model.id, model] as const))
  // Only the current, still-authorised route may be reopened outside of
  // the selection list. It is not offered as another new choice.
  const existing = view?.selected && view.selected === selected.value && retained && view.routeActive
    ? display.find(m => m.id === view.selected && m.route?.tools && m.route.until > Date.now()) : undefined
  const saved = existing && retained ? { ...existing, ...retained } : undefined
  return { byId, sections: vendorSections(options), chatOnly: vendorSections(chatOnly), retained, saved }
})
const choice = computed(() => {
  const { byId, saved } = directory.value
  return byId.get(selected.value) ?? (saved?.chatOnly && !state.value?.routeActive ? undefined : saved)
})
function modelLabel(model: Choice) {
  return model.detail ? model.name + ' · ' + model.detail : model.name
}
const sync = ref<'idle' | 'busy' | 'success' | 'failed'>('idle')
let syncTicket = 0
async function syncModels() {
  const current = state.value
  if (!active.value || !current || current.busy || sync.value === 'busy') return
  const ticket = ++syncTicket
  sync.value = 'busy'
  try {
    const result = await api.action(current.generation, 'catalog')
    if (ticket !== syncTicket) return
    apply(result)
    if (ticket === syncTicket)
      sync.value = result.problem || !result.catalog ? 'failed' : 'success'
  } catch {
    if (ticket === syncTicket) sync.value = 'failed'
  }
}
const markWidth = AG_MARK_WIDTH + 16,
  markHeight = AG_MARK_HEIGHT + 16
let receipt = NaN
function apply(view: EmployeeView) {
  if (state.value && view.revision <= state.value.revision) return
  const previous = state.value?.status
  const changed =
    previous?.phase !== 'active' ||
    view.status.phase !== 'active' ||
    previous.device?.id !== view.status.device?.id ||
    previous.employee?.id !== view.status.employee?.id ||
    previous.group?.id !== view.status.group?.id
  if (changed) {
    ++syncTicket
    sync.value = 'idle'
    selected.value = ''
  }
  // A saved preference is a starting point, never a reason to undo a
  // newer manual choice. An already open live route remains authoritative.
  if (view.status.phase === 'active' && view.catalog) {
    if (selected.value && !view.models.includes(selected.value)) selected.value = ''
    if ((!selected.value || view.routeActive) && view.selected && view.models.includes(view.selected))
      selected.value = view.selected
  }
  receipt = performance.now()
  now.value = view.now
  state.value = view
  failed.value = false
}
const off = api.watch(apply)
const tick = setInterval(() => {
  if (state.value) now.value = state.value.now + performance.now() - receipt
}, 1000)
onBeforeUnmount(() => {
  off()
  clearInterval(tick)
})
async function readDevice() {
  if (state.value || reading.value) return
  reading.value = true
  failed.value = false
  try {
    apply(await api.read())
  } catch {
    // A watch publication can finish startup while this read is pending.
    if (!state.value) failed.value = true
  } finally {
    reading.value = false
  }
}
void readDevice()
async function action(op: DeviceAction) {
  if (!state.value) return
  if (op === 'workspace' && (!choice.value || !state.value.folder || state.value.busy)) return
  const editor = !['refresh', 'catalog', 'workspace', 'choose', 'device'].includes(op)
  if (editor) pending.value = op as Action
  try {
    apply(await api.action(state.value.generation, op, op === 'workspace' ? choice.value?.id : undefined))
  } catch {
    failed.value = true
  } finally {
    if (pending.value === op) pending.value = null
  }
}
async function secret(op: Entry, value: string) {
  if (!state.value || pending.value) return
  pending.value = op
  try {
    apply(await api.secret(state.value.generation, op, value))
  } finally {
    if (pending.value === op) pending.value = null
  }
}
const busy = computed<Action | Entry | null>(() => {
  const op = state.value?.busy
  return op === 'refresh' || op === 'catalog' || op === 'workspace' || op === 'choose' || op === 'device'
    ? null
    : (op ?? pending.value)
})
const changeLanguage = () => {
  void window.employeeLanguage.choose(en.value ? 'zh' : 'en').catch(() => {
    failed.value = true
  })
}
</script>
<template>
  <div
    class="desktop"
    :data-platform="mac ? 'darwin' : 'win32'"
    :style="{ '--caption-height': titleHeight + 'px' }"
  >
    <header class="titlebar">
      <div class="caption">
        <div class="identity">
          <svg
            class="caption-mark"
            aria-hidden="true"
            :viewBox="`-8 -8 ${markWidth} ${markHeight}`"
            :width="(markWidth * 18) / AG_MARK_HEIGHT"
            :height="(markHeight * 18) / AG_MARK_HEIGHT"
            fill="currentColor"
          >
            <path :d="AG_MARK_A" />
            <path :d="AG_MARK_G" />
          </svg>
          <span class="edition">AG_&gt;</span>
        </div>
        <div class="trailing row">
          <ClosePreference v-if="state?.workspace && closePreference" :save="closePreference" :mac="mac" compact />
          <button v-if="state?.workspace" @click="action('device')">
            {{ en ? 'Device and quota' : '设备与额度' }}
          </button>
          <button v-if="active" @click="action('lock')">{{ en ? 'Lock' : '锁定' }}</button>
          <button
            class="ag-language"
            :aria-label="en ? '切换到简体中文' : 'Switch to English'"
            @click="changeLanguage"
          >
            {{ en ? '中文' : 'English' }}
          </button>
        </div>
      </div>
    </header>
    <main v-if="initialLabel || opening" class="start ag-startup">
      <StartupStatus role="status" :label="initialLabel || tr('正在打开工作区')" />
    </main>
    <main v-else-if="!state" class="start">
      <div role="alert" class="message">
        {{ en ? 'Could not load device information.' : '无法读取设备信息。' }}
      </div>
      <button type="button" class="primary" :disabled="reading" @click="readDevice">{{ tr('重试') }}</button>
    </main>
    <template v-else-if="!state.workspace">
      <div v-if="failed || state?.problem" role="alert" class="message">
        {{
          state?.problem === 'history'
            ? en
              ? 'We couldn’t verify which account the previous local history belongs to. The original files are still on this computer. Use the original system account and its saved app data. Ask your administrator to confirm the pairing, then sign in again.'
              : '暂时无法确认本机旧资料属于哪个账户，原文件已保留。请使用原系统账户及其保留的应用数据，请管理员确认配对后再登录。'
            : state?.problem === 'workspace'
            ? en
              ? 'Could not open the workspace. Check the folder and try again.'
              : '无法打开工作区。请检查文件夹后重试。'
            : state?.problem === 'catalogue'
              ? en
                ? 'Could not load your models. Refresh to try again.'
                : '无法载入模型，请刷新后重试。'
              : en
                ? 'Device access is unavailable. Try again later.'
                : '暂时无法访问设备，请稍后重试。'
        }}
      </div>
      <div
        v-if="state && (active || ['offline', 'paused', 'unavailable'].includes(state.status.phase))"
        class="entry"
      >
        <template v-if="active">
          <h2 v-if="state.catalog" id="managed-group" class="group" dir="auto">{{ state.catalog.groupName }}</h2>
          <button class="border" :disabled="!!state.busy" @click="action('choose')">
            {{ state.folder ? (en ? 'Change folder' : '更换文件夹') : en ? 'Choose folder' : '选择文件夹' }}
          </button>
          <select
            v-model="selected"
            :aria-label="en ? 'Chat model' : '对话模型'"
            :aria-describedby="state.catalog ? 'managed-group' : undefined"
            :title="choice ? modelLabel(choice) : undefined"
            :disabled="(!!state.routeActive && !!state.selected && state.models.includes(state.selected)) || !!state.busy || !state.catalog"
          >
            <option value="" disabled>{{ en ? 'Choose a chat model' : '选择对话模型' }}</option>
            <option v-if="directory.saved" :value="directory.saved.id" disabled>{{ modelLabel(directory.saved) }}</option>
            <optgroup
              v-for="section in directory.sections"
              :key="section.key"
              :label="section.name"
              dir="auto"
            >
              <option v-for="model in section.models" :key="model.id" :value="model.id" dir="auto">
                {{ modelLabel(model) }}
              </option>
            </optgroup>
          </select>
          <button type="button" :disabled="!!state.busy || sync === 'busy'" @click="syncModels">
            {{ sync === 'busy' ? (en ? 'Syncing…' : '同步中…') : en ? 'Sync' : '同步' }}
          </button>
          <small v-if="sync === 'success' || (sync === 'failed' && !state.problem)" role="status">
            {{ sync === 'success' ? (en ? 'Models synced' : '模型已同步') : en ? 'Sync failed. Try again.' : '同步失败，请重试。' }}
          </small>
          <button
            class="primary"
            :disabled="!!state.busy || !choice || !state.folder"
            @click="action('workspace')"
          >
            {{ en ? 'Open workspace' : '打开工作区' }}
          </button>
        </template>
        <button :disabled="!!state.busy" @click="action('refresh')">{{ en ? 'Refresh' : '刷新' }}</button>
        <div v-if="active && state.catalog" class="terms" role="status">
          <template v-if="directory.retained">
            <bdi>{{ directory.retained.name }}</bdi> · {{ directory.retained.reason }}
          </template>
          <template v-if="!directory.byId.size && !choice && !directory.chatOnly.length">
            {{ en ? 'No chat models are available for this group.' : '当前分组没有可用的对话模型。' }}
          </template>
          <template v-else-if="choice">
            <bdi>{{ choice.brandName }}</bdi>
            <span>{{ choice.priceText ?? (en ? 'Unit price unavailable' : '单价暂不可用') }}</span>
          </template>
          <template v-else-if="state.selected && !directory.retained">
            {{ en ? 'Your previous model is unavailable. Choose another model.' : '原先的模型不可用，请重新选择。' }}
          </template>
          <div v-if="directory.chatOnly.length" class="chat-only">
            <p>{{ en
              ? 'Chat only. This workspace requires tools. Tool calls are unverified for these models.'
              : '仅对话。此工作台需要工具，以下模型的工具调用尚未验证。' }}</p>
            <div v-for="section in directory.chatOnly" :key="section.key">
              <bdi>{{ section.name }}</bdi>
              <div v-for="item in section.models" :key="item.id">
                <bdi :title="item.id">{{ modelLabel(item) }}</bdi>
                <span v-if="item.priceText"> · {{ item.priceText }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <ClosePreference v-if="closePreference && !state?.workspace" :save="closePreference" :mac="mac" />
      <ManagedDevice
        v-if="state"
        :key="state.inputEpoch"
        :status="state.status"
        :locale="uiLanguage"
        :now="now"
        :quota="state.quota"
        :allowance="state.allowance"
        :can-replace="state.canReplace"
        :busy="busy"
        :submit-secret="secret"
        @action="action"
      />
    </template>
  </div>
</template>
<style scoped>
.entry,
.message {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  padding: 12px;
  gap: 8px;
  border-bottom: 1px solid var(--ag-vi-rule, var(--ag-rule));
  font: var(--ag-vi-control-type, var(--control-type));
}
.entry {
  flex: 0 1 auto;
  flex-direction: row;
  min-height: 0;
  overflow-y: auto;
}
.chat-only { margin-block-start: 8px; }
.chat-only > div + div { margin-block-start: 6px; }
.entry button + button {
  margin-top: 0;
}
.group,
.terms {
  flex: 1 0 100%;
  min-width: 0;
  text-align: center;
  overflow-wrap: anywhere;
}
.terms {
  color: var(--ag-vi-quiet, var(--muted));
  font: var(--ag-vi-hint-type, var(--meta-type));
  font-variant-numeric: tabular-nums;
}
.terms:empty {
  display: none;
}
.terms bdi {
  margin-inline-end: 0.75em;
}
.message {
  color: var(--ag-vi-failure, var(--ag-crit-ink));
}
.entry select {
  min-height: max(2.5rem, var(--ag-vi-field-height, 2rem));
  max-width: min(100%, 24rem);
  min-width: 0;
  text-overflow: ellipsis;
  background: var(--ag-vi-paper, var(--ag-paper));
  color: var(--ag-vi-ink, var(--ag-ink));
  font: inherit;
  border: 1px solid var(--ag-vi-edge, var(--muted));
  padding: 0 8px;
}
.entry select:enabled:hover {
  background: var(--ag-vi-over, var(--ag-paper-2));
}
.entry select:enabled:active {
  background: var(--ag-vi-press, var(--ag-paper-2));
}
.entry select:disabled {
  opacity: 1;
  color: var(--ag-vi-disabled, var(--muted));
  background: var(--ag-vi-plane, var(--ag-paper-2));
}
.entry select:focus-visible {
  outline: var(--ag-vi-focus-width, 2px) solid var(--ag-vi-focus, var(--ag-ink));
  outline-offset: 2px;
}
</style>
