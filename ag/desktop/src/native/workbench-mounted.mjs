// A renderer may finish loading even when its plugin graph rejected an
// import. Wait for the live profile, the model/composer services, and an
// actual AG surface with the bundled theme. A collapsed rail, an existing
// conversation and the managed edition don't share a single visible button.
export function workbenchMounted(api, doc = document) {
  let profile = false
  let services = false
  let closed = false
  let observer
  const dispose = () => {
    closed = true
    observer?.disconnect()
  }
  const check = () => {
    if (closed || !profile || !services) return
    const root = doc.documentElement
    if (
      doc.querySelector('.ag-section, .ag-section-title, .ag-account, .ag-composer, .ag-context, .ag-hero') &&
      doc.defaultView.getComputedStyle(root).getPropertyValue('--ag-vi-ink').trim()
    ) {
      dispose()
      api.workbenchMounted()
      return
    }
    if (observer) return
    observer = new doc.defaultView.MutationObserver(check)
    observer.observe(root, { childList: true, subtree: true })
  }
  return {
    profile() {
      profile = true
      check()
    },
    services() {
      services = true
      check()
    },
    dispose
  }
}
