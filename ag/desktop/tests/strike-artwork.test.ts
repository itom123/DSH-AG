import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import catalogue from '../assets/strike-icons.json' with { type: 'json' }
import { strikeIcon } from '../assets/strike.ts'
import * as icons from '../src/ui/glyphs.ts'
import { AG_MARK_A, AG_MARK_G } from '../../frontend/src/components/brand/agMark.ts'

const { iconSheet } = await import(new URL('../scripts/artwork.mjs', import.meta.url).href)
const sheet: string = iconSheet()

function mask(selector: string) {
  const marker = '{--ag-glyph:url("data:image/svg+xml,'
  const matches = sheet.split('\n').filter(row => row.includes(marker) && row.includes(selector))
  assert.equal(matches.length, 1, selector)
  return decodeURIComponent(matches[0].split(marker)[1].split('"')[0])
}

function verify(selector: string, name: string) {
  const { d, f } = strikeIcon(name)
  const svg = mask(selector)
  assert.equal(
    svg,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">' +
      (d
        ? `<path d="${d}" fill="none" stroke="black" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" stroke-miterlimit="2.5"/>`
        : '') +
      (f ? `<path d="${f}" fill-rule="nonzero"/>` : '') +
      '</svg>',
    selector
  )
}

test('Strike A.1 uses the 70 supplied symbols and rejects publisher and unknown names', async () => {
  const bytes = await readFile(new URL('../assets/strike-icons.json', import.meta.url))
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '4921683c8aac7258e74b3189736df7a2d638d1aaa6653508814a91774ddbc591'
  )
  assert.equal(catalogue.length, 70)
  for (const [index, icon] of catalogue.entries()) {
    assert.equal(icon.id, 'VI-00' + (501 + index))
    assert.equal(strikeIcon(icon.name), icon)
  }
  for (const name of ['linear', 'Anthropic', 'constructor', '']) assert.throws(() => strikeIcon(name))
})

test('native controls share both layers, retain their host state and leave external artwork alone', () => {
  for (const [id, name] of Object.entries({
    'new-chat-outline': 'compose',
    'panel-left-outline': 'panes',
    'paperclip-outline': 'attach',
    'think-outline': 'reason',
    'search-outline': 'search',
    'stop-fill': 'stop',
    'check-outline': 'check',
    'warning-triangle-outline': 'warning',
    'microphone-outline': 'voice'
  })) {
    for (const weight of ['regular', 'medium']) verify(`[data-icon="dsw-icon-${id}-${weight}"]`, name)
  }
  for (const [id, name] of Object.entries({
    art: 'image',
    group: 'models',
    graph: 'graph',
    memory: 'memory',
    settings: 'options',
    fork: 'split',
    external: 'link',
    stop: 'stop'
  })) {
    verify(`[data-ag-icon="${id}"][aria-hidden="true"]`, name)
  }
  verify('[data-sidebar-right-guide-entry="files"]', 'folder')
  verify('[data-sidebar-right-guide-entry="terminal"]', 'terminal')
  verify('[data-sidebar-right-guide-entry="browser"]', 'browser')
  verify('[aria-label="发送消息"]', 'send')
  verify('[aria-label="Send message"]', 'send')
  assert.notEqual(mask('[data-slot="conversation.input.model"]'), mask('[data-ag-icon="group"]'))
  assert.match(mask('[data-icon="dsw-icon-pin-fill-medium"]'), /viewBox="0 0 24 24"/)
  assert.match(sheet, /@supports \(mask: none\)/)
  assert.ok(sheet.includes('background-color:currentColor!important'))
  assert.ok(sheet.includes('forced-color-adjust:preserve-parent-color'))
  assert.ok(sheet.includes('color:GrayText!important'))
  assert.ok(sheet.includes(' > :not(title,desc){visibility:hidden}'))
  assert.doesNotMatch(sheet, /data-ag-icon="(?:link|linear|wecom|unpin)"|data-ag-approval/)
  assert.doesNotMatch(sheet, /data-menu-group-heading/)
  assert.doesNotMatch(sheet, /\[data-plugin-row\] > div:first-child|\[role="treeitem"\]/)
})

test('Vue maps graph commands and errors to their VI ids and retains explicit glyph sizes', async () => {
  const commands = [
    icons.Undo2,
    icons.Redo2,
    icons.Scan,
    icons.Map,
    icons.Grid2X2,
    icons.Spline,
    icons.Route,
    icons.Region,
    icons.Follow,
    icons.CopyPlus
  ]
  for (const [index, icon] of commands.entries()) {
    const svg = await renderToString(h(icon, { size: 16 }))
    assert.ok(svg.includes(`data-ag-vi="VI-00${561 + index}"`))
  }
  for (const [icon, name] of [
    [icons.Maximize, 'fit'],
    [icons.PanelRight, 'inspector'],
    [icons.Warning, 'warning'],
    [icons.ErrorOctagon, 'error'],
    [icons.Paperclip, 'attach'],
    [icons.Search, 'search'],
    [icons.Square, 'stop']
  ] as const) {
    for (const size of [12, 16, 24]) {
      const svg = await renderToString(h(icon, { size, class: 'state' }))
      assert.ok(svg.includes(`width="${size}" height="${size}"`))
      assert.ok(svg.includes('class="state"'))
      assert.ok(svg.includes('focusable="false"'))
      assert.ok(svg.includes(`data-ag-vi="${strikeIcon(name).id}"`))
    }
  }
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
