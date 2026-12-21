<template>
  <span class="ag-glitch-text" :data-phase="frame.phase" :aria-label="text">
    <!-- A wordmark that glitches with the mark: on ASCII frames its letters turn into ~!@#$%^ signs, on slice frames it
       slips sideways with a teal and coral ghost. The text itself never changes for screen readers or copying. -->
    <span aria-hidden="true" class="ag-glitch-text-face"><template v-for="(char, index) in chars" :key="index"><span
      v-if="cursor && char === '_'"
      class="ag-brand-cursor"
      data-logotype
    >{{ shown(char, index) }}</span><template v-else>{{ shown(char, index) }}</template></template></span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { glitchSign, useGlitchClock } from './glitchClock'

const props = withDefaults(defineProps<{ text: string; cursor?: boolean }>(), { cursor: true })
const frame = useGlitchClock()
const chars = computed(() => Array.from(props.text))
/** On ASCII frames every other letter (changing with the frame) becomes a sign; spaces and the cursor stay. */
function shown(char: string, index: number): string {
  if (frame.value.phase !== 'ascii' || char.trim() === '' || char === '_') return char
  return (index + frame.value.tick) % 2 === 0 ? glitchSign(frame.value.tick, index + 7) : char
}
</script>
