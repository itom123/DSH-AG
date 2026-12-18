<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { tr } from '../i18n.ts'
import { uiLanguage } from './reactive-language.ts'
import { deliveryLabels, issues, type Action, type DeliveryChoice, type DeliveryDecision } from '../shared.ts'

const props = defineProps<{ choice: DeliveryChoice; busy: boolean }>()
const emit = defineEmits<{ send: [action: Action] }>()
const labels = computed(() => {
  void uiLanguage.value
  return deliveryLabels(props.choice)
})
const expanded = ref(false)
const paused = computed(() => props.choice.deferred && !expanded.value)
const region = ref<HTMLElement>()
onMounted(() => {
  if (props.choice.mode === 'login') region.value?.focus()
})
watch(
  () => props.choice.ticket,
  () => {
    expanded.value = false
    region.value?.focus()
  },
  { flush: 'post' }
)
function decide(decision: DeliveryDecision, event: Event) {
  if (event.isTrusted && !props.busy && !props.choice.working)
    emit('send', { type: 'deliveryChoice', ticket: props.choice.ticket, decision })
}
</script>

<template>
  <section
    ref="region"
    class="delivery-choice"
    tabindex="-1"
    :aria-label="labels.title"
    @keydown.esc.stop="!paused && decide('later', $event)"
  >
    <h1 v-if="choice.mode === 'login'">{{ paused ? tr('登录已暂停') : labels.title }}</h1>
    <strong v-else-if="!paused">{{ labels.title }}</strong>
    <template v-if="choice.working">
      <p role="status">{{ labels.working }}</p>
      <button
        v-if="!choice.saving"
        type="button"
        class="border"
        @click="$event.isTrusted && emit('send', { type: 'cancelDelivery', ticket: choice.ticket })"
      >
        {{ labels.discard }}
      </button>
    </template>
    <button v-else-if="paused" type="button" class="border" @click="expanded = true">
      {{ labels.review }}
    </button>
    <template v-else>
      <p role="status">{{ labels.detail }} {{ labels.empty }}</p>
      <p v-if="choice.issue && (choice.ready || choice.issue === 'storage')" role="alert">
        {{ issues[choice.issue] }}
      </p>
      <div class="actions">
        <button type="button" class="border" :disabled="busy" @click="decide('later', $event)">
          {{ labels.later }}
        </button>
        <button type="button" class="border" :disabled="busy" @click="decide('discard', $event)">
          {{ labels.discard }}
        </button>
        <button
          type="button"
          class="primary"
          :disabled="busy"
          @click="decide(choice.ready ? 'continue' : 'check', $event)"
        >
          {{ labels.resume }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.mainpane .delivery-choice {
  padding: 12px 15px;
  overflow: auto;
  max-height: 50%;
  border-bottom: 1px solid var(--ag-rule);
}
.delivery-choice p {
  margin: 8px 0 12px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.delivery-choice button {
  min-height: 34px;
  white-space: normal;
}
.entry .delivery-choice button {
  width: 100%;
  margin: 0;
}
</style>
