<script setup lang="ts">
import { tr } from '../i18n.ts'

import { computed } from 'vue'
import { Workflow, X } from './glyphs.ts'
import type { Model, WorkflowChoice, WorkflowTrace } from '../shared.ts'
import { profileNames, selectProfile, workflowCeiling } from '../workflow.ts'

const props = defineProps<{
  models: Model[]
  primary?: string
  text: string
  plan?: WorkflowTrace
  disabled: boolean
  hasImages: boolean
  tools?: boolean
}>()
const choice = defineModel<WorkflowChoice | undefined>()
const profile = computed(() => selectProfile(choice.value?.mode ?? 'auto', props.text))
const partners = computed(() => props.models.filter(m => !props.hasImages || m.images))
const alternatives = computed(() => partners.value.filter(m => m.id !== props.primary))
function update(field: keyof WorkflowChoice, event: Event) {
  if (!choice.value) return
  const value = (event.target as HTMLSelectElement).value
  const next = { ...choice.value, [field]: value || undefined }
  if (field === 'mode' && value === 'review') next.alternative = undefined
  choice.value = next
}
</script>
<template>
  <section v-if="choice" class="router" :aria-label="tr('多模型协作')">
    <div class="row spread">
      <strong class="row"><Workflow />{{ tr('指挥模式') }}</strong>
      <button class="close-flow" :disabled="disabled" @click="choice = undefined">
        {{ tr('回到单模型') }}<X />
      </button>
    </div>
    <div class="router-controls">
      <label
        >{{ tr('工作流') }}
        <select
          :aria-label="tr('工作流')"
          :disabled="disabled"
          :value="choice.mode"
          @change="update('mode', $event)"
        >
          <option value="auto">{{ tr('按任务自动选择') }}</option>
          <option value="review">{{ tr('起草与复核') }}</option>
          <option value="compare">{{ tr('双方案比较') }}</option>
        </select>
      </label>
      <label
        >{{ profile === 'compare' ? tr('方案 A') : tr('起草模型') }}
        <select
          :aria-label="tr('协作模型')"
          :disabled="disabled"
          :value="choice.partner"
          @change="update('partner', $event)"
        >
          <option value="" disabled>{{ tr('请选择模型') }}</option>
          <option v-for="m in partners" :key="m.id" :value="m.id">{{ m.id }}</option>
        </select>
      </label>
      <label v-if="profile === 'compare'"
        >{{ tr('方案 B') }}
        <select
          :aria-label="tr('方案 B 模型')"
          :disabled="disabled"
          :value="choice.alternative || ''"
          @change="update('alternative', $event)"
        >
          <option value="">{{ tr('由主模型提出') }}</option>
          <option v-for="m in alternatives" :key="m.id" :value="m.id">{{ m.id }}</option>
        </select>
      </label>
    </div>
    <div class="route-detail" role="status">
      <template v-if="plan">
        <span class="route-name">{{ profileNames[plan.profile] }}</span>
        <span v-for="(row, i) in plan.stages" :key="i" class="route-assignment"
          ><b>{{ i + 1 }}</b> {{ row.label }} · {{ row.model }}</span
        >
      </template>
      <template v-else>{{
        partners.length
          ? tr('为步骤选择可用模型，主模型负责定稿。')
          : tr('当前没有适合本次输入的模型。请检查图片能力或更换分组。')
      }}</template>
    </div>
    <div class="muted">
      {{ tr('本次输入、附件和启用的记忆会发给以上模型。只有定稿步骤接收近期对话。各步骤分别计费，合计最多') }}
      {{ workflowCeiling(profile, !!tools) }} {{ tr('次请求。') }}
    </div>
  </section>
  <button
    v-else
    class="add-flow"
    :disabled="disabled || !primary || !partners.length"
    @click="choice = { mode: 'auto', partner: partners.length === 1 ? partners[0].id : '' }"
  >
    <Workflow />{{ tr('指挥模式') }}
  </button>
</template>
<style scoped>
.router,
.add-flow {
  font: var(--control-type);
}
.add-flow,
.close-flow {
  min-height: 31px;
  padding: 0 7px;
  gap: 7px;
  font: var(--control-type);
}
.add-flow {
  margin: 5px 0 5px 5px;
}
.router {
  padding: 7px 15px 12px;
  border-bottom: 1px solid var(--fine);
  border-left: 3px solid var(--ag-zone-connect);
  background: var(--ag-paper);
}
.router svg,
.add-flow svg {
  width: 15px;
  height: 15px;
}
.router strong {
  gap: 7px;
}
.router-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 7px 12px;
  margin: 5px 0 9px;
}
.router-controls label {
  flex: 1 1 135px;
  min-width: 0;
  color: var(--muted);
}
select {
  display: block;
  font: inherit;
  border: 1px solid var(--fine);
  padding: 5px 7px;
  width: 100%;
  min-height: 31px;
  color: var(--ag-ink);
  background: var(--ag-paper);
  text-overflow: ellipsis;
}
select:focus-visible {
  outline: 2px solid var(--ag-ink);
  outline-offset: 2px;
}
.route-detail {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 5px 0;
  overflow-wrap: anywhere;
}
.route-name {
  font-weight: 700;
}
.route-assignment b {
  font-weight: 600;
  border-bottom: 2px solid var(--ag-zone-connect);
}
</style>
