import test from 'node:test'
import assert from 'node:assert/strict'
import { requestedDocument } from '../src/document.ts'
import { printable } from '../src/main/print.ts'

test('chat is the default, including Markdown formatting, references, examples, and refusals', () => {
  for (const input of [
    '你好',
    '讲得再短一点',
    '汇总这份 PDF 文件的内容',
    '不要把项目评审汇总成 PDF。',
    '只在对话里回复，不需要 PDF 文件。',
    '整理成一份 Markdown 纪要',
    '把上次的文件总结成三句话',
    '请给我介绍一下 PDF 和 Markdown 的区别',
    '给我一份 PDF 里的结论',
    '帮我直接回答，不用导出 PDF。',
    '别创建文件，直接聊。',
    '如何生成一个 PDF 文件？',
    '试着用 Markdown 排版，不需要附件。',
    '解释“生成 PDF 文件”这句话。',
    '总结 README.md',
    '只在聊天里回复。请生成一份 PDF 文件。',
    '只回答问题，别再生成任何文件',
    'Write a short answer in Markdown.',
    'Summarise the attached notes.md and invite.pdf',
    'Should I create a PDF reader?',
    'How do I export as PDF?',
    'Write code to generate a PDF.',
    'No file.',
    'Do not create a file.',
    'Never export to PDF.',
    'Reply without creating any files.',
    'Translate "create a PDF" into Chinese.',
    '> Please export a PDF\nSummarise the quote.',
    'Attachments should not repeat the reply unless I ask for PDF or MD files.',
    '聊天不要附带副本，unless a user asks for a PDF or md file.',
    'Please explain:\n\x60\x60\x60\nCreate a PDF file.\n\x60\x60\x60',
    'save as XLSX',
    'Make a PowerPoint file',
    'Please give me a summary of my PDF.'
  ])
    assert.equal(requestedDocument(input), undefined, input)
})

test('only direct requests enable a document proposal, and the target wins over a source filename', () => {
  for (const [kind, prompts] of Object.entries({
    md: [
      '导出为 Markdown',
      '生成一个 md 文件',
      '请把会议记录整理成一份 Markdown 文件，文件名为 meeting.md。',
      '把这个另存为 notes.md',
      '生成 report.md',
      '请创建会议纪要.md',
      'Write `notes.md`',
      'Please create "notes.md"',
      '请生成一份 Markdown 文件介绍如何使用这个服务',
      'Create a Markdown file named review.md.',
      'Please export as markdown.',
      'Save the answer as .md',
      'write notes.md',
      'I want an MD file'
    ],
    txt: ['导出为 TXT', '请生成一个纯文本文件', 'save as a .txt file', 'create a plain text file'],
    pdf: [
      '生成一份 PDF',
      '做成 PDF 文件',
      '请把项目评审汇总为一份 PDF 文件。',
      '把两份笔记合并成 PDF。',
      '导出为PDF',
      '输出 pdf',
      '给我一个PDF',
      '我想要一份 PDF',
      '请整理为 PDF',
      'Create a PDF explaining how it works',
      '把这段保存成文档.pdf',
      '请把 notes.md 转换成 PDF',
      'Please make a PDF of this answer.',
      'Convert notes.md to PDF',
      'Could you give me a downloadable PDF?',
      'Export the summary as a PDF',
      'Create report.pdf'
    ],
    file: ['创建一个文件', '生成一个可下载的附件', 'Create a file', 'Provide a downloadable file.']
  })) {
    for (const prompt of prompts) assert.equal(requestedDocument(prompt), kind, prompt)
  }
})

test('the PDF source keeps user text inert, including HTML, links and code', () => {
  const html = printable(
    '# 简报\n\n4. 会议 **时间**\n5. 邮件\n\n| 项目 | 日期 |\n|---|---|\n| 设计 | 周三 |\n\n</body><script>bad()</script>\n\n[open](file:///a.exe) ![fetch](https://example.test)\n\n<img onerror="x">'
  )
  assert.match(html, /default-src 'none'/)
  assert.match(html, /<h3>简报<\/h3>/)
  assert.match(html, /<ol start="4">/)
  assert.match(html, /<strong>时间<\/strong>/)
  assert.match(html, /<td>周三<\/td>/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<(?:a|img|script|iframe|object|form|svg|link|base)(?:[ />])/i)
})
