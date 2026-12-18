<script setup lang="ts">
import { tr } from '../i18n.ts'

import { computed, ref } from 'vue'
import { ChevronLeft, ChevronRight } from './glyphs.ts'
import type { WorkflowTrace } from '../shared.ts'
const props = defineProps<{ flow: WorkflowTrace }>()
const size = 12
const cursor = ref<number>()
const total = computed(() => props.flow.stages.length)
const finished = computed(() => props.flow.stages.filter(r => r.state === 'done').length)
const target = computed(() => {
  const stages = props.flow.stages
  const current = stages.findIndex(r => ['active', 'failed', 'stopped'].includes(r.state))
  if (current >= 0) return current
  const waiting = stages.findIndex(r => r.state === 'waiting')
  return waiting >= 0 ? waiting : stages.length - 1
})
const start = computed(() => Math.floor((cursor.value ?? target.value) / size) * size)
const rows = computed(() => props.flow.stages.slice(start.value, start.value + size))
const labels = computed(() => new Map(props.flow.stages.map(row => [row.id, row.label])))
</script>
<template>
  <div v-if="total > size" class="trace-pages">
    <div class="row spread">
      <span>{{ tr('已完成') }} {{ finished }} / {{ total }} {{ tr('步', total) }}</span>
      <button v-if="cursor !== undefined" @click="cursor = undefined">{{ tr('定位当前步骤') }}</button>
    </div>
    <div class="bar" aria-hidden="true"><span :style="{ width: (finished / total) * 100 + '%' }"></span></div>
    <div class="row spread">
      <button
        class="icon"
        :aria-label="tr('上一页步骤')"
        :disabled="start === 0"
        @click="cursor = start - size"
      >
        <ChevronLeft />
      </button>
      <span>{{ start + 1 }} – {{ Math.min(total, start + size) }} / {{ total }}</span>
      <button
        class="icon"
        :aria-label="tr('下一页步骤')"
        :disabled="start + size >= total"
        @click="cursor = start + size"
      >
        <ChevronRight />
      </button>
    </div>
  </div>
  <slot :rows="rows" :offset="start" :labels="labels" />
</template>
<style scoped>
.trace-pages {
  font: var(--meta-type);
  margin-top: 6px;
}
.trace-pages .row {
  flex-wrap: wrap;
  gap: 4px;
}
.trace-pages button:not(.icon) {
  min-height: 25px;
  padding: 0 6px;
}
.bar {
  background: var(--fine);
  height: 3px;
  margin: 6px 0;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--ag-zone-connect);
}
</style>
