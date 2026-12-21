// Hidden Electron acceptance probe for Desktop startup recovery (parity audit
// F4, user interface). It drives the unmodified shell entry and the real
// native workbench with a synthetic account, folder and DSH profile:
// - a fatal startup failure at launch shows a fixed category, an allowlisted
//   code and advice in Chinese or English, never error text, paths, package
//   names or the synthetic secret marker;
// - "Reopen with plugins paused" lasts one boot and changes no profile file;
// - the paused status and Resume keep their place in the caption at wide and
//   narrow widths, inside the area the window controls leave. The status
//   explains what the pause covers in its title and accessible name;
// - only a capped count of added plugins that did not start may cross the
//   shell boundary, and a normal start without one shows no status;
// - Resume does not restart a workbench that is serving a model turn;
// - resetting workspace plugin settings asks first, keeps every file on Cancel
//   and backs up this fixture’s existing profile patch. A read-only manifest stops
//   the reset with "storage · EPERM" (Windows) or "storage · EACCES" (macOS);
// - a Host that exits during startup or later offers the matching retry.
// Windows stay invisible as in electron-native. Each native prompt is a test
// double for one message. Nothing leaves the loopback interface. PNG files
// and the JSON report go to an ignored .tmp-* folder or the system temp folder.
//
// HOLD for independent clearance. Keep all hardware protections enabled.
//   node tests/lab/recovery-ui.mjs [--lang=zh,en] [--scenario=main,profile,exit]
//     [--review | --asar] [--out=<dir>] [--no-coded]
//   node tests/lab/recovery-ui.mjs --self-test [--runtime=<dir>]
// --asar runs the customer entry from <AG_SHIPPED>/../app.asar with that
// runtime. On macOS use the background-only QA bundle in AG_QA_ELECTRON with
// AG_SHIPPED and AG_MAC_NODE, as electron-native requires.
import { bounded, closeElectron, closeFixture, watchElectron } from './owned-process.mjs'
import journal from './host-journal.cjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'

const argv = process.argv.slice(2)
const flag = name => argv.includes('--' + name)
const option = name => argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
const selfTest = flag('self-test')
// --root exists only so the self-test can run from a staging copy.
const root = resolve((selfTest && option('root')) || join(import.meta.dirname, '../..'))
const mac = process.platform === 'darwin'
const temp = await realpath(tmpdir())

// Values pinned to the F4 change. Keep in step with src/startup-recovery.ts,
// runtime/startup-recovery.mjs, src/chrome.ts, src/ui/App.vue and
// src/ui/style.css.
const DEFAULT_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const BUNDLE = '@example/ag-broken-bundle'
const ROWS = { main: 'agent-loop', profile: 'ag-optional-row', exit: 'ag-exit-row' }
const BACKUP = /^cordis\.patch\.yml\.bak-\d+(?:-\d+)?$/
const CODES = [
  'EACCES',
  'EPERM',
  'ENOSPC',
  'EROFS',
  'EDQUOT',
  'EBUSY',
  'EMFILE',
  'ENFILE',
  'EIO',
  'EADDRINUSE',
  'EADDRNOTAVAIL',
  'ENOENT',
  'ENOTDIR',
  'EISDIR',
  'ELOOP',
  'ENAMETOOLONG',
  'ERR_MODULE_NOT_FOUND',
  'ERR_PACKAGE_PATH_NOT_EXPORTED',
  'ERR_INVALID_PACKAGE_CONFIG',
  'ERR_UNSUPPORTED_DIR_IMPORT'
]
const FAILURES = [
  'busy',
  'group',
  'workspace',
  'storage',
  'plugins',
  'profile',
  'port',
  'integration',
  'setup',
  'timeout',
  'exited',
  'unknown'
]
const HOST_REASONS = ['workspace', 'storage', 'plugins', 'profile', 'port', 'integration', 'setup', 'unknown']
const PAUSABLE = ['plugins', 'profile', 'storage', 'timeout', 'exited', 'unknown']
const RESULT_KEYS = ['code', 'declined', 'failure', 'plugins', 'ready', 'safe']
// A normal start may report how many added plugins did not start, capped.
const countOk = value => Number.isSafeInteger(value) && value > 0 && value <= 99
// A read-only manifest stops DSH sanitizeProfile when it rewrites the bundles.
const STORAGE_CODE = process.platform === 'win32' ? 'EPERM' : 'EACCES'
const TITLE_HEIGHT = 50
export const NARROW = 990
export const WIDTHS = [1250, 991, 990, 760, 670]
const HEIGHT = 820
const MAC_LIGHTS = 84
const SEND = ['发送消息', 'Send message']
const COMPOSER = '[contenteditable="true"][role="textbox"]:not([inert] *)'

const ADVICE = {
  plugins:
    '插件或其设置导致启动失败。请暂停插件，在“插件”页排查。若重置后仍失败，请检查本账户 DSH 主目录中的 cordis.patch.yml。',
  profile:
    '无法读取工作台插件设置。请先暂停插件。若重置后仍失败，请检查本账户 DSH 主目录中的 cordis.patch.yml。',
  storage: '无法读写本机工作台数据。请检查磁盘剩余空间和用户文件夹权限后重新打开。',
  exited: '本地引擎意外停止。请重新打开。如反复出现，请暂停插件重新打开。',
  retried: '暂停插件后仍无法打开，问题可能不在插件。请更新或重新安装 AG_>，会话和设置保存在独立位置。',
  retriedProfile:
    '暂停插件后仍无法读取设置。可重置工作台插件设置。若仍失败，请检查本账户 DSH 主目录中的 cordis.patch.yml。'
}
const CONSENT_DETAIL =
  'AG 会将工作台“设置”和“插件”页共用的配置文件（如有）在原目录重命名为备份，恢复默认插件组合，再尝试正常启动。已安装的插件、会话、任务和 AG 设置都会保留。\n\n本账户 DSH 主目录中的手写配置仍可能生效。已链接的技能和 MCP 服务器保留各自的开关设置，已启用的仍可能运行。若启动再次失败，请暂停插件并检查该主目录中的 cordis.patch.yml。'
// Linked skills, MCP servers and web search through them pause with the plugins.
const PAUSED_HELP =
  '本次启动暂停了添加的插件和手动配置的 MCP 服务器，也暂停了已链接的技能、MCP 服务器和经它们提供的网页搜索。工作台设置暂时只读。链接和设置都会保留，恢复插件时按已保存的选择正常重启。'
const FAILED_PLUGINS_HELP = '这些插件启动时出错，本次没有运行。可在工作台“插件”页更新、关闭或移除。'
const english = JSON.parse(readFileSync(join(root, 'src', 'en.json'), 'utf8'))
export function texts(lang) {
  const t = zh => {
    if (lang === 'zh') return zh
    assert.ok(Object.hasOwn(english, zh), 'English copy is missing for a recovery string')
    return english[zh]
  }
  return {
    lang,
    locale: lang === 'zh' ? 'zh-CN' : 'en-GB',
    failed: t('工作台未能打开'),
    reopen: t('重新打开工作台'),
    pause: t('暂停插件并重新打开'),
    reset: t('重置工作台插件设置…'),
    settings: t('AG 设置'),
    pauseNote: t('暂停只影响本次启动。正常重启时会使用已保存的设置和各项链接的开关状态。'),
    reference: t('参考：'),
    paused: t('插件已暂停'),
    pausedHelp: t(PAUSED_HELP),
    busy: t('任务完成后再恢复插件'),
    failedPlugins: t('未能启动的插件：'),
    failedPluginsHelp: t(FAILED_PLUGINS_HELP),
    resume: t('恢复插件'),
    resumeTitle: t('恢复插件并重新打开工作台'),
    consent: t('重置工作台插件设置？'),
    consentDetail: t(CONSENT_DETAIL),
    cancel: t('取消'),
    confirm: t('重置并重新打开'),
    signIn: t('用 AG 账户登录'),
    folder: t('选择本地文件夹'),
    workspace: t('工作台'),
    advice: Object.fromEntries(Object.entries(ADVICE).map(([key, zh]) => [key, t(zh)]))
  }
}

/** What the error screen must show for a launch result. Independent of src/. */
export function expectedScreen(t, failure, safe, code) {
  const retried = safe && PAUSABLE.includes(failure)
  const pause = !safe && PAUSABLE.includes(failure)
  const reset = failure === 'profile' || (failure === 'plugins' && !safe)
  return {
    advice: retried
      ? failure === 'profile'
        ? t.advice.retriedProfile
        : t.advice.retried
      : t.advice[failure],
    buttons: [t.reopen, ...(pause ? [t.pause] : []), ...(reset ? [t.reset] : []), t.settings],
    notes: [
      ...(pause ? [t.pauseNote] : []),
      t.reference + [failure, code, safe ? 'safe' : ''].filter(Boolean).join(' · ')
    ]
  }
}

class ProbeFailure extends Error {
  constructor(id) {
    super('Check failed: ' + id)
    this.name = 'ProbeFailure'
    this.check = id
  }
}
const same = (a, b) => {
  try {
    assert.deepStrictEqual(a, b)
    return true
  } catch {
    return false
  }
}
const exact = text => new RegExp('^\\s*' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$')
async function until(test, { timeout = 30000, interval = 150, what = 'expected state' } = {}) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await test()
    if (value) return value
    if (Date.now() > end) throw new ProbeFailure('timeout: ' + what)
    await delay(interval)
  }
}

// Private values that must never reach the shell, a report or the console.
export function secretsOf(values) {
  const list = []
  const add = (name, value) => {
    if (typeof value !== 'string' || value.length < 3) return
    list.push([name, value])
    if (value.includes('\\')) list.push([name, value.replaceAll('\\', '/')])
    if (value.includes('/')) list.push([name, value.replaceAll('/', '\\')])
  }
  for (const [name, value] of Object.entries(values)) add(name, value)
  add('userProfile', homedir())
  add('bundle', BUNDLE)
  add('bundleName', BUNDLE.split('/')[1])
  for (const [kind, row] of Object.entries(ROWS)) add('row-' + kind, row)
  return list
}
/** Names of the private values, error text or stack frames found in text. */
export function leaksIn(text, secrets, { codes = true, patterns = true } = {}) {
  const found = new Set()
  const lower = String(text).toLowerCase()
  for (const [name, value] of secrets) if (lower.includes(value.toLowerCase())) found.add(name)
  if (!patterns) return [...found].sort()
  const rules = {
    stack: /\n\s+at\s/,
    errorText: /\bError:|\b(?:[A-Z][A-Za-z]*Error|YAMLException|Exception)\b/,
    fileUrl: /file:\/\//i,
    module: /\.(?:mjs|cjs|js|ts)\b/,
    modules: /node_modules/,
    yaml: /unclosed|flow sequence/i,
    ...(codes ? { code: /\b(?:E[A-Z0-9]{3,}|ERR_[A-Z0-9_]+)\b/ } : {})
  }
  for (const [name, pattern] of Object.entries(rules)) if (pattern.test(text)) found.add(name)
  return [...found].sort()
}
/** A failed check id, or the first redacted line of an unexpected error. */
const describe = (error, secrets) =>
  error instanceof ProbeFailure
    ? { check: error.check }
    : {
        check: 'error',
        detail: redact(String(error?.message ?? error).split('\n')[0], secrets).slice(0, 160)
      }
const redact = (text, secrets) => {
  let value = String(text)
  for (const [name, secret] of secrets) value = value.split(secret).join('[' + name + ']')
  return value.replace(/file:\/\/\S+/gi, '[file]').slice(0, 300)
}

/**
 * Seed the synthetic DSH profile the shell's Host will load. The shapes match
 * the F4 Host probe: a bundle that replaces a required row, an unreadable
 * patch layer, or a row that ends the Host on import.
 */
export async function seedProfile(dir, kind, marker, readOnly = false) {
  assert.ok(Object.hasOwn(ROWS, kind))
  await chmod(join(dir, 'package.json'), 0o644).catch(() => {})
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  const pkg = join(dir, 'node_modules', ...BUNDLE.split('/'))
  await mkdir(pkg, { recursive: true })
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: BUNDLE,
      version: '1.0.0',
      type: 'module',
      exports: { '.': './index.mjs', './package.json': './package.json' },
      dsh: { bundle: { patch: './cordis.patch.yml' } }
    })
  )
  await writeFile(
    join(pkg, 'cordis.patch.yml'),
    `- insert:\n    - id: ${ROWS[kind]}\n      name: '${BUNDLE}'\n`
  )
  await writeFile(
    join(pkg, 'index.mjs'),
    kind === 'exit'
      ? 'process.exit(7)\n'
      : `throw Error(${JSON.stringify(marker)} + ' ' + process.env.DSH_HOME)\n`
  )
  const manifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: { [BUNDLE]: '1.0.0' },
    dsh: { profile: { bundles: [...DEFAULT_BUNDLES, BUNDLE] } }
  }
  const patch =
    kind === 'profile' ? `- id: [unclosed ${marker}\n` : `# Saved workbench settings ${marker}\n[]\n`
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, undefined, 2) + '\n')
  await writeFile(join(dir, 'cordis.patch.yml'), patch)
  await writeFile(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\n')
  if (readOnly) await chmod(join(dir, 'package.json'), 0o444)
  return { dir, pkg, manifest, patch, original: await profileFiles(dir) }
}
export async function profileFiles(dir) {
  const names = (await readdir(dir))
    .filter(
      name => ['package.json', 'pnpm-workspace.yaml'].includes(name) || name.startsWith('cordis.patch.yml')
    )
    .sort()
  return Object.fromEntries(
    await Promise.all(names.map(async name => [name, await readFile(join(dir, name), 'utf8')]))
  )
}

// Shell renderer: the launch surface and the caption, as plain data.
export function shellSummary(t) {
  const shown = el => {
    if (!el) return false
    const style = getComputedStyle(el)
    const box = el.getBoundingClientRect()
    return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0
  }
  const main = document.querySelector('main.native-loading')
  const heading = main?.querySelector(':scope > h2')
  const surface = document.querySelector('header .caption-mark')
    ? 'ready'
    : heading
      ? 'error'
      : main
        ? 'opening'
        : 'off'
  const status = document.querySelector('header .caption .safe-mode')
  const label = status?.querySelector(':scope > span')
  const resume = [...document.querySelectorAll('header .caption .trailing > button')].find(
    button => button.textContent.trim() === t.resume
  )
  const attributes = [...document.querySelectorAll('[title], [aria-label]')].flatMap(el =>
    [el.getAttribute('title'), el.getAttribute('aria-label')].filter(Boolean)
  )
  return {
    surface,
    locale: document.documentElement.lang,
    heading: heading?.textContent.trim() ?? null,
    advice: heading ? (main.querySelector(':scope > p')?.textContent.trim() ?? null) : null,
    buttons: heading
      ? [...main.querySelectorAll(':scope > button')].map(button => ({
          text: button.textContent.trim(),
          disabled: button.disabled,
          spinner: !!button.querySelector('.spin')
        }))
      : [],
    notes: heading ? [...main.querySelectorAll(':scope > small')].map(note => note.textContent.trim()) : [],
    status: status
      ? {
          role: status.getAttribute('role'),
          title: status.getAttribute('title'),
          ariaLabel: status.getAttribute('aria-label'),
          label: label?.textContent.trim() ?? null,
          labelShown: shown(label),
          shown: shown(status)
        }
      : null,
    resume: resume
      ? { title: resume.getAttribute('title'), disabled: resume.disabled, shown: shown(resume) }
      : null,
    text: [document.title, document.body.innerText, ...attributes].join('\n')
  }
}
export function captionGeometry(t) {
  const box = rect => ({
    x: rect.left,
    y: rect.top,
    r: rect.right,
    b: rect.bottom,
    w: rect.width,
    h: rect.height
  })
  const shown = el => {
    if (!el) return false
    const style = getComputedStyle(el)
    const rect = el.getBoundingClientRect()
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
  }
  const hits = el => {
    const rect = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  }
  const header = document.querySelector('header.titlebar')
  const caption = header?.querySelector('.caption')
  if (!caption) return null
  const status = caption.querySelector('.safe-mode')
  const label = status?.querySelector(':scope > span')
  const resume = [...caption.querySelectorAll('.trailing > button')].find(
    button => button.textContent.trim() === t.resume
  )
  const controls = [
    ...caption.querySelectorAll(':scope > :not(.identity):not(.trailing), .identity > *, .trailing > *')
  ]
    .filter(shown)
    .map(el => ({
      name: el.tagName.toLowerCase() + '.' + String(el.getAttribute('class') ?? '').split(' ')[0],
      ...box(el.getBoundingClientRect())
    }))
  const overlay = navigator.windowControlsOverlay
  return {
    platform: document.querySelector('.desktop')?.dataset.platform ?? null,
    viewport: innerWidth,
    container: header.clientWidth,
    header: box(header.getBoundingClientRect()),
    caption: box(caption.getBoundingClientRect()),
    controlsArea: overlay?.visible ? box(overlay.getTitlebarAreaRect()) : null,
    status: status
      ? {
          ...box(status.getBoundingClientRect()),
          shown: shown(status),
          role: status.getAttribute('role'),
          title: status.getAttribute('title'),
          ariaLabel: status.getAttribute('aria-label'),
          label: label?.textContent.trim() ?? null,
          labelShown: shown(label),
          hit: hits(status)
        }
      : null,
    resume: resume
      ? {
          ...box(resume.getBoundingClientRect()),
          shown: shown(resume),
          title: resume.getAttribute('title'),
          disabled: resume.disabled,
          clipped: resume.scrollWidth > resume.clientWidth + 1,
          hit: hits(resume)
        }
      : null,
    controls
  }
}

/** Placement problems for the paused status and Resume. Empty means correct. */
export function captionProblems(m, t, { busy = false, platform = process.platform } = {}) {
  if (!m) return ['caption missing']
  const problems = []
  const near = 0.5
  const { status, resume, caption, header } = m
  if (!status?.shown) problems.push('status hidden')
  else {
    if (status.role !== 'status') problems.push('status role')
    // The title explains the pause. The accessible name also carries the
    // visible label, which narrow captions hide.
    if (status.title !== t.pausedHelp) problems.push('status title')
    if (status.ariaLabel !== (busy ? t.busy : t.paused) + ' ' + t.pausedHelp)
      problems.push('status accessible name')
    if (status.labelShown !== m.container > NARROW) problems.push('status label breakpoint')
    if (status.labelShown && status.label !== (busy ? t.busy : t.paused)) problems.push('status label text')
    if (!status.hit) problems.push('status covered')
  }
  if (!resume?.shown) problems.push('resume hidden')
  else {
    if (resume.title !== t.resumeTitle) problems.push('resume title')
    if (resume.disabled) problems.push('resume disabled')
    if (resume.clipped) problems.push('resume text clipped')
    if (!resume.hit) problems.push('resume covered')
  }
  if (status?.shown && resume?.shown) {
    if (status.r > resume.x + near) problems.push('status after resume')
    if (Math.abs(status.y + status.h / 2 - (resume.y + resume.h / 2)) > 2) problems.push('status off centre')
  }
  for (const c of m.controls) {
    if (c.x < caption.x - near || c.r > caption.r + near) problems.push('outside caption: ' + c.name)
    if (c.y < header.y - near || c.b > header.b + near) problems.push('outside title bar: ' + c.name)
  }
  for (let i = 0; i < m.controls.length; i++)
    for (let j = i + 1; j < m.controls.length; j++) {
      const a = m.controls[i],
        b = m.controls[j]
      const width = Math.min(a.r, b.r) - Math.max(a.x, b.x)
      const height = Math.min(a.b, b.b) - Math.max(a.y, b.y)
      if (width > near && height > near) problems.push('overlap: ' + a.name + ' / ' + b.name)
    }
  if (platform === 'darwin' && caption.x < MAC_LIGHTS - near) problems.push('under the window buttons')
  if (platform === 'win32' && m.controlsArea) {
    const area = m.controlsArea
    if (caption.x < area.x - near || caption.r > area.r + near) problems.push('under the window controls')
  }
  return problems
}

/**
 * Runs inside the isolated Electron main process before the unmodified entry.
 * Serialised with Function#toString: it may use only its argument, process,
 * Buffer and require. Test doubles only; nothing here ships.
 */
function recoveryWrapper(c) {
  const { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } = require('electron')
  const journal = require(c.journal)
  if (c.packaged) {
    Object.defineProperty(process, 'resourcesPath', { value: c.resources })
    Object.defineProperty(app, 'isPackaged', { get: () => true })
  }
  if (process.platform === 'darwin') {
    app.setActivationPolicy('prohibited')
    app.dock?.hide()
    BrowserWindow.prototype.showInactive = function () {}
    // Keep the synthetic grant away from the user's keychain.
    const crypto = require('node:crypto')
    const key = crypto.createHash('sha256').update(c.home).digest()
    safeStorage.encryptStringAsync = async text => {
      const iv = crypto.randomBytes(12)
      const box = crypto.createCipheriv('aes-256-gcm', key, iv)
      return Buffer.concat([iv, box.update(text, 'utf8'), box.final(), box.getAuthTag()])
    }
    safeStorage.decryptStringAsync = async bytes => {
      const box = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      box.setAuthTag(bytes.subarray(-16))
      const result = Buffer.concat([box.update(bytes.subarray(12, -16)), box.final()]).toString('utf8')
      return { result, shouldReEncrypt: false }
    }
    app.on('browser-window-created', (_event, win) =>
      win.on('show', () => {
        win.hide()
        app.exit(97)
      })
    )
  }
  app.setPath('home', c.home)
  if (app.getPath('home') !== c.home) throw Error('Unexpected fixture profile')
  app.setPath('userData', c.data)
  app.setPath('sessionData', c.data)
  app.setPath('temp', c.home)
  app.setPath('downloads', c.folder)
  app.on('browser-window-created', (_event, win) => {
    win.setFocusable(false)
    win.setIgnoreMouseEvents(true)
    win.setSkipTaskbar(true)
    win.setOpacity(0)
  })
  BrowserWindow.prototype.show = function () {}
  BrowserWindow.prototype.focus = function () {}
  // Chromium requests stay on the loopback interface.
  const loopback = address => {
    try {
      return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)
    } catch {
      return false
    }
  }
  app.testBlocked = 0
  app.on('session-created', session =>
    session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (details, respond) => {
        const local = loopback(details.url)
        if (!local) app.testBlocked++
        respond({ cancel: !local })
      }
    )
  )
  // The only prompt the probe answers is the plugin reset consent. Every
  // other prompt is cancelled and counted. No native dialog is displayed.
  app.testDialogs = []
  dialog.showErrorBox = () => void app.testDialogs.push({ kind: 'error' })
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [c.folder] })
  dialog.showSaveDialog = async () => ({ canceled: true })
  dialog.showMessageBoxSync = () => {
    app.testDialogs.push({ kind: 'sync' })
    return 0
  }
  dialog.showMessageBox = async (...args) => {
    const options = args.at(-1) ?? {}
    if (!c.resetMessages.includes(options.message)) {
      app.testDialogs.push({ kind: 'other' })
      return { response: typeof options.cancelId === 'number' ? options.cancelId : 0, checkboxChecked: false }
    }
    const record = {
      kind: 'reset',
      parented: args.length === 2 && args[0] === BrowserWindow.getAllWindows()[0],
      type: options.type,
      title: options.title,
      message: options.message,
      detail: options.detail,
      buttons: options.buttons,
      defaultId: options.defaultId,
      cancelId: options.cancelId,
      noLink: options.noLink,
      answer: null
    }
    app.testDialogs.push(record)
    const response = await new Promise(resolve => {
      const timer = setTimeout(() => resolve(0), 90000)
      app.answerReset = choice => {
        clearTimeout(timer)
        resolve(choice === 1 ? 1 : 0)
      }
    })
    app.answerReset = undefined
    record.answer = response
    return { response, checkboxChecked: false }
  }
  shell.openPath = async () => {
    app.testDialogs.push({ kind: 'open' })
    return 'blocked'
  }
  shell.showItemInFolder = () => void app.testDialogs.push({ kind: 'reveal' })
  // The production entry talks to the fixed AG origin. Serve its routes from
  // the local fixture. Credentials in URLs and other hosts are refused.
  const local = new URL(process.env.AG_REVIEW_ORIGIN)
  if (local.hostname !== '127.0.0.1' || local.protocol !== 'http:') throw Error('Test server must be local')
  const site = c.production ? 'https://api.getag.org' : local.origin
  const routes = [
    '/api/v1/desktop/capabilities',
    '/api/v1/desktop/token',
    '/api/v1/desktop/revoke',
    '/v1/models',
    '/v1/usage',
    '/v1/chat/completions'
  ]
  const send = globalThis.fetch
  globalThis.fetch = async (address, options) => {
    const target = new URL(address instanceof Request ? address.url : address)
    if (target.username || target.password) throw Error('Unexpected credentials in URL')
    if (c.production && target.origin === site) {
      if (!routes.includes(target.pathname)) throw Error('Unexpected remote request')
      return send(new URL(target.pathname + target.search, local), { ...options, redirect: 'error' })
    }
    if (target.hostname !== '127.0.0.1' || target.protocol !== 'http:') throw Error('Unexpected destination')
    return send(address, options)
  }
  shell.openExternal = async address => {
    const link = new URL(address)
    if (
      link.origin === site &&
      ['/profile', '/usage'].includes(link.pathname) &&
      !link.search &&
      !link.hash
    ) {
      app.testDialogs.push({ kind: 'link' })
      return
    }
    const redirect = new URL(link.searchParams.get('redirect_uri'))
    if (link.origin !== site || redirect.hostname !== '127.0.0.1' || redirect.pathname !== '/ag/callback')
      throw Error('Unsafe fixture')
    redirect.searchParams.set('state', link.searchParams.get('state'))
    redirect.searchParams.set('code', 'a'.repeat(43))
    const result = await fetch(redirect)
    if (result.status !== 200) throw Error('Callback')
  }
  // Record what crosses the shell boundary: the arguments and bounded replies
  // of ag:harness, and the Host's own ready and failed reports.
  app.testHarness = []
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) =>
    handle(
      channel,
      channel !== 'ag:harness'
        ? listener
        : async (event, ...args) => {
            const entry = { args: args.map(value => value ?? null), result: null, settled: false }
            app.testHarness.push(entry)
            try {
              const result = await listener(event, ...args)
              entry.result = result && typeof result === 'object' ? { ...result } : result
              return result
            } finally {
              entry.settled = true
            }
          }
    )
  app.testHosts = []
  const observer = journal.observeHosts(c.source, (child, id, launch) => {
    const record = { id, launch, messages: [], exit: null }
    app.testHosts.push({ child, record })
    child.on('message', message => {
      const keys = message && typeof message === 'object' ? Object.keys(message).sort() : []
      if (message?.type === 'failed')
        record.messages.push({
          type: 'failed',
          keys,
          reason: message.reason ?? null,
          code: message.code ?? null,
          safe: message.safe ?? null
        })
      else if (message?.type === 'ready')
        record.messages.push({
          type: 'ready',
          keys,
          safe: message.safe ?? null,
          plugins: message.plugins ?? null
        })
    })
    child.once('exit', (code, signal) => {
      record.exit = { code, signal }
    })
  })
  app.testCrash = child => observer.crash(child)
  import(c.source).catch(() => app.exit(96))
}
export const wrapperFile = config => `'use strict'\n;(${recoveryWrapper})(${JSON.stringify(config)})\n`

// Imported by the Host process only: no socket or fetch leaves the loopback interface.
const OFFLINE_GUARD = `import net from 'node:net'
const local = host => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof first === 'object' && first !== null ? first.host : args[1]
  if (typeof host === 'string' && !local(host)) throw Error('Outside the recovery lab')
  return connect.apply(this, args)
}
const request = globalThis.fetch
globalThis.fetch = async (address, ...rest) => {
  if (!local(new URL(address?.url ?? address).hostname)) throw Error('Outside the recovery lab')
  return request(address, ...rest)
}
`

/** Local AG routes with synthetic grants. One model turn can be held open. */
async function startFixture(lang, grant, listenLocal) {
  const account = {
    ...grant(),
    group_name: lang === 'zh' ? '恢复验收' : 'Recovery lab',
    group_platform: 'composite'
  }
  const chat = {
    armed: false,
    held: false,
    active: 0,
    requests: 0,
    released: 0,
    aborted: 0,
    last: Date.now()
  }
  let release = () => {}
  const body = async req => {
    const parts = []
    for await (const part of req) parts.push(part)
    return Buffer.concat(parts).toString('utf8')
  }
  async function completions(req, res) {
    const payload = JSON.parse(await body(req))
    chat.requests++
    chat.active++
    chat.last = Date.now()
    res.once('close', () => {
      chat.active--
      chat.last = Date.now()
    })
    const frame = (delta, finish = null) =>
      'data: ' +
      JSON.stringify({
        id: 'chatcmpl-recovery',
        created: 1234,
        object: 'chat.completion.chunk',
        model: payload.model,
        choices: [{ index: 0, delta, finish_reason: finish }]
      }) +
      '\n\n'
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    res.write(frame({ role: 'assistant', content: '' }))
    const tools = Array.isArray(payload.tools) && payload.tools.length > 0
    if (!chat.armed || !tools || !JSON.stringify(payload.messages ?? []).includes('Recovery-hold')) {
      res.write(frame({ content: tools ? 'Recovery-done' : 'Recovery title' }))
      return res.end(frame({}, 'stop') + 'data: [DONE]\n\n')
    }
    chat.armed = false
    chat.held = true
    let open = true
    res.write(frame({ content: 'Recovery-working ' }))
    res.once('close', () => {
      if (!open) return
      open = false
      chat.held = false
      chat.aborted++
    })
    release = () => {
      if (!open) return
      open = false
      res.write(frame({ content: 'Recovery-released' }))
      res.end(frame({}, 'stop') + 'data: [DONE]\n\n')
      chat.held = false
      chat.released++
    }
  }
  const server = createServer(async (req, res) => {
    try {
      res.setHeader('Content-Type', 'application/json')
      const path = new URL(req.url, 'http://127.0.0.1').pathname
      if (path === '/api/v1/desktop/capabilities')
        return res.end(JSON.stringify({ version: 1, pkce: 'S256' }))
      if (path === '/api/v1/desktop/token') {
        await body(req)
        return res.end(JSON.stringify(account))
      }
      if (path === '/api/v1/desktop/revoke') return res.end('{}')
      if (req.headers.authorization !== 'Bearer ' + account.access_token) return res.writeHead(401).end('{}')
      if (path === '/v1/models')
        return res.end(JSON.stringify({ data: [{ id: 'claude-contract' }, { id: 'gpt-contract' }] }))
      if (path === '/v1/usage')
        return res.end(
          JSON.stringify({
            mode: 'unrestricted',
            planName: 'Lab',
            remaining: 28.53,
            balance: 28.53,
            usage: { total: { requests: 0, total_tokens: 0, actual_cost: 0 } }
          })
        )
      if (path === '/v1/chat/completions' && req.method === 'POST') return await completions(req, res)
      res.writeHead(400).end('{}')
    } catch {
      if (!res.headersSent) res.writeHead(500).end('{}')
      else res.destroy()
    }
  })
  const origin = 'http://127.0.0.1:' + (await listenLocal(server))
  return {
    origin,
    account,
    chat,
    arm: () => {
      chat.armed = true
    },
    release: () => release(),
    quiet: ms =>
      until(() => !chat.held && chat.active === 0 && Date.now() - chat.last >= ms, {
        timeout: 30000,
        what: 'idle model route'
      }),
    close() {
      release()
      return closeFixture(server)
    }
  }
}

/** One isolated Electron process at a time on the run's synthetic profile. */
class Shell {
  constructor(run) {
    this.run = run
  }
  async launch(scenario = 'baseline') {
    const { run } = this
    if (run.unconfirmed) throw new ProbeFailure('previous shutdown unconfirmed')
    run.unconfirmed = true
    this.crashes = []
    this.proof = journal.launch({
      root,
      data: run.data,
      file: join(run.home, 'host-events-' + run.sessions.length),
      shipped: run.packaged ? join(run.resources, 'runtime') : run.options.env.AG_SHIPPED,
      macNode: run.options.env.AG_MAC_NODE,
      source: run.source,
      guard: run.guard,
      scenario
    })
    this.app = await run.electron.launch({
      ...run.options,
      env: { ...run.options.env, ...this.proof.env }
    })
    watchElectron(this.app, this.proof)
    this.tab = await this.app.firstWindow()
    this.tab.setDefaultTimeout(30000)
    this.tab.on('console', message => {
      if (message.type() === 'error') run.console.push(message.text())
    })
    this.tab.on('pageerror', error => run.console.push(String(error?.message ?? error)))
    await this.tab.waitForSelector('.caption')
    const hidden = await this.app.evaluate(({ app, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setOpacity(0)
      win.setIgnoreMouseEvents(true)
      win.setSkipTaskbar(true)
      win.webContents.setBackgroundThrottling(false)
      win.setContentSize(1250, 820)
      // As electron-native: Windows paints an inactive, fully transparent,
      // click-through window. The macOS QA bundle never shows one.
      if (process.platform !== 'darwin') win.showInactive()
      else if (win.isVisible() || win.isFocused() || win.getOpacity() !== 0)
        throw Error('Expected an invisible app')
      return {
        focusable: win.isFocusable(),
        opacity: win.getOpacity(),
        windows: BrowserWindow.getAllWindows().length,
        data: app.getPath('userData')
      }
    })
    run.report.versions ??= await this.app.evaluate(({ app }) => ({
      electron: process.versions.electron,
      app: app.getVersion()
    }))
    run.check(
      'shell.hidden',
      !hidden.focusable && hidden.opacity === 0 && hidden.windows === 1 && hidden.data === run.data
    )
    const summary = await this.summary()
    run.check('shell.locale', summary.locale === run.t.locale, { locale: summary.locale })
  }
  summary() {
    return this.tab.evaluate(shellSummary, this.run.t)
  }
  records() {
    return this.app.evaluate(({ app }) =>
      app.testHarness.map(({ args, result, settled }) => ({ args, result, settled }))
    )
  }
  hosts() {
    return this.app.evaluate(({ app }) => app.testHosts.map(host => host.record))
  }
  dialogs() {
    return this.app.evaluate(({ app }) => app.testDialogs)
  }
  view() {
    return this.app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const view = win?.contentView.children[0]
      if (!view) return { views: 0 }
      const wc = view.webContents
      const base = {
        views: win.contentView.children.length,
        id: wc.id,
        shown: view.getVisible(),
        bounds: view.getBounds(),
        size: win.getContentSize(),
        zoom: win.webContents.getZoomFactor()
      }
      if (wc.isLoadingMainFrame() || !wc.getURL() || wc.getURL() === 'about:blank')
        return { ...base, loading: true }
      const page = await wc.executeJavaScript(`({
        isolated: typeof window.ag === 'undefined' && typeof require === 'undefined' &&
          window.dshDesktop?.protocolVersion === 1 && !document.cookie.includes('dsh-desktop-session'),
        model: document.body.innerText.includes('claude-contract')
      })`)
      return { ...base, ...page }
    })
  }
  product(source) {
    return this.app.evaluate(async ({ BrowserWindow }, source) => {
      const wc = BrowserWindow.getAllWindows()[0]?.contentView.children[0]?.webContents
      return wc && !wc.isLoadingMainFrame() ? wc.executeJavaScript('(' + source + ')()') : null
    }, String(source))
  }
  errorButton(text) {
    return this.tab.locator('main.native-loading > button').filter({ hasText: exact(text) })
  }
  resumeButton() {
    return this.tab
      .locator('header .caption .trailing > button')
      .filter({ hasText: exact(this.run.t.resume) })
  }
  /** Wait for every ag:harness call after `before` to settle on a final screen. */
  async settle(before, timeout = 150000) {
    const record = await until(
      async () => {
        const all = await this.records()
        if (all.length <= before || !all.slice(before).every(entry => entry.settled)) return null
        const { surface } = await this.summary()
        return surface === 'ready' || surface === 'error' ? all.at(-1) : null
      },
      { timeout, what: 'workbench launch to settle' }
    )
    await delay(300)
    return record
  }
  async act(action) {
    const before = (await this.records()).length
    await action()
    return this.settle(before)
  }
  async enter() {
    if (this.run.review)
      await this.tab
        .locator('header .caption .surface-tabs button')
        .filter({ hasText: exact(this.run.t.workspace) })
        .click()
    return this.settle(0)
  }
  async resize(width, height) {
    await this.app.evaluate(
      ({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height),
      [width, height]
    )
    await until(
      async () => {
        const [inner, view] = await Promise.all([this.tab.evaluate(() => innerWidth), this.view()])
        return inner === width && (view.views === 0 || view.bounds.width === width)
      },
      { what: 'window resize' }
    )
    await delay(250)
  }
  async crashed() {
    const exit = (await this.hosts())[this.crashIndex]?.exit
    return exit?.signal === 'SIGKILL' && exit.code === null
  }
  async killHost() {
    this.crashIndex = await this.app.evaluate(({ app }) => {
      const index = app.testHosts.length - 1
      const host = app.testHosts[index]
      if (!host || host.record.exit || !host.record.messages.some(message => message.type === 'ready'))
        return false
      const { child } = host
      if (child.exitCode !== null || child.signalCode !== null || child.killed) return false
      return app.testCrash(child) === index + 1 ? index : false
    })
    if (!Number.isInteger(this.crashIndex)) return false
    this.crashes.push(this.crashIndex + 1)
    return true
  }
  async sendTurn(text) {
    await until(() => this.product(`() => !!document.querySelector(${JSON.stringify(COMPOSER)})`), {
      timeout: 60000,
      what: 'workbench composer'
    })
    await this.product(`() => document.querySelector(${JSON.stringify(COMPOSER)}).focus()`)
    await this.app.evaluate(
      ({ BrowserWindow }, text) =>
        BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(text),
      text
    )
    const send = SEND.map(label => `button[aria-label="${label}"]:enabled`).join(', ')
    await until(() => this.product(`() => !!document.querySelector(${JSON.stringify(send)})`), {
      what: 'send control'
    })
    await this.product(`() => document.querySelector(${JSON.stringify(send)}).click()`)
  }
  async capture(name, { view = false, rect } = {}) {
    const shot = await this.app.evaluate(
      async ({ BrowserWindow }, { view, rect }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const wc = view ? win.contentView.children[0]?.webContents : win.webContents
        if (!wc) return null
        await wc.executeJavaScript('document.fonts.ready.then(() => true)')
        wc.invalidate()
        await (rect ? wc.capturePage(rect) : wc.capturePage())
        await new Promise(done => setTimeout(done, 170))
        const image = await (rect ? wc.capturePage(rect) : wc.capturePage())
        const bitmap = image.toBitmap()
        let varied = false
        for (let i = 4; i + 2 < bitmap.length && !varied; i += 4 * 97)
          varied = bitmap[i] !== bitmap[0] || bitmap[i + 1] !== bitmap[1] || bitmap[i + 2] !== bitmap[2]
        return { png: image.toPNG().toString('base64'), size: image.getSize(), varied }
      },
      { view, rect }
    )
    const { run } = this
    run.check('png.' + name, !!shot && shot.size.width > 0 && shot.size.height > 0 && shot.varied)
    const file = 'recovery-' + run.lang + '-' + name + '.png'
    await writeFile(join(run.out, file), Buffer.from(shot.png, 'base64'))
    run.report.screenshots.push({ file, width: shot.size.width, height: shot.size.height })
  }
  /** Check every recorded boundary value, then close and verify each spawn from its exit event. */
  async close() {
    if (!this.app) return
    const { run } = this
    const app = this.app
    // A failed snapshot must still request cooperative close. Never retry
    // an uncertain close or clear the barrier from a later callback.
    let settled
    try {
      settled = await bounded(
        Promise.allSettled([
          this.records(),
          this.hosts(),
          this.dialogs(),
          app.evaluate(({ app }) => app.testBlocked)
        ]),
        15000,
        'Recovery snapshot timed out'
      )
    } catch {
      settled = []
    }
    this.app = this.tab = undefined
    try {
      const main = await closeElectron(app)
      if (settled.length !== 4 || settled.some(item => item.status !== 'fulfilled'))
        throw new ProbeFailure('snapshot-unconfirmed')
      const [records, hosts, dialogs, blocked] = settled.map(item => item.value)
      if (
        !Array.isArray(records) ||
        !Array.isArray(hosts) ||
        !hosts.length ||
        !Array.isArray(dialogs) ||
        !Number.isInteger(blocked)
      )
        throw new ProbeFailure('snapshot-incomplete')
      run.sessions.push({ records, hosts, dialogs, blocked })
      this.proof.confirm(main, hosts, this.crashes)
      run.unconfirmed = false
    } catch (error) {
      run.report.unconfirmedHosts = null
      run.report.findings.push('host-exit-unconfirmed')
      throw error
    }
  }
}

export function boundaryProblems({ records, hosts, dialogs }) {
  const problems = []
  for (const { args, result, settled } of records) {
    if (!settled) problems.push('unsettled call')
    if (typeof args[0] !== 'boolean' || ![null, true, false].includes(args[1] ?? null))
      problems.push('call arguments')
    if (![null, 'safe', 'reset'].includes(args[2] ?? null)) problems.push('recovery argument')
    if (!result || typeof result !== 'object') {
      problems.push('reply shape')
      continue
    }
    if (!Object.keys(result).every(key => RESULT_KEYS.includes(key))) problems.push('reply keys')
    if (typeof result.ready !== 'boolean') problems.push('reply ready')
    if ('failure' in result && !FAILURES.includes(result.failure)) problems.push('reply failure')
    if ('code' in result && !CODES.includes(result.code)) problems.push('reply code')
    for (const key of ['safe', 'declined'])
      if (key in result && typeof result[key] !== 'boolean') problems.push(key)
    if ('plugins' in result && (!countOk(result.plugins) || result.ready !== true || result.safe === true))
      problems.push('reply plugins')
  }
  for (const host of hosts)
    for (const message of host.messages) {
      if (message.type === 'ready') {
        if (!message.keys.every(key => ['plugins', 'safe', 'type', 'url'].includes(key)))
          problems.push('ready keys')
        if (message.keys.includes('plugins') && (!countOk(message.plugins) || message.safe === true))
          problems.push('ready plugins')
        continue
      }
      if (!message.keys.every(key => ['code', 'reason', 'safe', 'type'].includes(key)))
        problems.push('failed keys')
      if (!HOST_REASONS.includes(message.reason)) problems.push('failed reason')
      if (message.code !== null && !CODES.includes(message.code)) problems.push('failed code')
      if (typeof message.safe !== 'boolean') problems.push('failed safe')
    }
  for (const dialog of dialogs)
    if (dialog.kind !== 'reset') problems.push('unexpected prompt: ' + dialog.kind)
  return problems
}

async function expectError(run, id, { failure, safe, code }) {
  const { shell, t, check } = run
  const screen = await shell.summary()
  const want = expectedScreen(t, failure, safe, code)
  run.scan(id, screen.text, want.notes.at(-1))
  check(id + '.surface', screen.surface === 'error' && screen.heading === t.failed, {
    surface: screen.surface
  })
  check(id + '.advice', screen.advice === want.advice, { failure, safe })
  check(
    id + '.actions',
    same(
      screen.buttons.map(button => button.text),
      want.buttons
    ),
    {
      actions: screen.buttons.map(button => button.text)
    }
  )
  check(
    id + '.enabled',
    screen.buttons.every(button => !button.disabled && !button.spinner)
  )
  check(id + '.reference', same(screen.notes, want.notes), { notes: screen.notes })
  check(id + '.no-status', screen.status === null && screen.resume === null)
  check(id + '.no-workbench', (await shell.view()).views === 0)
  return screen
}
async function expectReady(run, id, { safe }) {
  const { shell, t, check } = run
  const screen = await shell.summary()
  run.scan(id, screen.text)
  check(id + '.surface', screen.surface === 'ready', { surface: screen.surface })
  if (safe) {
    const { status, resume } = screen
    check(
      id + '.status',
      !!status?.shown &&
        status.role === 'status' &&
        status.title === t.pausedHelp &&
        status.ariaLabel === t.paused + ' ' + t.pausedHelp &&
        status.label === t.paused &&
        status.labelShown
    )
    check(id + '.resume', !!resume?.shown && !resume.disabled && resume.title === t.resumeTitle)
  } else check(id + '.no-status', screen.status === null && screen.resume === null)
  const view = await until(
    async () => {
      const current = await shell.view()
      return current.views === 1 && current.shown && !current.loading ? current : null
    },
    { what: 'visible workbench' }
  )
  check(
    id + '.workbench',
    view.isolated &&
      view.bounds.y === Math.round((TITLE_HEIGHT + 1) * view.zoom) &&
      view.bounds.width === view.size[0],
    { isolated: view.isolated, top: view.bounds.y }
  )
  return view
}
function expectCall(run, id, call, { recovery = null, result }) {
  run.check(id + '.call', call.args[0] === true && (call.args[2] ?? null) === recovery, {
    recovery: call.args[2] ?? null
  })
  const failure = typeof call.result?.failure === 'string' ? call.result.failure : null
  run.check(id + '.reply', same(call.result, result), {
    ready: call.result?.ready ?? null,
    failure,
    safe: call.result?.safe ?? null,
    code: CODES.includes(call.result?.code) ? call.result.code : null
  })
}
/** A reply that may add one allowlisted code to a known category. */
function withCode(call, result) {
  return CODES.includes(call.result?.code) ? { ...result, code: call.result.code } : result
}

async function baseline(run) {
  const { shell, t, check } = run
  await shell.launch()
  await shell.tab.getByRole('button', { name: t.signIn, exact: true }).first().click()
  await until(() => shell.tab.evaluate(async () => !!(await window.ag.send({ type: 'state' })).account), {
    what: 'synthetic sign-in'
  })
  await shell.tab.getByRole('button', { name: t.folder, exact: true }).first().click()
  const call = await shell.enter()
  expectCall(run, 'baseline', call, { result: { ready: true, safe: false } })
  await expectReady(run, 'baseline', { safe: false })
  const harness = join(run.data, 'harness')
  const entries = (await readdir(harness)).filter(name => /^[0-9a-f]{64}$/.test(name))
  check('baseline.profile', entries.length === 1)
  run.secrets.push(...secretsOf({ hash: entries[0] }))
  run.profile = join(harness, entries[0], 'profiles', 'desktop')
  check('baseline.manifest', existsSync(join(run.profile, 'package.json')))
  await shell.close()
}

async function mainScenario(run) {
  const { shell, t, check, fixture } = run
  if (run.unconfirmed !== false) throw new ProbeFailure('unsafe profile reuse')
  const seeded = await seedProfile(run.profile, 'main', run.marker, run.coded)
  const unchanged = async id => check(id + '.files', same(await profileFiles(run.profile), seeded.original))
  await shell.launch('main')

  // A fatal startup failure at launch.
  let call = await shell.enter()
  expectCall(run, 'main.launch', call, {
    result: withCode(call, { ready: false, failure: 'plugins', safe: false })
  })
  const pluginCode = call.result.code
  await expectError(run, 'main.launch', { failure: 'plugins', safe: false, code: pluginCode })
  const host = (await shell.hosts()).at(-1)
  check(
    'main.launch.host',
    host.messages.length === 1 &&
      host.messages[0].type === 'failed' &&
      host.messages[0].reason === 'plugins' &&
      host.messages[0].safe === false
  )
  await unchanged('main.launch')
  await shell.capture('main-failure')

  // A one-launch safe start.
  call = await shell.act(() => shell.errorButton(t.pause).click())
  expectCall(run, 'main.pause', call, { recovery: 'safe', result: { ready: true, safe: true } })
  await expectReady(run, 'main.pause', { safe: true })
  check('main.pause.host', same((await shell.hosts()).at(-1).messages.at(-1)?.safe, true))
  await unchanged('main.pause')
  await shell.capture('main-paused-caption', { rect: { x: 0, y: 0, width: 1250, height: TITLE_HEIGHT + 1 } })
  await shell.capture('main-paused-workbench', { view: true })

  // The status and Resume at wide and narrow widths.
  for (const width of WIDTHS) {
    await shell.resize(width, HEIGHT)
    const geometry = await shell.tab.evaluate(captionGeometry, t)
    const view = await shell.view()
    const problems = captionProblems(geometry, t)
    if (
      view.views !== 1 ||
      view.bounds.y < Math.round((geometry?.header.b ?? 0) * view.zoom) - 1 ||
      view.bounds.width !== view.size[0]
    )
      problems.push('workbench over the title bar')
    run.report.layout.push({
      width,
      container: geometry?.container ?? null,
      labelShown: geometry?.status?.labelShown ?? null,
      status: geometry?.status ? { x: geometry.status.x, w: geometry.status.w } : null,
      resume: geometry?.resume ? { x: geometry.resume.x, w: geometry.resume.w } : null,
      caption: geometry ? { x: geometry.caption.x, r: geometry.caption.r } : null,
      controlsArea: geometry?.controlsArea
        ? { x: geometry.controlsArea.x, r: geometry.controlsArea.r }
        : null,
      problems
    })
    // The customer caption must be correct. The internal review build adds the
    // lab tag and group controls, so its placement is reported, not enforced.
    ;(run.review ? run.advise : check)('main.layout.' + width, problems.length === 0, { problems })
    await shell.capture('main-caption-' + width, { rect: { x: 0, y: 0, width, height: TITLE_HEIGHT + 1 } })
  }
  await shell.resize(1250, HEIGHT)

  // Resume must not restart a workbench while it serves a model turn.
  fixture.arm()
  await shell.sendTurn('Recovery-hold')
  await until(() => fixture.chat.held, { timeout: 60000, what: 'held model turn' })
  const hostsBefore = await shell.hosts()
  const viewBefore = await shell.view()
  call = await shell.act(() => shell.resumeButton().click())
  expectCall(run, 'main.resume-busy', call, { result: { ready: false, failure: 'busy' } })
  const busy = await shell.summary()
  run.scan('main.resume-busy', busy.text)
  check(
    'main.resume-busy.status',
    busy.surface === 'ready' &&
      busy.status?.label === t.busy &&
      busy.status.labelShown &&
      busy.status.title === t.pausedHelp &&
      busy.status.ariaLabel === t.busy + ' ' + t.pausedHelp &&
      !!busy.resume &&
      !busy.resume.disabled
  )
  const hostsAfter = await shell.hosts()
  const viewAfter = await shell.view()
  check(
    'main.resume-busy.kept',
    hostsAfter.length === hostsBefore.length &&
      !hostsAfter.at(-1).exit &&
      viewAfter.id === viewBefore.id &&
      viewAfter.shown &&
      fixture.chat.held &&
      fixture.chat.aborted === 0
  )
  const busyGeometry = await shell.tab.evaluate(captionGeometry, t)
  const busyProblems = captionProblems(busyGeometry, t, { busy: true })
  ;(run.review ? run.advise : check)('main.resume-busy.layout', busyProblems.length === 0, {
    problems: busyProblems
  })
  await shell.capture('main-resume-busy', { rect: { x: 0, y: 0, width: 1250, height: TITLE_HEIGHT + 1 } })
  // At a narrow width the visible label is hidden. The accessible name keeps
  // the busy hint; a sighted person sees only the icon and its title.
  await shell.resize(NARROW, HEIGHT)
  const narrowBusy = await shell.tab.evaluate(captionGeometry, t)
  if (!narrowBusy?.status?.labelShown && !narrowBusy?.status?.title?.includes(t.busy))
    run.report.findings.push('busy-hint-hidden-at-narrow-width')
  check('main.resume-busy.narrow-name', narrowBusy?.status?.ariaLabel === t.busy + ' ' + t.pausedHelp, {
    labelShown: narrowBusy?.status?.labelShown ?? null
  })
  await shell.resize(1250, HEIGHT)
  fixture.release()
  await until(() => shell.product(() => document.body.innerText.includes('Recovery-released')), {
    timeout: 60000,
    what: 'finished model turn'
  })
  await fixture.quiet(900)

  // Resume when idle: a normal start, so the pause lasted one launch.
  call = await shell.act(() => shell.resumeButton().click())
  expectCall(run, 'main.resume', call, {
    result: withCode(call, { ready: false, failure: 'plugins', safe: false })
  })
  await expectError(run, 'main.resume', { failure: 'plugins', safe: false, code: call.result.code })
  await unchanged('main.resume')

  // The Host ends while plugins are paused.
  call = await shell.act(() => shell.errorButton(t.pause).click())
  expectCall(run, 'main.pause-again', call, { recovery: 'safe', result: { ready: true, safe: true } })
  await expectReady(run, 'main.pause-again', { safe: true })
  let calls = (await shell.records()).length
  check('main.crash-paused.kill', await shell.killHost())
  await until(async () => (await shell.summary()).surface === 'error', { what: 'error after Host exit' })
  await delay(300)
  await expectError(run, 'main.crash-paused', { failure: 'exited', safe: true })
  check('main.crash-paused.no-call', (await shell.records()).length === calls)
  check('main.crash-paused.exit', await shell.crashed())
  await shell.capture('main-host-exit-paused')
  call = await shell.act(() => shell.errorButton(t.reopen).click())
  expectCall(run, 'main.reopen', call, {
    result: withCode(call, { ready: false, failure: 'plugins', safe: false })
  })
  const reopenCode = call.result.code
  await expectError(run, 'main.reopen', { failure: 'plugins', safe: false, code: reopenCode })
  await unchanged('main.reopen')

  // The reset asks first. Cancel keeps everything.
  const prompts = async () => (await shell.dialogs()).filter(dialog => dialog.kind === 'reset')
  const consent = async count => {
    await shell.errorButton(t.reset).click()
    return until(
      async () => {
        const all = await prompts()
        return all.length > count && all.at(-1).answer === null ? all.at(-1) : null
      },
      { what: 'reset consent' }
    )
  }
  const hostCount = (await shell.hosts()).length
  calls = (await shell.records()).length
  const prompt = await consent((await prompts()).length)
  check(
    'main.consent.prompt',
    prompt.parented &&
      prompt.type === 'warning' &&
      prompt.title === 'AG_>' &&
      prompt.message === t.consent &&
      prompt.detail === t.consentDetail &&
      same(prompt.buttons, [t.cancel, t.confirm]) &&
      prompt.defaultId === 0 &&
      prompt.cancelId === 0 &&
      prompt.noLink === true
  )
  const waiting = await shell.summary()
  check(
    'main.consent.waiting',
    waiting.surface === 'error' &&
      waiting.buttons.length === 4 &&
      waiting.buttons.every(button => button.disabled) &&
      !!waiting.buttons.find(button => button.text === t.reset)?.spinner
  )
  await shell.capture('main-reset-consent')
  await shell.app.evaluate(({ app }) => app.answerReset(0))
  call = await shell.settle(calls)
  expectCall(run, 'main.cancel', call, { recovery: 'reset', result: { ready: false, declined: true } })
  await expectError(run, 'main.cancel', { failure: 'plugins', safe: false, code: reopenCode })
  check('main.cancel.no-host', (await shell.hosts()).length === hostCount)
  await unchanged('main.cancel')

  // Consent. A read-only manifest stops the rewrite: a bounded storage code,
  // and the original patch is already in its backup.
  const confirm = async id => {
    const count = (await prompts()).length
    const before = (await shell.records()).length
    await consent(count)
    await shell.app.evaluate(({ app }) => app.answerReset(1))
    const during = await until(
      async () => {
        const screen = await shell.summary()
        return screen.surface !== 'error' || screen.buttons.every(button => button.disabled) ? screen : null
      },
      { timeout: 4000, interval: 40, what: 'reset progress' }
    ).catch(() => null)
    if (!(during?.surface === 'error' && during.buttons.every(button => button.disabled)))
      run.report.findings.push(id + '-progress-not-observed')
    return shell.settle(before)
  }
  if (run.coded) {
    call = await confirm('main.reset-blocked')
    expectCall(run, 'main.reset-blocked', call, {
      recovery: 'reset',
      result: { ready: false, failure: 'storage', safe: false, code: STORAGE_CODE }
    })
    await expectError(run, 'main.reset-blocked', { failure: 'storage', safe: false, code: STORAGE_CODE })
    const files = await profileFiles(run.profile)
    const backups = Object.keys(files).filter(name => BACKUP.test(name))
    check(
      'main.reset-blocked.backup',
      backups.length === 1 &&
        files[backups[0]] === seeded.patch &&
        files['package.json'] === seeded.original['package.json'] &&
        existsSync(join(seeded.pkg, 'index.mjs'))
    )
    await shell.capture('main-reset-blocked')
    // The person restores write access and reopens.
    await chmod(join(run.profile, 'package.json'), 0o644)
    call = await shell.act(() => shell.errorButton(t.reopen).click())
    expectCall(run, 'main.after-blocked', call, {
      result: withCode(call, { ready: false, failure: 'plugins', safe: false })
    })
    await expectError(run, 'main.after-blocked', { failure: 'plugins', safe: false, code: call.result.code })
  }
  call = await confirm('main.reset')
  expectCall(run, 'main.reset', call, { recovery: 'reset', result: { ready: true, safe: false } })
  await expectReady(run, 'main.reset', { safe: false })
  const files = await profileFiles(run.profile)
  const backups = Object.keys(files).filter(name => BACKUP.test(name))
  const manifest = JSON.parse(files['package.json'])
  check(
    'main.reset.backup',
    backups.length >= 1 &&
      backups.length <= (run.coded ? 2 : 1) &&
      backups.filter(name => files[name] === seeded.patch).length === 1
  )
  check(
    'main.reset.manifest',
    same(manifest.dsh?.profile?.bundles, DEFAULT_BUNDLES) &&
      same(manifest.dependencies, seeded.manifest.dependencies) &&
      existsSync(join(seeded.pkg, 'index.mjs'))
  )
  await shell.capture('main-reset-workbench', { view: true })

  // The Host ends after a normal start. The reset persists.
  calls = (await shell.records()).length
  check('main.crash.kill', await shell.killHost())
  await until(async () => (await shell.summary()).surface === 'error', { what: 'error after Host exit' })
  await delay(300)
  await expectError(run, 'main.crash', { failure: 'exited', safe: false })
  check('main.crash.no-call', (await shell.records()).length === calls)
  check('main.crash.exit', await shell.crashed())
  await shell.capture('main-host-exit')
  call = await shell.act(() => shell.errorButton(t.reopen).click())
  expectCall(run, 'main.recovered', call, { result: { ready: true, safe: false } })
  await expectReady(run, 'main.recovered', { safe: false })
  check('main.recovered.files', same(await profileFiles(run.profile), files))
  await shell.close()
}

async function profileScenario(run) {
  const { shell, t, check } = run
  if (run.unconfirmed !== false) throw new ProbeFailure('unsafe profile reuse')
  const seeded = await seedProfile(run.profile, 'profile', run.marker)
  await shell.launch('profile')
  let call = await shell.enter()
  expectCall(run, 'profile.launch', call, {
    result: withCode(call, { ready: false, failure: 'profile', safe: false })
  })
  await expectError(run, 'profile.launch', { failure: 'profile', safe: false, code: call.result.code })
  const host = (await shell.hosts()).at(-1)
  check('profile.launch.host', host.messages.length === 1 && host.messages[0].reason === 'profile')
  await shell.capture('profile-failure')
  call = await shell.act(() => shell.errorButton(t.pause).click())
  expectCall(run, 'profile.pause', call, { recovery: 'safe', result: { ready: true, safe: true } })
  await expectReady(run, 'profile.pause', { safe: true })
  check('profile.pause.files', same(await profileFiles(run.profile), seeded.original))
  await shell.close()
}

async function exitScenario(run) {
  const { shell, t, check } = run
  if (run.unconfirmed !== false) throw new ProbeFailure('unsafe profile reuse')
  const seeded = await seedProfile(run.profile, 'exit', run.marker)
  await shell.launch('exit')
  let call = await shell.enter()
  expectCall(run, 'exit.launch', call, { result: { ready: false, failure: 'exited', safe: false } })
  await expectError(run, 'exit.launch', { failure: 'exited', safe: false })
  const host = (await shell.hosts()).at(-1)
  check('exit.launch.host', host.messages.length === 0 && host.exit?.code === 7)
  await shell.capture('exit-failure')
  call = await shell.act(() => shell.errorButton(t.pause).click())
  expectCall(run, 'exit.pause', call, { recovery: 'safe', result: { ready: true, safe: true } })
  await expectReady(run, 'exit.pause', { safe: true })
  check('exit.pause.files', same(await profileFiles(run.profile), seeded.original))
  await shell.close()
}

async function runLanguage(lang, setup) {
  const t = texts(lang)
  const home = await mkdtemp(join(temp, 'ag-recovery-'))
  const data = join(home, 'profile')
  const folder = join(home, 'Recovery lab')
  const marker = 'ag-private-' + randomBytes(8).toString('hex')
  const report = {
    language: lang,
    passed: false,
    scenarios: {},
    checks: [],
    layout: [],
    screenshots: [],
    findings: [],
    unconfirmedHosts: 0
  }
  const run = { ...setup, lang, t, home, data, folder, marker, report, console: [], sessions: [] }
  run.check = (id, ok, observed) => {
    report.checks.push({ id, ok: !!ok, ...(observed === undefined ? {} : { observed }) })
    if (!ok) throw new ProbeFailure(id)
  }
  // Advisory checks are reported as findings and do not stop a scenario.
  run.advise = (id, ok, observed) => {
    report.checks.push({ id, ok: !!ok, advisory: true, ...(observed === undefined ? {} : { observed }) })
    if (!ok) report.findings.push(id)
  }
  let fixture
  try {
    for (const dir of [data, folder]) await mkdir(dir, { recursive: true })
    await writeFile(join(data, 'ag-language'), lang)
    await writeFile(join(folder, 'notes.md'), '# Recovery lab\n')
    fixture = run.fixture = await startFixture(lang, setup.grant, setup.listenLocal)
    run.secrets = secretsOf({
      marker,
      home,
      access: fixture.account.access_token,
      refresh: fixture.account.refresh_token
    })
    // Shell text, replies and logs may hold only the bounded reference.
    run.scan = (id, text, reference = '') => {
      const outside = reference ? String(text).split(reference).join('\n') : text
      const found = leaksIn(outside, run.secrets)
      run.check(id + '.redacted', found.length === 0, { found })
    }
    const guard = join(home, 'offline.mjs')
    run.guard = pathToFileURL(guard).href
    await writeFile(guard, OFFLINE_GUARD, { flag: 'wx' })
    const file = join(home, 'main.cjs')
    await writeFile(
      file,
      wrapperFile({
        journal: join(import.meta.dirname, 'host-journal.cjs'),
        packaged: setup.packaged,
        resources: setup.resources,
        production: !setup.review,
        home,
        data,
        folder,
        source: setup.source,
        resetMessages: [texts('zh').consent, texts('en').consent]
      })
    )
    run.options = { ...setup.launchOptions(home, data, fixture.origin), args: [...setup.args(data), file] }
    run.shell = new Shell(run)
    await baseline(run)
    for (const name of setup.scenarios) {
      if (run.unconfirmed !== false) break
      const scenario = { main: mainScenario, profile: profileScenario, exit: exitScenario }[name]
      const started = Date.now()
      try {
        await scenario(run)
        report.scenarios[name] = { passed: true, seconds: Math.round((Date.now() - started) / 1000) }
        console.log('recovery-ui', lang, name, 'passed')
      } catch (error) {
        report.scenarios[name] = { passed: false, ...describe(error, run.secrets) }
        console.log('recovery-ui', lang, name, 'failed', report.scenarios[name].check)
        if (run.shell.app) {
          await run.shell.capture('failure-' + name).catch(() => {})
          const screen = await run.shell.summary().catch(() => null)
          if (screen && leaksIn(screen.text, run.secrets).length === 0)
            report.scenarios[name].screen = {
              surface: screen.surface,
              advice: screen.advice,
              actions: screen.buttons.map(button => button.text),
              notes: screen.notes
            }
        }
        await run.shell.close()
      }
    }
  } catch (error) {
    report.scenarios.setup = { passed: false, ...describe(error, run.secrets ?? secretsOf({ marker, home })) }
    console.log('recovery-ui', lang, 'setup failed', report.scenarios.setup.check)
    await run.shell?.capture('failure-setup').catch(() => {})
    await run.shell?.close().catch(() => report.findings.push('shutdown-unconfirmed'))
  } finally {
    try {
      await fixture?.close()
    } catch {
      run.unconfirmed = true
      report.findings.push('fixture-shutdown-unconfirmed')
    }
    const problems = run.sessions.flatMap(session => boundaryProblems(session))
    const leaked = run.secrets
      ? [
          ...run.sessions.flatMap(session =>
            leaksIn(JSON.stringify([session.records, session.hosts]), run.secrets, { codes: false })
          ),
          ...run.console.flatMap(line => leaksIn(line, run.secrets, { patterns: false }))
        ]
      : []
    report.boundary = { problems: [...new Set(problems)], leaks: [...new Set(leaked)] }
    report.console = { errors: run.console.length }
    report.blocked = run.sessions.reduce((sum, session) => sum + (session.blocked || 0), 0)
    report.hosts = run.sessions.reduce((sum, session) => sum + session.hosts.length, 0)
    if (report.blocked) report.findings.push('blocked-non-loopback-requests')
    report.findings = [...new Set(report.findings)]
    report.exitConfirmed = !process.exitCode && run.unconfirmed === false && run.sessions.length > 0
    if (!report.exitConfirmed) report.unconfirmedHosts = null
    report.passed =
      report.exitConfirmed &&
      report.blocked === 0 &&
      Object.values(report.scenarios).length === setup.scenarios.length &&
      Object.values(report.scenarios).every(scenario => scenario.passed) &&
      problems.length === 0 &&
      leaked.length === 0
    let text = JSON.stringify(report, null, 2) + '\n'
    const stray = run.secrets ? leaksIn(text, run.secrets, { patterns: false }) : []
    if (stray.length) {
      report.passed = false
      text = redact(text, run.secrets)
    }
    if (report.exitConfirmed) {
      await chmod(join(run.profile ?? home, 'package.json'), 0o644).catch(() => {})
      const path = await realpath(home)
      assert.ok(
        dirname(path) === temp && /^ag-recovery-[A-Za-z0-9]{6}$/.test(basename(path)),
        'Invalid probe path'
      )
      await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
    await writeFile(join(setup.out, 'recovery-ui-' + lang + '.json'), text, { flag: 'wx' })
  }
  return report
}

async function live() {
  const languages = (option('lang') ?? 'zh,en').split(',')
  const scenarios = (option('scenario') ?? 'main,profile,exit').split(',')
  assert.ok(languages.length && languages.every(lang => ['zh', 'en'].includes(lang)), '--lang')
  assert.ok(
    scenarios.length && scenarios.every(name => ['main', 'profile', 'exit'].includes(name)),
    '--scenario'
  )
  const packaged = flag('asar')
  const review = flag('review')
  assert.ok(!(packaged && review), '--asar runs the customer entry')
  const executablePath = mac
    ? process.env.AG_QA_ELECTRON
    : join(root, 'node_modules/electron/dist/electron.exe')
  if (mac) {
    // Never launch the foreground app in an unattended test. Check both keys
    // in the separate QA bundle before Electron or the OS can display it.
    assert.ok(executablePath?.endsWith('/AG Capture.app/Contents/MacOS/Electron'))
    const info = join(dirname(executablePath), '..', 'Info.plist')
    for (const key of ['LSUIElement', 'LSBackgroundOnly'])
      assert.equal(
        execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', info], {
          encoding: 'utf8'
        }).trim(),
        'true'
      )
    assert.ok(process.env.AG_SHIPPED && process.env.AG_MAC_NODE)
  }
  const resources = packaged ? dirname(process.env.AG_SHIPPED ?? '') : null
  if (packaged) {
    assert.ok(process.env.AG_SHIPPED, '--asar needs AG_SHIPPED=<resources>/runtime')
    assert.equal(await realpath(resources), resources)
    assert.equal(basename(resources).toLowerCase(), 'resources')
  }
  const source = pathToFileURL(
    join(
      packaged ? join(resources, 'app.asar') : join(root, 'dist'),
      'main',
      review ? 'review.mjs' : 'index.mjs'
    )
  ).href
  const out = resolve(option('out') ?? join(root, '.tmp-native', 'recovery-ui'))
  const inside = (base, dir) => {
    const path = relative(base, dir)
    return !!path && !path.startsWith('..') && !isAbsolute(path)
  }
  assert.ok(
    [root, dirname(root)].some(base => inside(base, out) && /^\.tmp-[^\\/]+/.test(relative(base, out))) ||
      inside(temp, out),
    'PNG files and reports go only to an ignored .tmp-* folder or the system temp folder'
  )
  await mkdir(out, { recursive: true })
  const coded = !flag('no-coded') && process.getuid?.() !== 0
  const { _electron: electron } = (await import('./owned-playwright.cjs')).default
  const { grant } = await import(pathToFileURL(join(root, 'tests', 'fixture.ts')).href)
  const { listenLocal } = await import(pathToFileURL(join(root, 'src', 'main', 'loopback.ts')).href)
  const setup = {
    electron,
    grant,
    listenLocal,
    scenarios,
    packaged,
    review,
    resources,
    source,
    out,
    coded,
    args: data => [
      '--user-data-dir=' + data,
      '--disable-background-networking',
      ...(mac
        ? [
            '--noerrdialogs',
            '--use-mock-keychain',
            '--disable-breakpad',
            '--disable-crash-reporter',
            '--mute-audio',
            '--disable-renderer-backgrounding',
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows'
          ]
        : [])
    ],
    launchOptions(home, data, origin) {
      const env = {
        AG_REVIEW_ORIGIN: origin,
        HOME: home,
        USERPROFILE: home,
        TEMP: home,
        TMP: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        ...(mac
          ? {
              CFFIXED_USER_HOME: home,
              TMPDIR: home + '/',
              LANG: 'en_US.UTF-8',
              AG_MAC_NODE: process.env.AG_MAC_NODE
            }
          : {})
      }
      if (process.env.AG_SHIPPED && review) env.AG_SHIPPED = process.env.AG_SHIPPED
      for (const key of [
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
        if (process.env[key]) env[key] = process.env[key]
      return { env, executablePath, timeout: 30000 }
    }
  }
  const reports = []
  for (const lang of languages) {
    const report = await runLanguage(lang, setup)
    reports.push(report)
    if (!report.exitConfirmed) break
  }
  const summary = {
    probe: 'recovery-ui',
    platform: process.platform,
    arch: process.arch,
    versions: reports.find(report => report.versions)?.versions ?? null,
    entry: review ? 'review' : 'customer',
    packaged,
    coded,
    storageCode: coded ? STORAGE_CODE : null,
    passed:
      !process.exitCode && reports.length === languages.length && reports.every(report => report.passed),
    languages: Object.fromEntries(
      reports.map(report => [
        report.language,
        {
          passed: report.passed,
          checks: report.checks.length,
          failed: Object.entries(report.scenarios)
            .filter(([, scenario]) => !scenario.passed)
            .map(([name, scenario]) => name + ':' + scenario.check),
          findings: report.findings,
          screenshots: report.screenshots.length
        }
      ])
    )
  }
  await writeFile(join(out, 'recovery-ui.json'), JSON.stringify(summary, null, 2) + '\n')
  console.log(JSON.stringify(summary))
  if (!summary.passed) process.exitCode = 1
}

/** Offline checks: copy, wrapper syntax, the layout and leak rules, and the seeds against pinned DSH. */
async function runSelfTest() {
  const results = {}
  for (const lang of ['zh', 'en']) {
    const t = texts(lang)
    for (const [failure, safe] of [
      ['plugins', false],
      ['profile', false],
      ['storage', false],
      ['exited', false],
      ['exited', true],
      ['profile', true]
    ])
      assert.ok(expectedScreen(t, failure, safe).advice, failure)
    for (const key of ['pausedHelp', 'failedPlugins', 'failedPluginsHelp']) assert.ok(t[key], key)
    // The reset restores a profile selection. Home settings and links can still apply.
    assert.equal(t.reset, lang === 'zh' ? '重置工作台插件设置…' : 'Reset workspace plugin settings…')
    assert.equal(t.consent, lang === 'zh' ? '重置工作台插件设置？' : 'Reset workspace plugin settings?')
    assert.equal(t.confirm, lang === 'zh' ? '重置并重新打开' : 'Reset and reopen')
    assert.match(
      t.consentDetail,
      lang === 'zh'
        ? /如有.*备份.*默认插件组合.*尝试正常启动/
        : /if present.*backup.*default plugin selection.*tries to reopen normally/
    )
    assert.match(
      t.consentDetail,
      lang === 'zh'
        ? /手写配置仍可能生效.*已链接的技能和 MCP 服务器.*各自的开关设置.*已启用的仍可能运行/
        : /Manual settings.*may still apply.*Each linked skill and MCP server.*own setting.*may run if enabled/
    )
    for (const text of [t.consentDetail, t.advice.plugins, t.advice.profile, t.advice.retriedProfile]) {
      assert.ok(text.includes('cordis.patch.yml'))
      assert.ok(text.includes(lang === 'zh' ? 'DSH 主目录' : 'DSH home'))
    }
  }
  // The shell shows the same copy the live checks expect.
  const shellSource = readFileSync(join(root, 'src', 'ui', 'App.vue'), 'utf8')
  for (const zh of [
    texts('zh').reset,
    texts('zh').pauseNote,
    PAUSED_HELP,
    FAILED_PLUGINS_HELP,
    '未能启动的插件：',
    '插件已暂停',
    '任务完成后再恢复插件'
  ])
    assert.ok(shellSource.includes(zh), 'App.vue no longer shows ' + zh)
  // The status names the linked tools a paused launch holds, and keeps their links.
  assert.match(texts('zh').pausedHelp, /已链接的技能、MCP 服务器和经它们提供的网页搜索.*链接和设置都会保留/)
  assert.match(
    texts('en').pausedHelp,
    /linked skills and MCP servers, including web search.*Links and settings/
  )
  results.copy = 'zh and en'

  for (const production of [true, false])
    for (const packaged of [false, true])
      new vm.Script(
        wrapperFile({
          packaged,
          production,
          resources: '/fixture/resources',
          home: '/fixture/home',
          data: '/fixture/home/profile',
          folder: '/fixture/home/Recovery lab',
          guard: 'file:///fixture/home/offline.mjs',
          source: 'file:///fixture/main/index.mjs',
          resetMessages: [texts('zh').consent, texts('en').consent]
        }),
        { filename: 'recovery-wrapper.cjs' }
      )
  results.wrapper = 'compiles'

  const t = texts('en')
  const control = (name, x, w) => ({ name, x, r: x + w, y: 8, b: 42, w, h: 34 })
  const geometry = (width, change = {}) => {
    const status = {
      ...control('span.row', width - 400, 120),
      shown: true,
      role: 'status',
      title: t.pausedHelp,
      ariaLabel: t.paused + ' ' + t.pausedHelp
    }
    const resume = { ...control('button.border', width - 270, 110), shown: true, title: t.resumeTitle }
    const base = {
      platform: 'win32',
      viewport: width,
      container: width,
      header: { x: 0, y: 0, r: width, b: 51, w: width, h: 51 },
      caption: { x: 0, y: 0, r: width - 145, b: 50, w: width - 145, h: 50 },
      controlsArea: { x: 0, y: 0, r: width - 145, b: 50, w: width - 145, h: 50 },
      status: { ...status, label: t.paused, labelShown: width > NARROW, hit: true },
      resume: { ...resume, disabled: false, clipped: false, hit: true },
      controls: [control('svg.caption-mark', 16, 30), status, resume]
    }
    return { ...base, ...change }
  }
  assert.deepEqual(captionProblems(geometry(1250), t, { platform: 'win32' }), [])
  assert.deepEqual(captionProblems(geometry(990), t, { platform: 'win32' }), [])
  assert.ok(
    captionProblems(geometry(990, { status: { ...geometry(990).status, labelShown: true } }), t).length
  )
  const overlapping = geometry(1250)
  overlapping.controls[2] = { ...overlapping.controls[2], x: overlapping.controls[1].x + 10 }
  assert.ok(captionProblems(overlapping, t, { platform: 'win32' }).some(p => p.startsWith('overlap')))
  const outside = geometry(1250)
  outside.controls[2] = { ...outside.controls[2], r: outside.caption.r + 20 }
  assert.ok(captionProblems(outside, t, { platform: 'win32' }).some(p => p.startsWith('outside caption')))
  const covered = geometry(1250, { caption: { ...geometry(1250).caption, r: 1200 } })
  assert.ok(captionProblems(covered, t, { platform: 'win32' }).includes('under the window controls'))
  assert.ok(captionProblems(geometry(1250), t, { platform: 'darwin' }).includes('under the window buttons'))
  assert.ok(captionProblems(geometry(1250), t, { busy: true }).includes('status label text'))
  assert.ok(captionProblems(geometry(1250), t, { busy: true }).includes('status accessible name'))
  const status = geometry(1250).status
  for (const [change, problem] of [
    [{ title: t.paused }, 'status title'],
    [{ ariaLabel: t.paused }, 'status accessible name'],
    [{ ariaLabel: null }, 'status accessible name']
  ])
    assert.ok(
      captionProblems(geometry(1250, { status: { ...status, ...change } }), t, {
        platform: 'win32'
      }).includes(problem),
      problem
    )
  const busyStatus = { ...status, label: t.busy, ariaLabel: t.busy + ' ' + t.pausedHelp }
  assert.deepEqual(captionProblems(geometry(1250, { status: busyStatus }), t, { busy: true }), [])
  assert.ok(captionProblems(null, t).length)
  results.layout = 'rules'

  // Only a capped count of added plugins that did not start may cross.
  const reply = (result, args = [true, null, null]) => ({ args, result, settled: true })
  const ready = (extra = {}) => ({
    type: 'ready',
    keys: ['type', 'url', ...Object.keys(extra)].sort(),
    safe: null,
    plugins: null,
    ...extra
  })
  const boundary = (records, messages = []) =>
    boundaryProblems({ records, hosts: [{ messages, exit: null }], dialogs: [] })
  assert.deepEqual(boundary([reply({ ready: true, safe: false, plugins: 3 })], [ready({ plugins: 3 })]), [])
  assert.deepEqual(boundary([reply({ ready: true, safe: false, plugins: 99 })], [ready({ plugins: 99 })]), [])
  for (const plugins of [0, 100, -1, 1.5, '2', null])
    assert.ok(
      boundary([reply({ ready: true, safe: false, plugins })]).includes('reply plugins'),
      String(plugins)
    )
  assert.ok(boundary([reply({ ready: true, safe: true, plugins: 1 })]).includes('reply plugins'))
  assert.ok(boundary([reply({ ready: false, failure: 'plugins', plugins: 1 })]).includes('reply plugins'))
  assert.ok(boundary([], [ready({ plugins: 150 })]).includes('ready plugins'))
  assert.ok(boundary([], [ready({ safe: true, plugins: 2 })]).includes('ready plugins'))
  assert.ok(boundary([], [ready({ name: '@example/x' })]).includes('ready keys'))
  assert.ok(boundary([reply({ ready: true, safe: false, path: 'x' })]).includes('reply keys'))
  results.boundary = 'rules'

  const secrets = secretsOf({ marker: 'ag-private-0123456789abcdef', home: join(temp, 'ag-recovery-AbC123') })
  assert.deepEqual(leaksIn('Reference: plugins', secrets), [])
  assert.ok(leaksIn('storage · EPERM', secrets).includes('code'))
  assert.ok(leaksIn('failed: ag-private-0123456789ABCDEF', secrets).includes('marker'))
  assert.ok(
    leaksIn('at ' + join(temp, 'ag-recovery-AbC123', 'x').replaceAll('\\', '/'), secrets).includes('home')
  )
  assert.ok(leaksIn('Error: x\n    at y (z.mjs:1:1)', secrets).includes('stack'))
  assert.ok(leaksIn('cannot load @example/ag-broken-bundle', secrets).includes('bundle'))
  assert.ok(leaksIn('YAMLException: unclosed flow sequence', secrets).includes('yaml'))
  assert.ok(!redact('ag-private-0123456789abcdef', secrets).includes('ag-private'))
  results.redaction = 'rules'

  // Seeds against the pinned DSH facilities and the Host's recovery module.
  const runtime = resolve(option('runtime') ?? join(root, 'runtime'))
  const recovery = await import(pathToFileURL(join(runtime, 'startup-recovery.mjs')).href)
  const require = createRequire(join(root, 'package.json'))
  const load = async name => import(pathToFileURL(require.resolve(name)).href)
  const boot = await load('@deepseek-ai/dsh-app-boot')
  const { PROFILE_TEMPLATES } = await load('@deepseek-ai/dsh-official-bundles')
  assert.deepEqual(PROFILE_TEMPLATES.web.bundles, DEFAULT_BUNDLES)
  // The same facilities the Host passes, including the off-switch carry-over.
  const dsh = {
    initProfile: boot.initProfile,
    loadProfileDirectory: boot.loadProfileDirectory,
    sanitizeProfile: boot.sanitizeProfile,
    loadOptionalPatches: boot.loadOptionalPatches,
    composeEntries: boot.composeEntries
  }
  const hostSource = readFileSync(join(runtime, 'host.mjs'), 'utf8')
  for (const name of Object.keys(dsh))
    assert.ok(hostSource.includes(name), 'host.mjs no longer passes ' + name)
  const installAnchor = require.resolve('@deepseek-ai/dsh/package.json')
  const work = await mkdtemp(join(temp, 'ag-recovery-'))
  const marker = 'ag-private-' + randomBytes(8).toString('hex')
  const private_ = secretsOf({ marker, home: work })
  const attempt = (dir, mode) => {
    try {
      const profile = recovery.prepareProfile(dsh, {
        dir,
        installAnchor,
        bundles: DEFAULT_BUNDLES,
        recovery: mode
      })
      return {
        ok: true,
        layers: profile.layers.map(layer => layer.packageName),
        patches: profile.patches.length
      }
    } catch (error) {
      const report = recovery.failureReport('profile', error)
      assert.deepEqual(leaksIn(JSON.stringify(report), private_, { codes: false }), [])
      return { ok: false, report }
    }
  }
  const coded = process.getuid?.() !== 0
  try {
    assert.ok(vm.SourceTextModule, 'Self-test needs the Node VM modules flag')
    new vm.SourceTextModule(OFFLINE_GUARD) // parse only, without loading imports
    results.guard = 'parses'
    const profile = kind => join(work, kind, 'profiles', 'desktop')
    let seeded = await seedProfile(profile('main'), 'main', marker, coded)
    assert.deepEqual(attempt(seeded.dir).layers, [...DEFAULT_BUNDLES, BUNDLE])
    assert.deepEqual(attempt(seeded.dir, 'safe'), { ok: true, layers: DEFAULT_BUNDLES, patches: 0 })
    assert.deepEqual(await profileFiles(seeded.dir), seeded.original)
    if (coded) {
      assert.deepEqual(attempt(seeded.dir, 'reset').report, {
        type: 'failed',
        reason: 'storage',
        safe: false,
        code: STORAGE_CODE
      })
      const blocked = await profileFiles(seeded.dir)
      const kept = Object.keys(blocked).filter(name => BACKUP.test(name))
      assert.equal(kept.length, 1)
      assert.equal(blocked[kept[0]], seeded.patch)
      assert.equal(blocked['package.json'], seeded.original['package.json'])
      await chmod(join(seeded.dir, 'package.json'), 0o644)
      assert.ok(attempt(seeded.dir).ok)
    }
    assert.deepEqual(attempt(seeded.dir, 'reset'), { ok: true, layers: DEFAULT_BUNDLES, patches: 0 })
    let files = await profileFiles(seeded.dir)
    const backups = Object.keys(files).filter(name => BACKUP.test(name))
    assert.ok(backups.length >= 1 && backups.length <= (coded ? 2 : 1))
    assert.equal(backups.filter(name => files[name] === seeded.patch).length, 1)
    const manifest = JSON.parse(files['package.json'])
    assert.deepEqual(manifest.dsh.profile.bundles, DEFAULT_BUNDLES)
    assert.deepEqual(manifest.dependencies, seeded.manifest.dependencies)
    assert.ok(existsSync(join(seeded.pkg, 'index.mjs')))
    assert.ok(attempt(seeded.dir).ok)
    results.main = { coded, storageCode: coded ? STORAGE_CODE : null, backups: backups.length }

    seeded = await seedProfile(profile('profile'), 'profile', marker)
    assert.deepEqual(attempt(seeded.dir).report, { type: 'failed', reason: 'profile', safe: false })
    assert.deepEqual(attempt(seeded.dir, 'safe'), { ok: true, layers: DEFAULT_BUNDLES, patches: 0 })
    assert.deepEqual(await profileFiles(seeded.dir), seeded.original)
    assert.ok(attempt(seeded.dir, 'reset').ok)
    files = await profileFiles(seeded.dir)
    assert.equal(
      Object.keys(files).filter(name => BACKUP.test(name) && files[name] === seeded.patch).length,
      1
    )
    results.profile = 'profile'

    seeded = await seedProfile(profile('exit'), 'exit', marker)
    assert.deepEqual(attempt(seeded.dir).layers, [...DEFAULT_BUNDLES, BUNDLE])
    assert.deepEqual(attempt(seeded.dir, 'safe'), { ok: true, layers: DEFAULT_BUNDLES, patches: 0 })
    assert.deepEqual(await profileFiles(seeded.dir), seeded.original)
    results.exit = 'loads; exits on import in the Host'
  } finally {
    for (const kind of Object.keys(ROWS))
      await chmod(join(work, kind, 'profiles', 'desktop', 'package.json'), 0o644).catch(() => {})
    const path = await realpath(work)
    assert.ok(
      dirname(path) === temp && /^ag-recovery-[A-Za-z0-9]{6}$/.test(basename(path)),
      'Invalid probe path'
    )
    await rm(path, { recursive: true, force: true, maxRetries: 5 })
  }
  console.log(JSON.stringify({ probe: 'recovery-ui', selfTest: true, passed: true, results }))
}

// Other lab scripts may import the page and layout helpers above.
if (import.meta.main) await (selfTest ? runSelfTest() : live())
