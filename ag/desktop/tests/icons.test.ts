import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import suite from '../assets/icons.json' with { type: 'json' }
import { icon, iconGrid, iconNames } from '../assets/icons.ts'
import { agIcons, dshIcons, fileIcons, pathIcons, secretIcons } from '../assets/icon-map.ts'
import * as glyphs from '../src/ui/glyphs.ts'
import { AG_MARK_A, AG_MARK_G } from '../../frontend/src/components/brand/agMark.ts'

const { iconSheet, iconTargets } = await import(new URL('../scripts/artwork.mjs', import.meta.url).href)
const sheet: string = iconSheet()
const root = new URL('../', import.meta.url)
const dsh = new URL('../../../packages/client/', import.meta.url)
const files = (base: URL, folder: string, kind: RegExp) =>
  readdirSync(new URL(folder, base), { recursive: true, encoding: 'utf8' })
    .map(name => folder + name.replaceAll('\\', '/'))
    .filter(name => kind.test(name))

test('every icon is path data on the one grid, and unknown names are refused', () => {
  assert.ok(iconNames.length >= 190)
  for (const name of iconNames) {
    const { d, f, stroke } = icon(name)
    assert.ok(stroke >= 1 && stroke <= 2, name)
    const numbers = [d, f].flatMap(path => path?.match(/[0-9.]+/g)?.map(Number) ?? [])
    assert.ok(
      numbers.every(n => n >= 0 && n <= iconGrid),
      name
    )
  }
  const drawings = Object.values(suite.icons).map(art => JSON.stringify([art]).replace(/"id":"[^"]+",?/, ''))
  assert.equal(new Set(drawings).size, drawings.length, 'the same drawing under two names')
  for (const name of ['Anthropic', 'constructor', '']) assert.throws(() => icon(name))
})

test('each DSH icon AG replaces resolves to one drawing, and keeps its state, name and hit area', () => {
  const targets: [string, string][] = iconTargets()
  assert.equal(new Set(targets.map(([selector]) => selector)).size, targets.length)
  for (const [selector, name] of targets) {
    assert.ok(icon(name), selector)
    assert.ok(sheet.includes(selector), selector)
  }
  const grids = new Set(decodeURIComponent(sheet).match(/viewBox="[^"]+"(?= ?>)/g))
  assert.ok(grids.has(`viewBox="0 0 ${iconGrid} ${iconGrid}"`))
  for (const rule of [
    '@supports (mask: none)',
    'background-color:currentColor!important',
    'forced-color-adjust:preserve-parent-color',
    'color:GrayText!important',
    ' > :not(title,desc){visibility:hidden}'
  ])
    assert.ok(sheet.includes(rule), rule)
  // Plugins and providers show their publisher's own artwork.
  assert.doesNotMatch(sheet, /data-plugin-(?:row|package|detail|item)|data-connector/)
  for (const name of Object.values(agIcons)) assert.ok(icon(name))
})

test('a Vue icon draws the suite at the requested size and keeps its own line weight', async () => {
  for (const [name, glyph] of Object.entries(glyphs)) {
    for (const size of [12, 16, 24]) {
      const svg = await renderToString(h(glyph, { size, class: 'state' }))
      assert.ok(svg.includes(`width="${size}" height="${size}" viewBox="0 0 ${iconGrid} ${iconGrid}"`), name)
      assert.match(svg, /class="state"/)
      assert.match(svg, /focusable="false"/)
      const art = icon(/data-ag-glyph="([^"]+)"/.exec(svg)![1])
      if (art.d) assert.ok(svg.includes(`d="${art.d}"`) && svg.includes(`stroke-width="${art.stroke}"`), name)
      if (art.f) assert.ok(svg.includes(`d="${art.f}" fill="currentColor"`), name)
    }
  }
})

// An icon drawn by hand in a component would survive the next suite. What may
// draw its own SVG, and why:
const drawers: Record<string, string> = {
  'src/ui/glyphs.ts': 'renders the suite',
  'src/native/icon.jsx': 'renders the suite',
  'src/main/decision-preload.ts': 'renders the suite',
  'src/ui/ApprovalIcon.vue': 'renders the suite',
  'src/ui/App.vue': 'AG mark',
  'src/ui/managed/ManagedShell.vue': 'AG mark',
  'src/ui/CommandCanvas.vue': 'AG mark',
  'src/ui/RunNetwork.vue': 'AG mark and the running marker',
  'src/ui/StrikeLoader.vue': 'loader',
  'src/ui/RunLog.vue': 'running marker',
  'src/ui/NetworkStage.vue': 'canvas and the running marker',
  'src/ui/NetworkOverview.vue': 'canvas',
  'src/ui/Sheets.vue': 'illustration',
  'src/ui/VisualBlock.ts': 'chart'
}
test('no component draws an icon of its own', () => {
  const found = [
    ...files(root, 'src/', /\.(?:vue|jsx|mjs|ts)$/),
    ...files(root, 'runtime/', /\.mjs$/)
  ].filter(name => /<svg[\s>]|(?:\bh\(|NS\(ns, |^ *)'svg',?/m.test(readFileSync(new URL(name, root), 'utf8')))
  const charts = /^src\/native\/(?:chart|diagram)[\w-]*\.mjs$/
  assert.deepEqual(
    found.filter(name => !charts.test(name) && !Object.hasOwn(drawers, name)),
    [],
    'draw it in assets/icons.json and use its name'
  )
  for (const name of files(root, 'src/native/', /\.jsx$/)) {
    // A star inside an <option> has to be text.
    const text = readFileSync(new URL(name, root), 'utf8').replaceAll("? '★ ' : ''", '')
    assert.doesNotMatch(text, /[★☆✓✕✗▾▸▴⚙⋯]/, name)
  }
})

// DSH files with a drawing that stays DSH's, and why.
const kept: Record<string, string> = {
  'ui-agent-preset/src/client/ComposerPresetNotice.tsx': 'tail of a bubble',
  'ui-attachment/src/DropOverlay.tsx': 'illustration',
  'ui-chat/src/client/chat/RunningWhaleTail.tsx': 'DSH mark',
  'ui-conversation/src/client/skeleton/ContextMeter.tsx': 'gauge',
  'ui-conversation/src/client/skeleton/EmptyHero.tsx': 'DSH mark',
  'ui-dockkit/src/client/components/TabPanel.tsx': 'split is matched by place; drop zones are a diagram',
  'ui-primitives/src/client/BrandWordmark.tsx': 'DSH mark',
  'ui-primitives/src/client/CodeFileIcon.tsx': 'matched by place',
  'ui-primitives/src/client/code-file-icon-artwork.ts': 'drawings of the file above',
  'ui-primitives/src/client/icons/index.tsx': 'matched by name',
  'ui-primitives/src/client/FileTypeIcon.tsx': 'matched by class',
  'ui-primitives/src/client/FishLogo.tsx': 'DSH mark',
  'ui-primitives/src/client/guide-artwork.tsx': 'matched by place',
  'ui-primitives/src/client/plugin-artwork.tsx': 'plugin artwork',
  'ui-primitives/src/client/SiteGlyph.tsx': 'logos of other sites',
  'ui-schedule/src/client/RecommendationArtwork.tsx': 'illustration',
  'ui-schedule/src/client/ScheduleEmptyIllustration.tsx': 'illustration',
  'ui-session-panel/src/client/ActivityStatusIcon.tsx': 'status dot',
  'ui-sidebar-right/src/client/shell/SidebarRight.tsx': 'matched by place',
  'ui-sidebar-right/src/client/tabs/guide/GuideMoreIcon.tsx': 'matched by place',
  'ui-sidebar-terminal/src/client/terminal.tsx': 'illustration',
  'ui-theme/src/client/icon-sprite.ts': 'holds the named icons',
  'ui-theme/src/client/index.ts': 'checks a theme'
}
test('a DSH upgrade that adds, renames or redraws an icon fails here', () => {
  const artwork = readFileSync(new URL('ui-primitives/src/client/icons/artwork.ts', dsh), 'utf8')
  const ids = [...artwork.matchAll(/^ {2}'?([a-z][a-z0-9-]*)'?: \{ size:/gm)].map(match => match[1])
  assert.ok(ids.length > 100)
  assert.deepEqual(
    ids.filter(id => !Object.hasOwn(dshIcons, id)),
    [],
    'match these DSH icons in assets/icon-map.ts'
  )
  assert.deepEqual(
    Object.keys(dshIcons).filter(id => !ids.includes(id)),
    [],
    'DSH no longer has these icons'
  )
  const types = readFileSync(new URL('ui-primitives/src/client/FileTypeIcon.tsx', dsh), 'utf8')
    .split('export type FileType =')[1]
    .split('/**')[0]
  assert.deepEqual(
    new Set(Object.keys(fileIcons)),
    new Set(Array.from(types.matchAll(/\| '([^']+)'/g), match => match[1]))
  )
  const sources = new Map(
    readdirSync(dsh)
      .filter(name => /^[a-z]/.test(name) && !name.includes('.'))
      .flatMap(name => {
        try {
          return files(dsh, name + '/src/', /\.tsx?$/)
        } catch (e) {
          // A folder without sources holds no drawings.
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
          throw e
        }
      })
      .map(name => [name, readFileSync(new URL(name, dsh), 'utf8')])
  )
  const paths = [...Object.keys(pathIcons), ...Object.keys(secretIcons)]
  const everything = [...sources.values()].join('\n')
  assert.deepEqual(
    paths.filter(path => !everything.includes(path)),
    [],
    'DSH redrew these; match the new drawing in assets/icon-map.ts'
  )
  assert.deepEqual(
    [...sources]
      .filter(([, text]) => /<svg[\s>]/.test(text))
      .map(([name]) => name)
      .filter(name => !Object.hasOwn(kept, name) && !name.includes('ui-brand-official/'))
      .filter(name => !paths.some(path => sources.get(name)!.includes(path)))
      .filter(name => !/data-role-icon/.test(sources.get(name)!)),
    [],
    'DSH drew something new; match it in assets/icon-map.ts or say here why it stays'
  )
})

test('Studio remains the only artwork inside the fixed and reversible platform plates', async () => {
  const { iconSVG, iconSizes, brandImages } = await import(
    new URL('../scripts/brand-art.mjs', import.meta.url).href
  )
  assert.deepEqual(brandImages, ['ag.png', 'ag-dark.png'])
  for (const size of [...iconSizes, 512, 1024]) {
    for (const dark of [false, true]) {
      const svg: string = iconSVG(size, dark)
      const paths = Array.from(svg.matchAll(/<path d="([^"]+)"/g), match => match[1])
      assert.deepEqual(paths, [AG_MARK_A, AG_MARK_G])
      assert.doesNotMatch(svg, /data-ag-vi|<image|<text|<use|<script|<style/)
      if (size === 16) assert.ok(svg.includes('<rect x="1" y="1" width="14" height="14"'))
    }
  }
})
