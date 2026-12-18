<script setup lang="ts">
import { tr } from '../i18n.ts'
import { uiLanguage } from './reactive-language.ts'
import type { delegateOptions } from '../graph-models.ts'

import { computed, shallowRef, ref, onUnmounted } from 'vue'
import { additions, routeKey, type DiagramRoute, type ModelPermissions } from '../graph-models.ts'
type Route = ReturnType<typeof delegateOptions>[number] & { priceText?: string }
type Grant = Pick<Route, 'wallet' | 'model'>
const props = defineProps<{
  routes: DiagramRoute[]
  models?: ModelPermissions
  groupDelegation?: boolean
  alternatives?: Route[]
  delegates?: Grant[]
  busy?: boolean
}>()
const emit = defineEmits<{
  allowGroup: [value: boolean]
  permit: [wallet: number, model: string, checked: boolean]
}>()
const en = computed(() => uiLanguage.value === 'en')
const plugin = props.models
const status = shallowRef(plugin?.read())
const message = ref('')
const error = ref('')
const excluded = ref(new Set<string>())
const value = computed(() => status.value?.value)
const locked = computed(() => !status.value?.writable || status.value.busy)
const existing = computed(() => new Set(value.value?.allowedModels.map(routeKey)))
const pair = (r: Grant) => JSON.stringify([r.wallet, r.model])
const picked = computed(() => new Set(props.delegates?.map(pair)))
const missing = computed(() =>
  (props.delegates ?? []).filter(r => !props.alternatives?.some(o => pair(o) === pair(r)))
)
const selectedRoutes = computed(() => props.alternatives?.filter(r => picked.value.has(pair(r))) ?? [])
const pluginDiff = computed(() => value.value && additions(value.value, selectedRoutes.value))
// Keep a group's prices and routes together, even for identically named
// models in another group. Only a literal (wallet, model) pair is stored.
const groups = computed(() => {
  const map = new Map<number, { id: number; name: string; vendors: Map<string, Route[]> }>()
  for (const row of props.alternatives ?? []) {
    const group = map.get(row.wallet) ?? {
      id: row.wallet,
      name: row.group,
      vendors: new Map<string, Route[]>()
    }
    const models = group.vendors.get(row.vendor) ?? []
    models.push(row)
    group.vendors.set(row.vendor, models)
    map.set(row.wallet, group)
  }
  return [...map.values()]
})
const rows = computed(() =>
  props.routes.map(route => ({
    ...route,
    key: routeKey(route),
    saved: existing.value.has(routeKey(route))
  }))
)
const chosen = computed(() => rows.value.filter(r => r.saved || !excluded.value.has(r.key)))
const diff = computed(() => value.value && additions(value.value, chosen.value))
const count = computed(() => (value.value?.enabled ? (diff.value?.routes.length ?? 0) : chosen.value.length))
const total = computed(() => (value.value?.enabled ? rows.value.filter(row => row.saved).length : 0))
const fallback = computed(() => {
  const route = value.value?.defaultModel
  if (!route) return tr('跟随所属步骤')
  const found = rows.value.find(r => routeKey(route) === r.key)
  return (found?.group ?? route.provider) + ' / ' + route.model
})
let live = true
let changedScope: string | undefined
const unsubscribe = plugin?.watch(() => {
  const next = plugin.read()
  if (next.revision !== status.value?.revision) message.value = ''
  status.value = next
})
onUnmounted(() => {
  live = false
  unsubscribe?.()
})
function select(key: string, add: boolean) {
  if (add) excluded.value.delete(key)
  else excluded.value.add(key)
  error.value = ''
}
async function save(undo: boolean, explicit = false) {
  const revision = status.value?.revision
  if (!plugin || locked.value || revision === undefined) return
  message.value = ''
  error.value = ''
  if (
    explicit &&
    (props.busy ||
      missing.value.length ||
      !selectedRoutes.value.length ||
      !pluginDiff.value ||
      pluginDiff.value.dormant)
  )
    return
  const next = (explicit ? selectedRoutes.value : chosen.value).map(({ provider, model }) => ({
    provider,
    model
  }))
  const fingerprint = JSON.stringify(rows.value.map(r => r.key))
  const startOff = !props.groupDelegation
  const landed = await plugin.apply(revision, undo ? undefined : next)
  if (!live) return
  if (!landed) {
    error.value = tr('插件设置已变化或未能保存。请核对列表后重试。')
    return
  }
  if (explicit) changedScope = undefined
  else if (fingerprint === JSON.stringify(rows.value.map(r => r.key))) {
    if (undo) {
      if (changedScope === fingerprint) emit('allowGroup', false)
      changedScope = undefined
    } else {
      changedScope = startOff ? fingerprint : undefined
      emit('allowGroup', true)
    }
  }
  message.value = undo ? tr('已还原插件') : tr('已保存到插件')
}
</script>
<template>
  <section class="model-choices" :aria-label="tr('子智能体模型授权')">
    <label class="model-enabled">
      <input
        type="checkbox"
        :checked="groupDelegation"
        :aria-label="tr('本图允许同组委派')"
        :disabled="status?.busy"
        @change="emit('allowGroup', ($event.target as HTMLInputElement).checked)"
      />
      {{ tr('本图允许同组委派') }}
      <small v-if="message || status?.busy" role="status">{{
        status?.busy ? tr('正在同步…') : message
      }}</small>
    </label>
    <fieldset v-if="alternatives" class="delegate-scope" :disabled="busy || status?.busy">
      <legend>{{ en ? 'Additional models for child agents' : '子智能体可额外选用的模型' }}</legend>
      <p>
        {{
          en
            ? 'A child may choose a checked model in any listed group after approval. It shares the parent step’s request limit. Input-only steps cannot delegate.'
            : '经本次运行确认，子智能体可在勾选的分组和模型中自主选择，与所属步骤共用请求上限。仅输入步骤不能委派。'
        }}
      </p>
      <p v-if="!groups.length">
        {{ en ? 'Connect a group to view its models.' : '连接分组后可查看其中的模型。' }}
      </p>
      <div
        v-for="g in groups"
        :key="g.id"
        class="delegate-group"
        role="group"
        :aria-label="g.name + ' · #' + g.id"
      >
        <h4>
          <bdi>{{ g.name }}</bdi> · #{{ g.id }}
        </h4>
        <template v-for="[vendor, options] in g.vendors" :key="vendor">
          <h5 dir="auto">{{ vendor }}</h5>
          <label v-for="item in options" :key="pair(item)" :title="item.model">
            <input
              type="checkbox"
              :checked="picked.has(pair(item))"
              :disabled="!picked.has(pair(item)) && picked.size >= 512"
              @change="emit('permit', item.wallet, item.model, ($event.target as HTMLInputElement).checked)"
            />
            <span>
              <bdi>{{ item.name }}{{ item.detail ? ' · ' + item.detail : '' }}</bdi>
              <small>{{ item.priceText || tr('暂无费率') }}</small>
              <small v-if="picked.has(pair(item))">{{
                value?.enabled && existing.has(routeKey(item))
                  ? en
                    ? 'Allowed in the plugin'
                    : '插件已允许'
                  : en
                    ? 'Requires plugin permission'
                    : '仍需插件授权'
              }}</small>
            </span>
          </label>
        </template>
      </div>
      <div v-for="entry in missing" :key="pair(entry)" class="missing">
        <p role="alert">
          #{{ entry.wallet }} · <bdi>{{ entry.model }}</bdi> · {{ en ? 'Unavailable' : '当前不可用' }}
        </p>
        <button type="button" class="border" @click="emit('permit', entry.wallet, entry.model, false)">
          {{ en ? 'Remove from this graph' : '从本图移除' }}
        </button>
      </div>
      <template v-if="selectedRoutes.length && pluginDiff && (!value?.enabled || pluginDiff.routes.length)">
        <p v-if="pluginDiff.dormant" role="alert">
          {{ tr('开启插件会同时恢复图外的旧授权。请先到「插件 → 子智能体」核对旧清单。') }}
        </p>
        <template v-else>
          <p>
            {{
              en
                ? 'Saving to the plugin also allows these models in other sessions for this account. Removing a check here only changes this graph.'
                : '保存到插件后，此账户的其他会话也可使用这些模型。取消勾选仅影响本图。'
            }}
          </p>
          <button
            type="button"
            class="border"
            :disabled="locked || !!missing.length"
            @click="save(false, true)"
          >
            {{ en ? 'Allow checked models in the plugin' : '在插件中允许勾选的模型' }}
          </button>
        </template>
      </template>
    </fieldset>
    <p v-if="!value">{{ tr('请到「插件 → 子智能体」检查模型选择设置。') }}</p>
    <template v-else>
      <p class="model-default">{{ tr('默认子模型 ·') }} {{ fallback }}</p>
      <p v-if="!rows.length">{{ tr('同一已连接分组有两个或更多模型出现在图中时，可在此批量授权。') }}</p>
      <template v-else>
        <div class="choice-heading">
          <span>{{ tr('原生插件 ·') }} {{ value.enabled ? tr('已开启') : tr('未开启') }}</span
          ><span>{{ tr('已授权') }} {{ total }} / {{ rows.length }}</span>
        </div>
        <div class="choice-list" role="group" :aria-label="tr('指挥图中的同组模型')">
          <template v-for="(route, index) in rows" :key="route.key">
            <h4 v-if="route.provider !== rows[index - 1]?.provider">
              <bdi>{{ route.group }}</bdi>
              <small>{{ route.provider }}</small>
            </h4>
            <label>
              <input
                type="checkbox"
                :checked="route.saved || !excluded.has(route.key)"
                :disabled="locked || route.saved"
                :aria-label="route.group + ' · ' + route.model"
                :aria-description="route.provider"
                @change="select(route.key, ($event.target as HTMLInputElement).checked)"
              />
              <b>{{ route.model }}</b>
              <small :class="{ granted: route.saved && value.enabled }">{{
                route.saved
                  ? value.enabled
                    ? tr('已授权')
                    : tr('待启用')
                  : excluded.has(route.key)
                    ? tr('已跳过')
                    : tr('待授权')
              }}</small>
            </label>
          </template>
        </div>
        <p v-if="diff?.dormant" role="alert">
          {{ tr('开启插件会同时恢复图外的旧授权。请先到「插件 → 子智能体」核对旧清单。') }}
        </p>
        <p v-else-if="!status?.writable">{{ tr('当前账户的插件设置为只读。') }}</p>
        <p v-else-if="count">
          {{
            tr(
              '授权会开启本图同组委派。勾选的模型也可供本机当前账户的其他会话委派，已授权清单和默认模型保留。'
            )
          }}
        </p>
        <p v-else-if="!picked.size">
          {{ tr('本图的子智能体只能使用所属分组内的图中模型。可在「插件 → 子智能体」管理所有会话的授权。') }}
        </p>
      </template>
      <div class="choice-actions" v-if="count || status?.canUndo || status?.busy">
        <button
          v-if="status?.canUndo"
          type="button"
          class="border"
          data-model-revert
          :disabled="locked"
          @click="save(true)"
        >
          {{ tr('撤销本次授权') }}
        </button>
        <button
          v-if="count"
          type="button"
          class="primary"
          data-model-grant
          :disabled="locked || diff?.dormant"
          @click="save(false)"
        >
          {{ tr('授权') }} {{ count }} {{ tr('个模型', count) }}
        </button>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
  </section>
</template>
<style scoped>
.delegate-scope {
  min-width: 0;
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 8px;
  border: 1px solid var(--fine);
  overflow-wrap: anywhere;
}
.delegate-scope legend {
  font: var(--control-type);
  padding: 0 4px;
}
.delegate-scope h4,
.delegate-scope h5 {
  margin: 0;
  padding: 4px 0;
}
.delegate-scope h5,
.delegate-scope small {
  display: block;
  color: var(--muted);
  font: var(--meta-type);
}
.delegate-scope label {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  align-items: start;
  gap: 8px;
  padding: 6px 4px;
  cursor: pointer;
}
.delegate-scope label:hover,
.delegate-scope label:focus-within {
  background: var(--ag-paper-2);
}
.delegate-scope label small {
  white-space: pre-wrap;
  font-variant-numeric: tabular-nums;
}
.delegate-scope .missing {
  display: grid;
  gap: 6px;
}
.model-choices {
  display: grid;
  gap: 10px;
  line-height: 1.5;
  min-width: 0;
}
.model-choices p,
.choice-heading,
.choice-list small {
  font: var(--meta-type);
  color: var(--muted);
  margin: 0;
  overflow-wrap: anywhere;
}
.model-choices p[role='alert'] {
  color: var(--ag-danger, var(--ag-ink));
}
.model-enabled,
.choice-actions,
.choice-heading {
  display: flex;
  gap: 8px;
  align-items: center;
}
.model-enabled small {
  margin-left: auto;
  color: var(--ag-good-ink);
  font: var(--meta-type);
}
.model-choices input {
  width: 16px;
  height: 16px;
  margin: 0;
  flex: none;
}
.choice-heading {
  justify-content: space-between;
  font-variant-numeric: tabular-nums;
}
.choice-list {
  margin-top: -6px;
  max-height: min(174px, 26vh);
  overflow: auto;
  overscroll-behavior: contain;
  border-block: 1px solid var(--fine);
}
.choice-list h4 {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0;
  padding: 4px 6px;
  overflow-wrap: anywhere;
  color: var(--ag-vi-ink);
  font: var(--ag-vi-control-weight) var(--ag-vi-body-size) / var(--ag-vi-body-line) var(--ag-vi-font);
}
.choice-list h4 small {
  flex: none;
}
.choice-list label {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 8px 6px;
}
.choice-list label + label {
  border-top: 1px solid var(--fine);
}
.choice-list label:hover {
  background: var(--ag-paper-2);
}
.choice-list b,
.choice-list small {
  display: block;
  overflow-wrap: anywhere;
}
.choice-list b {
  font: var(--control-type);
  font-weight: 600;
}
.choice-list .granted {
  color: var(--ag-good-ink);
}
.choice-actions {
  justify-content: flex-end;
  flex-wrap: wrap;
}
.choice-actions button {
  min-height: 34px;
  justify-content: center;
  padding: 6px 12px;
  min-width: 128px;
}
</style>
