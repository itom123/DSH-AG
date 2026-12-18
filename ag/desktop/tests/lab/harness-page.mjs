import playwright from './owned-playwright.cjs'
import { finishReview } from './review-owner.mjs'
import { launchOffline } from './offline.mjs'
import { join, dirname, resolve, basename } from 'node:path'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { openNative } from '../../src/main/native.ts'

export const root = resolve(import.meta.dirname, '../..')
export async function nativePage(connection, modelList, model, run, shipped, open = openNative) {
  if (process.platform === 'darwin') throw Error('HOLD: Mac native pages require separate review')
  const temp = await realpath(tmpdir())
  const home = await mkdtemp(join(temp, 'ag-native-'))
  const directory = join(home, 'Profile'),
    workspace = join(home, 'Documents E')
  await mkdir(directory)
  await mkdir(workspace)
  await writeFile(join(workspace, 'counts.csv'), 'label,count\norchid,17\niris,26\n')
  const errors = [],
    usage = []
  let host, browser
  try {
    const group = connection.session.account.groupId
    // Only the Host receives this disposable profile. The lab browser starts
    // with its own temporary profile and a minimal environment (offline.mjs).
    const keys = ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA']
    const prior = keys.map(k => process.env[k])
    try {
      for (const key of keys) process.env[key] = home
      host = await open({
        connection,
        environment: [],
        directory,
        workspace,
        model,
        group,
        groups: [{ id: group, models: modelList }],
        runtime: {
          scratch: home,
          node: shipped
            ? join(shipped, process.platform === 'darwin' ? 'node' : 'node.exe')
            : process.execPath,
          worker: join(shipped ?? join(root, 'runtime'), 'worker.mjs')
        },
        onUsage: (_id, status) => usage.push(status),
        onExit: () => errors.push('exit')
      })
    } finally {
      keys.forEach((k, i) => {
        if (prior[i] === undefined) delete process.env[k]
        else process.env[k] = prior[i]
      })
    }
    const bound = new URL(host.origin)
    assert.equal(bound.hostname, '127.0.0.1')
    assert.ok(Number(bound.port) >= 49152 && Number(bound.port) <= 65535)
    if (process.platform === 'darwin') {
      const executablePath = process.env.AG_HEADLESS_SHELL
      assert.ok(
        executablePath &&
          basename(executablePath) === 'chrome-headless-shell' &&
          (await realpath(executablePath)) === executablePath,
        'Require a standalone headless shell for macOS'
      )
      browser = await playwright.chromium.launch({
        headless: true,
        executablePath,
        args: [
          '--use-mock-keychain',
          '--disable-breakpad',
          '--disable-crash-reporter',
          '--noerrdialogs',
          '--mute-audio'
        ]
      })
    } else browser = await launchOffline()
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1376, height: 870 } })
    await context.addCookies([
      {
        name: 'dsh-desktop-session',
        value: host.credential,
        url: host.origin,
        httpOnly: true,
        sameSite: 'Strict'
      }
    ])
    await context.route('**/*', r =>
      new URL(r.request().url()).origin === host.origin ? r.continue() : r.abort()
    )
    const tab = await context.newPage()
    tab.on('pageerror', e => errors.push(e.name))
    tab.on('response', r => {
      if (r.status() >= 400) errors.push('HTTP ' + r.status())
    })
    await tab.addInitScript(() =>
      Object.defineProperty(globalThis, 'dshDesktop', { value: Object.freeze({ protocolVersion: 1 }) })
    )
    await tab.goto(host.origin, { waitUntil: 'domcontentloaded' })
    await tab.getByText(model, { exact: true }).first().waitFor({ timeout: 25000 })
    await tab.getByText('Documents E', { exact: true }).first().waitFor()
    const input = tab.locator('[contenteditable="true"]:visible, textarea:visible').first()
    await input.waitFor({ timeout: 10000 })
    await run({ tab, input, workspace, home, errors, usage, host })
  } finally {
    // Reserve both slots before opening. A rejected open may have created
    // a child even if no handle was returned. Attempt both available closes.
    await finishReview([() => browser?.close(), () => host?.close()], 35000)
    if (!host || !browser || process.exitCode) throw Error('Native launch unconfirmed. Retain scratch.')
    assert.equal(dirname(home), temp)
    assert.ok(basename(home).startsWith('ag-native-') && (await realpath(home)) === home)
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 175 })
  }
}

export async function sendNative(tab, input, text) {
  await input.click()
  await tab.keyboard.insertText(text)
  await tab.keyboard.press('Enter')
}
