<script setup lang="ts">
import { tr } from '../i18n.ts'

import { onBeforeUnmount, ref } from 'vue'
import { clamp, minimum, resizedByKey, type Side } from './layout.ts'

const props = defineProps<{ side: Side; width: number; max: number; label: string; controls: string }>()
const emit = defineEmits<{
  preview: [pixels?: number]
  commit: [pixels: number]
  reset: []
  collapse: []
}>()
const grip = ref<HTMLDivElement>()
const active = ref(false)
let drag: { id: number; origin: number; width: number; max: number; next: number } | undefined
let frame = 0

function start(e: PointerEvent) {
  if (drag || e.button !== 0 || !e.isPrimary || !grip.value) return
  e.preventDefault()
  grip.value.focus({ preventScroll: true })
  grip.value.setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, origin: e.clientX, width: props.width, max: props.max, next: props.width }
  active.value = true
  window.addEventListener('blur', cancel)
  window.addEventListener('resize', cancel)
  window.addEventListener('keydown', intercept, true)
}

function track(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  const delta = (e.clientX - drag.origin) * (props.side === 'rail' ? 1 : -1)
  drag.next = clamp(drag.width + delta, minimum[props.side], drag.max)
  if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0
      if (drag) emit('preview', drag.next)
    })
}

function finish(e?: PointerEvent) {
  if (!drag || (e && drag.id !== e.pointerId)) return
  if (e) track(e)
  const { id, width, next } = drag
  drag = undefined
  cancelAnimationFrame(frame)
  frame = 0
  window.removeEventListener('blur', cancel)
  window.removeEventListener('resize', cancel)
  window.removeEventListener('keydown', intercept, true)
  if (grip.value?.hasPointerCapture(id)) grip.value.releasePointerCapture(id)
  active.value = false
  if (e && width !== next) emit('commit', next)
  else emit('preview')
}
function cancel() {
  finish()
}
function intercept(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    cancel()
  }
}
function key(e: KeyboardEvent) {
  if (drag || e.altKey || e.ctrlKey || e.metaKey) return
  const value = resizedByKey(props.side, e.key, props.width, props.max, e.shiftKey)
  if (value !== undefined) emit('commit', value)
  else if (e.key === 'Enter') emit('collapse')
  else if (e.key === '0') emit('reset')
  else return
  e.preventDefault()
}
onBeforeUnmount(cancel)
</script>
<template>
  <div
    ref="grip"
    role="separator"
    tabindex="0"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-controls="controls"
    :aria-valuemin="minimum[side]"
    :aria-valuemax="max"
    :aria-valuenow="width"
    :aria-valuetext="width + tr(' 像素')"
    :class="['grip', side + '-grip', { active }]"
    :title="tr('拖动或按左右键调整 · 双击或按 0 还原 · Enter 收起')"
    @pointerdown="start"
    @pointermove="track"
    @pointerup="finish"
    @pointercancel="cancel"
    @lostpointercapture="cancel"
    @dblclick="emit('reset')"
    @keydown="key"
  >
    <span v-if="active" aria-hidden="true">{{ width }} px</span>
  </div>
</template>

<style scoped>
.grip {
  position: absolute;
  inset-block: 0;
  width: 12px;
  z-index: 4;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
  outline: none;
}
.rail-grip {
  left: calc(var(--rail-width) - 6px);
}
.inspector-grip {
  right: calc(var(--inspector-width) - 6px);
}
.grip::before {
  content: '';
  position: absolute;
  inset-block: 0;
  left: 4px;
  width: 3px;
}
.inspector-grip::before {
  left: 5px;
}
.grip:is(:hover, .active, :focus-visible)::before {
  background: var(--ag-ink);
}
.grip:is(:hover, .active, :focus-visible)::after {
  content: '';
  position: absolute;
  top: calc(50% - 19px);
  left: 3px;
  width: 6px;
  height: 38px;
  background: var(--ag-zone-apps);
  border: 1px solid var(--ag-ink);
}
.grip span {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  font: var(--meta-type);
  color: var(--ag-paper);
  background: var(--ag-ink);
  padding: 3px 7px;
  white-space: nowrap;
  pointer-events: none;
}
@media (forced-colors: active) {
  .grip:is(:hover, .active, :focus-visible)::before {
    background: Highlight;
  }
}
</style>
