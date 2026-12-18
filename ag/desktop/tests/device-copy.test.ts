// Read the pinned client as text only. Never load a provider or run the client.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const script = new URL('../scripts/ui-copy.mjs', import.meta.url)
const { savedAppPermission } = await import(script.href)
const { compactGuide } = await import(new URL('../scripts/plugin-guides.mjs', import.meta.url).href)
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
const read = (file: string) => readFileSync(join(stock, '@deepseek-ai', file), 'utf8')
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

const edits = [
  ['revoke:`Ask again`', 'revoke:`Remove saved permission`'],
  [
    'revoked:`Saved permission removed; future requests will ask again`',
    'revoked:`“Always allow” removed. Conversations that already have access can still use this app.`'
  ],
  ['revoke:`再次询问`', 'revoke:`移除已保存的权限`'],
  [
    'revoked:`已移除已保存的权限，后续请求将再次询问`',
    'revoked:`已移除「始终允许」。已获授权的会话仍可使用此应用。`'
  ]
]

test('only four saved-allow strings change, leaving denied apps and native actions intact', () => {
  const source = read('dsh-cua/lib/client.js')
  const receipt = /'dsh-cua',\s*'([a-f0-9]{64})',\s*source => savedAppPermission\(source\)/
  assert.equal(sha(source), readFileSync(script, 'utf8').match(receipt)?.[1])
  const result = savedAppPermission(source)
  for (const control of [
    'retryApproval:`Ask again`',
    'retryApproval:`再次询问`',
    'onAction:props.retryApproval,label:t(`retryApproval`),disabled:appsBusy',
    'onAction:props.revoke,label:t(`revoke`),disabled:appsBusy||!apps.persistentAvailable'
  ])
    assert.ok(result.includes(control), control)

  let restored = result
  for (const [before, after] of edits) {
    assert.ok(!result.includes(before), before)
    assert.equal(result.split(after).length, 2, after)
    restored = restored.replace(after, before)
  }
  assert.equal(sha(restored), sha(source))
})

test('a missing or duplicated locale entry stops the copy transform', () => {
  const sample = edits.map(([before]) => before).join(',')
  for (const [before] of edits) {
    assert.throws(() => savedAppPermission(sample.replace(before, '')), /Check native client label/)
    assert.throws(() => savedAppPermission(sample + ',' + before), /Check native client label/)
  }
})

test('the device guide adds one sentence on switching, stopping and removing queued messages', () => {
  const zh = read('dsh-cua-bundle/docs/DETAIL.zh.md')
  const en = read('dsh-cua-bundle/docs/DETAIL.md')
  assert.equal(
    compactGuide('cua-bundle', 0, zh),
    '先选择允许操作的应用。开启实时预览可查看操作过程，使用系统鼠标和键盘仍需在当前会话中确认。' +
      '切换会话不会停止任务，请在原会话中选择「停止生成」，并单独删除不需要的排队消息。\n'
  )
  assert.equal(
    compactGuide('cua-bundle', 1, en),
    'Choose which apps the agent can use. Live preview shows its actions. ' +
      'System mouse and keyboard control still requires confirmation in the session. ' +
      'Switching conversations won’t stop a task, so choose “Stop generating” in the original conversation ' +
      'and remove unwanted queued messages.\n'
  )
})
