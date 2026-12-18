// Hidden Electron suite for the Plugins page and plugin recommendation cards
// (F10): electron-native.mjs --plugins [--english] with AG_SHIPPED set to the
// staged runtime, whose pinned DSH clients carry scripts/plugin-state.mjs.
//
// Asserts, in the AG language under test:
// - Auto authorization review reads as built in, with no switch, while its
//   only component runs; its bundle page lists that component as running.
// - Session auto-resume and machine translation of reasoning ask first on
//   the Plugins list, on a bundle page and on a model-proposed card. Cancel,
//   Close and Escape leave the switch, the card and every profile file as
//   they were; no click starts a model request.
// - Turn On switches a bundle on through each path, with no request to the
//   model and no connection off loopback.
// - With auto-resume on, quitting during a turn lists the Session at the next
//   launch, states the charge, and sends nothing until the person chooses.
// Synthetic only: the lab's loopback AG, a temporary profile, no account. The
// Electron main process and the Host refuse every connection or DNS lookup
// off loopback (recorded), and Chromium resolves nothing but loopback and
// routes everything else to a refusing local proxy (recorded).
import { appendFileSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { guardSource } from './loopback-guard.mjs'
import { isolatedHostHome } from './isolated-host-home.mjs'
import { interaction, reply } from './studio-media.mjs'
import { builtInLabel, builtInNote, disclosures, recoveryHints } from '../../scripts/plugin-state.mjs'

const root = resolve(import.meta.dirname, '../..')
const output = join(root, '.tmp-native')
const english = process.argv.includes('--english')
const prefix = (english ? 'en-' : '') + 'plugins'
const RESUME = '@deepseek-ai/dsh-session-auto-resume'
const TRANSLATION = '@deepseek-ai/dsh-experimental-cot-translation-bundle'
const AUTO_REVIEW = '@deepseek-ai/dsh-experimental-auto-review'
const language = english ? 'en' : 'zh'
const view = { document: { documentElement: { dataset: { agLocale: language } } } }
const titles = english
  ? {
      [RESUME]: 'Session auto-resume',
      [TRANSLATION]: 'Machine translation of reasoning',
      [AUTO_REVIEW]: 'Auto authorization review'
    }
  : { [RESUME]: '会话续跑', [TRANSLATION]: '思考过程机器翻译', [AUTO_REVIEW]: '自动授权审查' }
const L = english
  ? {
      plugins: 'Plugins',
      more: 'More',
      back: 'Back to Experimental plugins',
      newSession: 'New session',
      running: 'Running',
      enable: 'Enable',
      notNow: 'Not now',
      enabled: 'Enabled',
      heading: '1 session was interrupted by a restart',
      dismiss: "Don't continue",
      builtIn: 'Built in',
      restart: 'Saved. Restart DSH to apply.',
      toggle: title => 'Enable ' + title
    }
  : {
      plugins: '插件',
      more: '更多',
      back: '返回 实验性插件',
      newSession: '新会话',
      running: '运行中',
      enable: '启用',
      notNow: '暂不需要',
      enabled: '已启用',
      heading: '1 个会话因重启中断',
      dismiss: '全部不继续',
      builtIn: '内置',
      restart: '已保存，重启 DSH 后生效',
      toggle: title => '启用 ' + title
    }
const egress = {
  host: join(output, prefix + '-egress-host.jsonl'),
  main: join(output, prefix + '-egress-main.jsonl'),
  proxy: join(output, prefix + '-egress-proxy.jsonl')
}
const boxes = join(output, prefix + '-boxes.jsonl')
const turns = []
const report = { language, checks: [] }
let home
const check = (name, ok, detail) => {
  report.checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) })
  if (!ok)
    writeFileSync(join(output, prefix + '.json'), JSON.stringify({ ...report, failed: name }, null, 2) + '\n')
  assert.ok(ok, name + (detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 400)))
}

// Loaded first in the Electron main process (electron-native.mjs preamble).
const mainGuard = ({ log, host, boxes }) => `// Written by studio-plugins.mjs for one isolated run.
const net=require('node:net'),dns=require('node:dns'),fs=require('node:fs'),cp=require('node:child_process')
const {app,dialog}=require('electron')
const note=(file,e)=>fs.appendFileSync(file,JSON.stringify(e)+'\\n')
const local=h=>h==null||/^(localhost|::1|\\[::1\\]|127\\.\\d+\\.\\d+\\.\\d+)$/.test(String(h))
const connect=net.Socket.prototype.connect
net.Socket.prototype.connect=function(...args){
  const o=Array.isArray(args[0])?args[0][0]:args[0]
  let host
  if(o&&typeof o==='object'){if(o.path)return connect.apply(this,args);host=o.host??'localhost'}
  else if(typeof o==='number'||/^\\d+$/.test(String(o)))host=typeof args[1]==='string'?args[1]:'localhost'
  if(local(host))return connect.apply(this,args)
  note(${JSON.stringify(log)},{kind:'connect',host:String(host)})
  process.nextTick(()=>this.destroy(Object.assign(Error('egress blocked'),{code:'ECONNREFUSED'})))
  return this
}
const lookup=dns.lookup
dns.lookup=function(hostname,options,callback){
  if(typeof options==='function')[callback,options]=[options,{}]
  if(local(hostname))return lookup.call(dns,hostname,options,callback)
  note(${JSON.stringify(log)},{kind:'dns',host:String(hostname)})
  process.nextTick(()=>callback(Object.assign(Error('getaddrinfo ENOTFOUND '+hostname),{code:'ENOTFOUND',hostname})))
}
const realFetch=globalThis.fetch
globalThis.fetch=async function(input,init){
  const url=new URL(input instanceof Request?input.url:String(input))
  if(local(url.hostname))return realFetch(input,init)
  note(${JSON.stringify(log)},{kind:'fetch',origin:url.origin})
  throw new TypeError('fetch failed',{cause:Object.assign(Error('egress blocked'),{code:'ECONNREFUSED'})})
}
// The Host gets the repository's loopback guard (tests/lab/loopback-guard.mjs).
const spawn=cp.spawn
cp.spawn=function(command,args,opts){
  if(Array.isArray(args)&&args.some(a=>typeof a==='string'&&a.endsWith('host.mjs'))){
    app.agEgressGuard=(app.agEgressGuard??0)+1
    args=['--import',${JSON.stringify(host)},...args]
  }
  return spawn.call(this,command,args,opts)
}
require('node:module').syncBuiltinESMExports()
// After the lab's message box stand-in: a close or quit box is answered Quit,
// as a person quitting during work would, and its text is recorded.
setImmediate(()=>{
  const labBox=dialog.showMessageBox
  dialog.showMessageBox=async(...args)=>{
    const o=args.at(-1)??{}
    const b=Array.isArray(o.buttons)?o.buttons:[]
    const close=b.length===3&&o.cancelId===2
    const quit=b.length===2&&o.cancelId===1&&/AG_>/.test(b[0])
    if(!close&&!quit)return labBox(...args)
    note(${JSON.stringify(boxes)},{kind:close?'close':'quit',message:o.message,detail:o.detail,buttons:b,at:Date.now()})
    return {response:close?1:0}
  }
})
`

async function startSentinel() {
  const server = createServer(socket => {
    let head = ''
    socket.on('data', b => {
      head += b.toString('latin1')
      if (head.includes('\r\n') || head.length > 2048) {
        appendFileSync(
          egress.proxy,
          JSON.stringify({ kind: 'proxy', line: head.split('\r\n')[0].slice(0, 200) }) + '\n'
        )
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      }
    })
    socket.on('error', () => {})
  })
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail))
  server.unref()
  return 'http://127.0.0.1:' + server.address().port
}

export let preamble
export let switches
// The relaunch starts the Host again from the staged runtime; allow it as long
// as the shared lab allows the first start (260 waits of 260 ms).
export const relaunchWait = 260
export async function fixture(dir, folder, account) {
  home = dir
  report.started = Date.now()
  await mkdir(output, { recursive: true })
  for (const file of [...Object.values(egress), boxes]) await writeFile(file, '')
  const host = join(home, 'plugins-host-guard.mjs')
  await writeFile(host, guardSource({ egress: egress.host, planted: { access: account.access_token } }))
  preamble = join(home, 'plugins-main-guard.cjs')
  await writeFile(preamble, mainGuard({ log: egress.main, host: pathToFileURL(host).href, boxes }))
  const proxy = await startSentinel()
  switches = [
    '--proxy-server=' + proxy,
    '--proxy-bypass-list=127.0.0.1;localhost;[::1]',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
    '--log-net-log=' + join(output, prefix + '-netlog.json')
  ]
  await writeFile(join(folder, 'plugins.md'), 'Plugin lab workspace.\n')
}

// The synthetic model. A proposal is the block DSH's own skill asks for; the
// title is the catalog title, so the card is found by it.
const block = name =>
  '\n\n```action-card\n' +
  JSON.stringify({
    action: 'enable_official_plugin',
    title: titles[name],
    brief: english ? 'This plugin covers the request.' : '这个插件可以满足这个需求。',
    details: { name }
  }) +
  '\n```\n'
const markers = [
  'PluginCard-resume',
  'PluginCard-translation',
  'PluginCard-review',
  'PluginHold-',
  'PluginPlain-'
]
export async function respond(req, res, events) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  const text = JSON.stringify(body.messages)
  const tools = (body.tools ?? []).map(t => t.function?.name)
  const at = Math.max(...markers.map(m => text.lastIndexOf(m)))
  const marker = at < 0 ? null : markers.find(m => text.startsWith(m, at))
  const entry = {
    kind: tools.length ? 'turn' : 'title',
    marker,
    notice: text.includes('Latest status of action cards'),
    pluginTool: tools.includes('plugin_manager'),
    at: Date.now()
  }
  events.push(entry)
  turns.push(entry)
  if (entry.kind === 'title') return reply(res, body, 'Plugin lab')
  if (marker === 'PluginHold-') {
    // Held until the shell drops it: the quit interrupts a working turn.
    const frame = delta =>
      'data: ' +
      JSON.stringify({
        id: 'chatcmpl-hold',
        created: 3456,
        object: 'chat.completion.chunk',
        model: body.model,
        choices: [{ index: 0, delta, finish_reason: null }]
      }) +
      '\n\n'
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(frame({ role: 'assistant', content: '' }))
    res.write(frame({ content: english ? 'Working' : '处理中' }))
    const tick = setInterval(() => res.write(frame({ content: '.' })), 1500)
    await new Promise(done => res.on('close', done))
    clearInterval(tick)
    entry.closed = Date.now()
    return
  }
  const name = {
    'PluginCard-resume': RESUME,
    'PluginCard-translation': TRANSLATION,
    'PluginCard-review': AUTO_REVIEW
  }[marker]
  return reply(res, body, (english ? 'Offer for ' : '推荐：') + (name ? titles[name] + block(name) : 'none'))
}

// Byte digests of the profile DSH writes when a bundle is switched.
const dshHome = () => isolatedHostHome(join(home, 'profile', 'harness'))
async function profile() {
  const dir = join(await dshHome(), 'profiles', 'desktop')
  const files = {}
  for (const name of (await readdir(dir)).sort())
    files[name] = createHash('sha256')
      .update(await readFile(join(dir, name)))
      .digest('hex')
      .slice(0, 16)
  const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  const bundles = manifest.dsh?.profile?.bundles ?? []
  return { files, on: [RESUME, TRANSLATION, AUTO_REVIEW].filter(n => bundles.includes(n)) }
}
const egressLines = async () =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(egress).map(async ([k, f]) => [
        k,
        (await readFile(f, 'utf8').catch(() => '')).split('\n').filter(Boolean)
      ])
    )
  )

// Page-side probes. Each runs in the native client's WebContents.
function rowState(name) {
  const text = el => (el?.innerText ?? '').trim().replace(/\s+/g, ' ')
  const rows = [...document.querySelectorAll('[data-plugin-package="' + name + '"]')].filter(
    r => r.offsetWidth
  )
  const row = rows[0]
  if (!row) return { present: false }
  const sw = row.querySelector('[role=switch]')
  const label = row.querySelector('[data-ag-builtin]')
  return {
    present: true,
    count: rows.length,
    text: text(row).slice(0, 300),
    switch: sw && {
      checked: sw.getAttribute('aria-checked'),
      label: sw.getAttribute('aria-label'),
      disabled: !!sw.disabled
    },
    builtin: label && {
      shown: text(label.firstElementChild),
      note: label.title,
      spoken: (label.lastElementChild?.textContent ?? '').trim()
    }
  }
}
function dialogState() {
  const text = el => (el?.innerText ?? '').trim().replace(/\s+/g, ' ')
  return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')]
    .filter(d => d.offsetWidth)
    .map(d => {
      const by = id => (id ? text(document.getElementById(id)) : null)
      return {
        modal: d.getAttribute('aria-modal'),
        title: by(d.getAttribute('aria-labelledby')) ?? text(d.querySelector('h1,h2,h3')),
        body: by(d.getAttribute('aria-describedby')),
        text: text(d).slice(0, 900),
        buttons: [...d.querySelectorAll('button')].map(b => ({
          text: text(b),
          aria: b.getAttribute('aria-label')
        })),
        focus: d.contains(document.activeElement)
      }
    })
}
// Measurements for the visual review: type, targets, clipping and focus.
function styleProbe(name) {
  const box = el => {
    const s = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return {
      font: s.fontSize,
      weight: s.fontWeight,
      line: s.lineHeight,
      color: s.color,
      w: Math.round(r.width),
      h: Math.round(r.height),
      clipped: el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== 'ellipsis'
    }
  }
  const d = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].find(x => x.offsetWidth)
  const label = [...document.querySelectorAll('[data-plugin-package="' + name + '"] [data-ag-builtin]')].find(
    x => x.offsetWidth
  )
  const row = label?.closest('[data-plugin-package]')
  const peer = [...document.querySelectorAll('[data-plugin-package] [role=switch]')].find(x => x.offsetWidth)
  const named = id => (id ? document.getElementById(id) : null)
  const active = document.activeElement
  return {
    dialog: d && {
      box: box(d),
      title: box(named(d.getAttribute('aria-labelledby')) ?? d.querySelector('h1,h2,h3') ?? d),
      body: (() => {
        const el =
          named(d.getAttribute('aria-describedby')) ??
          [...d.querySelectorAll('p,div')].find(
            e => e.childElementCount === 0 && (e.innerText ?? '').trim().length > 40
          )
        return el ? box(el) : null
      })(),
      labelledBy: !!named(d.getAttribute('aria-labelledby')),
      describedBy: !!named(d.getAttribute('aria-describedby')),
      buttons: [...d.querySelectorAll('button')].map(b => ({
        name: b.getAttribute('aria-label') || b.innerText.trim(),
        ...box(b)
      })),
      focus: {
        inside: d.contains(active),
        name: active?.getAttribute('aria-label') || active?.innerText?.trim().slice(0, 40) || active?.tagName
      }
    },
    builtIn: label && {
      label: box(label),
      rowTitle: row && box(row.querySelector('button[aria-describedby]') ?? row),
      switchPeer: peer && box(peer)
    }
  }
}
function cardState(title) {
  const text = el => (el?.innerText ?? '').trim().replace(/\s+/g, ' ')
  const cards = [...document.querySelectorAll('section[data-action="enable_official_plugin"]')].filter(
    c => c.getAttribute('aria-label') === title
  )
  const card = cards.at(-1)
  if (!card) return { present: false }
  return {
    present: true,
    count: cards.length,
    text: text(card).slice(0, 500),
    buttons: [...card.querySelectorAll('button')].filter(b => b.offsetWidth).map(b => text(b) || b.ariaLabel),
    builtin: text(card.querySelector('[data-ag-builtin]')) || null,
    status: [...card.querySelectorAll('[role=status]')].map(text)
  }
}

export async function exercise(args) {
  const { app, tab, product, capture } = args
  const { post } = interaction(args)
  const run = (fn, ...values) => product('()=>(' + fn + ')(...' + JSON.stringify(values) + ')')
  const settle = ms => tab.waitForTimeout(ms)
  const failState = async name => {
    writeFileSync(join(output, prefix + '.json'), JSON.stringify({ ...report, failed: name }, null, 2) + '\n')
    console.log('Plugins step failed:', name)
    console.log(JSON.stringify(await product(() => document.body.innerText.slice(-900)).catch(() => '')))
    await capture('plugins-failed-' + name).catch(() => {})
  }
  async function until(name, fn, values = [], limit = 80, every = 250) {
    for (let i = 0; i < limit; i++) {
      const v = await run(fn, ...values)
      if (v) return v
      await settle(every)
    }
    await failState(name)
    throw Error('Plugins step timed out: ' + name)
  }
  const key = code =>
    app.evaluate(({ BrowserWindow }, c) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: c })
    }, code)
  // Clicks the visible control whose name is exactly the label, inside the scope.
  const press = (label, scope = 'body') =>
    until(
      'press ' + label,
      (l, s) => {
        const box = document.querySelector(s)
        const el = [
          ...(box?.querySelectorAll('button,[role=button],[role=tab],[role=menuitem],a') ?? [])
        ].find(
          e =>
            e.offsetWidth &&
            !e.disabled &&
            [
              e.getAttribute('aria-label'),
              (e.innerText ?? '').trim(),
              (e.innerText ?? '').trim().split('\n')[0].trim(),
              e.title
            ].includes(l)
        )
        el?.click()
        return !!el
      },
      [label, scope]
    )
  const snap = async name => {
    await settle(450)
    await capture('plugins-' + name)
  }
  const turnCount = () => turns.filter(t => t.kind === 'turn').length
  const modelCalls = () => turns.length

  report.firstStartMs = Date.now() - report.started
  report.hostGuards = await app.evaluate(({ app }) => app.agEgressGuard ?? 0)
  check('the Host runs with the loopback guard', report.hostGuards === 1, report.hostGuards)
  check(
    'the AG language is the one under test',
    (await run(() => document.documentElement.dataset.agLocale)) === language
  )

  // ---- Plugins page, the first way to switch a bundle on.
  // The More view of Plugins, entered again whenever the page has reset.
  const inMoreView = () => run(n => !!document.querySelector('[data-plugin-package="' + n + '"]'), RESUME)
  const openPlugins = async () => {
    const started = Date.now()
    for (let attempt = 0; attempt < 5 && !(await inMoreView()); attempt++) {
      const more = await run(
        l =>
          [...document.querySelectorAll('[data-plugin-panel] button,[data-plugin-panel] [role=button]')].some(
            e => e.offsetWidth && [e.getAttribute('aria-label'), (e.innerText ?? '').trim()].includes(l)
          ),
        L.more
      )
      if (more) await press(L.more, '[data-plugin-panel]')
      else {
        await press(L.plugins)
        await until(
          'plugin list',
          () => document.querySelectorAll('[data-plugin-package],[data-plugin-item]').length >= 5,
          [],
          240
        )
        report.listMs ??= Date.now() - started
        continue
      }
      for (let i = 0; i < 40 && !(await inMoreView()); i++) await settle(250)
    }
    await until(
      'more view',
      n => !!document.querySelector('[data-plugin-package="' + n + '"]'),
      [RESUME],
      120
    )
  }
  await openPlugins()
  await run(
    n => document.querySelector('[data-plugin-package="' + n + '"]')?.scrollIntoView({ block: 'center' }),
    AUTO_REVIEW
  )
  await snap('more')
  const auto = await run(rowState, AUTO_REVIEW)
  const note = builtInLabel(titles[AUTO_REVIEW], { jsx: (t, p) => p, jsxs: (t, p) => p }, {}, view).title
  report.autoReviewRow = auto
  report.builtInStyle = (await run(styleProbe, AUTO_REVIEW)).builtIn
  check('auto review is listed once', auto.present && auto.count === 1, auto)
  check(
    'auto review reads Built in, with the full sentence for screen readers and no switch',
    auto.builtin?.shown === L.builtIn &&
      auto.builtin.note === note &&
      auto.builtin.spoken === note &&
      !auto.switch,
    auto
  )
  for (const name of [RESUME, TRANSLATION]) {
    const row = await run(rowState, name)
    report['row ' + name] = row
    check(titles[name] + ' has its own switch, off', row.switch?.checked === 'false' && !row.builtin, row)
  }
  const before = await profile()
  report.profileBefore = before
  check('both opt-in bundles ship off', before.on.length === 0, before.on)

  // The bundle page of the built-in: its one component runs.
  const openDetails = async name => {
    await until(
      'open ' + name,
      n => {
        const row = document.querySelector('[data-plugin-package="' + n + '"]')
        const open = row?.querySelector('button[aria-describedby]') ?? row?.querySelector('button')
        open?.click()
        return !!open
      },
      [name]
    )
    await until(
      'page ' + name,
      back => !!document.querySelector('[aria-label="' + back + '"]'),
      [L.back],
      120
    )
    await settle(600)
  }
  await openDetails(AUTO_REVIEW)
  const page = await run(() => {
    const text = el => (el?.innerText ?? '').trim().replace(/\s+/g, ' ')
    const panel = document.querySelector('[data-plugin-panel]') ?? document.body
    return {
      text: text(panel).slice(0, 1500),
      builtin: [...panel.querySelectorAll('[data-ag-builtin]')].map(e => e.title),
      switches: [...panel.querySelectorAll('[role=switch]')].map(s => [
        s.getAttribute('aria-label'),
        s.getAttribute('aria-checked')
      ])
    }
  })
  report.autoReviewPage = page
  await snap('auto-review-page')
  check(
    'the auto review page states Built in with no switch for the bundle',
    page.builtin.includes(note) && !page.switches.some(([label]) => label?.includes(titles[AUTO_REVIEW])),
    page
  )
  check('its component is running now', page.text.includes(L.running), page.text.slice(0, 600))
  await press(L.back)
  await until(
    'back to list',
    n => !!document.querySelector('[data-plugin-package="' + n + '"]'),
    [RESUME],
    120
  )

  // Each opt-in asks first. Cancel, Close and Escape change nothing.
  const dismissals = []
  const openDialog = () =>
    [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].some(d => d.offsetWidth)
  const expectDialog = async name => {
    await until('dialog ' + name, openDialog, [], 40)
    const [d] = await run(dialogState)
    const copy = disclosures[name][language]
    const title = copy.title.split('{title}').join(titles[name])
    check(titles[name] + ': notice title', d?.title === title, d)
    check(
      titles[name] + ': notice body is the reviewed text',
      d?.body === copy.body || d?.text.includes(copy.body),
      d
    )
    check(
      titles[name] + ': Cancel and Turn On, plus Close',
      [copy.cancel, copy.confirm].every(t => d.buttons.some(b => b.text === t)) &&
        d.buttons.some(b => b.aria === copy.close),
      d.buttons
    )
    return d
  }
  const dismiss = async (name, way) => {
    const copy = disclosures[name][language]
    if (way === 'cancel') await press(copy.cancel, '[role=dialog]')
    else if (way === 'close') await press(copy.close, '[role=dialog]')
    else await key('Escape')
    await until('dialog closed ' + way, '()=>!(' + openDialog + ')()', [], 40)
    await settle(500)
  }
  const clickSwitch = name =>
    until(
      'switch ' + name,
      n => {
        const s = [...document.querySelectorAll('[data-plugin-package="' + n + '"] [role=switch]')].find(
          e => e.offsetWidth
        )
        s?.scrollIntoView({ block: 'center' })
        s?.click()
        return !!s
      },
      [name]
    )
  // On a bundle page: the switch named for the bundle, else the first one.
  const pageSwitch = label =>
    run(l => {
      const all = [...document.querySelectorAll('[role=switch]')].filter(s => s.offsetWidth)
      const s = all.find(x => x.getAttribute('aria-label') === l) ?? all[0]
      return s
        ? {
            label: s.getAttribute('aria-label'),
            checked: s.getAttribute('aria-checked'),
            named: s.getAttribute('aria-label') === l
          }
        : null
    }, label)
  for (const name of [RESUME, TRANSLATION])
    for (const way of ['cancel', 'close', 'escape']) {
      const calls = modelCalls()
      await clickSwitch(name)
      const d = await expectDialog(name)
      if (way === 'cancel') {
        report.style ??= {}
        report.style['list notice ' + titles[name]] = (await run(styleProbe, name)).dialog
        await snap((name === RESUME ? 'resume' : 'translation') + '-notice')
      }
      await dismiss(name, way)
      const row = await run(rowState, name)
      const now = await profile()
      const same = JSON.stringify(now) === JSON.stringify(before)
      dismissals.push({
        path: 'list',
        bundle: titles[name],
        way,
        switch: row.switch?.checked,
        profileUnchanged: same
      })
      check(
        titles[name] + ' list ' + way + ': still off, profile unchanged, no model call',
        row.switch?.checked === 'false' && same && modelCalls() === calls,
        { row, now }
      )
      report.noticeFocus ??= d.focus
    }
  // The bundle page uses the same switch path.
  await openDetails(RESUME)
  await until('page switch', () => [...document.querySelectorAll('[role=switch]')].some(s => s.offsetWidth))
  report.pageSwitch = await pageSwitch(L.toggle(titles[RESUME]))
  await run(l => {
    const all = [...document.querySelectorAll('[role=switch]')].filter(s => s.offsetWidth)
    ;(all.find(x => x.getAttribute('aria-label') === l) ?? all[0]).click()
  }, L.toggle(titles[RESUME]))
  await expectDialog(RESUME)
  await snap('resume-page-notice')
  await key('Escape')
  await until('page dialog closed', '()=>!(' + openDialog + ')()', [], 40)
  await settle(500)
  const pageAfter = (await pageSwitch(L.toggle(titles[RESUME])))?.checked
  const afterPage = await profile()
  dismissals.push({
    path: 'bundle page',
    bundle: titles[RESUME],
    way: 'escape',
    switch: pageAfter,
    profileUnchanged: JSON.stringify(afterPage) === JSON.stringify(before)
  })
  check(
    'bundle page escape: still off, profile unchanged',
    pageAfter === 'false' && JSON.stringify(afterPage) === JSON.stringify(before),
    afterPage
  )
  await press(L.back)

  // ---- Recommendation cards, the second way.
  await press(L.newSession)
  await until('composer', () => !!document.querySelector('[contenteditable="true"][role="textbox"]'), [], 80)
  const cards = {}
  const clickEnable = (t, label) => {
    const card = [...document.querySelectorAll('section[data-action="enable_official_plugin"]')]
      .filter(x => x.getAttribute('aria-label') === t)
      .at(-1)
    const b = [...(card?.querySelectorAll('button') ?? [])].find(
      x => x.offsetWidth && x.innerText.trim() === label
    )
    b?.click()
    return !!b
  }
  for (const [marker, name] of [
    ['PluginCard-resume', RESUME],
    ['PluginCard-translation', TRANSLATION],
    ['PluginCard-review', AUTO_REVIEW]
  ]) {
    const n = turnCount()
    await post(marker + ' ' + (english ? 'please' : '请帮忙'))
    await until('card ' + name, '(t)=>(' + cardState + ')(t).present', [titles[name]], 160)
    await settle(900)
    check(titles[name] + ': one model turn for the proposal', turnCount() === n + 1, turns.slice(-3))
    const c = await run(cardState, titles[name])
    cards[name] = { shown: c }
    if (name === AUTO_REVIEW) {
      check(
        'auto review card: built-in line and no Enable',
        c.builtin === builtInNote(view) && !c.buttons.includes(L.enable),
        c
      )
      await snap('card-auto-review')
      continue
    }
    check(
      titles[name] + ' card offers Enable and Not now',
      c.buttons.includes(L.enable) && c.buttons.includes(L.notNow),
      c
    )
    await snap('card-' + (name === RESUME ? 'resume' : 'translation'))
    for (const way of ['cancel', 'close', 'escape']) {
      const calls = modelCalls()
      await until('card enable ' + way, clickEnable, [titles[name], L.enable])
      await expectDialog(name)
      if (way === 'cancel') await snap('card-' + (name === RESUME ? 'resume' : 'translation') + '-notice')
      await dismiss(name, way)
      const after = await run(cardState, titles[name])
      const now = await profile()
      const same = JSON.stringify(now) === JSON.stringify(before)
      dismissals.push({
        path: 'card',
        bundle: titles[name],
        way,
        enableOffered: after.buttons.includes(L.enable),
        profileUnchanged: same
      })
      check(
        titles[name] + ' card ' + way + ': Enable still offered, profile unchanged, no model call',
        after.buttons.includes(L.enable) && same && modelCalls() === calls,
        { after, now }
      )
    }
  }
  report.dismissals = dismissals

  // ---- Turn On, through the card for auto-resume.
  {
    const calls = modelCalls()
    await until('card enable accept', clickEnable, [titles[RESUME], L.enable])
    await expectDialog(RESUME)
    await press(disclosures[RESUME][language].confirm, '[role=dialog]')
    await until(
      'card enabled',
      (t, done, saved) => {
        const card = [...document.querySelectorAll('section[data-action="enable_official_plugin"]')]
          .filter(x => x.getAttribute('aria-label') === t)
          .at(-1)
        const text = card?.innerText ?? ''
        return text.includes(done) || text.includes(saved)
      },
      [titles[RESUME], L.enabled, L.restart],
      120
    )
    await settle(2500)
    const c = await run(cardState, titles[RESUME])
    const now = await profile()
    cards[RESUME].accepted = c
    report.afterCardTurnOn = now
    await run(
      t =>
        [...document.querySelectorAll('section[data-action="enable_official_plugin"]')]
          .filter(x => x.getAttribute('aria-label') === t)
          .at(-1)
          ?.scrollIntoView({ block: 'center' }),
      titles[RESUME]
    )
    await snap('card-resume-on')
    check('card Turn On switched auto-resume on, nothing else', now.on.join() === RESUME, now)
    check('a card click starts no model request', modelCalls() === calls, turns.slice(-3))
  }
  report.cards = cards

  // ---- Plugins page agrees, and Turn On works there too. A bundle change
  // reloads the page's plugins, so the page is entered again after each one.
  report.viewAfterSwitch = []
  const switchTo = async (name, want, confirm) => {
    await openPlugins()
    const calls = modelCalls()
    await clickSwitch(name)
    if (confirm) {
      await expectDialog(name)
      await press(disclosures[name][language].confirm, '[role=dialog]')
    } else {
      await settle(400)
      check(titles[name] + ' switching off asks nothing', !(await run(dialogState)).length)
    }
    // Watch the page for 8 s: when (if) it leaves the More view.
    const clicked = Date.now()
    let left = null
    let p
    while (Date.now() - clicked < 8000) {
      if (left === null && !(await inMoreView())) left = Date.now() - clicked
      await settle(200)
    }
    for (let i = 0; i < 160; i++) {
      p = await profile()
      if (p.on.includes(name) === want) break
      await settle(250)
    }
    check(titles[name] + (want ? ' on' : ' off') + ' in the profile', p.on.includes(name) === want, p)
    report.viewAfterSwitch.push({ bundle: titles[name], on: want, leftMoreViewAfterMs: left })
    // Enter the More view again until the switch shows the new state twice in a row.
    const shown = () =>
      run(
        n =>
          document
            .querySelector('[data-plugin-package="' + n + '"] [role=switch]')
            ?.getAttribute('aria-checked') ?? null,
        name
      )
    let stable = false
    for (let i = 0; i < 12 && !stable; i++) {
      await openPlugins()
      if ((await shown()) === String(want)) {
        await settle(1500)
        stable = (await shown()) === String(want)
      } else await settle(1000)
    }
    check(titles[name] + ' switch shows ' + (want ? 'on' : 'off'), stable, await run(rowState, name))
    check(titles[name] + ': no model request from the switch', modelCalls() === calls)
    return p
  }
  await openPlugins()
  let row = await run(rowState, RESUME)
  check('the Plugins page shows auto-resume on after the card', row.switch?.checked === 'true', row)
  await switchTo(RESUME, false, false)
  await switchTo(RESUME, true, true)
  await run(
    n => document.querySelector('[data-plugin-package="' + n + '"]')?.scrollIntoView({ block: 'center' }),
    RESUME
  )
  report.resumeOnRow = await run(rowState, RESUME)
  await snap('resume-on')
  check('Plugins Turn On switched auto-resume on, nothing else', (await profile()).on.join() === RESUME)
  // Translation: on, then off again, with nothing leaving loopback.
  const on = await switchTo(TRANSLATION, true, true)
  await settle(1500)
  await run(
    n => document.querySelector('[data-plugin-package="' + n + '"]')?.scrollIntoView({ block: 'center' }),
    TRANSLATION
  )
  await snap('translation-on')
  const seen = await egressLines()
  check(
    'turning translation on contacts nothing off loopback',
    Object.values(seen).every(l => l.length === 0),
    seen
  )
  report.translationOn = on
  await switchTo(TRANSLATION, false, false)
  check('translation off again; auto-resume stays on', (await profile()).on.join() === RESUME)

  // ---- A working turn the quit will interrupt (auto-resume is on).
  await press(L.newSession)
  await until(
    'composer 2',
    () => !!document.querySelector('[contenteditable="true"][role="textbox"]'),
    [],
    80
  )
  await post('PluginHold-1 ' + (english ? 'keep working' : '继续处理'))
  for (let i = 0; i < 60 && !turns.some(t => t.marker === 'PluginHold-' && t.kind === 'turn'); i++)
    await settle(250)
  check(
    'the held turn reached the model',
    turns.some(t => t.marker === 'PluginHold-' && t.kind === 'turn')
  )
  await settle(1500)
  await snap('held-turn')
  report.callsBeforeQuit = modelCalls()
  // Chromium rewrites the NetLog at the relaunch: keep the first launch's part.
  await writeFile(
    join(output, prefix + '-netlog-first.json'),
    await readFile(join(output, prefix + '-netlog.json'), 'utf8').catch(() => '')
  )
  report.turnsBeforeQuit = turns.map(({ kind, marker, notice }) => ({ kind, marker, notice }))
  console.log('Plugins page, both opt-in paths and acceptance verified; quitting during a turn')
}

export async function restore(args) {
  const { tab, product, capture } = args
  const run = (fn, ...values) => product('()=>(' + fn + ')(...' + JSON.stringify(values) + ')')
  const relaunched = Date.now()
  const quitBoxes = (await readFile(boxes, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l))
  const quitAt = Math.min(...quitBoxes.map(b => b.at))
  const afterQuit = () => turns.filter(t => t.at > quitAt)
  report.relaunchMs = relaunched - quitAt
  report.quitBoxes = quitBoxes.map(({ kind, message, detail, buttons }) => ({
    kind,
    message,
    detail,
    buttons
  }))
  check('the quit was asked about, as work was running', quitBoxes.length >= 1, quitBoxes)
  const held = turns.find(t => t.marker === 'PluginHold-' && t.kind === 'turn')
  check('the quit ended the held model request', !!held?.closed, held)
  // The recovery card asks. Nothing is sent meanwhile.
  let card
  for (let i = 0; i < 120 && !card; i++) {
    card = await run(heading => {
      const el = [...document.querySelectorAll('h1,h2,h3,h4,strong,p,div,span')].find(
        e => e.childElementCount === 0 && (e.innerText ?? '').trim() === heading
      )
      let box = el
      for (let n = 0; box && n < 6 && !box.querySelector('button'); n++) box = box.parentElement
      return (
        box && {
          text: box.innerText.trim().replace(/\s+/g, ' ').slice(0, 900),
          buttons: [...box.querySelectorAll('button')].map(b => b.innerText.trim() || b.ariaLabel)
        }
      )
    }, L.heading)
    if (!card) await tab.waitForTimeout(250)
  }
  report.recoveryCard = card
  check(
    'the interrupted session is listed for a decision',
    !!card,
    await product(() => document.body.innerText.slice(0, 600))
  )
  const hints = Object.values(recoveryHints).map(h => h[language][1])
  check(
    'the card states that nothing continues and a continuation may be charged',
    hints.some(h => card.text.includes(h)),
    card.text
  )
  check('the card offers to continue or not', card.buttons.includes(L.dismiss), card.buttons)
  await tab.waitForTimeout(450)
  await capture('plugins-recovery-card')
  while (Date.now() - relaunched < 9000) await tab.waitForTimeout(250)
  check('no model request between the quit and 9 s after the relaunch', afterQuit().length === 0, afterQuit())
  const dismissed = await run(label => {
    const b = [...document.querySelectorAll('button')].find(
      x => x.offsetWidth && x.innerText.trim() === label
    )
    b?.click()
    return !!b
  }, L.dismiss)
  check('the person can decline', dismissed)
  await tab.waitForTimeout(3000)
  check('declining sends nothing', afterQuit().length === 0, afterQuit())
  await capture('plugins-recovery-declined')
  const storage = JSON.parse(
    await readFile(join(await dshHome(), 'storages', 'session_auto_resume.json'), 'utf8').catch(() => 'null')
  )
  report.resumeStorage = storage && {
    settled: storage.global?.settled ?? null,
    running: Object.keys(storage.tables?.running ?? {}).length
  }
  // The choices survive the restart.
  const state = await profile()
  report.profileAfterRestart = state
  check('after the restart: auto-resume on, translation off', state.on.join() === RESUME, state)
  const seen = await egressLines()
  report.egress = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.length]))
  check(
    'nothing left loopback (Host, main process, Chromium proxy)',
    Object.values(seen).every(l => l.length === 0),
    seen
  )
  report.modelCalls = turns.map(({ kind, marker, notice, pluginTool }) => ({
    kind,
    marker,
    notice,
    pluginTool
  }))
  await writeFile(join(output, prefix + '.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('Plugins suite passed:', report.checks.length, 'checks')
}
