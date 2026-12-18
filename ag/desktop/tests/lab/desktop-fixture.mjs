// This adapter runs in an isolated Electron main process. The only remote
// exchange allowed is the disposable AG instance supplied by withStack.
// The unmodified production entry retains its own PKCE, installation key,
// encrypted storage, WebContentsView and native Harness settings.
import assert from 'node:assert/strict'
import { mkdir, writeFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import playwright from './owned-playwright.cjs'
import { electronProfile } from './owned-process.mjs'

function start({ site, home, data, folder, entry, resources, scripted, englishRun }) {
  const { app, BrowserWindow, dialog, shell, safeStorage } = require('electron')
  if (process.platform === 'darwin') {
    // Launched only by test-mac.mjs inside the LSBackgroundOnly app copy.
    // In addition to the OS guard, prohibit activation, fail on any show and
    // never touch the normal macOS login, media devices or user's Keychain.
    app.setActivationPolicy('prohibited')
    app.dock?.hide()
    if (app.dock) app.dock.setIcon = () => {}
    BrowserWindow.prototype.showInactive = function () {}
    app.on('browser-window-created', (_, win) =>
      win.on('show', () => {
        win.hide()
        app.exit(97)
      })
    )
    app.on('session-created', s => {
      const apply = s.setPermissionRequestHandler.bind(s)
      s.setPermissionRequestHandler = () => apply((_wc, _permission, done) => done(false))
      s.setPermissionRequestHandler(null)
    })
    const crypto = require('node:crypto'),
      key = crypto.createHash('sha256').update(home).digest()
    safeStorage.encryptStringAsync = async value => {
      const iv = crypto.randomBytes(12),
        box = crypto.createCipheriv('aes-256-gcm', key, iv)
      return Buffer.concat([iv, box.update(value, 'utf8'), box.final(), box.getAuthTag()])
    }
    safeStorage.decryptStringAsync = async b => {
      const box = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
      box.setAuthTag(b.subarray(-16))
      return {
        result: Buffer.concat([box.update(b.subarray(12, -16)), box.final()]).toString('utf8'),
        shouldReEncrypt: false
      }
    }
  }
  if (resources) {
    Object.defineProperty(process, 'resourcesPath', { value: resources })
    Object.defineProperty(app, 'isPackaged', { get: () => true })
  }
  // Local history must never resolve to a real user profile, even if the
  // operating system ignores the launcher's isolated HOME environment.
  app.setPath('home', home)
  if (app.getPath('home') !== home) throw Error('Test profile isolation failed')
  app.setPath('userData', data)
  app.setPath('sessionData', data)
  app.setPath('temp', home)
  app.setPath('downloads', folder)
  app.on('browser-window-created', (_event, w) => {
    w.setFocusable(false)
    w.setIgnoreMouseEvents(true)
    w.setSkipTaskbar(true)
    w.setOpacity(0)
  })
  BrowserWindow.prototype.show = function () {}
  BrowserWindow.prototype.focus = function () {}
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  app.fixtureGrants = []
  dialog.showMessageBox = async (_win, cfg) => {
    // The only synthetic acceptance is a single, expected isolated workspace
    // run that cannot be mistaken for a full-access prompt or a future task.
    if (scripted && resources && cfg?.message === (englishRun ? 'Run this graph?' : '运行这张指挥画布？')) {
      const detail = cfg.detail || ''
      const expected =
        app.fixtureGrants.length === 0 &&
        cfg.buttons[1] === (englishRun ? 'Run once' : '运行一次') &&
        cfg.cancelId === 0 &&
        [
          'NetworkRoundAG',
          englishRun
            ? 'Graph and subagents for this run · Workspace edits'
            : '本轮全图和子智能体 · 工作区内修改',
          englishRun
            ? 'Up to 16 requests per step, including subagents and auto review.'
            : '每步最多 16 次请求，含子智能体和自动审查。',
          'gpt-ag-fixture',
          'claude-ag-fixture'
        ].every(s => detail.includes(s))
      app.fixtureGrants.push(expected)
      return { response: expected ? 1 : 0 }
    }
    return { response: 0 }
  }
  dialog.showErrorBox = () => {}
  const original = globalThis.fetch
  const allowed = new Set([
    '/api/v1/desktop/capabilities',
    '/api/v1/desktop/token',
    '/api/v1/desktop/device',
    '/api/v1/desktop/revoke',
    '/api/v1/desktop/wallet',
    '/v1/models',
    '/v1/usage'
  ])
  if (resources && scripted) allowed.add('/v1/chat/completions')
  const grants = new Set()
  app.deviceChecks = {
    paired: 0,
    blocked: 0,
    revoked: 0,
    updated: 0,
    refreshes: 0,
    bindings: 0,
    rejectedAfterLogout: []
  }
  // Hold successful disposable directory grants in this process only.
  // The caller can retrieve aggregate statuses but never the grant strings.
  app.probeAfterLogout = async () => {
    if (!resources || app.deviceChecks.revoked !== 1) throw Error('Expected isolated logout')
    for (const auth of grants) {
      const res = await original(new URL('/v1/models', site), {
        headers: { Authorization: auth },
        redirect: 'error',
        signal: AbortSignal.timeout(7000)
      })
      app.deviceChecks.rejectedAfterLogout.push(res.status)
      await res.body?.cancel()
    }
    grants.clear()
    return app.deviceChecks.rejectedAfterLogout
  }
  globalThis.fetch = async (address, init = {}) => {
    const dst = new URL(address)
    if (dst.hostname === '127.0.0.1' && dst.protocol === 'http:' && dst.origin !== site)
      return original(dst, { ...init, redirect: 'error' })
    if (
      dst.origin !== 'https://api.getag.org' ||
      !allowed.has(dst.pathname) ||
      dst.search ||
      dst.username ||
      dst.password ||
      dst.hash
    ) {
      app.deviceChecks.blocked++
      throw Error('Unexpected transport')
    }
    const r = await original(new URL(dst.pathname, site), { ...init, redirect: 'error' })
    if (resources && r.ok && dst.pathname === '/v1/models') {
      const header = new Headers(init.headers).get('authorization')
      if (!header) throw Error('Missing isolated grant')
      grants.add(header)
    }
    if (r.ok && dst.pathname.endsWith('/token')) {
      const { grant_type } = JSON.parse(init.body)
      if (resources && grant_type === 'authorization_code') {
        const { expires_in } = await r.clone().json()
        app.deviceChecks.lifetime = Number(expires_in)
        app.deviceChecks.exchangeAt = Date.now()
      }
      if (grant_type === 'refresh_token') app.deviceChecks.refreshes++
      if (grant_type === 'wallet') app.deviceChecks.bindings++
    }
    if (r.ok && dst.pathname.endsWith('/revoke')) app.deviceChecks.revoked++
    if (r.ok && dst.pathname.endsWith('/device') && init.method === 'PUT') app.deviceChecks.updated++
    return r
  }
  shell.openExternal = async address => {
    const u = new URL(address)
    if (
      u.origin !== 'https://api.getag.org' ||
      u.pathname !== '/oauth/desktop/authorize' ||
      app.authorization
    )
      throw Error('Unexpected external request')
    app.authorization = Object.fromEntries(u.searchParams)
    app.deviceChecks.paired++
  }
  import(entry)
}

export async function until(name, test, ms = 18000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const result = await test()
    if (result) return result
    await wait(140)
  }
  throw Error('Isolated desktop timeout at ' + name)
}

export async function desktopFixture(
  { site, temp, peers },
  { resources, evidence, previousResources, englishRun = false } = {}
) {
  assert.match(site, /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/)
  const root = resolve(import.meta.dirname, '../..')
  const mac = process.platform === 'darwin'
  const executablePath = mac
    ? process.env.AG_QA_ELECTRON
    : join(root, 'node_modules/electron/dist/electron.exe')
  if (mac) {
    assert.ok(resources && executablePath?.endsWith('/AG Capture.app/Contents/MacOS/Electron'))
    assert.equal(executablePath, await realpath(executablePath))
    assert.ok(executablePath.startsWith(process.env.TMPDIR + 'AG Capture.app/'))
    const { execFileSync } = await import('node:child_process')
    const meta = JSON.parse(
      execFileSync(
        '/usr/bin/plutil',
        ['-convert', 'json', '-o', '-', resolve(executablePath, '../../Info.plist')],
        { encoding: 'utf8' }
      )
    )
    assert.ok(
      meta.LSUIElement && meta.LSBackgroundOnly && meta.CFBundleIdentifier === 'org.getag.qa.isolated'
    )
  }
  const home = join(temp, 'desktop')
  const data = join(home, 'profile'),
    folder = join(home, 'Studio')
  const output = evidence ?? join(root, '.tmp-native')
  const launcher = join(home, 'start.cjs')
  for (const path of [data, folder, output]) await mkdir(path, { recursive: true })
  await writeFile(join(data, 'ag-language'), 'zh', { flag: 'wx' })
  const writeLauncher = async (launcher, resources) => {
    const entry = pathToFileURL(
      resources ? join(resources, 'app.asar/main/index.mjs') : join(root, 'dist/main/index.mjs')
    ).href
    await writeFile(
      launcher,
      '(' +
        String(start) +
        ')(' +
        JSON.stringify({ site, home, data, folder, entry, resources, scripted: !!peers, englishRun }) +
        ')\n',
      { flag: 'wx' }
    )
  }
  await writeLauncher(launcher, resources)
  let previous
  if (previousResources) {
    // Only the ASAR and DSH resources change. Both launches must use
    // this fixture's same isolated, non-activating Electron executable.
    assert.ok(peers && resources && previousResources !== resources)
    if (mac) assert.ok(executablePath.endsWith('/AG Capture.app/Contents/MacOS/Electron'))
    previous = join(home, 'previous.cjs')
    await writeLauncher(previous, previousResources)
  }
  const env = { HOME: home, USERPROFILE: home, TEMP: home, TMP: home, APPDATA: home, LOCALAPPDATA: home }
  if (mac)
    Object.assign(env, {
      CFFIXED_USER_HOME: home,
      TMPDIR: home + '/',
      LANG: 'en_US.UTF-8',
      SHELL: '/bin/zsh',
      AG_MAC_NODE: process.env.AG_MAC_NODE
    })
  for (const k of [
    'PATH',
    'SystemRoot',
    'WINDIR',
    'ProgramData',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'PATHEXT',
    'COMSPEC',
    'SYSTEMDRIVE'
  ])
    if (process.env[k]) env[k] = process.env[k]
  const profile = electronProfile()
  let app, tab
  const launch = async () => {
    app = await profile.launch(() =>
      playwright._electron.launch({
        executablePath,
        env,
        args: [
          '--user-data-dir=' + data,
          '--disable-background-networking',
          '--disable-background-timer-throttling',
          '--disable-renderer-backgrounding',
          ...(mac
            ? [
                '--noerrdialogs',
                '--use-mock-keychain',
                '--disable-breakpad',
                '--disable-crash-reporter',
                '--mute-audio',
                '--disable-backgrounding-occluded-windows'
              ]
            : []),
          previous ?? launcher
        ],
        timeout: 24000
      })
    )
    previous = undefined
    tab = await app.firstWindow()
    tab.setDefaultTimeout(18000)
    await tab.waitForSelector('.caption')
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      if (process.platform !== 'darwin') win.showInactive()
      else if (win.isVisible() || win.isFocused() || win.getOpacity() !== 0)
        throw Error('Expected isolated hidden app')
    })
  }
  const close = async () => {
    await profile.close()
    app = undefined
  }
  const product = (fn, arg = null) =>
    app.evaluate(
      ({ BrowserWindow }, [source, arg]) => {
        const view = BrowserWindow.getAllWindows()[0].contentView.children[0]
        if (!view?.getVisible() || view.webContents.isLoading()) return false
        return view.webContents.executeJavaScript('(' + source + ')(' + JSON.stringify(arg) + ')')
      },
      [String(fn), arg]
    )
  const snap = async (name, native) => {
    const bytes = await app.evaluate(async ({ BrowserWindow }, native) => {
      const w = BrowserWindow.getAllWindows()[0]
      const wc = native ? w.contentView.children[0].webContents : w.webContents
      await wc.executeJavaScript('document.fonts.ready.then(()=>true)')
      wc.invalidate()
      await wc.capturePage()
      await new Promise(done => setTimeout(done, 220))
      return (await wc.capturePage()).toPNG().toString('base64')
    }, native)
    await writeFile(join(output, name + '.png'), Buffer.from(bytes, 'base64'))
  }

  const btn = async name => {
    const found = () =>
      app.evaluate(({ BrowserWindow }, label) => {
        const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
        return wc.executeJavaScript(
          '(' +
            String(function (label) {
              const node = [...document.querySelectorAll('.ag-settings button')].find(
                e => e.textContent.trim() === label && !e.disabled && e.offsetWidth
              )
              if (!node) return false
              node.scrollIntoView({ block: 'nearest' })
              node.click()
              return true
            }) +
            ')(' +
            JSON.stringify(label) +
            ')'
        )
      }, name)
    await until('button ' + name, found, 4400).catch(async error => {
      console.log(
        'Settings rendering',
        await product(() => ({
          tabs: document.querySelectorAll('.ag-account-pages button').length,
          lengths: Array.from(document.querySelectorAll('.ag-settings button'), b => [
            b.textContent.length,
            b.offsetWidth,
            b.disabled
          ]),
          deviceTab: !!document.querySelector('.ag-device'),
          account: !!document.querySelector('.ag-account')
        }))
      )
      throw error
    })
  }
  return {
    launch,
    close,
    product,
    snap,
    folder,
    btn,
    get app() {
      return app
    },
    get tab() {
      return tab
    }
  }
}
