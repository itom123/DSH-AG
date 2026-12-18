<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, useTemplateRef, watch } from 'vue'
import { translate, type Label, type Locale } from './copy.ts'
import type { Entry, SubmitSecret } from './view.ts'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  locale: Locale
  operation: Entry
  unlock: boolean
  busy: boolean
  submitSecret: SubmitSecret
}>()

const t = computed(() => translate(props.locale))
const invite = computed(() => props.operation === 'startPairing')
const setting = computed(() => props.operation === 'setInitialPin' || props.operation === 'setResetPin')
const first = useTemplateRef('first')
const repeat = useTemplateRef('repeat')
const problem = ref<Label | null>(null)
const errorId = useId()
const sending = ref(false)
const pending = computed(() => props.busy || sending.value)

function clear() {
  if (first.value) first.value.value = ''
  if (repeat.value) repeat.value.value = ''
  problem.value = null
}

function invalid(key: Label) {
  clear()
  problem.value = key
  first.value?.focus()
}

// No v-model, named fields, reactive secrets or Vue event payloads. Empty the DOM
// synchronously, including on failed validation, before calling the private port.
function submit() {
  if (pending.value || !first.value) return
  const value = invite.value ? first.value.value.trim() : first.value.value
  if (invite.value) {
    if (!/^hgi1\.[A-Za-z0-9_-]{43}$/.test(value)) return invalid('badInvitation')
  } else {
    if (!/^[0-9]{8}$/.test(value)) return invalid('badPin')
    if (setting.value && value !== repeat.value?.value) return invalid('mismatch')
  }
  clear()
  sending.value = true
  try {
    Promise.resolve(props.submitSecret(props.operation, value)).then(done, failed)
  } catch {
    failed()
  }
}

function done() {
  sending.value = false
}
function failed() {
  done()
  invalid('retryLater')
}

watch(
  () => props.busy,
  busy => {
    if (busy) clear()
  }
)
onBeforeUnmount(clear)
</script>

<template>
  <form autocomplete="off" novalidate :aria-busy="pending" @submit.prevent="submit" @keydown.esc="clear">
    <label>
      {{ t(invite ? 'invitation' : setting ? 'newPin' : 'pin') }}
      <input
        ref="first"
        type="password"
        :inputmode="invite ? 'text' : 'numeric'"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        required
        :readonly="pending"
        :aria-invalid="!!problem"
        :aria-describedby="problem ? errorId : undefined"
        @input="problem = null"
      />
    </label>
    <label v-if="setting">
      {{ t('repeat') }}
      <input
        ref="repeat"
        type="password"
        inputmode="numeric"
        autocomplete="off"
        spellcheck="false"
        required
        :readonly="pending"
        :aria-invalid="!!problem"
        :aria-describedby="problem ? errorId : undefined"
        @input="problem = null"
      />
    </label>
    <p v-if="problem" :id="errorId" role="alert">{{ t(problem) }}</p>
    <button type="submit" class="primary" :aria-disabled="pending">
      {{ t(pending ? 'working' : unlock ? 'unlock' : operation) }}
    </button>
  </form>
</template>
