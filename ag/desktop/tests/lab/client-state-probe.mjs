// Hidden Electron check for the native client-state restore (audit F2).
// Windows: node tests/lab/client-state-probe.mjs (after pnpm build)
// Mac: AG_QA_ELECTRON=".../AG Capture.app/Contents/MacOS/Electron" node tests/lab/client-state-probe.mjs
// (the hidden QA bundle from scripts/test-mac.mjs; nothing starts without it)
// Synthetic entries, loopback pages and a temporary profile only.
import { labEnvironment, waitChild } from './owned-process.mjs'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { QA_SWITCHES, hiddenElectron, privateAccount } from './hidden-electron.mjs'

const root = resolve(import.meta.dirname, '../..')
const mac = process.platform === 'darwin'
// Checked before anything starts. Windows keeps the stock electron.exe.
const executable = mac ? hiddenElectron() : join(root, 'node_modules/electron/dist/electron.exe')
const work = await mkdtemp(join(await realpath(tmpdir()), 'ag-client-state-'))
let confirmed = false
try {
  const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'warning' }
  await build({
    ...common,
    entryPoints: [join(root, 'src/main/client-state.ts')],
    outfile: join(work, 'helper.cjs')
  })
  // The shipped harness preload, byte for byte. Only the report channel below
  // is added, as a separate session preload, never mixed into the product's.
  const harness = process.env.AG_HARNESS_PRELOAD ?? join(root, 'dist/main/harness.cjs')
  assert.ok((await readFile(harness, 'utf8')).includes('ag:client-state'), 'Build the desktop first')
  await writeFile(
    join(work, 'report.cjs'),
    `const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('__probe', {
  report: data => ipcRenderer.send('probe', data),
  onCommand: fn => ipcRenderer.on('probe-cmd', (_e, cmd) => fn(cmd))
})`
  )
  await writeFile(
    join(work, 'preload-stock.cjs'),
    `const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('__probe', {
  report: data => ipcRenderer.send('probe', data),
  onCommand: fn => ipcRenderer.on('probe-cmd', (_e, cmd) => fn(cmd)),
  holds: () => {}
})`
  )
  const probe = { AG_CLIENT_STATE_WORK: work, AG_HARNESS_PRELOAD: harness }
  const [home, temp] = [join(work, 'home'), join(work, 'temp')]
  for (const dir of [home, temp]) await mkdir(dir, { mode: 0o700 })
  const env = { ...labEnvironment(home), ...(mac ? privateAccount(home, temp) : {}), ...probe }
  delete env.SHELL
  const child = spawn(
    executable,
    [...(mac ? QA_SWITCHES : []), join(import.meta.dirname, 'client-state-shell.cjs')],
    {
      env,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    }
  )
  const closed = waitChild(child, 120000)
  let errors = ''
  child.stderr.on('data', chunk => (errors = (errors + chunk).slice(-4000)))
  const { code } = await closed
  assert.equal(code, 0, errors)
  const result = JSON.parse(await readFile(join(work, 'result.json'), 'utf8').catch(() => '{}'))
  assert.equal(result.ok, true, result.error ?? errors)
  confirmed = true
  // Before the patch: a new port and in-memory partition start empty.
  assert.deepEqual(result.current.restoredKeys, [])
  // A persistent partition keeps localStorage for the same origin only.
  assert.deepEqual(result.persist.newPort, [])
  assert.equal(result.persist.samePort.length, 5)
  // The patch: only DSH's entries, restored before the page's scripts run.
  const patch = result.patch
  assert.deepEqual(patch.firstBoot, [])
  assert.deepEqual(patch.savedForeign, [])
  assert.deepEqual(patch.restoredForeign, [])
  assert.equal(patch.identical, true)
  assert.equal(patch.attachmentMark, true)
  assert.deepEqual(patch.saved, patch.restored)
  assert.ok(patch.reloaded.includes('dsh.sidebar-right.v1.s1'))
  // Sent drafts and consumed marks do not come back; layout and schedule stay.
  assert.deepEqual(patch.afterSend, [
    'dsh.layout.widths',
    'dsh.schedule.recent-time-zones.v1',
    'dsh.schedule.task-tab.v1.s1',
    'dsh.sidebar-right.v1.s1'
  ])
  console.log(
    JSON.stringify({
      electron: result.electron,
      platform: result.platform,
      pagehideOnClose: [result.current.pagehideOnClose, patch.pagehideOnClose],
      restored: patch.restored.length,
      afterSend: patch.afterSend.length
    })
  )
} finally {
  if (confirmed) await rm(work, { recursive: true, force: true, maxRetries: 5 })
}
