import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'

const { approvalText } = await import(new URL('../src/native/review.mjs', import.meta.url).href)
const { files, plugins, symbols, iconSheet } = await import(
  new URL('../scripts/artwork.mjs', import.meta.url).href
)

test('only single-path file reads have a simplified approval title', () => {
  const simple = JSON.stringify({ file_path: 'folder with spaces/notes.md' }, null, 2)
  const step = '子任务 · 核对 · GPT'
  assert.deepEqual(approvalText('read', step + '\nread\n' + simple), {
    step,
    title: '读取文件',
    description: 'folder with spaces/notes.md'
  })
  for (const raw of [
    '{"file_path":"a","file_path":"b"}',
    '{"file_path":"a","offset":1}',
    '{"file_path":" a"}',
    '{"file_path":"a\\nb"}',
    '{"file_path":null}',
    JSON.stringify({ file_path: 'abc\u202edef' }),
    '{}',
    '{bad-json'
  ])
    assert.equal(approvalText('read', 'read\n' + raw).description, raw)
  for (const tool of ['edit', 'write', 'exec_command', 'custom']) {
    const raw = '{"data":"<a>","switch":"--dry-run"}\nother text'
    assert.equal(approvalText(tool, tool + '\n' + raw).description, raw)
    assert.equal(approvalText(tool, simple).description, simple)
  }
})

test('write, empty write, and shell previews keep the complete original command available', () => {
  const body = 'Line one\r\n\t<untouched text>\r\n'
  const raw = JSON.stringify({ content: body, file_path: 'drafts/结果 1.md' }, null, 2)
  const step = '子任务 · 最终稿 · Claude'
  assert.deepEqual(approvalText('write', step + '\nwrite\n' + raw), {
    title: '写入文件 · drafts/结果 1.md',
    step,
    description: body,
    raw,
    badge: '2 行'
  })
  const empty = JSON.stringify({ file_path: 'docs/example', content: '' })
  assert.deepEqual(approvalText('write', empty), {
    title: '写入文件 · docs/example',
    step: '',
    description: '将写入空文件',
    badge: '0 行',
    raw: empty
  })
  for (const tool of ['bash', 'shell', 'powershell', 'exec_command']) {
    const field = tool === 'exec_command' ? 'cmd' : 'command'
    const command = 'echo hello\necho "<two lines>"'
    const payload = JSON.stringify({ [field]: command })
    assert.deepEqual(approvalText(tool, tool + '\n' + payload), {
      title: '运行命令 · ' + tool,
      step: '',
      description: command,
      raw: payload
    })
  }
})

test('review delegated work with the target, description, exact prompt and original request', () => {
  const args = { description: '复核清单', name: 'audit', prompt: 'Compare the rows.\nDo not edit.' }
  const title = '子任务 · 最后一步 · claude\nsubagent → gpt\n'
  const raw = JSON.stringify(args, null, 2)
  assert.deepEqual(approvalText('subagent', title + raw), {
    title: '委派子智能体 · 复核清单',
    step: '子任务 · 最后一步 · claude',
    description: '模型  gpt\n名称  audit\n\nCompare the rows.\nDo not edit.',
    raw
  })
  const explicit = {
    ...args,
    agent_preset: 'review',
    provider: 'ag-27',
    model: 'gpt',
    reasoning_effort: 'high'
  }
  const another = approvalText('subagent', 'subagent\n' + JSON.stringify(explicit))
  for (const value of Object.values(explicit))
    assert.ok((another.title + another.description).includes(value))
  for (const extra of [
    { unknown: 'option' },
    { prompt: 'a\u202eb' },
    { description: '评估\n下一项' },
    { model: 'not-gpt' },
    { provider: '' }
  ]) {
    const original = JSON.stringify({ ...args, ...extra })
    assert.equal(approvalText('subagent', title + original).description, original)
  }
})

test('do not discard ambiguous or extra arguments from an approval', () => {
  const cases = [
    ['write', '{"file_path":"a","content":"one","content":"two"}'],
    ['write', JSON.stringify({ file_path: 'a', content: 'one', append: true })],
    ['write', JSON.stringify({ file_path: 'a', content: 'one\rhidden' })],
    ['write', JSON.stringify({ file_path: 'a\tb', content: 'two' })],
    ['write', JSON.stringify({ file_path: 'a', content: 'a\u2067b' })],
    ['write', JSON.stringify({ file_path: 'a', content: 0 })],
    ['bash', JSON.stringify({ command: 'echo hi', timeout: 30 })],
    ['exec_command', JSON.stringify({ cmd: 'echo one', cwd: 'other-project' })],
    ['shell', JSON.stringify({ command: 'echo x\u001by' })],
    ['another_tool', JSON.stringify({ command: 'echo hello' })]
  ]
  for (const [tool, description] of cases) {
    const preview = approvalText(tool, description)
    assert.equal(preview.description, description)
    assert.equal(preview.raw, undefined)
  }
})

test('AG symbols cover all pinned optional bundles, connectors and configuration rows', async () => {
  const { OPTIONAL_BUNDLES, ON_DEMAND_BUNDLES, HIDDEN_BUNDLES, CONNECTOR_BUNDLES } =
    await import('@deepseek-ai/dsh-official-bundles')
  const { components, connectors, optional } = await import(
    new URL('../scripts/extension-artwork.mjs', import.meta.url).href
  )
  const ids = new Set<string>()
  const available = OPTIONAL_BUNDLES.filter(id => !HIDDEN_BUNDLES.has(id))
  const expected = [...available, ...ON_DEMAND_BUNDLES, ...CONNECTOR_BUNDLES]
  const sheet = iconSheet()
  for (const pkg of expected) {
    const key = pkg.replace('@deepseek-ai/dsh-', '')
    assert.ok(
      { ...plugins, ...connectors, ...optional }[key] &&
        sheet.includes('[data-plugin-package="' + pkg + '"]'),
      pkg
    )
  }
  for (const pkg of available) {
    const yaml = await readFile(
      new URL('../node_modules/' + pkg + '/cordis.patch.yml', import.meta.url),
      'utf8'
    )
    for (const m of yaml.matchAll(/- id: ([-a-z0-9]+)/g)) ids.add(m[1])
  }
  assert.deepEqual(new Set(Object.keys(components)), ids)
  assert.deepEqual(
    new Set(Object.keys(connectors)),
    new Set(CONNECTOR_BUNDLES.map(id => id.replace('@deepseek-ai/dsh-', '')))
  )
  const artwork = Object.values({ ...plugins, ...optional, ...connectors, ...components })
  assert.equal(new Set(artwork).size, artwork.length)
  for (const [id, art] of Object.entries(components)) {
    assert.match(String(art), /^M[0-9MLZHV .]+$/i)
    assert.ok(
      sheet.includes('[data-plugin-row="include:' + id + '"]') &&
        sheet.includes('[data-plugin-row-detail$="#' + id + '"]'),
      id
    )
  }
})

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

test('native sign inventory follows every pinned product icon and file class', async () => {
  const { sources, sourcesContent } = JSON.parse(
    await readFile(
      new URL('../node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js.map', import.meta.url),
      'utf8'
    )
  )
  const find = (file: string): string => sourcesContent[sources.findIndex((s: string) => s.endsWith(file))]
  const icons = Array.from(find('icons/index.tsx').matchAll(/productIcon\(\s*['"]([^'"]+)['"]/g), m => m[1])
  assert.deepEqual(new Set(Object.keys(symbols)), new Set(icons))
  const types = find('FileTypeIcon.tsx').split('export type FileType =')[1].split('/**')[0]
  assert.deepEqual(
    new Set(Object.keys(files)),
    new Set(Array.from(types.matchAll(/\| '([^']+)'/g), m => m[1]))
  )
  assert.equal(new Set(Object.values(plugins)).size, 20)
  const sheet = iconSheet()
  for (const key of new Set(icons))
    for (const weight of ['regular', 'medium']) {
      assert.ok(sheet.includes('dsw-icon-' + key + '-' + weight), key)
    }
  assert.ok(!sheet.includes('url("https:'))
  for (const entry of [...Object.values(symbols), ...Object.values(files), ...Object.values(plugins)]) {
    const paths = Array.isArray(entry) ? entry : [entry]
    assert.ok(paths.some(Boolean))
    for (const path of paths.filter(Boolean)) assert.match(path, /^M[0-9MLZHV .]+$/i)
  }
})
