// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'

test('host and historical task glyphs keep square terminals, sizing and accessible button labels', async () => {
  const icons = await import('../src/ui/glyphs.ts')
  const { default: catalogue } = await import('../assets/strike-icons.json', { with: { type: 'json' } })
  const { h } = await import('vue')
  const { renderToString } = await import('vue/server-renderer')
  const distinct = new Set()
  for (const [name, icon] of Object.entries(icons)) {
    const svg = await renderToString(h(icon, { size: 16 }))
    assert.match(svg, /width="16" height="16" viewBox="0 0 24 24"/, name)
    assert.match(svg, /stroke-linejoin="miter" stroke-linecap="square"/, name)
    assert.match(svg, /aria-hidden="true"/, name)
    assert.doesNotMatch(svg, /<circle|<ellipse|\s(?:rx|style|href|xlink:href|on\w+)=|url\(/i, name)
    const body = svg.slice(svg.indexOf('>') + 1, -'</svg>'.length)
    const id = svg.match(/data-ag-vi="(VI-\d{5})"/)?.[1]
    if (id) {
      const art = catalogue.find(row => row.id === id)
      assert.ok(art, name)
      for (const path of [art.d, art.f].filter(Boolean)) assert.match(path, /^M[0-9MLHVZAQ .]+$/, name)
      assert.equal(
        body,
        `<g data-ag-vi="${id}" transform="scale(1.5)" stroke-width="1.5" stroke-miterlimit="2.5">` +
          (art.d ? `<path d="${art.d}" fill="none"></path>` : '') +
          (art.f ? `<path d="${art.f}" fill="currentColor" stroke="none"></path>` : '') +
          '</g>',
        name
      )
    } else {
      assert.match(body, /^<path d="M[0-9MLVH Z.]+"><\/path>$/, name)
    }
    if (name !== 'RefreshCw' && name !== 'Follow') {
      const drawing = svg.replace(/ data-ag-vi="VI-\d{5}"/, '')
      assert.ok(!distinct.has(drawing), name)
      distinct.add(drawing)
    }
  }
  assert.equal(icons.RefreshCw, icons.RotateCw)
  assert.equal(icons.Follow, icons.Crosshair)
  assert.ok(distinct.size >= 63)
})
