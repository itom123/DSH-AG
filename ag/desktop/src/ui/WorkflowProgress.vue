<script setup lang="ts">
import { tr } from '../i18n.ts'

import type { WorkflowTrace } from '../shared.ts'
import { profileNames } from '../workflow.ts'
import WorkflowWindow from './WorkflowWindow.vue'
import MarkdownText from './MarkdownText.ts'
defineProps<{ flow: WorkflowTrace }>()
import { stageStates as states } from './progress.ts'
</script>
<template>
  <section class="trace-list" :aria-label="tr('分工记录')">
    <b>{{ profileNames[flow.profile] }}</b>
    <WorkflowWindow :flow="flow" v-slot="{ rows, offset }"
      ><div v-for="(stage, i) in rows" :key="i + offset" :class="['step', stage.state]">
        <div class="step-row">
          <span>{{ offset + i + 1 }} · {{ stage.label }}</span>
          <span class="muted id"
            >{{ stage.model }}<template v-if="stage.walletName"> · {{ stage.walletName }}</template></span
          >
          <span>{{ states[stage.state] }} · {{ stage.steps }} {{ tr('次', stage.steps) }}</span>
        </div>
        <details v-if="stage.result">
          <summary>{{ tr('查看') }}{{ stage.label }}{{ tr('内容') }}</summary>
          <MarkdownText :text="stage.result" />
        </details>
      </div>
    </WorkflowWindow>
  </section>
</template>
<style scoped>
.trace-list {
  font: var(--control-type);
  margin-block: 9px 15px;
}
.step {
  border-left: 3px solid var(--fine);
  padding: 5px 12px;
  margin-top: 4px;
}
.step.done {
  border-color: var(--ag-zone-connect);
}
.step.active {
  border-color: var(--ag-zone-apps);
  background: var(--ag-paper-2);
}
.step-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
}
.id {
  flex: 1;
  min-width: 120px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  width: fit-content;
  color: var(--muted);
}
details[open] {
  font-size: 14px;
  line-height: 24px;
}
</style>
