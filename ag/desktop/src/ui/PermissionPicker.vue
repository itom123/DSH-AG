<script setup lang="ts">
import { tr } from '../i18n.ts'

import { ref } from 'vue'
import { approvalLabel, approvalOrder } from '../approval.ts'
import ApprovalIcon from './ApprovalIcon.vue'
import { Check, ChevronDown, ShieldCheck, X } from './glyphs.ts'
import type { Permission } from '../shared.ts'
import { permissionNames, permissionDescriptions } from '../workspace.ts'

const props = defineProps<{
  value: Permission
  defaultMode: Permission
  disabled: boolean
  settings?: boolean
}>()
const emit = defineEmits<{
  change: [scope: 'default' | 'session', mode: Permission, acknowledged: boolean]
}>()
const dialog = ref<HTMLDialogElement>()
const anchor = ref<HTMLButtonElement>()
const scope = ref<'session' | 'default'>('session')
const choice = ref<Permission>('workspace')
const modes: Permission[] = [...approvalOrder, 'chat']
const nameOf = (mode: Permission) => (mode === 'chat' ? permissionNames.chat : approvalLabel(mode))
function reset(target: 'default' | 'session') {
  scope.value = target
  choice.value = target === 'session' ? props.value : props.defaultMode
}
function open() {
  reset(props.settings ? 'default' : 'session')
  dialog.value?.showModal()
}
function close() {
  dialog.value?.close()
  anchor.value?.focus()
}
function save() {
  if (props.disabled) return
  emit('change', scope.value, choice.value, ['auto', 'full'].includes(choice.value))
  close()
}
</script>

<template>
  <button
    ref="anchor"
    :class="settings ? 'border' : 'studio-button mode'"
    :title="permissionDescriptions[value]"
    :disabled="disabled"
    :aria-label="settings ? tr('设置指挥模式默认权限') : tr('本次会话权限')"
    aria-haspopup="dialog"
    @click="open"
  >
    <ShieldCheck v-if="value === 'chat'" /><ApprovalIcon v-else :mode="value" />
    <span>{{ nameOf(value) }}</span><ChevronDown />
  </button>
  <Teleport to="body">
    <dialog ref="dialog" :aria-label="tr('指挥模式权限')" class="permissions" @cancel.prevent="close">
      <div class="modal">
        <header class="row spread">
          <h3>{{ tr('指挥模式权限') }}</h3>
          <button class="icon" :aria-label="tr('关闭权限设置')" @click="close"><X /></button>
        </header>
        <div v-if="!settings" class="row segments">
          <button :aria-pressed="scope === 'session'" @click="reset('session')">{{ tr('本次会话') }}</button>
          <button :aria-pressed="scope === 'default'" @click="reset('default')">
            {{ tr('新对话默认') }}
          </button>
        </div>
        <div class="choices" role="radiogroup" :aria-label="tr('选择权限')">
          <label v-for="mode in modes" :key="mode" :class="{ marked: choice === mode }">
            <input type="radio" v-model="choice" :value="mode" :aria-label="nameOf(mode)" />
            <ShieldCheck v-if="mode === 'chat'" /><ApprovalIcon v-else :mode="mode" />
            <span
              ><b>{{ nameOf(mode) }}<sup v-if="mode === 'auto'"> EXP</sup></b
              ><small class="muted">{{ permissionDescriptions[mode] }}</small></span
            >
            <Check v-if="mode === choice" aria-hidden="true" />
          </label>
        </div>
        <small v-if="choice === 'full' || choice === 'auto'" class="warning" role="alert">
          {{
            choice === 'full'
              ? tr('此权限可更改或删除电脑上的文件。')
              : tr('审核模型可能判断错误，重要改动建议使用「每次询问」。')
          }}
          {{ scope === 'default' ? tr('将用于之后的新对话。') : tr('将用于此会话中的全部节点。') }}
        </small>
        <small v-else class="muted">{{
          tr('指挥画布所有节点使用同一权限。原生工作台的会话在各自输入框中设置。')
        }}</small>
        <footer class="row end">
          <button class="border" @click="close">{{ tr('取消') }}</button>
          <button class="primary" :disabled="disabled" @click="save">
            {{
              choice === 'full' ? tr('确认完全访问') : choice === 'auto' ? tr('启用自动审核') : tr('应用权限')
            }}
          </button>
        </footer>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.mode svg:last-child {
  width: 13px;
}
.permissions .modal {
  width: min(530px, 92vw);
  gap: 14px;
  padding: 20px;
}
.choices {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  border-block-start: 1px solid var(--fine);
}
label {
  position: relative;
  display: grid;
  align-items: center;
  grid-template-columns: 18px 16px minmax(0, 1fr) 18px;
  gap: 10px;
  padding: 10px;
  border-block-end: 1px solid var(--fine);
  cursor: pointer;
  font: var(--control-type);
}
label:hover,
.marked {
  background: var(--ag-tint-connect);
}
.marked {
  box-shadow: inset 3px 0 var(--ag-zone);
}
input {
  margin: 0;
  accent-color: var(--ag-ink);
}
small {
  display: block;
  font: var(--meta-type);
  white-space: normal;
}
.warning {
  border-left: 3px solid var(--ag-zone);
  padding-left: 10px;
}
@container (max-width:540px) {
  .mode svg:last-child {
    display: none;
  }
}
</style>
