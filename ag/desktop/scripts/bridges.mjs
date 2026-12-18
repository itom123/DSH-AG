// Upstream's Electron adapters are MIT source, not published npm packages.
// Keep the shell boundary small. Every patch below has exactly one expected
// input. A new upstream version requires a review, never a partial replacement.
import { readFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { build } from 'esbuild'
import { ready, source } from './upstream.mjs'

const base = await ready()
function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error('Review desktop adapter: ' + from)
  return text.replace(from, () => to)
}
function adapt(file, text) {
  if (file === 'src/preload-app.ts') {
    // AG owns login and release channels. Retain the product's complete
    // file, browser, keyboard, shortcut, device and shared-texture bridges.
    const from = text.indexOf('function createProductApi(')
    const end = text.indexOf('    updates: {')
    if (
      from < 0 ||
      end < from ||
      !text.slice(from, end).includes('textures: createSharedTextureClientExport(')
    )
      throw Error('Review product preload')
    return [
      "import {ipcRenderer} from 'electron'",
      "import {DESKTOP_IPC} from './ipc.ts'",
      "import {createDesktopBrowserBridge} from './preload-browser.ts'",
      "import {createSharedTextureClientExport} from './shared-texture/preload.ts'",
      'export ' + text.slice(from, end) + '}}'
    ].join('\n')
  }
  if (file === 'src/directory-picker.ts' || file === 'src/keyboard.ts') {
    text = replaceOnce(text, "assertDesktopSender(event, ['app'])", 'window.assertSender(event)')
    if (file === 'src/directory-picker.ts')
      text = replaceOnce(text, 'dialog.showOpenDialog(window,', 'dialog.showOpenDialog(window.window,')
    else {
      text = replaceOnce(
        text,
        "window.webContents.mainFrame.url.startsWith('dsh-app://app/')",
        'window.ownsURL(window.webContents.mainFrame.url)'
      )
      // Ask DSH whether a fallback would steal a recording or the first
      // press of a two-key binding. Its live index is cleared on navigation.
      text = replaceOnce(text, 'import { bindingKey,', 'import { overlappingBindings, bindingKey,')
      text = replaceOnce(
        text,
        '  fileMenu(labels:',
        '  claimsShortcut(input: Input): boolean\n  fileMenu(labels:'
      )
      text = replaceOnce(
        text,
        '  let recording = false',
        '  let recording = false\n  let overlaps: (binding: NormalizedBinding) => boolean = () => false'
      )
      text = replaceOnce(
        text,
        '    closeBinding = activeBinding(',
        `    overlaps = binding => rows.some(({ binding: other }) =>
      other !== null && keys.has(bindingKey(other)) && overlappingBindings(binding, other))
    closeBinding = activeBinding(`
      )
      text = replaceOnce(
        text,
        '    sendEditingKey(keyCode, modifiers) {',
        `    claimsShortcut(input) {
      const modifiers = (['control', 'alt', 'shift', 'meta'] as const).filter(modifier => input[modifier])
      return recording || overlaps({ code: input.code, modifiers })
    },
    sendEditingKey(keyCode, modifiers) {`
      )
    }
  }
  if (file === 'src/file-actions.ts') {
    text = replaceOnce(text, 'function installFileActions(', 'function installFileActions(downloadSession,')
    text = replaceOnce(
      text,
      "session.defaultSession.on('will-download',",
      "downloadSession.on('will-download',"
    )
  }
  return text
}

export const desktopAdapters = {
  name: 'dsh-desktop',
  setup(b) {
    b.onResolve({ filter: /^@dsh-shell\// }, args => ({
      path: source('apps/desktop/src/' + args.path.slice('@dsh-shell/'.length))
    }))
    b.onLoad({ filter: /[\\/]\.tmp-upstream[\\/]/ }, async args => {
      const file = relative(base, args.path).split(sep).join('/')
      if (source(file) !== args.path) throw Error('Unexpected source path')
      const text = await readFile(args.path, 'utf8')
      return { contents: adapt(file.replace(/^apps\/desktop\//, ''), text), loader: 'ts' }
    })
  }
}
await build({
  stdin: {
    contents: [
      "export {availableWebPort} from './src/main/loopback.ts'",
      "export {localDragResource} from './.tmp-upstream/apps/desktop-host/src/file-drag.ts'",
      "export * as sharedTexture from './.tmp-upstream/apps/desktop-host/src/shared-texture.ts'"
    ].join('\n'),
    resolveDir: resolve(import.meta.dirname, '..')
  },
  platform: 'node',
  target: 'node24',
  bundle: true,
  format: 'esm',
  packages: 'external',
  plugins: [desktopAdapters],
  outfile: 'runtime/desktop-host.mjs'
})
