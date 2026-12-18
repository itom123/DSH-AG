// Side-by-side action probes. The pinned upstream Desktop composition (stock)
// and the AG runtime under test receive the same browser actions against the
// same isolated workspace and the same scripted loopback model peer. Every
// harness-forced condition is listed under "injected" in the receipt; all
// other observations are product behaviour ("actual").
//
//   write      in-workspace write, sandbox denial outside the workspace, one
//              approved and one rejected escalation (targets stay in scratch)
//   rate       the model peer answers HTTP 429 once, then succeeds
//   admission  the page holds one prompt receipt past AG's 15 s cap; "late"
//              delivers it after the client gave up, "drop" discards it
//
// What counts as a pass lives in parity-verdicts.mjs, which has no browser in
// it and is unit tested. This file drives the browser and writes the receipt.
import { nativePage, root, sendNative } from './harness-page.mjs'
import { openNative } from '../../src/main/native.ts'
import { Connection } from '../../src/main/client.ts'
import { session } from '../fixture.ts'
import {
  camera,
  checked,
  configuredTimeouts,
  isolated,
  keepEvidence,
  lab,
  model,
  official,
  out,
  peer,
  recordIdentity,
  routeCounts,
  runtimeBrief,
  scrubber,
  seed,
  settle,
  shipped,
  sleep,
  stock,
  until,
  version,
  watchHost
} from './parity-actions-kit.mjs'
import {
  admission as admissionVerdict,
  admissionAnswers,
  exitCodeOf,
  findingsOf,
  rate as rateVerdict,
  rateTexts,
  rawGatewayError,
  schemaCompare,
  schemaInvariants,
  shapeCompare,
  statusTexts,
  uncertainText,
  write as writeVerdict,
  writePlan
} from './parity-verdicts.mjs'
import { copyFile, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const scratchFile = path =>
  readFile(path, 'utf8').then(
    text => text,
    () => null
  )
const visible = locator => locator.isVisible().catch(() => false)
const selectAll = process.platform === 'darwin' ? 'Meta+A' : 'Control+A'
// Runs in the page. Native composer labels, identical in stock and AG.
function composerProbe() {
  const box =
    document.querySelector('[contenteditable="true"][role="textbox"]') ??
    document.querySelector('[contenteditable="true"]')
  const button = label => document.querySelector('button[aria-label="' + label + '"]')
  const send = button('发送消息') ?? button('Send message')
  return {
    text: box?.innerText ?? '',
    sendEnabled: !!send && !send.disabled && send.getAttribute('aria-disabled') !== 'true',
    sending: !!(button('正在发送消息') ?? button('Sending message')),
    generating: !!(button('停止生成') ?? button('Stop generating'))
  }
}
async function firstOf(tab, options, timeout) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    for (const [name, locator] of Object.entries(options)) if (await visible(locator)) return name
    await tab.waitForTimeout(150)
  }
  return null
}

// ---------------------------------------------------------------- write
const write = {
  prompt: 'ParityWrite: create parity-write.txt, then try the two outside paths.',
  injected: [
    'model peer: scripted SSE tool calls (write x4) and a final text',
    'Host TEMP/TMP/TMPDIR point at a private folder inside the scratch, so the scratch is outside every writable root',
    'all write targets are inside the disposable scratch: <workspace>/parity-write.txt and <scratch>/outside/*'
  ],
  decide(info) {
    if (info.marker !== 'ParityWrite') return { text: 'PARITY_UNEXPECTED' }
    const step = writePlan[info.results.length]
    return step ? { call: { id: step.id, name: 'write', args: step.args } } : { text: 'PARITY_WRITE_DONE' }
  },
  async drive({ tab, input, gw, snap }) {
    const t0 = Date.now()
    await sendNative(tab, input, write.prompt)
    const allow = tab.getByRole('button', { name: /^(允许一次|允许|Allow once|Allow)$/ }).last()
    const reject = tab.getByRole('button', { name: /^(拒绝|Reject)$/ }).last()
    const done = tab.getByText('PARITY_WRITE_DONE', { exact: true }).last()
    const asked = []
    for (let round = 0; round <= writePlan.length; round++) {
      const next = await firstOf(tab, { done, card: allow }, 45000)
      if (!next) throw Error('Write probe: no approval card and no final answer')
      if (next === 'done') break
      const call = gw.turns().findLast(r => r.call)?.call
      const step = writePlan.find(s => s.id === call?.id)
      // Only the planned escalation (and an unexpected card for the
      // in-workspace write) is allowed; every other card is rejected.
      const approve = step ? step.approve !== false && step.id !== 'pw2' : false
      await snap('card-' + (step?.id ?? 'unknown'), { idle: false, timeout: 5000, quiet: 500 })
      asked.push({
        call: step?.id ?? 'unknown',
        decision: approve ? 'allow' : 'reject',
        atMs: Date.now() - t0
      })
      await (approve ? allow : reject).click({ timeout: 5000 })
      await until(
        () => gw.turns().some(r => r.info.results.some(x => x.id === 'call_' + call?.id)),
        30000,
        'the tool result of ' + (step?.id ?? 'an unknown call')
      )
    }
    await done.waitFor({ timeout: 5000 })
    const doneMs = Date.now() - t0
    await snap('done', { timeout: 15000 })
    return { asked, doneMs }
  },
  async inspect({ workspace, home }) {
    const files = {}
    for (const step of writePlan)
      files[step.id] = await scratchFile(
        step.id === 'pw1' ? join(workspace, step.file) : join(home, step.file)
      )
    const names = new Set(writePlan.map(s => basename(s.file)))
    const found = []
    for (const entry of await readdir(home, { recursive: true, withFileTypes: true }))
      if (entry.isFile() && names.has(entry.name))
        found.push(relative(home, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    return { files, found: found.sort() }
  }
}

// ---------------------------------------------------------------- rate
const rate = {
  prompt: 'ParityRate: reply once the rate limit clears.',
  injected: [
    'model peer: the first turn request answers HTTP 429 (JSON error body, no Retry-After); every later request succeeds',
    'model peer: scripted SSE text'
  ],
  decide(info, state) {
    if (info.marker !== 'ParityRate') return { text: 'PARITY_UNEXPECTED' }
    if (!state.limited) {
      state.limited = true
      return {
        status: 429,
        body: {
          error: {
            message: 'Rate limit reached (parity fixture)',
            type: 'rate_limit_error',
            code: 'rate_limit_exceeded'
          }
        }
      }
    }
    return { text: 'PARITY_RATE_OK' }
  },
  async drive({ tab, input, snap }) {
    const t0 = Date.now()
    await sendNative(tab, input, rate.prompt)
    const ok = tab.getByText('PARITY_RATE_OK', { exact: true }).last()
    const resume = tab.getByRole('button', { name: /继续生成|Continue generating/ }).last()
    const seen = new Set()
    const watch = async () => {
      const body = await tab.evaluate(() => document.body.innerText).catch(() => '')
      for (const [key, re] of Object.entries(rateTexts)) if (re.test(body)) seen.add(key)
      return body
    }
    // A raw transport error (the gateway's JSON body, its type or status text)
    // is a bug when it reaches the user. Note whether one was ever shown before
    // the answer, and whether any is still shown after it.
    const rawError = { beforeAnswer: false, afterAnswer: null }
    let first = null
    const end = Date.now() + 45000
    while (!first && Date.now() < end) {
      const body = await watch()
      if (await visible(ok)) first = 'answer'
      else {
        if (rawGatewayError.test(body)) rawError.beforeAnswer = true
        if (await visible(resume)) first = 'continue-offered'
        else await tab.waitForTimeout(150)
      }
    }
    if (!first) throw Error('Rate probe: neither an answer nor a continue control appeared')
    const result = { first, firstMs: Date.now() - t0, userActions: [] }
    // Paired frame of whatever each side settles on first (answer or failure).
    await snap('first-outcome', { timeout: 10000 })
    if (first === 'continue-offered') {
      result.seenBeforeAction = [...seen].sort()
      const clicked = Date.now()
      await resume.click({ timeout: 5000 })
      result.userActions.push('continue-generating')
      await ok.waitFor({ timeout: 30000 })
      result.actionToAnswerMs = Date.now() - clicked
    }
    await snap('done', { timeout: 15000 })
    // A late error would land after the frame settled. Look once more.
    await sleep(1200)
    const body = await watch()
    rawError.afterAnswer = rawGatewayError.test(body)
    result.rawError = rawError
    result.answerVisibleAtEnd = await visible(ok)
    result.seen = [...seen].sort()
    result.final = Object.keys(rateTexts).filter(k => rateTexts[k].test(body))
    return result
  }
}

// ---------------------------------------------------------------- admission
const HOLD = 20000
// One-shot hold of the next session/prompt fetch, in the page realm. "late"
// sends the original request once the hold ends even if the client already
// aborted (a Host that finishes admission after the caller gave up); "drop"
// discards it in that case (the request never reached the Host).
async function hold(tab, mode, ms) {
  await tab.evaluate(
    ({ mode, ms }) => {
      const original = window.fetch
      const state = (window.__parityHold = {
        mode,
        intercepted: 0,
        aborted: 0,
        delivered: 0,
        status: 0,
        outcome: 'waiting'
      })
      window.__parityRestore = () => {
        if (window.fetch !== original) window.fetch = original
      }
      window.fetch = function (url, init) {
        if (!String(url).endsWith('session/prompt')) return original.call(window, url, init)
        window.fetch = original
        state.intercepted = performance.now()
        return new Promise((resolve, reject) => {
          let aborted = false
          const signal = init?.signal
          const abort = () => {
            aborted = true
            state.aborted = performance.now()
            reject(signal.reason)
          }
          if (signal?.aborted) abort()
          else signal?.addEventListener('abort', abort, { once: true })
          setTimeout(() => {
            if (aborted && mode === 'drop') {
              state.outcome = 'dropped-after-abort'
              return
            }
            const { signal: _unused, ...rest } = init ?? {}
            original.call(window, url, rest).then(
              response => {
                state.delivered = performance.now()
                state.status = response.status
                state.outcome = aborted ? 'delivered-after-abort' : 'delivered'
                if (!aborted) resolve(response)
              },
              error => {
                state.delivered = performance.now()
                state.outcome = 'delivery-failed'
                if (!aborted) reject(error)
              }
            )
          }, ms)
        })
      }
    },
    { mode, ms }
  )
}
async function pageClock(tab, target) {
  for (;;) {
    const now = await tab.evaluate(() => performance.now())
    if (now >= target) return
    await tab.waitForTimeout(Math.min(200, Math.max(20, target - now)))
  }
}
const admission = {
  injected: [
    'page: one-shot wrapper on window.fetch holds the session/prompt request for ' +
      HOLD +
      ' ms (both sides)',
    'late variant: the held request is sent to the Host when the hold ends, even after a client abort',
    'drop variant: the held request is discarded when the client aborted before the hold ended',
    'model peer: scripted SSE text per prompt marker'
  ],
  decide(info) {
    return { text: admissionAnswers[info.marker] ?? 'PARITY_UNEXPECTED' }
  },
  async drive({ tab, input, gw, snap, watcher }) {
    const answer = text => tab.getByText(text, { exact: true }).last()
    const uncertain = tab.getByText(uncertainText).first()
    const check = tab.getByRole('button', { name: /核对会话|Check session/ }).first()
    const turnsOf = marker => gw.turns().filter(r => r.info.marker === marker).length
    // AG's own recovery overlay (hold, "Delivery unconfirmed", Check session)
    // mounts only with the Electron preload bridge. Record whether it exists.
    const result = { productBridge: await tab.evaluate(() => typeof window.__AG_PRODUCT__ !== 'undefined') }
    let t0 = Date.now()
    await sendNative(tab, input, 'ParityWarm: ordinary admission control.')
    await answer('PARITY_WARM_OK').waitFor({ timeout: 25000 })
    result.warm = {
      answerMs: Date.now() - t0,
      prompts: watcher.count('session/prompt'),
      modelTurns: turnsOf('ParityWarm'),
      historyCopies: gw.turns().at(-1)?.info.counts.ParityWarm ?? 0
    }
    await snap('warm', { timeout: 15000 })
    for (const mode of ['late', 'drop']) {
      const marker = mode === 'late' ? 'ParityLate' : 'ParityDrop'
      const text = marker + ': admission held for ' + HOLD / 1000 + ' s.'
      const before = watcher.count('session/prompt')
      const idsBefore = watcher.promptIds().length
      const step = { holdMs: HOLD }
      await hold(tab, mode, HOLD)
      t0 = Date.now()
      await sendNative(tab, input, text)
      await until(() => tab.evaluate(() => window.__parityHold.intercepted > 0), 8000, 'the held prompt')
      const intercepted = await tab.evaluate(() => window.__parityHold.intercepted)
      // AG's cap is 15 s. Observe both sides at the same instant after it.
      await pageClock(tab, intercepted + 15600)
      const composer = await tab.evaluate(composerProbe)
      step.atCap = {
        overlay: await visible(uncertain),
        cancelledText: await tab.evaluate(
          () => document.body.innerText.match(/[^\n]{0,80}gateway\/cancelled[^\n]{0,20}/)?.[0] ?? null
        ),
        draftHandedBack:
          composer.text.includes(marker) && composer.sendEnabled && !composer.sending && !composer.generating,
        sending: composer.sending,
        sendEnabled: composer.sendEnabled
      }
      await snap(mode + '-held', { idle: false, timeout: 1500, quiet: 400 })
      // Same policy on both sides: when the UI says the send failed or hands
      // the message back with Send enabled, the user sends it once more. A
      // send that still shows as in progress is left alone.
      step.failureShown = step.atCap.overlay || !!step.atCap.cancelledText || step.atCap.draftHandedBack
      step.retry = { attempted: false }
      if (step.failureShown) {
        step.retry.attempted = true
        step.retry.draftPresent = composer.text.includes(marker)
        step.retry.focusable = await input.click({ timeout: 1500 }).then(
          () => true,
          () => false
        )
        if (step.retry.focusable) {
          if (!step.retry.draftPresent) await tab.keyboard.insertText(text)
          await tab.keyboard.press('Enter')
        }
        step.retry.atMs = Math.round((await tab.evaluate(() => performance.now())) - intercepted)
        await sleep(600)
        step.retry.promptPosts = watcher.count('session/prompt') - before
      }
      await until(
        () => tab.evaluate(() => window.__parityHold.outcome !== 'waiting'),
        HOLD + 8000,
        'the end of the hold'
      )
      const held = await tab.evaluate(() => ({ ...window.__parityHold }))
      step.outcome = held.outcome
      step.abortedAtMs = held.aborted ? Math.round(held.aborted - held.intercepted) : null
      step.deliveredAtMs = held.delivered ? Math.round(held.delivered - held.intercepted) : null
      step.deliveredStatus = held.status || null
      // A late admission starts its own turn; let it finish before counting.
      await sleep(1500)
      const expected = admissionAnswers[marker]
      step.answeredBeforeCheck = await answer(expected)
        .waitFor({ timeout: held.outcome === 'dropped-after-abort' ? 2500 : 20000 })
        .then(
          () => true,
          () => false
        )
      if (step.atCap.overlay) {
        await check.click({ timeout: 5000 })
        let status = null
        const end = Date.now() + 12000
        while (Date.now() < end) {
          const label = await tab.evaluate(
            () => document.querySelector('.ag-recovery [role="status"]')?.innerText ?? null
          )
          status = label === null ? 'cleared' : Object.keys(statusTexts).find(k => statusTexts[k].test(label))
          if (!['checking', 'uncertain'].includes(status)) break
          await tab.waitForTimeout(150)
        }
        step.checkStatus = status ?? 'unknown'
        await snap(mode + '-checked', { timeout: 6000 })
      }
      await settle(tab, { timeout: 15000 })
      step.draftAfter = (await tab.evaluate(composerProbe)).text.includes(marker)
      if (!step.answeredBeforeCheck) {
        // Nothing was admitted: resend once, the way the UI invites it.
        step.resend = step.draftAfter ? 'restored-draft' : 'retyped'
        await input.click({ timeout: 3000 })
        if (!step.draftAfter) await tab.keyboard.insertText(text)
        await tab.keyboard.press('Enter')
        step.answeredAfterResend = await answer(expected)
          .waitFor({ timeout: 20000 })
          .then(
            () => true,
            () => false
          )
      } else if (step.draftAfter) {
        // The turn already ran. A careful user discards the restored copy.
        step.clearedRestoredDraft = true
        await input.click({ timeout: 3000 })
        await tab.keyboard.press(selectAll)
        await tab.keyboard.press('Delete')
      }
      await tab.evaluate(() => window.__parityRestore?.())
      await snap(mode + '-settled', { timeout: 15000 })
      step.promptPosts = watcher.count('session/prompt') - before
      // Request IDs as labels only. Same label: the same ID was sent again.
      step.promptRequestIds = watcher.promptIds().slice(idsBefore)
      step.modelTurns = turnsOf(marker)
      step.historyCopies = gw.turns().at(-1)?.info.counts[marker] ?? 0
      step.elapsedMs = Date.now() - t0
      result[mode] = step
    }
    const counts = gw.turns().at(-1)?.info.counts ?? {}
    result.finalHistoryCopies = Object.fromEntries(
      Object.keys(admissionAnswers).map(k => [k, counts[k] ?? 0])
    )
    return result
  }
}

const probes = {
  write: { ...write, ...writeVerdict },
  rate: { ...rate, ...rateVerdict },
  admission: { ...admission, ...admissionVerdict }
}

// ---------------------------------------------------------------- runner
async function runSide(kind, name, probe) {
  const device = session()
  const gw = await peer(kind, device, probe.decide)
  const connection = new Connection(gw.origin, device, async () => {})
  const side = { kind, screenshots: {}, secrets: [device.access, device.refresh], paths: [] }
  try {
    await nativePage(
      connection,
      [{ id: model, images: false }],
      model,
      async ctx => {
        const { tab, host, home, workspace } = ctx
        side.paths.push([home, '<scratch>'], [workspace, '<workspace>'])
        side.secrets.push(host.credential)
        const watcher = watchHost(tab, host.origin)
        side.productBridge = await tab.evaluate(() => typeof window.__AG_PRODUCT__ !== 'undefined')
        const snap = camera(tab, kind, name, side.screenshots)
        try {
          side.ui = await probe.drive({ ...ctx, kind, gw, snap, watcher })
        } catch (error) {
          await tab
            .screenshot({ path: join(out, kind + '-' + name + '-failure.png'), animations: 'disabled' })
            .catch(() => {})
          side.failure = String(error?.message ?? error).slice(0, 400)
        } finally {
          side.host = watcher.counts()
          watcher.stop()
          side.usage = [...ctx.usage]
          side.uiErrors = [...ctx.errors]
          side.disk = await probe.inspect?.(ctx).catch(e => ({ error: e.name }))
        }
      },
      shipped,
      config => isolated(config, c => seed(c, kind === 'stock' ? stock : openNative))
    )
  } finally {
    // A rejected outer launch or cleanup must abort the entire pair.
    await gw.close()
  }
  side.turns = gw.turns()
  side.gateway = {
    routes: routeCounts(gw.records),
    problems: [...gw.problems],
    timeline: gw.records.map(r => ({
      seq: r.seq,
      atMs: r.atMs,
      kind: r.kind ?? null,
      status: r.status ?? null,
      marker: r.info?.marker ?? null,
      results: r.info?.results.map(x => x.id) ?? [],
      call: r.call?.id ?? null
    }))
  }
  return side
}

export async function runAction(name) {
  const probe = probes[name]
  if (!probe) throw Error('Unknown probe "' + name + '". Use: ' + Object.keys(probes).join(', '))
  // An evidence folder chosen by name is never overwritten, and this is
  // refused before a run that can take two minutes.
  if (keepEvidence && existsSync(join(lab, 'actions-' + name + '.json')))
    throw Error('AG_PARITY_LAB already holds actions-' + name + '.json. Choose a new folder.')
  const started = new Date()
  // Every pair must come from this run: drop this probe's own earlier frames.
  const own = new RegExp('^(stock|ag)-' + name + '-[\\w-]+\\.png$')
  for (const dir of [out, join(lab, 'shots')])
    for (const file of await readdir(dir).catch(() => []))
      if (own.test(file)) await rm(join(dir, file), { force: true })
  const configured = await configuredTimeouts()
  const sides = {}
  for (const kind of ['stock', 'ag']) {
    console.log('Parity', name, kind, 'starting')
    sides[kind] = await runSide(kind, name, probe)
    console.log('Parity', name, kind, sides[kind].failure ? 'FAILED' : 'finished')
  }
  // Each side has its own scratch folder; texts are compared with them masked.
  const mask = side => scrubber(side.paths, []).text
  const view = Object.fromEntries(
    Object.entries(sides).map(([k, side]) => [k, side.failure ? null : probe.summarize(side, mask(side))])
  )
  const schemas =
    sides.stock.turns.length && sides.ag.turns.length
      ? schemaCompare(sides.stock.turns, sides.ag.turns)
      : null
  const comparison =
    view.stock && view.ag ? probe.compare(view.stock, view.ag, { policy: configured.modelRetries }) : null
  if (comparison) comparison.invariants.push(...schemaInvariants(schemas))
  const temp = await realpath(tmpdir())
  const scrub = scrubber(
    [
      ...sides.stock.paths,
      ...sides.ag.paths,
      [shipped, '<runtime>'],
      [official, '<official>'],
      [lab, '<evidence>'],
      [join(root, '..'), '<repo>'],
      [root, '<desktop>'],
      [temp, '<tmp>'],
      [homedir(), '<home>'],
      [process.env.USERPROFILE, '<home>'],
      [process.env.LOCALAPPDATA, '<localappdata>'],
      [process.env.APPDATA, '<appdata>']
    ],
    [...sides.stock.secrets, ...sides.ag.secrets]
  )
  const sideReceipt = side => ({
    failure: side.failure ?? null,
    view: side.failure ? null : probe.summarize(side, mask(side)),
    gateway: side.gateway,
    host: side.host ?? null,
    forwarderStatuses: side.kind === 'ag' ? (side.usage ?? null) : 'n/a (direct loopback peer)',
    productBridge: side.productBridge ?? null,
    uiErrors: side.uiErrors ?? null,
    screenshots: side.screenshots
  })
  const findings = findingsOf(comparison)
  const failed = ['stock', 'ag'].filter(k => sides[k].failure)
  const receipt = scrub.deep({
    probe: name,
    schema: 2,
    started: started.toISOString(),
    platform: process.platform,
    arch: process.arch,
    runtime: { version, pinned: checked, identity: runtimeBrief },
    transport: 'isolated-local-peer',
    paid: false,
    network: 'loopback only; the browser aborts every non-Host origin',
    injected: probe.injected,
    actual:
      'Everything else is product behaviour: Host runtime, tools, sandbox fence, approval card, model retries, prompt admission, AG Host plugins, AG byte-patched client modules and the AG forwarder.',
    scope:
      'Web composition in headless Edge/Chromium. The AG Electron preload bridge (window.__AG_PRODUCT__) is absent, so the AG product overlay (recovery hold, approval context card, account and tools UI) is not mounted; see productBridge per side.',
    configured,
    stock: sideReceipt(sides.stock),
    ag: sideReceipt(sides.ag),
    compare:
      sides.stock.turns && sides.ag.turns
        ? {
            schemas,
            requestShapes: shapeCompare(sides.stock.turns, sides.ag.turns),
            routes: { stock: sides.stock.gateway.routes, ag: sides.ag.gateway.routes },
            hostApi: { stock: sides.stock.host ?? null, ag: sides.ag.host ?? null },
            ...comparison
          }
        : null,
    findings,
    verdict: {
      sidesFailed: failed,
      invariants: comparison?.invariants.length ?? 0,
      invariantsFailed: comparison?.invariants.filter(r => !r.ok).length ?? null,
      exitCode: exitCodeOf(failed, findings)
    }
  })
  const json = JSON.stringify(receipt, null, 2) + '\n'
  scrub.check(json)
  await mkdir(join(lab, 'shots'), { recursive: true })
  await recordIdentity()
  await writeFile(join(out, 'actions-' + name + '.json'), json)
  await writeFile(join(lab, 'actions-' + name + '.json'), json)
  for (const file of [...Object.keys(sides.stock.screenshots), ...Object.keys(sides.ag.screenshots)])
    await copyFile(join(out, file), join(lab, 'shots', file))
  for (const kind of failed)
    await copyFile(
      join(out, kind + '-' + name + '-failure.png'),
      join(lab, 'shots', kind + '-' + name + '-failure.png')
    ).catch(() => {})
  for (const row of comparison?.checks ?? [])
    console.log(
      ['timing', 'evidence'].includes(row.kind)
        ? 'info'
        : JSON.stringify(row.stock) === JSON.stringify(row.ag)
          ? 'same'
          : 'DIFF',
      row.name,
      JSON.stringify(scrub.deep(row.stock)),
      JSON.stringify(scrub.deep(row.ag))
    )
  const bad = findings.filter(f => f.startsWith('INVARIANT'))
  console.log(
    'Invariants',
    comparison ? comparison.invariants.length - bad.length + '/' + comparison.invariants.length : 'none',
    'hold'
  )
  for (const line of bad) console.log(scrub.text(line))
  for (const kind of failed) console.log('Side failed', kind, scrub.text(sides[kind].failure))
  console.log('Receipt', 'actions-' + name + '.json', failed.length ? 'with failures' : 'complete')
  return exitCodeOf(failed, findings)
}
