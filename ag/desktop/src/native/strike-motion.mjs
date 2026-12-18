// Presentation only. Native loading state and clock remain owned by DSH.
export function installStrikeMotion(doc) {
  const root = doc.documentElement
  const previous = root.getAttribute('data-ag-motion')
  const visibility = () => root.setAttribute('data-ag-motion', doc.hidden ? 'hidden' : 'running')
  // Prevent only our pseudo animation from reaching OngoingLoaderClock.
  const isolate = event => {
    if (
      event.animationName === 'ag-loader-strike' &&
      event.pseudoElement === '::after' &&
      event.target?.matches?.('[data-state="ongoing"][aria-hidden="true"]')
    )
      event.stopImmediatePropagation()
  }
  doc.addEventListener('animationstart', isolate, true)
  doc.addEventListener('animationcancel', isolate, true)
  doc.addEventListener('visibilitychange', visibility)
  visibility()
  return () => {
    doc.removeEventListener('animationstart', isolate, true)
    doc.removeEventListener('animationcancel', isolate, true)
    doc.removeEventListener('visibilitychange', visibility)
    if (previous === null) root.removeAttribute('data-ag-motion')
    else root.setAttribute('data-ag-motion', previous)
  }
}
