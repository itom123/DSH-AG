<script setup lang="ts">
import { strikePath } from '../turn-activity.ts'
withDefaults(defineProps<{ size?: number }>(), { size: 14 })
</script>
<template>
  <!-- Actual status text comes from the caller. -->
  <svg
    class="ag-strike-loader"
    aria-hidden="true"
    focusable="false"
    :width="size"
    :height="size"
    viewBox="70 0 14 14"
    fill="currentColor"
  >
    <path :d="strikePath" />
  </svg>
</template>
