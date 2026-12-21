import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compile, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { language, setLanguage, tr } from '../src/i18n.ts'

const source = (name: string) => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')

test('VI-00192 announces pending and failed stops in both languages and keeps actual counts', async t => {
  const previous = language()
  t.after(() => setLanguage(previous))
  const map = source('ui/RunNetwork.vue')
  const render = compile(map.slice(map.indexOf('<footer>'), map.indexOf('</footer>') + 9))
  const components = { Square: () => h('svg') }
  const draw = (stopping: boolean) => {
    const setup = () => ({
      tr,
      turn: { steps: 7 },
      running: true,
      stopping,
      stopDisabled: stopping,
      stopFailed: !stopping,
      runIssue: undefined,
      requestStop: () => {}
    })
    return renderToString(h({ setup, render, components }))
  }
  for (const locale of ['en', 'zh']) {
    setLanguage(locale)
    const pending = await draw(true)
    assert.match(pending, /aria-busy="true"/)
    assert.match(pending, /aria-disabled="true"/)
    assert.ok(pending.includes(locale === 'en' ? 'Stopping' : '停止中'))
    assert.doesNotMatch(pending, /role="alert"/)
    const failed = await draw(false)
    assert.match(failed, /role="alert"/)
    assert.match(failed, /aria-describedby="run-stop-error"/)
    assert.ok(failed.includes(locale === 'en' ? 'Retry stop' : '重试停止'))
    assert.ok(failed.includes(locale === 'en' ? '7 model requests' : '7 次模型请求'))
  }
})
