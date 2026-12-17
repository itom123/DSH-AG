<script setup lang="ts">
import { tr } from '../i18n.ts'

import { computed, nextTick, onMounted, ref } from 'vue'
import { BookOpen, Check, FileUp, Globe, MessagesSquare, Pencil, Plus, Trash2, X } from './glyphs.ts'
import type { MemoryBook } from '../shared.ts'
import { bytes, checkedBook, emptyBook, maxEntries, maxInstructionBytes, maxMemoryBytes } from '../memory.ts'
type Scope = 'account' | 'task'
const props = defineProps<{
  account?: MemoryBook
  task?: MemoryBook
  allowTask: boolean
  scope: Scope
  seed?: string
  disabled: boolean
  issue?: string
}>()
const emit = defineEmits<{ close: []; save: [books: Partial<Record<Scope, MemoryBook>>] }>()
const pane = ref<HTMLDialogElement>(),
  entry = ref<HTMLTextAreaElement>(),
  upload = ref<HTMLInputElement>()
const copy = (book?: MemoryBook) => checkedBook(book ?? emptyBook())
const initial = { account: copy(props.account), task: copy(props.task) }
const books = ref(structuredClone(initial))
const scope = ref<Scope>(props.scope)
const editor = ref<'notes' | 'rules'>('notes')
const book = computed(() => books.value[scope.value])
const query = ref('')
const drafts = ref({ account: '', task: '' })
const editing = ref<number>()
const warning = ref('')
const discarding = ref(false)
const clipping = ref(!!props.seed)
const importing = ref(false)
const activeRows = computed(() =>
  book.value.entries
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => item.text.toLowerCase().includes(query.value.trim().toLowerCase()))
)
const entryBytes = computed(() => book.value.entries.reduce((n, v) => n + bytes(v.text), 0))
const dirty = computed(
  () =>
    JSON.stringify(books.value) !== JSON.stringify(initial) ||
    !!drafts.value.account.trim() ||
    !!drafts.value.task.trim()
)
function change(s: Scope, mode: 'notes' | 'rules') {
  if (importing.value) return
  // A clipped answer has no destination until the reader confirms it.
  if (clipping.value && editor.value === 'notes' && mode === 'notes' && s !== scope.value) {
    drafts.value[s] = drafts.value[scope.value]
    drafts.value[scope.value] = ''
  } else if (drafts.value[scope.value].trim() && !record()) return
  editing.value = undefined
  query.value = ''
  scope.value = s
  editor.value = mode
  warning.value = ''
}
function add(i?: number) {
  if (editing.value === i && i !== undefined) {
    entry.value?.focus()
    return
  }
  if (drafts.value[scope.value].trim() && !record()) return
  clipping.value = false
  editing.value = i
  drafts.value[scope.value] = i === undefined ? '' : book.value.entries[i].text
  nextTick(() => entry.value?.focus())
}
function record() {
  const text = drafts.value[scope.value].trim()
  if (!text) {
    cancel()
    return true
  }
  const list = book.value.entries
  const index = editing.value
  if (
    (index === undefined && list.length >= maxEntries) ||
    entryBytes.value + bytes(text) - (index === undefined ? 0 : bytes(list[index].text)) > maxMemoryBytes
  ) {
    warning.value = tr('这份记忆库最多保存 40 条、合计 8 KiB 的内容。请缩短文字或删除旧条目。')
    return false
  }
  if (index !== undefined) list[index].text = text
  else if (!list.some(row => row.text === text)) list.unshift({ text, enabled: true })
  cancel()
  query.value = ''
  return true
}
function cancel() {
  clipping.value = false
  drafts.value[scope.value] = ''
  editing.value = undefined
  warning.value = ''
}
function save() {
  if (props.disabled || importing.value || !record()) return
  try {
    const packet: Partial<Record<Scope, MemoryBook>> = {}
    for (const key of ['account', 'task'] as const) {
      if (key === 'task' && !props.allowTask) continue
      if (JSON.stringify(initial[key]) !== JSON.stringify(books.value[key]))
        packet[key] = checkedBook(books.value[key])
    }
    emit('save', packet)
  } catch {
    warning.value = tr('每个范围的 AGENTS.md 最多 8 KiB，记忆最多 40 条、合计 8 KiB。')
  }
}
async function importFile() {
  const file = upload.value?.files?.[0]
  if (upload.value) upload.value.value = ''
  if (!file || importing.value) return
  const target = book.value
  importing.value = true
  try {
    if (!/^(?:agents?|claude)(?:\.local)?\.md$/i.test(file.name) || file.size > maxInstructionBytes)
      throw Error()
    const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    if (source.includes('\0') || !source.trim()) throw Error()
    const combined = [target.instructions.trim(), source.trim()].filter(Boolean).join('\n\n')
    if (bytes(combined) > maxInstructionBytes) throw Error()
    target.instructions = combined
    warning.value = ''
  } catch {
    warning.value = tr('请选择 UTF-8 的 AGENTS.md、AGENT.md 或 CLAUDE.md 文件，合并后限 8 KiB。')
  } finally {
    importing.value = false
  }
}
function close() {
  if (props.disabled) return
  if (dirty.value && !discarding.value) discarding.value = true
  else emit('close')
}
onMounted(() => {
  pane.value?.showModal()
  if (props.seed) {
    drafts.value[scope.value] = props.seed
    nextTick(() => entry.value?.focus())
  }
})
</script>
<template>
  <dialog ref="pane" class="memory-editor" aria-labelledby="memory-title" @cancel.prevent="close">
    <div class="memory-frame">
      <header class="row spread">
        <h2 class="row" id="memory-title"><BookOpen />{{ tr('记忆与指令') }}</h2>
        <button class="icon" :aria-label="tr('关闭记忆')" @click="close"><X /></button>
      </header>
      <nav class="row">
        <button :aria-pressed="scope === 'account'" @click="change('account', editor)">
          <Globe />{{ tr('全局') }}
        </button>
        <button :aria-pressed="scope === 'task'" :disabled="!allowTask" @click="change('task', editor)">
          <MessagesSquare />{{ tr('本次会话') }}
        </button>
        <label class="row"><input v-model="book.enabled" type="checkbox" />{{ tr('发送时使用') }}</label>
      </nav>
      <section class="library">
        <p class="muted">
          {{
            scope === 'account'
              ? tr('同一 AG 账户下的所有对话都可以使用。')
              : tr('只在当前对话中使用，切换分组不会清空。')
          }}
          {{ book.enabled ? tr('启用的内容会发给参与任务的模型。') : tr('此范围已暂停，已存内容保留。') }}
        </p>
        <div class="row tabs">
          <button :aria-pressed="editor === 'notes'" @click="change(scope, 'notes')">
            {{ tr('记忆库 ·') }} {{ book.entries.length }}
          </button>
          <button :aria-pressed="editor === 'rules'" @click="change(scope, 'rules')">AGENTS.md</button>
          <span class="muted">{{ editor === 'notes' ? entryBytes : bytes(book.instructions) }} / 8192 B</span>
        </div>
        <template v-if="editor === 'notes'">
          <textarea
            ref="entry"
            v-model="drafts[scope]"
            :aria-label="tr('记忆内容')"
            :placeholder="tr('写下值得保留的事实或偏好，例如项目使用英式英语。')"
            rows="3"
            @keydown.ctrl.enter.prevent="record"
            @keydown.meta.enter.prevent="record"
          ></textarea>
          <div class="row record">
            <input
              v-if="book.entries.length"
              v-model="query"
              type="search"
              :aria-label="tr('搜索记忆')"
              :placeholder="tr('查找记忆')"
            />
            <span v-if="clipping" class="muted"
              >{{ tr('将保存到') }}{{ scope === 'account' ? tr('全局') : tr('本次会话') }}</span
            >
            <button v-if="editing !== undefined || clipping" @click="cancel">{{ tr('取消编辑') }}</button>
            <button class="border" :disabled="!drafts[scope].trim()" @click="record">
              <Plus v-if="editing === undefined" /><Check v-else />{{
                editing === undefined ? tr('加入记忆') : tr('更新条目')
              }}
            </button>
          </div>
          <ol v-if="activeRows.length">
            <li v-for="{ item, i } in activeRows" :key="i" class="row">
              <input v-model="item.enabled" type="checkbox" :aria-label="tr('启用记忆 ') + (i + 1)" />
              <p :class="{ muted: !item.enabled }">{{ item.text }}</p>
              <button class="icon" :aria-label="tr('编辑记忆 ') + (i + 1)" @click="add(i)"><Pencil /></button>
              <button
                class="icon"
                :disabled="editing !== undefined"
                :aria-label="tr('删除记忆 ') + (i + 1)"
                @click="book.entries.splice(i, 1)"
              >
                <Trash2 />
              </button>
            </li>
          </ol>
          <p v-else class="muted">
            {{
              query ? tr('找不到匹配的记忆。') : tr('只有你保存的内容才会进入记忆库。普通对话不会自动写入。')
            }}
          </p>
        </template>
        <template v-else>
          <div class="row spread">
            <b>{{ scope === 'task' ? tr('会话') : tr('全局') }}{{ tr('指令') }}</b>
            <input ref="upload" type="file" hidden accept=".md" @change="importFile" />
            <button class="border" :disabled="importing" @click="upload?.click()">
              <FileUp />{{ tr('从文件追加') }}
            </button>
          </div>
          <textarea
            v-model="book.instructions"
            class="instructions"
            :aria-label="tr('AGENTS.md 内容')"
            rows="9"
            :placeholder="tr('写下助手应遵循的工作方式、审阅步骤或交付格式。')"
          ></textarea>
          <p class="muted">
            {{
              tr(
                'DeepSeek Harness 先读全局指令，再读会话指令。可导入 AGENTS.md、AGENT.md 或 CLAUDE.md。不会扫描或改写工作区内的文件。'
              )
            }}
          </p>
        </template>
      </section>
      <footer>
        <p v-if="warning || issue" role="alert">{{ warning || issue }}</p>
        <div v-if="discarding" class="row spread">
          <b>{{ tr('放弃未保存的修改？') }}</b><button class="border" @click="discarding = false">
            {{ tr('继续编辑') }}</button
          ><button class="primary" @click="emit('close')">{{ tr('放弃修改') }}</button>
        </div>
        <div v-else class="row spread">
          <span class="muted">{{ tr('本机加密保存 · 请勿填写密码或密钥') }}</span><button
            class="primary"
            :disabled="disabled || importing"
            @click="save"
          >
            <Check />{{ tr('保存') }}
          </button>
        </div>
      </footer>
    </div>
  </dialog>
</template>
<style scoped>
.memory-editor {
  width: min(680px, 94vw);
  max-height: calc(100dvh - 86px);
  margin: auto;
  top: 48px;
  font: var(--control-type);
}
.memory-frame {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 90px);
}
header,
footer,
nav,
.library {
  padding: 14px 22px;
}
header,
nav {
  border-bottom: 1px solid var(--fine);
}
header h2 {
  font: 600 19px/28px var(--ag-font);
  gap: 10px;
  margin: 0;
}
nav {
  gap: 6px;
  flex-wrap: wrap;
}
nav label,
.tabs span,
.record button:last-child {
  margin-left: auto;
}
nav label {
  gap: 7px;
}
nav button,
.tabs button {
  padding: 6px 11px;
  gap: 7px;
}
nav button[aria-pressed='true'] {
  color: var(--ag-paper);
  background: var(--ag-ink);
}
.tabs button[aria-pressed='true'] {
  border-bottom: 2px solid var(--ag-ink);
  font-weight: 700;
}
.library {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 13px;
  min-height: 0;
}
.library > * {
  flex-shrink: 0;
}
.tabs {
  border-bottom: 1px solid var(--fine);
  gap: 6px;
  flex-wrap: wrap;
}
.memory-editor textarea,
.record input {
  border: 1px solid var(--fine);
  padding: 12px;
  font: var(--control-type);
  color: inherit;
  background: var(--ag-paper);
}
.memory-editor textarea:focus-visible,
.record input:focus-visible {
  outline: 1px solid var(--ag-ink);
}
.memory-editor .instructions {
  min-height: 165px;
  max-height: 32vh;
}
.record input {
  padding: 6px 10px;
  min-width: 60px;
  max-width: 240px;
  flex: 1;
}
.record,
li,
footer .row {
  gap: 8px;
  flex-wrap: wrap;
}
ol {
  list-style: none;
  padding: 0;
  margin: 0;
}
li {
  align-items: flex-start;
  padding-block: 10px;
  border-top: 1px solid var(--fine);
}
li p {
  flex: 1;
  min-width: 80px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
p {
  margin: 0;
}
input[type='checkbox'] {
  appearance: auto;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  accent-color: var(--ag-ink);
}
footer {
  border-top: 1px solid var(--ag-rule);
}
footer p {
  margin-bottom: 8px;
}
@media (max-width: 550px) {
  header,
  footer,
  nav,
  .library {
    padding: 9px 12px;
  }
}
</style>
