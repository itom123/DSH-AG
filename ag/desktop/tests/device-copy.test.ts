// Read the pinned client as text only. Never load a provider or run the client.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const script = new URL('../scripts/ui-copy.mjs', import.meta.url)
const { savedAppPermission } = await import(script.href)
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
