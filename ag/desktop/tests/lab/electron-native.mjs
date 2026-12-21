// Exercise the actual Electron shell and a real WebContentsView without a
// customer profile. Only the AG authorization and HTTP responses are fixtures.
import { frameMatrix } from './studio-frame.mjs'
import { pathToFileURL } from 'node:url'
import { basename, join, resolve, dirname } from 'node:path'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import peer from './customer-peer.cjs'
import { checkScreenObserver, devFixture, screenFixture } from './screen-launch.mjs'
import { writeDevCapture } from '../../scripts/dev-evidence.mjs'
import { closeFixture, electronProfile } from './owned-process.mjs'
import {
  customerEntry,
  customerMode,
  customerScratch,
  needsChat,
  profileHash
} from '../../scripts/qa-customer.mjs'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { listenLocal } from '../../src/main/loopback.ts'
import { grant } from '../fixture.ts'
import assert from 'node:assert/strict'
const root = resolve(import.meta.dirname, '../..')
const mac = process.platform === 'darwin'
const screen = process.argv.find(arg => arg.startsWith('--screen='))?.slice(9)
if (process.argv.some(arg => arg.startsWith('--screen'))) assert.ok(screen)
const productionEntry = process.argv.includes('--customer')
const packaged = process.argv.includes('--asar')
const full = /^--origin-customer=([a-f0-9]{64})$/.exec(process.argv[2])
const customerScreen = Boolean(productionEntry && packaged && screen)
if (full) assert.ok(customerScreen)
if (screen) checkScreenObserver(process.platform, screen)
const dev = process.env.AG_DEV_EVIDENCE !== undefined
if (dev && (screen || productionEntry || packaged || full))
  throw Error('Dev evidence requires the review entry')
const boundary = screen ? screenFixture(screen, customerScreen) : dev ? devFixture() : undefined
if (mac && !boundary) throw Error('HOLD: non-screen Mac Electron launches require separate review')
const { default: playwright } = await import('./owned-playwright.cjs')
const executablePath = mac
  ? process.env.AG_QA_ELECTRON
  : join(root, 'node_modules/electron/dist/electron.exe')
if (mac && !boundary) {
  // Never launch the foreground app in an unattended test. Check both keys
  // in the separate QA bundle *before* Electron or the OS can display it.
  assert.ok(executablePath?.endsWith('/AG Capture.app/Contents/MacOS/Electron'))
  const info = join(dirname(executablePath), '..', 'Info.plist')
  for (const key of ['LSUIElement', 'LSBackgroundOnly'])
    assert.equal(
      execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', info], { encoding: 'utf8' }).trim(),
      'true'
    )
  assert.ok(process.env.AG_SHIPPED && process.env.AG_MAC_NODE)
}
const output = dev ? process.env.AG_DEV_EVIDENCE_OUT : join(root, full ? customerScratch : '.tmp-native')
const temp = boundary ? boundary.scratch : await realpath(tmpdir()),
  home = await mkdtemp(join(temp, 'ag-shell-'))
assert.equal(await realpath(temp), temp)
assert.equal(await realpath(home), home)
const data = join(
    home,
    customerScreen ? 'AG Desktop' : screen === 'branding' ? 'AG Desktop Review' : 'profile'
  ),
  folder = join(home, 'Documents E')
for (const dir of [output, data, folder]) await mkdir(dir, { recursive: true })
const english = process.argv.includes('--english')
if (customerScreen) assert.deepEqual(await readdir(data), [])
else await writeFile(join(data, 'ag-language'), 'zh')
await writeFile(join(folder, 'counts.csv'), 'label,count\norchid,17\niris,26\n')
const voice = process.argv.includes('--voice')
  ? await (await import('./voice-fixture.mjs')).voiceFixture(home, process.env.AG_SHIPPED)
  : null
// Exercise fractional displays in the isolated Electron process without
// changing the Windows display settings or the user's app preferences.
const frameScale = process.argv.find(p => p.startsWith('--frame-scale='))?.split('=')[1]
if (frameScale)
  assert.ok(
    (productionEntry || ['mark', 'approvals', 'indicators'].includes(screen)) &&
      ['1', '1.25', '1.5', '1.75', '2'].includes(frameScale)
  )
const studio = process.argv.includes('--plugin')
const fixture = {
  ...grant(),
  group_name: english ? 'Symphony · Studio' : '交响 · 界面验收',
  group_platform: 'composite',
  ...(english ? { label: 'AG Studio' } : {})
}
// The VI dev fixture uses the same catalog response contract as the shell, with
// real Desktop-compatible IDs and metadata so Group models can render its table.
// The other lab scenarios retain their contract-only rows below.
const viModels = [
  {
    id: 'claude-haiku-5-5',
    context_window: 200000,
    max_output_tokens: 8192,
    supported_reasoning_efforts: ['low', 'medium', 'high'],
    default_reasoning_effort: 'medium',
    vendor_id: 'anthropic',
    vendor_name: 'Anthropic',
    supports_tools: true,
    supports_streaming: true,
    input_modalities: ['text'],
    output_modalities: ['text']
  },
  {
    id: 'gpt-6.3-astra',
    context_window: 272000,
    max_output_tokens: 16384,
    supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh'],
    default_reasoning_level: 'high',
    vendor_id: 'openai',
    vendor_name: 'OpenAI',
    supports_tools: true,
    supports_streaming: true,
    input_modalities: ['text'],
    output_modalities: ['text']
  },
  {
    id: 'deepseek-flash',
    context_window: 1000000,
    max_output_tokens: 32768,
    supported_reasoning_efforts: ['low', 'high', 'max'],
    default_reasoning_effort: 'high',
    vendor_id: 'deepseek',
    vendor_name: 'DeepSeek',
    supports_tools: true,
    supports_streaming: true,
    input_modalities: ['text'],
    output_modalities: ['text']
  }
]
const profileProbe = process.argv.includes('--hub')
if (profileProbe) fixture.label = 'AG Studio · 研究与设计工作组'
const linked = grant(100, 8, fixture.access_token.split('.')[1]).access_token
if (studio)
  fixture.wallets = [{ group_id: 2, group_name: '专属 GPT', group_platform: 'openai', access_token: linked }]
const requests = []
const graphSteps = []
const threads = process.argv.includes('--threads')
const probe = screen && (await import('./screens.mjs')).probeFor(screen, customerScreen)
const fixtureId = screen && randomBytes(16).toString('hex')
const traffic = { capabilities: 0, token: 0, models: 0, usage: 0, chat: 0, refused: 0 }
const refuse = res => {
  traffic.refused++
  return res.writeHead(403).end('{}')
}
const additions = [
  'media',
  'extensions',
  'visuals',
  'generation',
  'renewal',
  'permission-race',
  'plugins'
].find(name => process.argv.includes('--' + name))
const suite = additions && (await import('./studio-' + additions + '.mjs'))
if (suite) await suite.fixture(home, folder, fixture)
const compact = process.argv.includes('--compact')
const languages = process.argv.includes('--languages')
if (threads) await (await import('./local-fixture.mjs')).localFixture(home)
const nativeTask = process.argv.includes('--native-task')
if (nativeTask) {
  const skill = join(folder, '.agents', 'skills', 'ag-table')
  await mkdir(skill, { recursive: true })
  await writeFile(
    join(folder, 'AGENTS.md'),
    'Project notes: task marker WorkspaceInstructionAG. Use the supplied CSV.\n'
  )
  await writeFile(
    join(skill, 'SKILL.md'),
    '---\nname: ag-table\ndescription: Summarize one CSV using the AGReceiptGuide rule.\n---\n\nOutput rule SkillBodyAG. Include the count and uncertainty.\n'
  )
}
const routing = process.argv.includes('--studio-router')
let retired = false
const boundaries = process.argv.includes('--studio-boundaries')
if (boundaries) await writeFile(join(folder, 'protected.csv'), 'protected-fruit,31\n')
let commandProbe = false
const server = createServer(async (req, res) => {
  if (screen) {
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.headers.host !== new URL(site).host ||
      req.headers.origin ||
      req.headers['x-ag-screen-fixture'] !== fixtureId ||
      !peer.allowed(req.url, req.method, needsChat(screen))
    )
      return refuse(res)
    const kind = req.url === '/v1/chat/completions' ? 'chat' : req.url.split('/').at(-1)
    if (
      !['token', 'capabilities'].includes(kind) &&
      req.headers.authorization !== 'Bearer ' + fixture.access_token
    )
      return refuse(res)
    traffic[kind]++
  }
  requests.push(req.url)
  res.setHeader('Content-Type', 'application/json')
  // A suite may serve the whole synthetic AG, from consent to revocation.
  if (await suite?.serve?.(req, res)) return
  if (req.url === '/api/v1/desktop/capabilities')
    return res.end(
      JSON.stringify({
        version: 1,
        pkce: 'S256',
        ...(suite?.pictures ? { wallets: true, image_generation: true } : {})
      })
    )
  if (req.url === '/api/v1/desktop/token') {
    const parts = []
    for await (const c of req) parts.push(c)
    const body = JSON.parse(Buffer.concat(parts))
    if (
      screen &&
      (traffic.token !== 1 || body.grant_type !== 'authorization_code' || body.code !== 'a'.repeat(43))
    )
      return refuse(res)
    if (body.grant_type === 'wallet') {
      if (body.group_id !== 2 || body.access_token !== linked) return res.writeHead(403).end('{}')
      return res.end(JSON.stringify({ group_id: 2, key_id: 8 }))
    }
    return res.end(JSON.stringify(fixture))
  }
  if (req.url === '/api/v1/desktop/revoke') return res.end('{}')
  const second = studio && req.headers.authorization === 'Bearer ' + linked
  if (second && req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'gpt-only' }] }))
  if (second && req.url === '/v1/usage')
    return res.end(
      JSON.stringify({
        mode: 'unrestricted',
        remaining: 7.8,
        subscription: { daily_limit_usd: 8, daily_usage_usd: 0.2 }
      })
    )
  if (!second && req.headers.authorization !== 'Bearer ' + fixture.access_token)
    return res.writeHead(401).end('{}')
  if (req.url === '/v1/models' && probe?.catalog) return probe.catalog(res)
  if (req.url === '/v1/models' && fixture.group_id === 21)
    return res.end(JSON.stringify({ data: [{ id: retired ? 'gpt-alternate' : 'gpt-only' }] }))
  if (req.url === '/v1/models')
    return res.end(
      JSON.stringify({
        data: dev
          ? viModels
          : [
              {
                id: 'claude-contract',
                ...(suite?.pictures ? { input_modalities: ['text', 'image'] } : {}),
                ...((threads || compact) && {
                  context_window: 200000,
                  supported_reasoning_efforts: ['low', 'high', 'max']
                })
              },
              {
                id: 'gpt-contract',
                ...(threads && {
                  context_window: 128000,
                  supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh']
                })
              },
              ...(retired ? [] : [{ id: 'deepseek-contract' }]),
              ...(suite?.pictures
                ? ['gpt-image-2', 'art-1'].map(id => ({
                    id,
                    supported_endpoints: ['/v1/images/generations'],
                    supports_image_generation: true,
                    output_modalities: ['image']
                  }))
                : [])
            ]
      })
    )
  if (req.url === '/v1/usage')
    return res.end(
      JSON.stringify({
        mode: 'unrestricted',
        planName: '钱包余额',
        remaining: profileProbe ? 1234.56789012 : 28.53,
        balance: profileProbe ? 1234.56789012 : 28.53,
        usage: profileProbe
          ? {
              today: { requests: 3 },
              total: { requests: 1250, total_tokens: 870254, actual_cost: 0.012345678 }
            }
          : { total: { requests: 0, total_tokens: 0, actual_cost: 0 } }
      })
    )
  if (suite?.pictures && req.url === '/v1/images/generations' && !second) return suite.pictures(req, res)
  if (probe && req.url === '/v1/chat/completions') {
    try {
      return await probe.respond(req, res)
    } catch {
      return refuse(res)
    }
  }
  if (suite && req.url === '/v1/chat/completions') return suite.respond(req, res, graphSteps, folder)
  if (compact && req.url === '/v1/chat/completions')
    return (await import('./studio-compact.mjs')).respond(req, res, graphSteps)
  if (threads && req.url === '/v1/chat/completions')
    return (await import('./studio-threads.mjs')).respondThreads(req, res, graphSteps)
  if (nativeTask && req.url === '/v1/chat/completions') {
    const { respond } = await import('./studio-task.mjs')
    return await respond(req, res, graphSteps)
  }
  if (process.argv.includes('--diagram') && req.url === '/v1/chat/completions') {
    return (await import('./studio-diagram.mjs')).replyDiagram(req, res, graphSteps)
  }
  if (studio && req.url === '/v1/chat/completions') {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = JSON.parse(Buffer.concat(chunks))
    const messages = JSON.stringify(body.messages)
    const tools = (body.tools ?? []).map(t => t.function.name)
    const stage = messages.includes('用户为本步骤指定的分工')
    const secondStep = body.model === 'claude-contract'
    const latest = messages.slice(
      Math.max(messages.lastIndexOf('Boundary-'), messages.lastIndexOf('RouteTask-'))
    )
    const denied = latest.startsWith('Boundary-deny')
    const cancel = latest.startsWith('Boundary-cancel')
    const question = latest.startsWith('Boundary-question')
    const hadTool = body.messages.some(m => m.role === 'tool')
    const privateRead = messages.includes('protected-fruit,31')
    const observed = messages.includes('orchid,17')
    graphSteps.push({
      model: body.model,
      second,
      stage,
      tools: tools.length,
      observed,
      ...(boundaries
        ? { denied, cancel, question, hadTool, privateRead, choice: messages.includes('Only numeric total') }
        : {}),
      prior: messages.includes('ReadComplete43'),
      globalBook: messages.includes('AGBook-A'),
      sessionBook: messages.includes('AGBook-B')
    })
    const parallel = messages.includes('Concurrent evidence')
    const content = latest.startsWith('RouteTask-')
      ? 'RouterResult-' + body.model
      : denied || cancel || question
        ? secondStep
          ? 'ReviewedBoundary'
          : question
            ? 'NeedsChoiceBridge'
            : 'BoundaryComplete'
        : parallel
          ? second
            ? 'RightBranch'
            : 'LeftBranch'
          : stage
            ? secondStep
              ? 'VerifiedGraph43'
              : 'ReadComplete43'
            : 'Native title'
    const frame = (delta, finish_reason = null) =>
      'data: ' +
      JSON.stringify({
        id: 'chatcmpl-native',
        created: 1234,
        model: body.model,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason }]
      }) +
      '\n\n'
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(frame({ role: 'assistant', content: '' }))
    if (
      stage &&
      !hadTool &&
      ((!secondStep && (denied || cancel)) ||
        (secondStep && question && messages.includes('NeedsChoiceBridge')))
    ) {
      const name = question ? 'ask_user_question' : 'read'
      const args = question
        ? {
            questions: [
              {
                id: 'detail',
                question: '以什么方式交付？',
                options: [{ label: 'Only numeric total' }, { label: 'Show table' }]
              }
            ]
          }
        : { file_path: 'protected.csv' }
      res.write(
        frame({
          tool_calls: [
            {
              index: 0,
              id: 'call_guarded',
              type: 'function',
              function: { name, arguments: JSON.stringify(args) }
            }
          ]
        })
      )
      res.write(frame({}, 'tool_calls'))
    } else if (
      stage &&
      !parallel &&
      !latest.startsWith('RouteTask-') &&
      !observed &&
      !secondStep &&
      tools.includes('read') &&
      graphSteps.length < 6
    ) {
      res.write(
        frame({
          tool_calls: [
            {
              index: 0,
              id: 'call_read',
              type: 'function',
              function: { name: 'read', arguments: JSON.stringify({ file_path: 'counts.csv' }) }
            }
          ]
        })
      )
      res.write(frame({}, 'tool_calls'))
    } else {
      res.write(frame({ content }))
      res.write(frame({}, 'stop'))
    }
    return res.end('data: [DONE]\n\n')
  }
  if (commandProbe && req.url === '/v1/chat/completions') {
    const bytes = []
    for await (const part of req) bytes.push(part)
    const payload = JSON.parse(Buffer.concat(bytes).toString())
    const names = payload.tools.map(t => t.function.name)
    const count = payload.messages.filter(m => m.role === 'tool').length
    const isFirst = payload.model === 'claude-contract'
    const history = JSON.stringify(payload.messages)
    graphSteps.push({
      model: payload.model,
      count,
      tools: names.length,
      seen: history.includes('orchid,17'),
      choice: history.includes('只取合计数字'),
      parent: history.includes('ReadComplete43')
    })
    const frame = (delta, finish_reason = null) =>
      'data: ' +
      JSON.stringify({
        id: 'chatcmpl-composite',
        created: 1234,
        model: payload.model,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason }]
      }) +
      '\n\n'
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(frame({ role: 'assistant', content: '' }))
    const actions = isFirst
      ? [
          ['read', { file_path: 'counts.csv' }],
          [
            'ask_user_question',
            {
              questions: [
                {
                  id: 'format',
                  question: '如何展示结果？',
                  options: [{ label: '数字', description: '只保留数字' }, { label: '清单' }]
                }
              ]
            }
          ]
        ]
      : [['write', { file_path: 'denied.txt', content: 'rejected' }]]
    const action = actions[count]
    if (action) {
      const [name, args] = action
      assert.ok(names.includes(name))
      res.write(
        frame({
          tool_calls: [
            {
              index: 0,
              id: 'call_' + graphSteps.length,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) }
            }
          ]
        })
      )
      res.write(frame({}, 'tool_calls'))
    } else {
      res.write(frame({ content: isFirst ? 'ReadComplete43' : 'VerifiedGraph43' }))
      res.write(frame({}, 'stop'))
    }
    return res.end('data: [DONE]\n\n')
  }
  res.writeHead(400).end('{}')
})
let site
const file = join(home, 'main.cjs')
const resources = packaged ? dirname(process.env.AG_SHIPPED) : null
if (packaged) {
  assert.ok(
    productionEntry &&
      !nativeTask &&
      !voice &&
      !studio &&
      !profileProbe &&
      !process.argv.includes('--diagram')
  )
  assert.equal(await realpath(resources), resources)
  assert.equal(basename(resources).toLowerCase(), 'resources')
}
const baseline = process.argv.includes('--brand-before')
if (baseline) assert.ok(screen === 'branding' && !productionEntry && !packaged && english)
const previous = baseline
  ? pathToFileURL(await realpath(join(root, '.tmp-brand-before/dist/main/review.mjs'))).href
  : null
const source = pathToFileURL(
  join(
    packaged ? join(resources, 'app.asar') : join(root, 'dist'),
    'main',
    productionEntry ? 'index.mjs' : 'review.mjs'
  )
).href
if (boundary) assert.equal(source, boundary.source)
const bootstrap = `
const {app,BrowserWindow,dialog,shell,safeStorage}=require('electron')
const screenFence=${
  screen
    ? 'require(' +
      JSON.stringify(join(root, 'tests/lab/customer-hostnet.cjs')) +
      ').shell(require("electron"),' +
      JSON.stringify(screen) +
      ')'
    : 'null'
}
${
  screen
    ? 'require(' +
      JSON.stringify(join(root, 'tests/lab/host-journal.cjs')) +
      ').observeHosts(' +
      JSON.stringify(source) +
      ',screenFence.tap,require("electron"))'
    : ''
}
// A suite may install its own guard first, such as the egress guard of studio-plugins.mjs.
${suite?.preamble ? 'require(' + JSON.stringify(suite.preamble) + ')' : ''}
// In the non-activating test bundle, run the exact asar entry from disk.
// Never insert an inspector switch or a test-only preload into the artifact.
if(${packaged}){
  Object.defineProperty(process,'resourcesPath',{value:${JSON.stringify(resources)}})
  Object.defineProperty(app,'isPackaged',{get:()=>true})
}
if(process.platform==='darwin'){
  app.setActivationPolicy('prohibited')
  app.dock?.hide()
  BrowserWindow.prototype.showInactive=function(){}
  // Exercise local restoration without any access to the user's keychain.
  // The fixtures contain only synthetic account identifiers and grants.
  const crypto=require('node:crypto'), key=crypto.createHash('sha256').update(${JSON.stringify(home)}).digest()
  safeStorage.encryptStringAsync=async s=>{
    const iv=crypto.randomBytes(12), box=crypto.createCipheriv('aes-256-gcm',key,iv)
    return Buffer.concat([iv,box.update(s,'utf8'),box.final(),box.getAuthTag()])
  }
  safeStorage.decryptStringAsync=async b=>{
    const box=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12))
    box.setAuthTag(b.subarray(-16))
    return {result:Buffer.concat([box.update(b.subarray(12,-16)),box.final()]).toString('utf8'),shouldReEncrypt:false}
  }
  app.on('browser-window-created',(_,win)=>win.on('show',()=>{win.hide();app.exit(97)}))
}
if(${screen === 'appearance'})require(${JSON.stringify(join(root, 'tests/lab/appearance-host.cjs'))})
else if(process.platform==='darwin'&&app.dock)app.dock.setIcon=()=>{}
if(${screen === 'branding'}){
  const about=app.setAboutPanelOptions.bind(app)
  app.setAboutPanelOptions=options=>{app.testAbout=options.applicationName;return about(options)}
}
app.setPath('home',${JSON.stringify(home)})
if(app.getPath('home')!==${JSON.stringify(home)})throw Error('Unexpected fixture profile')
app.setPath('userData',${JSON.stringify(data)})
app.setPath('sessionData',${JSON.stringify(data)})
app.setPath('temp',${JSON.stringify(home)})
app.setPath('downloads',${JSON.stringify(folder)})
// Force the pairing notification to arrive after a fast login reply.
app.on('web-contents-created',(_event,wc)=>{
  const send=wc.send.bind(wc)
  wc.send=(topic,...args)=>{
    if(topic==='ag:update'&&args[0]?.pairing)return setTimeout(()=>{if(!wc.isDestroyed())send(topic,...args)},450)
    return send(topic,...args)
  }
})
// Never activate the real OS keyboard or receive typing from another app.
// Test text is sent directly to the isolated WebContents.
app.on('browser-window-created', (_event, win) => {
  win.setFocusable(false)
  win.setIgnoreMouseEvents(true)
  win.setSkipTaskbar(true)
  win.setOpacity(0)
})
BrowserWindow.prototype.show=function(){}
BrowserWindow.prototype.focus=function(){}
dialog.showOpenDialog=async()=>({canceled:false,filePaths:[app.testToolSource??${JSON.stringify(folder)}]})
app.toolChecks=[]
app.imageDialogs=[]
if(${screen === 'automatic'}){
  // Count graph wait and release signals only in this isolated process.
  app.graphWaits=[]
}
if(!screenFence)dialog.showErrorBox=()=>{}
app.testApprovals=[]
app.micPrompts=[]
app.allowFakeMic=false
// macOS in a remote session must never ask the desktop owner for access.
// Keep the product callback for direct testing. Deny all OS media requests.
if(${mac && !!voice})app.on('session-created',s=>{
 const original=s.setPermissionRequestHandler.bind(s)
 s.setPermissionRequestHandler=function(handler){
  app.testPermissions??=new Map()
  app.testPermissions.set(s,handler)
  return original((_wc,_permission,done)=>done(false))
 }
})
if(${!!voice}) {
  const cp=require('node:child_process')
  const spawn=cp.spawn
  cp.spawn=function(command,args,opts){
    if(Array.isArray(args)&&args.some(a=>typeof a==='string'&&a.endsWith('host.mjs'))){
      app.offlineGuard=true
      args=['--import',${JSON.stringify(voice?.guard ?? '')},...args]
    }
    return spawn.call(this,command,args,opts)
  }
  require('node:module').syncBuiltinESMExports()
}
app.testLinks=[]
// Test the unmodified production entry in a separate development process.
// Trap its transport and browser before it loads. No external traffic.
const productionEntry=${JSON.stringify(productionEntry)}
const expectedSite=productionEntry?'https://api.getag.org':process.env.AG_REVIEW_ORIGIN
if(screenFence){
  // Simulate the first-launch locale. Only the product persists the subsequent switch.
  app.getLocale=()=>'zh-CN'
  const peer=require(${JSON.stringify(join(root, 'tests/lab/customer-peer.cjs'))})
    .customerPeer(process.env.AG_REVIEW_ORIGIN,${!!screen && needsChat(screen)},screenFence.transmit,process.env.AG_SCREEN_FIXTURE,!productionEntry)
  screenFence.watch(peer)
  globalThis.fetch=peer.fetch
  app.testConsent=peer.open
  app.testScreen=()=>{
    const fs=require('fs'), path=require('node:path')
    const hash=file=>require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    const wc=BrowserWindow.getAllWindows()[0].webContents
    const prefs=wc.getLastWebPreferences()
    const resources=process.resourcesPath
    const home=process.env.HOME, data=path.join(home,'AG Desktop')
    return {
      packaged:app.isPackaged, inspector:wc.isDevToolsOpened(), identity:app.getName(),
      exactPage:resources===${JSON.stringify(resources)}&&wc.getURL()===require('node:url').pathToFileURL(path.join(resources,'app.asar/ui/index.html')).href,
      contained:app.getPath('home')===home&&app.getPath('temp')===home&&
        ['userData','sessionData'].every(key=>app.getPath(key)===data)&&fs.realpathSync(data)===data,
      isolated:prefs.sandbox&&prefs.contextIsolation&&!prefs.nodeIntegration&&!prefs.devTools,
      mainSHA:hash(path.join(resources,'app.asar/main/index.mjs')),
      nodeSHA:hash(path.join(resources,'runtime',process.platform==='darwin'?'node':'node.exe')),
      graphApprovals:app.testApprovals.length,traffic:peer.counts
    }
  }
}else if(productionEntry){
  const local = new URL(process.env.AG_REVIEW_ORIGIN)
  if(local.hostname!=='127.0.0.1'||local.protocol!=='http:')throw Error('Test server must be local')
  const send = globalThis.fetch
  globalThis.fetch=async(address,options)=>{
    const dst=new URL(address)
    if(dst.username||dst.password)throw Error('Unexpected credentials in URL')
    if(dst.origin===expectedSite){
      // Only the isolated meter fixture needs chat traffic on this entry.
      // The shared return below always rewrites the destination to loopback.
      const meterProbe=${screen === 'indicators'}&&dst.pathname==='/v1/chat/completions'&&options?.method==='POST'
      if(!meterProbe&&!['/api/v1/desktop/capabilities','/api/v1/desktop/token','/api/v1/desktop/revoke','/v1/models','/v1/usage'].includes(dst.pathname))throw Error('Unexpected remote request')
      if(dst.pathname.endsWith('/revoke')&&!app.releaseRevocation){
        // Hold a legitimate response until the renderer visibly distinguishes
        // pending logout from a failed revoke. The deadline fails the test.
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('Test gate was not released')),5500)
          app.releaseRevocation=()=>{clearTimeout(timer);resolve()}
        })
      }
      return send(new URL(dst.pathname,local),{...options,redirect:'error'})
    }
    if(dst.hostname!=='127.0.0.1'||dst.protocol!=='http:')throw Error('Unexpected destination')
    return send(dst,{...options,redirect:'error'})
  }
}
if(${['lifecycle', 'automatic'].includes(screen)}) require('electron').clipboard.writeText=text=>{app.testDiagnostic=text}
dialog.showMessageBox=async(...args)=>{
  const dialog=args.at(-1)
  if(${additions === 'permission-race'}&&dialog.buttons?.some(b=>['生成一张','Generate one'].includes(b))){
    app.imageDialogs.push({detail:dialog.detail,message:dialog.message,buttons:dialog.buttons,defaultId:dialog.defaultId,cancelId:dialog.cancelId})
    if(app.holdImage)await new Promise(done=>{app.releaseImage=done})
    return {response:app.allowImage?1:0}
  }
  if(${additions === 'generation'}&&dialog.buttons?.some(b=>['生成一张','Generate one'].includes(b))){
    const valid=/Main chat|主对话/.test(dialog.detail)&&dialog.detail.includes('1K')&&dialog.detail.includes('gpt-image-2')&&dialog.detail.includes('1024 × 1024')&&dialog.detail.includes('.png')&&dialog.detail.includes('Workshop poster')&&dialog.defaultId===0&&dialog.cancelId===0
    app.toolChecks.push({valid,approved:!!app.allowImage})
    return {response:valid&&app.allowImage ? 1:0}
  }
  if(${['lifecycle', 'automatic'].includes(screen)} && dialog.message==='Session diagnostics' && dialog.cancelId===0 && dialog.defaultId===0) return {response:1}
  if(${additions === 'extensions'}&&dialog?.buttons?.some(b=>['链接并启用','Link and enable'].includes(b))){
    const approved=!!app.authorizeTool
    app.toolChecks.push({approved,private:!dialog.detail.includes('NoDisplayPlaceholder'),safeDefault:dialog.defaultId===0&&dialog.cancelId===0})
    return {response:approved?1:0}
  }
  if(['允许当前工作区使用麦克风？','Allow microphone access for this workspace?'].includes(dialog?.message)){
    const simulated=app.commandLine.hasSwitch('use-fake-device-for-media-stream')&&
      app.commandLine.hasSwitch('use-file-for-fake-audio-capture')&&app.commandLine.getSwitchValue('use-file-for-fake-audio-capture')===${JSON.stringify(voice?.path ?? '')}
    app.micPrompts.push({simulated,allowed:!!app.allowFakeMic&&simulated})
    return {response:simulated&&app.allowFakeMic?1:0}
  }
  if(!['运行这张指挥画布？','Run this graph?'].includes(dialog?.message))return {response:0}
  if(screenFence&&(!${screen === 'automatic'}||dialog.defaultId!==0||dialog.cancelId!==0||
    !dialog.detail?.includes('Auto route')||app.testApprovals.length>=2))return {response:0}
  app.testApprovals.push(dialog.detail)
  return {response:app.declineNext?0:1}
}
shell.openExternal=async address=>{
  if(screenFence){
    app.testCallback=await app.testConsent(address)
    return
  }
  const link=new URL(address)
  if(link.origin===expectedSite && ['/profile','/usage'].includes(link.pathname) && !link.search && !link.hash && !link.username && !link.password){
    app.testLinks.push(link.pathname)
    return
  }
  if(${additions === 'generation'}&&link.searchParams.get('images')!=='1')throw Error('Image option not negotiated')
  const redirect=new URL(link.searchParams.get('redirect_uri'))
  if(link.origin!==expectedSite||redirect.hostname!=='127.0.0.1'||redirect.pathname!=='/ag/callback')throw Error('Unsafe fixture')
  redirect.searchParams.set('state',link.searchParams.get('state'))
  redirect.searchParams.set('code','a'.repeat(43))
  const result=await fetch(redirect)
  if(result.status!==200)throw Error('Callback')
  if(${screen === 'branding'})app.testCallback=(await result.text()).includes('AG_>')
}
import(process.env.AG_TEST_BEFORE_NAME?${JSON.stringify(previous)}:${JSON.stringify(source)})
`
await writeFile(file, bootstrap, { flag: 'wx', mode: 0o600 })
const env = {
  ...(screen ? { AG_SCREEN_FIXTURE: fixtureId } : {}),
  ...(baseline ? { AG_TEST_BEFORE_NAME: '1' } : {}),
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
        ...(screen
          ? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
          : { SHELL: '/bin/zsh', AG_MAC_NODE: process.env.AG_MAC_NODE })
      }
    : {})
}
if (process.env.AG_SHIPPED && !productionEntry) {
  env.AG_SHIPPED = process.env.AG_SHIPPED
  console.log('Testing staged release runtime')
}
if (screen && !mac)
  Object.assign(env, {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.SystemRoot,
    PATH: join(process.env.SystemRoot, 'System32')
  })
if (dev)
  Object.assign(env, {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.SystemRoot,
    PATH: join(process.env.SystemRoot, 'System32'),
    AG_DEV_EVIDENCE: '1'
  })
if (!screen && !dev)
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
const options = {
  env,
  executablePath,
  ...(screen === 'appearance' ? { colorScheme: null } : {}),
  args: [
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
      : []),
    ...(frameScale ? ['--force-device-scale-factor=' + frameScale] : []),
    ...(voice
      ? [
          '--use-fake-device-for-media-stream',
          '--use-file-for-fake-audio-capture=' + voice.path,
          '--mute-audio',
          '--disable-background-timer-throttling',
          '--disable-renderer-backgrounding'
        ]
      : []),
    ...(process.argv.includes('--studio-pressure')
      ? [
          '--disable-renderer-backgrounding',
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-features=CalculateNativeWinOcclusion'
        ]
      : []),
    ...(suite?.switches ?? []),
    file
  ],
  timeout: 22000
}
const profile = electronProfile()
let app, tab, publishScreen, finalTraffic
const observations = []
async function observeCustomer() {
  if (!customerScreen) return
  const state = await app.evaluate(({ app }) => app.testScreen())
  assert.ok(state.packaged && state.exactPage && state.contained && state.isolated && !state.inspector)
  assert.equal(state.identity, 'AG Desktop')
  assert.equal(state.traffic.refused, 0)
  observations.push(state)
}
const read = async () =>
  app.evaluate(
    async ({ BrowserWindow }, { screen, customerScreen, dev }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const view = win?.contentView.children[0]
      if (!view) return { views: 0 }
      const wc = view.webContents
      // View creation and the first document commit are separate events.
      // Never sample about:blank as though it were the native client.
      if (wc.isLoadingMainFrame() || !wc.getURL() || wc.getURL() === 'about:blank') return { views: 0 }
      const { body, isolated } = await wc.executeJavaScript(`({
      body:document.body?.innerText ?? "",
      isolated:typeof window.ag==="undefined" && typeof require==="undefined" && window.dshDesktop?.protocolVersion===1 && !document.cookie.includes("dsh-desktop-session")
    })`)
      return {
        views: win.contentView.children.length,
        shown: view.getVisible(),
        bounds: view.getBounds(),
        size: win.getContentSize(),
        isolated,
        model:
          body.includes('claude-contract') ||
          (dev && body.includes('claude-haiku-5-5')) ||
          (screen === 'models' &&
            (body.includes('gpt-6.1-sol') || (customerScreen && body.includes('custom-max')))),
        alternate: body.includes('gpt-only'),
        workspace: body.includes('Documents E'),
        brand: body.includes('AG_>'),
        preset: body.includes('工作区内修改') || body.includes('Workspace Write'),
        length: body.length
      }
    },
    { screen, customerScreen, dev }
  )
const capture = async name => {
  // The dev tier records only its VI matrix, each image with a receipt (devCapture).
  if (dev) return
  const image = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0],
      view = win.contentView.children[0]
    const wc = view?.webContents ?? win.webContents
    await wc.executeJavaScript('document.fonts.ready.then(()=>true)')
    wc.invalidate()
    await wc.capturePage()
    await new Promise(done => setTimeout(done, 170))
    return (await wc.capturePage()).toPNG().toString('base64')
  })
  await writeFile(join(output, (english ? 'en-' : '') + name + '.png'), Buffer.from(image, 'base64'))
}
const devCapture = async (name, crop) => {
  assert.ok(dev)
  const shot = await app.evaluate(async ({ BrowserWindow, screen }, crop) => {
    const win = BrowserWindow.getAllWindows()[0],
      view = win.contentView.children[0]
    const wc = view.webContents
    await wc.executeJavaScript('document.fonts.ready.then(()=>true)')
    wc.invalidate()
    await wc.capturePage()
    await new Promise(done => setTimeout(done, 170))
    const page = await wc.executeJavaScript(
      `({language:document.documentElement.lang,theme:document.body.hasAttribute('data-ds-dark-theme')?'dark':'light'})`
    )
    const [width, height] = win.getContentSize()
    return {
      image: (await (crop ? wc.capturePage(crop) : wc.capturePage())).toPNG().toString('base64'),
      width,
      height,
      deviceScale: screen.getDisplayMatching(win.getBounds()).scaleFactor,
      contentZoom: wc.getZoomFactor(),
      ...page
    }
  }, crop ?? null)
  const { image, ...meta } = shot
  return writeDevCapture({
    out: output,
    name,
    png: Buffer.from(image, 'base64'),
    ...meta,
    ...(crop && { crop }),
    entry: 'Personal',
    entrySHA256: boundary.entrySHA
  })
}
async function launch() {
  const state = boundary?.launch({ home, data, bootstrap, id: fixtureId, site, server, options })
  app = await profile.launch(
    () => playwright._electron.launch(screen || dev ? state.request : options),
    state
  )
  tab = await app.firstWindow()
  if (screen === 'appearance') {
    await tab.emulateMedia({ colorScheme: null, reducedMotion: 'reduce' })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1250, 822))
  }
  tab.on('pageerror', err => {
    if (screen) process.exitCode = 1
    else console.log('shell-error', err.message.slice(0, 160))
  })
  tab.on('console', message => {
    if (!screen && message.type() === 'error') console.log('ui-error', message.text().slice(0, 120))
  })
  tab.setDefaultTimeout(22000)
  await tab.waitForSelector('.caption')
  // Let transitions, the ASCII wordmark and viewport animations finish while
  // keeping the isolated test window invisible and out of the taskbar.
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.setSkipTaskbar(true)
    win.webContents.setBackgroundThrottling(false)
    if (process.platform !== 'darwin') win.showInactive()
    else if (win.isVisible() || win.isFocused() || win.getOpacity() !== 0)
      throw Error('Expected an invisible app')
  })
}
async function close() {
  await profile.close()
  app = undefined
}
const shellText = zh =>
  english
    ? ({
        '用 AG 账户登录': 'Sign in with AG',
        选择本地文件夹: 'Choose local folder',
        工作台: 'Workspace',
        指挥模式: 'Orchestration',
        'AG 分组和设置': 'AG group and settings',
        正在撤销本机授权: 'Revoking access',
        重试撤销: 'Retry revocation'
      }[zh] ?? zh)
    : zh
const button = name => tab.getByRole('button', { name: shellText(name), exact: true }).first()
const wait = async (predicate, attempts = 65) => {
  for (let n = 0; n < attempts; n++) {
    const current = await read()
    if (predicate(current)) return current
    await tab.waitForTimeout(260)
  }
  throw Error('Native surface did not reach expected state')
}
nativeTest: try {
  site = 'http://127.0.0.1:' + (await listenLocal(server))
  env.AG_REVIEW_ORIGIN = site
  await launch()
  if (packaged) {
    const state = await app.evaluate(({ app, BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      return {
        production: app.isPackaged,
        archive: wc.getURL().includes('/app.asar/'),
        inspectorOpen: wc.isDevToolsOpened()
      }
    })
    assert.deepEqual(state, { production: true, archive: true, inspectorOpen: false })
    await tab.waitForTimeout(490)
    await capture('customer-welcome')
  }
  if (english) {
    await button('Switch to English').click()
    await button('用 AG 账户登录').waitFor()
    await capture('signin')
    if (screen === 'appearance')
      await (await import('./screen-appearance.mjs')).loginAppearance({ app, tab, output }, 'light')
    assert.equal(await tab.evaluate(() => window.ag.language()), 'en')
    await observeCustomer()
    await close()
    await launch()
    await button('用 AG 账户登录').waitFor()
    assert.equal(await tab.evaluate(() => document.documentElement.lang), 'en-GB')
    if (screen === 'appearance')
      await (await import('./screen-appearance.mjs')).loginAppearance({ app, tab, output }, 'dark')
  }
  if (probe?.seed) {
    assert.ok(!packaged && !productionEntry && english && new URL(site).hostname === '127.0.0.1')
    await probe.seed({ app, data, site, fixture })
  }
  await button('用 AG 账户登录').click()
  await tab.waitForTimeout(800)
  console.log(
    'login',
    await tab.evaluate(async () => {
      const s = await window.ag.send({ type: 'state' })
      return {
        account: !!s.account,
        count: s.models?.length,
        pairing: !!s.pairing,
        revision: s.revision,
        issue: s.issue
      }
    })
  )
  if (packaged || english) await capture('customer-workspace')
  if (customerScreen && screen === 'models') {
    await button('选择本地文件夹').waitFor()
    await probe.select({ tab })
  }
  await button('选择本地文件夹').click()
  if (!productionEntry && !dev) await button('工作台').click()
  // A loopback origin puts the review entry in lab mode, which keeps the shell's own
  // task view. Open the workbench with the shell's request, as its enterHarness does.
  if (dev) {
    await tab.waitForFunction(async () => {
      const s = await window.ag.send({ type: 'state' })
      return !!(s.account && s.workspace && s.model)
    })
    // The main process refuses with 'workspace' until its own state is ready.
    let opened
    for (let n = 0; n < 20; n++) {
      opened = await tab.evaluate(() => window.ag.harness(true, false))
      if (opened.ready || opened.failure !== 'workspace') break
      await tab.waitForTimeout(500)
    }
    assert.equal(opened.ready, true, 'Workbench did not open: ' + opened.failure)
  }
  // Windows may scan the bundled speech and Office runtimes on their first launch.
  const first = await wait(c => c.model && c.brand && c.shown && c.workspace && c.preset, 260)
  console.log(first)
  assert.ok(first.isolated && first.views === 1 && first.preset)
  assert.equal(first.size[0], first.bounds.width)
  assert.equal(first.size[1], first.bounds.height + first.bounds.y)
  await tab.waitForTimeout(750)
  await capture('electron-native')
  const product = async callback =>
    app
      .evaluate(async ({ BrowserWindow }, source) => {
        const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
        return wc.executeJavaScript('(' + source + ')()')
      }, String(callback))
      .catch(error => {
        throw Error(String(callback).slice(0, 160) + ' ' + error.message)
      })
  if (productionEntry) {
    assert.equal(await tab.title(), 'AG_>')
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()),
      'AG_>'
    )
  }
  if (dev) {
    const { viScreens } = await import('./vi-screens.mjs')
    await viScreens({ app, tab, product, capture: devCapture, output })
    break nativeTest
  }
  if (probe) {
    assert.ok(
      english &&
        (!productionEntry ||
          customerScreen ||
          ['mark', 'appearance', 'indicators', 'approvals'].includes(screen)) &&
        !studio
    )
    const restart = async duringLoading => {
      assert.ok(['branding', 'models', 'appearance'].includes(screen))
      await observeCustomer()
      await close()
      delete env.AG_TEST_BEFORE_NAME
      if (screen === 'appearance' && duringLoading) env.AG_TEST_LOADING = '1'
      await launch()
      if (!productionEntry) await button('工作台').click()
      if (duringLoading) await duringLoading({ app, tab, output })
      const restored = await wait(c => c.model && c.shown && c.workspace)
      assert.ok(restored.isolated)
      assert.equal(requests.filter(v => v.endsWith('/token')).length, 1)
      return { app, tab }
    }
    const finish = async () => {
      await observeCustomer()
      // screens.mjs must not publish even a loose receipt before the last close.
      await close()
      assert.equal(traffic.refused, 0)
      if (full)
        return {
          mode: customerMode,
          entry: customerEntry,
          buildSHA: full[1],
          profileSHA: profileHash(data),
          freshProfile: true,
          observations,
          requests: traffic
        }
    }
    publishScreen = await probe.run({
      app,
      tab,
      capture,
      output,
      product,
      restart,
      baseline,
      frameScale,
      finish,
      validate: report => {
        boundary.finish(report, traffic)
        finalTraffic = { ...traffic }
      },
      customer: customerScreen,
      customerSet: Boolean(full)
    })
    break nativeTest
  }
  const bridges = await product(async () => {
    const api = window.dshDesktop
    const device = await api.deviceInfo()
    const dir = await window.__DSH_DIRECTORY_PICKER__.pick()
    const invalid = await api.fileActions.save({ url: 'file:///not-a-file', mode: 'download' }).then(
      () => false,
      () => true
    )
    const denied = await api.fileActions.readClipboardImage(location.origin + '/').then(
      () => false,
      () => true
    )
    const path = window.__DSH_HOST_PATHS__.pathFor(new File(['a'], 'pasted.csv'))
    const saved = await api.fileActions.save({
      url: 'data:text/plain;charset=utf-8,office-verification',
      mode: 'download',
      name: 'receipt.txt'
    })
    const reservation = await api.browser.acquire('workspace-probe')
    const guest = document.createElement('webview')
    guest.setAttribute('partition', reservation.partition)
    guest.setAttribute('src', 'about:blank#' + reservation.lease)
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('webview timeout')), 5000)
      guest.addEventListener(
        'dom-ready',
        () => {
          clearTimeout(timer)
          resolve()
        },
        { once: true }
      )
    })
    document.body.appendChild(guest)
    await ready
    const privateGuest = await guest.executeJavaScript(
      'typeof window.dshDesktop==="undefined" && typeof require==="undefined" && typeof window.ag==="undefined" && typeof window.__AG_PRODUCT__==="undefined"'
    )
    guest.remove()
    await api.browser.release(reservation.lease)
    return {
      isolatedBrowser: !!privateGuest,
      anonymousGuest: reservation.partition.startsWith('dsh-sidebar-browser-'),
      directory: dir?.endsWith('Documents E'),
      metadata: typeof device === 'string' && device.length > 0,
      invalid,
      denied,
      save: saved.status === 'saved',
      unnamed: path === '',
      fileDrag: typeof api.fileDrag.prepare === 'function',
      shortcuts: typeof api.shortcuts.edit === 'function',
      keyboard: typeof api.keyboard.subscribe === 'function',
      textures: !!api.textures,
      updaterUnreachable: !api.updates && typeof window.dshOnboarding === 'undefined'
    }
  })
  console.log(bridges)
  assert.ok(Object.values(bridges).every(Boolean))
  assert.equal(await readFile(join(folder, 'receipt.txt'), 'utf8'), 'office-verification')
  if (process.argv.includes('--diagram')) {
    const { diagram } = await import('./studio-diagram.mjs')
    await diagram({ app, tab, capture, output, graphSteps, product, folder })
  }
  if (suite)
    await suite.exercise({ app, tab, product, capture, output, graphSteps, folder, home, english, requests })
  if (languages)
    await (
      await import('./studio-language.mjs')
    ).exercise({ app, tab, capture, output, graphSteps, product, folder, english })
  if (compact)
    await (
      await import('./studio-compact.mjs')
    ).compact({ app, tab, capture, output, graphSteps, product, folder })
  if (threads)
    await (
      await import('./studio-threads.mjs')
    ).exercise({ app, tab, capture, output, graphSteps, product, folder, english })
  if (nativeTask) {
    const { execute } = await import('./studio-task.mjs')
    await execute({ app, tab, capture, output, graphSteps, product, folder })
  }
  if (voice) {
    const { voiceSuite } = await import('./studio-voice.mjs')
    const report = await voiceSuite({ product, app, tab, capture, output, voice })
    const modelRequests = requests.filter(path => path.endsWith('/chat/completions')).length
    assert.equal(modelRequests, 0)
    await writeFile(join(output, 'voice.json'), JSON.stringify({ ...report, modelRequests }, null, 2) + '\n')
  }
  if (process.argv.includes('--hub')) {
    const { hub } = await import('./studio-hub.mjs')
    await hub({ product, app, tab, capture, output, folder })
  }
  if (studio) {
    const { probe } = await import('./studio-native.mjs')
    await probe({ product, app, tab, capture, output, graphSteps })
  }
  const frames = []
  if (productionEntry) {
    if (packaged) await capture('customer-native')
    frames.push(...(await frameMatrix(app, tab, 'native')))
    if (frameScale) assert.ok(frames.every(f => f.view.rendered.css === Number(frameScale)))
    const checked = await tab.evaluate(async () => {
      const s = await window.ag.send({ type: 'state' })
      return {
        account: !!s.account,
        paired: !s.pairing,
        lab: s.lab,
        visible: !!document.querySelector('.surface-tabs')
      }
    })
    assert.deepEqual(checked, { account: true, paired: true, lab: false, visible: false })
    await product(() => document.querySelector('.ag-account').click())
    await tab.waitForTimeout(540)
    await product(() => document.querySelector('.ag-settings .ag-foot button').click())
  } else {
    await button('指挥模式').click()
    if (english) {
      await wait(c => !c.shown)
      await tab.screenshot({ path: join(output, 'en-history.png') })
    }
  }
  assert.ok((await wait(c => !c.shown)).isolated)
  if (productionEntry) frames.push(...(await frameMatrix(app, tab, 'history')))
  if (process.argv.includes('--commands')) {
    commandProbe = true
    await button('本次会话权限').click()
    await tab.getByRole('radio', { name: '每次询问' }).check()
    await tab.screenshot({ path: join(output, 'permission-picker.png') })
    await button('应用权限').click()
    await tab.waitForFunction(
      async () => (await window.ag.send({ type: 'state' })).draft?.permission === 'ask'
    )
    const graph = {
      nodes: [
        {
          id: 'n1',
          wallet: 1,
          x: 0,
          y: 0,
          model: 'claude-contract',
          label: '读取',
          instruction: 'Read counts.csv'
        },
        {
          id: 'n2',
          wallet: 1,
          x: 340,
          y: 0,
          model: 'gpt-contract',
          label: '检查',
          instruction: 'Check total'
        }
      ],
      links: [{ from: 'n1', to: 'n2' }]
    }
    const started = await tab.evaluate(async graph => {
      const next = await window.ag.send({ type: 'run', text: 'Inspect the test CSV.', graph })
      return { active: !!next.active, issue: next.issue }
    }, graph)
    assert.ok(started.active && !started.issue)
    await tab.getByText('允许读取文件？', { exact: true }).waitFor()
    await tab.screenshot({ path: join(output, 'command-approval.png') })
    await button('允许一次').click()
    await button('允许一次').click()
    await tab.getByText('如何展示结果？', { exact: true }).waitFor()
    await tab.locator('.questions textarea').fill('只取合计数字')
    await tab.screenshot({ path: join(output, 'command-question.png') })
    await button('提交回答').click()
    await tab.getByText('允许写入文件？', { exact: true }).waitFor()
    await button('拒绝').click()
    await tab.getByText('VerifiedGraph43', { exact: true }).first().waitFor()
    const record = await tab.evaluate(async () => {
      const s = await window.ag.send({ type: 'state' })
      const turn = s.tasks[0].turns[0]
      return {
        phase: turn.phase,
        permission: turn.permission,
        operations: turn.operations,
        attachments: turn.drafts.length
      }
    })
    console.log(record, graphSteps)
    assert.equal(record.phase, 'done')
    assert.equal(record.attachments, 0)
    assert.deepEqual(
      record.operations.map(op => op.status),
      ['done', 'done', 'denied']
    )
    assert.deepEqual(
      graphSteps.map(s => s.model),
      ['claude-contract', 'claude-contract', 'claude-contract', 'gpt-contract', 'gpt-contract']
    )
    assert.ok(
      graphSteps.every(s => s.tools > 20) &&
        graphSteps[1].seen &&
        graphSteps[2].choice &&
        graphSteps[3].parent
    )
    await assert.rejects(readFile(join(folder, 'denied.txt')), { code: 'ENOENT' })
    await writeFile(join(output, 'command-native.json'), JSON.stringify({ record, graphSteps }, null, 2))
    await tab.screenshot({ path: join(output, 'command-native.png') })
    commandProbe = false
  }
  await button('工作台').click()
  await wait(c => c.shown)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(965, 738))
  const resized = await wait(c => c.size[0] === c.bounds.width && c.size[0] !== first.size[0])
  assert.equal(resized.size[1], resized.bounds.height + resized.bounds.y)
  await capture('electron-narrow')
  await close()
  await launch()
  if (!productionEntry) await button('工作台').click()
  // A suite may allow the relaunch as long as the first start (studio-plugins.mjs).
  const restored = await wait(c => (studio ? c.alternate : c.model) && c.shown, suite?.relaunchWait)
  if (suite?.restore) await suite.restore({ app, tab, capture, output, product, folder, home, english })
  if (languages) await (await import('./studio-language.mjs')).restore({ app, tab, capture, output, product })
  if (threads)
    await (
      await import('./studio-threads.mjs')
    ).restore({ app, tab, capture, output, graphSteps, product, folder, english })
  if (studio) {
    assert.equal(
      await product(async () => (await window.__AG_PRODUCT__.profile()).result.hideSidebarUsage),
      true
    )
    assert.ok(
      await product(
        () =>
          !document.querySelector('.ag-account-label bdi') &&
          !document.querySelector('.ag-account').title.includes('$')
      )
    )
    assert.ok(await product(async () => !(await window.__AG_PRODUCT__.hideSidebarUsage(false)).error))
    const history = await product(() => {
      const title = Array.from(document.querySelectorAll('span,button,div')).find(
        e => e.childElementCount === 0 && e.textContent.trim() === 'Inspect counts.csv and check the sum.'
      )
      title?.click()
      return !!title
    })
    assert.ok(history, 'Saved native session missing')
    await wait(c => c.model && c.shown)
    await tab.waitForTimeout(700)
    const replay = await product(() => {
      const summary = document.querySelector('.ag-progress')?.innerText
      const answer = document.body.innerText.includes('VerifiedGraph43')
      document.querySelector('[aria-label="查看执行图"]')?.click()
      return { summary, answer }
    })
    console.log('resumed', replay)
    assert.ok(replay.answer && replay.summary.includes('2/2'))
    await tab.waitForTimeout(500)
    assert.equal(
      await product(() => !!document.querySelector('.ag-island')?.shadowRoot.querySelector('#run-title')),
      true
    )
    await capture('studio-replay')
    await product(() =>
      document.querySelector('.ag-island').shadowRoot.querySelector('[aria-label="关闭执行图"]').click()
    )
    const { parallel } = await import('./studio-native.mjs')
    const stress = process.argv.includes('--studio-pressure')
    if (stress || routing)
      await product(() => {
        window.endTracking = window.__AG_PRODUCT__.onRun(event => {
          window.testConversation = event.session
        })
      })
    await parallel({ product, app, tab, capture, output, graphSteps })
    if (stress || routing) await product(() => window.endTracking())
    if (stress) {
      const { pressure } = await import('./studio-pressure.mjs')
      await pressure({ product, app, tab, capture, output, graphSteps })
    }
    if (routing) {
      const { routeProbe } = await import('./studio-route.mjs')
      await routeProbe({
        product,
        app,
        tab,
        capture,
        output,
        graphSteps,
        retire: v => {
          retired = v
        }
      })
    }
    if (boundaries) {
      const { guard } = await import('./studio-native.mjs')
      await guard({ product, app, tab, capture, output, graphSteps })
    }
  }
  assert.ok(restored.isolated)
  assert.equal(requests.filter(v => v.endsWith('/token')).length, suite?.tokens?.() ?? (studio ? 2 : 1))
  if (studio || productionEntry) {
    await product(() => document.querySelector('.ag-account').click())
    await tab.waitForTimeout(380)
    await product(() => document.querySelector('.ag-settings .ag-foot:last-child button').click())
    await product(() => document.querySelector('.ag-settings .ag-foot:last-child button.ag-primary').click())
  } else {
    await button('AG 分组和设置').click()
    await wait(c => !c.shown)
    await tab.evaluate(async () => {
      await window.ag.send({ type: 'logout' })
    })
  }
  await wait(c => c.views === 0)
  if (productionEntry) {
    await tab
      .getByRole('status')
      .filter({ hasText: shellText('正在撤销本机授权') })
      .waitFor({ timeout: 4500 })
    assert.equal(await button('重试撤销').count(), 0)
    assert.equal(await button('用 AG 账户登录').count(), 0)
    assert.equal(requests.filter(v => v.endsWith('/revoke')).length, 0)
    await app.evaluate(async ({ app }) => {
      const until = Date.now() + 3000
      while (!app.releaseRevocation && Date.now() < until)
        await new Promise(resolve => setTimeout(resolve, 25))
      app.releaseRevocation()
    })
  }
  await tab.waitForFunction(async () => {
    const state = await window.ag.send({ type: 'state' })
    return !state.account && !state.revoking && !state.offlineRevoke
  })
  await button('用 AG 账户登录').waitFor({ state: 'visible' })
  await button('重试撤销').waitFor({ state: 'hidden' })
  assert.equal(
    requests.filter(v => v.endsWith('/revoke')).length,
    (suite?.revocations?.() ?? 0) + 1,
    'exactly one sign-out revocation delivered'
  )
  await writeFile(
    join(
      output,
      frameScale
        ? 'scale-' + Number(frameScale) * 100 + '.json'
        : packaged
          ? 'customer-packaged.json'
          : productionEntry
            ? 'customer.json'
            : languages
              ? 'en-language-electron.json'
              : compact
                ? 'en-compact-electron.json'
                : english
                  ? 'en-electron.json'
                  : 'electron.json'
    ),
    JSON.stringify(
      {
        shipped: packaged || (!productionEntry && !!process.env.AG_SHIPPED),
        packaged,
        productionEntry,
        ...(mac ? { headless: true, systemKeychain: false, mac: 'arm64' } : {}),
        calls: requests.filter(r => r.endsWith('/chat/completions')).length,
        bridges,
        first,
        resized,
        restored,
        grants: 1,
        revoked: true,
        pendingRevocationChecked: productionEntry,
        ...(productionEntry ? { frames } : {}),
        requests
      },
      null,
      2
    ) + '\n'
  )
  if (packaged || (nativeTask && !process.argv.includes('--direct'))) {
    const { recoverGroup } = await import('./restore-grant.mjs')
    await recoverGroup({
      app,
      tab,
      capture,
      output,
      packaged,
      product,
      fixture,
      requests,
      read,
      retire: () => {
        retired = true
      }
    })
  }
  console.log('AG native window, resize, surface changes, login reuse and logout checked')
} catch (e) {
  if (screen) {
    process.exitCode = 1
    throw Error('Screen probe failed. Retain scratch.')
  }
  console.log(
    'Trace frame',
    e.stack
      ?.split('\n')
      .filter(x => x.includes('electron-native.mjs'))
      .map(x => x.split('electron-native.mjs')[1])
  )
  console.log('Failure', e.name, e.message.slice(0, 240), requests, graphSteps)
  if (studio && app)
    console.log(
      await app
        .evaluate(async ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]?.contentView?.children[0]?.webContents.executeJavaScript(
            'document.body.innerText.slice(-650)'
          )
        )
        .catch(() => '')
    )
  if (tab && !tab.isClosed()) {
    console.log(await read().catch(() => ({})))
    console.log(
      await tab
        .evaluate(() => ({
          buttons: [...document.querySelectorAll('button')]
            .map(b => b.innerText)
            .filter(Boolean)
            .slice(0, 10),
          issue: document.querySelector('[role=alert]')?.textContent
        }))
        .catch(() => {})
    )
    await capture('electron-failure').catch(() => {})
  }
  process.exitCode = 1
} finally {
  try {
    await close()
  } finally {
    if (site) await closeFixture(server)
  }
  if (process.exitCode) throw Error('Native probe failed. Retain scratch.')
  if (dev) boundary.finish()
  if (probe) assert.deepEqual(traffic, finalTraffic, 'Unexpected late fixture traffic')
  assert.equal(dirname(home), temp)
  assert.ok(basename(home).startsWith('ag-shell-') && (await realpath(home)) === home)
  await rm(home, { force: true, recursive: true, maxRetries: 10, retryDelay: 200 })
}
// Origin observes this write only after the last launch and scratch cleanup.
if (probe) {
  assert.equal(traffic.refused, 0)
  if (process.exitCode) throw Error('Native shutdown failed')
  await publishScreen()
}
