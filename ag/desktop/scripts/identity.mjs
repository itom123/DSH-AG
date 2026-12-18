import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { build as bundle } from 'vite'
import { resolve } from 'node:path'
import { iconSheet } from './artwork.mjs'

const root = resolve(import.meta.dirname, '..')
const read = name => readFile(resolve(root, name), 'utf8')
const base = await read('../frontend/src/styles/goblin.css')
const colours = await read('../frontend/src/styles/ag-system.css')
const tokens = [
  'font',
  'paper',
  'ink',
  'zone-apps',
  'zone-connect',
  'tint-apps',
  'good-ink',
  'crit-ink',
  'live'
].map(token => {
  const key = '--ag-' + token + ':'
  const row = (base + '\n' + colours).split('\n').find(line => line.trimStart().startsWith(key))
  if (!row) throw Error('Missing AG token ' + key)
  return row.trim().split(';')[0] + ';'
})
const darkCritical = Array.from(colours.matchAll(/--ag-crit-ink:\s*(#[0-9a-f]{6});/gi), m => m[1])
if (darkCritical.length !== 2) throw Error('Review day and night AG critical text colors')
// Bring in the AG presence mark itself, including its timing, without
// importing the website's layout/reset or making a second desktop spinner.
const presence = [/^\.ag-live-dot \{[^}]+\}/m, /^@keyframes ag-caret \{[^}]+\}\s*\}/m].map(rule => {
  const css = colours.match(rule)?.[0]
  if (!css) throw Error('Review AG presence indicator ' + rule)
  return css
})
const live = Array.from(colours.matchAll(/--ag-live:\s*(#[0-9a-f]{6});/gi), m => m[1])
if (live.length !== 2) throw Error('Review day and night AG presence colors')
const woff = await readFile(resolve(root, '../frontend/public/fonts/jetbrains-mono-latin.woff2'))
// Use the same single-colour paths as the AG account UI. Text remains
// the accessible heading even when the mask/colour is unavailable.
const platform = await read('../frontend/src/components/common/PlatformIcon.vue')
const providerMarks = Object.entries({
  Anthropic: 'anthropic',
  OpenAI: 'openai',
  DeepSeek: 'deepseek',
  Moonshot: 'kimi',
  Google: 'gemini',
  MiniMax: 'minimax'
}).map(([family, slug]) => {
  const fragment = platform.split("platform === '" + slug + "'")[1]?.split('</svg>')[0]
  const viewBox = fragment?.match(/viewBox="([\d ]+)"/)?.[1]
  const d = fragment?.match(/\bd="([a-zA-Z\d., -]+)"/)?.[1]
  if (!viewBox || !d || fragment.split('<path').length !== 2) throw Error('Review AG provider mark ' + slug)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + viewBox + '"><path d="' + d + '"/></svg>'
  return (
    '[data-menu-group-heading] [data-ag-family="' +
    family +
    '"]::before{content:"";mask:url(data:image/svg+xml;base64,' +
    Buffer.from(svg).toString('base64') +
    ') center/contain no-repeat}'
  )
})
const sheet = [
  "@font-face{font-family:'JetBrains Mono';src:url(data:font/woff2;base64," +
    woff.toString('base64') +
    ") format('woff2');font-weight:100 800;font-style:normal;font-display:swap}",
  ':root{' + tokens.join('') + '}',
  'html body[data-ds-dark-theme]{--ag-crit-ink:' + darkCritical[1] + ';--ag-live:' + live[1] + '}',
  // Also imported by style.css for standalone and the Studio :host rewrite.
  await read('src/strike.css'),
  await read('src/native/identity.css'),
  ...presence,
  ...providerMarks,
  await read('src/native/workspace.css'),
  await read('src/native/indicators.css'),
  await read('src/native/turn-activity.css'),
  await read('src/native/context.css'),
  await read('src/native/models.css'),
  await read('src/native/library.css'),
  await read('src/native/controls.css'),
  await read('src/native/visuals.css'),
  await read('src/native/tools.css'),
  await read('src/native/window-row.css'),
  await read('src/ui/strike-loader.css'),
  await read('src/ui/checks.css'),
  iconSheet()
].join('\n')
// Reuse AG's Vue work surfaces inside official React extension points.
// Styles are scoped to each shadow root, including the existing focus ring,
// active connection and dark mode rules. The host provides the font.
const assets = await bundle({
  root,
  configFile: resolve(root, 'vite.config.ts'),
  logLevel: 'error',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false,
    cssCodeSplit: false,
    lib: { entry: resolve(root, 'src/native/studio.mjs'), formats: ['iife'], name: 'AGStudio' }
  }
})
const output = (Array.isArray(assets) ? assets : [assets]).flatMap(r => r.output)
const studio = output.find(f => f.type === 'chunk')?.code
const css = output.find(f => f.type === 'asset' && f.fileName.endsWith('.css'))?.source
if (!studio || !css) throw Error('Missing AG plugin asset')
const shadow =
  css
    .replace(/@font-face\s*\{[^}]*\}/g, '')
    .replace(/(?:html|:root)\.dark/g, ':host(.dark)')
    .replaceAll(':root body', ':host')
    .replaceAll(':root', ':host')
    .replace(/(^|\})body\{/g, '$1:host{') +
  (await read('src/native/mark.css')) +
  ':host{display:block;background:transparent;overflow:visible}.ag-signature{display:inline-flex;gap:13px;align-items:center;font:600 30px/38px var(--ag-font);white-space:nowrap}.ag-brand-cursor{color:var(--ag-zone-apps)!important}'
const diagram = await build({
  absWorkingDir: root,
  entryPoints: ['src/native/diagram-worker.mjs'],
  // ELK probes for a DOM before deciding to own self.onmessage. This worker
  // already owns it. Select ELK's in-process dispatcher in this worker alone.
  banner: { js: 'Object.defineProperty(globalThis,"document",{value:Object.freeze({})});' },
  write: false,
  format: 'iife',
  bundle: true,
  platform: 'browser',
  target: 'es2023',
  charset: 'utf8',
  minify: true,
  legalComments: 'eof'
})
await build({
  absWorkingDir: root,
  entryPoints: ['src/native/identity.mjs'],
  outfile: 'runtime/ag-ui/client.js',
  format: 'iife',
  bundle: true,
  platform: 'browser',
  target: 'es2023',
  charset: 'utf8',
  jsxFactory: 'h',
  minify: true,
  banner: { js: '(()=>{' + studio },
  footer: { js: '})();' },
  define: {
    AG_STYLE: JSON.stringify(sheet),
    AG_SHADOW: JSON.stringify(shadow),
    AG_DIAGRAM_WORKER: JSON.stringify(diagram.outputFiles[0].text)
  }
})
