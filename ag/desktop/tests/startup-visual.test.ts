import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { AG_MARK_A, AG_MARK_G } from '../../frontend/src/components/brand/agMark.ts'

const read = (name: string) => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const html = read('index.html')
const app = read('src/ui/App.vue')
const status = read('src/ui/StartupStatus.vue')
const css = read('src/ui/startup.css')
const mark = read('../frontend/src/components/brand/AgGlitchMark.vue')

test('first paint shares the exact Studio paths and the shell owns the real native opening interval', () => {
  assert.deepEqual(
    [...html.matchAll(/<path d="([^"]+)"/g)].map(m => m[1]),
    [AG_MARK_A, AG_MARK_G]
  )
  assert.ok(html.includes('viewBox="-12 -12 221.53 124"'))
  assert.ok(
    html.includes('<span class="ag-opening-stroke">_</span><span class="ag-opening-cursor">&gt;</span>')
  )
  assert.equal(html.split('class="ag-opening-mark"').length, 2)
  assert.ok(html.includes('class="ag-symbols ag-return"'))
  // The shell replaces the first paint with the same mark at the same width.
  assert.match(status, /class="ag-opening-terminal"[^>]*><AgGlitchMark :size="64" \/><LaunchIdentity \/>/)
  assert.ok(
    mark.includes('const PAD = 12') && mark.includes(':d="AG_MARK_A"') && mark.includes(':d="AG_MARK_G"')
  )
  for (const first of [html, status]) {
    assert.equal(first.split('class="ag-opening-terminal"').length, 2)
    assert.doesNotMatch(first, />\s*AG\s*<|<bdi|folder|workspaceName|groupName/)
  }
  assert.ok(html.includes('href="/src/ui/startup.css"'))
  assert.match(html, /id="app"[\s\S]*?role="status"[\s\S]*?src="\/src\/ui\/main.ts"/)
  assert.doesNotMatch(html, /正在打开工作区|Opening workspace/)
  assert.match(status, /class="ag-startup-label"><StrikeLoader \/> {{ label }}/)
  assert.match(css, /width: 64px;[\s\S]*?height: 36px;[\s\S]*?margin-inline-end: 13px;/)
  assert.match(css, /600 30px\/38px/)
  assert.doesNotMatch(css, /61\.8vw|ag-extend|translateY|bounce/)
  assert.match(css, /@keyframes ag-keys/)
  assert.match(css, /\.ag-recovery-advice > span \{\s*display: block/)
  assert.match(read('src/ui/main.ts'), /createApp\(App\)\.mount\('#app'\)/)
  const main = read('src/main/index.ts')
  assert.ok(main.includes("const page = join(here, '..', 'ui', 'index.html')"))
  assert.ok(main.includes('await win.loadFile(page)'))
  assert.match(read('src/main/preload.ts'), /harness: .*ipcRenderer\.invoke\('ag:harness'/)
  assert.match(main, /'ag:harness'[\s\S]*?await native\.show\(/)
  assert.match(
    read('src/main/native-view.ts'),
    /view\.setVisible\(false\)[\s\S]*?new WorkbenchLoad\(visible =>[\s\S]*?if \(visible\) this\.#display\(\)[\s\S]*?load\.mounted\(document\)[\s\S]*?await Promise\.all\(\[\s*wc\.loadURL\([\s\S]*?load\.initial\.then\(ok =>[\s\S]*?if \(!ok\) throw new HostFailure\('integration'\)/
  )
  assert.match(
    app,
    /surface\.value = 'opening'[\s\S]*?\.harness\(true,[\s\S]*?result\.ready \? 'ready' : 'error'/
  )
  assert.match(app, /v-if="!ready" class="start ag-startup"[^>]*>\s*<StartupStatus/)
  assert.match(
    app,
    /<StartupStatus\s+v-else-if="surface === 'opening'"\s+role="status"\s+:label="tr\('正在打开工作区'\)"\s*\/>/
  )
  assert.equal(app.match(/<StartupStatus\b/g)?.length, 2)
  assert.match(status, /defineProps<\{ label: string \}>/)
  const managed = read('src/ui/managed/ManagedShell.vue')
  assert.match(
    managed,
    /v-if="initialLabel \|\| opening"[\s\S]*?<StartupStatus role="status" :label="initialLabel \|\| tr\('正在打开工作区'\)" \/>/
  )
  for (const tag of (app + managed).match(/<StartupStatus[^>]*>/g)!) {
    assert.doesNotMatch(tag, /group|folder|workspace\.|identity|session|account|:title/)
  }
  assert.doesNotMatch(status + html, /aria-valuenow|progressbar|setInterval|setTimeout|window\.ag/)
})

test('only active, motion-enabled startup surfaces animate the shared signature', () => {
  assert.match(css, /jetbrains-mono-latin\.woff2/)
  assert.match(css, /prefers-reduced-motion: no-preference\) and \(forced-colors: none\)/)
  assert.match(css, /forced-colors: active[\s\S]*?color: CanvasText/)
  assert.match(css, /\.ag-startup-line\[data-running\] \.ag-symbols/)
  // The mark's clock rests while the window is hidden or motion is reduced.
  const clock = read('../frontend/src/components/brand/glitchClock.ts')
  assert.match(clock, /if \(document\.hidden\) return true/)
  assert.match(clock, /prefers-reduced-motion/)
  const identity = read('src/ui/LaunchIdentity.vue')
  assert.match(identity, /prefers-reduced-motion: no-preference\) and \(forced-colors: none\)/)
  assert.doesNotMatch(status + html, /DeepSeek Harness|ag-startup-prompt/)
})
