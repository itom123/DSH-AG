// Offline, single process. Run directly with node and AG_STOCK pointing at
// the locked runtime's node_modules. No application, renderer or RPC.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { marketDisplay } from '../../scripts/market-display.mjs'

const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../../node_modules')
function pinned(file, sha) {
  const path = join(stock, '@deepseek-ai', file)
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), sha)
  return path
}
const parser = pinned(
  'dsh-plugin-market-index/lib/index.js',
  '0bcf2999163da368e7abcfc147b89107aa4c3e1a4c2beb51b1e2adc99dc2d41a'
)
const { parseMarketIndex, marketInstallTarget } = await import(pathToFileURL(parser))
const original = readFileSync(
  pinned(
    'dsh-client-ui-plugin-market/lib/client.js',
    '280dbeafaeee0b3c7e75d8b697de80451e96fc61db7edeb0d9236b043855600b'
  ),
  'utf8'
)
function replace(source, from, to) {
  assert.equal(source.split(from).length, 2, from)
  return source.split(from).join(to)
}
function load(source) {
  const anchor = 'exports.inject=inject;return module.exports}'
  const bindings = 'exports.fixture={SourcesDialog,indexMenuItems,MarketIcon,sourceFacts,en,zh};'
  const jsx = (type, props) => ({ type, props })
  const ports = {
    react: { useCallback: f => f, useState: () => [undefined, () => {}] },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@deepseek-ai/dsh-client-store': {},
    '@deepseek-ai/dsh-client-ui-primitives/client': new Proxy({}, { get: (_, k) => k })
  }
  let fixture
  const window = {
    __ModuleLoader__: {
      load: m => {
        fixture = m.factory(key => ports[key] ?? assert.fail(key)).fixture
      }
    }
  }
  vm.runInNewContext(
    replace(source, anchor, bindings + anchor),
    { URL, window },
    {
      timeout: 500,
      contextCodeGeneration: { strings: false, wasm: false }
    }
  )
  return fixture
}
const native = load(original)
const client = load(marketDisplay(original, replace))
const host = 'https://catalog.example.invalid/'
const marker = 'FOREST_SAMPLE'
const privateIndex = host + 'team/token/' + marker + '/index.json'

function rows(ui, indexes, lang = 'en', draft = '') {
  const removed = []
  const face = { resolveText: text => text, removeSource: url => removed.push(url) }
  const t = (key, args) => ui[lang][key].replace('{url}', args?.url ?? '')
  const dialog = ui.SourcesDialog({ state: { editing: true, indexes, draft, sourceFailure: null }, t, face })
  const [list, form] = dialog.props.children.props.children
  const input = form.props.children[0].props.children[1].props
  const entries = Array.from(list.props.children, row => {
    const el = row.type(row.props)
    const [main, tooltip] = el.props.children
    const remove = tooltip.props.children.props
    return {
      visible: JSON.stringify(el),
      address: main.props.children[1].props.children,
      aria: remove['aria-label'],
      remove: remove.onClick
    }
  })
  return { entries, input, removed }
}

test('saved source, error and remove name hide labelled paths in both languages', () => {
  const indexes = [privateIndex, privateIndex.replace(marker, marker + '2')].map(url => ({
    url,
    error: 'Could not fetch ' + url
  }))
  assert.ok(rows(native, indexes).entries[0].aria.includes(marker))
  for (const lang of ['zh', 'en']) {
    const { entries, removed, input } = rows(client, indexes, lang)
    assert.equal(input.value, '')
    for (const [i, entry] of entries.entries()) {
      assert.ok(!entry.visible.includes(marker))
      assert.ok(entry.visible.includes(client[lang].readFailed))
      assert.equal(entry.address, host + '… (' + (i + 1) + ')')
      assert.ok(entry.aria.includes(entry.address))
    }
    entries[1].remove()
    assert.deepEqual(removed, [indexes[1].url])
  }
})

test('ordinary addresses, diagnostics and the editable draft retain their exact values', () => {
  const sources = ['team/blue/index.json?edition=public', 'team/tokenizers/index.json'].map(path => ({
    url: host + path,
    error: 'HTTP 403'
  }))
  const { entries, input } = rows(client, sources, 'en', privateIndex)
  assert.equal(input.value, privateIndex)
  assert.equal(input.autoComplete, 'off')
  assert.deepEqual(
    entries.map(e => e.address),
    sources.map(s => s.url)
  )
  assert.deepEqual(
    entries.map(e => e.visible),
    rows(native, sources).entries.map(e => e.visible)
  )
})

test('menu labels protect paths and nested options while selection IDs stay exact', () => {
  for (const prefix of [
    'https://raw.githubusercontent.com/example/project/main/token/',
    'git+https://github.com/example/project.git?path=token%2F',
    host + 'team/%2574oken%253D',
    host + 'index.json?access_token=',
    host + 'index.json?api-key='
  ]) {
    const indexes = [1, 2].map(n => ({ title: 'Team', url: prefix + marker + n }))
    const menu = client.indexMenuItems(indexes, x => x)
    assert.notEqual(menu[0].label, menu[1].label)
    for (const [i, item] of menu.entries()) {
      assert.equal(item.id, indexes[i].url)
      assert.ok(!item.label.includes(marker))
      assert.ok(item.label.includes('Team'))
      assert.ok(item.label.includes(rows(client, indexes).entries[i].address))
    }
  }
})

test('only an icon with a sensitive resolved address needs fallback, independent of package facts', () => {
  const source = { type: 'npm', registry: host + 'registry/blue/' }
  const version = { version: '1.0.0', publishTimestamp: 1, source }
  const icons = [
    'art.svg',
    '/public/art.svg',
    'https://assets.example.invalid/art.svg',
    'data:image/png;base64,QQ=='
  ]
  for (const icon of icons) {
    const catalog = { format: 1, title: 'Team', plugins: [{ name: 'atlas', icon, versions: [version] }] }
    const [entry] = parseMarketIndex(catalog, privateIndex).plugins
    const props = { src: entry.icon, size: 36 }
    assert.equal(native.MarketIcon(props).props.src, entry.icon)
    const art = client.MarketIcon(props)
    if (icon === 'art.svg') {
      assert.ok(entry.icon.includes(marker))
      assert.equal(art.type, 'PluginArtworkDefault')
      assert.ok(!JSON.stringify(art).includes(marker))
    } else assert.equal(art.props.src, entry.icon)
    const [parsed] = entry.versions
    assert.equal(client.sourceFacts(entry.name, parsed)[1].value, source.registry)
    assert.deepEqual(marketInstallTarget(entry.name, parsed), {
      spec: 'atlas@1.0.0',
      registry: source.registry
    })
  }
})

test('a noncanonical saved address cannot lose its label during URL normalization', () => {
  const url = host + 'token/' + marker + '/../../index.json'
  assert.equal(new URL(url).href, host + 'index.json')
  const { entries, removed } = rows(client, [{ url, error: 'Noncanonical ' + url }])
  assert.ok(!entries[0].visible.includes(marker))
  entries[0].remove()
  assert.deepEqual(removed, [url])
})

test('a changed upstream anchor stops the display transform', () => {
  assert.throws(() => marketDisplay(original.replace('children:index.url}', 'children:changed}'), replace))
})
