<script setup lang="ts">
import { tr } from '../i18n.ts'

import { computed, ref, onUnmounted } from 'vue'
import { ShieldCheck, Check, X } from './glyphs.ts'
import ApprovalIcon from './ApprovalIcon.vue'
import { approvalLabel, approvalOrder } from '../approval.ts'
import GraphModelChoices from './GraphModelChoices.vue'
import type { DiagramRoute, delegateOptions } from '../graph-models.ts'
import GraphTeam from './GraphTeam.vue'
import type { TeamLimits } from '../graph-access.ts'
import { graphModes, modeFor, requestCaps } from '../graph-access.ts'
import type { GraphAccess } from '../shared.ts'
const props = defineProps<{
  limits?: TeamLimits
  routes: DiagramRoute[]
  alternatives?: (ReturnType<typeof delegateOptions>[number] & { priceText?: string })[]
  delegates?: { wallet: number; model: string }[]
  busy?: boolean
  groupDelegation?: boolean
  access?: GraphAccess
  policy?: { preset: string; presets: string[]; depth: number; capacity: number }
  steps: number
  locked: number
  selected: number
  restricted: number
  limit: (typeof requestCaps)[number]
}>()
const emit = defineEmits<{
  limitsSaved: []
  allowGroup: [value: boolean]
  permit: [wallet: number, model: string, checked: boolean]
  choose: [mode?: GraphAccess]
  limit: [value: (typeof requestCaps)[number]]
  restrict: [value: boolean]
}>()
const inherited = computed(() => modeFor(props.policy?.preset))
const effective = computed(() => props.access ?? inherited.value)
const current = computed(() => (inherited.value ? approvalLabel(inherited.value) : tr('自定义')))
const label = computed(() => (props.access ? approvalLabel(props.access) : tr('跟随会话')))
const open = ref(false),
  section = ref<'diagram' | 'team' | 'models'>('diagram')
const trigger = ref<HTMLButtonElement>(),
  panel = ref<HTMLElement>()
// The actual height depends on the selected tab, delegated depth, language
// and display scale. Keep the trigger edge when possible, then slide up
// within the content viewport before introducing an inner scroll area.
let watchSize: ResizeObserver | undefined
let anchorHeight = 0
function position() {
  const area = trigger.value?.getBoundingClientRect()
  const menu = panel.value
  if (!menu || !area || !open.value) return
  const width = Math.min(menu.matches(':lang(en)') ? 552 : 432, window.innerWidth - 32)
  Object.assign(menu.style, {
    maxHeight: Math.max(1, window.innerHeight - 20) + 'px',
    left: Math.max(16, Math.min(window.innerWidth - width - 16, area.right - width)) + 'px',
    width: width + 'px'
  })
  const height = Math.ceil(menu.getBoundingClientRect().height)
  // A shorter tab must not move the tabs away from the pointer.
  anchorHeight = Math.max(anchorHeight, height)
  menu.style.top = Math.max(8, Math.min(area.bottom + 6, window.innerHeight - anchorHeight - 12)) + 'px'
}
function stopPositioning() {
  window.removeEventListener('resize', position)
  watchSize?.disconnect()
  watchSize = undefined
}
function toggle() {
  if (!panel.value) return
  if (open.value) return panel.value.hidePopover()
  open.value = true
  anchorHeight = 0
  panel.value.showPopover()
  position()
  watchSize?.disconnect()
  watchSize = new ResizeObserver(position)
  watchSize.observe(panel.value)
  window.addEventListener('resize', position)
  panel.value
    .querySelector<HTMLButtonElement>('[data-permission][aria-pressed="true"]')
    ?.focus({ preventScroll: true })
}
function onToggle() {
  open.value = !!panel.value?.matches(':popover-open')
  if (!open.value) {
    stopPositioning()
    section.value = 'diagram'
  }
}
function choose(mode?: GraphAccess) {
  emit('choose', mode)
  panel.value?.hidePopover()
  trigger.value?.focus({ preventScroll: true })
}
onUnmounted(stopPositioning)
</script>
<template>
  <button
    type="button"
    ref="trigger"
    :aria-label="tr('全图权限')"
    :title="tr('全图权限 · ') + label + (access ? '' : ' · ' + current)"
    :aria-expanded="open"
    class="graph-access"
    :class="{ picked: access, elevated: access === 'full' }"
    @click="toggle"
  >
    <ApprovalIcon v-if="effective" :mode="effective" /><ShieldCheck v-else /><span>{{ label }}</span>
  </button>
  <section
    ref="panel"
    popover="auto"
    :aria-label="tr('全图与子智能体权限')"
    class="access-menu"
    @toggle="onToggle"
    @keydown.stop
  >
    <div class="access-title row spread">
      <div class="access-tabs row" role="group" :aria-label="tr('指挥设置')">
        <button type="button" :aria-pressed="section === 'diagram'" @click="section = 'diagram'">
          {{ tr('全图权限') }}
        </button>
        <button
          type="button"
          :aria-pressed="section === 'team'"
          @click="section = 'team'"
          :aria-label="tr('子智能体设置')"
        >
          {{ tr('子智能体') }}
        </button>
        <button type="button" :aria-pressed="section === 'models'" @click="section = 'models'">
          {{ tr('模型授权') }}
        </button>
      </div>
      <button class="icon" type="button" :aria-label="tr('收起权限')" @click="panel?.hidePopover()">
        <X />
      </button>
    </div>
    <GraphTeam
      v-if="open"
      v-show="section === 'team'"
      :group-delegation="groupDelegation"
      @allow-group="v => emit('allowGroup', v)"
      :limits="limits"
      :depth="policy?.depth"
      :capacity="policy?.capacity"
      @saved="emit('limitsSaved')"
    />
    <GraphModelChoices
      v-show="section === 'models'"
      :models="limits?.models"
      :routes="routes"
      :alternatives="alternatives"
      :delegates="delegates"
      :busy="busy"
      @permit="(wallet, model, checked) => emit('permit', wallet, model, checked)"
      :group-delegation="groupDelegation"
      @allow-group="v => emit('allowGroup', v)"
    />
    <template v-if="section === 'diagram'">
      <div class="access-context">
        {{ steps }} {{ tr('个步骤 · 最多', steps) }} {{ steps * limit }}
        {{ tr('次请求 · 含子智能体', steps * limit) }}
      </div>
      <div class="access-choices">
        <button type="button" :aria-pressed="!access" data-permission="inherit" @click="choose()">
          <ApprovalIcon v-if="inherited" :mode="inherited" /><ShieldCheck v-else /><span>{{
            tr('跟随会话')
          }}</span
          ><small>{{ tr('当前为「') }}{{ current }}{{ tr('」。') }}</small
          ><Check class="selection-mark" />
        </button>
        <button
          v-for="mode in approvalOrder"
          :key="mode"
          type="button"
          :data-permission="mode"
          :aria-pressed="access === mode"
          :disabled="!policy?.presets.includes(graphModes[mode].preset)"
          @click="choose(mode)"
        >
          <ApprovalIcon :mode="mode" /><span
            >{{ approvalLabel(mode) }}<sup v-if="mode === 'auto'"> EXP</sup></span
          ><small>{{ graphModes[mode].detail }}</small
          ><Check class="selection-mark" />
        </button>
      </div>
      <div class="step-limit row">
        <b>{{ tr('每步请求上限') }}</b>
        <div role="group" :aria-label="tr('每步请求上限')">
          <button
            v-for="n in requestCaps"
            :key="n"
            type="button"
            :data-cap="n"
            :aria-label="n + tr(' 次请求', n)"
            :aria-pressed="n === limit"
            @click="emit('limit', n)"
          >
            {{ n }}
          </button>
        </div>
      </div>
      <label v-if="selected" class="selection-guard row"
        ><input
          type="checkbox"
          :checked="restricted === selected"
          :indeterminate="restricted > 0 && restricted < selected"
          @change="emit('restrict', ($event.target as HTMLInputElement).checked)"
        />
        {{ tr('选中的') }} {{ selected }} {{ tr('步禁用工具', selected)
        }}<span v-if="locked">{{ tr('全图已禁用') }} {{ locked }} {{ tr('步', locked) }}</span></label
      >
      <div class="access-note">{{ tr('权限仅对本轮生效。与会话不同时，发送前统一确认。') }}</div>
      <button
        class="ag-depth-help"
        type="button"
        v-if="policy?.depth === 1 && steps > 1"
        @click="section = 'team'"
      >
        {{ tr('节点再次委派需要深度 2 · 调整') }}
      </button>
      <div class="access-note" v-if="policy?.depth === 0 || policy?.capacity === 0" role="status">
        {{ tr('暂无可用的子智能体。请检查「插件 → 子智能体」中的层级和并发上限。') }}
      </div>
    </template>
  </section>
</template>
<style scoped>
.ag-depth-help {
  font: inherit;
  color: var(--ag-good-ink);
  text-align: left;
  padding: 2px 0;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.graph-access {
  gap: 6px;
  min-height: 32px;
  padding: 4px 9px;
  border: 1px solid var(--fine);
  font: var(--control-type);
}
.graph-access.picked {
  border-color: var(--ag-zone-connect);
  color: var(--ag-good-ink);
}
.graph-access.elevated {
  border-color: var(--ag-ink);
  color: var(--ag-paper);
  background: var(--ag-ink);
}
.access-menu {
  margin: 0;
  inset: auto;
  position: fixed;
  box-sizing: border-box;
  overflow: auto;
  overscroll-behavior: contain;
  background: var(--ag-paper);
  color: var(--ag-ink);
  border: 1px solid var(--ag-rule);
  font: var(--control-type);
  padding: 10px 16px 12px;
  box-shadow: 0 8px 24px #0002;
  text-align: left;
}
.access-tabs {
  gap: clamp(6px, 3vw, 16px);
}
.access-tabs button {
  font: var(--control-type);
  padding: 3px 0;
  min-height: 30px;
  border-bottom: 2px solid transparent;
  color: var(--muted);
}
.access-tabs button[aria-pressed='true'] {
  border-color: var(--ag-zone-connect);
  font-weight: 600;
  color: var(--ag-ink);
}
.access-title:has(.access-tabs button:not(:first-child)[aria-pressed='true']) {
  margin-bottom: 10px;
}
.access-context,
.access-note,
.access-choices small,
.selection-guard span {
  font: var(--meta-type);
  color: var(--muted);
}
.access-context {
  margin: 0 0 6px;
}
.access-note {
  margin-top: 4px;
}
.access-choices {
  border-block: 1px solid var(--fine);
  padding-block: 4px;
}
.access-choices button {
  width: 100%;
  display: grid;
  grid-template-columns: 16px 94px minmax(0, 1fr) 16px;
  text-align: left;
  gap: 9px;
  padding: 7px 6px;
  align-items: center;
  min-height: 40px;
  white-space: normal;
  font: var(--control-type);
}
.access-menu:lang(en) .access-choices button {
  grid-template-columns: 16px 138px minmax(0, 1fr) 16px;
}
.access-choices button:not([aria-pressed='true']) .selection-mark {
  visibility: hidden;
}
.access-choices button[aria-pressed='true'] {
  background: var(--ag-paper-2);
  font-weight: 600;
}
.access-choices button[aria-pressed='true'] .selection-mark {
  color: var(--ag-good-ink);
}
.step-limit {
  justify-content: space-between;
  margin-top: 10px;
  gap: 8px;
  flex-wrap: wrap;
}
.step-limit b {
  font: var(--control-type);
}
.step-limit [role='group'] {
  display: grid;
  grid-template-columns: repeat(4, minmax(34px, 1fr));
  border: 1px solid var(--fine);
  width: min(100%, 192px);
}
.step-limit button {
  padding: 0 6px;
  height: 30px;
  font: var(--control-type);
  font-variant-numeric: tabular-nums;
  justify-content: center;
}
.step-limit button + button {
  border-left: 1px solid var(--fine);
}
.step-limit button[aria-pressed='true'] {
  color: var(--ag-paper);
  background: var(--ag-ink);
}
.selection-guard {
  min-height: 32px;
  gap: 8px;
  margin-top: 6px;
  cursor: pointer;
}
.selection-guard input {
  width: 16px;
  height: 16px;
  margin: 0;
}
.selection-guard span {
  margin-left: auto;
}
@media (max-height: 650px) and (min-width: 450px) {
  .access-menu {
    padding-block: 8px;
  }
  .access-context {
    margin-bottom: 4px;
  }
  .access-choices {
    padding-block: 2px;
  }
  .step-limit {
    margin-top: 6px;
  }
  .selection-guard {
    margin-top: 3px;
  }
  .access-note {
    margin-top: 0;
  }
}
@media (max-width: 830px) {
  .graph-access span {
    display: none;
  }
  .graph-access {
    width: 32px;
    justify-content: center;
    padding: 0;
  }
}
@media (max-width: 400px) {
  .access-choices button,
  .access-menu:lang(en) .access-choices button {
    grid-template-columns: 16px minmax(0, 1fr) 16px;
  }
  .access-choices .selection-mark {
    grid-area: 1/3;
  }
  .access-choices small {
    grid-column: 2;
  }
}
</style>
