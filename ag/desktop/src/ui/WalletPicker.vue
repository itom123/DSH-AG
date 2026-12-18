<script setup lang="ts">
import { tr } from '../i18n.ts'

import { ref, onUnmounted } from 'vue'
import { ChevronDown, Layers, X } from './glyphs.ts'
import type { Wallet } from '../shared.ts'

const props = defineProps<{
  wallets: Wallet[]
  selected?: Wallet
  defaultId?: number
  disabled: boolean
  pinned: boolean
  issue?: string
  custom: boolean
}>()
const emit = defineEmits<{ change: [scope: 'session' | 'default', id: number] }>()
const anchor = ref<HTMLButtonElement>(),
  panel = ref<HTMLElement>()
const expanded = ref(false)
function align() {
  const box = anchor.value?.getBoundingClientRect(),
    el = panel.value
  if (!el || !box) return
  el.style.left = Math.max(12, Math.min(box.left, innerWidth - el.offsetWidth - 12)) + 'px'
  el.style.bottom =
    Math.max(12, Math.min(innerHeight - box.top + 8, innerHeight - el.offsetHeight - 58)) + 'px'
}
function toggle() {
  expanded.value = !!panel.value?.matches(':popover-open')
  if (expanded.value) {
    align()
    window.addEventListener('resize', align)
  } else window.removeEventListener('resize', align)
}
function select(scope: 'session' | 'default', event: Event) {
  if (props.disabled) return
  emit('change', scope, Number((event.target as HTMLSelectElement).value))
}
onUnmounted(() => window.removeEventListener('resize', align))
</script>
<template>
  <button
    class="session-wallet"
    ref="anchor"
    popovertarget="choose-wallet"
    :aria-label="tr('切换分组')"
    :aria-expanded="expanded"
    :disabled="disabled"
    :title="tr('本次会话 · ') + (selected?.group ?? tr('选择分组'))"
  >
    <Layers /><span class="ellipsis">{{ selected?.group ?? tr('选择分组') }}</span
    ><ChevronDown />
  </button>
  <div
    ref="panel"
    popover="auto"
    id="choose-wallet"
    role="group"
    :aria-label="tr('分组设置')"
    @toggle="toggle"
    @click.stop
  >
    <header class="row spread">
      <b class="row"><Layers />{{ tr('分组') }}</b
      ><button
        class="icon"
        :aria-label="tr('收起分组')"
        popovertarget="choose-wallet"
        popovertargetaction="hide"
      >
        <X />
      </button>
    </header>
    <label
      >{{ tr('本次会话') }} <span class="muted">{{ pinned ? tr('已固定') : tr('首次发送时固定') }}</span>
      <select
        class="default-wallet"
        :aria-label="tr('本次会话分组')"
        :disabled="disabled"
        :value="selected?.groupId ?? ''"
        @change="select('session', $event)"
      >
        <option v-if="!selected" value="" disabled>{{ tr('原分组已失效') }}</option>
        <option v-for="w in wallets" :key="w.groupId" :value="w.groupId">
          {{ w.group }}{{ w.groupId === defaultId ? tr(' · 默认') : '' }}
        </option>
      </select>
    </label>
    <label
      >{{ tr('新对话的默认分组') }}
      <select
        class="default-wallet"
        :aria-label="tr('新对话的默认分组')"
        :disabled="disabled"
        :value="defaultId"
        @change="select('default', $event)"
      >
        <option v-for="w in wallets" :key="w.groupId" :value="w.groupId">{{ w.group }}</option>
      </select>
    </label>
    <p v-if="issue" role="alert">{{ issue }}</p>
    <p v-else class="muted">
      {{
        custom
          ? tr('指挥画布保留各节点的模型和分组设置。')
          : tr('默认分组只影响未固定的新对话。切换后请核对模型。')
      }}
    </p>
  </div>
</template>
<style scoped>
#choose-wallet {
  position: fixed;
  inset: auto;
  margin: 0;
  width: min(330px, calc(100vw - 24px));
  max-height: calc(100dvh - 78px);
  padding: 12px 16px 15px;
  border: 1px solid var(--ag-rule);
  background: var(--ag-paper);
  color: var(--ag-ink);
  font: var(--control-type);
  box-shadow: 0 9px 28px rgba(0, 0, 0, 0.09);
  overflow: auto;
}
header {
  border-bottom: 1px solid var(--fine);
  padding-bottom: 7px;
}
label,
select {
  display: block;
  width: 100%;
  min-width: 0;
}
label {
  margin-top: 11px;
}
label span {
  float: right;
}
select {
  margin-top: 5px;
  cursor: pointer;
}
p {
  margin: 14px 0 0;
  white-space: normal;
  line-height: 1.55;
}
[role='alert'] {
  color: var(--ag-ink);
}
</style>
