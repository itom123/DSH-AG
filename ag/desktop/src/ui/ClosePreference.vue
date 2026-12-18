<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { uiLanguage } from './reactive-language.ts'

type Mode = 'ask' | 'background' | 'quit'
const props = defineProps<{ save: (value?: Mode) => Promise<Mode>; mac: boolean; compact?: boolean }>()
const value = ref<Mode>()
const busy = ref(false)
const error = ref(false)
const en = computed(() => uiLanguage.value === 'en')
const label = computed(() => (en.value ? 'When closing the window' : '关闭窗口时'))
const choices = computed(() => ({
  ask: en.value ? 'Ask every time' : '每次询问',
  background: props.mac
    ? en.value
      ? 'Keep running in the background'
      : '在后台继续运行'
    : en.value
      ? 'Minimize to tray'
      : '最小化到托盘',
  quit: en.value ? 'Quit AG_>' : '退出 AG_>'
}))
async function update(event?: Event) {
  if (busy.value) return
  const select = event?.target as HTMLSelectElement | undefined
  const next = select?.value as Mode | undefined
  if (select) select.value = value.value ?? ''
  busy.value = true
  error.value = false
  try {
    value.value = await props.save(next)
  } catch {
    error.value = true
  } finally {
    busy.value = false
  }
}
onMounted(() => update())
</script>

<template>
  <label class="close-setting" :class="{ small: compact }">
    <span v-if="!compact">{{ label }}</span>
    <svg v-else viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M3 9h18m-7-3h3M9 16h6" />
    </svg>
    <select
      :value="value ?? ''"
      :disabled="busy || !value"
      :aria-label="label"
      :title="label + ' · ' + (value ? choices[value] : '…')"
      @change="update"
    >
      <optgroup :label="label">
        <option v-for="(name, mode) in choices" :key="mode" :value="mode">{{ name }}</option>
      </optgroup>
    </select>
  </label>
  <button v-if="error" type="button" role="alert" @click="update()">
    {{ en ? 'Window setting unavailable. Retry' : '窗口偏好不可用，重试' }}
  </button>
</template>

<style scoped>
.close-setting {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  -webkit-app-region: no-drag;
}
.close-setting select {
  max-width: 100%;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.small {
  position: relative;
  flex: none;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 6px;
}
.small svg {
  width: 18px;
  height: 18px;
}
.small select {
  position: absolute;
  inset: 0;
  width: 100%;
  min-width: 0;
  height: 100%;
  opacity: 0;
}
.small:hover {
  background: color-mix(in srgb, currentColor 9%, transparent);
}
.small:focus-within {
  outline: var(--ag-vi-focus-width, 2px) solid currentColor;
  outline-offset: 2px;
}
</style>
