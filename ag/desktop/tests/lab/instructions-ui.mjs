// Hidden Electron smoke test of Settings → Global instructions, in Chinese
// and English: preview and cancel, show source, link, source change and
// review, pause and resume, unlink, and the notices for a file AG did not
// write and a copy AG could not remove (Windows).
//
// The page is the real pane (src/native/instructions.mjs) on the React that
// DSH ships, with AG's own stylesheets. Electron's main process runs the real
// managers and consent text (instructions-ui-main.mjs). Each run has a
// synthetic home and profile, scripted native dialogs and no network; the
// window is never shown or focused. No full build is needed.
//
//   node --test tests/lab/instructions-ui.mjs
//   macOS: only inside the hidden QA bundle from scripts/test-mac.mjs (AG_QA_ELECTRON)
import { waitChild } from './owned-process.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { QA_SWITCHES, hiddenElectron, privateAccount } from './hidden-electron.mjs'

const root = resolve(import.meta.dirname, '../..')
const output = join(root, '.tmp-native')
const mac = process.platform === 'darwin'
// Checked before anything starts. Windows keeps the stock electron.exe.
const electron = mac ? hiddenElectron() : createRequire(import.meta.url)('electron')
const read = name => readFile(resolve(root, name), 'utf8')

// The same AG tokens identity.mjs puts in front of the native sheets.
async function sheet() {
  const source =
    (await read('../frontend/src/styles/goblin.css')) +
    '\n' +
    (await read('../frontend/src/styles/ag-system.css'))
  const tokens = [
    'font',
    'paper',
    'ink',
    'zone-apps',
    'zone-connect',
    'tint-apps',
    'good-ink',
    'crit-ink',
    'live'
  ].map(token => {
    const row = source.split('\n').find(line => line.trimStart().startsWith('--ag-' + token + ':'))
    assert.ok(row, token)
    return row.trim().split(';')[0] + ';'
  })
  return [
    ':root{' + tokens.join('') + '}',
    await read('src/strike.css'),
    await read('src/native/identity.css'),
    await read('src/native/tools.css'),
    'body{margin:0;padding:24px;background:var(--ag-paper);color:var(--ag-ink);font:14px/1.5 var(--ag-font)}',
    '#root{max-width:760px}'
  ].join('\n')
}
async function page() {
  const react = join(root, 'node_modules/@deepseek-ai/dsh-client-ui-react/lib')
  const chunks = await Promise.all(
    ['rolldown-runtime', 'react', 'react-dom', 'react-dom-client'].map(name =>
      readFile(join(react, 'client.' + name + '.js'), 'utf8')
    )
  )
  const pane = await build({
    stdin: {
      contents: [
        "import { installInstructions } from './src/native/instructions.mjs'",
        "import { setLanguage } from './src/i18n.ts'",
        'window.agPane = { installInstructions, setLanguage }'
      ].join('\n'),
      resolveDir: root,
      loader: 'js'
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2023',
    charset: 'utf8',
    write: false
  })
  // DSH's module table, reduced to the four React chunks this page loads.
  const loader = `(() => {
    const chunks = new Map(), done = new Map()
    window.__ModuleLoader__ = { load: record => chunks.set('./' + (record.chunk ?? record.id), record) }
    window.agRequire = function load(name) {
      if (!done.has(name)) done.set(name, chunks.get(name).factory(load))
      return done.get(name)
    }
  })()`
  const boot = `(() => {
    const React = agRequire('./client.react.js')
    const { createRoot } = agRequire('./client.react-dom-client.js')
    const language = new URLSearchParams(location.search).get('lang')
    agPane.setLanguage(language)
    document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN'
    let Section
    const ctx = { slots: {
      inject: (name, fn) => fn(),
      register: (meta, component) => { if (meta.name === 'settings.section') Section = component; return () => {} }
    } }
    const read = async request => { const reply = await request; if (reply?.error) throw Error(reply.error); return reply?.result }
    const Icon = ({ name }) => React.createElement('svg', { width: 16, height: 16, 'data-icon': name, 'aria-hidden': true })
    agPane.installInstructions(ctx, React, { tools: arg => window.agProduct.tools(arg) }, read, { Icon })
    createRoot(document.getElementById('root')).render(React.createElement(Section))
  })()`
  const script = code => '<script>' + code.replaceAll('</script', '<\\/script') + '</script>'
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">`,
    '<style>' + (await sheet()) + '</style></head><body><div id="root"></div>',
    script(loader),
    ...chunks.map(script),
    script(pane.outputFiles[0].text),
    script(boot),
    '</body></html>'
  ].join('\n')
}

const html = await page()
await mkdir(output, { recursive: true })
const words = {
  zh: {
    link: '在此账户中使用这份全局指令？',
    again: '重新核对已更改的全局指令？',
    buttons: ['取消', '在此账户使用', '查看来源文件'],
    enabled: '已启用',
    off: '未生效',
    paused: '已停用',
    changed: '来源已更改，请重新核对',
    secret: '疑似含有密钥，不能链接',
    actions: { link: '链接', review: '重新核对', disable: '停用', enable: '启用', unlink: '解除链接' },
    foreign: '此文件与当前核对过的指令不符',
    stale: 'AG 无法更新这份副本'
  },
  en: {
    link: 'Use these global instructions in this account?',
    again: 'Review the changed global instructions?',
    buttons: ['Cancel', 'Use in this account', 'Show source file'],
    enabled: 'Enabled',
    off: 'Not in use',
    paused: 'Disabled',
    changed: 'Source changed. Review before use.',
    secret: 'Looks like it contains a credential, so it cannot be linked',
    actions: { link: 'Link', review: 'Review', disable: 'Disable', enable: 'Enable', unlink: 'Unlink' },
    foreign: 'This file does not match the instructions you currently approve',
    stale: 'AG could not update this copy'
  }
}

let uncertain = false
for (const language of ['zh', 'en']) {
  test(
    'Settings → Global instructions in a hidden window (' + language + ')',
    { timeout: 120000 },
    async t => {
      assert.ok(!uncertain, 'Previous UI exit unconfirmed')
      const w = words[language]
      const base = await mkdtemp(join(await realpath(tmpdir()), 'ag-instructions-ui-'))
      let confirmed = false
      t.after(() => confirmed && rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
      const home = join(base, 'home'),
        data = join(base, 'profile'),
        temp = join(base, 'temp'),
        account = join(data, 'harness', 'c'.repeat(64))
      const files = {
        '.agents/AGENTS.md': '# Shared rules\r\nPrefer short answers.\r\nCite the file you changed.\r\n',
        '.codex/AGENTS.md': 'Codex rule',
        '.gemini/GEMINI.md': 'password: hunter2hunter2hunter2'
      }
      for (const [file, text] of Object.entries(files)) {
        await mkdir(join(home, dirname(file)), { recursive: true })
        await writeFile(join(home, file), text)
      }
      for (const dir of [account, temp]) await mkdir(dir, { recursive: true })
      const pagePath = join(base, 'page.html')
      await writeFile(pagePath, html)
      const reportPath = join(base, 'report.json')
      const config = {
        root,
        home,
        data,
        temp,
        account,
        language,
        output,
        page: pagePath,
        preload: join(import.meta.dirname, 'instructions-ui-preload.cjs'),
        report: reportPath
      }
      const env = { AG_INSTRUCTIONS_UI: JSON.stringify(config) }
      for (const key of ['SystemRoot', 'WINDIR', 'SYSTEMDRIVE', 'PATH', 'PATHEXT', 'COMSPEC', 'LANG'])
        if (process.env[key]) env[key] = process.env[key]
      Object.assign(env, {
        HOME: home,
        USERPROFILE: home,
        APPDATA: temp,
        LOCALAPPDATA: temp,
        TEMP: temp,
        TMP: temp,
        ...(mac ? privateAccount(home, temp) : {})
      })
      delete env.SHELL
      env.AG_DESKTOP_HOST_ENV = ''
      uncertain = true
      const child = spawn(
        electron,
        [
          '--user-data-dir=' + data,
          '--disable-background-networking',
          ...(mac ? QA_SWITCHES : []),
          join(import.meta.dirname, 'instructions-ui-main.mjs')
        ],
        { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      )
      const closed = waitChild(child, 100000)
      let log = ''
      child.stdout.on('data', chunk => (log += chunk))
      child.stderr.on('data', chunk => (log += chunk))
      const { code } = await closed
      const report = JSON.parse(await readFile(reportPath, 'utf8').catch(() => '{"errors":["no report"]}'))
      assert.deepEqual(report.errors, [], log.slice(-2000))
      assert.equal(code, 0)
      assert.equal(report.helpersClosed, true)
      confirmed = true
      uncertain = false
      const s = report.steps
      const action = (row, op) => row.actions.find(([name]) => name === op)?.[1]
      // Found on this device; the credential-like file cannot be linked.
      assert.deepEqual(
        s.initial.rows.map(r => [r.name, r.set, r.state]),
        [
          ['~/.agents/AGENTS.md', 'sources', 'available'],
          ['~/.codex/AGENTS.md', 'sources', 'available'],
          ['~/.gemini/GEMINI.md', 'sources', 'secret']
        ]
      )
      assert.equal(action(s.initial.rows[0], 'enableInstruction'), w.actions.link)
      assert.equal(s.initial.rows[2].info, w.secret)
      assert.deepEqual(s.initial.rows[2].actions, [])
      assert.deepEqual(s.initial.notices, [])
      // Consent: safe default, preview, size, fingerprint and destination.
      const [first] = report.dialogs
      assert.equal(first.type, 'question')
      assert.equal(first.message, w.link)
      assert.deepEqual(first.buttons, w.buttons)
      assert.ok(first.defaultId === 0 && first.cancelId === 0 && first.noLink === true)
      for (const part of [
        '~/.agents/AGENTS.md',
        'Agents',
        'SHA-256 ',
        '$DSH_AGENTS_HOME/AGENTS.md',
        '  Prefer short answers.'
      ])
        assert.ok(first.detail.includes(part), part)
      assert.ok(!first.detail.includes('\r'))
      assert.deepEqual([s.cancel.row.set, s.cancel.copy, s.cancel.dialog], ['sources', null, 1])
      assert.equal(s.show.shown, s.show.source)
      assert.deepEqual([s.show.row.set, s.show.copy], ['sources', null])
      // Linked: the reviewed text, normalised, in this account's slot only.
      assert.deepEqual([s.link.row.set, s.link.row.state, s.link.row.chip], ['linked', 'ready', w.enabled])
      assert.equal(s.link.copy, '# Shared rules\nPrefer short answers.\nCite the file you changed.\n')
      // A changed source is dropped and needs a fresh review.
      assert.deepEqual(
        [s.change.row.state, s.change.row.chip, s.change.row.info],
        ['changed', w.off, w.changed]
      )
      assert.equal(action(s.change.row, 'enableInstruction'), w.actions.review)
      assert.equal(s.change.copy, null)
      assert.equal(s.review.dialog.message, w.again)
      assert.ok(s.review.dialog.detail.includes('Changed rule ' + language))
      assert.deepEqual([s.review.row.state, s.review.copy], ['ready', 'Changed rule ' + language + '\n'])
      // Pause acts at once; resuming asks again without calling it changed.
      assert.deepEqual(
        [s.pause.asked, s.pause.row.state, s.pause.row.chip, s.pause.copy],
        [0, 'paused', w.paused, null]
      )
      assert.equal(action(s.pause.row, 'enableInstruction'), w.actions.enable)
      assert.equal(action(s.pause.row, 'unlinkInstruction'), w.actions.unlink)
      assert.equal(s.resume.dialog.message, w.link)
      assert.deepEqual([s.resume.row.state, s.resume.copy], ['ready', 'Changed rule ' + language + '\n'])
      assert.deepEqual([s.unlink.row.set, s.unlink.row.state, s.unlink.copy], ['sources', 'available', null])
      // An unverified file holds requests and is reported as an alert.
      assert.equal(s.foreign.notices.length, 1)
      assert.deepEqual([s.foreign.notices[0].slot, s.foreign.notices[0].role], ['dsh', 'alert'])
      assert.ok(
        s.foreign.notices[0].text.startsWith('$DSH_HOME/AGENTS.md') &&
          s.foreign.notices[0].text.includes(w.foreign)
      )
      assert.equal(s.foreign.copy, 'Written by hand')
      if (process.platform === 'win32') {
        assert.equal(s.stale.row.state, 'paused')
        assert.deepEqual(
          s.stale.notices.map(n => [n.slot, n.role]),
          [['agents', 'alert']]
        )
        assert.ok(
          s.stale.notices[0].text.startsWith('$DSH_AGENTS_HOME/AGENTS.md') &&
            s.stale.notices[0].text.includes(w.stale)
        )
        assert.equal(s.stale.copy, 'Instructions linked from: ~/.codex/AGENTS.md\n\nCodex rule\n')
        assert.deepEqual([s.retried.notices, s.retried.copy], [[], null])
      }
      // Sources are only read; the edit above is the test's own.
      assert.equal(await readFile(join(home, '.codex/AGENTS.md'), 'utf8'), files['.codex/AGENTS.md'])
      assert.equal(await readFile(join(home, '.gemini/GEMINI.md'), 'utf8'), files['.gemini/GEMINI.md'])
    }
  )
}
