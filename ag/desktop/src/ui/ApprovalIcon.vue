<script setup lang="ts">
import { approvalIcon, approvalMiter, approvalModes, approvalWeight } from '../approval.ts'
import type { GraphAccess } from '../shared.ts'

defineProps<{ mode: GraphAccess }>()
</script>

<template>
  <svg
    v-bind="approvalIcon"
    :stroke-width="approvalWeight"
    :style="{ strokeWidth: approvalWeight }"
    :stroke-miterlimit="approvalMiter"
    :data-ag-approval="mode"
    :data-ag-vi="approvalModes[mode].vi"
  >
    <path :d="approvalModes[mode].path" />
    <path v-if="approvalModes[mode].solid" :d="approvalModes[mode].solid" fill="currentColor" stroke="none" />
  </svg>
</template>

<style scoped>
svg[data-ag-approval] {
  flex: none;
  vertical-align: -3px;
  width: 16px;
  height: 16px;
  stroke-linejoin: miter;
  stroke-linecap: square;
}
</style>
