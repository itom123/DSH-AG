import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

test('MCP browser copy changes only the pinned title and four static return strings', async () => {
  const source = await readFile(new URL('../scripts/ui-copy.mjs', import.meta.url), 'utf8')
  const declaration = (name: string) => {
    const start = source.indexOf('function ' + name + '(')
    const end = source.indexOf('\n}', start)
    assert.ok(start > 0 && end > start)
    return source.slice(start, end + 2)
  }
  const mcpCallbackCopy = runInNewContext(
    declaration('replace') + '\n' + declaration('mcpCallbackCopy') + '\nmcpCallbackCopy',
    { assert }
  ) as (original: string) => string
  const original = await readFile(new URL(import.meta.resolve('@deepseek-ai/dsh-mcp-client')), 'utf8')
  const hash = (s: string) => createHash('sha256').update(s).digest('hex')
  assert.equal(hash(original), '2b75e7f32dd32674cc634eaadd62d51a2686c38eafc5cf9504089472cb39cd5b')
  const rendered = mcpCallbackCopy(original)
  const split = (s: string) => {
    const start = s.indexOf('const CALLBACK_PAGE =')
    const end = s.indexOf('/** Reuses registration', start)
    assert.ok(start > 0 && end > start)
    return { outside: s.slice(0, start) + s.slice(end), body: s.slice(start, end) }
  }
  const { outside, body } = split(rendered)
  assert.ok(outside === split(original).outside)
  const pages = runInNewContext(body + '\nCALLBACK_PAGES', Object.create(null))
  assert.deepEqual(Object.keys(pages), ['received', 'incomplete'])
  for (const page of [pages.received, pages.incomplete]) {
    assert.ok(page.includes('<title>AG_></title>') && page.includes('返回 AG_>'))
    assert.match(page, /return to AG_> to check the connection status/i)
    assert.doesNotMatch(page, /DSH|connected successfully|已连接|<script|href=|src=/i)
  }
  assert.match(pages.received, /已收到授权。/)
  assert.match(pages.incomplete, /授权未完成。/)
  assert.throws(() => mcpCallbackCopy(original.replace('<title>DSH</title>', '')))
  assert.throws(() => mcpCallbackCopy(original + '<title>DSH</title>'))
  assert.equal(hash(rendered), 'fd893a801fa12fb2db69a672aa0d8fc4cfdc0dbe5e0ba767bc222910b1cfbaa9')
})
