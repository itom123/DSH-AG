// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { approvalText } from '../src/native/review.mjs'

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

test("AG symbols cover all pinned optional bundles, connectors and configuration rows", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/presentation.test.ts:120 | Removed artwork/extension-artwork helpers or private sourcemap icon extraction. Needs public native artwork inventory; approval/glyph cases recovered separately.")
})

test("native sign inventory follows every pinned product icon and file class", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/presentation.test.ts:202 | Removed artwork/extension-artwork helpers or private sourcemap icon extraction. Needs public native artwork inventory; approval/glyph cases recovered separately.")
})
