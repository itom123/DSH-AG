<script setup lang="ts">
import AgGlitchMark from '@brand/AgGlitchMark.vue'
import LaunchIdentity from './LaunchIdentity.vue'
import StrikeLoader from './StrikeLoader.vue'
import './strike-loader.css'
defineProps<{ label: string }>()
</script>
<template>
  <div class="ag-startup-line" aria-atomic="true">
    <div class="ag-opening-terminal" aria-label="AG_&gt;"><AgGlitchMark :size="64" /><LaunchIdentity /></div>
    <div class="ag-startup-label"><StrikeLoader /> {{ label }}</div>
    <small class="ag-powered-by">powered by DSH</small>
  </div>
</template>
