import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { scratch } from './fixture.ts'
import messages from '../src/en.json' with { type: 'json' }
import {
  dateLocale,
  graphSummary,
  joinNames,
  language,
  onLanguageChange,
  setLanguage,
  tr
} from '../src/i18n.ts'
import { chooseLanguage, initialiseLanguage, languageState } from '../src/main/language.ts'
import { resumeDraft } from '../src/native/drafts.ts'
import { effortName } from '../src/thinking.ts'

test('both shell and extension use the same literal strings in English, with no key fallthrough', async () => {
  const root = join(import.meta.dirname, '..')
  const literals = new Set<string>()
  for (const dir of ['src', 'runtime']) {
    for (const path of await readdir(join(root, dir), { recursive: true })) {
      if (!/\.(?:mjs|jsx|ts|vue)$/.test(path)) continue
      const source = await readFile(join(root, dir, path), 'utf8')
      for (const match of source.matchAll(/\btr\(\s*(['"])((?:\\.|(?!\1).)*?)\1/gu)) {
        if (!/\p{Script=Han}/u.test(match[2])) continue
        const text = match[2].replace(/\\n/g, '\n').replace(/\\(['"\\])/g, '$1')
        literals.add(text)
      }
    }
  }
  assert.ok(literals.size > 800)
  const missing = [...literals].filter(k => !Object.hasOwn(messages, k))
  assert.deepEqual(missing, [])
  setLanguage('en')
  try {
    const leaks = Object.entries(messages).filter(
      ([key, value]) => !value.trim() || tr(key) !== value || /\p{Script=Han}/u.test(value)
    )
    assert.deepEqual(leaks, [])
    assert.equal(tr('输入'), 'Enter')
    assert.equal(tr('输入端口'), 'Input port')
    assert.equal(tr('上次输入'), 'Last input')
    assert.equal(tr('次请求', 1), 'request')
    assert.equal(tr('次请求', 2), 'requests')
    assert.equal(tr('文件名 用户定义的字段'), '文件名 用户定义的字段')
    assert.equal(tr('__proto__'), '__proto__')
    assert.equal(dateLocale(), 'en-GB')
  } finally {
    setLanguage('zh')
  }
  for (const literal of literals) assert.equal(tr(literal), literal)
})

test('thinking off and the close action stay distinct when switching to English', () => {
  const previous = language()
  const labels = () => [effortName('off'), tr('关闭')]
  try {
    setLanguage('en')
    assert.deepEqual(labels(), ['Off', 'Close'])
    setLanguage('zh')
    assert.deepEqual(labels(), ['关闭', '关闭'])
    setLanguage('en')
    assert.deepEqual(labels(), ['Off', 'Close'])
  } finally {
    setLanguage(previous)
  }
})

test('graph summaries separate sentences by locale and agree with the quoted request count', () => {
  const previous = language()
  try {
    setLanguage('en')
    const start = 'Each step receives your input, attachments and enabled memory. '
    const single = start + 'Only the output step receives recent chat. Charged by usage, up to '
    assert.equal(graphSummary(1, false), single + '1 request.')
    assert.equal(graphSummary(2, false), single + '2 requests.')
    assert.equal(graphSummary(0, false), single + '0 requests.')
    assert.equal(
      graphSummary(8, true),
      start + 'Parallel outputs skip recent chat and merge locally. Charged by usage, up to 8 requests.'
    )
    setLanguage('zh')
    const zh = '各步骤接收本次输入、附件和已启用的记忆。'
    assert.equal(graphSummary(1, false), zh + '仅输出步骤接收近期对话。按实际用量结算，最多 1 次请求。')
    assert.equal(
      graphSummary(8, true),
      zh + '并列输出不传入近期对话，在本机合并。按实际用量结算，最多 8 次请求。'
    )
  } finally {
    setLanguage(previous)
  }
})

test('run lists localise headings and separators while preserving model IDs and step names', () => {
  const previous = language()
  const names = ['关闭', 'model/输入-2', 'A、B']
  const headings = (n: number) => [tr('子智能体模型 ·', n), tr('接收', n)]
  try {
    setLanguage('en')
    assert.deepEqual(headings(1), ['Subagent model ·', 'Input from'])
    assert.deepEqual(headings(3), ['Subagent models ·', 'Inputs from'])
    assert.equal(joinNames(['输入']), '输入')
    assert.equal(joinNames(names), '关闭, model/输入-2, A、B')
    setLanguage('zh')
    assert.deepEqual(headings(1), ['子智能体模型 ·', '接收'])
    assert.deepEqual(headings(3), ['子智能体模型 ·', '接收'])
    assert.equal(joinNames(names), '关闭、model/输入-2、A、B')
  } finally {
    setLanguage(previous)
  }
})

test('language preference takes precedence over OS locale on restart and unsupported inputs cannot change it', async t => {
  const folder = join(await scratch(t), 'locale-test')
  await mkdir(folder)
  const events: string[] = []
  const off = onLanguageChange(() => events.push(language()))
  try {
    setLanguage('zh')
    initialiseLanguage(folder, 'zh-Hant')
    assert.deepEqual(languageState(), { code: 'zh', explicit: false })
    initialiseLanguage(folder, 'de-DE')
    assert.deepEqual(languageState(), { code: 'en', explicit: false })
    assert.deepEqual(chooseLanguage('en'), { code: 'en', explicit: true })
    assert.equal(await readFile(join(folder, 'ag-language'), 'utf8'), 'en')
    initialiseLanguage(folder, 'zh-CN')
    assert.deepEqual(languageState(), { code: 'en', explicit: true })
    assert.throws(() => chooseLanguage('../../unknown'))
    assert.deepEqual(chooseLanguage('zh'), { code: 'zh', explicit: true })
    initialiseLanguage(folder, 'en-US')
    assert.equal(language(), 'zh')
    await writeFile(join(folder, 'ag-language'), '#unsupported')
    initialiseLanguage(folder, 'en-GB')
    assert.deepEqual(languageState(), { code: 'en', explicit: false })
    assert.deepEqual(events, ['en', 'zh', 'en'])
  } finally {
    off()
    setLanguage('zh')
  }
})

function draft() {
  let state: {
    draft: string
    draftRev: number
    phase: string
    attachmentIds: string[]
    occurrences: unknown[]
  } = { draft: '', draftRev: 0, phase: 'plain', attachmentIds: [], occurrences: [] }
  const listeners = new Set<() => void>()
  let resolve!: (value: string) => void
  const promise = new Promise<string>(accept => {
    resolve = accept
  })
  const pending = { promise, resolve }
  const writes: string[] = [],
    alerts: string[] = []
  const update = (part: Partial<typeof state>) => {
    state = { ...state, ...part, draftRev: state.draftRev + 1 }
    for (const listener of listeners) listener()
  }
  const stop = resumeDraft(
    {
      state: {
        getSnapshot: () => state,
        subscribe(fn) {
          listeners.add(fn)
          return () => {
            listeners.delete(fn)
          }
        }
      },
      setDraft: text => update({ draft: text })
    },
    () => pending.promise,
    async text => {
      writes.push(text)
    },
    () => alerts.push('error')
  )
  return { pending, update, stop, writes, alerts, current: () => state.draft }
}

test('draft restore cannot overwrite new text, an intentional clear or a disposed composer', async () => {
  for (const value of ['Typed before restore', '']) {
    const d = draft()
    d.update({ draft: value })
    d.pending.resolve('old')
    await d.pending.promise
    assert.equal(d.current(), value)
    assert.deepEqual(d.writes, [value])
    d.stop()
    d.update({ draft: 'unmounted' })
    assert.deepEqual(d.writes, [value])
  }
  const d = draft()
  d.stop()
  d.pending.resolve('detached')
  await d.pending.promise
  assert.equal(d.current(), '')
  assert.deepEqual(d.writes, [])
})
test('preserve the unsent text until DSH resolves submission and never serialize attachment or chip handles', async () => {
  const d = draft()
  d.pending.resolve('restore')
  await d.pending.promise
  assert.equal(d.current(), 'restore')
  d.update({ draft: '', phase: 'adjudicating' })
  d.update({ phase: 'submitting' })
  d.update({ phase: 'sending' })
  assert.deepEqual(d.writes, [])
  d.update({ phase: 'plain' })
  d.update({ draft: 'with files', attachmentIds: ['handle'] })
  d.update({ draft: 'with chips', attachmentIds: [], occurrences: [{ id: 'opaque' }] })
  d.update({ draft: 'plain', occurrences: [] })
  assert.deepEqual(d.writes, ['', 'plain'])
  d.stop()
  assert.deepEqual(d.alerts, [])
})
