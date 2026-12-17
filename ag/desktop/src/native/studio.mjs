import { tr } from '../i18n.ts'
// Keep the existing canvas, book editor, execution map and trademark together.
// The DSH extension mounts them in isolated roots. No duplicate chat renderer.
import '../ui/reactive-language.ts'
export { setLanguage } from '../i18n.ts'
import { createApp, h, shallowRef, ref, computed } from 'vue'
import AgGlitchMark from '@brand/AgGlitchMark.vue'
import GlitchText from '@brand/GlitchText.vue'
import { useGlitchClock, glitchSign } from '@brand/glitchClock'
import CommandCanvas from '../ui/CommandCanvas.vue'
import MemoryEditor from '../ui/MemoryEditor.vue'
import RunNetwork from '../ui/RunNetwork.vue'
import 'ag-brand.css'
import '../ui/style.css'
import '../ui/visuals.css'

function mount(element, css, render) {
  const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = css
  const container = document.createElement('div')
  root.replaceChildren(style, container)
  const sync = () => element.classList.toggle('dark', document.body.hasAttribute('data-ds-dark-theme'))
  sync()
  const observer = new MutationObserver(sync)
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
  const app = createApp({ render })
  app.mount(container)
  return () => {
    observer.disconnect()
    app.unmount()
    root.replaceChildren()
  }
}
// The sidebar mark, word and hero share the website clock, including pauses
// when a tab is hidden or the operating system requests reduced motion.
const Pixel = {
  setup() {
    const frame = useGlitchClock()
    return () => {
      const { phase, tick } = frame.value
      return h(
        'span',
        { class: 'ag-pixel', 'data-phase': phase },
        phase === 'ascii' ? glitchSign(tick, 0) : ''
      )
    }
  }
}
export function corner(node, css, mark) {
  return mount(node, css, () => (mark ? h(Pixel) : h(GlitchText, { text: 'AG_>' })))
}
export function logo(node, css) {
  return mount(node, css, () =>
    h('div', { class: 'ag-signature' }, [
      h(AgGlitchMark, { size: 64, label: 'AG STUDIO' }),
      h(GlitchText, { text: 'AG_>' })
    ])
  )
}
export function editor(node, css, opt) {
  const { api, mode, id, close, arm, read, profile, settings, group, model, images } = opt
  const employee = api.employee === true
  const live = employee ? opt.employee : opt.catalog
  if (employee && mode !== 'run' && (mode !== 'canvas' || !live)) return
  let limits
  if (mode === 'canvas') {
    // Missing optional settings must not block composing a task.
    try {
      limits = opt.createLimits?.()
    } catch {
      limits = undefined
    }
  }
  const choices = shallowRef(profile),
    saved = shallowRef(settings)
  // The Vue island outlives the React render that opened it. Share the
  // current profile and expiry notification without resetting graph edits.
  const sync = () => {
    choices.value = live.current()
  }
  let unwatch
  if (live && mode === 'canvas') {
    unwatch = live.subscribe(sync)
    sync()
  }
  const busy = ref(false),
    issue = ref('')
  const current = shallowRef(opt.trace?.summary ?? opt.progress ?? settings.running)
  const command = current.value?.command
  function matchesRun(data) {
    if (!command || !data || data.session !== id || data.command !== command) return false
    // Live reports omit phase. A terminal report needs an explicit outcome.
    const terminal = ['done', 'failed', 'stopped'].includes(data.phase)
    return data.done === terminal
  }
  if (mode === 'run' && !matchesRun(current.value)) {
    close()
    return
  }
  const stopState = ref()
  let closed = false
  function closeRun() {
    if (closed) return
    closed = true
    close()
  }
  function dismissRun() {
    stopState.value = 'disabled'
    closeRun()
  }
  async function stopRun(selected) {
    if (closed || selected !== command || current.value?.done) return
    if (stopState.value === 'pending' || stopState.value === 'disabled') return
    stopState.value = 'pending'
    try {
      // The bridge accepts a command guard. Never abort a successor in the same session.
      await read(api.stop(id, command))
      // An accepted cancellation is not yet a terminal event.
      if (!closed && stopState.value === 'pending') void refreshRun()
    } catch {
      if (!closed && stopState.value === 'pending') stopState.value = 'failed'
    }
  }
  const graph = shallowRef(opt.trace?.flow)
  const answer = ref(opt.trace?.answer ?? '')
  const trace = computed(() => {
    const states = new Map((current.value?.rows ?? []).map(row => [row.id, row]))
    return { ...graph.value, stages: graph.value.stages.map(row => ({ ...row, ...states.get(row.id) })) }
  })
  async function refreshRun() {
    const observed = current.value
    let last
    try {
      last = await read(api.trace(id, true))
    } catch {
      // A missing trace cannot confirm an active run or undo an observed terminal event.
    }
    if (closed || current.value !== observed) return
    const summary = last?.summary
    if (!matchesRun(summary)) {
      if (!observed.done) {
        if (!summary && stopState.value === 'pending') stopState.value = 'failed'
        else dismissRun()
      }
      return
    }
    if (observed.done) {
      if (summary.phase !== observed.phase) return
    } else {
      current.value = summary
      if (!summary.done) return
      stopState.value = undefined
    }
    if (last.flow) graph.value = last.flow
    answer.value = last.answer ?? ''
  }
  const off = api.onRun(data => {
    if (mode !== 'run' || closed || data?.session !== id || current.value.done) return
    if (!matchesRun(data)) return dismissRun()
    current.value = data
    if (data.done) {
      stopState.value = undefined
      void refreshRun()
    }
  })
  // The command may have finished between the composer's first trace and this subscription.
  if (mode === 'run' && !closed && !current.value.done) void refreshRun()
  const change = async fn => {
    if (busy.value) return
    busy.value = true
    issue.value = ''
    try {
      await fn()
    } catch (e) {
      issue.value = e.message || tr('操作未完成，请重试。')
    } finally {
      busy.value = false
    }
  }
  const dispose = mount(node, css, () => {
    const prefs = saved.value,
      p = choices.value
    const shared = { issue: issue.value, onClose: close }
    if (mode === 'memory')
      return h(MemoryEditor, {
        ...shared,
        account: prefs.personal,
        task: prefs.memory,
        allowTask: true,
        scope: 'task',
        disabled: busy.value,
        onSave: books =>
          change(async () => {
            for (const [scope, book] of Object.entries(books))
              await read(api.memory(id, book, scope === 'account'))
            close()
          })
      })
    if (mode === 'run') {
      const flow = trace.value
      return h(RunNetwork, {
        flow,
        viewSession: opt.viewSession,
        turn: {
          id: command,
          phase: current.value.phase ?? 'thinking',
          answer: answer.value,
          drafts: [],
          steps: flow.stages.reduce((sum, n) => sum + n.steps, 0)
        },
        running: !current.value?.done,
        stopState: stopState.value,
        hostIssue: current.value.done && typeof current.value.error === 'string' &&
          current.value.error !== current.value.phase ? current.value.error : undefined,
        onClose: closeRun,
        onStop: stopRun
      })
    }
    return h(CommandCanvas, {
      ...shared,
      native: true,
      employee,
      catalogIssue: employee ? live.notice(p) : undefined,
      changedPrices: employee ? p.changed : undefined,
      policy: prefs.policy,
      limits,
      onLimitsSaved: () =>
        change(async () => {
          const next = await read(api.session(id, true))
          saved.value = { ...saved.value, policy: next.policy }
        }),
      saved: prefs.graph,
      templates: employee ? [] : prefs.templates,
      wallet: group,
      model,
      preferences: p.modelMemory,
      wallets: p.groups,
      catalogs: p.catalogs,
      busy: busy.value,
      hasImages: images,
      onSave: (graph, apply) =>
        change(async () => {
          const check = () => {
            if (!live) return
            const current = live.current()
            if (employee && (live.notice(current) || graph.nodes.some(n => n.wallet !== group)))
              throw Error(tr('此设备无权使用该分组。'))
            if (employee && graph.delegateRoutes?.length) throw Error(tr('此设备无权使用该分组。'))
            for (const node of [...graph.nodes, ...(graph.delegateRoutes ?? [])]) {
              const grant = current?.groups.find(g => g.groupId === node.wallet)
              const selected = current?.catalogs[node.wallet]?.find(m => m.id === node.model)
              const shown = p.catalogs[node.wallet]?.find(m => m.id === node.model)
              if (!grant?.linked || grant.paused || grant.stale ||
                  !selected || !shown || selected.vendorId !== shown.vendorId || selected.context !== shown.context ||
                  (!grant.needsVerification && selected.priceText !== shown.priceText) ||
                  (node.effort && !selected.efforts?.includes(node.effort)))
                throw Error(tr('分组、模型或费率已更新。请刷新并核对后再试。'))
            }
          }
          // The main process revalidates before quoting and dispatching.
          // Arming a draft never performs an extra catalogue read.
          if (apply) check()
          await read(api.save(id, graph))
          if (apply) {
            check()
            await arm(graph)
          }
          close()
        }),
      ...(employee
        ? { onRefreshModels: () => change(live.refresh) }
        : {
            onCatalog: wallet =>
              change(async () => {
                const grant = p.groups.find(g => g.groupId === wallet)
                if (!grant || grant.paused || (!grant.linked && grant.stale)) return
                const next = grant.linked ? await live.sync(wallet) : await read(api.connect(wallet))
                if (choices.value === p && next.catalogSequence >= p.catalogSequence) choices.value = next
              }),
            onStore: (name, graph) =>
              change(async () => {
                saved.value = { ...prefs, templates: await read(api.addTemplate(name, graph)) }
              }),
            onRemoveTemplate: key =>
              change(async () => {
                saved.value = { ...prefs, templates: await read(api.removeTemplate(key)) }
              })
          })
    })
  })
  return () => {
    unwatch?.()
    off()
    closed = true
    dispose()
    limits?.dispose()
  }
}
