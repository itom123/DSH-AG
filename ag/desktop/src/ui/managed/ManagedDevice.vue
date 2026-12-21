<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { translate, type Locale } from './copy.ts'
import ManagedEntry from './ManagedEntry.vue'
import {
  deviceView,
  type Action,
  type Entry,
  type DeviceStatus,
  type DeviceAllowance,
  type QuotaSnapshot,
  type SubmitSecret
} from './view.ts'

defineOptions({ inheritAttrs: false })
const props = withDefaults(
  defineProps<{
    status: DeviceStatus
    locale: Locale
    now: number
    submitSecret: SubmitSecret
    busy?: Action | Entry | null
    quota?: QuotaSnapshot | null
    allowance?: DeviceAllowance
    canReplace?: boolean
    lockOnSleep?: boolean | null
  }>(),
  { lockOnSleep: null }
)
const emit = defineEmits<{
  action: [action: Action]
  lockOnSleep: [enabled: boolean]
}>()

const t = computed(() => translate(props.locale))
const view = computed(() => deviceView(props.status, props.locale, props.now, props.quota, props.allowance))
const blocked = computed(() => !!props.busy && props.busy !== 'refreshQuota')
const canCancel = computed(
  () => !blocked.value || props.busy === 'startPairing' || props.busy === 'requestPinReset'
)
type Confirmation = 'disconnect' | 'requestPinReset'
const confirm = ref<Confirmation | null>(null)
const panel = useTemplateRef('panel')
const generation = ref(0)

const replacing = ref(false)
const canReplace = computed(() => props.canReplace && view.value.entry === 'signIn')
function replacePairing(enable: boolean) {
  if (enable && (!canReplace.value || blocked.value)) return
  replacing.value = enable
  generation.value++
  nextTick(() => panel.value?.querySelector<HTMLElement>(enable ? 'input' : '[data-replace]')?.focus())
}

function ask(action: Confirmation | null) {
  const previous = confirm.value
  confirm.value = action
  nextTick(() => {
    const target = action ? '[data-cancel]' : `[data-ask="${previous}"]`
    panel.value?.querySelector<HTMLElement>(target)?.focus()
  })
}

function accept() {
  const action = confirm.value
  if (!action || blocked.value) return
  ask(null)
  emit('action', action)
}

function escape(event: KeyboardEvent) {
  if (confirm.value) ask(null)
  else if (replacing.value && !blocked.value) replacePairing(false)
  else if (props.busy === 'signIn' && view.value.entry === 'signIn') emit('action', 'cancelSignIn')
  else if (view.value.cancel && canCancel.value) emit('action', view.value.cancel)
  else return
  event.stopPropagation()
  event.preventDefault()
}

// Preserve a partially typed entry on clock, locale and equivalent status updates.
// Tear down fields and pending confirmations on identity, challenge or authority changes.
watch(
  [
    () => view.value.step,
    () => props.canReplace,
    () => view.value.entry,
    () => props.status.employee?.id,
    () => props.status.device?.id,
    () => props.status.group?.id,
    () => props.status.request?.matchingCode,
    () => props.status.request?.expiresAt
  ],
  () => {
    const el = panel.value
    const previouslyFocused = el?.ownerDocument.activeElement
    const hadFocus = el && el.contains(previouslyFocused ?? null)
    generation.value++
    confirm.value = null
    replacing.value = false
    if (!hadFocus || !el) return
    nextTick(() => {
      const current = el.ownerDocument.activeElement
      if (
        !panel.value ||
        (current && current !== previouslyFocused && current !== el.ownerDocument.body && current !== el)
      )
        return
      const target =
        el.querySelector<HTMLElement>('input') ??
        el.querySelector<HTMLElement>('button:not(:disabled)') ??
        el.querySelector('h2')
      target?.focus()
    })
  }
)
</script>

<template>
  <section
    ref="panel"
    class="managed-device"
    :lang="locale === 'zh' ? 'zh-CN' : 'en'"
    :aria-label="t('device')"
    @keydown.esc="escape"
  >
    <div class="md-sheet">
      <div class="md-brand"><i aria-hidden="true"></i> AG_&gt; / {{ t('device') }}</div>
      <div role="status" class="md-status">
        <h2 tabindex="-1">{{ view.title }}</h2>
        <p v-if="view.identity" dir="auto">{{ view.identity }}</p>
        <p v-if="view.step === 'pin_setup' || view.step === 'signed_out'">{{ t('paired') }}</p>
        <p v-if="view.note">{{ view.note }}</p>
        <p v-if="view.hint">{{ view.hint }}</p>
      </div>
      <p v-if="view.error" role="alert">{{ view.error }}</p>

      <div v-if="view.request && !view.request.expired" class="md-ticket">
        <div>
          {{ t('matching') }}<strong dir="ltr">{{ view.request.code }}</strong>
        </div>
        <div role="timer">
          {{ t('remaining') }}<strong dir="ltr">{{ view.request.remaining }}</strong>
        </div>
      </div>
      <div v-if="view.quota" class="md-quota">
        <div class="md-row">
          <h3>{{ t('quota') }}</h3>
          <button type="button" :disabled="!!busy" @click="emit('action', 'refreshQuota')">
            {{ t(busy === 'refreshQuota' ? 'working' : 'refreshQuota') }}
          </button>
        </div>
        <p>{{ t('shared') }}</p>
        <div role="status">
          <div v-for="row in view.quota.rows" :key="row.label" class="md-row">
            <span>{{ row.label }}</span><strong>{{ row.value }}</strong>
          </div>
          <p v-if="view.quota.message">{{ view.quota.message }}</p>
        </div>
      </div>

      <div v-if="confirm" class="md-confirm">
        <h3>{{ t(confirm) }}</h3>
        <p role="alert">{{ t(confirm === 'disconnect' ? 'disconnectWarning' : 'resetWarning') }}</p>
        <div class="md-actions">
          <button type="button" data-cancel @click="ask(null)">{{ t('cancel') }}</button>
          <button
            type="button"
            :class="confirm === 'disconnect' ? 'md-danger' : 'primary'"
            :disabled="blocked"
            @click="accept"
          >
            {{ t(confirm) }}
          </button>
        </div>
      </div>
      <template v-else>
        <p v-if="canReplace && replacing">{{ t('replaceHint') }}</p>
        <ManagedEntry
          v-if="view.entry"
          :key="generation"
          :locale="locale"
          :operation="canReplace && replacing ? 'startPairing' : view.entry"
          :unlock="view.step === 'locked'"
          :busy="blocked"
          :submit-secret="submitSecret"
        />
        <button
          v-if="canReplace"
          type="button"
          data-replace
          :disabled="blocked"
          @click="replacePairing(!replacing)"
        >
          {{ t(replacing ? 'cancel' : 'replacePairing') }}
        </button>
        <div v-if="view.canEnd" class="md-session">
          <h3>{{ t('session') }}</h3>
          <label v-if="view.step === 'active' && lockOnSleep !== null">
            <input
              type="checkbox"
              :checked="lockOnSleep"
              :disabled="blocked"
              @change="emit('lockOnSleep', !lockOnSleep)"
            />
            {{ t('lockOnSleep') }}
          </label>
          <p>{{ t('signOutHint') }}</p>
        </div>
        <div
          v-if="!replacing && (view.canEnd || view.cancel || view.retry || view.canDisconnect)"
          class="md-actions"
        >
          <button
            v-if="view.cancel"
            type="button"
            :disabled="!canCancel"
            @click="emit('action', view.cancel)"
          >
            {{ t(view.request?.expired ? 'close' : view.cancel) }}
          </button>
          <button
            v-if="busy === 'signIn' && view.entry === 'signIn'"
            type="button"
            @click="emit('action', 'cancelSignIn')"
          >
            {{ t('cancelSignIn') }}
          </button>
          <button
            v-if="view.retry"
            type="button"
            :disabled="blocked"
            @click="emit('action', 'flushRetirement')"
          >
            {{ t('flushRetirement') }}
          </button>
          <button
            v-if="view.canEnd"
            type="button"
            class="primary"
            :disabled="blocked"
            @click="emit('action', 'lock')"
          >
            {{ t('lock') }}
          </button>
          <button v-if="view.canEnd" type="button" :disabled="blocked" @click="emit('action', 'signOut')">
            {{ t('signOut') }}
          </button>
          <button
            v-if="view.canReset"
            type="button"
            data-ask="requestPinReset"
            :disabled="blocked"
            @click="ask('requestPinReset')"
          >
            {{ t('requestPinReset') }}
          </button>
          <button
            v-if="view.canDisconnect"
            type="button"
            class="md-danger"
            data-ask="disconnect"
            :disabled="blocked"
            @click="ask('disconnect')"
          >
            {{ t('disconnect') }}
          </button>
        </div>
      </template>
    </div>
  </section>
</template>

<style src="./device.css"></style>
