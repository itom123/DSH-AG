<script setup lang="ts">
import { onMounted, ref } from 'vue'
import GlitchText from '@brand/GlitchText.vue'
const play = ref(false)
onMounted(() => {
  if (!document.documentElement.hasAttribute('data-ag-launch-played')) {
    document.documentElement.setAttribute('data-ag-launch-played', '')
    play.value = true
  }
})
</script>
<template>
  <span class="ag-launch-identity" :data-play="play || undefined" aria-label="AG_&gt;">
    <span class="ag-launch-ascii" aria-hidden="true"><b>DSH</b><b>D$H_</b><b>A#_&gt;</b></span>
    <span class="ag-launch-final" aria-hidden="true"><GlitchText text="AG_&gt;" /></span>
  </span>
</template>
<style scoped>
.ag-launch-identity {
  display: inline-grid;
  min-width: 4ch;
  white-space: pre;
  font: inherit;
}
.ag-launch-identity > span {
  grid-area: 1 / 1;
}
.ag-launch-ascii,
.ag-launch-ascii b {
  display: none;
}
.ag-launch-ascii b {
  font: inherit;
}
@media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
  [data-play] .ag-launch-ascii {
    display: grid;
    animation: ag-launch-away 1080ms steps(1, end) both;
  }
  [data-play] .ag-launch-ascii b {
    grid-area: 1 / 1;
    display: inline;
    opacity: 0;
  }
  [data-play] .ag-launch-ascii b:nth-child(1) {
    animation: ag-launch-dsh 1080ms steps(1, end) both;
  }
  [data-play] .ag-launch-ascii b:nth-child(2) {
    animation: ag-launch-noise 1080ms steps(1, end) both;
  }
  [data-play] .ag-launch-ascii b:nth-child(3) {
    animation: ag-launch-ag 1080ms steps(1, end) both;
  }
  [data-play] .ag-launch-final {
    animation: ag-launch-final 1080ms steps(1, end) both;
  }
}
@keyframes ag-launch-away {
  0%,
  99% {
    visibility: visible;
  }
  100% {
    visibility: hidden;
  }
}
@keyframes ag-launch-dsh {
  0%,
  39% {
    opacity: 1;
  }
  40%,
  100% {
    opacity: 0;
  }
}
@keyframes ag-launch-noise {
  0%,
  39%,
  65%,
  100% {
    opacity: 0;
  }
  40%,
  64% {
    opacity: 1;
  }
}
@keyframes ag-launch-ag {
  0%,
  64%,
  100% {
    opacity: 0;
  }
  65%,
  99% {
    opacity: 1;
  }
}
@keyframes ag-launch-final {
  0%,
  99% {
    visibility: hidden;
  }
  100% {
    visibility: visible;
  }
}
</style>
