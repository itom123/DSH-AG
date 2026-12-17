// <html data-platform> in the hosted workbench. Ported from upstream
// deepseek-ai/deepseek-harness apps/desktop/src/preload-platform.ts
// (markDocumentPlatform) at bb6cdc38 (MIT). Upstream's product preload marks
// the document before it exposes `dshDesktop`. DSH's shortcut client reads the
// mark when it starts: with it, the client runs as Desktop and hands Close
// Page and Settings to the shell's menu and native keys (Ctrl/Cmd+W); without
// it, the client runs as a web page and the shell never learns its shortcuts.
//
// Upstream writes process.platform. On macOS that value, `darwin`, also turns
// on DSH's own window chrome: a traffic-light strip, a transparent frame for
// vibrancy, a different sidebar header and no collapsed rail. AG draws the
// caption and traffic lights above this view, so on macOS the mark is `macos`,
// which the shortcut client reads as the same platform. Windows keeps
// `win32`. DSH's Windows chrome follows `data-windows-titlebar`, which AG
// never sets.

/** The mark for a platform. DSH styles and scripts single out only `darwin`. */
export function workbenchPlatform(platform: string) {
  return platform === 'darwin' ? 'macos' : platform
}

/** Mark the root now, or at DOMContentLoaded when the preload runs before it exists. */
export function markWorkbenchPlatform(document: Document, window: Window, platform: string) {
  const mark = () => {
    document.documentElement.dataset.platform = workbenchPlatform(platform)
  }
  // lib.dom types documentElement non-null, but a preload runs before the root exists.
  if ((document.documentElement as HTMLElement | null) === null)
    window.addEventListener('DOMContentLoaded', mark)
  else mark()
}
