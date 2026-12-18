import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import english from '../src/en.json' with { type: 'json' }

const messages: Record<string, string> = english

function checkConfirmation(key: string | undefined) {
  assert.ok(key)
  assert.match(key, /^退出会停止任务、尝试清除未发送的草稿，并请求撤销本机所有分组的授权。/)
  assert.match(key, /此账户已保存的工作台会话及其中的反馈会留在本机/)
  const en = messages[key]
  assert.match(
    en,
    /^Signing out stops tasks, tries to clear unsent drafts and asks AG to revoke this device’s access to all groups\./
  )
  assert.match(en, /This account’s saved .*sessions stay on this device with any feedback they contain/)
}

test('native account settings disclose saved feedback at confirmation only', () => {
  const account = readFileSync(new URL('../src/native/account.jsx', import.meta.url), 'utf8')
  const choice = account.match(/\{confirm\s*\?\s*tr\(\s*'([^']+)'\s*\)\s*:\s*tr\('([^']+)'/)
  assert.ok(choice)
  checkConfirmation(choice[1])
  assert.doesNotMatch(choice[2], /反馈/)
  assert.doesNotMatch(messages[choice[2]], /feedback/i)
})

test('legacy sign-out distinguishes saved files from feedback in Workspace sessions', () => {
  const shell = readFileSync(new URL('../src/ui/App.vue', import.meta.url), 'utf8')
  const key = shell.match(/v-if="confirming"[\s\S]*?<p>\s*\{\{\s*tr\(\s*'([^']+)'/)?.[1]
  assert.ok(key)
  checkConfirmation(key)
  assert.match(key, /工作区中已保存的文件会保留/)
  assert.match(messages[key], /Files saved in the workspace stay in place\..*saved Workspace sessions/)
})

test('the signed-out draft warning is a separate alert shared by all login states', () => {
  const shell = readFileSync(new URL('../src/ui/App.vue', import.meta.url), 'utf8')
  const login = shell.match(
    /<main v-else-if="!state.account \|\| state.restoreBlocked" class="login">([\s\S]*?)<\/main>/
  )?.[1]
  assert.ok(login)
  const shared = login.match(/<section class="entry">\s*([\s\S]+?)\s*<div v-if="state.restoreBlocked"/)?.[1]
  assert.ok(shared)
  assert.match(
    shared,
    /^<div v-if="!state.account && state.draftCleanupUnconfirmed" class="notice" role="alert">/
  )
  const key = shared.match(/<Alert \/>\s*\{\{\s*tr\('([^']+)'\)\s*\}\}\s*<\/div>$/)?.[1]
  assert.ok(key)
  assert.equal(key, 'AG 无法确认是否已清除未发送的草稿。本机可能仍保留加密副本。')
  assert.equal(
    messages[key],
    'AG couldn’t confirm that it cleared your unsent drafts. Encrypted copies may remain on this device.'
  )
  assert.match(login, /role="alert">\s*<Alert \/>\s*\{\{\s*issues\[notice\]\s*\}\}/)
  assert.match(login, /v-if="state.offlineRevoke && !state.revoking && !busy"[\s\S]*?type: 'retryRevoke'/)
})
