import { setLanguage } from '../i18n.ts'

// Track the actual DSH locale. An explicit choice at sign-in must beat a
// stale host preference, but boot-time provisional events aren't user edits.
export function installLanguage(scope, api, read) {
  const form = scope.configForms.get('locale')
  const native = scope.locale
  let stopped = false,
    selected,
    last,
    ready = false,
    revision = 0
  function paint() {
    const active = native.getSnapshot().active
    const next = active === 'zh' ? 'zh' : 'en'
    document.documentElement.dataset.agLocale = next
    setLanguage(next)
    AGStudio.setLanguage(next)
    return active
  }
  function reconcile() {
    const active = paint()
    if (!selected || stopped) return
    if (!ready) {
      if (form && form.getSnapshot().value === undefined) return
      ready = true
      if (selected.explicit && active !== selected.code && ['zh', 'en'].includes(active)) {
        last = selected.code
        native.setLocale(selected.code)
        return
      }
    }
    if (last === active) return
    last = active
    // Language packs outside the two AG languages keep their native setting.
    const code = active === 'zh' ? 'zh' : 'en'
    if (code !== selected.code) {
      selected = { code, explicit: true }
      void read(api.language(code)).catch(() => {})
    }
  }
  function accept(value) {
    if (stopped || !['en', 'zh'].includes(value?.code)) return
    selected = value
    if (!ready) return reconcile()
    if (paint() !== value.code && ['zh', 'en'].includes(last)) {
      last = value.code
      native.setLocale(value.code)
    }
  }
  const offNative = native.subscribe(reconcile)
  const offForm = form?.subscribe(reconcile)
  const offApp = api.onLanguage(value => {
    revision++
    accept(value)
  })
  paint()
  void read(api.language())
    .then(initial => {
      if (!revision) accept(initial)
    })
    .catch(() => {})
  return () => {
    stopped = true
    offForm?.()
    offNative()
    offApp()
  }
}
