import { computed, onMounted, onUnmounted, ref, type Ref } from 'vue'
import { titleHeight } from '../chrome.ts'
import { compactWidth, defaults, fit, readSizes, sizeKey, type Side } from './layout.ts'

export type Inspection = 'progress' | 'files'
type Drawer = Inspection | 'rail'

function initialSizes() {
  try {
    return readSizes(localStorage.getItem(sizeKey))
  } catch {
    return { ...defaults }
  }
}

export function usePanes(available: Ref<boolean>) {
  const viewport = ref(window.innerWidth)
  const compact = computed(() => viewport.value < compactWidth)
  const drawer = ref<Drawer>()
  const pinned = ref<Inspection>()
  const last = ref<Inspection>('progress')
  const showRail = ref(true)
  const rail = computed(() => (compact.value ? drawer.value === 'rail' : showRail.value))
  const inspector = computed(() => {
    if (!available.value) return
    if (!compact.value) return pinned.value
    return drawer.value === 'rail' ? undefined : drawer.value
  })
  const preferred = ref(initialSizes())
  const priority = ref<Side>('rail')
  const drag = ref<{ side: Side; pixels: number }>()
  const panes = computed(() => {
    const gesture = drag.value
    const widths = gesture ? { ...preferred.value, [gesture.side]: gesture.pixels } : preferred.value
    return fit(viewport.value, widths, rail.value, !!inspector.value, gesture?.side ?? priority.value)
  })
  const style = computed(() => ({
    '--rail-width': panes.value.width.rail + 'px',
    '--inspector-width': panes.value.width.inspector + 'px',
    '--caption-height': titleHeight + 'px'
  }))
  function previewWidth(side: Side, n?: number) {
    drag.value = n === undefined ? undefined : { side, pixels: n }
  }
  function remember(side: Side, n = defaults[side]) {
    priority.value = side
    preferred.value = { ...preferred.value, [side]: n }
    drag.value = undefined
    try {
      localStorage.setItem(sizeKey, JSON.stringify(preferred.value))
    } catch {
      /* Session-only layout if storage is disabled. */
    }
  }
  function toggleRail() {
    if (compact.value) drawer.value = rail.value ? undefined : 'rail'
    else showRail.value = !showRail.value
  }
  function openInspector(which: Inspection) {
    if (!available.value) return
    last.value = which
    if (compact.value) drawer.value = which
    else pinned.value = which
  }
  function toggleInspector(which = inspector.value ?? last.value) {
    if (!available.value) return
    if (inspector.value !== which) openInspector(which)
    else if (compact.value) drawer.value = undefined
    else pinned.value = undefined
  }
  function closePanels() {
    pinned.value = undefined
    drawer.value = undefined
  }
  function dismiss() {
    drawer.value = undefined
  }
  function resize() {
    const wasCompact = compact.value
    viewport.value = window.innerWidth
    if (wasCompact !== compact.value) dismiss()
  }
  onMounted(() => window.addEventListener('resize', resize))
  onUnmounted(() => window.removeEventListener('resize', resize))
  return {
    style,
    panes,
    compact,
    rail,
    inspector,
    drawer,
    dragging: computed(() => !!drag.value),
    previewWidth,
    remember,
    toggleRail,
    openInspector,
    toggleInspector,
    closePanels,
    dismiss
  }
}
