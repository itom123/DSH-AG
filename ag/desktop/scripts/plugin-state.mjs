// Keep the native Plugins page truthful about AG's own composition. The
// overlay always mounts some upstream rows, and two optional bundles change
// billing or send data outside AG. Reuse the page's view model, primitives
// and dialog. The SHA pin stays with the plugin-manager entry in
// workbench-ui.mjs. Functions marked "ships verbatim" must not close over
// build-time values.
import { permissions } from '../runtime/presets.mjs'
import { recoveryClient } from './recovery.mjs'

// Upstream package rows the AG overlay inserts on every launch. AG's own
// file-URL modules are not Plugins page bundles.
export function forcedRows(patch = permissions()) {
  return patch
    .flatMap(item => item.insert ?? [])
    .filter(row => /^@deepseek-ai\/dsh-[a-z0-9-]+$/.test(row.name ?? ''))
    .map(({ id, name }) => ({ id, name }))
}

// Shown before switching on, in AG's two UI languages. Both bundles ship
// switched off and stay off until the person confirms here. Agents cannot
// switch them on (runtime/plugin-consent.mjs). Turning auto-resume on is not
// consent to any continuation: the AG overlay asks in the recovery card at
// every launch (runtime/ag-ui/quit-inspection.mjs).
export const disclosures = {
  '@deepseek-ai/dsh-session-auto-resume': {
    en: {
      title: 'Turn on {title}?',
      body: 'If AG_> quits while a conversation is still working, the next launch lists it in a card at the top right. Turning this on approves no continuation: nothing continues until you choose in that card, every time. Each conversation you continue starts a new turn with new model requests, which may be charged to your AG account.',
      confirm: 'Turn On',
      cancel: 'Cancel',
      close: 'Close'
    },
    zh: {
      title: '开启「{title}」？',
      body: '如果 AG_> 退出时仍有会话在工作，下次启动时会在右上角的卡片中列出。开启本插件并不代表同意续跑：每次都要你在卡片中选择后才会继续。每个继续的会话都会开始新的回合，产生新的模型请求，可能计入你的 AG 账户费用。',
      confirm: '开启',
      cancel: '取消',
      close: '关闭'
    }
  },
  '@deepseek-ai/dsh-experimental-cot-translation-bundle': {
    en: {
      title: 'Turn on {title}?',
      body: 'When you expand a model’s reasoning, AG_> sends that text to Microsoft’s Bing translation service, or to Google Translate if you choose it in this plugin’s settings. Reasoning can include private code and conversation details. These services are run by third parties, not AG.',
      confirm: 'Turn On',
      cancel: 'Cancel',
      close: 'Close'
    },
    zh: {
      title: '开启「{title}」？',
      body: '展开模型的思考内容时，AG_> 会把这段文字发送到微软 Bing 翻译服务；若在本插件设置中改选 Google，则发送到 Google 翻译。思考内容可能包含私有代码和对话细节。这些服务由第三方提供，不属于 AG。',
      confirm: '开启',
      cancel: '取消',
      close: '关闭'
    }
  }
}

// Ships verbatim. A bundle is built in only while every row it declares is
// one the overlay forces, running from the declared module. Otherwise the
// native switch, status and problem reporting stay as they are.
export function builtInView(view, plugins, forced) {
  if (view.error !== undefined || view.rows.length === 0) return view
  const running = view.rows.every(row => {
    if (!forced.some(f => f.id === row.rowId && f.name === row.moduleName)) return false
    const live = row.entryId === undefined ? undefined : plugins.find(p => p.entryId === row.entryId)
    return row.enabled && live?.enabled === true && live.moduleName === row.moduleName
  })
  return running ? { ...view, agBuiltIn: true } : view
}

// Ships verbatim. State it as text: a switch that cannot change anything is
// not a control. Screen readers get the full sentence.
export function builtInLabel(title, jsx, css, view = globalThis) {
  const zh = view.document?.documentElement?.dataset?.agLocale === 'zh'
  const note = zh
    ? '「' + title + '」由 AG_> 内置并始终开启，不能在这里关闭。'
    : title + ' is built into AG_> and always on. It can’t be turned off here.'
  return jsx.jsxs('span', {
    className: css.bundleToggle,
    'data-ag-builtin': '',
    title: note,
    children: [
      jsx.jsx('span', { 'aria-hidden': 'true', children: zh ? '内置' : 'Built in' }),
      jsx.jsx('span', { className: css.progressAnnouncement, children: note })
    ]
  })
}

// Ships verbatim. The recommendation card's line for a built-in bundle.
export function builtInNote(view = globalThis) {
  return view.document?.documentElement?.dataset?.agLocale === 'zh'
    ? 'AG_> 已内置并始终开启，无需启用。'
    : 'Built into AG_> and always on. There is nothing to turn on.'
}

// Ships verbatim. Same Modal and buttons as the native uninstall dialog.
// Cancel, Close and Escape leave the bundle off.
export function disclosureDialog(copy, title, onConfirm, onCancel, jsx, ui, view = globalThis) {
  const text = copy[view.document?.documentElement?.dataset?.agLocale === 'zh' ? 'zh' : 'en']
  return jsx.jsx(ui.Modal, {
    open: true,
    onClose: onCancel,
    title: text.title.split('{title}').join(title),
    closeLabel: text.close,
    description: text.body,
    footer: jsx.jsxs(jsx.Fragment, {
      children: [
        jsx.jsx(ui.Button, { variant: 'outline', onClick: onCancel, children: text.cancel }),
        jsx.jsx(ui.Button, { variant: 'primary', onClick: onConfirm, children: text.confirm })
      ]
    })
  })
}

// The account stream drops the result's outcome. Fill its existing inline
// alert at the last point that knows both the attempt and the live phase.
// OAuth cleanup can fail *after* commit. Never infer the grant in that case.
function replacementFailure(attempt, result) {
  if (
    attempt?.phase !== 'failed' ||
    result?.kind !== 'connect' ||
    result.outcome !== 'failed' ||
    result.id !== attempt.id
  )
    return
  const text =
    attempt.lastError === 'MCP OAuth cleanup failed'
      ? {
          zh: '重新授权后清理失败，请先核对当前连接的账户。',
          en: 'Cleanup failed after reauthorization. Check which account is connected before continuing.'
        }
      : {
          zh: '重新授权失败，原账户仍保持连接。',
          en: 'Reauthorization failed. Your previous account is still connected.'
        }
  return { failure: { text } }
}

// Only these exact host codes are safe to translate. A transport error,
// including an arbitrary diagnostic containing a similar word, stays native.
function recordFailure(server) {
  const attempt = server.authorization
  const errors = [
    attempt?.phase === 'failed' && attempt.lastError,
    server.status?.state !== 'connected' && server.status?.lastError
  ]
  for (const value of errors) {
    if (typeof value !== 'string') continue
    const code =
      /(?:^|[^A-Za-z0-9_])AG_MCP_(LEGACY_CONFLICT|PROTECTION_UNAVAILABLE|STALE)(?![A-Za-z0-9_])/.exec(
        value
      )?.[1]
    if (!code) continue
    const text = {
      LEGACY_CONFLICT: {
        zh: '已有授权记录，原配置已保留。请核对该服务，或使用新名称单独添加连接。',
        en: 'An earlier authorization was found. Your settings are intact. Review this service or add a separate connection with a new name.'
      },
      PROTECTION_UNAVAILABLE: {
        zh: '无法使用本机安全存储。请检查系统账户和磁盘权限，再重新连接此服务。',
        en: 'Secure storage is unavailable. Check your system account and disk permissions, then reconnect this service.'
      },
      STALE: {
        zh: '工作区已切换。请重新打开当前工作区并连接此服务。',
        en: 'The workspace changed. Reopen the current workspace and reconnect this service.'
      }
    }[code]
    return { failure: { text } }
  }
}

export function connectorAccount(source, replace) {
  const present = 'function present(view, copy) {'
  source = replace(source, present, recordFailure + '\n' + present)
  const failure = 'const failure = attempt?.phase === "failed" ? { failure: { text: text("failed") } } : {};'
  source = replace(
    source,
    failure,
    'const failure = recordFailure(server) ?? (attempt?.phase === "failed" ? { failure: { text: text("failed") } } : {});'
  )
  const connected = 'detail: copy.detail.connected,'
  return replace(
    source,
    connected,
    connected +
      '\n\t\t\t\t...(' +
      replacementFailure +
      ')(attempt, view.result),' +
      '\n\t\t\t\t...(attempt?.id === view.result?.id && view.result?.kind === "connect" && view.result.outcome === "failed" && recordFailure(server)),'
  )
}

// Observe existing writes only. The two Plugins page actions and the
// Connectors tab share AG's per-connection view, not a second manager.
// The card dispatcher and the native switches must not both start the
// same connector while a host change is in progress. Refusals stay local.
function agToggle(ag, name, action) {
  return ag?.exclusive
    ? ag.exclusive(name, action, () => ({
        ok: false,
        error: { code: 'ag-busy', message: connectorIssue('ag-busy') }
      }))
    : action()
}

function observeSwitch(source, replace, variable, name, enabled) {
  const call = `const ${variable}=await this.ctx.remote.pluginManager.setBundleEnabled(${name},${enabled});`
  const status = 'this.ctx.get("agConnectorStatus")'
  const code =
    `const ${variable}=await agToggle(${status},${name},async()=>{` +
    `const agDone=${status}?.switching(${name},${enabled});` +
    call +
    `if(!this.disposed)agDone?.(${variable});return ${variable}});`
  return replace(source, call, code)
}

// Only at presentation and log sinks. Keep registry choice, transport, failure
// attribution, build decisions and retries on the original native values.
function agPrivate(text) {
  if (typeof text !== 'string') return false
  let value = text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\\\//g, '/')
  const label =
    /(?:^|[^\w])(?:_?auth(?:orization|[_-]?token)?|(?:access|refresh|npm)[_-]?token|token|_?password|passwd|(?:client[_-]?)?secret|api[_-]?key|sig|(?:x-amz-)?signature)["']?(?:\s*[:=/\\]|\s+[\w+/.-]{16})|\bbearer\s+\S|\bbasic\s+[\w+/.-]{8}/i
  for (let i = 0; i < 4; i++) {
    if (label.test(value) || /(?:^|\s)\?\S/.test(value) || /(?:ssh|git):\/\/[^/\s]*:[^/\s]*@/i.test(value))
      return true
    for (const [url] of value.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
      if (/^https?:\/\/[^/]*@/i.test(url) || /[?\\]|#(?![\da-f]{40}$)/i.test(url)) return true
    }
    if (!/%[\da-f]{2}/i.test(value)) return false
    value = value.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  }
  return true
}

function agDiagnostic(value) {
  return agPrivate(value) ? '…' : value
}

// Only JSON-shaped copies for display. Never pass a masked address to pnpm.
function agDisplay(value) {
  if (Array.isArray(value)) return value.map(agDisplay)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [agDiagnostic(key), agDisplay(item)])
    )
  return agDiagnostic(value)
}

// One bounded, ordered frame per job, shared across stdout and stderr. Do
// not release an incomplete line, even to the diagnostic file. If streams
// interleave mid-line, discard through the end of both partial records.
function agOutputLines() {
  const open = new Set()
  let pending = ''
  let hidden = false
  const consume = (text, stream, final = false) => {
    let ready = ''
    const flush = newline => {
      ready += (hidden || agPrivate(pending) ? '…' : pending) + newline
      pending = ''
      hidden = false
      open.clear()
    }
    for (let start = 0; start < text.length;) {
      const lf = text.indexOf('\n', start)
      const end = lf < 0 ? text.length : lf
      open.add(stream)
      if (open.size > 1 || pending.length + end - start > 8192) hidden = true
      if (!hidden) pending += text.slice(start, end)
      if (lf < 0) break
      open.delete(stream)
      if (!open.size) flush('\n')
      start = lf + 1
    }
    if (final && open.size) flush('')
    return ready
  }
  return consume
}

// The profile collector writes before invoking the progress callback. Wrap
// the file, leaving its lifetime, native byte counters and parser unchanged.
function agLogFile(file) {
  const lines = agOutputLines()
  return {
    write(value, stream = 'stderr') {
      const ready = lines(value.toString('utf8'), stream)
      if (ready) return file.write(ready)
    },
    async close() {
      try {
        const end = lines('', undefined, true)
        if (end) await file.write(end)
      } finally {
        await file.close()
      }
    }
  }
}

// Git used to tee stderr directly to git.log. Keep just the same bounded
// tail for native classification. Never persist a tail missing its prefix.
async function agGitReport(task, options, log, host) {
  let bytes = Buffer.alloc(0)
  let size = 0
  function append(chunk) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += data.length
    const keep = options.outputBytes - data.length
    bytes =
      keep <= 0
        ? Buffer.from(data.subarray(-keep))
        : Buffer.concat([bytes.subarray(Math.max(0, bytes.length - keep)), data])
  }
  task.stderr?.on('data', append)
  const result = await task
  if (!result.failed) return
  if (result.timedOut) append('dsh: connection to ' + host + ' timed out after ' + options.timeoutMs + 'ms\n')
  if (!size) append(result.shortMessage ?? 'Git connection check failed')
  const raw = bytes.toString('utf8')
  const truncated = size > options.outputBytes
  const output = truncated ? '…' : agDiagnostic(raw)
  await log.write(output)
  return {
    exitCode: result.exitCode ?? (result.code === 'ENOENT' ? 127 : 1),
    output,
    truncated,
    kind: classifyInstallFailure({ log: raw, timedOut: result.timedOut }),
    ...(result.timedOut && { timedOut: true })
  }
}

// Both the Host and a reconnected client may receive arbitrary chunk splits.
// Keep only incomplete lines until the corresponding exit event.
function agLogChunk(jobs, chunk) {
  const lines = jobs.get(chunk.jobId) ?? agOutputLines()
  const final = chunk.exitCode !== undefined
  if (final) jobs.delete(chunk.jobId)
  else jobs.set(chunk.jobId, lines)
  const text = lines(chunk.text, chunk.stream, final)
  return { ...chunk, argv: chunk.argv.map(agDiagnostic), cwd: agDiagnostic(chunk.cwd), text }
}

function agEmit(owner, key, event) {
  if (key === 'plugin-manager/install-log') {
    if (!agJobs.has(owner)) agJobs.set(owner, new Map())
    event = agLogChunk(agJobs.get(owner), event)
  }
  owner.emit(key, agDisplay(event))
}

function agResult(result) {
  // Pending script names are keys for the next native approval. Preserve
  // those identifiers, the bundle identity and every control field verbatim.
  const shown = { ...result }
  for (const key of ['error', 'packageResult', 'target', 'registries', 'warnings'])
    if (key in result) shown[key] = agDisplay(result[key])
  // A tail can start inside the private part of an address.
  if (shown.packageResult?.truncated) {
    shown.packageResult.output = '…'
    if (shown.error && shown.error.diagnostic === result.packageResult.output) shown.error.diagnostic = '…'
  }
  return shown
}

const logHelpers = [agPrivate, agDiagnostic, agDisplay, agOutputLines, agLogChunk]

// DSH sends command arguments even on empty exit events. The package
// manager, its parser and its build-approval reader need the unedited data.
// Only the emitted copies, retained files, warning and final report change.
export function pluginInstallHost(source, replace) {
  const marker = 'const REGISTRY_URL ='
  source = replace(
    source,
    marker,
    [...logHelpers, agLogFile, agGitReport, agEmit, agResult, 'const agJobs = new WeakMap();', marker].join(
      '\n'
    )
  )
  const file = '__addDisposableResource(env_1, await open(logPath, "wx", 384), true)'
  source = replace(source, file, 'agLogFile(' + file + ')')
  source = replace(source, 'await log.write(bytes);', 'await log.write(bytes, kind);')

  // Git otherwise tees unfiltered stderr to disk before DSH reads its tail.
  source = replace(
    source,
    'const result = await execa(command, args, {',
    'const probe = execa(command, args, {'
  )
  source = replace(
    source,
    'stderr: {\n\t\t\t\tfile: logPath,\n\t\t\t\tappend: true\n\t\t\t}',
    'stderr: "pipe"'
  )
  const start = source.indexOf(
    'if (!result.failed) return void 0;\n\t\tif (result.timedOut) await log.write('
  )
  const end = source.indexOf('\n\t} finally {\n\t\tawait log.close();', start)
  if (start < 0 || end < start) throw Error('Review Git diagnostic boundaries')
  source = replace(
    source,
    source.slice(start, end),
    'const report = await agGitReport(probe, options, log, spec.host);\n\t\t' +
      'if (report) return { ...report, argv: recordedArgv.map(agDiagnostic), logPath };'
  )
  for (const [event, count] of [
    ['install-log', 4],
    ['install-state', 2],
    ['update-state', 1]
  ]) {
    const key = '"plugin-manager/' + event + '", {'
    source = replace(source, 'this.ownerContext.emit(' + key, 'agEmit(this.ownerContext, ' + key, count)
  }
  const warning = 'logger.warn("Could not read pending build approvals after pnpm failed", error)'
  source = replace(source, warning, warning.replace(', error)', ', agDiagnostic(messageOf(error)))'))
  return replace(source, 'return settled;', 'return agResult(settled);')
}

function pluginPresentation(source, replace) {
  const text = 'function registryText(registry,t,resolved){'
  source = replace(source, text, [...logHelpers, 'const agEditing=new WeakSet();', text].join('\n'))
  // Skip persistence only. Catalog updates may already have removed the old
  // dependency. Never substitute a blank or a different source in a request.
  const save = 'if(!this.transientRegistry)this.registryMemory.set(selected);'
  source = replace(
    source,
    save,
    'if(!this.transientRegistry&&!agPrivate(registry))this.registryMemory.set(selected);'
  )
  // The editor can show the current draft, never a previously saved address.
  // Native onChooseRegistry still receives exactly the value the person typed.
  source = replace(
    source,
    'onChooseRegistry({kind:`custom`,url:event.currentTarget.value})',
    'const draft={kind:"custom",url:event.currentTarget.value};agEditing.add(draft);onChooseRegistry(draft)'
  )
  const choice = 'const choice=install.registry;const resolved='
  source = replace(
    source,
    choice,
    'const choice=install.registry.kind==="custom"&&agPrivate(install.registry.url)&&!agEditing.has(install.registry)?' +
      '{kind:"custom",url:""}:install.registry;const resolved='
  )
  source = replace(
    source,
    'setCustomRegistryDraft(choice.url)',
    'setCustomRegistryDraft(agPrivate(choice.url)?"":choice.url)'
  )
  const log =
    'appendLog(chunk){const install=this.getSnapshot().install;if(chunk.requestId!==install.requestId)return;'
  source = replace(source, log, log + 'chunk=agLogChunk(this.agJobs??=new Map(),chunk);')
  const host = 'const host=registryHost(url);'
  source = replace(source, host, 'if(agPrivate(url))return{name:t("registryCustom"),host:"…"};' + host)

  // These are render inputs only. In particular the update, build approval
  // and retry handlers still read their original values from the controller.
  for (const [from, to] of [
    ['UpdateDialog,{update:state.update', 'UpdateDialog,{update:agDisplay(state.update)'],
    ['VersionSection,{pkg,check:versions', 'VersionSection,{pkg,check:agDisplay(versions)'],
    ['SourceSection,{pkg,t}', 'SourceSection,{pkg:agDisplay(pkg),t}'],
    ['function managementText(error,t){', 'function managementText(error,t){error=agDisplay(error);'],
    ['?notice.reason:managementText', '?agDiagnostic(notice.reason):managementText'],
    ['function RuntimeError({error,t}){', 'function RuntimeError({error,t}){error=agDiagnostic(error);'],
    ['function MetadataError({error,t}){', 'function MetadataError({error,t}){error=agDiagnostic(error);'],
    ['?install.failure?.pendingBuilds??[]:[]', '?failure?.pendingBuilds??[]:[]'],
    ['names:install.approvedBuilds.join(', 'names:agDisplay(install.approvedBuilds).join('],
    ['const failure=install.failure;', 'const failure=agDisplay(install.failure);'],
    ['failureText(install.failure,t,install)', 'failureText(failure,t,install)'],
    [
      'function inputProblemSentence(problem,t,resolved){',
      'function inputProblemSentence(problem,t,resolved){problem=agDisplay(problem);'
    ],
    [
      'spec:install.spec,...install.confirmed,showSpec:true',
      'spec:agDiagnostic(install.spec),...agDisplay(install.confirmed),showSpec:true'
    ],
    ['subject,confirmed:install.confirmed,t}', 'subject,confirmed:agDisplay(install.confirmed),t}'],
    ['const subject=install.subject;return', 'const subject=agDisplay(install.subject);return'],
    ['{path:install.logPath}', '{path:agDiagnostic(install.logPath)}']
  ])
    source = replace(source, from, to)

  for (const [title, copy] of [
    [
      'Install plugin',
      {
        agOff: 'Installed and off. Enable it here or later in Plugins.',
        agEnabling: 'Enabling…',
        agPending: 'Installed. Restart AG_> to finish enabling the plugin. {reason}',
        agRestart: 'Change saved. Restart AG_> to apply it. {reason}',
        agUpdatedOff: 'The new version is installed. The plugin is still off.'
      }
    ],
    [
      '安装插件',
      {
        agOff: '已安装，尚未启用。可在此启用，也可稍后在「插件」中启用。',
        agEnabling: '正在启用…',
        agPending: '已安装，启用设置已保存。请重启 AG_> 使其生效。{reason}',
        agRestart: '更改已保存。请重启 AG_> 使更改生效。{reason}',
        agUpdatedOff: '新版本已安装，插件仍处于关闭状态。'
      }
    ]
  ]) {
    const entry = 'installConfirmedTitle:`' + title + '`'
    source = replace(source, entry, entry + ',' + JSON.stringify(copy).slice(1, -1))
  }
  for (const [from, to] of [
    [
      'The update replaces {from} with {to}; the plugin may stop briefly. If the installation fails, {from} is kept or installed again.',
      'Update from {from} to {to}. The plugin may stop briefly. If the update fails, you may need to reinstall it.'
    ],
    [
      '将从 {from} 更新到 {to}，期间插件可能短暂停止。安装失败时会保留或重新安装 {from}。',
      '将从 {from} 更新到 {to}，期间插件可能短暂停止。更新失败后可能需要重新安装插件。'
    ],
    ['The new version is running.', 'The new version is installed.'],
    ['新版本已经开始运行。', '新版本已安装。'],
    [
      '{from} was not removed and stays in use. {reason}',
      'Check the installed version and its switch before retrying. {reason}'
    ],
    ['{from} 未被移除，仍在使用。{reason}', '重试前请检查已安装的版本和开关状态。{reason}'],
    [
      'The connection to DSH was interrupted: {reason}. Refresh the plugin list to see the installed version.',
      'Connection lost. Refresh Plugins and check the installed version. {reason}'
    ],
    [
      '与 DSH 的连接中断：{reason}。刷新插件列表可查看当前版本。',
      '连接中断。请刷新插件列表并检查已安装的版本。{reason}'
    ],
    [
      '...result.result.error===void 0||result.result.error.code===`operation-error`?[]:[reason(result.result)]',
      '...result.restore.application==="restart-required"?[restartText("agRestart",result.restore.restartReason,t)]:[],' +
        '...result.result.error===void 0||result.result.error.code===`operation-error`?[]:[reason(result.result)]'
    ],
    [
      'detail:t(`updateDoneDetail`)',
      'detail:t(result.result.enabled===false?"agUpdatedOff":"updateDoneDetail")'
    ],
    [
      'phase===`done`&&install.restartRequired?',
      'phase==="done"&&install.installed!==null&&!subject?.bundled&&(install.restartRequired||subject?.selection===void 0)?'
    ],
    [
      'children:restartText(`installDoneRestart`,install.restartReason,t)',
      'children:install.enabling?t("agEnabling"):subject?.selection===void 0?t("agOff"):restartText(subject.selection?"agPending":"agRestart",install.restartReason,t)'
    ],
    ['restartText(`restartNotice`,', 'restartText("agRestart",']
  ])
    source = replace(source, from, to, from === 'restartText(`restartNotice`,' ? 2 : 1)
  return source
}

// DSH 0.3.0-rc.1 reports this saved switch as connectors/refused. Only
// recognize its exact switch response, never a save/remove error or a
// partial match. Keep the streamed switch and the Host contract untouched.
function serverRestart(source, replace) {
  const call =
    'this.change(()=>this.ctx.remote.connectors.setServerEnabled(id,enabled,this.state().revision))'
  source = replace(source, call, call.slice(0, -1) + ',true)')
  const change = 'async change(call){const answer=await call();if(this.disposed)return false;'
  source = replace(
    source,
    change,
    'async change(call,agSwitch){if(this.state().failure?.kind==="agRestart")this.patch({failure:void 0});' +
      'const answer=await call();if(this.disposed)return false;' +
      'if(agSwitch&&!answer.ok&&answer.error.code==="connectors/refused"&&answer.error.message==="the switch is saved and takes effect after DSH restarts"){' +
      'this.patch({failure:{kind:"agRestart"}});return false}'
  )
  const notice =
    'className:CustomServers_module_css_default.notice,role:`alert`,children:[state.failure.kind===`conflict`'
  source = replace(
    source,
    notice,
    'className:CustomServers_module_css_default.notice,role:state.failure.kind==="agRestart"?"status":"alert",' +
      'children:[state.failure.kind==="agRestart"?t("agServerRestart"):state.failure.kind==="conflict"'
  )
  for (const [refusal, text] of [
    ['The change didn’t go through: {message}', 'Switch saved. Restart AG_> to apply the change.'],
    ['操作未完成：{message}', '开关设置已保存。请重启 AG_> 使更改生效。']
  ]) {
    const entry = '"custom.refused":`' + refusal + '`'
    source = replace(source, entry, entry + ',agServerRestart:' + JSON.stringify(text))
  }
  return source
}

// The two AG shortcuts only prepare the native editor. They cannot authorize,
// probe, overwrite an existing transport or silently adopt an account.
export function remoteDraft(service, servers, empty, occupied = []) {
  if (service !== 'notion' && service !== 'plaud') return
  const url = service === 'notion' ? 'https://mcp.notion.com/mcp' : 'https://mcp.plaud.ai/mcp'
  const target = row => row.raw?.transport === 'streamable-http' && row.raw.url === url
  const matches = servers.filter(row => row.name.toLowerCase() === service || target(row))
  // Keep the native name free for its own connector and a distinct OAuth
  // credential key for the optional remote MCP. Never edit by fuzzy name.
  const reserved = new Set(
    [...servers.map(row => row.name), ...occupied].map(name => name.toLowerCase().replaceAll('_', '-'))
  )
  let name = service + '-remote'
  for (let n = 2; reserved.has(name); n++) name = service + '-remote-' + n
  return {
    draft: { ...empty(), name, url, auth: 'oauth' },
    matches: matches.map(row => ({
      id: row.id,
      name: row.name,
      editable: !!row.raw,
      sameEndpoint: target(row),
      oauth: target(row) && !!row.raw.oauth
    }))
  }
}

export function connectorIssue(code, zh = globalThis.document?.documentElement?.dataset?.agLocale === 'zh') {
  const messages = {
    'ag-busy': ['A connector change is already in progress.', '连接器正在切换中。'],
    conflict: [
      'An MCP server already uses this name. Review the existing entry before retrying. You can also set up a separate connection.',
      '已有 MCP 服务占用这个名称。请先检查现有连接再重试，也可以单独建立另一条连接。'
    ],
    'unknown-plugin': [
      'The plugin is missing. Refresh the installed list.',
      '找不到这个插件。请刷新已安装列表。'
    ],
    'not-bundle': [
      'The plugin files are incomplete. Check the installation.',
      '插件文件不完整，请检查安装。'
    ],
    'incompatible-version': ['This plugin needs a compatible AG update.', '此插件需要兼容的 AG 更新。'],
    'unsupported-platform': ['This plugin does not support this platform.', '此插件不支持当前平台。'],
    'bundle-in-use': [
      'The plugin is in use. Finish the current task before retrying.',
      '插件正在使用中。请在当前任务结束后重试。'
    ],
    unaddressable: [
      'The saved configuration is ambiguous. Check for duplicate entries.',
      '无法确定要使用的配置。请检查重复项。'
    ],
    'stop-profile': ['Close active sessions before changing this plugin.', '请先关闭活动会话，再更改该插件。']
  }
  return Object.hasOwn(messages, code)
    ? messages[code][zh ? 1 : 0]
    : zh
      ? '插件未能启用。请检查连接器和现有 MCP 配置后重试。'
      : 'The plugin could not start. Check the connector and existing MCP entries before retrying.'
}

function remoteEditor(view, state, setView, empty, jsx, ui, zh) {
  if (view.kind !== 'new' || !view.agPreset) return
  if (state.status !== 'ready')
    return {
      waiting: jsx.jsx('p', {
        role: 'status',
        children:
          state.status === 'error'
            ? zh
              ? '无法检查已有连接，请重试。'
              : 'Could not check existing connections. Retry to continue.'
            : zh
              ? '正在检查已有连接…'
              : 'Checking existing connections…'
      })
    }
  const prepared = remoteDraft(view.agPreset, state.servers, empty, view.agReserved)
  if (!prepared) return
  const { draft, matches } = prepared
  const note = zh
    ? '请核对地址及权限。保存后，打开此服务的设置，按需启用，再选择连接并完成授权。'
    : 'Review the address and permissions. After saving, open this server’s settings, enable it if needed, then choose Connect to authorize.'
  const review = zh
    ? '以下是同名或同地址的已有配置。请先核对来源，若要单独添加，请使用下方新名称。'
    : 'These entries share a name or address. Check their source first. Use the new name below for a separate connection.'
  return {
    draft,
    intro: jsx.jsxs('section', {
      'data-ag-remote-review': view.agPreset,
      children: [
        jsx.jsx('p', {
          children: (view.agPreset === 'plaud' ? (zh ? 'Plaud 只读。' : 'Plaud is read-only. ') : '') + note
        }),
        matches.length > 0 && jsx.jsx('p', { children: review }),
        ...matches.map(entry =>
          jsx.jsx(
            ui.Button,
            {
              variant: 'outline',
              size: 'sm',
              disabled: !entry.editable || state.saving,
              onClick: () => setView({ kind: 'server', id: entry.id }),
              children:
                (zh ? '检查已有配置 · ' : 'Review existing · ') +
                entry.name +
                (entry.oauth
                  ? ' · OAuth'
                  : !entry.sameEndpoint
                    ? zh
                      ? ' · 请核对来源'
                      : ' · Check source'
                    : '')
            },
            entry.id
          )
        )
      ]
    })
  }
}

function remoteConnectorForm(source, replace) {
  const slot = 'function viewOf$1(page){'
  source = replace(source, slot, remoteDraft + '\n' + remoteEditor + '\n' + slot)
  source = replace(
    source,
    'const customView=viewOf$1(page);',
    'const customView=viewOf$1(page);if(ag&&(page==="ag:notion"||page==="ag:plaud")){customView.agPreset=page.slice(3);customView.agReserved=ag.reserved?.()}'
  )
  const initial = 'const raw=open?.raw;if(view.kind===`server`&&raw===void 0)'
  source = replace(
    source,
    initial,
    'const agEditor=remoteEditor(view,state,setView,emptyDraft,react_jsx_runtime,_deepseek_ai_dsh_client_ui_primitives_client,globalThis.document?.documentElement?.dataset?.agLocale==="zh");' +
      'if(agEditor?.waiting)return(0,react_jsx_runtime.jsxs)("section",{children:[notices,agEditor.waiting]});' +
      initial
  )
  source = replace(
    source,
    'children:[notices,(0,react_jsx_runtime.jsx)(ServerDetail,{initial:open===void 0||raw===void 0?emptyDraft()',
    'children:[notices,agEditor?.intro,(0,react_jsx_runtime.jsx)(ServerDetail,{initial:open===void 0||raw===void 0?agEditor?.draft??emptyDraft()'
  )
  return replace(source, 'onSave},open?.id??``)', 'onSave},open?.id??view.agPreset??``)')
}

export function connectorTab(source, replace) {
  source = remoteConnectorForm(source, replace)
  // Both shortcuts open the same unsaved native form. Installing or enabling
  // the official connector remains a separate action.
  const options =
    'const agReview=service=>ag&&(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button,{' +
    'variant:"outline",size:"sm",onClick:()=>openPage("ag:"+service),children:' +
    '(service==="notion"?"Notion":"Plaud")+(globalThis.document?.documentElement?.dataset?.agLocale==="zh"?" · 检查 MCP 配置":" · Review MCP entries")});'
  const opened = 'if(opened!==void 0)return(0,react_jsx_runtime.jsx)(`section`,'
  source = replace(source, opened, options + opened.replace('.jsx)', '.jsxs)'))
  const detail =
    'children:(0,react_jsx_runtime.jsx)(ConnectorPage,{connector:opened,icon:ICONS[opened.id],status:state.connectors[opened.packageName],version,language,t,install,openPackage})'
  source = replace(
    source,
    detail,
    'children:[' + detail.slice(9) + ',opened.id==="notion"&&agReview("notion")]'
  )
  const customActions = 'children:props.renderSlot(`connectors.actions`,{setView:setCustomView})'
  source = replace(
    source,
    customActions,
    'children:[agReview("notion"),agReview("plaud"),' + customActions.slice(9) + ']'
  )
  const declaration = 'function ConnectorsTab(props){'
  source = replace(source, declaration, connectorIssue + '\n' + agToggle + '\n' + declaration)
  source = replace(
    source,
    'this.patch({failed:packageName});',
    'this.patch({failed:packageName,agCode:answer.ok?answer.value.error?.code:answer.error?.code});'
  )
  source = replace(
    source,
    'children:t(`switchFailed`,{name:t(`${failed.id}.title`)})',
    'children:t(`${failed.id}.title`) + " · " + connectorIssue(ag?.conflict?.(failed.packageName)?"conflict":state.agCode)'
  )
  source = serverRestart(source, replace)
  source = observeSwitch(source, replace, 'answer', 'packageName', 'enabled')
  // Reset the saved switch too. Ignore the old connection's late writes.
  const start = 'async setEnabled(packageName,enabled){'
  source = replace(source, start, start + 'const agGeneration=this.agGeneration;')
  source = replace(
    source,
    'if(this.disposed)return;if(!answer.ok||answer.value.application===`failed`)',
    'if(this.disposed||agGeneration!==this.agGeneration)return;if(!answer.ok||answer.value.application===`failed`)'
  )
  const settled = 'this.patch({busy:this.store.getSnapshot().busy.filter(name=>name!==packageName)})'
  source = replace(source, settled, 'if(agGeneration===this.agGeneration)' + settled)
  source = replace(
    source,
    'this.patch({status:`error`});return}const bundles=',
    'this.patch({status:`error`,connectors:{}});return}const bundles='
  )
  source = replace(
    source,
    'ctx.on(`connection/reset`,()=>{controller.changed()})',
    'ctx.on(`connection/reset`,()=>{controller.agGeneration={};controller.patch({connectors:{},busy:[],failed:null});controller.changed()})'
  )
  const face = 'hooks:{connectors:this.store,locale:this.ctx.locale},'
  source = replace(source, face, face + 'agStatus:()=>this.ctx.get("agConnectorStatus"),')
  const tab = 'const state=props.useConnectors(snapshot=>snapshot);'
  source = replace(
    source,
    tab,
    tab +
      'const ag=props.agStatus();react.useSyncExternalStore(ag?.subscribe??(()=>()=>{}),ag?.getSnapshot??(()=>0));'
  )
  const busy = 'busy:state.busy.includes(connector.packageName),'
  source = replace(source, busy, busy + 'ag,')
  source = replace(source, 'function ConnectorRow({connector,', 'function ConnectorRow({ag,connector,')
  const description =
    'className:ConnectorsTab_module_css_default.description,children:t(`${id}.description`)})'
  return replace(
    source,
    description,
    description +
      ',installed&&ag&&(0,react_jsx_runtime.jsx)("span",{role:"status",className:ConnectorsTab_module_css_default.notice,children:ag.label(packageName,status===`enabled`)})'
  )
}

// Applied to the pinned dsh-client-ui-plugin-manager client after the
// connector navigation hook. Every anchor must match exactly once.
// View metadata only. The host still validates the exact approved package,
// version and provenance. Never classify a third-party package by its title.
export function managedPackage(pkg) {
  if (!pkg.official && !pkg.agBuiltIn) return pkg
  return {
    ...pkg,
    agManaged: true,
    update: undefined,
    rows: pkg.rows.map(row => ({ ...row, agManaged: true }))
  }
}

export function managedTitle(name) {
  return String(name)
    .replace(/^@deepseek-ai\/dsh-/, '')
    .replace(/^(client-ui|host)-/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b[a-z]/g, c => c.toUpperCase())
}

function managedPackages(source, replace) {
  const marker = 'function packageText(pkg,resolveText){'
  const ui = '_deepseek_ai_dsh_client_ui_primitives_client'
  const jsx = '(0,react_jsx_runtime.jsx)'
  const cls = 'PluginManagerPage_module_css_default'
  source = replace(source, marker, managedPackage + '\n' + managedTitle + '\n' + marker)
  const detailName = jsx + '(`p`,{className:' + cls + '.detailName,children:' + jsx + '(`code`,{'
  const packageName = detailName + '"data-plugin-name":true,children:pkg.name})})'
  const rowName = detailName + 'children:row.moduleName})})'
  const incoming = 'return{resolveText,hooks:{pluginManager:this.store,'
  const choose = 'function PackageDetail({pkg,'
  const scope = 'const agManaged=!!pkg.agManaged;'
  for (const [from, to] of [
    [
      incoming,
      'return{resolveText,agService:()=>this.ctx.get("agConnectorStatus"),hooks:{pluginManager:this.store,'
    ],
    ['(PackageDetail,{pkg:openPkg,t,', '(PackageDetail,{pkg:openPkg,ag:props.agService?.(),t,'],
    [choose, choose + 'ag,'],
    [
      'pkg.meta?.title===void 0?pkg.name:',
      'pkg.meta?.title===void 0?pkg.agManaged?managedTitle(pkg.name):pkg.name:'
    ],
    [
      'row.meta?.title===void 0?row.moduleName:',
      'row.meta?.title===void 0?row.agManaged?managedTitle(row.moduleName):row.moduleName:'
    ],
    ['beta:EXPERIMENTAL_BUNDLES.has(pkg.name)', 'beta:!pkg.agManaged&&EXPERIMENTAL_BUNDLES.has(pkg.name)'],
    ['function updateAvailable(pkg){', 'function updateAvailable(pkg){if(pkg.agManaged)return false;'],
    [
      'update:packageName=>{const pkg=this.getSnapshot().packages.find(pkg=>pkg.name===packageName);',
      'update:packageName=>{const pkg=this.getSnapshot().packages.find(pkg=>pkg.name===packageName);if(pkg?.agManaged)return;'
    ],
    [
      'openUpdateDialog(packageName,from,to,source){',
      'openUpdateDialog(packageName,from,to,source){if(this.getSnapshot().packages.some(p=>p.name===packageName&&p.agManaged))return;'
    ],
    [
      'checkVersions(packageName){const inFlight=',
      'checkVersions(packageName){if(this.getSnapshot().packages.some(p=>p.name===packageName&&p.agManaged))return;const inFlight='
    ],
    ['const newer=versionUpdate(versions);', scope + 'const newer=agManaged?void 0:versionUpdate(versions);'],
    [
      'newer:versionUpdate(state.versions[pkg.name])',
      'newer:pkg.agManaged?void 0:versionUpdate(state.versions[pkg.name])'
    ],
    [
      '.detailTitle,children:title}),pkg.version===void 0?',
      '.detailTitle,children:title}),agManaged||pkg.version===void 0?'
    ],
    [
      packageName,
      'agManaged?' +
        jsx +
        '("p",{className:' +
        cls +
        '.detailName,children:globalThis.document?.documentElement?.dataset?.agLocale==="zh"?"由 AG 管理兼容性":"Compatibility managed by AG"}):' +
        packageName +
        ',ag&&pkg.official&&pkg.name==="@deepseek-ai/dsh-notion"&&' +
        jsx +
        '(' +
        ui +
        '.Button,{variant:"outline",size:"sm",disabled:busy,onClick:()=>ag.openMcp("notion"),children:globalThis.document?.documentElement?.dataset?.agLocale==="zh"?"检查 Notion MCP 配置":"Review Notion MCP entries"})'
    ],
    [rowName, 'row.agManaged?null:' + rowName],
    ['rowTitle===row.rowId?null:', 'row.agManaged||rowTitle===row.rowId?null:'],
    ['title===row.rowId?null:', 'row.agManaged||title===row.rowId?null:'],
    ['title===row.moduleName?null:', 'row.agManaged||title===row.moduleName?null:'],
    [
      jsx + '(VersionSection,{pkg,check:agDisplay(versions)',
      'agManaged?null:' + jsx + '(VersionSection,{pkg,check:agDisplay(versions)'
    ],
    [
      jsx + '(SourceSection,{pkg:agDisplay(pkg),t})',
      'agManaged?null:' + jsx + '(SourceSection,{pkg:agDisplay(pkg),t})'
    ],
    [
      'function RuntimeError({error,t}){error=agDiagnostic(error);',
      'function RuntimeError({error,t}){error=agDiagnostic(error);if(typeof error==="string"&&error.includes(\'mcp-manager: server "notion" is already configured or registered\'))error=connectorIssue("conflict");'
    ],
    [
      'function noticeText(notice,t){',
      'function noticeText(notice,t){if(notice.kind==="failed"&&notice.action==="enable"&&notice.packageName==="@deepseek-ai/dsh-notion")return connectorIssue(notice.error?.code);'
    ]
  ])
    source = replace(source, from, to)
  return source
}

export function pluginState(source, replace, forced = forcedRows(), copy = disclosures) {
  source = pluginPresentation(source, replace)
  const declaration = 'function PluginManagerPage(props){'
  source = replace(source, declaration, connectorIssue + '\n' + agToggle + '\n' + declaration)
  source = managedPackages(source, replace)
  source = observeSwitch(source, replace, 'result', 'packageName', 'enabled')
  source = observeSwitch(source, replace, 'result', 'name', 'true')
  const read = 'const[bundles,plugins]=await Promise.all(['
  source = replace(source, read, 'const agRead=this.ctx.get("agConnectorStatus")?.inventory();' + read)
  const ready = 'this.hasCachedInventory=true;this.patch({status:`ready`'
  source = replace(source, ready, 'agRead?.(bundles.value,plugins.value);' + ready)
  const ui = '_deepseek_ai_dsh_client_ui_primitives_client'
  const css = 'PluginManagerPage_module_css_default'
  const view = 'function packageView(bundle,plugins){'
  source = replace(
    source,
    view,
    'function packageView(bundle,plugins){return managedPackage((' +
      builtInView +
      ')(agNativePackageView(bundle,plugins),plugins,' +
      JSON.stringify(forced) +
      '))}function agNativePackageView(bundle,plugins){'
  )
  const status = 'function packageStatus(pkg){'
  source = replace(
    source,
    status,
    status + 'if(pkg.agBuiltIn)return pkg.rows.some(row=>row.phase==="failed")?"problem":"running";'
  )
  const toggle = 'function EnableSwitch({pkg,title,t,busy,onSetEnabled}){'
  source = replace(
    source,
    toggle,
    toggle + 'if(pkg.agBuiltIn)return(' + builtInLabel + ')(title,react_jsx_runtime,' + css + ');'
  )
  source = replace(
    source,
    'function ConfirmDialog({name,t,onConfirm,onCancel}){',
    'const AG_DISCLOSURES=' + JSON.stringify(copy) + ';function ConfirmDialog({name,t,onConfirm,onCancel}){'
  )
  // One switch path serves both the cards and a bundle's page. Switching
  // off, installs and the plugin_manager tool keep their native flow.
  source = replace(
    source,
    'const setBundleEnabled=(0,react.useCallback)((name,enabled)=>{setActivation(enabled?name:null);props.setEnabled(name,enabled)},[props]);',
    'const[agDisclosure,setAgDisclosure]=(0,react.useState)(null);' +
      'const setBundleEnabled=(0,react.useCallback)((name,enabled)=>{if(enabled&&Object.hasOwn(AG_DISCLOSURES,name)){setAgDisclosure(name);return}setActivation(enabled?name:null);props.setEnabled(name,enabled)},[props]);' +
      'const agConfirmDisclosure=(0,react.useCallback)(()=>{if(agDisclosure===null)return;setAgDisclosure(null);setActivation(agDisclosure);props.setEnabled(agDisclosure,true)},[agDisclosure,props]);'
  )
  const dialog = 'state.confirm===null?null:(0,react_jsx_runtime.jsx)(ConfirmDialog,{'
  return replace(
    source,
    dialog,
    'agDisclosure===null?null:(' +
      disclosureDialog +
      ')(AG_DISCLOSURES[agDisclosure],packageText(state.packages.find(pkg=>pkg.name===agDisclosure)??{name:agDisclosure},resolveText).title,agConfirmDisclosure,()=>{setAgDisclosure(null)},react_jsx_runtime,' +
      ui +
      '),' +
      dialog
  )
}

// Applied to the pinned dsh-client-ui-plugin-recommendations client. A
// model-proposed card is the other way to switch a bundle on. Its body has
// no live inventory, so a built-in is the package the overlay forces by
// name; the Plugins page test pins that this equals the bundle's rows.
// The decision and the diagnostic are one outcome. Prefer the live, matched
// connector registration failure over a generic saved switch status.
function connectorCard(source, replace) {
  const body = 'function PluginCardBody({'
  source = replace(source, body, connectorIssue + '\n' + body + 'agService,')
  const services = 'const services={catalog,'
  source = replace(source, services, services + 'agService:()=>ctx.get("agConnectorStatus"),')
  const phase = 'const phase=decision?.phase;'
  source = replace(
    source,
    phase,
    phase +
      'const ag=agService?.();const agNotion=name==="@deepseek-ai/dsh-notion"&&!!ag;' +
      'react.useSyncExternalStore(ag?.subscribe??(()=>()=>{}),ag?.getSnapshot??(()=>0));' +
      'const agLock=react.useRef(false);const agConflict=agNotion&&ag.conflict(name);' +
      'react.useEffect(()=>{if(agNotion&&phase!==`dismissed`)void ag.inspect()},[ag,agNotion,phase,attempt]);'
  )
  const run = 'const run=(0,react.useCallback)(async verb=>{'
  source = replace(source, run, run + 'if(agLock.current)return;agLock.current=true;')
  source = replace(
    source,
    'const result=await act(verb);',
    'const result=verb!=="dismiss"&&ag?.exclusive?await ag.exclusive(name,()=>act(verb),()=>null):await act(verb);if(result===null)return;'
  )
  source = replace(
    source,
    'finally{setPending(void 0);setAttempt(value=>value+1)}},[act]);',
    'finally{agLock.current=false;setPending(void 0);setAttempt(value=>value+1)}},[act,ag,name]);'
  )
  const status = 'status!==void 0&&!connect&&'
  source = replace(source, status, '!agConflict&&!agReason&&!lookupProblem&&!error&&' + status)
  const failure = 'const failure=phase===`failed`?failureKey(data,installable):void 0;'
  source = replace(
    source,
    failure,
    failure +
      'const agReason=agConflict?connectorIssue("conflict"):phase==="failed"&&!installable?connectorIssue(data.errorCode):' +
      'failure==="version-error"&&!builds?t(failure):void 0;'
  )
  source = replace(
    source,
    'failure!==void 0&&(0,react_jsx_runtime.jsx)(`p`,{role:`alert`,className:Card_module_css_default.status,children:t(failure)})',
    'agReason&&!lookupProblem&&!error&&(0,react_jsx_runtime.jsx)(`p`,{role:`alert`,className:Card_module_css_default.status,children:agReason})'
  )
  source = replace(source, 'offered&&error!==void 0&&', 'offered&&!lookupProblem&&error!==void 0&&')
  source = replace(source, 'const busy=pending!==void 0;', 'const busy=pending!==void 0||!!ag?.busy?.(name);')
  source = replace(
    source,
    'const connect=available?.connector===true&&',
    'const connect=!agConflict&&available?.connector===true&&'
  )
  const footer = 'offered&&(0,react_jsx_runtime.jsxs)(`footer`,'
  source = replace(
    source,
    footer,
    'agNotion&&phase!=="dismissed"&&(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button,{' +
      'variant:"outline",size:"sm",disabled:busy,onClick:()=>ag.openMcp("notion"),' +
      'children:globalThis.document?.documentElement?.dataset?.agLocale==="zh"?"检查 Notion MCP 配置":"Review Notion MCP entries"}),' +
      footer
  )
  return source
}

export function recommendationState(source, replace, forced = forcedRows(), copy = disclosures) {
  const ui = '_deepseek_ai_dsh_client_ui_primitives_client'
  const css = 'Card_module_css_default'
  const body = 'function PluginCardBody({'
  source = replace(
    source,
    body,
    'const AG_DISCLOSURES=' +
      JSON.stringify(copy) +
      ';const AG_BUILT_IN=' +
      JSON.stringify([...new Set(forced.map(row => row.name))]) +
      ';' +
      body
  )
  const run = 'const run=(0,react.useCallback)(async verb=>{'
  source = replace(source, run, 'const[agDisclosure,setAgDisclosure]=(0,react.useState)(false);' + run)
  // A recorded decision keeps its native outcome.
  source = replace(
    source,
    'const status=phase===void 0?available?.enabled?`already-enabled`:void 0:statusKey(phase,data,installable);const offered=!settled&&available?.enabled!==true;',
    'const agBuiltIn=phase===void 0&&available!==void 0&&AG_BUILT_IN.includes(name);const status=agBuiltIn?void 0:phase===void 0?available?.enabled?`already-enabled`:void 0:statusKey(phase,data,installable);const offered=!agBuiltIn&&!settled&&available?.enabled!==true;'
  )
  const statusLine =
    'status!==void 0&&!connect&&(0,react_jsx_runtime.jsx)(`p`,{role:`status`,className:' +
    css +
    '.status,children:t(status)})'
  source = replace(
    source,
    statusLine,
    'agBuiltIn&&(0,react_jsx_runtime.jsx)("p",{role:"status",className:' +
      css +
      '.status,"data-ag-builtin":"",children:(' +
      builtInNote +
      ')()}),' +
      statusLine
  )
  source = replace(
    source,
    'enable&&(0,react_jsx_runtime.jsx)(PrimaryAction,{verb:primary,busy,loading,installable,pending,phase,run,t})',
    'enable&&(0,react_jsx_runtime.jsx)(PrimaryAction,{verb:primary,busy,loading,installable,pending,phase,run:primary===`enable`&&Object.hasOwn(AG_DISCLOSURES,name)?()=>{setAgDisclosure(true)}:run,t})'
  )
  source = connectorCard(source, replace)
  const tail = '(0,react_jsx_runtime.jsx)(ConnectAction,{name,openDetails,t})})]})]})]})}'
  return replace(
    source,
    tail,
    '(0,react_jsx_runtime.jsx)(ConnectAction,{name,openDetails,t})})]})]}),agDisclosure&&Object.hasOwn(AG_DISCLOSURES,name)?(' +
      disclosureDialog +
      ')(AG_DISCLOSURES[name],title,()=>{setAgDisclosure(false);run(`enable`)},()=>{setAgDisclosure(false)},react_jsx_runtime,' +
      ui +
      '):null]})}'
  )
}

// Upstream text of the recovery card's hint, then AG's. The card is where
// each continued session is approved, so it states the charge there; the
// unsettled hint no longer implies that continuing is otherwise automatic.
export const recoveryHints = {
  'ask.hint.settled': {
    en: [
      'The model in each continued session is told about the restart.',
      'Nothing continues until you choose. Each session you continue starts a new turn with model requests that may be charged, and its model is told about the restart.'
    ],
    zh: [
      '继续时会告知模型发生过重启',
      '你选择之前不会继续。每个继续的会话都会开始新的回合并产生模型请求，可能计费；模型会得知发生过重启。'
    ]
  },
  'ask.hint.unsettled': {
    en: [
      'The app quit soon after it last started, so sessions were not continued automatically. Choose which to continue.',
      'The app quit soon after it last started. Nothing continues until you choose, and each session you continue makes model requests that may be charged.'
    ],
    zh: [
      '上次启动后很快就退出了，因此没有自动继续会话。请选择要继续的会话',
      '上次启动后很快就退出了。你选择之前不会继续，每个继续的会话都会产生模型请求，可能计费。'
    ]
  }
}

// Applied to the pinned dsh-session-auto-resume client, whose dictionaries
// hold each hint once per language. Only AG's two languages are reviewed;
// other native language packs keep the upstream text.
export function recoveryState(source, replace) {
  for (const [key, languages] of Object.entries(recoveryHints))
    for (const [from, to] of Object.values(languages))
      source = replace(source, '"' + key + '":`' + from + '`', '"' + key + '":`' + to + '`')
  return recoveryClient(source, replace)
}
