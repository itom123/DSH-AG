// Compare the pinned DSH bodies, not just the presence of a call or a label.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pluginInstallHost } from '../../scripts/plugin-state.mjs'
import { supportEntries } from '../../scripts/workbench-ui.mjs'

const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../../node_modules')
function read(name, pin) {
  const source = readFileSync(join(stock, '@deepseek-ai', name), 'utf8')
  assert.equal(hash(source), pin)
  return source
}
function hash(source) {
  return createHash('sha256').update(source).digest('hex')
}
function replace(source, anchor, value, count = 1) {
  assert.equal(source.split(anchor).length - 1, count, anchor)
  return source.split(anchor).join(value)
}
const host = read(
  'dsh-plugin-manager/lib/index.js',
  '38c364fab0d24b29609878cd1d0538cee4c73482ef28947c763a5dd0a1080aca'
)
const projected = pluginInstallHost(host, replace)
const [name, pin, render] = supportEntries(replace).find(([id]) => id === 'dsh-client-ui-plugin-manager')
const client = read(name + '/lib/client.js', pin)
const staged = render(client)
function same(source, output, first, next) {
  const start = source.indexOf(first)
  const end = source.indexOf(next, start + first.length)
  assert.ok(start >= 0 && end > start, first)
  const projectedStart = output.indexOf(first)
  const projectedEnd = output.indexOf(next, projectedStart + first.length)
  assert.ok(projectedStart >= 0 && projectedEnd > projectedStart, first)
  const part = output.slice(projectedStart, projectedEnd)
  assert.equal(hash(part), hash(source.slice(start, end)), first)
}

test('stock codec stays outside uiCopy', () => {
  read(
    'dsh-plugin-manager/lib/typert.host.js',
    '59253901ccc0375cc5ffd47c4cabe43ac4f8de72c2d6b9534814589b9d1a0621'
  )
  const copy = readFileSync(new URL('../../scripts/ui-copy.mjs', import.meta.url), 'utf8')
  assert.equal(copy.includes('typert.host.js'), false)
  assert.equal(
    /ag-source-v1|agApproval|agSourceBound|agReplaceBundle|agInstallPlan/.test(projected + staged),
    false
  )
})

test('stock manager from registries through removal differs only at event and warning sinks', () => {
  const restored = projected
    .replaceAll('agEmit(this.ownerContext, ', 'this.ownerContext.emit(')
    .replace('after pnpm failed", agDiagnostic(messageOf(error)))', 'after pnpm failed", error)')
  same(host, restored, 'async registries() {', 'async runPnpm(')
  same(host, restored, 'async runPnpm(', 'async change(')
  same(host, projected, 'async readRestoredFiles()', 'async change(')
  same(host, projected, 'function checkGithubConnection(', 'async function checkGitConnection(')
  same(host, projected, 'function parseInstallSpec(', '//#endregion')
  same(host, projected, 'async function recordPendingBuilds(', '//#endregion')
  same(host, projected, 'const _metadata =', 'async registries()')
  same(host, projected, 'function registryPlan(', '//#endregion')
  same(host, projected, 'function classifyInstallFailure(', '//#endregion')
})

test('native version, confirmation, installation, reconciliation and script approval bodies', () => {
  for (const [start, end] of [
    ['update:packageName=>{', 'uninstall:packageName=>{'],
    ['async readRegistries(', 'appendLog(chunk){'],
    ['openCatalogInstall(pkg,target,enabled){', 'if(!this.transientRegistry'],
    ['if(catalogSubject!==void 0){', 'async startInstall('],
    ['openUpdateDialog(packageName,from,to,source){', 'installProgress(progress){'],
    ['async startInstall(', 'async enableInstalled('],
    ['function BuildApproval(', 'function registryName('],
    ['function UpdateDialog(', 'function BundleDetailSection('],
    ['function pendingUpdateBuilds(', 'function failureOf(']
  ])
    same(client, staged, start, end)
})
