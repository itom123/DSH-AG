<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { AG_MARK_A, AG_MARK_G } from '@brand/agMark'

defineProps<{ label: string }>()

const hidden = ref(document.hidden)
function visibility() {
  hidden.value = document.hidden
}
onMounted(() => document.addEventListener('visibilitychange', visibility))
onUnmounted(() => document.removeEventListener('visibilitychange', visibility))
</script>

<template>
  <div class="ag-startup-line" aria-atomic="true" :data-running="!hidden || undefined">
    <div class="ag-opening-terminal" aria-hidden="true">
      <svg class="ag-opening-mark" viewBox="-12 -12 221.53 124" fill="currentColor">
        <defs>
          <g id="ag-start-letters">
            <path :d="AG_MARK_A" />
            <path :d="AG_MARK_G" />
          </g>
          <clipPath id="ag-start-strip"><rect x="-18" y="34" width="240" height="22" /></clipPath>
        </defs>
        <use class="ag-solid" href="#ag-start-letters" />
        <use class="ag-slip" href="#ag-start-letters" clip-path="url(#ag-start-strip)" />
        <g class="ag-symbols" text-anchor="middle">
          <text x="51" y="84">#</text>
          <text x="149" y="84">@</text>
        </g>
        <g class="ag-symbols ag-return" text-anchor="middle">
          <text x="51" y="84">%</text>
          <text x="149" y="84">!</text>
        </g>
      </svg>
      <span class="ag-opening-stroke">_</span><span class="ag-opening-cursor">&gt;</span>
    </div>
    <div class="ag-startup-label">{{ label }}</div>
  </div>
</template>
