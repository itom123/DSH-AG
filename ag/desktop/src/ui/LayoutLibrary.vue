<script setup lang="ts">
import { tr } from '../i18n.ts'

import { ref, computed, onMounted, watch } from 'vue'
import { Library, X, Trash2, Plus, ArrowRight } from './glyphs.ts'
import type { GraphTemplate } from '../shared.ts'
import { templateLimit } from '../commands.ts'
const props = defineProps<{
  items: GraphTemplate[]
  busy: boolean
  empty: boolean
  selection: number
  issue?: string
}>()
const emit = defineEmits<{
  close: []
  store: [name: string, selection: boolean]
  insert: [item: GraphTemplate]
  remove: [id: string]
  pick: [item: GraphTemplate]
}>()
const pane = ref<HTMLDialogElement>(),
  name = ref(''),
  deleting = ref(''),
  saved = ref(''),
  onlyChosen = ref(false)
const duplicate = computed(() => props.items.some(t => t.name === name.value.trim()))
const canSave = computed(
  () =>
    !props.empty &&
    name.value.trim() !== '' &&
    !duplicate.value &&
    props.items.length < templateLimit &&
    !props.busy
)
watch(
  () => props.items,
  (next, prev) => {
    if (next.length > prev.length && next.some(t => t.name === name.value.trim())) {
      saved.value = name.value.trim()
      name.value = ''
    }
    if (next.length < prev.length) {
      deleting.value = ''
      saved.value = ''
    }
  }
)
onMounted(() => pane.value?.showModal())
</script>
<template>
  <dialog
    ref="pane"
    class="layout-library"
    aria-labelledby="library-title"
    @cancel.prevent.stop="!busy && emit('close')"
    @keydown.stop
  >
    <header class="row spread">
      <h2 id="library-title" class="row"><Library />{{ tr('我的布局') }}</h2>
      <button class="icon" :aria-label="tr('收起布局库')" :disabled="busy" @click="emit('close')">
        <X />
      </button>
    </header>
    <p class="muted">
      {{
        tr('本机加密保存，限当前 AG 账户。保留步骤、分工、连线、分组与模型。对话、附件和记忆都留在原会话。')
      }}
    </p>
    <label v-if="selection" class="selection row"
      ><input v-model="onlyChosen" type="checkbox" />{{ tr('仅保存所选') }} {{ selection }}
      {{ tr('步和内部连线', selection) }}</label
    >
    <form class="row" @submit.prevent="canSave && emit('store', name.trim(), onlyChosen)">
      <input
        type="text"
        v-model="name"
        :aria-label="tr('布局名称')"
        maxlength="48"
        :placeholder="tr('为当前布局命名')"
        @input="saved = ''"
      />
      <button class="primary" :disabled="!canSave"><Plus />{{ tr('存入布局库') }}</button>
    </form>
    <p v-if="issue" role="alert">{{ issue }}</p>
    <p v-else-if="duplicate" role="status">{{ tr('名称已使用，请换一个名字。') }}</p>
    <p v-else-if="saved" role="status">{{ tr('已保存「') }}{{ saved }}{{ tr('」') }}</p>
    <p class="muted" v-else-if="items.length >= templateLimit">
      {{ tr('布局已满，请先移除不再需要的布局。') }}
    </p>
    <p class="muted" v-else>
      {{ tr('点名称替换当前布局，或选「加入画布」保留已有步骤。两种操作均可撤销。') }}
    </p>
    <ul v-if="items.length">
      <li v-for="item in items" :key="item.id" class="row">
        <template v-if="deleting !== item.id">
          <button
            class="pick"
            :disabled="busy"
            :aria-label="tr('载入布局 ') + item.name"
            @click="emit('pick', item)"
          >
            <span class="ellipsis"
              ><b>{{ item.name }}</b
              ><small class="muted"
                >{{ item.graph.nodes.length }} {{ tr('步 ·', item.graph.nodes.length) }}
                {{ item.graph.links.length }} {{ tr('条连线', item.graph.links.length) }}</small
              ></span
            ><ArrowRight />
          </button>
          <button
            v-if="!empty"
            class="border"
            :disabled="busy"
            :aria-label="tr('加入画布 ') + item.name"
            @click="emit('insert', item)"
          >
            <Plus />{{ tr('加入画布') }}
          </button>
          <button
            class="icon"
            :disabled="busy"
            :aria-label="tr('移除布局 ') + item.name"
            @click="deleting = item.id"
          >
            <Trash2 />
          </button>
        </template>
        <template v-else>
          <span class="ellipsis">{{ tr('移除「') }}{{ item.name }}{{ tr('」？') }}</span
          ><button class="border" :disabled="busy" @click="deleting = ''">{{ tr('取消') }}</button
          ><button class="primary" :disabled="busy" @click="emit('remove', item.id)">
            {{ tr('确认移除') }}
          </button>
        </template>
      </li>
    </ul>
    <div v-else class="empty-shelf">{{ tr('还没有保存的布局') }}</div>
  </dialog>
</template>
<style scoped>
.layout-library {
  top: 50px;
  margin: auto;
  max-height: calc(100dvh - 90px);
  width: min(540px, 94vw);
  padding: 16px 20px;
  background: var(--ag-paper);
  color: var(--ag-ink);
  font: var(--control-type);
  overflow: auto;
}
h2 {
  font: 650 18px/28px var(--ag-font);
  margin: 0;
}
.selection {
  width: max-content;
  max-width: 100%;
  margin: 12px 0 8px;
  gap: 7px;
  cursor: pointer;
}
.selection input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--ag-good-ink);
}
form input {
  border: 1px solid var(--ag-rule);
  background: transparent;
  font: inherit;
  color: inherit;
  min-width: 0;
  flex: 1;
  padding: 8px 10px;
  height: 39px;
}
input:focus-visible {
  outline: 2px solid var(--ag-ink);
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
li {
  border-top: 1px solid var(--fine);
  padding: 6px 0;
}
li > span {
  flex: 1;
}
.pick {
  justify-content: space-between;
  flex: 1;
  min-width: 0;
  text-align: left;
  padding: 7px;
  gap: 12px;
}
.pick small {
  display: block;
  font: var(--meta-type);
}
.empty-shelf {
  border-top: 1px solid var(--fine);
  color: var(--muted);
  padding: 28px 0;
  text-align: center;
}
</style>
