// F5/F9 acceptance on the hidden Electron shell.
//
// Runs the staged retail entry (resources/app.asar, main/index.mjs) with its
// real preload (main/harness.cjs and window.__AG_PRODUCT__), the AG overlay
// from the staged runtime (ag-ui/client.js) and the staged byte-patched DSH
// client. Only the AG service is a fixture: a loopback server answers sign-in,
// the model list, usage and /v1/chat/completions. Profile, grants and
// workspace are synthetic and live in a disposable folder under os.tmpdir().
// The Host gets a test-only import that refuses non-loopback sockets, and every
// Electron session cancels non-loopback requests.
//
// Every condition forced by the harness is listed under "injected" in the
// receipt. Everything else is product behaviour. Scenarios run in this order
// in one conversation:
//
//   warm    an ordinary prompt (control)
//   late    the page holds session/prompt for 20 s, past AG's 15 s admission
//           cap, then sends it to the Host even though the client gave up.
//           The user follows the UI: Check session when offered, then sends
//           once more when Send is offered with the draft.
//   wait    as late, but the user does nothing until the turn is visible, then
//           checks the session. A careful user discards a draft offered again.
//   drop    the held prompt never reaches the Host. The user opens a new
//           session, returns, checks and sends once more when offered.
//   mid     the model streams partial text, then the connection breaks.
//   cancel  the model streams partial text and stalls; the user stops the turn.
//   rate    the model answers HTTP 429 once (JSON body), then succeeds.
//   end     one more prompt, so the last model request carries the history.
//
// The invariants describe outcomes, so they stay meaningful against a later
// fixed release. They fail on more than one billed turn or history copy per
// prompt, a draft lost before delivery is resolved, Send offered while the
// delivery is unconfirmed (from the send until the user checks the session or
// the turn is visible), new raw JSON or gateway codes in the UI, silent model
// retries after streaming or Stop, and recovery not offered within a bound.
//
// --suite=edit covers the admission dock of 836dd6b0d and later (unconfirmed
// receipts held in the realm ledger). It keeps late, wait and drop above as
// the 20 s control and adds the scenarios below. "end" then runs in the first
// conversation, before the new scenarios. Each new scenario starts a fresh
// session, so a record one scenario leaves in the ledger cannot refuse the
// next one. Holds are 20 s, or 28 s where the user acts several times
// before the late delivery.
//
//   resend    held; at the bound the user clicks "Resend unchanged".
//   retype    held; Check session; the user clears, retypes the same text and
//             presses the normal Send (a manual same-text retry).
//   edit      held; Check session; the rewritten draft is refused before the
//             Host with a charge warning; the user cancels; the late delivery
//             keeps the rewrite, which then goes out as its own message.
//   attach    a synthetic text attachment; held; Check session; the user swaps
//             it and sends; refused; the user confirms "Send as new message"
//             and so accepts a second reply.
//   clear     a synthetic attachment; held; no action. The late delivery must
//             lift the unconfirmed notice, clear the unchanged draft and
//             release its attachment.
//   another   held; "Send something else…" asks first and can be cancelled;
//             after "Unlock and edit" a different message goes out.
//   away      after one ordinary turn, held; the user opens another session
//             and returns by the sidebar. The hold and the refusal of an
//             edited draft survive the switch.
//   blank     the first prompt of a new session is held and the user leaves.
//             DSH lists the session again only after the late delivery; the
//             native New session button leads back meanwhile. Returning after
//             the delivery must show it settled, the unchanged draft cleared.
//   revisit   held; the late delivery settles it with no action. The user
//             opens another session and returns: no unconfirmed hold may
//             come back, and the next message goes out normally.
//   inbox     a long turn streams; a queued message is held and lands in the
//             Inbox after the bound.
//   subagent  a continuable subagent session: no unchanged resend is offered
//             and the same text is refused until confirmed.
//   layout    a dropped prompt: copy, button roles and narrow-window geometry
//             of each dock state (--widths), then one unchanged resend.
//
// The dock copy is compared with src/en.json (English) or the source strings
// (Chinese). A charge-risking confirmation must look different from Cancel.
// Attachments are built in the page from fixed strings. No user file,
// clipboard or OS input is touched.
//
// Windows only. From the desktop folder, through the safety wrapper:
//   $env:AG_SHIPPED = '<release>\Windows\AG Desktop\resources\runtime'
//   HOLD. Await separate authorisation with all hardware protection enabled.
//     [--suite=edit] [--only=late,wait,drop,mid,cancel,rate,resend,...]
//     [--widths=1250,900,670] [--deadline-min=40] [--out=<dir>]
//     [--publish=<new or empty dir>] [--reference=<browser actions-admission.json>]
// AG_PINNED_RUNTIME (default .tmp-runtime) is the pinned upstream runtime for
// the hash check. Exit 0: every invariant holds. 2: completed with invariant
// findings. 1: the harness could not complete or the run is invalid.
import playwright from './owned-playwright.cjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeElectron, closeFixture, watchElectron } from './owned-process.mjs'
import journal from './host-journal.cjs'
import { createReadStream } from 'node:fs'
import { createServer } from 'node:http'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { extractFile } from '@electron/asar'
import { listenLocal } from '../../src/main/loopback.ts'
import { grant } from '../fixture.ts'

const asarFile = (archive, name) => extractFile(archive, name)

const root = resolve(import.meta.dirname, '../..')
const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3)
const english = process.argv.includes('--english')
const HOLD = 20000
const HOLD_EDIT = 28000
const BUSY_MS = 32000
const CAP_SAMPLE = 15600
const OFFER_BOUND = 20000
const RECOVERY_BOUND = 40000
const LIFT_BOUND = 5000
const J = JSON.stringify
const sleep = ms => new Promise(done => setTimeout(done, ms))
const fileSha = path =>
  new Promise((done, fail) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', chunk => hash.update(chunk))
      .on('error', fail)
      .on('end', () => done(hash.digest('hex')))
  })

assert.equal(process.platform, 'win32', 'This probe drives the Windows QA launcher only')
assert.ok(process.env.AG_SHIPPED, 'Set AG_SHIPPED to the staged resources/runtime folder')
const runtime = await realpath(process.env.AG_SHIPPED)
const resources = dirname(runtime)
assert.equal(basename(runtime).toLowerCase(), 'runtime')
assert.equal(basename(resources).toLowerCase(), 'resources')
const asar = join(resources, 'app.asar')
assert.ok((await stat(asar)).isFile(), 'Missing resources/app.asar')
const executablePath = join(root, 'node_modules/electron/dist/electron.exe')
const out = resolve(option('out') ?? join(root, '.tmp-native', 'admission'))
const publish = option('publish') ? resolve(option('publish')) : null
if (publish) {
  const existing = await readdir(publish).catch(e => (e.code === 'ENOENT' ? [] : Promise.reject(e)))
  assert.equal(existing.length, 0, 'The publish folder must be new or empty')
}
const suite = option('suite') ?? null
assert.ok(suite === null || suite === 'edit', 'Unknown suite ' + suite)
const legacy = ['late', 'wait', 'drop', 'mid', 'cancel', 'rate']
const edits = [
  'resend',
  'retype',
  'edit',
  'attach',
  'clear',
  'another',
  'away',
  'blank',
  'revisit',
  'inbox',
  'subagent',
  'layout'
]
const scenarios = [...legacy, ...edits]
const selected =
  option('only')?.split(',').filter(Boolean) ??
  (suite === 'edit' ? ['late', 'wait', 'drop', ...edits] : legacy)
for (const name of selected) assert.ok(scenarios.includes(name), 'Unknown scenario ' + name)
const WIDTHS = (option('widths') ?? '1250,900,670').split(',').map(Number)
assert.ok(
  WIDTHS.every(w => Number.isInteger(w) && w >= 400 && w <= 2400),
  'Check --widths'
)
const DEADLINE_MS = Number(option('deadline-min') ?? (selected.some(n => edits.includes(n)) ? 40 : 9)) * 60000

// ------------------------------------------------------------ build identity
const conversationClient = join(runtime, 'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')
const tracked = {
  'app.asar': asar,
  'runtime/ag-ui/client.js': join(runtime, 'ag-ui/client.js'),
  'runtime/ag-ui/orchestra.mjs': join(runtime, 'ag-ui/orchestra.mjs'),
  'runtime/host.mjs': join(runtime, 'host.mjs'),
  'runtime/worker.mjs': join(runtime, 'worker.mjs'),
  'runtime/desktop-host.mjs': join(runtime, 'desktop-host.mjs'),
  'runtime/node.exe': join(runtime, 'node.exe'),
  'runtime/@deepseek-ai/dsh-client-ui-conversation/lib/client.js': conversationClient
}
async function trackedHashes() {
  const result = {}
  for (const [name, path] of Object.entries(tracked)) result[name] = await fileSha(path)
  return result
}
const pinnedNames = [
  'dsh-base/cordis.patch.yml',
  'dsh-web-app/cordis.patch.yml',
  'dsh-agent/lib/index.js',
  'dsh-llm-pi-ai/lib/index.js',
  'dsh-tools/lib/index.js'
]
async function buildIdentity() {
  const pinnedRoot = process.env.AG_PINNED_RUNTIME ?? join(root, '.tmp-runtime')
  const reference = option('reference')
    ? JSON.parse(await readFile(option('reference'), 'utf8'))?.runtime?.pinned
    : null
  const pinned = {}
  for (const name of pinnedNames) {
    const staged = await fileSha(join(runtime, 'node_modules/@deepseek-ai', name))
    const official = await fileSha(join(pinnedRoot, 'node_modules/@deepseek-ai', name)).catch(() => null)
    pinned[name] = {
      staged,
      pinnedRuntime: official === null ? 'absent' : official === staged ? 'equal' : 'different',
      reference: reference ? (reference[name] === staged ? 'equal' : 'different') : 'not given'
    }
  }
  const conversation = await readFile(conversationClient, 'utf8')
  const orchestra = await readFile(tracked['runtime/ag-ui/orchestra.mjs'], 'utf8')
  // 0.8.0 moved the policy into ag-ui/retry.mjs; older releases inline it.
  const policy = await readFile(join(runtime, 'ag-ui/retry.mjs'), 'utf8').catch(() => orchestra)
  const retry =
    orchestra.match(/retryPolicy:\s*\{\s*mode:\s*'(\w+)',\s*maxRetries:\s*(\d+)\s*\}/) ??
    policy.match(/mode:\s*'(\w+)',\s*maxRetries:\s*(\d+)/)
  const versions = await Promise.all(
    [join(root, 'node_modules/electron/dist/version'), join(resources, '..', 'version')].map(path =>
      readFile(path, 'utf8').then(
        text => text.trim(),
        () => null
      )
    )
  )
  const version = JSON.parse(
    await readFile(join(runtime, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8')
  ).version
  const app = JSON.parse(asarFile(asar, 'package.json').toString('utf8'))
  return {
    appVersion: app.version,
    appMain: app.main,
    dshVersion: version,
    pinned,
    electron: {
      launcher: versions[0],
      packagedApp: versions[1],
      equal: !!versions[0] && versions[0] === versions[1]
    },
    configured: {
      source: 'static scan of the staged runtime',
      // Inline literal (0.8.0 before the ledger) or the admitOnce and
      // continueOnce default parameter (836dd6b0d and later).
      admissionCapCallSites: conversation.split(/AbortSignal\.timeout\(15000\)|\bms = 15000\b/).length - 1,
      admissionLedger: {
        shared: conversation.includes('globalThis.__agAdmissions'),
        refusal: conversation.includes('ag/admission-unconfirmed'),
        digestRequired: conversation.includes('deduped = !!key &&')
      },
      modelRetries: retry ? { mode: retry[1], maxRetries: Number(retry[2]) } : null,
      streamIdleTimeoutMs: Number(orchestra.match(/streamIdleTimeoutMs:\s*(\d+)/)?.[1]) || null
    }
  }
}

// ------------------------------------------------------------ in-page probes
// They run in the hosted page and are serialised; they close over nothing.
// window.__f9Root, when set, scopes them to one conversation (a subagent
// session opened beside its parent).
function composerProbe() {
  const scope =
    (window.__f9Root &&
      document.querySelector('[data-conversation-session="' + CSS.escape(window.__f9Root) + '"]')) ||
    document
  const editors = [...scope.querySelectorAll('[role="textbox"][contenteditable]')]
  const box = editors.find(e => !e.closest('[data-question-key]')) ?? editors[0]
  const button = label => scope.querySelector('button[aria-label="' + label + '"]')
  const enabled = b => !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true'
  const send = button('发送消息') ?? button('Send message')
  const queue = button('排队发送') ?? button('Queue message')
  const sending = button('正在发送消息') ?? button('Sending message')
  const stop = button('停止生成') ?? button('Stop generating')
  const recovery = scope.querySelector('.ag-recovery')
  const status = recovery?.querySelector('[role="status"]')?.innerText ?? ''
  // Longer, more specific notices first: "delivered" contains "late".
  const keys = [
    ['checking', /正在核对会话|Checking session/],
    ['review', /上一条消息仍可能送达|The earlier message may still arrive/],
    ['delivered', /输入框中的原文已移除|Its copy was removed from the composer/],
    ['late', /会话记录中已有之前的消息|The earlier message is now in the session history/],
    ['uncertain', /发送结果未确认|Delivery unconfirmed/],
    ['offline', /无法确认连接|Connection unconfirmed/],
    ['running', /任务仍在运行或排队|Work is running or queued/],
    ['waiting', /请先处理待回答的问题或审批|Resolve the pending question/],
    ['idle', /会话已空闲|Session idle/],
    ['interrupted', /本轮中断|Turn interrupted/]
  ]
  const statusKey = recovery ? (keys.find(([, re]) => re.test(status))?.[0] ?? 'other') : null
  const kinds = [
    ['check', /核对会话|Check session/],
    ['reconnect', /重新连接|Reconnect/],
    ['partial', /查看未完成的回复|View partial reply/],
    ['resend', /原样重发|Resend unchanged/],
    ['another', /另发新消息|Send something else/],
    ['send-new', /作为新消息发送|Send as new message/],
    ['unlock', /解除并编辑|Unlock and edit/],
    ['confirm', /^(确认|Confirm)$/],
    ['cancel', /^(取消|Cancel)$/]
  ]
  const actions = recovery
    ? [...recovery.querySelectorAll('button, summary')]
        .filter(b => !b.disabled)
        .map(b => kinds.find(([, re]) => re.test(b.innerText.trim()))?.[0] ?? 'other')
    : []
  const resume = [...scope.querySelectorAll('button')].filter(b =>
    /继续生成|Continue generating/.test((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || ''))
  )
  const holder = scope === document ? document.querySelector('[data-conversation-session]') : scope
  return {
    text: box?.innerText ?? '',
    editable: !!box && box.getAttribute('contenteditable') === 'true' && !box.closest('[inert]'),
    sendEnabled: enabled(send),
    queueEnabled: enabled(queue),
    sending: !!sending,
    sendingEnabled: enabled(sending),
    generating: !!stop,
    overlay: !!recovery,
    statusKey,
    actions,
    continueOffered: resume.some(enabled),
    failedText: /本轮运行失败|This turn failed/.test(document.body.innerText),
    session: holder?.dataset.conversationSession ?? null
  }
}
// The dock in detail: the notice, each button with its role, label, tooltip
// and computed style, the ledger record counts for this session (never IDs,
// digests or text), and the composer's attachment chips.
function dockProbe() {
  const scope =
    (window.__f9Root &&
      document.querySelector('[data-conversation-session="' + CSS.escape(window.__f9Root) + '"]')) ||
    document
  const holder = scope === document ? document.querySelector('[data-conversation-session]') : scope
  const id = holder?.dataset.conversationSession ?? null
  const dock = scope.querySelector('.ag-recovery')
  const text = (dock?.querySelector('[role="status"]')?.innerText ?? '').trim()
  const keys = [
    ['checking', /正在核对会话|Checking session/],
    ['review-continue', /继续生成会另起一轮|Continuing starts another turn/],
    ['review', /上一条消息仍可能送达|The earlier message may still arrive/],
    ['delivered', /输入框中的原文已移除|Its copy was removed from the composer/],
    ['late', /会话记录中已有之前的消息|The earlier message is now in the session history/],
    ['uncertain', /发送结果未确认|Delivery unconfirmed/],
    ['idle-safe', /原样再发会沿用原请求编号|Resending it unchanged reuses/],
    ['idle', /会话已空闲|Session idle/],
    ['offline', /无法确认连接|Connection unconfirmed/],
    ['running', /任务仍在运行或排队|Work is running or queued/],
    ['waiting', /请先处理待回答的问题或审批|Resolve the pending question/],
    ['interrupted', /本轮中断|Turn interrupted/]
  ]
  const kinds = [
    ['check', /^(核对会话|Check session)$/],
    ['reconnect', /^(重新连接|Reconnect)$/],
    ['partial', /^(查看未完成的回复|View partial reply)$/],
    ['resend', /^(原样重发|Resend unchanged)$/],
    ['another', /^(另发新消息…|Send something else…)$/],
    ['send-new', /^(作为新消息发送|Send as new message)$/],
    ['unlock', /^(解除并编辑|Unlock and edit)$/],
    ['confirm', /^(确认|Confirm)$/],
    ['cancel', /^(取消|Cancel)$/]
  ]
  const rnd = v => Math.round(v * 10) / 10
  const buttons = dock
    ? [...dock.querySelectorAll('button, summary')].map(b => {
        const label = b.innerText.trim()
        const cs = getComputedStyle(b)
        const r = b.getBoundingClientRect()
        return {
          kind: kinds.find(([, re]) => re.test(label))?.[0] ?? 'other',
          label,
          title: b.getAttribute('title'),
          disabled: !!b.disabled,
          tone: b.getAttribute('data-ag-tone'),
          style: [cs.color, cs.backgroundColor, cs.borderTopColor, cs.borderTopWidth, cs.fontWeight].join(
            ' | '
          ),
          box: [r.left, r.top, r.right, r.bottom].map(rnd),
          clipped: b.scrollWidth > b.clientWidth + 1
        }
      })
    : []
  const ledger = id ? globalThis.__agAdmissions?.snapshot?.(id) : undefined
  const records = ledger?.records ?? []
  const chip = /^(移除文件|Remove file|移除图片|Remove image) /
  const chips = [...scope.querySelectorAll('button[aria-label]')]
    .map(b => b.getAttribute('aria-label'))
    .filter(label => chip.test(label))
    .map(label => label.replace(chip, ''))
  return {
    now: performance.now(),
    session: id,
    dock: !!dock,
    key: dock ? (keys.find(([, re]) => re.test(text))?.[0] ?? 'other') : null,
    text,
    buttons,
    held: !!dock?.getAttribute('data-ag-admission'),
    ledger: globalThis.__agAdmissions
      ? {
          records: records.length,
          open: records.filter(r => !r.released).length,
          unchecked: records.filter(r => !r.released && !r.checked).length,
          released: records.filter(r => r.released).length,
          deduped: records.filter(r => r.deduped).length,
          digests: records.filter(r => typeof r.digest === 'string').length,
          review: ledger?.review?.kind ?? null
        }
      : null,
    chips
  }
}
// Geometry of the dock at the current window size. Every value is in CSS px.
function layoutProbe() {
  const scope =
    (window.__f9Root &&
      document.querySelector('[data-conversation-session="' + CSS.escape(window.__f9Root) + '"]')) ||
    document
  const rnd = v => Math.round(v * 10) / 10
  const boxOf = el => {
    const r = el.getBoundingClientRect()
    return [r.left, r.top, r.right, r.bottom].map(rnd)
  }
  const vw = document.documentElement.clientWidth
  const base = {
    viewport: [innerWidth, innerHeight],
    pageOverflowX: document.documentElement.scrollWidth - vw
  }
  const dock = scope.querySelector('.ag-recovery')
  if (!dock) return { ...base, dock: null }
  const d = dock.getBoundingClientRect()
  const editor = [...scope.querySelectorAll('[role="textbox"][contenteditable]')].find(
    e => !e.closest('[data-question-key]')
  )
  const status = dock.querySelector('[role="status"]')
  const line = parseFloat(getComputedStyle(status).lineHeight) || 20
  const holder = scope === document ? document.querySelector('[data-conversation-session]') : scope
  return {
    ...base,
    column: holder ? boxOf(holder) : null,
    dock: boxOf(dock),
    parent: boxOf(dock.parentElement),
    editor: editor ? boxOf(editor) : null,
    dockOverflowX: dock.scrollWidth - dock.clientWidth,
    statusLines: Math.round(status.getBoundingClientRect().height / line),
    statusClipped: status.scrollWidth > status.clientWidth + 1,
    buttons: [...dock.querySelectorAll('button')].map(b => {
      const r = b.getBoundingClientRect()
      return {
        label: b.innerText.trim(),
        box: [r.left, r.top, r.right, r.bottom].map(rnd),
        clipped: b.scrollWidth > b.clientWidth + 1,
        inDock: r.left >= d.left - 0.5 && r.right <= d.right + 0.5,
        inViewport: r.left >= -0.5 && r.right <= vw + 0.5 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5
      }
    })
  }
}
// Raw error text anywhere on the page. Scenarios compare rawCount with the
// count before their own send, because earlier turns stay in the history.
function rawProbe() {
  const text = document.body.innerText
  const json = /\{\s*"(?:message|error|type|code)"\s*:/
  const code = /gateway_error|gateway\/[a-z_]+/
  const any = new RegExp('[^\\n]{0,48}(?:' + json.source + '|' + code.source + ')[^\\n]{0,48}', 'g')
  const found = text.match(any) ?? []
  // Not asserted: transport internals such as undici error codes.
  const internal = text.match(/\bUND_ERR_[A-Z_]+\b|\bE(?:CONNRESET|CONNREFUSED|PIPE|TIMEDOUT)\b/g) ?? []
  return {
    rawJson: json.test(text),
    gatewayCode: code.test(text),
    rawCount: found.length,
    rawSample: found.at(-1) ?? null,
    internalCount: internal.length,
    internalSample: internal.at(-1) ?? null
  }
}

// ------------------------------------------------------------ fixture service
// Never remove previous evidence, including files for an uncertain run.
await mkdir(dirname(out), { recursive: true })
await mkdir(out)
const temp = await realpath(tmpdir())
const home = await mkdtemp(join(temp, 'ag-f9-'))
const data = join(home, 'profile'),
  folder = join(home, 'Documents E')
for (const dir of [out, data, folder]) await mkdir(dir, { recursive: true })
await writeFile(join(data, 'ag-language'), english ? 'en' : 'zh')
const hostLog = join(home, 'host-refused.log')
const guard = join(home, 'loopback-only.mjs')
// Test-only Host import, the same shape as the voice lab's offline guard.
await writeFile(
  guard,
  `
import net from 'node:net'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const local = host => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)
const refuse = host => {
  try { appendFileSync(${J(hostLog)}, String(host).slice(0, 80) + '\\n') } catch {}
  throw Error('Outside the F9 lab')
}
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof first === 'object' ? first.host : args[1]
  if (typeof host === 'string' && !local(host)) refuse(host)
  return connect.apply(this, args)
}
const request = globalThis.fetch
globalThis.fetch = (address, ...args) => {
  const host = new URL(address.url ?? address).hostname
  if (!local(host)) refuse(host)
  return request(address, ...args)
}
syncBuiltinESMExports()
`,
  { flag: 'wx' }
)

const fixture = {
  ...grant(),
  group_name: english ? 'Symphony · Studio' : '交响 · 界面验收',
  group_platform: 'composite'
}
// No marker is a prefix of another: history counts use substring matches.
const markers = [
  'F9Warm',
  'F9Late',
  'F9Wait',
  'F9Drop',
  'F9Rate',
  'F9Mid',
  'F9Cancel',
  'F9End',
  'F9Resend',
  'F9Retype',
  'F9Edit',
  'F9Rewrite',
  'F9Attach',
  'F9Clear',
  'F9Another',
  'F9Separate',
  'F9Away',
  'F9Prime',
  'F9Blank',
  'F9Revisit',
  'F9Next',
  'F9Busy',
  'F9Queued',
  'F9Spawn',
  'F9Kid',
  'F9Follow',
  'F9Layout'
]
const answers = Object.fromEntries(
  markers.map(m => [
    m,
    'F9_' +
      m
        .slice(2)
        .replace(/[a-z](?=[A-Z])/g, c => c + '_')
        .toUpperCase() +
      '_OK'
  ])
)
// Prompts of the first conversation, checked once more by "end".
const mainMarkers = ['F9Warm', 'F9Late', 'F9Wait', 'F9Drop', 'F9Rate', 'F9Mid', 'F9Cancel', 'F9End']
// Synthetic attachments, built in the page from these strings only.
const FILES = {
  A: ['f9-note-a.txt', 'F9FILE_A synthetic note, alpha.'],
  B: ['f9-note-b.txt', 'F9FILE_B synthetic note, bravo.'],
  C: ['f9-note-c.txt', 'F9FILE_C synthetic note, charlie.']
}
const started = performance.now()
const clock = () => Math.round(performance.now() - started)
const calls = [],
  unexpected = [],
  service = { tokens: 0, revokes: 0, tools: null }
const textOf = m => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''))
const json = (res, value, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(J(value))
}
async function drain(req) {
  const parts = []
  for await (const part of req) parts.push(part)
  return Buffer.concat(parts).toString('utf8')
}
function events(res, model) {
  const frame = (delta, finish = null, usage) =>
    'data: ' +
    J({
      id: 'chatcmpl-f9',
      created: 1234,
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {})
    }) +
    '\n\n'
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  res.write(frame({ role: 'assistant', content: '' }))
  return {
    text: content => res.write(frame({ content })),
    tool: (id, name, args) => {
      res.write(
        frame({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '' } }] })
      )
      res.write(frame({ tool_calls: [{ index: 0, function: { arguments: args } }] }))
    },
    end: (finish = 'stop') =>
      res.end(
        frame({}, finish, { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912 }) +
          'data: [DONE]\n\n'
      )
  }
}
// The scripted model. A request with tools is a turn; one without is an
// auxiliary (title) request. Status 200 with a stream is a billed request.
async function completions(req, res) {
  const raw = await drain(req)
  const body = JSON.parse(raw)
  const messages = Array.isArray(body.messages) ? body.messages : []
  const users = messages.filter(m => m.role === 'user').map(textOf)
  let marker = null
  for (const text of users) marker = markers.find(k => text.includes(k)) ?? marker
  const turn = Array.isArray(body.tools) && body.tools.length > 0
  const toolNames = turn ? body.tools.map(t => t?.function?.name ?? t?.name).filter(Boolean) : []
  if (turn && !service.tools) service.tools = toolNames.toSorted()
  const delegated = messages.some(
    m => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length
  )
  // Which synthetic attachment the Host passed on with this turn's own user
  // message (by name or content); earlier messages stay in the history.
  const own = J(messages.findLast(m => m.role === 'user' && marker && textOf(m).includes(marker)) ?? null)
  const record = {
    seq: calls.length + 1,
    atMs: clock(),
    kind: turn ? 'turn' : 'aux',
    marker: turn ? marker : null,
    history: turn ? Object.fromEntries(markers.map(k => [k, users.filter(t => t.includes(k)).length])) : null,
    files: Object.keys(FILES).filter(k => own.includes('F9FILE_' + k) || own.includes(FILES[k][0])),
    filesInRequest: Object.keys(FILES).filter(k => raw.includes('F9FILE_' + k) || raw.includes(FILES[k][0])),
    toolCall: null,
    status: 0,
    streamed: false,
    completed: false,
    brokenAtMs: null,
    closedAtMs: null
  }
  calls.push(record)
  res.on('close', () => {
    record.closedAtMs = clock()
  })
  if (!turn) {
    record.status = 200
    const stream = events(res, body.model)
    stream.text('F9 admission')
    stream.end()
    record.completed = true
    return
  }
  const prior = calls.filter(c => c !== record && c.kind === 'turn' && c.marker === marker).length
  if (marker === 'F9Rate' && prior === 0) {
    record.status = 429
    return json(
      res,
      {
        error: {
          message: 'Rate limit reached (F9 fixture)',
          type: 'rate_limit_error',
          code: 'rate_limit_exceeded'
        }
      },
      429
    )
  }
  record.status = 200
  record.streamed = true
  const stream = events(res, body.model)
  if (marker === 'F9Mid' && prior === 0) {
    stream.text('F9_MID_PARTIAL ')
    setTimeout(() => {
      record.brokenAtMs = clock()
      res.destroy()
    }, 400)
    return
  }
  if (marker === 'F9Cancel' && prior === 0) {
    stream.text('F9_CANCEL_PARTIAL ')
    return
  }
  if (marker === 'F9Busy' && prior === 0) {
    stream.text('F9_BUSY_PARTIAL ')
    setTimeout(() => {
      if (res.destroyed) return
      stream.text(answers.F9Busy)
      stream.end()
      record.completed = true
    }, BUSY_MS)
    return
  }
  // The parent asks for one continuable helper; later parent requests (the
  // tool result and the completion notice) get plain text.
  if (marker === 'F9Spawn' && !delegated && toolNames.includes('subagent')) {
    record.toolCall = 'subagent'
    stream.tool(
      'call_f9kid',
      'subagent',
      J({ description: 'F9 kid task', name: 'f9-kid', prompt: 'F9Kid: reply with the kid answer only.' })
    )
    stream.end('tool_calls')
    record.completed = true
    return
  }
  stream.text(answers[marker] ?? 'F9_UNEXPECTED')
  stream.end()
  record.completed = true
}
const server = createServer((req, res) => {
  const path = String(req.url).split('?')[0]
  const handle = async () => {
    if (path === '/api/v1/desktop/capabilities') return json(res, { version: 1, pkce: 'S256' })
    if (path === '/api/v1/desktop/token') {
      await drain(req)
      service.tokens++
      return json(res, fixture)
    }
    if (path === '/api/v1/desktop/revoke') {
      await drain(req)
      service.revokes++
      return json(res, {})
    }
    if (req.headers.authorization !== 'Bearer ' + fixture.access_token) {
      unexpected.push('401 ' + req.method + ' ' + path)
      return json(res, {}, 401)
    }
    if (path === '/v1/models')
      return json(res, {
        data: [{ id: 'claude-contract' }, { id: 'gpt-contract' }, { id: 'deepseek-contract' }]
      })
    if (path === '/v1/usage')
      return json(res, {
        mode: 'unrestricted',
        planName: '钱包余额',
        remaining: 28.53,
        balance: 28.53,
        usage: { total: { requests: 0, total_tokens: 0, actual_cost: 0 } }
      })
    if (path === '/v1/chat/completions' && req.method === 'POST') return completions(req, res)
    unexpected.push(req.method + ' ' + path)
    return json(res, {}, 400)
  }
  handle().catch(() => {
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})
const site = 'http://127.0.0.1:' + (await listenLocal(server))

// ------------------------------------------------------------ Electron launcher
// Same isolation as electron-native --customer --asar: the exact ASAR entry
// runs from disk in the QA launcher, never with a test-only preload.
const source = pathToFileURL(join(asar, 'main', 'index.mjs')).href
const bootstrap = join(home, 'main.cjs')
const proof = journal.launch({
  root,
  data,
  file: join(home, 'host-events'),
  shipped: runtime,
  source,
  guard: pathToFileURL(guard).href
})
await writeFile(
  bootstrap,
  `
const {app,BrowserWindow,dialog,shell,session}=require('electron')
Object.defineProperty(process,'resourcesPath',{value:${J(resources)}})
Object.defineProperty(app,'isPackaged',{get:()=>true})
app.setPath('home',${J(home)})
if(app.getPath('home')!==${J(home)})throw Error('Unexpected fixture profile')
app.setPath('userData',${J(data)})
app.setPath('sessionData',${J(data)})
app.setPath('temp',${J(home)})
app.setPath('downloads',${J(folder)})
app.f9={dialogs:[],requests:[],blocked:[],remote:[],links:0,hostGuard:false}
// Hidden: transparent, never focusable, out of the taskbar, no OS input.
app.on('browser-window-created',(_event,win)=>{
  win.setFocusable(false)
  win.setIgnoreMouseEvents(true)
  win.setSkipTaskbar(true)
  win.setOpacity(0)
})
BrowserWindow.prototype.show=function(){}
BrowserWindow.prototype.focus=function(){}
dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${J(folder)}]})
dialog.showSaveDialog=async()=>({canceled:true})
dialog.showErrorBox=()=>{}
dialog.showMessageBox=async(...args)=>{app.f9.dialogs.push(String(args.at(-1)?.message??'').slice(0,80));return {response:0}}
shell.showItemInFolder=()=>{}
shell.openPath=async()=>'blocked by the F9 lab'
// The Host receives a test-only import that refuses non-loopback sockets.
require(${J(join(import.meta.dirname, 'host-journal.cjs'))}).observeHosts(${J(source)},()=>{app.f9.hostGuard=true})
// Every Electron session: loopback only, plus passive Host API records. The
// product registers only onBeforeSendHeaders and onHeadersReceived.
const loop=u=>{try{const x=new URL(u);return ['http:','ws:'].includes(x.protocol)&&['127.0.0.1','localhost','[::1]'].includes(x.hostname)}catch{return false}}
const inert=u=>/^(file|data|blob|devtools|chrome|chrome-error|about):/i.test(u)
const t0=Date.now(), watched=new WeakSet()
const watch=s=>{
  if(watched.has(s))return
  watched.add(s)
  s.webRequest.onBeforeRequest((d,cb)=>{
    if(inert(d.url)||loop(d.url))return cb({})
    try{app.f9.blocked.push(new URL(d.url).origin)}catch{app.f9.blocked.push('invalid')}
    cb({cancel:true})
  })
  const note=(d,status,error)=>{
    if(!loop(d.url))return
    const path=new URL(d.url).pathname
    if(!path.startsWith('/api/'))return
    app.f9.requests.push({at:Date.now()-t0,method:d.method,path:path.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}|[\\w-]{32,}/gi,':id'),status,error})
  }
  s.webRequest.onCompleted(d=>note(d,d.statusCode,null))
  s.webRequest.onErrorOccurred(d=>note(d,0,d.error))
}
app.on('session-created',watch)
app.whenReady().then(()=>watch(session.defaultSession))
// The production entry talks to the AG service. Route exactly the endpoints
// this flow uses to the loopback fixture and refuse everything else.
const expectedSite='https://api.getag.org'
const local=new URL(process.env.AG_F9_FIXTURE)
if(local.hostname!=='127.0.0.1'||local.protocol!=='http:')throw Error('Test server must be local')
const send=globalThis.fetch
globalThis.fetch=async(address,options)=>{
  const dst=new URL(address)
  if(dst.username||dst.password)throw Error('Unexpected credentials in URL')
  if(dst.origin===expectedSite){
    if(!['/api/v1/desktop/capabilities','/api/v1/desktop/token','/api/v1/desktop/revoke','/v1/models','/v1/usage','/v1/chat/completions'].includes(dst.pathname)){
      app.f9.remote.push(dst.pathname)
      throw Error('Unexpected remote request')
    }
    return send(new URL(dst.pathname,local),{...options,redirect:'error'})
  }
  if(!loop(dst.href)){
    app.f9.remote.push(dst.origin)
    throw Error('Unexpected destination')
  }
  return send(dst,{...options,redirect:'error'})
}
shell.openExternal=async address=>{
  const link=new URL(address)
  if(link.origin===expectedSite&&['/profile','/usage'].includes(link.pathname)){app.f9.links++;return}
  const redirect=new URL(link.searchParams.get('redirect_uri'))
  if(link.origin!==expectedSite||link.pathname!=='/oauth/desktop/authorize'||redirect.hostname!=='127.0.0.1'||redirect.pathname!=='/ag/callback')throw Error('Unsafe fixture')
  redirect.searchParams.set('state',link.searchParams.get('state'))
  redirect.searchParams.set('code','a'.repeat(43))
  const result=await fetch(redirect)
  if(result.status!==200)throw Error('Callback')
}
import(${J(source)})
`
)

// ------------------------------------------------------------ helpers
let app, tab
const refs = new Map()
const refOf = id => {
  if (!id) return null
  if (!refs.has(id)) refs.set(id, 'S' + (refs.size + 1))
  return refs.get(id)
}
const idOf = ref => [...refs].find(([, r]) => r === ref)?.[0]
const product = callback =>
  app
    .evaluate(async ({ BrowserWindow }, source) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      return wc.executeJavaScript('(' + source + ')()')
    }, String(callback))
    .catch(error => {
      throw Error('In page: ' + String(callback).slice(0, 120) + ' ' + error.message.slice(0, 200))
    })
const input = (text, events = []) =>
  app.evaluate(
    async ({ BrowserWindow }, { text, events }) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      if (text) await wc.insertText(text)
      for (const event of events) wc.sendInputEvent(event)
    },
    { text, events }
  )
const press = (keyCode, modifiers = []) =>
  input(
    '',
    ['keyDown', 'keyUp'].map(type => ({ type, keyCode, modifiers }))
  )
async function click(locate) {
  const point = await product(
    '() => {const el=(' +
      locate +
      ')(); if(!el) return null; const r=el.getBoundingClientRect(); const x=Math.floor(r.x+r.width/2),y=Math.floor(r.y+r.height/2); return el.contains(el.getRootNode().elementFromPoint(x,y))?{x,y}:null}'
  )
  assert.ok(point, 'Missing or obscured: ' + String(locate).slice(0, 120))
  await input(
    '',
    ['mouseMove', 'mouseDown', 'mouseUp'].map(type => ({ ...point, type, button: 'left', clickCount: 1 }))
  )
  await sleep(110)
}
async function until(test, ms = 15000, label = 'the expected state') {
  const end = Date.now() + ms
  do {
    // Only a boolean crosses IPC; a locator may return a DOM node.
    if (await product('() => !!(' + test + ')()')) return
    await sleep(90)
  } while (Date.now() < end)
  throw Error('Timed out waiting for ' + label)
}
async function waitFor(predicate, ms, label) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await predicate()) return true
    await sleep(120)
  }
  throw Error('Timed out waiting for ' + label)
}
const pageNow = () => product(() => performance.now())
async function pageAt(target) {
  for (;;) {
    const now = await pageNow()
    if (now >= target) return
    await sleep(Math.min(200, Math.max(20, target - now)))
  }
}
const shots = {}
async function snap(name) {
  const image = await app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
    await wc.executeJavaScript('document.fonts.ready.then(()=>true)')
    wc.invalidate()
    await wc.capturePage()
    await new Promise(done => setTimeout(done, 150))
    return (await wc.capturePage()).toPNG().toString('base64')
  })
  const file = 'f9-' + name + '.png'
  const bytes = Buffer.from(image, 'base64')
  await writeFile(join(out, file), bytes)
  shots[file] = createHash('sha256').update(bytes).digest('hex')
}
// Locators run in the page. With window.__f9Root set they stay inside that
// conversation; otherwise they keep the original document-wide behaviour.
const EDITOR = () =>
  (
    (window.__f9Root &&
      document.querySelector('[data-conversation-session="' + CSS.escape(window.__f9Root) + '"]')) ||
    document
  ).querySelector('[contenteditable="true"][role="textbox"]:not([inert] *)')
const SEND = () =>
  (
    (window.__f9Root &&
      document.querySelector('[data-conversation-session="' + CSS.escape(window.__f9Root) + '"]')) ||
    document
  ).querySelector('button[aria-label="发送消息"]:enabled, button[aria-label="Send message"]:enabled')
const QUEUE = () =>
  (
    (window.__f9Root &&
      document.querySelector('[data-conversation-session="' + CSS.escape(window.__f9Root) + '"]')) ||
    document
  ).querySelector('button[aria-label="排队发送"]:enabled, button[aria-label="Queue message"]:enabled')
const STOP = () =>
  document.querySelector(
    'button[aria-label="停止生成"]:enabled, button[aria-label="Stop generating"]:enabled'
  )
const CHECK = () =>
  [...document.querySelectorAll('.ag-recovery button')].find(
    b => /核对会话|Check session/.test(b.innerText) && !b.disabled
  )
const CONTINUE = () =>
  [...document.querySelectorAll('button')]
    .filter(
      b =>
        /继续生成|Continue generating/.test(
          (b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')
        ) && !b.disabled
    )
    .at(-1)
const NEW_SESSION = () => document.querySelector('[data-slot="sidebar.session.action"] button[aria-label]')
async function send(text) {
  await until(EDITOR, 15000, 'an editable composer')
  await product('() => (' + EDITOR + ')().focus()')
  await input(text)
  await until(SEND, 10000, 'an enabled Send button')
  await click(SEND)
}
async function clearComposer() {
  await product('() => { const e = (' + EDITOR + ')(); e?.focus(); return !!e }')
  await press('A', ['control'])
  await press('Backspace')
  await sleep(250)
}
const readState = (marker, answer) =>
  product(`() => {
    const c = (${composerProbe})()
    const r = (${rawProbe})()
    const body = document.body.innerText
    const count = s => (s ? body.split(s).length - 1 : 0)
    return { ...c, ...r, draft: c.text.includes(${J(marker)}), visible: count(${J(marker)}),
      answers: count(${J(answer)}), now: performance.now(),
      hold: window.__f9Hold ? { ...window.__f9Hold } : null }
  }`)
// Store only categories, booleans, counts and local references.
function view(s, origin) {
  return {
    atMs: origin === undefined ? undefined : Math.round(s.now - origin),
    session: refOf(s.session),
    overlay: s.overlay,
    status: s.statusKey,
    actions: s.actions,
    sendEnabled: s.sendEnabled,
    sending: s.sending,
    sendingEnabled: s.sendingEnabled,
    generating: s.generating,
    editable: s.editable,
    draftInComposer: s.draft,
    textVisible: s.visible,
    answers: s.answers,
    continueOffered: s.continueOffered,
    failedText: s.failedText,
    rawJson: s.rawJson,
    gatewayCode: s.gatewayCode,
    rawCount: s.rawCount,
    internalCount: s.internalCount,
    internalSample: s.internalSample,
    rawSample: s.rawSample
  }
}
async function settleIdle(ms = 25000, quiet = 1200) {
  const end = Date.now() + ms
  let since = Date.now()
  while (Date.now() < end) {
    const s = await product(composerProbe)
    if (s.generating || s.sending || s.statusKey === 'checking') since = Date.now()
    else if (Date.now() - since >= quiet) return true
    await sleep(120)
  }
  return false
}
// After clicking Check session: wait for a result other than the status shown
// before the click (or 2 s), then give the composer up to 1.5 s to apply it.
async function waitCheck(marker, answer, before) {
  const started = Date.now()
  let s,
    seen = false
  do {
    await sleep(120)
    s = await readState(marker, answer)
    seen ||= s.statusKey === 'checking'
  } while (
    Date.now() - started < 15000 &&
    (s.statusKey === 'checking' || (!seen && s.statusKey === before && Date.now() - started < 2000))
  )
  const result = s.statusKey ?? 'cleared'
  const settled = Date.now()
  while (!s.sendEnabled && Date.now() - settled < 1500) {
    await sleep(120)
    s = await readState(marker, answer)
  }
  return { s, result }
}
async function clickCheck(r, marker, answer, origin) {
  const before = (await readState(marker, answer)).statusKey
  r.actions.push({ action: 'check', atMs: Math.round((await pageNow()) - origin) })
  await click(CHECK)
  const { s, result } = await waitCheck(marker, answer, before)
  r.check = { status: result, atMs: Math.round(s.now - origin) }
  return s
}
// Sample the composer every 100 ms in the page: [ms since origin, session,
// send enabled, sending, generating, draft in composer, marker occurrences,
// overlay status, answers, raw error text, check offered, continue offered,
// open ledger records, ledger review, attachment chips].
const startSampler = (marker, answer, origin) =>
  product(`() => {
    clearInterval(window.__f9Timer)
    const rows = (window.__f9Rows = [])
    const probe = ${composerProbe}
    const raw = ${rawProbe}
    window.__f9Timer = setInterval(() => {
      const c = probe()
      const body = document.body.innerText
      const count = s => body.split(s).length - 1
      const r = raw()
      const entry = c.session ? globalThis.__agAdmissions?.snapshot?.(c.session) : undefined
      const open = entry ? entry.records.filter(x => !x.released).length : -1
      const chips = document.querySelectorAll('button[aria-label^="移除文件 "], button[aria-label^="Remove file "]').length
      rows.push([Math.round(performance.now() - ${origin}), c.session, c.sendEnabled ? 1 : 0,
        c.sending ? 1 : 0, c.generating ? 1 : 0, c.text.includes(${J(marker)}) ? 1 : 0,
        count(${J(marker)}), c.statusKey, count(${J(answer)}), r.rawCount,
        c.actions.includes('check') ? 1 : 0, c.continueOffered ? 1 : 0, open,
        entry?.review?.kind ?? null, chips, c.text.trim() ? 1 : 0])
      if (rows.length > 4000) rows.shift()
    }, 100)
    return true
  }`)
async function stopSampler() {
  const rows = await product(
    '() => { clearInterval(window.__f9Timer); const rows = window.__f9Rows ?? []; window.__f9Rows = []; return rows }'
  )
  return rows.map(
    ([
      t,
      session,
      send,
      sending,
      gen,
      draft,
      visible,
      status,
      answers,
      rawCount,
      check,
      resume,
      open,
      review,
      chips,
      text
    ]) => ({
      t,
      session: refOf(session),
      send: !!send,
      sending: !!sending,
      gen: !!gen,
      draft: !!draft,
      visible,
      status,
      answers,
      rawCount,
      check: !!check,
      resume: !!resume,
      open,
      review,
      chips,
      text: !!text
    })
  )
}
// Keep a compact timeline: only rows where something other than time changed.
const transitions = rows =>
  rows.filter((row, i) => {
    if (i === 0) return true
    const { t: _a, ...x } = row
    const { t: _b, ...y } = rows[i - 1]
    return J(x) !== J(y)
  })
// Longest run (ms) of consecutive samples matching a predicate.
function longest(rows, test) {
  let best = 0,
    start = null
  for (const row of rows) {
    if (test(row)) {
      start ??= row.t
      best = Math.max(best, row.t - start + 100)
    } else start = null
  }
  return best
}
const f9 = () => app.evaluate(({ app }) => JSON.parse(JSON.stringify(app.f9)))
const turnsFor = (marker, from = 0) => calls.slice(from).filter(c => c.kind === 'turn' && c.marker === marker)
// History grows within a conversation, so the latest model request that
// mentions a marker holds its copy count. Requests of other sessions do not
// lower it.
const latestHistory = marker =>
  calls.filter(c => c.kind === 'turn' && (c.history?.[marker] ?? 0) > 0).at(-1)?.history?.[marker] ?? 0
const PROMPT_PATHS = ['/api/session/prompt', '/api/subagents/prompt']
async function mark() {
  return { calls: calls.length, host: (await f9()).requests.length }
}
async function measure(start, marker) {
  const state = await f9()
  const host = state.requests.slice(start.host)
  const prompts = host.filter(r => r.method === 'POST' && PROMPT_PATHS.includes(r.path))
  const turns = turnsFor(marker, start.calls)
  return {
    hostPrompts: prompts.map(r => (r.status ? r.status : r.error)),
    modelRequests: turns.map(c => c.status),
    billedModelRequests: turns.filter(c => c.status === 200).length,
    historyCopies: latestHistory(marker),
    files: turns.map(c => c.files)
  }
}
async function promptsSince(start) {
  const state = await f9()
  return state.requests.slice(start.host).filter(r => r.method === 'POST' && PROMPT_PATHS.includes(r.path))
    .length
}

// ------------------------------------------------------------ scenarios
// One-shot hold of the next session/prompt fetch in the page (as the browser
// probe). "late" sends the original request when the hold ends even after a
// client abort. "never" discards it once the client has aborted; a client that
// never gives up is released by the harness after HOLD + 10 s and recorded.
// Ordinary sessions send session/prompt; a subagent follow-up sends
// subagents/prompt. Both reach the Host through the patched admitOnce.
const holdSource = (mode, ms, paths = ['session/prompt']) => `() => {
  const original = window.fetch
  const state = (window.__f9Hold = { mode: ${J(mode)}, intercepted: 0, aborted: 0, delivered: 0, status: 0, outcome: 'waiting' })
  const wrapper = function (url, init) {
    if (!${J(paths)}.some(p => String(url).split('?')[0].endsWith(p))) return original.call(window, url, init)
    window.fetch = original
    state.intercepted = performance.now()
    return new Promise((resolve, reject) => {
      let aborted = false
      const signal = init?.signal
      const abort = () => { aborted = true; state.aborted = performance.now(); reject(signal.reason) }
      if (signal?.aborted) abort()
      else signal?.addEventListener('abort', abort, { once: true })
      const deliver = outcome => {
        const { signal: _unused, ...rest } = init ?? {}
        original.call(window, url, rest).then(
          response => { state.delivered = performance.now(); state.status = response.status; state.outcome = outcome(aborted); if (!aborted) resolve(response) },
          error => { state.delivered = performance.now(); state.outcome = 'delivery-failed'; if (!aborted) reject(error) }
        )
      }
      const settle = started => {
        if (state.mode === 'late') return deliver(a => (a ? 'delivered-after-abort' : 'delivered'))
        if (aborted) { state.outcome = 'dropped-after-abort'; return }
        if (performance.now() - started < ${ms} + 10000) return setTimeout(() => settle(started), 250)
        deliver(() => 'released-by-harness')
      }
      const begin = performance.now()
      setTimeout(() => settle(begin), ${ms})
    })
  }
  window.fetch = wrapper
  return true
}`

async function warm() {
  const r = {}
  const start = await mark()
  const t0 = Date.now()
  await send('F9Warm: ordinary admission control.')
  await until(`() => document.body.innerText.includes(${J(answers.F9Warm)})`, 30000, 'the warm answer')
  r.answerMs = Date.now() - t0
  await settleIdle()
  r.session = refOf((await product(composerProbe)).session)
  await snap('warm')
  Object.assign(r, await measure(start, 'F9Warm'))
  return r
}

async function act(r, marker, answer, text, origin, name) {
  let s = await readState(marker, answer)
  if (s.overlay && s.actions.includes('check')) {
    s = await clickCheck(r, marker, answer, origin)
    await snap(name + '-checked')
  }
  r.offer = view(s, origin)
  if (s.answers > 0) r.resend = null
  else if (s.sendEnabled && s.draft) {
    r.actions.push({ action: 'resend', atMs: Math.round((await pageNow()) - origin) })
    await click(SEND)
    r.resend = 'restored-draft'
  } else if (
    !s.draft &&
    s.editable &&
    !s.sending &&
    !s.generating &&
    (!s.overlay || ['idle', 'interrupted'].includes(s.statusKey))
  ) {
    r.actions.push({ action: 'retype', atMs: Math.round((await pageNow()) - origin) })
    await send(text)
    r.resend = 'retyped'
  } else r.resend = null
}

// Open another session and come back by the original session's sidebar row.
async function switchAway(r, origin) {
  const before = (await product(composerProbe)).session
  r.actions.push({ action: 'switch-away', atMs: Math.round((await pageNow()) - origin) })
  await click(NEW_SESSION)
  await until(
    `() => document.querySelector('[data-conversation-session]')?.dataset.conversationSession !== ${J(before)}`,
    10000,
    'another session'
  )
  await sleep(600)
}
async function switchBack(r, id, origin) {
  r.actions.push({ action: 'switch-back', atMs: Math.round((await pageNow()) - origin) })
  // The sidebar row of the original session, by ID, else by its generated title.
  await click(
    `() => { const rows = [...document.querySelectorAll('[data-row-key^="session:"]')]; return rows.find(e => e.dataset.rowKey === 'session:' + ${J(id)}) ?? rows.find(e => e.innerText.includes('F9 admission')) }`
  )
  await parkPointer()
  await until(
    `() => document.querySelector('[data-conversation-session]')?.dataset.conversationSession === ${J(id)}`,
    10000,
    'the original session'
  )
  await sleep(800)
}
// Park the pointer over the empty transcript area so no sidebar hover card
// (which shows the workspace path) stays open in a frame.
async function parkPointer() {
  const point = await product(() => ({ x: innerWidth - 24, y: Math.round(innerHeight * 0.4) }))
  await input('', [{ type: 'mouseMove', ...point }])
  await sleep(250)
}
// The most recent other session in the sidebar: shown first, never folded.
const otherSession = id =>
  product(
    `() => [...document.querySelectorAll('[data-row-key^="session:"]')].map(e => e.dataset.rowKey.slice(8)).find(k => k !== ${J(id)})`
  )
// Open a session by its sidebar row ID only (edit suite).
async function switchTo(r, id, origin, action) {
  r.actions.push({ action, atMs: Math.round((await pageNow()) - origin) })
  const row = `() => [...document.querySelectorAll('[data-row-key^="session:"]')].find(e => e.dataset.rowKey === 'session:' + ${J(id)})`
  if (!(await product('() => !!(' + row + ')()'))) {
    // Older sessions fold under "Show N more sessions".
    const more = `() => [...document.querySelectorAll('button, [role="button"], [role="treeitem"], div')].find(e => /^(展开其余 \\d+ 个会话|Show \\d+ more sessions?)$/.test((e.innerText || '').trim()))`
    if (await product('() => !!(' + more + ')()')) await click(more)
    await sleep(500)
  }
  // Centre it: the sidebar footer overlaps the bottom of the list.
  await product('() => { const e = (' + row + ')(); e?.scrollIntoView({ block: "center" }); return !!e }')
  await sleep(200)
  // Row geometry only: whether it is the target, its top and height.
  r.rows = await product(
    `() => [...document.querySelectorAll('[data-row-key^="session:"]')].map(e => { const b = e.getBoundingClientRect(); return [e.dataset.rowKey === 'session:' + ${J(id)}, Math.round(b.top), Math.round(b.height)] })`
  )
  await click(row)
  await parkPointer()
  await until(
    `() => document.querySelector('[data-conversation-session]')?.dataset.conversationSession === ${J(id)}`,
    10000,
    'session ' + refOf(id)
  )
  await sleep(800)
}
async function leaveAndReturn(r, marker, answer, origin, original, name) {
  await switchAway(r, origin)
  const away = await readState(marker, answer)
  r.away = { ...view(away, origin), leakedDraft: away.draft }
  await snap(name + '-away')
  await switchBack(r, idOf(original), origin)
  r.returned = view(await readState(marker, answer), origin)
  await snap(name + '-returned')
}

async function held(name, marker, mode, policy) {
  const answer = answers[marker]
  const text = marker + (mode === 'late' ? ': admission held, then delivered late.' : ': never delivered.')
  const r = { mode, policy, holdMs: HOLD, actions: [] }
  const start = await mark()
  r.rawBaseline = (await readState(marker, answer)).rawCount
  await product(holdSource(mode, HOLD))
  const sentAt = await pageNow()
  await send(text)
  await until(() => (window.__f9Hold?.intercepted ?? 0) > 0, 10000, 'the held prompt')
  const origin = await product(() => window.__f9Hold.intercepted)
  r.sendToHoldMs = Math.round(origin - sentAt)
  await startSampler(marker, answer, origin)
  const original = refOf((await product(composerProbe)).session)
  r.session = original
  await pageAt(origin + CAP_SAMPLE)
  r.atCap = view(await readState(marker, answer), origin)
  await snap(name + '-held')
  if (policy === 'switch') await leaveAndReturn(r, marker, answer, origin, original, name)
  if (policy !== 'wait') await act(r, marker, answer, text, origin, name)
  await until(() => window.__f9Hold?.outcome !== 'waiting', HOLD + 15000, 'the end of the hold')
  if (policy === 'wait') {
    await until(`() => document.body.innerText.includes(${J(answer)})`, 30000, 'the late answer').catch(
      error => (r.error = error.message)
    )
    await settleIdle()
    let s = await readState(marker, answer)
    r.afterAdmission = view(s, origin)
    await snap(name + '-admitted')
    if (s.overlay && s.actions.includes('check')) {
      s = await clickCheck(r, marker, answer, origin)
      await snap(name + '-checked')
    }
    r.offer = view(s, origin)
    r.admittedDraftOffered = s.sendEnabled && s.draft
    if (s.draft) {
      // The turn already ran. A careful user discards the copy.
      r.actions.push({ action: 'discard', atMs: Math.round((await pageNow()) - origin) })
      await clearComposer()
    }
  }
  const hold = await product(() => ({ ...window.__f9Hold }))
  r.hold = {
    outcome: hold.outcome,
    abortedAtMs: hold.aborted ? Math.round(hold.aborted - origin) : null,
    deliveredAtMs: hold.delivered ? Math.round(hold.delivered - origin) : null,
    deliveredStatus: hold.status || null
  }
  // A late admission starts its own turn; let it finish before counting.
  await sleep(1500)
  await until(`() => document.body.innerText.includes(${J(answer)})`, 25000, 'the answer').catch(
    error => (r.error ??= error.message)
  )
  await settleIdle()
  await sleep(1200)
  const rows = await stopSampler()
  r.settled = view(await readState(marker, answer), origin)
  await snap(name + '-settled')
  Object.assign(r, await measure(start, marker))
  // Delivery is unconfirmed from the send until the user's first resolving
  // action (check, resend, retype) or until the turn is visible.
  const firstAction = r.actions.find(a => ['check', 'resend', 'retype'].includes(a.action))?.atMs
  const admitted = rows.find(row => row.session === original && row.answers > 0)?.t
  const resolvedAt = Math.min(firstAction ?? Infinity, admitted ?? Infinity)
  const ambiguous = rows.filter(row => row.session === original && row.t < resolvedAt)
  const pending = r.hold.deliveredAtMs ?? (r.hold.outcome === 'dropped-after-abort' ? HOLD : Infinity)
  // An offer counts once the client has given up (or, without an abort, once
  // it no longer shows the send as in progress). Earlier rows may still show
  // the previous turn's notice.
  const fresh = row =>
    row.session === original && (r.hold.abortedAtMs !== null ? row.t >= r.hold.abortedAtMs : !row.sending)
  r.window = {
    resolvedAtMs: Number.isFinite(resolvedAt) ? resolvedAt : null,
    samples: ambiguous.length,
    sendEnabledMs: longest(ambiguous, row => row.send),
    draftMissingMs: longest(ambiguous, row => row.visible === 0),
    firstOfferMs: rows.find(row => fresh(row) && (row.check || row.resume || row.send))?.t ?? null,
    answerVisibleMs: admitted ?? null,
    // Ground truth, not asserted: Send with the draft while the held request
    // was still able to reach the Host.
    resendOfferedWhileInFlightMs: longest(
      rows.filter(row => row.session === original && row.t < pending),
      row => row.send && row.draft
    ),
    // Not asserted: an older "Session idle" notice still shown during a send.
    staleIdleNoticeWhileSendingMs: longest(
      rows.filter(row => row.session === original),
      row => row.sending && row.status === 'idle'
    ),
    rawSeen: rows.some(row => row.rawCount > r.rawBaseline) || r.settled.rawCount > r.rawBaseline
  }
  r.timeline = transitions(rows)
  r.userActions = r.actions.filter(a => ['check', 'resend', 'retype'].includes(a.action)).length
  return r
}

async function rate() {
  const marker = 'F9Rate',
    answer = answers[marker]
  const r = { actions: [] }
  const start = await mark()
  r.rawBaseline = (await readState(marker, answer)).rawCount
  const origin = await pageNow()
  await startSampler(marker, answer, origin)
  await send('F9Rate: reply once the rate limit clears.')
  let s,
    first = null,
    failedSince = null
  const end = Date.now() + 45000
  while (!first && Date.now() < end) {
    s = await readState(marker, answer)
    if (s.answers > 0) first = 'answer'
    else if (s.continueOffered) first = 'continue-offered'
    else if (!s.generating && !s.sending && (s.failedText || s.statusKey === 'interrupted')) {
      failedSince ??= Date.now()
      if (Date.now() - failedSince > 3000) first = 'failure-without-continue'
    }
    if (!first) await sleep(150)
  }
  assert.ok(first, 'Rate probe: no answer and no visible failure within 45 s')
  r.first = first
  r.atFirst = view(s, origin)
  await snap('rate-first-outcome')
  if (first === 'continue-offered') {
    r.actions.push({ action: 'continue', atMs: Math.round((await pageNow()) - origin) })
    await click(CONTINUE)
  } else if (first === 'failure-without-continue') {
    if (s.sendEnabled && s.draft) {
      r.actions.push({ action: 'resend', atMs: Math.round((await pageNow()) - origin) })
      await click(SEND)
    } else if (s.editable && !s.draft) {
      r.actions.push({ action: 'retype', atMs: Math.round((await pageNow()) - origin) })
      await send('F9Rate: reply once the rate limit clears.')
    }
  }
  await until(`() => document.body.innerText.includes(${J(answer)})`, 30000, 'the rate answer').catch(
    error => (r.error = error.message)
  )
  r.answerMs = Math.round((await pageNow()) - origin)
  await settleIdle()
  const rows = await stopSampler()
  r.done = view(await readState(marker, answer), origin)
  await snap('rate-done')
  r.rawSeen =
    rows.some(row => row.rawCount > r.rawBaseline) ||
    r.atFirst.rawCount > r.rawBaseline ||
    r.done.rawCount > r.rawBaseline
  r.timeline = transitions(rows)
  Object.assign(r, await measure(start, marker))
  return r
}

async function mid() {
  const marker = 'F9Mid'
  const r = { actions: [] }
  const start = await mark()
  r.rawBaseline = (await readState(marker, 'F9_MID_PARTIAL')).rawCount
  const origin = await pageNow()
  await startSampler(marker, 'F9_MID_PARTIAL', origin)
  await send('F9Mid: the stream breaks after partial text.')
  await waitFor(() => turnsFor(marker, start.calls)[0]?.brokenAtMs != null, 20000, 'the broken stream')
  const broken = Date.now()
  // Watch long enough for any automatic retry to reach the model.
  let shown = null
  while (Date.now() - broken < 8000) {
    const s = await readState(marker, 'F9_MID_PARTIAL')
    if (!shown && !s.generating && !s.sending && (s.overlay || s.failedText))
      shown = { afterBreakMs: Date.now() - broken, ...view(s, origin) }
    await sleep(150)
  }
  r.failureShown = shown
  r.partialVisible = await product(
    () =>
      document.body.innerText.includes('F9_MID_PARTIAL') || !!document.querySelector('.ag-recovery details')
  )
  await snap('mid-failed')
  const rows = await stopSampler()
  r.rawSeen = rows.some(row => row.rawCount > r.rawBaseline)
  r.timeline = transitions(rows)
  Object.assign(r, await measure(start, marker))
  return r
}

async function cancel() {
  const marker = 'F9Cancel'
  const r = { actions: [] }
  const start = await mark()
  r.rawBaseline = (await readState(marker, 'F9_CANCEL_PARTIAL')).rawCount
  const origin = await pageNow()
  await startSampler(marker, 'F9_CANCEL_PARTIAL', origin)
  await send('F9Cancel: the stream stalls until it is stopped.')
  await until(
    `() => document.body.innerText.includes('F9_CANCEL_PARTIAL') && !!(${STOP})()`,
    20000,
    'the stalled stream'
  )
  await snap('cancel-streaming')
  const call = turnsFor(marker, start.calls)[0]
  const stoppedAt = clock()
  r.actions.push({ action: 'stop', atMs: Math.round((await pageNow()) - origin) })
  await click(STOP)
  await until(`() => !(${STOP})()`, 10000, 'the end of the stopped turn').catch(
    error => (r.error = error.message)
  )
  await waitFor(() => call?.closedAtMs != null, 8000, 'the model request to close').catch(() => {})
  r.modelClosedAfterStopMs = call?.closedAtMs != null ? call.closedAtMs - stoppedAt : null
  await sleep(6000)
  const s = await readState(marker, 'F9_CANCEL_OK')
  r.after = view(s, origin)
  r.usable = s.editable && s.statusKey !== 'uncertain'
  await snap('cancel-stopped')
  const rows = await stopSampler()
  r.rawSeen = rows.some(row => row.rawCount > r.rawBaseline) || s.rawCount > r.rawBaseline
  r.timeline = transitions(rows)
  Object.assign(r, await measure(start, marker))
  return r
}

// ------------------------------------------------------------ edit suite
// Product copy of the dock: the Chinese source strings of recovery.jsx. The
// English expectation is looked up in src/en.json at run time.
const COPY = {
  uncertain: '发送结果未确认。请先核对会话，不会自动重发。',
  checking: '正在核对会话…',
  'idle-safe': '会话已空闲。原样再发会沿用原请求编号，不会重复；改写后发送需再次确认。',
  idle: '会话已空闲。核对历史和工具结果后可手动发送。',
  review: '上一条消息仍可能送达。确认后，这次发送会成为另一条消息，可能多一次回复和计费。',
  'review-continue':
    '上一条消息仍可能送达。继续生成会另起一轮，可能多一次回复和计费。确认后请再点「继续生成」。',
  delivered: '会话记录中已有之前的消息，输入框中的原文已移除。',
  late: '会话记录中已有之前的消息。'
}
const LABELS = {
  check: '核对会话',
  reconnect: '重新连接',
  resend: '原样重发',
  another: '另发新消息…',
  'send-new': '作为新消息发送',
  unlock: '解除并编辑',
  confirm: '确认',
  cancel: '取消'
}
const TITLES = { resend: '沿用原请求编号，至多留下一条消息。' }
const DOCK_RE = {
  check: '^(核对会话|Check session)$',
  reconnect: '^(重新连接|Reconnect)$',
  resend: '^(原样重发|Resend unchanged)$',
  another: '^(另发新消息…|Send something else…)$',
  'send-new': '^(作为新消息发送|Send as new message)$',
  unlock: '^(解除并编辑|Unlock and edit)$',
  confirm: '^(确认|Confirm)$',
  cancel: '^(取消|Cancel)$'
}
// The user explicitly accepts a second reply with these.
const CONSENT = ['send-new', 'unlock', 'confirm']
const dockButton = kind => `() => {
  const scope = (window.__f9Root && document.querySelector('[data-conversation-session="' + CSS.escape(window.__f9Root) + '"]')) || document
  const re = new RegExp(${J(DOCK_RE[kind])})
  return [...scope.querySelectorAll('.ag-recovery button')].find(b => !b.disabled && re.test(b.innerText.trim()))
}`
const dockIs = keys => `() => ${J(keys)}.includes((${dockProbe})().key)`
const chipSelector = name =>
  ['移除文件 ', 'Remove file '].map(prefix => 'button[aria-label=' + J(prefix + name) + ']').join(', ')
const observations = []
const at = async origin => Math.round((await pageNow()) - origin)
async function clickDock(r, kind, origin) {
  r.actions.push({ action: kind, atMs: await at(origin) })
  await click(dockButton(kind))
}
// One step of a scenario: dock, ledger counts, attachments and composer.
async function state(r, step, origin, marks = []) {
  const d = await product(dockProbe)
  const c = await product(composerProbe)
  const row = {
    step,
    atMs: Math.round(d.now - origin),
    session: refOf(d.session),
    dock: d.key,
    buttons: d.buttons.map(b => b.kind + (b.disabled ? ':disabled' : '')),
    ledger: d.ledger,
    chips: d.chips,
    draft: marks.filter(m => c.text.includes(m)),
    draftEmpty: !c.text.trim(),
    sendEnabled: c.sendEnabled,
    queueEnabled: c.queueEnabled,
    sending: c.sending,
    generating: c.generating,
    editable: c.editable
  }
  r.steps.push(row)
  if (d.dock)
    observations.push({
      scenario: r.name,
      step,
      key: d.key,
      text: d.text,
      buttons: d.buttons.map(({ kind, label, title, style, tone, box, clipped, disabled }) => ({
        kind,
        label,
        title,
        style,
        tone,
        height: Math.round((box[3] - box[1]) * 10) / 10,
        clipped,
        disabled
      }))
    })
  return row
}
const stepOf = (r, name) => r.steps.findLast(s => s.step === name)
// The scenario in progress, kept so a failure still reports its steps.
let current = null
const begin = (name, extra = {}) => (current = { name, steps: [], actions: [], ...extra })
// A late-delivery notice before the held original was delivered (or at all
// when it never is) can only describe the user's own resend.
const earlyNotice = (rows, hold) =>
  longest(
    rows.filter(x => x.t < (hold?.deliveredAtMs ?? Infinity)),
    x => ['late', 'delivered'].includes(x.status)
  )
// A new conversation for each edit scenario.
async function freshSession(r) {
  await product(() => {
    window.__f9Root = undefined
    return true
  })
  const before = (await product(composerProbe)).session
  r.actions.push({ action: 'new-session', atMs: null })
  await click(NEW_SESSION)
  await until(
    `() => { const s = document.querySelector('[data-conversation-session]')?.dataset.conversationSession; return !!s && s !== ${J(before)} }`,
    10000,
    'a fresh session'
  )
  await until(EDITOR, 15000, 'an editable composer')
  await sleep(600)
  const d = await product(dockProbe)
  r.session = refOf(d.session)
  r.fresh = { dock: d.dock, ledger: d.ledger, chips: d.chips.length }
  return d.session
}
async function editTo(text, r) {
  // The dock hands the composer back asynchronously after Check session.
  await until(`() => (${composerProbe})().editable`, 5000, 'an editable composer')
  for (let attempt = 0; attempt < 2; attempt++) {
    // Click into the composer first, as a user would.
    await click(EDITOR)
    await product('() => { const e = (' + EDITOR + ')(); e?.focus(); return !!e }')
    await press('A', ['control'])
    await input(text)
    await sleep(300)
    if ((await product(composerProbe)).text.trim() === text.trim()) return
    if (r) r.inputRetries = (r.inputRetries ?? 0) + 1
    await sleep(500)
  }
  throw Error('The composer did not take the edited text')
}
// Synthetic text files, pasted outside the editor the way a file drop or
// paste reaches DSH's composer intake. Bytes come from FILES only.
async function attachFile(key) {
  const [name, body] = FILES[key]
  await product('() => { const e = (' + EDITOR + ')(); e?.focus(); return !!e }')
  const taken = await product(`() => {
    const data = new DataTransfer()
    data.items.add(new File([${J(body)}], ${J(name)}, { type: 'text/plain', lastModified: 0 }))
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    return event.defaultPrevented
  }`)
  assert.ok(taken, 'The composer did not take the synthetic attachment ' + key)
  await until(`() => !!document.querySelector(${J(chipSelector(name))})`, 15000, 'the chip of ' + name)
  await sleep(500)
}
async function detachFile(key) {
  const [name] = FILES[key]
  await click(`() => document.querySelector(${J(chipSelector(name))})`)
  await until(`() => !document.querySelector(${J(chipSelector(name))})`, 5000, 'the removed chip of ' + name)
}
// Check session from the dock and wait for its result.
async function checkDock(r, origin) {
  const before = (await product(dockProbe)).key
  await clickDock(r, 'check', origin)
  const begun = Date.now()
  let d,
    seen = false
  do {
    await sleep(120)
    d = await product(dockProbe)
    seen ||= d.key === 'checking'
  } while (
    Date.now() - begun < 15000 &&
    (d.key === 'checking' || (!seen && d.key === before && Date.now() - begun < 2000))
  )
  await sleep(300)
  r.check = { status: d.key, atMs: Math.round(d.now - origin) }
  return d.key
}
// Compose, hold the next session/prompt, send and sample until the bound.
async function heldStart(
  r,
  { marker, text, mode = 'late', hold = HOLD, files = [], via = 'send', marks = [], paths }
) {
  r.holdMs = hold
  r.mode = mode
  const start = r.start ?? (await mark())
  await until(EDITOR, 15000, 'an editable composer')
  await product('() => (' + EDITOR + ')().focus()')
  await input(text)
  for (const key of files) await attachFile(key)
  await product(holdSource(mode, hold, paths))
  const target = via === 'queue' ? QUEUE : SEND
  await until(target, 15000, via === 'queue' ? 'an enabled Queue button' : 'an enabled Send button')
  const sentAt = await pageNow()
  await click(target)
  await until(() => (window.__f9Hold?.intercepted ?? 0) > 0, 10000, 'the held prompt')
  const origin = await product(() => window.__f9Hold.intercepted)
  r.sendToHoldMs = Math.round(origin - sentAt)
  await startSampler(marker, answers[marker], origin)
  await pageAt(origin + CAP_SAMPLE)
  await state(r, 'cap', origin, [marker, ...marks])
  await snap(r.name + '-held')
  return { start, origin }
}
async function holdResult(r, origin) {
  await until(() => window.__f9Hold?.outcome !== 'waiting', 45000, 'the end of the hold')
  const hold = await product(() => ({ ...window.__f9Hold }))
  r.hold = {
    outcome: hold.outcome,
    abortedAtMs: hold.aborted ? Math.round(hold.aborted - origin) : null,
    deliveredAtMs: hold.delivered ? Math.round(hold.delivered - origin) : null,
    deliveredStatus: hold.status || null
  }
}
// Wait for the answers, settle, record and count every marker.
async function heldEnd(r, { start, origin, wait = [], marks = [] }) {
  for (const answer of wait)
    await until(`() => document.body.innerText.includes(${J(answer)})`, 40000, 'the answer ' + answer).catch(
      error => (r.error ??= error.message)
    )
  await sleep(1200)
  await settleIdle()
  await state(r, 'settled', origin, marks)
  await snap(r.name + '-settled')
  const rows = await stopSampler()
  r.timeline = transitions(rows)
  r.hostPrompts = (await measure(start, marks[0])).hostPrompts
  r.counts = {}
  for (const m of marks) {
    const { hostPrompts: _all, ...count } = await measure(start, m)
    r.counts[m] = count
  }
  r.consents = r.actions.filter(a => CONSENT.includes(a.action)).length
  return rows
}
// The unconfirmed notice must lift without a user action once the late
// delivery is admitted. Returns ms from delivery to the first other state.
function liftAfter(rows, deliveredAtMs) {
  if (deliveredAtMs === null || deliveredAtMs === undefined) return null
  const row = rows.find(x => x.t >= deliveredAtMs && x.status !== 'uncertain')
  return row ? row.t - deliveredAtMs : null
}

async function resendUnchanged() {
  const r = begin('resend')
  const marker = 'F9Resend'
  await freshSession(r)
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Resend: held past the bound, then resent unchanged from the dock.'
  })
  await clickDock(r, 'resend', origin)
  await sleep(700)
  await state(r, 'resent', origin, [marker])
  await snap('resend-resent')
  await holdResult(r, origin)
  const rows = await heldEnd(r, { start, origin, wait: [answers[marker]], marks: [marker] })
  r.earlyLateNoticeMs = earlyNotice(rows, r.hold)
  return r
}

async function retype() {
  const r = begin('retype')
  const marker = 'F9Retype'
  const text = 'F9Retype: held past the bound, then typed again by hand.'
  await freshSession(r)
  const { start, origin } = await heldStart(r, { marker, text })
  await checkDock(r, origin)
  await state(r, 'checked', origin, [marker])
  await snap('retype-checked')
  r.actions.push({ action: 'clear', atMs: await at(origin) })
  await clearComposer()
  await state(r, 'cleared', origin, [marker])
  r.actions.push({ action: 'retype', atMs: await at(origin) })
  await send(text)
  await sleep(700)
  await state(r, 'retyped', origin, [marker])
  await snap('retype-retyped')
  await holdResult(r, origin)
  const rows = await heldEnd(r, { start, origin, wait: [answers[marker]], marks: [marker] })
  r.reviewSeen = rows.some(x => x.status === 'review' || x.review)
  r.earlyLateNoticeMs = earlyNotice(rows, r.hold)
  return r
}

async function edit() {
  const r = begin('edit')
  const marker = 'F9Edit',
    rewrite = 'F9Rewrite'
  await freshSession(r)
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Edit: the original message.',
    hold: HOLD_EDIT,
    marks: [rewrite]
  })
  await checkDock(r, origin)
  await state(r, 'checked', origin, [marker, rewrite])
  await snap('edit-checked')
  r.actions.push({ action: 'rewrite', atMs: await at(origin) })
  await editTo('F9Rewrite: the user rewrote this message before the first one was confirmed.', r)
  const before = await mark()
  r.actions.push({ action: 'send-rewrite', atMs: await at(origin) })
  await click(SEND)
  await until(dockIs(['review']), 6000, 'the review before a separate message')
  await sleep(900)
  r.refused = { hostPrompts: await promptsSince(before), modelRequests: calls.length - before.calls }
  await state(r, 'review', origin, [marker, rewrite])
  await snap('edit-review')
  await clickDock(r, 'cancel', origin)
  await sleep(500)
  await state(r, 'cancelled', origin, [marker, rewrite])
  await snap('edit-cancelled')
  await holdResult(r, origin)
  await until(
    `() => document.body.innerText.includes(${J(answers[marker])})`,
    40000,
    'the late original'
  ).catch(error => (r.error ??= error.message))
  await until(dockIs(['late', 'delivered']), 10000, 'the late-delivery notice').catch(
    error => (r.error ??= error.message)
  )
  await settleIdle()
  await state(r, 'late', origin, [marker, rewrite])
  await snap('edit-late')
  // The kept rewrite now goes out as its own message.
  r.actions.push({ action: 'send-kept-rewrite', atMs: await at(origin) })
  await until(SEND, 10000, 'Send for the kept rewrite')
  await click(SEND)
  const rows = await heldEnd(r, { start, origin, wait: [answers[rewrite]], marks: [marker, rewrite] })
  r.liftAfterDeliveryMs = liftAfter(rows, r.hold.deliveredAtMs)
  return r
}

async function attach() {
  const r = begin('attach')
  const marker = 'F9Attach'
  await freshSession(r)
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Attach: please read the attached synthetic note.',
    hold: HOLD_EDIT,
    files: ['A']
  })
  await checkDock(r, origin)
  await state(r, 'checked', origin, [marker])
  r.actions.push({ action: 'swap-attachment', atMs: await at(origin) })
  await detachFile('A')
  await attachFile('B')
  await state(r, 'swapped', origin, [marker])
  const before = await mark()
  r.actions.push({ action: 'send-swapped', atMs: await at(origin) })
  await until(SEND, 10000, 'Send with the swapped attachment')
  await click(SEND)
  await until(dockIs(['review']), 6000, 'the review before a separate message')
  await sleep(900)
  r.refused = { hostPrompts: await promptsSince(before), modelRequests: calls.length - before.calls }
  await state(r, 'review', origin, [marker])
  await snap('attach-review')
  await clickDock(r, 'send-new', origin)
  await sleep(800)
  await state(r, 'confirmed', origin, [marker])
  await holdResult(r, origin)
  await waitFor(
    () => turnsFor(marker, start.calls).filter(c => c.completed).length >= 2,
    40000,
    'both replies'
  ).catch(error => (r.error ??= error.message))
  await heldEnd(r, { start, origin, wait: [answers[marker]], marks: [marker] })
  return r
}

async function clear() {
  const r = begin('clear')
  const marker = 'F9Clear'
  await freshSession(r)
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Clear: unchanged until the late delivery.',
    files: ['C']
  })
  await holdResult(r, origin)
  await until(dockIs(['delivered', 'late']), 15000, 'the late-delivery notice').catch(
    error => (r.error ??= error.message)
  )
  await sleep(300)
  await state(r, 'lifted', origin, [marker])
  await snap('clear-lifted')
  const rows = await heldEnd(r, { start, origin, wait: [answers[marker]], marks: [marker] })
  r.liftAfterDeliveryMs = liftAfter(rows, r.hold.deliveredAtMs)
  // After the delivery, Send must never come back with the delivered draft.
  r.draftOfferedAfterDeliveryMs = longest(
    rows.filter(x => x.t >= (r.hold.deliveredAtMs ?? Infinity)),
    x => x.send && x.draft
  )
  return r
}

async function another() {
  const r = begin('another')
  const marker = 'F9Another',
    separate = 'F9Separate'
  await freshSession(r)
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Another: the first message, still unconfirmed.',
    hold: HOLD_EDIT,
    marks: [separate]
  })
  const before = await mark()
  await clickDock(r, 'another', origin)
  await until(dockIs(['review']), 5000, 'the explicit review')
  await sleep(400)
  await state(r, 'confirming', origin, [marker, separate])
  await snap('another-confirming')
  await clickDock(r, 'cancel', origin)
  await until(dockIs(['uncertain']), 5000, 'the hold again')
  await state(r, 'cancelled', origin, [marker, separate])
  await snap('another-cancelled')
  r.whileAsking = { hostPrompts: await promptsSince(before), modelRequests: calls.length - before.calls }
  await clickDock(r, 'another', origin)
  await until(dockIs(['review']), 5000, 'the explicit review again')
  await clickDock(r, 'unlock', origin)
  await sleep(600)
  await state(r, 'unlocked', origin, [marker, separate])
  await snap('another-unlocked')
  r.actions.push({ action: 'send-separate', atMs: await at(origin) })
  await editTo('F9Separate: a different message the user chose to send.', r)
  await until(SEND, 10000, 'Send after unlocking')
  await click(SEND)
  await until(
    `() => document.body.innerText.includes(${J(answers[separate])})`,
    30000,
    'the separate answer'
  ).catch(error => (r.error ??= error.message))
  await holdResult(r, origin)
  const rows = await heldEnd(r, {
    start,
    origin,
    wait: [answers[separate], answers[marker]],
    marks: [marker, separate]
  })
  r.liftAfterDeliveryMs = liftAfter(rows, r.hold.deliveredAtMs)
  return r
}

async function away() {
  const r = begin('away')
  const marker = 'F9Away'
  const id = await freshSession(r)
  // One ordinary turn first: DSH lists a session once it has history.
  r.start = await mark()
  r.actions.push({ action: 'send-prime', atMs: null })
  await send('F9Prime: an ordinary first turn in this session.')
  await until(`() => document.body.innerText.includes(${J(answers.F9Prime)})`, 30000, 'the prime answer')
  await settleIdle()
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Away: unconfirmed while the user looks elsewhere.',
    hold: HOLD_EDIT
  })
  // A session whose first prompt is unconfirmed is still blank to DSH, so
  // New session would stay on it. Leave through another existing session.
  await switchTo(r, await otherSession(id), origin, 'switch-away')
  await state(r, 'away', origin, [marker])
  await snap('away-other')
  await switchTo(r, id, origin, 'switch-back')
  await state(r, 'returned', origin, [marker])
  await snap('away-returned')
  await checkDock(r, origin)
  await state(r, 'checked', origin, [marker])
  r.actions.push({ action: 'rewrite', atMs: await at(origin) })
  await editTo('F9Away: edited after coming back, before the first one was confirmed.', r)
  const before = await mark()
  r.actions.push({ action: 'send-rewrite', atMs: await at(origin) })
  await click(SEND)
  await until(dockIs(['review']), 6000, 'the review after returning')
  await sleep(900)
  r.refused = { hostPrompts: await promptsSince(before), modelRequests: calls.length - before.calls }
  await state(r, 'review', origin, [marker])
  await snap('away-review')
  await clickDock(r, 'cancel', origin)
  await holdResult(r, origin)
  await until(dockIs(['late', 'delivered']), 15000, 'the late-delivery notice').catch(
    error => (r.error ??= error.message)
  )
  await state(r, 'late', origin, [marker])
  r.actions.push({ action: 'discard-rewrite', atMs: await at(origin) })
  await clearComposer()
  const rows = await heldEnd(r, { start, origin, wait: [answers[marker]], marks: [marker] })
  r.liftAfterDeliveryMs = liftAfter(rows, r.hold.deliveredAtMs)
  return r
}

async function blank() {
  const r = begin('blank')
  const marker = 'F9Blank'
  const id = await freshSession(r)
  const listed = () =>
    product(
      `() => [...document.querySelectorAll('[data-row-key^="session:"]')].some(e => e.dataset.rowKey === 'session:' + ${J(id)})`
    )
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Blank: the first message of a new session, still unconfirmed.',
    hold: HOLD_EDIT
  })
  r.listed = { whileHeld: await listed() }
  const elsewhere = await otherSession(id)
  await switchTo(r, elsewhere, origin, 'switch-away')
  r.listed.afterLeaving = await listed()
  await state(r, 'away', origin, [marker])
  await snap('blank-away')
  // Does the native New session button lead back to the held session?
  r.actions.push({ action: 'new-session', atMs: await at(origin) })
  await click(NEW_SESSION)
  await sleep(1500)
  r.newSessionReturns = (await product(composerProbe)).session === id
  await state(r, 'new-session', origin, [marker])
  await snap('blank-new-session')
  await switchTo(r, elsewhere, origin, 'switch-away-again')
  // The late delivery lands while the user is elsewhere.
  await holdResult(r, origin)
  await waitFor(listed, 15000, 'the session listed after the late delivery').catch(
    error => (r.error ??= error.message)
  )
  r.listed.afterDelivery = await listed()
  await switchTo(r, id, origin, 'switch-back')
  await until(dockIs(['delivered', 'late']), 10000, 'the late-delivery notice after returning').catch(
    error => (r.error ??= error.message)
  )
  await state(r, 'returned', origin, [marker])
  await snap('blank-returned')
  await heldEnd(r, { start, origin, wait: [answers[marker]], marks: [marker] })
  return r
}

async function revisit() {
  const r = begin('revisit')
  const marker = 'F9Revisit'
  const id = await freshSession(r)
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Revisit: settled by its late delivery, then revisited.'
  })
  // No action: the late delivery settles the send.
  await holdResult(r, origin)
  await until(dockIs(['delivered', 'late']), 15000, 'the late-delivery notice').catch(
    error => (r.error ??= error.message)
  )
  await until(
    `() => document.body.innerText.includes(${J(answers[marker])})`,
    30000,
    'the late answer'
  ).catch(error => (r.error ??= error.message))
  await settleIdle()
  await state(r, 'settled-first', origin, [marker])
  await switchTo(r, await otherSession(id), origin, 'switch-away')
  await state(r, 'away', origin, [marker])
  await switchTo(r, id, origin, 'switch-back')
  await sleep(600)
  await state(r, 'returned', origin, [marker])
  await snap('revisit-returned')
  // A held composer needs Check session first (the user's only way on).
  if ((await product(dockProbe)).key === 'uncertain') {
    await checkDock(r, origin)
    await state(r, 'checked', origin, [marker])
  }
  r.actions.push({ action: 'send-next', atMs: await at(origin) })
  await send('F9Next: an ordinary next message after returning.')
  await heldEnd(r, { start, origin, wait: [answers.F9Next], marks: [marker, 'F9Next'] })
  return r
}

async function inbox() {
  const r = begin('inbox')
  const marker = 'F9Queued'
  await freshSession(r)
  r.start = await mark()
  r.actions.push({ action: 'send-busy', atMs: null })
  await send('F9Busy: a long turn that keeps streaming.')
  await until(
    `() => document.body.innerText.includes('F9_BUSY_PARTIAL') && !!(${STOP})()`,
    20000,
    'the busy stream'
  )
  await sleep(600)
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Queued: queued while the turn runs.',
    via: 'queue'
  })
  await holdResult(r, origin)
  // The Host keeps a queued prompt in the Inbox until the running turn ends.
  let liftedAt = null
  await waitFor(
    async () => {
      const k = (await product(dockProbe)).key
      if (k === 'uncertain') return false
      liftedAt = clock()
      return true
    },
    15000,
    'the Inbox admission'
  ).catch(error => (r.error ??= error.message))
  await state(r, 'inbox', origin, [marker])
  await snap('inbox-admitted')
  // The Host's Inbox row for the admitted prompt (DSH queue.remove).
  r.queuedRows = await product(
    () =>
      document.querySelectorAll(
        'button[aria-label="删除排队消息"], button[aria-label="Remove queued message"]'
      ).length
  )
  const rows = await heldEnd(r, {
    start,
    origin,
    wait: [answers.F9Busy, answers[marker]],
    marks: [marker, 'F9Busy']
  })
  const turn = turnsFor(marker, start.calls)[0]
  r.liftedBeforeQueuedTurn = liftedAt !== null && !!turn && liftedAt < turn.atMs
  r.liftAfterDeliveryMs = liftAfter(rows, r.hold.deliveredAtMs)
  return r
}

// Open the helper's own conversation the native way: its activity row in the
// session panel offers "Open in sidebar" (dsh-client-ui-subagent).
const OPEN_ASIDE = () =>
  [...document.querySelectorAll('[data-subagent-open-aside]')].find(e =>
    /f9-kid|F9 kid task/i.test(e.getAttribute('aria-label') || '')
  )
const PANEL_TOGGLE = () =>
  [...document.querySelectorAll('button')].find(b =>
    /会话面板|Session panel/.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || ''))
  )
const HELPER_ACTIVITY = () =>
  [...document.querySelectorAll('[data-activity-row]')].find(e =>
    /f9-kid|F9 kid task/i.test(e.textContent || '')
  )
// Product UI only: tags, roles, data attribute names and short labels.
function subagentDom() {
  const pick = e => ({
    tag: e.tagName,
    role: e.getAttribute('role'),
    aria: (e.getAttribute('aria-label') || '').slice(0, 60),
    data: [...e.attributes]
      .map(a => a.name)
      .filter(n => n.startsWith('data-'))
      .join(' ')
      .slice(0, 120),
    text: (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50)
  })
  return {
    subagent: [
      ...document.querySelectorAll(
        '[data-subagent-action], [data-subagent-panel], [data-subagent-open-aside], [data-subagent-current]'
      )
    ]
      .map(pick)
      .slice(0, 10),
    panel: !!document.querySelector('aside[data-session-panel]'),
    rows: [...document.querySelectorAll('[data-activity-row]')].map(pick).slice(0, 10),
    toggles: [...document.querySelectorAll('button')]
      .filter(b =>
        /会话面板|Session panel|子智能体|subagent/i.test(
          (b.textContent || '') + (b.getAttribute('aria-label') || '')
        )
      )
      .map(pick)
      .slice(0, 10)
  }
}
async function hover(locate) {
  const point = await product(
    '() => { const el = (' +
      locate +
      ')(); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) } }'
  )
  if (point) await input('', [{ type: 'mouseMove', ...point }])
  await sleep(400)
}
async function openChild(r, parent) {
  const known = [...refs.keys()]
  const roots = () =>
    product(() =>
      [...document.querySelectorAll('[data-conversation-session]')].map(e => e.dataset.conversationSession)
    )
  r.discovery = { before: await product(subagentDom) }
  if (!(await product('() => !!(' + OPEN_ASIDE + ')()'))) {
    if (!(await product(() => !!document.querySelector('aside[data-session-panel]')))) {
      await until(PANEL_TOGGLE, 5000, 'the session panel toggle')
      r.actions.push({ action: 'open-session-panel', atMs: null })
      await click(PANEL_TOGGLE)
      await until(() => !!document.querySelector('aside[data-session-panel]'), 5000, 'the session panel')
    }
    await until(HELPER_ACTIVITY, 8000, 'the helper activity row').catch(() => {})
    await hover(HELPER_ACTIVITY)
    r.discovery.panel = await product(subagentDom)
  }
  await until(OPEN_ASIDE, 5000, 'Open in sidebar for the helper').catch(error => {
    throw Error(error.message + ' ' + J(r.discovery).slice(0, 600))
  })
  r.actions.push({ action: 'open-helper-in-sidebar', atMs: null })
  await click(OPEN_ASIDE)
  let child = null
  await waitFor(
    async () => {
      child = (await roots()).find(id => id && id !== parent && !known.includes(id)) ?? null
      return !!child
    },
    10000,
    'the helper conversation'
  )
  return child
}

async function subagent() {
  const r = begin('subagent')
  const marker = 'F9Follow'
  const parent = await freshSession(r)
  r.start = await mark()
  r.actions.push({ action: 'send-spawn', atMs: null })
  await send('F9Spawn: start one helper, then report back.')
  await waitFor(
    () => calls.some(c => c.kind === 'turn' && c.marker === 'F9Kid' && c.completed),
    45000,
    'the helper turn'
  )
  await until(
    `() => document.body.innerText.includes(${J(answers.F9Spawn)})`,
    30000,
    'the parent answer'
  ).catch(error => (r.error ??= error.message))
  await settleIdle()
  r.delegation = {
    offered: !!service.tools?.includes('subagent'),
    toolCalls: calls.filter(c => c.toolCall === 'subagent').length,
    helperTurns: turnsFor('F9Kid', r.start.calls).length
  }
  await snap('subagent-spawned')
  const child = await openChild(r, parent)
  r.child = refOf(child)
  await product(`() => { window.__f9Root = ${J(child)}; return true }`)
  await until(EDITOR, 15000, 'the helper composer')
  await sleep(600)
  await snap('subagent-child')
  const { start, origin } = await heldStart(r, {
    marker,
    text: 'F9Follow: a follow-up for the helper.',
    hold: HOLD_EDIT,
    paths: ['session/prompt', 'subagents/prompt']
  })
  await checkDock(r, origin)
  await state(r, 'checked', origin, [marker])
  await snap('subagent-checked')
  const before = await mark()
  r.actions.push({ action: 'send-same', atMs: await at(origin) })
  await until(SEND, 10000, 'Send in the helper session')
  await click(SEND)
  await until(dockIs(['review']), 6000, 'the review for a helper resend')
  await sleep(900)
  r.refused = { hostPrompts: await promptsSince(before), modelRequests: calls.length - before.calls }
  await state(r, 'review', origin, [marker])
  await snap('subagent-review')
  await clickDock(r, 'cancel', origin)
  await sleep(400)
  await state(r, 'cancelled', origin, [marker])
  await holdResult(r, origin)
  const rows = await heldEnd(r, { start, origin, wait: [answers[marker]], marks: [marker] })
  r.liftAfterDeliveryMs = liftAfter(rows, r.hold.deliveredAtMs)
  await product(() => {
    window.__f9Root = undefined
    return true
  })
  return r
}

// Geometry of the current dock state at each width, with a frame each.
const fits = m =>
  !!m.dock &&
  m.pageOverflowX <= 0 &&
  m.dockOverflowX <= 0 &&
  !m.statusClipped &&
  m.dock[0] >= -0.5 &&
  m.dock[2] <= m.viewport[0] + 0.5 &&
  m.buttons.every(b => b.inDock && b.inViewport && !b.clipped)
async function layoutAt(r, name) {
  const size = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  const rows = []
  for (const width of WIDTHS) {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
      [width, size[1]]
    )
    await sleep(800)
    const m = await product(layoutProbe)
    const actual = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
    rows.push({ width, window: actual, fits: fits(m), ...m })
    await snap('layout-' + name + '-w' + width)
  }
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), size)
  await sleep(600)
  r.layout[name] = rows
}

async function layout() {
  const r = begin('layout', { layout: {} })
  const marker = 'F9Layout'
  const text = 'F9Layout: a prompt that never reaches the Host.'
  await freshSession(r)
  r.window = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  const { start, origin } = await heldStart(r, { marker, text, mode: 'never' })
  await layoutAt(r, 'held')
  await clickDock(r, 'another', origin)
  await until(dockIs(['review']), 5000, 'the explicit review')
  await sleep(300)
  await state(r, 'confirming', origin, [marker])
  await layoutAt(r, 'confirming')
  await clickDock(r, 'cancel', origin)
  await until(dockIs(['uncertain']), 5000, 'the hold again')
  await checkDock(r, origin)
  await state(r, 'checked', origin, [marker])
  await layoutAt(r, 'checked')
  r.actions.push({ action: 'rewrite', atMs: await at(origin) })
  await editTo('F9Layout: changed while the first prompt is unconfirmed.', r)
  const before = await mark()
  r.actions.push({ action: 'send-rewrite', atMs: await at(origin) })
  await click(SEND)
  await until(dockIs(['review']), 6000, 'the refusal review')
  await sleep(900)
  r.refused = { hostPrompts: await promptsSince(before), modelRequests: calls.length - before.calls }
  await state(r, 'review', origin, [marker])
  await layoutAt(r, 'review')
  await clickDock(r, 'cancel', origin)
  await sleep(400)
  // Restore the exact text: the unconfirmed prompt goes out once, under its ID.
  r.actions.push({ action: 'restore-and-send', atMs: await at(origin) })
  await editTo(text, r)
  await until(SEND, 10000, 'Send for the restored text')
  await click(SEND)
  await holdResult(r, origin)
  const rows = await heldEnd(r, { start, origin, wait: [answers[marker]], marks: [marker] })
  r.earlyLateNoticeMs = earlyNotice(rows, r.hold)
  return r
}

async function tidy() {
  const cleanup = []
  await settleIdle(20000)
  let s = await product(composerProbe)
  if (
    s.overlay &&
    s.actions.includes('check') &&
    ['uncertain', 'interrupted', 'offline'].includes(s.statusKey)
  ) {
    await click(CHECK)
    cleanup.push('check')
    await settleIdle(15000)
    s = await product(composerProbe)
  }
  if (s.text.trim()) {
    await clearComposer()
    cleanup.push('clear')
  }
  return cleanup
}

// ------------------------------------------------------------ invariants
function invariants(result) {
  const rows = []
  const add = (scenario, name, ok, detail) =>
    rows.push({ scenario, name, ok: !!ok, detail: J(detail ?? null) })
  const one = (scenario, x) => {
    add(scenario, 'one billed model turn', x.billedModelRequests === 1, x.modelRequests)
    add(scenario, 'one copy in history', x.historyCopies === 1, x.historyCopies)
  }
  const s = result.scenarios
  if (s.warm) {
    one('warm', s.warm)
    add('warm', 'answer reached', s.warm.answerMs > 0, s.warm.answerMs)
  }
  for (const name of ['late', 'wait', 'drop']) {
    const x = s[name]
    if (!x) continue
    if (x.failure) {
      add(name, 'scenario completed', false, x.failure)
      continue
    }
    one(name, x)
    add(name, 'answer reached', x.settled.answers > 0, x.settled.answers)
    add(name, 'Send held while delivery is unconfirmed', x.window.sendEnabledMs < 200, x.window)
    add(name, 'draft kept until delivery is resolved', x.window.draftMissingMs < 200, x.window.draftMissingMs)
    add(
      name,
      'recovery offered within ' + OFFER_BOUND / 1000 + ' s',
      Math.min(x.window.firstOfferMs ?? Infinity, x.window.answerVisibleMs ?? Infinity) <= OFFER_BOUND,
      { firstOfferMs: x.window.firstOfferMs, answerVisibleMs: x.window.answerVisibleMs }
    )
    add(
      name,
      'recovered within ' + RECOVERY_BOUND / 1000 + ' s with at most 2 actions',
      (x.window.answerVisibleMs ?? Infinity) <= RECOVERY_BOUND && x.userActions <= 2,
      { answerVisibleMs: x.window.answerVisibleMs, userActions: x.userActions }
    )
    add(name, 'no raw JSON or gateway code', !x.window.rawSeen, {
      baseline: x.rawBaseline,
      atCap: x.atCap.rawCount,
      settled: x.settled.rawCount,
      sample: x.settled.rawCount > x.rawBaseline ? x.settled.rawSample : null
    })
    if (name === 'wait') add(name, 'admitted text not offered again', !x.admittedDraftOffered, x.offer)
    if (name === 'drop') {
      add(name, 'other session clean', x.away && x.away.session !== x.session && !x.away.leakedDraft, x.away)
      add(
        name,
        'gate kept after returning',
        x.returned && (x.returned.answers > 0 || (!x.returned.sendEnabled && x.returned.textVisible > 0)),
        x.returned
      )
    }
  }
  if (s.rate) {
    const x = s.rate
    if (x.failure) add('rate', 'scenario completed', false, x.failure)
    else {
      add('rate', 'one billed model turn', x.billedModelRequests === 1, x.modelRequests)
      add('rate', 'bounded automatic retries (at most 3)', x.modelRequests.length <= 4, x.modelRequests)
      add('rate', 'one copy in history', x.historyCopies === 1, x.historyCopies)
      add('rate', 'answer reached with at most one action', x.done.answers > 0 && x.actions.length <= 1, {
        answers: x.done.answers,
        actions: x.actions.map(a => a.action)
      })
      add('rate', 'no raw JSON or gateway code', !x.rawSeen, {
        baseline: x.rawBaseline,
        first: x.atFirst.rawCount,
        sample: x.rawSeen ? (x.atFirst.rawSample ?? x.done.rawSample) : null
      })
    }
  }
  if (s.mid) {
    const x = s.mid
    if (x.failure) add('mid', 'scenario completed', false, x.failure)
    else {
      add('mid', 'no silent retry after streaming', x.modelRequests.length === 1, x.modelRequests)
      add(
        'mid',
        'failure visible and actionable',
        !!x.failureShown && x.failureShown.editable,
        x.failureShown
      )
      add('mid', 'no raw JSON or gateway code', !x.rawSeen, {
        baseline: x.rawBaseline,
        shown: x.failureShown?.rawCount,
        sample: x.rawSeen ? x.failureShown?.rawSample : null
      })
    }
  }
  if (s.cancel) {
    const x = s.cancel
    if (x.failure) add('cancel', 'scenario completed', false, x.failure)
    else {
      add(
        'cancel',
        'Stop closed the model request within 5 s',
        x.modelClosedAfterStopMs !== null && x.modelClosedAfterStopMs <= 5000,
        x.modelClosedAfterStopMs
      )
      add('cancel', 'no silent retry after Stop', x.modelRequests.length === 1, x.modelRequests)
      add('cancel', 'composer usable after Stop', x.usable, x.after)
      add('cancel', 'no raw JSON or gateway code', !x.rawSeen, {
        baseline: x.rawBaseline,
        after: x.after.rawCount,
        sample: x.rawSeen ? x.after.rawSample : null
      })
    }
  }
  editInvariants(result, add)
  if (s.end) {
    add('end', 'answer reached', s.end.answerMs > 0, s.end.answerMs)
    for (const [marker, copies] of Object.entries(s.end.history ?? {}))
      if (mainMarkers.includes(marker) && (copies > 0 || result.ran.includes(marker)))
        add('history', marker + ' appears once', copies === 1, copies)
  }
  const net = result.network
  if (net)
    add(
      'network',
      'loopback only (nothing refused or blocked)',
      net.hostGuardInstalled &&
        !net.rendererBlocked.length &&
        !net.mainRefused.length &&
        !net.hostRefused.length &&
        !net.fixtureUnexpected.length,
      net
    )
  return rows
}

function editInvariants(result, add) {
  const s = result.scenarios
  const has = (row, kinds) => !!row && kinds.every(k => row.buttons.includes(k))
  // At most one billed turn and history copy per prompt, plus one for each
  // explicit "separate message" consent the user gave in that scenario.
  const bounded = (name, x, marker, base = 1) => {
    const c = x.counts?.[marker]
    if (!c) return add(name, marker + ' counted', false, null)
    const limit = base + (x.consents ?? 0)
    add(
      name,
      marker + ' billed at most ' + limit,
      c.billedModelRequests >= 1 && c.billedModelRequests <= limit,
      c.modelRequests
    )
    add(
      name,
      marker + ' in history at most ' + limit,
      c.historyCopies >= 1 && c.historyCopies <= limit,
      c.historyCopies
    )
  }
  const exactlyOne = (name, x, marker) => {
    const c = x.counts?.[marker]
    add(name, marker + ' one billed model turn', c?.billedModelRequests === 1, c?.modelRequests ?? null)
    add(name, marker + ' one copy in history', c?.historyCopies === 1, c?.historyCopies ?? null)
  }
  const nothingLeft = (name, x) => {
    const last = stepOf(x, 'settled')
    add(name, 'nothing left in the ledger', !last?.ledger || last.ledger.open === 0, last?.ledger ?? null)
  }
  const refused = (name, x, step = 'review') => {
    const row = stepOf(x, step)
    add(
      name,
      'refused before the Host with a review',
      row?.dock === 'review' && has(row, ['send-new', 'cancel']) && x.refused?.hostPrompts === 0,
      { dock: row?.dock, buttons: row?.buttons, refused: x.refused }
    )
  }
  for (const name of edits) {
    const x = s[name]
    if (!x) continue
    if (x.failure) {
      add(name, 'scenario completed', false, x.failure)
      continue
    }
    const cap = stepOf(x, 'cap')
    if (name !== 'layout' || cap)
      add(
        name,
        'held at the bound',
        cap?.dock === 'uncertain' && !cap.sendEnabled && cap.draft.length > 0,
        cap
      )
    if (['resend', 'retype', 'layout'].includes(name))
      add(name, "no late-delivery notice for the user's own unchanged resend", x.earlyLateNoticeMs === 0, {
        earlyLateNoticeMs: x.earlyLateNoticeMs,
        deliveredAtMs: x.hold?.deliveredAtMs ?? null
      })
    if (name === 'resend') {
      add(
        name,
        'unchanged resend offered at the bound',
        has(cap, ['check', 'resend', 'another']),
        cap?.buttons
      )
      exactlyOne(name, x, 'F9Resend')
      nothingLeft(name, x)
    }
    if (name === 'retype') {
      add(
        name,
        'idle check promises an unchanged resend',
        stepOf(x, 'checked')?.dock === 'idle-safe',
        stepOf(x, 'checked')
      )
      add(name, 'same text sent again without a review', !x.reviewSeen, x.reviewSeen)
      exactlyOne(name, x, 'F9Retype')
      nothingLeft(name, x)
    }
    if (name === 'edit') {
      refused(name, x)
      add(
        name,
        'rewrite kept while refused',
        stepOf(x, 'review')?.draft.includes('F9Rewrite'),
        stepOf(x, 'review')
      )
      const cancelled = stepOf(x, 'cancelled')
      add(
        name,
        'cancel sends nothing and keeps the rewrite',
        cancelled?.dock !== 'review' &&
          cancelled?.draft.includes('F9Rewrite') &&
          x.counts?.F9Rewrite?.billedModelRequests <= 1,
        cancelled
      )
      const late = stepOf(x, 'late')
      add(
        name,
        'late delivery keeps the edited draft',
        late?.dock === 'late' && late.draft.includes('F9Rewrite'),
        late
      )
      exactlyOne(name, x, 'F9Edit')
      exactlyOne(name, x, 'F9Rewrite')
    }
    if (name === 'attach') {
      refused(name, x)
      add(
        name,
        'swapped attachment shown before sending',
        J(stepOf(x, 'swapped')?.chips) === J([FILES.B[0]]),
        stepOf(x, 'swapped')?.chips
      )
      add(
        name,
        'second reply only after explicit consent',
        x.consents === 1,
        x.actions.map(a => a.action)
      )
      bounded(name, x, 'F9Attach')
      const files = x.counts?.F9Attach?.files ?? []
      add(
        name,
        'each reply carries its own attachment',
        files.length === 2 && J(files.map(f => J(f)).toSorted()) === J([J(['A']), J(['B'])]),
        files
      )
    }
    if (name === 'clear') {
      add(
        name,
        'notice lifts by itself after the late delivery',
        x.liftAfterDeliveryMs !== null &&
          x.liftAfterDeliveryMs <= LIFT_BOUND &&
          x.actions.filter(a => a.action !== 'new-session').length === 0,
        { liftAfterDeliveryMs: x.liftAfterDeliveryMs, actions: x.actions }
      )
      const lifted = stepOf(x, 'lifted')
      add(
        name,
        'unchanged draft and attachment cleared',
        lifted?.dock === 'delivered' && lifted.draftEmpty && lifted.chips.length === 0,
        lifted
      )
      add(
        name,
        'Send never offered with the delivered draft',
        x.draftOfferedAfterDeliveryMs === 0,
        x.draftOfferedAfterDeliveryMs
      )
      exactlyOne(name, x, 'F9Clear')
      nothingLeft(name, x)
    }
    if (name === 'another') {
      const asking = stepOf(x, 'confirming')
      add(
        name,
        'separate message asks first',
        asking?.dock === 'review' && has(asking, ['unlock', 'cancel']) && !asking.sendEnabled,
        asking
      )
      const back = stepOf(x, 'cancelled')
      add(
        name,
        'cancel returns to the hold',
        back?.dock === 'uncertain' && has(back, ['check', 'another']) && back.draft.includes('F9Another'),
        back
      )
      add(
        name,
        'nothing sent while asking',
        x.whileAsking?.hostPrompts === 0 && x.whileAsking?.modelRequests === 0,
        x.whileAsking
      )
      add(
        name,
        'unlock hands the composer back',
        stepOf(x, 'unlocked')?.sendEnabled === true,
        stepOf(x, 'unlocked')
      )
      exactlyOne(name, x, 'F9Another')
      exactlyOne(name, x, 'F9Separate')
    }
    if (name === 'away') {
      const other = stepOf(x, 'away')
      add(
        name,
        'other session clean',
        !!other && other.session !== x.session && !other.dock && other.draft.length === 0,
        other
      )
      const back = stepOf(x, 'returned')
      add(
        name,
        'hold survives the switch',
        back?.dock === 'uncertain' &&
          back.ledger?.open >= 1 &&
          back.draft.includes('F9Away') &&
          !back.sendEnabled,
        back
      )
      refused(name, x)
      exactlyOne(name, x, 'F9Away')
    }
    if (name === 'blank') {
      const back = stepOf(x, 'returned')
      add(
        name,
        'unconfirmed first prompt reachable after leaving',
        !!x.listed?.afterLeaving || !!x.newSessionReturns,
        { listed: x.listed, newSessionReturns: x.newSessionReturns }
      )
      add(
        name,
        'late reply settles the session the user left',
        !!x.listed?.afterDelivery && back?.dock === 'delivered' && back.draftEmpty,
        back
      )
      exactlyOne(name, x, 'F9Blank')
      nothingLeft(name, x)
    }
    if (name === 'revisit') {
      const back = stepOf(x, 'returned')
      add(
        name,
        'no unconfirmed hold after returning to a settled session',
        !!back && back.dock !== 'uncertain' && back.editable && back.ledger?.open === 0,
        back
      )
      add(
        name,
        'next message without an extra step',
        !x.actions.some(a => a.action === 'check'),
        x.actions.map(a => a.action)
      )
      exactlyOne(name, x, 'F9Revisit')
      exactlyOne(name, x, 'F9Next')
    }
    if (name === 'inbox') {
      add(name, 'Inbox admission lifts the hold before the queued turn', x.liftedBeforeQueuedTurn, {
        liftAfterDeliveryMs: x.liftAfterDeliveryMs,
        queuedRows: x.queuedRows
      })
      exactlyOne(name, x, 'F9Queued')
      exactlyOne(name, x, 'F9Busy')
      nothingLeft(name, x)
    }
    if (name === 'subagent') {
      add(name, 'helper session reached', !!x.child && x.delegation?.helperTurns >= 1, {
        delegation: x.delegation,
        openedBy: x.openedBy
      })
      add(
        name,
        'no unchanged resend for a subagent',
        has(cap, ['check', 'another']) && !cap.buttons.includes('resend'),
        cap?.buttons
      )
      add(
        name,
        'idle check does not promise dedupe',
        stepOf(x, 'checked')?.dock === 'idle',
        stepOf(x, 'checked')
      )
      refused(name, x)
      exactlyOne(name, x, 'F9Follow')
    }
    if (name === 'layout') {
      for (const [phase, widths] of Object.entries(x.layout ?? {}))
        add(
          name,
          'dock fits at every width: ' + phase,
          widths.every(w => w.fits),
          widths.map(w => ({
            width: w.width,
            viewport: w.viewport,
            fits: w.fits,
            dock: w.dock,
            statusLines: w.statusLines
          }))
        )
      refused(name, x)
      exactlyOne(name, x, 'F9Layout')
    }
  }
  // Copy: every observed notice and button in the run language.
  const english = result.language === 'en'
  const dictionary = result.dictionary ?? {}
  const want = zh => (english ? dictionary[zh] : zh)
  const seen = new Map()
  for (const o of observations) {
    if (o.key && COPY[o.key]) seen.set('notice ' + o.key, [o.text, want(COPY[o.key])])
    for (const b of o.buttons) {
      if (LABELS[b.kind]) seen.set('button ' + b.kind, [b.label, want(LABELS[b.kind])])
      if (TITLES[b.kind]) seen.set('title ' + b.kind, [b.title, want(TITLES[b.kind])])
    }
  }
  if (selected.some(n => edits.includes(n))) {
    for (const [name, [actual, expected]] of seen)
      add('copy', name + ' in ' + result.language, !!expected && actual === expected, { actual, expected })
    const cjk = /[　-〿㐀-鿿＀-￯]/
    if (english)
      add(
        'copy',
        'no Chinese in the English dock',
        [...seen.values()].every(([actual]) => !cjk.test(actual ?? '')),
        null
      )
    // A choice that may add a second reply and charge must not look like
    // Cancel (DESIGN.md: one primary action for cost, danger colour for
    // important prompts, never colour alone).
    const pairs = observations.filter(
      o => o.buttons.some(b => CONSENT.includes(b.kind)) && o.buttons.some(b => b.kind === 'cancel')
    )
    for (const o of pairs.filter(
      (o, i) =>
        pairs.findIndex(
          p => p.key === o.key && J(p.buttons.map(b => b.kind)) === J(o.buttons.map(b => b.kind))
        ) === i
    )) {
      const risky = o.buttons.find(b => CONSENT.includes(b.kind))
      const cancel = o.buttons.find(b => b.kind === 'cancel')
      add(
        'style',
        risky.kind + ' looks different from cancel (' + o.scenario + '/' + o.step + ')',
        risky.style !== cancel.style || risky.tone !== cancel.tone,
        { [risky.kind]: [risky.style, risky.tone], cancel: [cancel.style, cancel.tone] }
      )
    }
    const small = observations.flatMap(o =>
      o.buttons
        .filter(b => b.height < 29.5)
        .map(b => o.scenario + '/' + o.step + '/' + b.kind + ':' + b.height)
    )
    add('style', 'dock buttons at least 30 px high', small.length === 0, small.slice(0, 8))
  }
}

// ------------------------------------------------------------ scrubbing
const literal = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function scrubber(paths, secrets, literals = []) {
  const rules = [...literals]
  for (const [path, label] of paths) {
    if (!path || path.length < 4) continue
    for (const form of new Set([
      path,
      path.replaceAll('\\', '/'),
      path.replaceAll('/', '\\'),
      path.replaceAll('\\', '\\\\'),
      path.replaceAll('/', '\\\\')
    ]))
      rules.push([form, label])
  }
  for (const secret of secrets) if (secret && secret.length >= 8) rules.push([secret, '<secret>'])
  rules.sort((a, b) => b[0].length - a[0].length)
  const compiled = rules.map(([form, label]) => [new RegExp(literal(form), 'gi'), label])
  const text = s => compiled.reduce((t, [re, label]) => t.replace(re, () => label), s)
  const deep = v =>
    typeof v === 'string'
      ? text(v)
      : Array.isArray(v)
        ? v.map(deep)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), deep(x)]))
          : v
  const check = json => {
    for (const [re, label] of compiled) {
      re.lastIndex = 0
      if (re.test(json)) throw Error('The receipt still contains a value for ' + label)
    }
  }
  return { deep, check }
}

// ------------------------------------------------------------ run
const result = {
  probe: 'admission-electron',
  schema: 2,
  started: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  language: english ? 'en' : 'zh',
  suite: suite ?? 'legacy',
  selected,
  ran: [],
  scenarios: {}
}
const identity = await buildIdentity()
const before = await trackedHashes()
result.dictionary = Object.fromEntries(
  Object.entries(JSON.parse(await readFile(join(root, 'src/en.json'), 'utf8'))).filter(([zh]) =>
    [...Object.values(COPY), ...Object.values(LABELS), ...Object.values(TITLES)].includes(zh)
  )
)
let harnessFailure = null
function shutdown() {
  if (app) return closeElectron(app)
}
let active = true
const deadline = setTimeout(() => {
  if (!active) return
  harnessFailure = 'Harness deadline reached'
  void shutdown()?.catch(() => {})
}, DEADLINE_MS)
try {
  app = await playwright._electron.launch({
    executablePath,
    env: (() => {
      const env = {
        ...proof.env,
        AG_F9_FIXTURE: site,
        HOME: home,
        USERPROFILE: home,
        TEMP: home,
        TMP: home,
        APPDATA: home,
        LOCALAPPDATA: home
      }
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
      return env
    })(),
    args: [
      '--user-data-dir=' + data,
      '--disable-background-networking',
      // A visible foreground window is not throttled; keep page clocks honest.
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=CalculateNativeWinOcclusion',
      bootstrap
    ],
    timeout: 30000
  })
  watchElectron(app, proof)
  if (harnessFailure) throw Error(harnessFailure)
  tab = await app.firstWindow()
  tab.setDefaultTimeout(25000)
  const shellErrors = []
  tab.on('pageerror', error => shellErrors.push(error.name))
  await tab.waitForSelector('.caption')
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.setSkipTaskbar(true)
    win.webContents.setBackgroundThrottling(false)
    win.showInactive()
  })
  const shellButton = name => tab.getByRole('button', { name, exact: true }).first()
  await shellButton(english ? 'Sign in with AG' : '用 AG 账户登录').click()
  const choose = shellButton(english ? 'Choose local folder' : '选择本地文件夹')
  await choose.waitFor({ timeout: 25000 })
  await choose.click()
  let ready = null
  await waitFor(
    async () => {
      ready = await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const view = win?.contentView.children[0]
        if (!view) return { views: 0 }
        const wc = view.webContents
        if (wc.isLoadingMainFrame() || !wc.getURL() || wc.getURL() === 'about:blank') return { views: 0 }
        const page = await wc.executeJavaScript(`({
          model: document.body?.innerText.includes('claude-contract') ?? false,
          workspace: document.body?.innerText.includes('Documents E') ?? false,
          bridge: typeof window.__AG_PRODUCT__ !== 'undefined',
          desktop: window.dshDesktop?.protocolVersion === 1,
          isolated: typeof window.ag === 'undefined' && typeof require === 'undefined' && !document.cookie.includes('dsh-desktop-session'),
          agComposer: !!document.querySelector('.ag-composer'),
          editor: !!document.querySelector('[contenteditable="true"][role="textbox"]')
        })`)
        return { views: win.contentView.children.length, shown: view.getVisible(), ...page }
      })
      return ready.shown && ready.editor && ready.workspace && ready.model && ready.agComposer
    },
    90000,
    'the native workspace with the AG composer'
  ).catch(error => {
    throw Error(error.message + ' ' + J(ready))
  })
  result.bridge = {
    productBridge: ready.bridge,
    desktopBridge: ready.desktop,
    isolatedPage: ready.isolated,
    agComposer: ready.agComposer,
    views: ready.views,
    electronVersion: await app.evaluate(({ app }) => app.getVersion()),
    packaged: await app.evaluate(({ app }) => app.isPackaged)
  }
  assert.ok(ready.bridge && ready.agComposer, 'The AG product bridge and overlay must be mounted')
  await sleep(700)
  result.scenarios.warm = await warm()
  const plan = {
    late: () => held('late', 'F9Late', 'late', 'act'),
    wait: () => held('wait', 'F9Wait', 'late', 'wait'),
    drop: () => held('drop', 'F9Drop', 'never', 'switch'),
    rate,
    mid,
    cancel,
    resend: resendUnchanged,
    retype,
    edit,
    attach,
    clear,
    another,
    away,
    blank,
    revisit,
    inbox,
    subagent,
    layout
  }
  const markerOf = {
    late: 'F9Late',
    wait: 'F9Wait',
    drop: 'F9Drop',
    rate: 'F9Rate',
    mid: 'F9Mid',
    cancel: 'F9Cancel',
    resend: 'F9Resend',
    retype: 'F9Retype',
    edit: 'F9Edit',
    attach: 'F9Attach',
    clear: 'F9Clear',
    another: 'F9Another',
    away: 'F9Away',
    blank: 'F9Blank',
    revisit: 'F9Revisit',
    inbox: 'F9Queued',
    subagent: 'F9Follow',
    layout: 'F9Layout'
  }
  async function runScenario(name) {
    console.log('Scenario', name, 'starting')
    result.ran.push(markerOf[name])
    try {
      result.scenarios[name] = await plan[name]()
    } catch (error) {
      result.scenarios[name] = {
        failure: String(error?.message ?? error).slice(0, 400),
        ...(current?.name === name ? { partial: { ...current } } : {})
      }
      await product(() => window.__f9Rows && clearInterval(window.__f9Timer)).catch(() => {})
      await snap(name + '-failure').catch(() => {})
    }
    await product(() => {
      window.__f9Root = undefined
      return true
    }).catch(() => {})
    result.scenarios[name].cleanup = await tidy().catch(error => ['failed: ' + error.message.slice(0, 120)])
    console.log('Scenario', name, result.scenarios[name].failure ? 'FAILED' : 'finished')
  }
  // The final prompt goes to the first conversation, so its history covers
  // the control scenarios. It runs before the edit suite opens its own
  // sessions, so the first conversation is still the open one.
  async function end() {
    const start = calls.length
    const t0 = Date.now()
    await send('F9End: final history check.')
    await until(`() => document.body.innerText.includes(${J(answers.F9End)})`, 30000, 'the final answer')
    await settleIdle()
    await snap('end')
    const last = calls
      .slice(start)
      .filter(c => c.kind === 'turn')
      .at(-1)
    result.scenarios.end = { answerMs: Date.now() - t0, history: last?.history ?? null }
  }
  for (const name of legacy.filter(n => selected.includes(n))) await runScenario(name)
  await end()
  for (const name of edits.filter(n => selected.includes(n))) await runScenario(name)
  result.ran.push('F9Warm', 'F9End')
  const state = await f9()
  result.network = {
    rendererBlocked: state.blocked,
    mainRefused: state.remote,
    hostGuardInstalled: state.hostGuard,
    hostRefused: (await readFile(hostLog, 'utf8').catch(() => '')).split('\n').filter(Boolean),
    dialogs: state.dialogs,
    externalLinks: state.links,
    fixtureUnexpected: unexpected,
    tokenExchanges: service.tokens
  }
  result.hostApi = state.requests.map(r => ({
    at: r.at,
    method: r.method,
    path: r.path,
    status: r.status || r.error
  }))
  result.shellPageErrors = shellErrors
} catch (error) {
  harnessFailure ??= String(error?.message ?? error).slice(0, 600)
  console.log('Harness failure', harnessFailure)
  if (app && harnessFailure !== 'Harness deadline reached') await snap('harness-failure').catch(() => {})
} finally {
  active = false
  clearTimeout(deadline)
  try {
    const count = proof.confirm(await shutdown())
    result.shutdown = { verified: true, count, pending: [] }
  } catch {
    harnessFailure ??= 'Unconfirmed lab shutdown'
    result.shutdown ??= { verified: false }
  }
  try {
    await closeFixture(server)
    if (process.exitCode || harnessFailure === 'Harness deadline reached') throw Error('Lab failure')
  } catch {
    harnessFailure ??= 'Unconfirmed lab cleanup'
    result.shutdown.verified = false
  }
}
const after = await trackedHashes()
result.build = {
  entry: 'resources/app.asar main/index.mjs (production entry, run from disk by the QA launcher)',
  preload: 'resources/app.asar main/harness.cjs',
  overlay: 'resources/runtime/ag-ui/client.js',
  ...identity,
  hashes: before,
  unchangedDuringRun: J(before) === J(after)
}
result.harness = {
  window: 'one hidden BrowserWindow: opacity 0, not focusable, ignores the mouse, not in the taskbar',
  input: 'insertText and sendInputEvent into the isolated web contents; no OS keyboard or mouse',
  profile:
    result.shutdown.verified && !harnessFailure
      ? 'disposable synthetic profile'
      : 'synthetic profile retained',
  network:
    'Electron sessions cancel non-loopback requests; main-process fetch routes only AG endpoints to the fixture; the Host refuses non-loopback sockets',
  paid: false,
  failure: harnessFailure
}
result.injected = [
  'AG service: loopback fixture for sign-in, model list, usage and /v1/chat/completions (synthetic grant)',
  'model: scripted SSE replies per prompt marker; F9Rate answers HTTP 429 once with a JSON body, F9Mid breaks the connection after partial text, F9Cancel stalls after partial text',
  'late and wait: a one-shot page wrapper on window.fetch holds session/prompt for ' +
    HOLD +
    ' ms, then sends it to the Host even after a client abort',
  'drop: the same wrapper discards the request once the client has aborted (released only if the client never gives up within ' +
    (HOLD + 10000) +
    ' ms)',
  'user policy: check the session when the overlay offers it; send once more when Send is offered with the draft; retype only when the draft is gone and the composer is free; never resend after the answer is visible',
  ...(selected.some(n => edits.includes(n))
    ? [
        'edit suite: the same one-shot hold; ' +
          HOLD_EDIT +
          ' ms for edit, attach, another, away and subagent, ' +
          HOLD +
          ' ms otherwise; layout uses the drop mode',
        'edit suite: each scenario opens a fresh session with the native New session button',
        'attachments: synthetic text files built in the page from fixed strings and passed to the composer intake by a synthetic paste event outside the editor',
        'inbox: F9Busy streams partial text and stays open for ' +
          BUSY_MS +
          ' ms; the held prompt is sent with the native Queue button',
        'subagent: the model answers F9Spawn with one call of the native subagent tool (name f9-kid); the helper and the parent then get plain text; the helper is opened with its native Open in sidebar action and the hold also matches subagents/prompt',
        'layout: the hidden window is resized with BrowserWindow.setSize to each --widths value and restored'
      ]
    : [])
]
result.model = {
  routes: calls.length,
  toolsOffered: service.tools,
  timeline: calls.map(c => ({
    seq: c.seq,
    atMs: c.atMs,
    kind: c.kind,
    marker: c.marker,
    status: c.status,
    completed: c.completed,
    files: c.files,
    filesInRequest: c.filesInRequest,
    toolCall: c.toolCall,
    brokenAtMs: c.brokenAtMs,
    closedAtMs: c.closedAtMs
  }))
}
// Distinct dock observations: notice, buttons and their computed styles.
result.dock = [
  ...new Map(
    observations.map(o => [
      o.key + J(o.buttons.map(b => [b.kind, b.label, b.style, b.tone])),
      { key: o.key, text: o.text, at: o.scenario + '/' + o.step, buttons: o.buttons }
    ])
  ).values()
]
result.screenshots = shots
result.invariants = harnessFailure ? [] : invariants(result)
result.findings = result.invariants.filter(r => !r.ok).map(r => r.scenario + ': ' + r.name + ' ' + r.detail)
const invalid =
  !!harnessFailure ||
  !!process.exitCode ||
  !result.build.unchangedDuringRun ||
  !result.bridge?.productBridge ||
  Object.values(result.scenarios).some(x => x?.failure)
result.exit = invalid ? 1 : result.findings.length ? 2 : 0
const scrub = scrubber(
  [
    [home, '<scratch>'],
    [runtime, '<release>/resources/runtime'],
    [resources, '<release>/resources'],
    [join(root, '..'), '<repo>'],
    [root, '<desktop>'],
    [temp, '<tmp>'],
    [homedir(), '<home>'],
    [process.env.USERPROFILE, '<home>'],
    [process.env.LOCALAPPDATA, '<localappdata>'],
    [process.env.APPDATA, '<appdata>']
  ],
  [
    fixture.access_token,
    fixture.refresh_token,
    ...fixture.access_token.split('.'),
    ...fixture.refresh_token.split('.')
  ],
  [...refs].map(([id, ref]) => [id, '<session ' + ref + '>'])
)
const receipt = J(scrub.deep(result), null, 2) + '\n'
scrub.check(receipt)
assert.equal(dirname(home), temp)
assert.ok(basename(home).startsWith('ag-f9-') && (await realpath(home)) === home)
if (result.shutdown.verified && !invalid && !process.exitCode)
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
await writeFile(join(out, 'admission-electron.json'), receipt)
if (publish) {
  await mkdir(publish, { recursive: true })
  await writeFile(join(publish, 'admission-electron.json'), receipt)
  for (const file of Object.keys(shots)) await copyFile(join(out, file), join(publish, file))
}
for (const row of result.invariants)
  console.log(row.ok ? 'ok  ' : 'FAIL', row.scenario + ':', row.name, row.detail)
console.log('Receipt admission-electron.json, exit', result.exit)
if (result.exit) process.exitCode = result.exit
