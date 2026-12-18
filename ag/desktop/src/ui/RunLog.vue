<script setup lang="ts">
import { tr, dateLocale, joinNames } from '../i18n.ts'

import { computed } from 'vue'
import { ArrowUpRight, Check, Clock, ErrorOctagon, Network, ListTree, Minus, Square } from './glyphs.ts'
import { routePoint } from './network.ts'
import type { Turn } from '../shared.ts'
import WorkflowWindow from './WorkflowWindow.vue'
import MarkdownText from './MarkdownText.ts'
import { profileNames } from '../workflow.ts'
import { phases, stageStates } from './progress.ts'

const props = defineProps<{ turns: Turn[]; focus?: string }>()
defineEmits<{ jump: [id: string]; inspect: [id: string] }>()
const runs = computed(() => props.turns.map((turn, index) => ({ turn, index })).reverse())
const icons = {
  waiting: Clock,
  done: Check,
  stopped: Square,
  failed: ErrorOctagon,
  skipped: Minus
}
</script>
<template>
  <div class="run-log">
    <div v-if="!runs.length" class="empty-log muted">
      <ListTree />
      <b>{{ tr('还没有执行记录') }}</b>
      <p>{{ tr('发送任务后，在这里查看模型、处理步骤和请求次数。') }}</p>
    </div>
    <section
      v-for="{ turn, index } in runs"
      :key="turn.id"
      :data-run="turn.id"
      :data-phase="turn.phase"
      :class="{ selected: focus === turn.id }"
    >
      <button
        class="run-link"
        @click="$emit('jump', turn.id)"
        :title="tr('回到第 {n} 轮对话').replace('{n}', String(index + 1))"
      >
        <span class="row spread">
          <b>{{ tr('第 {n} 轮').replace('{n}', String(index + 1)) }}</b>
          <span class="row muted">
            {{ new Date(turn.at).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' }) }}
            <ArrowUpRight />
          </span>
        </span>
        <span class="run-title">{{ turn.input }}</span>
      </button>
      <div class="row spread run-status">
        <b>{{ phases[turn.phase] }}</b>
        <span class="muted">{{ turn.steps }} {{ tr('次模型请求', turn.steps) }}</span>
      </div>
      <div v-if="turn.workflow" class="profile">{{ profileNames[turn.workflow.profile] }}</div>
      <button
        class="map-execution row"
        v-if="turn.workflow?.profile === 'graph'"
        @click="$emit('inspect', turn.id)"
      >
        <Network />{{ tr('查看执行图') }}
      </button>
      <WorkflowWindow v-if="turn.workflow" :flow="turn.workflow" v-slot="{ rows, labels, offset }"
        ><ol class="track">
          <li v-for="(stage, i) in rows" :key="i + offset" :data-status="stage.state">
            <svg v-if="stage.state === 'active'" viewBox="0 0 22 16" aria-hidden="true">
              <path d="M0 11H7V13H0Z" fill="currentColor" />
              <path :d="routePoint" transform="translate(19 8)" fill="currentColor" />
            </svg>
            <component v-else :is="icons[stage.state]" />
            <div class="row spread">
              <strong>
                <span
                  v-if="stage.layout && Number.isSafeInteger(stage.layout.order) && stage.layout.order >= 0"
                  class="stage-number"
                  >{{ String(stage.layout.order + 1).padStart(2, '0') }}</span
                >
                {{ stage.label }}
              </strong>
              <span>{{ stageStates[stage.state] }} · {{ stage.steps }} {{ tr('次', stage.steps) }}</span>
            </div>
            <div class="by-model muted">
              {{ stage.model }}<template v-if="stage.walletName"> · {{ stage.walletName }}</template>
            </div>
            <div v-if="stage.from?.length" class="by-model muted">
              {{ tr('接收', stage.from.length) }}
              {{ joinNames(stage.from.map(id => labels.get(id))) }}
            </div>
            <details v-if="stage.result">
              <summary>{{ tr('查看') }}{{ stage.label }}{{ tr('内容') }}</summary>
              <MarkdownText :text="stage.result" />
            </details>
          </li></ol
      ></WorkflowWindow>
      <ol v-else class="track">
        <li>
          <Check v-if="turn.phase === 'done'" />
          <Square v-else-if="turn.phase === 'stopped'" />
          <ErrorOctagon v-else-if="turn.phase === 'failed'" />
          <Clock v-else />
          <div class="by-model">
            {{ turn.model }}<template v-if="turn.walletName"> · {{ turn.walletName }}</template>
          </div>
        </li>
      </ol>
    </section>
  </div>
</template>
<style scoped>
.run-log {
  /* VI-00086. The open execution map owns the one moving signal. */
  --muted: var(--ag-vi-quiet, color-mix(in srgb, var(--ag-ink) 69%, var(--ag-paper)));
  --fine: var(--ag-vi-rule, color-mix(in srgb, var(--ag-ink) 18%, var(--ag-paper)));
  --meta-type: var(--ag-vi-hint-weight, 450) var(--ag-vi-hint-size, 12px) /
    var(--ag-vi-hint-line, 18px) var(--ag-vi-font, var(--ag-font));
  color: var(--ag-vi-ink, var(--ag-ink));
  font: var(--ag-vi-control-weight, 550) var(--ag-vi-control-size, 13px) /
    var(--ag-vi-control-line, 20px) var(--ag-vi-font, var(--ag-font));
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.empty-log {
  padding: 31px 0;
  display: grid;
  gap: 9px;
}
.empty-log b {
  color: var(--ag-vi-ink, var(--ag-ink));
}
section {
  padding-bottom: 19px;
  border-bottom: 1px solid var(--fine);
}
section:last-child {
  border: none;
}
.run-link {
  width: 100%;
  padding: 12px 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  white-space: normal;
  text-align: start;
}
.run-link:hover .run-title {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.run-log button:hover:enabled {
  background: var(--ag-vi-over, var(--ag-paper-2));
}
.run-log button:active:enabled {
  background: var(--ag-vi-press, var(--fine));
  box-shadow: inset 0 0 0 1px currentColor;
  transition: none;
}
.run-log button svg {
  width: var(--ag-vi-icon, 16px);
  height: var(--ag-vi-icon, 16px);
}
.run-log .map-execution {
  font: inherit;
  min-height: var(--ag-vi-common-hit, 32px);
}
.run-link b {
  display: flex;
  align-items: center;
  gap: 7px;
}
.run-link b::before {
  content: '';
  flex: none;
  width: 8px;
  height: 8px;
  background: var(--ag-vi-ongoing, var(--ag-good-ink));
}
section:is([data-phase='done'], [data-phase='stopped']) .run-link b::before {
  background: var(--ag-vi-complete, var(--muted));
}
section[data-phase='failed'] .run-link b::before {
  background: var(--ag-vi-failure, var(--ag-crit-ink));
}
section[data-phase='failed'] .run-status b,
.track [data-status='failed'] > :is(svg, .row) {
  color: var(--ag-vi-fail, var(--ag-crit-ink));
}
.track [data-status='done'] > svg {
  color: var(--ag-vi-ok, var(--ag-good-ink));
}
.selected .run-link b {
  text-decoration: underline;
  text-underline-offset: 4px;
}
.run-title {
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
  font: var(--ag-vi-body-weight, 400) var(--ag-vi-body-size, 14px) / var(--ag-vi-body-line, 23px)
    var(--ag-vi-font, var(--ag-font));
}
.run-status {
  padding: 7px 0;
  border-top: 1px solid var(--fine);
  flex-wrap: wrap;
  gap: 4px;
}
.profile {
  margin-top: 5px;
  font-weight: 600;
}
.track {
  padding: 0;
  margin: 7px 0 0;
  list-style: none;
}
.track li {
  padding-left: 28px;
  position: relative;
}
.track li + li {
  margin-top: 12px;
}
.track li:not(:last-child)::before {
  content: '';
  position: absolute;
  left: 8px;
  top: 24px;
  bottom: -10px;
  width: 1px;
  background: var(--fine);
}
.track li > svg {
  position: absolute;
  top: 3px;
  left: 0;
  height: var(--ag-vi-icon, 16px);
  width: var(--ag-vi-icon, 16px);
}
.track .row {
  flex-wrap: wrap;
  gap: 3px 8px;
}
.track li[data-status='active'] > svg {
  width: 22px;
  color: var(--ag-vi-run, var(--ag-ink));
}
.track .stage-number {
  font: inherit;
  font-family: var(--ag-vi-mono, var(--ag-font));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.stage-number::after {
  content: '';
  display: inline-block;
  width: 10px;
  height: 3px;
  margin-inline: 2px 4px;
  background: currentColor;
}
.by-model {
  overflow-wrap: anywhere;
}
.track span,
.by-model,
.run-link .muted {
  font: var(--meta-type);
}
summary {
  color: var(--muted);
  cursor: pointer;
  padding: 5px 0;
  min-height: var(--ag-vi-compact-hit, 28px);
}
.run-log button:focus-visible,
summary:focus-visible {
  outline: var(--ag-vi-focus-width, 2px) solid var(--ag-vi-focus, var(--ag-ink));
  outline-offset: var(--ag-vi-focus-offset, 2px);
}
details[open] {
  margin-block: 5px 15px;
}
@media (forced-colors: active) {
  .run-link b::before,
  .stage-number::after {
    border: 1px solid CanvasText;
  }
}
</style>
