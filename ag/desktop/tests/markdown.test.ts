import test from 'node:test'
import assert from 'node:assert/strict'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import MarkdownText from '../src/ui/MarkdownText.ts'

const render = (text: string) => renderToString(h(MarkdownText, { text }))

test('reading mode supports headings, lists, tables, inline and block code', async () => {
  const html = await render(
    '# 会议\n\n- 准备**图纸**\n- 发送 `邮件`\n\n| 项目 | 日期 |\n|---|---|\n| 设计 | 周三 |\n\n```md\n# text\n```'
  )
  for (const tag of ['h3', 'ul', 'li', 'strong', 'table', 'thead', 'td', 'code', 'pre'])
    assert.ok(html.includes('<' + tag + '>'), tag)
  assert.ok(html.includes('# text'))
})

test('untrusted HTML, links, files and images remain inert text', async () => {
  const html = await render(
    '<img src="example.png" onerror="x">\n\n[打开](file:///example.md) ![图片](https://example.test/photo)\n\n<script>bad()</script>\n\n<div class="fake">错误</div>'
  )
  assert.doesNotMatch(html, /<(?:a|img|script|iframe|object|button|style|svg)(?:[ />])/i)
  assert.ok(
    html.includes('&lt;img') && html.includes('&lt;script') && html.includes('https://example.test/photo')
  )
  assert.ok(!html.includes('class="fake"'))
})
test('oversized documents stay readable as source without Markdown expansion', async () => {
  const html = await render('# Title\n' + '字'.repeat(65536))
  assert.ok(html.includes('<pre># Title') && !html.includes('<h3>'))
})
