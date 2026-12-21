<script setup lang="ts">
import { tr } from '../i18n.ts'

import { onMounted, ref } from 'vue'
import { ShieldCheck, MessageSquare, Square } from './glyphs.ts'
import { toolLabel } from '../workspace.ts'
import type { Action, Approval, Questions, Question } from '../shared.ts'

const props = defineProps<{ action?: Approval; form?: Questions; disabled: boolean }>()
const emit = defineEmits<{ reply: [action: Action] }>()
const dialog = ref<HTMLDialogElement>()
const answers = ref((props.form?.items ?? []).map(q => ({ id: q.id, selected: [] as string[], custom: '' })))
function pick(q: Question, index: number, label: string) {
  const answer = answers.value[index]
  if (!q.multiSelect) {
    answer.selected = [label]
    answer.custom = ''
  } else if (answer.selected.includes(label)) {
    answer.selected = answer.selected.filter(value => value !== label)
  } else answer.selected.push(label)
}
function reply(allow: boolean) {
  if (props.disabled) return
  if (props.action) emit('reply', { type: 'approve', id: props.action.id, allow })
  if (props.form)
    emit('reply', {
      type: 'answer',
      id: props.form.id,
      answers: allow
        ? answers.value.map(a => ({
            id: a.id,
            selected: [...a.selected],
            custom: a.custom.trim() || undefined
          }))
        : undefined
    })
}
onMounted(() => dialog.value?.showModal())
</script>
<template>
  <Teleport to="body">
    <dialog ref="dialog" class="act" aria-labelledby="act-title" @cancel.prevent="reply(false)">
      <div class="modal">
        <header>
          <small class="row muted"
            ><span v-if="(action ?? form)?.stage">{{ (action ?? form)?.stage }} · </span
            >{{ (action ?? form)?.model }}</small
          >
          <h3 id="act-title" class="row">
            <template v-if="action"
              ><ShieldCheck />{{ tr('允许') }}{{ toolLabel(action.tool) }}{{ tr('？') }}</template
            ><template v-else><MessageSquare />{{ tr('需要你的选择') }}</template>
          </h3>
        </header>
        <section v-if="action">
          <div class="muted">{{ tr('工作目录 ·') }} {{ action.workdir }}</div>
          <b v-if="action.outside">{{ tr('目标在工作区之外') }}</b>
          <pre
            tabindex="0"
            :aria-label="tr('待执行的工具和参数')"
            dir="ltr">{{action.tool}}<template v-if="action.detail">{{'\n'+action.detail}}</template><template v-else>{{'\n'+action.target}}</template></pre>
          <small class="muted">{{ tr('只批准你理解的操作。命令可能读取文件、联网或更改系统。') }}</small>
        </section>
        <section v-else-if="form" class="questions">
          <fieldset v-for="(q, i) in form.items" :key="q.id">
            <legend>
              <small v-if="q.header">{{ q.header }}</small>{{ q.question }}
            </legend>
            <p v-if="q.detail" class="detail">{{ q.detail }}</p>
            <label v-for="option in q.options" :key="option.label">
              <input
                :type="q.multiSelect ? 'checkbox' : 'radio'"
                :name="'q' + i"
                :checked="answers[i].selected.includes(option.label)"
                @change="pick(q, i, option.label)"
              />
              <span
                >{{ option.label
                }}<small v-if="option.description" class="muted">{{ option.description }}</small></span
              >
            </label>
            <textarea
              :aria-label="q.question + tr(' · 自定义回答')"
              rows="2"
              maxlength="12000"
              v-model="answers[i].custom"
              :placeholder="tr('填写回答，或留空跳过')"
              @input="!q.multiSelect && (answers[i].selected = [])"
            />
          </fieldset>
        </section>
        <footer class="row">
          <button class="stop-task" :disabled="disabled" @click="emit('reply', { type: 'stop' })">
            <Square />{{ tr('停止任务') }}
          </button>
          <button class="border" autofocus :disabled="disabled" @click="reply(false)">
            {{ action ? tr('拒绝') : tr('取消') }}
          </button>
          <button class="primary" :disabled="disabled" @click="reply(true)">
            {{ action ? tr('允许一次') : tr('提交回答') }}
          </button>
        </footer>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.act .modal {
  width: min(620px, 92vw);
  font: var(--control-type);
  gap: 16px;
  overflow-wrap: anywhere;
}
h3 {
  font-size: 18px;
  margin: 7px 0 0;
}
section {
  max-height: 55vh;
  overflow: auto;
}
pre {
  padding: 14px 12px;
  margin: 10px 0;
  font: var(--meta-type);
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--ag-tint-connect);
  border-left: 3px solid var(--ag-zone);
  unicode-bidi: plaintext;
}
.stop-task {
  margin-right: auto;
  color: var(--muted);
}
fieldset {
  border: none;
  margin: 0;
  padding: 10px 0;
}
legend {
  font-weight: bold;
  padding: 0;
}
label {
  padding: 8px;
  display: flex;
  align-items: baseline;
  gap: 8px;
  cursor: pointer;
}
label:hover {
  background: var(--ag-tint-connect);
}
small {
  font: var(--meta-type);
  display: block;
}
.detail {
  white-space: pre-wrap;
}
textarea {
  width: 100%;
  border: 1px solid var(--fine);
  padding: 8px;
  resize: vertical;
}
</style>
