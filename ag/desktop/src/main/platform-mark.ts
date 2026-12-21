// The hosted workbench fills the native content bounds. DSH now handles the
// macOS leading seat; Windows retains its existing in-content header instead
// of creating another Windows caption strip. Shortcut platform names stay native.
export function workbenchPlatform(platform: string) {
  return platform
}

export function markWorkbenchPlatform(document: Document, window: Window, platform: string) {
  const mark = () => {
    const root = document.documentElement
    root.dataset.platform = workbenchPlatform(platform)
    root.dataset.agWorkbenchChrome = ''
    root.dataset.agOs = platform
  }
  if ((document.documentElement as HTMLElement | null) === null)
    window.addEventListener('DOMContentLoaded', mark, { once: true })
  else mark()
}
