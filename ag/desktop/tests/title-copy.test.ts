import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import english from '../src/en.json' with { type: 'json' }

const { compactGuide } = await import(new URL('../scripts/plugin-guides.mjs', import.meta.url).href)
const key = 'experimental-session-titles-bundle'
const zh = compactGuide(key, 0, '![预览](preview.zh.svg)\n')
const en = compactGuide(key, 1, '![Preview](preview.svg)\n')

test('the guide explains the extra title request in a new conversation by default', () => {
  assert.match(zh, /^默认[^。]*新会话.*标题.*可能.*额外调用一次模型。/)
  assert.match(en, /^By default, a new conversation may .*one extra model call.*title\./)
})

test('optional updates can resend earlier text, including paused messages, and may cost more', () => {
  assert.match(zh, /开启此选项后.*再发消息时.*可能.*同一会话.*文字再次发给标题模型/)
  assert.match(zh, /包括插件暂停期间发的文字/)
  assert.match(zh, /更新标题可能会增加费用/)
  assert.match(en, /With this option on, .*may resend your earlier text.*same conversation/)
  assert.match(en, /to the title model whenever you send a message/)
  assert.match(en, /can include text sent while plugins were paused/)
  assert.match(en, /Title updates may cost more/)
})

test('both modes allow a separate title request after Stop and a configured authorised group', () => {
  assert.match(zh, /无论是否开启此选项.*停止回复后仍可能单独发出标题请求/)
  assert.match(zh, /根据标题模型的设置.*可能发往其他已授权分组/)
  assert.match(en, /With either setting, .*may send a separate title request after you stop a reply/)
  assert.match(en, /title model can use another authorised group if configured/)
})

test('all three interruption messages limit the no-retry assurance to the main request', () => {
  const source = readFileSync(new URL('../src/native/recovery.jsx', import.meta.url), 'utf8')
  const labels = [...source.matchAll(/tr\(\s*'(本轮中断[^']+)'/g)]
  assert.equal(labels.length, 3)
  const messages: Record<string, string> = english
  for (const [, key] of labels) {
    assert.match(key, /不会自动重发主请求/)
    assert.match(messages[key], /main request won’t be retried automatically/)
  }
})
