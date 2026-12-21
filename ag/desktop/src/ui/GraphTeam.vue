<script setup lang="ts">
import { tr, englishUI } from '../i18n.ts'

import { onUnmounted, ref, shallowRef } from 'vue'
import type { TeamLimits } from '../graph-access.ts'
const props = defineProps<{
  groupDelegation?: boolean
  limits?: TeamLimits
  depth?: number
  capacity?: number
}>()
const emit = defineEmits<{ saved: []; allowGroup: [value: boolean] }>()
const plugin = props.limits
const form = shallowRef(plugin?.status())
const unsubscribe = plugin?.watch(() => {
  form.value = plugin.status()
})
const message = ref('')
const fields = [
  {
    key: 'depth',
    get label() {
      return tr('最大递归深度')
    },
    min: 0
  },
  {
    key: 'capacity',
    get label() {
      return tr('并行数量上限')
    },
    min: 1
  }
] as const
function edit(key: 'depth' | 'capacity', text: string) {
  message.value = ''
  plugin?.edit(key, text)
}
function nested() {
  if (Number(form.value?.depth) < 2) edit('depth', '2')
  if (Number(form.value?.capacity) < 2) edit('capacity', '2')
}
async function save() {
  if (!plugin) return
  message.value = ''
  try {
    if (await plugin.save()) {
      message.value = tr('已同步到子智能体插件')
      emit('saved')
      return
    }
  } catch {}
  message.value = tr('保存失败。请重新打开面板，核对最新设置。')
}
onUnmounted(() => {
  unsubscribe?.()
  if (!form.value?.saving) plugin?.discard()
})
</script>
<template>
  <section class="team-options" :aria-label="tr('原生子智能体设置')">
    <label class="model-scope"
      ><input
        type="checkbox"
        :aria-label="tr('允许图内同组模型')"
        :checked="groupDelegation"
        @change="emit('allowGroup', ($event.target as HTMLInputElement).checked)"
      />{{ tr('允许子智能体使用图内同组模型') }}</label
    >
    <p class="info">
      {{ groupDelegation ? tr('可在「模型授权」为插件添加同组模型。') : tr('默认仅限所属步骤的模型。')
      }}{{ englishUI() ? ' ' : '' }}{{ tr('子智能体共享该步的权限和请求上限。') }}
    </p>
    <template v-if="form?.available">
      <div class="team-fields">
        <label v-for="field in fields" :key="field.key">
          {{ field.label }}
          <input
            type="number"
            inputmode="numeric"
            :min="field.min"
            step="1"
            :data-limit="field.key"
            :value="form[field.key]"
            :disabled="!form.writable || form.saving"
            @input="edit(field.key, ($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
      <div class="team-help">
        <span>{{ tr('深度 1') }}</span><span>{{ tr('图中分支占 1 层。主会话可以直接委派。') }}</span>
        <span>{{ tr('深度 2') }}</span><span>{{ tr('分支还能委派一次，建议每步至少 8 次请求。') }}</span>
      </div>
      <div v-if="form.invalid" role="alert">{{ tr('深度必须是非负整数，并行上限至少为 1。') }}</div>
      <div v-else-if="form.depth === '0' || form.capacity === '1'" role="status">
        {{
          form.depth === '0'
            ? tr('深度为 0 时无法委派多步任务。')
            : tr('并行上限为 1 时，分支无法再启动子任务。')
        }}
      </div>
      <p class="info">{{ tr('深度和并行上限由原生插件保存，影响本机当前账户的所有会话。') }}</p>
      <div v-if="message" role="status">{{ message }}</div>
      <div class="team-actions">
        <button
          type="button"
          class="border"
          @click="nested"
          :disabled="form.saving || !form.writable || (Number(form.depth) >= 2 && Number(form.capacity) >= 2)"
        >
          {{ tr('允许二级委派') }}
        </button>
        <button
          type="button"
          class="primary"
          @click="save"
          :disabled="!form.dirty || !form.writable || form.invalid || form.saving"
          :aria-label="tr('保存子智能体设置')"
        >
          {{ form.saving ? tr('正在保存') : tr('保存插件设置') }}
        </button>
      </div>
    </template>
    <div v-else role="status">
      <p>{{ tr('最大深度') }} {{ depth ?? '—' }} {{ tr('· 当前可用') }} {{ capacity ?? '—' }}</p>
      <p>{{ tr('请在「插件 → 子智能体」中调整层级和并行上限。') }}</p>
    </div>
  </section>
</template>
<style scoped>
.team-options {
  display: grid;
  gap: 12px;
  line-height: 1.55;
}
.info,
.team-help {
  font: var(--meta-type);
  color: var(--muted);
  margin: 0;
}
.team-fields,
.team-help {
  display: grid;
  gap: 8px 14px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.team-help {
  grid-template-columns: max-content minmax(0, 1fr);
  border-block: 1px solid var(--fine);
  padding-block: 10px;
}
.team-help span:nth-child(odd) {
  color: var(--ag-ink);
  font-weight: 600;
}
.team-fields label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.team-fields input {
  font: var(--control-type);
  padding: 6px 10px;
  min-height: 34px;
  min-width: 0;
  width: 100%;
  border: 1px solid var(--ag-rule);
}
.model-scope {
  display: flex;
  align-items: center;
  gap: 8px;
}
.model-scope input {
  margin: 0;
  width: 16px;
  height: 16px;
}
.team-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.team-actions > button {
  padding: 6px 12px;
  min-height: 34px;
  justify-content: center;
}
[role='alert'],
[role='status'] {
  font: var(--meta-type);
}
[role='alert'] {
  color: var(--ag-danger, var(--ag-ink));
}
@media (max-width: 390px) {
  .team-actions {
    grid-template-columns: 1fr;
    gap: 6px;
  }
}
</style>
