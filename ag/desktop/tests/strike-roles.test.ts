import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (name: string) => readFile(new URL('../' + name, import.meta.url), 'utf8')
const roles = await read('src/strike.css')
const native = await read('src/native/identity.css')
const controls = await read('src/native/controls.css')
const ui = await read('src/ui/style.css')
const { themeTokens } = await import(new URL('../src/native/theme.mjs', import.meta.url).href)

// Strike A.1, in light / dark / Windows forced-colour order. Keep error
// copy, session failure, progress and presence distinct even on one surface.
const palette = `paper #ffffff #000000 Canvas
ink #000000 #ffffff CanvasText
quiet #505050 #b0b0b0 CanvasText
plane #f5f5f5 #101010 Canvas
rule #d6d6d6 #363636 CanvasText
edge #737373 #919191 ButtonText
over #eeeeee #191919 Canvas
press #dedede #282828 Canvas
chosen #fff0dc #31200d Canvas
focus #000000 #ffffff Highlight
action #000000 #ffffff ButtonText
on-action #ffffff #000000 ButtonFace
action-over #252525 #dcdcdc ButtonText
action-press #404040 #c9c9c9 ButtonText
disabled #575757 #adadad GrayText
link #005f59 #77ded0 LinkText
visited #573978 #d8b5ff VisitedText
ok #005e51 #68debe CanvasText
good-paper #e4f5ef #092821 Canvas
warn #7d4400 #ffbe68 CanvasText
warn-paper #fff1df #301b08 Canvas
fail #9c0018 #ff96a1 CanvasText
bad-paper #fce8eb #391118 Canvas
run #000000 #ffffff CanvasText
connect #2a9d8f #2a9d8f CanvasText
usage #6a4c93 #8a6cbb CanvasText
apps #f9a03f #dc8227 CanvasText
money #e84a5f #e84a5f CanvasText
system #adb2b8 #adb2b8 CanvasText
tools #a78bfa #a78bfa CanvasText
messages #4d93f8 #4d93f8 CanvasText
ongoing #00774d #67d99d CanvasText
complete #606060 #a6a6a6 CanvasText
failure #a1001c #ff8997 CanvasText
select-bg #000000 #ffffff Highlight
select-ink #ffffff #000000 HighlightText
cursor #000000 #ffffff CanvasText
overlay #dedede #242424 Canvas
paper-edge #ffffff #000000 Canvas`

test('VI-00150 · each surface has the complete palette, including forced over dark', () => {
  const rules = [...roles.matchAll(/([^{}]+)\{([^{}]*--ag-vi-paper:[^{}]*)\}/g)]
  assert.equal(rules.length, 3)
  assert.match(rules[0][1], /:root\s*$/)
  for (const rule of rules.slice(1)) {
    assert.match(rule[1], /:root\.dark/)
    assert.match(rule[1], /body\[data-ds-dark-theme\]/)
  }
  assert.match(rules[2][1], /:root\s*,/)
  assert.match(roles, /@media \(forced-colors: active\)\s*\{\s*:root,[^{]+\{\s*--ag-vi-paper: Canvas;/)
  const wanted = palette.split('\n').map(line => line.split(' '))
  for (const [i, rule] of rules.entries()) {
    const entries = [...rule[2].matchAll(/--ag-vi-([\w-]+):\s*([^;]+);/g)]
    assert.equal(entries.length, wanted.length)
    const found = new Map(entries.map(([, name, value]) => [name, value] as const))
    for (const [name, ...values] of wanted) assert.equal(found.get(name), values[i], name)
  }
})

test('VI-00135 · the client, instructions fixture and both Vue entries share one role source', async () => {
  const generator = await read('scripts/identity.mjs')
  const fixture = await read('tests/lab/instructions-ui.mjs')
  for (const source of [generator, fixture]) {
    assert.match(source, /await read\('src\/strike\.css'\),\s*await read\('src\/native\/identity\.css'\)/)
    assert.equal(source.match(/read\('src\/strike\.css'\)/g)?.length, 1)
  }
  assert.match(generator, /await read\('src\/native\/controls\.css'\)/)
  assert.match(generator, /await read\('src\/native\/turn-activity\.css'\)/)
  assert.match(generator, /AG_STYLE: JSON\.stringify\(sheet\)/)
  assert.match(generator, /AG_SHADOW: JSON\.stringify\(shadow\)/)
  assert.ok(generator.includes("':host(.dark)'") && generator.includes("replaceAll(':root', ':host')"))
  assert.match(ui, /^@import '\.\.\/strike\.css';/)
  assert.match(await read('src/ui/main.ts'), /import '\.\/style\.css'/)
  const studio = await read('src/native/studio.mjs')
  assert.match(studio, /import '\.\.\/ui\/style\.css'/)
  assert.match(studio, /classList\.toggle\('dark', document\.body\.hasAttribute\('data-ds-dark-theme'\)\)/)
  // DSH's own theme service applies the colours above every platform sheet.
  assert.equal(themeTokens['--dsw-specific-menu'].dark, 'var(--ag-vi-paper)')
  assert.match(await read('src/native/identity.mjs'), /^\s*installTheme\(ctx\)$/m)
  const defined = new Set([...roles.matchAll(/(--ag-vi-[\w-]+):/g)].map(m => m[1]))
  for (const sheet of [roles, native, controls, ui]) {
    for (const [, name] of sheet.matchAll(/var\((--ag-vi-[\w-]+)/g)) assert.ok(defined.has(name), name)
  }
})

test('VI-00114 · text and code preferences lead the licensed defaults, with separate size deltas', async () => {
  assert.match(await read('scripts/identity.mjs'), /jetbrains-mono-latin\.woff2/)
  assert.match(await read('src/ui/main.ts'), /@fontsource-variable\/noto-sans-sc/)
  for (const role of ['text', 'code'])
    assert.ok(native.includes('--dsh-font-family-' + role + '-default: var(--ag-font)'))
  assert.match(roles, /:root,\s*body\s*\{\s*--ag-vi-font: var\(--dsw-font-family, var\(--ag-font\)\)/)
  assert.match(roles, /--ag-vi-mono: var\(--ds-font-family-code, var\(--ag-font\)\)/)
  assert.match(
    roles,
    /--ag-vi-delta: var\(--dsh-content-font-delta, calc\(var\(--dsh-content-font-size, 14px\) - 14px\)\)/
  )
  assert.match(
    roles,
    /--ag-vi-code-delta: var\(--dsh-code-font-delta, calc\(var\(--dsh-code-font-size, 11px\) - 11px\)\)/
  )
  assert.match(roles, /html\[data-ag-locale='zh'\],[^{]+:lang\(zh\)\s*\{\s*--ag-vi-leading: 10px;/)
  assert.match(roles, /--ag-vi-body-line: calc\(var\(--ag-vi-body-size\) \+ var\(--ag-vi-leading, 9px\)\)/)
  assert.match(roles, /--ag-vi-field-height: max\(32px, calc\(var\(--ag-vi-body-size\) \+ 18px\)\)/)
  assert.doesNotMatch(native + roles, /--dsh-(?:content|code|terminal)-font-(?:size|delta):/)
  assert.equal(themeTokens['--dsw-font-markdown-base'].light, 'var(--ag-vi-body-type)')
  assert.match(
    native,
    /\.ag-usage \.ag-line strong\s*\{\s*font: var\(--ag-vi-amount-type\);\s*font-variant-numeric: tabular-nums;/
  )
})

test('VI-00114 · role sizes, leading, weights and minimum seats scale together', () => {
  const values = new Map([...roles.matchAll(/--ag-vi-([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]] as const))
  for (const [role, size, line, weight] of [
    ['display', 30, 38, 650],
    ['page', 18, 26, 650],
    ['section', 16, 24, 600],
    ['question', 15, 22, 650],
    ['body', 14, 23, 400],
    ['control', 13, 20, 550],
    ['hint', 12, 18, 450],
    ['code', 13, 21, 450]
  ] as const) {
    const delta = role === 'code' ? 'var(--ag-vi-code-delta)' : 'var(--ag-vi-delta)'
    const small = role === 'hint' || role === 'control'
    const axis = 'calc(' + size + 'px + ' + delta + ')'
    assert.equal(values.get(role + '-size'), small ? 'max(12px, ' + axis + ')' : axis)
    assert.equal(values.get(role + '-weight'), String(weight))
    if (small)
      assert.equal(
        values.get(role + '-line'),
        'calc(var(--ag-vi-' + role + '-size) + ' + (line - size) + 'px)'
      )
    else if (role !== 'body') assert.equal(values.get(role + '-line'), 'calc(' + line + 'px + ' + delta + ')')
  }
  assert.equal(values.get('amount-size'), 'var(--ag-vi-page-size)')
  assert.equal(values.get('amount-line'), 'var(--ag-vi-page-line)')
  assert.equal(values.get('amount-weight'), '600')
  assert.equal(values.get('icon'), '16px')
  for (const [key, floor] of Object.entries({
    'compact-hit': 28,
    'common-hit': 32,
    'menu-row': 34,
    'choice-minimum': 40
  })) {
    assert.equal(values.get(key), 'max(' + floor + 'px, calc(' + floor + 'px + var(--ag-vi-delta)))')
  }
})

test('VI-00136–140 · separate keyboard focus, selected, pressed, busy and error states', () => {
  for (const role of ['focus-width', 'focus-offset']) assert.ok(roles.includes('--ag-vi-' + role + ': 2px;'))
  for (const sheet of [native, ui]) {
    assert.match(sheet, /:focus-visible\s*\{\s*outline: var\(--ag-vi-focus-width\) solid/)
    assert.match(sheet, /:active\s*\{\s*background: var\(--ag-vi-action-press\)/)
    assert.match(sheet, /:hover\s*\{\s*background: var\(--ag-vi-action-over\)/)
    assert.match(sheet, /color: var\(--ag-vi-disabled\)/)
    assert.match(sheet, /background: var\(--ag-vi-select-bg\)/)
  }
  assert.match(controls, /\[data-search-field\]:has\(> input:focus-visible\)/)
  assert.match(controls, /\[aria-invalid='true'\]\s*\{\s*border-color: var\(--ag-vi-fail\)/)
  assert.match(controls, /\[role='tab'\]\[aria-selected='true'\]\s*\{\s*border-bottom-color: currentColor;/)
  assert.match(
    roles,
    /@media \(prefers-reduced-motion: reduce\), \(forced-colors: active\)\s*\{\s*:root,\s*body\s*\{\s*--ag-vi-hover: 0ms;/
  )
  assert.doesNotMatch(native, /\[aria-disabled='true'\][^{]*\{[^}]*pointer-events:\s*none/)
})
