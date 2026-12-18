import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import vm from 'node:vm'

const load = (specifier: string) => import(specifier)
const { webChoice, webCopy, webLabel, webSettings } = await load('../scripts/ui-copy.mjs')
const { NO_SEARCH, WITHDRAWN } = await load('../runtime/ag-ui/managed.mjs')
const { defaultPolicy } = await load('../scripts/parity/policy.mjs')
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const stock = readFileSync(
  new URL('../node_modules/@deepseek-ai/dsh-client-ui-settings-web-search/lib/client.js', import.meta.url),
  'utf8'
)
const t = (key: string, values?: { id: string }) => (values ? key + ':' + values.id : key)
type Option = { id: string; missing: boolean }
const section = (selected: string, options: Option[], kind = 'plugin', auto = true) => ({
  selected,
  options,
  kind,
  auto
})

test('the staged Web search and fetch page matches its reviewed pins', () => {
  const pin = defaultPolicy('win32-x64').mods.find(
    (m: { id: string }) => m.id === 'client:dsh-client-ui-settings-web-search'
  )
  assert.equal(sha(stock), pin.stockSha)
  const staged = webSettings(stock)
  assert.equal(sha(staged), pin.agSha)
  for (const marker of pin.has) assert.ok(staged.includes(marker), marker)
  for (const marker of pin.gone) assert.ok(!staged.includes(marker), marker)
  assert.doesNotThrow(() => new vm.Script(staged))
})

test('the copy recommends no DeepSeek service and says how to change a choice', () => {
  for (const [language, copy] of Object.entries(webCopy) as [string, Record<string, string>][]) {
    assert.deepEqual(Object.keys(copy), Object.keys(webCopy.en), language)
    for (const key of ['agAuto', 'agAutoHint', 'agMissing', 'agMissingHint'])
      assert.doesNotMatch(copy[key], /DeepSeek/i, language + ' ' + key)
    for (const key of ['agAutoHint', 'agSearchWithdrawn', 'agMissingHint']) assert.match(copy[key], /\/mcp/)
    assert.match(copy.agAutoHint, /web_fetch/)
    for (const key of ['agWithdrawn', 'agMissing']) assert.match(copy[key], /^\{id\}/)
  }
})

test('Automatic, own entries, other plugins and direct fetch keep their meaning', () => {
  assert.deepEqual(webChoice(t, section('', [], 'none'), 'search', undefined), { description: 'agAutoHint' })
  // Fetch is composed as direct fetch, so its menu offers no Automatic entry.
  assert.deepEqual(webChoice(t, section('', [], 'none', false), 'fetch', undefined), {
    description: undefined
  })
  for (const id of [NO_SEARCH, 'ag-mcp:mcp__fixture__fixture_web_search'])
    assert.deepEqual(webChoice(t, section(id, [{ id, missing: false }]), 'search', 'own'), {
      description: 'own'
    })
  assert.deepEqual(webChoice(t, section('lab', [{ id: 'lab', missing: false }]), 'search', 'lab'), {
    description: 'lab',
    hint: 'pluginProviderHint'
  })
  assert.deepEqual(
    webChoice(t, section('http', [{ id: 'http', missing: false }], 'local', false), 'fetch', 'direct'),
    { description: 'direct' }
  )
  for (const id of [NO_SEARCH, 'lab', 'http'])
    assert.equal(webLabel(t, { id, missing: false }, 'Name'), 'Name')
})

test('a removed or withdrawn saved choice is named, never replaced', () => {
  assert.equal(webLabel(t, { id: 'gone', missing: true }, 'gone'), 'agMissing:gone')
  assert.deepEqual(
    webChoice(t, section('gone', [{ id: 'gone', missing: true }], 'none'), 'search', undefined),
    {
      description: 'agMissingHint'
    }
  )
  // The staged client names exactly the ids managed.mjs withdraws.
  const literal = "['" + Object.keys(WITHDRAWN).join("', '") + "']"
  assert.ok(String(webLabel).includes(literal) && String(webChoice).includes(literal))
  for (const [id, { kind, name }] of Object.entries(WITHDRAWN) as [string, { kind: string; name: string }][])
    for (const missing of [true, false]) {
      assert.equal(webLabel(t, { id, missing }, name), 'agWithdrawn:' + name)
      assert.deepEqual(webChoice(t, section(id, [{ id, missing }], 'none'), kind, 'stock'), {
        description: kind === 'search' ? 'agSearchWithdrawn' : 'agFetchWithdrawn'
      })
    }
})
