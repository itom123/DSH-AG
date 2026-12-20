// policy.mjs: the reviewed description of what AG Desktop changes on top of the stock DeepSeek Harness (DSH).
// Data only: no I/O and no imports. dsh-parity.mjs audits against defaultPolicy(target) unless --policy is given,
// and never reads its expectations from the build. Change this file only after reviewing the build change it
// describes (README.md, "Re-pinning after an intended change").
//
// At 17f0ee543, re-rendered 92 text changes for each target from matching historical development
// and production inputs checked against the locked store indices. A fresh install is still required.
// Native builds and full comparisons on both targets remain separate gates. Earlier baseline provenance:
//   * desktop/ at 9a561d258 (engine @deepseek-ai/dsh 0.3.0-rc.1, AG Desktop 0.8.0). The added
//     qa:cross-screens script changes the install fingerprint even though the dependencies are unchanged.
//   * stockSha: sha256 of the file in a stock install made from desktop/package.json and pnpm-lock.yaml, each one
//     also matched (sha512) against the pnpm store index of the tarball the lockfile locks;
//   * agSha: sha256 of the reviewed AG rendering, made by applying the build's own transform of that source to the
//     verified stock file in a scratch copy and compared with a separately derived Windows fixture. Client receipts,
//     guides and plugin descriptions render identically on both targets (checked by rendering again with
//     process.platform set to darwin/arm64); the two voice clients render per target ("macOS" where Windows builds
//     write "Windows").
//   * The darwin-arm64 values were derived from the build scripts, not observed on a Mac build: treat the first
//     Apple silicon audit as calibration.

export const POLICY_SCHEMA = 'dsh-parity-policy/3'
export const ENGINE_RELEASE = '0.3.0-rc.1'
const NS = '@deepseek-ai/'
const COMPACTION = Object.freeze({ thresholdRatio: 0.8, headroomTokens: 0, maxTokens: 4096 })

// Client modules AG patches (ui-copy.mjs receipts, then workbench-ui.mjs supportEntries, in staging order).
// has = fragments the AG file must contain; gone = upstream fragments the AG file must no longer contain.
// Exact queries alone. The unfound-command path has no native handler and must refuse a status request.
const GOAL_GUARDS = [
  String.raw`const match = /^\/(\S+)\s+(status|stop)$/u.exec(line.trim())`,
  'if (!match) return line',
  'const current = nativeGoal?.(name)',
  "if (name !== 'goal' && name !== '目标' && !current) return line",
  "if (action === 'stop')",
  'Goal unchanged. Use /goal pause to pause it.',
  'if (current !== name || !sourceAvailable?.())',
  'Goal status is unavailable in this session. Check the current preset.',
  "return '/' + name"
]
// DSH owns plugin approval, resolution and installation. The Host and client
// share the same bounded output filter, including the final empty event.
const RETIRED_PLUGIN_HOOKS = [
  'ag-source-v1', 'agSourceBound', 'agApproval', 'agResolvePlan', 'agInstallPlan',
  'agReplaceBundle', 'agReviewInstall', 'agReview:', 'agApproved:', 'agConnector:true'
]
const PLUGIN_OUTPUT = [
  "return agPrivate(value) ? '…' : value",
  '([key, item]) => [agDiagnostic(key), agDisplay(item)]',
  "ready += (hidden || agPrivate(pending) ? '…' : pending) + newline",
  'if (open.size > 1 || pending.length + end - start > 8192) hidden = true',
  "if (final && open.size) flush('')",
  'const lines = jobs.get(chunk.jobId) ?? agOutputLines()',
  'if (final) jobs.delete(chunk.jobId)\n  else jobs.set(chunk.jobId, lines)',
  'const text = lines(chunk.text, chunk.stream, final)',
  'return { ...chunk, argv: chunk.argv.map(agDiagnostic), cwd: agDiagnostic(chunk.cwd), text }'
]
// Permission settings and /permission render in independent native factories.
const APPROVAL_GLYPHS = [
  '"strokeMiterlimit":2.5,"strokeLinecap":"square","strokeLinejoin":"miter"',
  '"data-ag-approval":entry.key, "data-ag-vi":entry.vi',
  'children:entry.solid?[outline,react_jsx_runtime.jsx("path",{d:entry.solid,fill:"currentColor",stroke:"none"})]:outline',
  '"workspace-write":{"key":"workspace","vi":"VI-00542"',
  '"always-ask":{"key":"ask","vi":"VI-00543"'
]
const CLIENT_RECEIPTS = [
  {
    pkg: 'dsh-client-ui-chat',
    stock: 'e5d7810390247698b94119560f46708b095d2c3901925c7118b583634f322e7a',
    ag: 'f69a9ec21e7d7ccd7ca981a919a1ee24835f382b0c8688256a5a0f507e677106',
    has: [
      '"chat.deepDiving":`Algorithmic Gobling`', '"chat.deepDivingFor":`Algorithmic Gobling for {duration} ···`',
      '"chat.deepDiving":`算法哥布林工作中`', '"chat.deepDivingFor":`算法哥布林工作中，用时 {duration} ···`',
      // Shared staged client. The strict employee checks retain both personal fallbacks.
      "...(globalThis.__AG_PRODUCT__?.employee===true?{\"message.failure.auth\":\"Model access denied. Refresh the model list or check Device and quota.\"}:{\"message.failure.auth\":`Model access denied. Check your group access in AG_> Account. If the group is paused, resume it under Devices and keys.`})",
      "...(globalThis.__AG_PRODUCT__?.employee===true?{\"message.failure.auth\":\"模型请求被拒绝。请刷新模型目录，或查看「设备与额度」。\"}:{\"message.failure.auth\":`模型请求被拒绝。请在「AG_> 账户」核对分组权限。如果分组已暂停，可在「设备与密钥」中恢复。`})",
      "\"agEmployeeUsageNote\":\"Auto review usage is unavailable here and excluded from main model totals. Context shows how full the window is. Check shared usage in Device and quota. Accepted requests may count even if they fail or stop.\",\"agUsageNote\":\"Main model totals exclude Auto review. Context shows how full the window is. The service determines charges and may bill accepted requests even if they fail or stop.\"",
      "\"agEmployeeUsageNote\":\"主模型用量不含自动审查。此处无法查看自动审查用量。上下文显示窗口占用。共享用量请查看「设备与额度」。已受理的请求即使失败或中止也可能计入额度。\",\"agUsageNote\":\"主模型用量不含自动审查。上下文显示窗口占用。费用以服务端为准，已受理的请求即使失败或中止也可能计费。\"",
      "if (api?.employee === true) return () => {}\n    const off = api?.onReviewUsage?.(({ session, tokens }) => {",
      "t(globalThis.__AG_PRODUCT__?.employee === true ? 'agEmployeeUsageNote' : 'agUsageNote')",
      '"message.failure.auth":`Model access denied. Check your group access in AG_> Account. If the group is paused, resume it under Devices and keys.`',
      '"message.failure.auth":`模型请求被拒绝。请在「AG_> 账户」核对分组权限。如果分组已暂停，可在「设备与密钥」中恢复。`',
      'Turns {turns} · Steps {steps}', 'function mediaPath(path, windows)',
      'const AgTurnActivity=(function createTurnActivity(React, jsx, className, path)',
      "document.addEventListener('visibilitychange', notify)",
      "return () => document.removeEventListener('visibilitychange', notify)",
      "'data-ag-activity': hidden ? 'hidden' : paused ? 'paused' : 'running'",
      '(AgTurnActivity,{paused}),(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.TextShimmer,{active:false,className:ChatView_module_css_default.runningText,children:label}',
      'function reviewUsageStore(', 'data-ag-usage-note', 'useAgReviews(rows=>rows.get(agSession))',
      'Main model · session', '主模型 · 本会话', 'Main model · turn', '主模型 · 本轮',
      'Auto review · since page load', '自动审查 · 本次加载后'
    ],
    gone: [
      '"message.failure.auth":`API key is invalid`', '"message.failure.auth":`API 密钥无效`',
      'function RunningWhaleTail()',
      '(RunningWhaleTail,{}),(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.TextShimmer,{active:!holding',
      '{turns} turns {steps} steps',
      '"stats.dialog.usageTitle":`Token usage`', '"stats.dialog.usageTitle":`Token 用量`',
      '"message.turnUsage.consumed":`Usage {total}`', '"message.turnUsage.consumed":`用量 {total}`'
    ]
  },
  {
    // Always ask preset copy, plus the shared AG approval glyphs and menu semantics (approval-ui.mjs approvalUI).
    pkg: 'dsh-client-ui-permission-presets',
    stock: '95969e6f447b45d0254f04fc30204bee85a79dee15a258ef48783c3a0a7b998a',
    ag: 'ef716f357df0d8e4d14e8f9b55e3f0eb4474b23c878fb7357d50340306b08049',
    has: [
      'ui:{kind:`popupSelect`,agPermissionEpoch:()=>catalog.invalidations.getSnapshot().count,options:async session=>',
      '"preset.agAsk":"Always ask"',
      '"preset.agAsk":"每次询问"',
      '"preset.agAskDescription"',
      'if(value==="always-ask"&&t)return t("preset.agAsk");',
      'if(option.value==="always-ask")return t("preset.agAskDescription");',
      'function agModeGlyph(id)', ...APPROVAL_GLYPHS,
      'return agModeGlyph(value)??permissionGlyphs.get(value)?.[surface]',
      '"data-ag-permission-trigger":"composer","aria-haspopup":"menu","aria-expanded":open,',
      '"data-ag-permission-trigger":"settings",children:[agModeGlyph(state.currentValue),label,',
      'listClassName:"ag-approval-menu"',
      '"aria-haspopup":"menu","aria-expanded":open,',
      'icon:agModeGlyph(option.id)',
      'children:[agModeGlyph(state.currentValue),label,',
      '{detail:optionDescription(option,t)}'
    ],
    gone: ['ui:{kind:`popupSelect`,options:async session=>', 'return permissionGlyphs.get(value)?.[surface]', '{detail:option.description}']
  },
  {
    // The /permission glyph plus the F9 command gate before the remote execute call. The gate and composer
    // restore the same admission ledger, including after navigation (workbench-ui.mjs realmLedger).
    pkg: 'dsh-client-ui-commands',
    stock: '9ec3e252edff9dd2555b740c69997752576389297683b40db33739f1e00c4e95',
    ag: 'b2ee11f0b5188af28b8b6c2fc2975fb0f83fe8ea7b02f57b65add725a60cb2cb',
    has: [
      'const agStar=(function useFavouriteControl(react, item)',
      "'aria-keyshortcuts': 'Alt+Shift+F'", "'aria-pressed': item.starred",
      "onKeyDown:agView&&!state.error?ev=>{if(agStar.key(ev))return;if(agQuote&&!agInput.composing(ev)&&pageModelQuote(ev,ev.currentTarget))return;",
      "function pageModelQuote(event, card) {",
      "(event.key !== 'PageUp' && event.key !== 'PageDown') ||",
      "event.isComposing ||\n    event.nativeEvent?.isComposing ||\n    event.keyCode === 229 ||\n    event.nativeEvent?.keyCode === 229",
      "if (!note || !note.clientHeight || note.scrollHeight <= note.clientHeight) return false",
      "const step = Number.parseFloat(line) || Math.max(1, Math.floor(note.clientHeight * 0.7))",
      "note.scrollTop = Math.max(0, Math.min(next, note.scrollHeight - note.clientHeight))\n  event.preventDefault()\n  event.stopPropagation()",
      "pageModelQuote(ev,ev.currentTarget))return;onKeyDown(ev)}:onKeyDown,children:[agTitles?.title,!state.error&&agStar.button,(0,react_jsx_runtime.jsx)(`input`,{ref:searchRef,\"aria-description\":!state.error&&agQuote||void 0",
      "agQuote&&!state.error&&(0,react_jsx_runtime.jsx)(ModelRate,{react,children:(0,react_jsx_runtime.jsx)(\"div\",{role:\"note\",className:\"ag-model-quote\",\"aria-keyshortcuts\":\"PageUp PageDown\",title:agQuote,children:agQuote})},JSON.stringify([rows[state.active].id,agQuote]))",
      // /feedback with arguments skips the dialog. The menu must also name the session log.
      '"description.feedback":`在会话日志中记录反馈`',
      '"description.feedback":`Add feedback to the session log`',
      'function agModeGlyph(id)', ...APPROVAL_GLYPHS,
      'state.command==="permission"?agModeGlyph(option.id):null,',
      // /model observes a scoped snapshot without changing the native filtered indices.
      'const agView=state.command==="model"?state.options.agView:null;',
      'react.useEffect(()=>agView?.subscribe(()=>agChange(n=>n+1)),[agView]);',
      '"data-ag-model-popup":agTitles?"":void 0,',
      'children:agView?.detached?null:(agTitles?.list??(items=>items))(',
      '"data-model-id":option.agModelId,"aria-disabled":agView?.issue(option)?true:void 0,',
      '[option.label,option.agModelId]:[option.label],substring:[option.detail]',
      'agQuote&&!state.error&&(0,react_jsx_runtime.jsx)(ModelRate,{react,children:(0,react_jsx_runtime.jsx)("div",{role:"note",className:"ag-model-quote",',
      // Bind the opening, user selection and actual permission result before consuming the draft.
      'if(name==="permission"&&ui.agPermissionEpoch)return (function openPermission(',
      ')(this,this.popupFor(actx),ui,session,segment,builtinCommandName);this.popupFor(actx).open(name,ui,session,segment)',
      'runtime.sessions().binding(id) !== binding', 'binding.session === session',
      'runtime.scopeFor(id) === ctx', 'runtime.sessions().subagentAddress(id) === undefined',
      'runtime.directory.entry(id).epoch === epoch', "runtime.directory.resolve(id, 'permission') === desc",
      "builtinCommandName(desc) === 'permission'", "!runtime.live.contributions.get('permission')?.available(context)",
      "runtime.live.decorations.get('permission') === decoration", 'decoration?.ui === ui',
      'ui.agPermissionEpoch() === catalog', "session.projections.faceOf('permissions') === face",
      'face.getSnapshot()?.currentValue === value', 'if (popup.binding?.spec !== spec) return false',
      'if (valid()) return true\n      const state = popup.state.getSnapshot()',
      "runtime.noticeFor(id, 'error', state.error)\n      popup.dismiss({ focusComposer: true })",
      "if (spec.agCurrent()) return runtime.execute(context, '/permission ' + option.id, [], undefined,",
      '{ preset: option.id, check: spec.agCurrent, signal: popup.binding.abort.signal }',
      'if (!popup.state.getSnapshot().submitting ||\n        (wholeLine && (!face.getSnapshot()?.currentValue || !valid(true)))) spec.agCurrent()',
      'connection !== runtime.ctx.get(\'connection\')?.generation || generation !== connection?.getSnapshot()?.id',
      'if (!valid()) return\n  const argument = (function permissionArgument(ctx, segment)',
      "if (segment.via !== 'menu') return",
      'const { span } = segment\n  const { draftRev } = span',
      "state?.phase !== 'plain' ||\n    state.attachmentIds.length ||\n    state.occurrences.length ||\n    draft?.text !== state.draft ||",
      'draft.command ||\n    draft.quotes?.length ||\n    input.agSlashEnd',
      // Only the picked row can claim a preset. Preserve DSH offsets, including the caret inside a literal prefix.
      'const match = /^([\\t\\p{Zs}]*)(\\/\\S*)[\\t\\p{Zs}]+(\\S+)[\\t\\p{Zs}]*$/u.exec(state.draft)',
      'if (!match || span.start !== match[1].length || draftRev !== state.draftRev) return',
      'const trigger = match[2].toLowerCase()',
      "const literal = '/permission'.startsWith(trigger) || '/权限'.startsWith(trigger)",
      'const end = span.start + match[2].length',
      'if (span.end <= span.start || span.end > end || (span.end < end && !literal)) return',
      'if (!literal || span.end < end) {',
      "const controller = ctx.get('inputTriggers')?.sessionOf?.(ctx)\n    const menu = controller?.menu?.getSnapshot()",
      "const commands = menu?.groups.find(group => group.source === 'command')\n    const hit = controller?.hit",
      "if (\n      !menu?.open ||\n      commands?.status !== 'ready' ||\n      !commands.items.some(row => row.name === 'permission') ||",
      'hit?.span !== span ||\n      hit.query !== state.draft.slice(span.start + 1, span.end)\n    )\n      return',
      'preset: match[3],\n    span: { ...span, start: 0, end: state.draft.length }',
      "ctx.get('conversation')?.input?.for(ctx) === input &&\n        now.phase === 'plain' &&",
      'now.draftRev === draftRev &&\n        now.draft === state.draft &&\n        now.attachmentIds === state.attachmentIds',
      '(!wholeLine || wholeLine.current())',
      'if (!argument || !options.some(row => row.id === argument.preset)) return\n      wholeLine = argument',
      'const index = filterOptions(options, search).findIndex(row => row.id === argument.preset)\n      return index < 0 ? undefined : index',
      'options,active:(binding.command==="permission"?binding.spec.agInitial?.(options,current.search):undefined)??currentIndex(options,current.search),error:null',
      'agAccept(state, event) {\n      if (!wholeLine) return true\n      const now = popup.state.getSnapshot()',
      'if (!event) return now.options === state.options && now.search === state.search',
      'return !event.repeat && !event.nativeEvent?.repeat && now === state',
      'if (!valid(true)) {\n        popup.dismiss({ focusComposer: true })\n        return false',
      "if (outcome?.kind === 'success' && current === option.id && decoration.available(context))",
      'if (wholeLine) segment.span = wholeLine.span\n        return true',
      'popup.state.set({ ...popup.state.getSnapshot(), submitting: false, error: text })',
      'const agOutcome=await binding.spec.onSelect(option,binding.context);if(this.binding===binding&&binding.command==="permission"&&binding.spec.agFinish?.(option,agOutcome)===false)return',
      'this.directory.resetConnected();for(const p of this.live.popups.values)p.binding?.spec.agCurrent?.()',
      'this.directory.resetSession(sessionId);for(const p of this.live.popups.values)p.binding?.spec.agCurrent?.()',
      's.submitting||s.confirming!==null)return;if(this.binding?.spec.agCurrent?.()===false)return;const option=filterOptions(s.options,s.search)[index]',
      's.confirming===null||s.acknowledged===acknowledged)return;if(this.binding?.spec.agCurrent?.()===false)return;this.state.set({...s,acknowledged})',
      's.confirming===null||!s.acknowledged)return;if(this.binding?.spec.agCurrent?.()===false)return;await this.settle(binding,s.confirming)',
      'const agPicker=popup.binding?.spec.agCurrent;',
      'case`Enter`:ev.preventDefault();agPicker===popup.binding?.spec.agCurrent&&popup.binding?.spec.agAccept?.(state,ev)!==false&&popup.select(state.active)',
      'if(ev.shiftKey)popup.dismiss({focusComposer:true});else agPicker===popup.binding?.spec.agCurrent&&popup.binding?.spec.agAccept?.(state,ev)!==false&&popup.select(state.active)',
      '[popup,agPicker,agPicker&&state,rows.length,state.active,state.status]',
      'agPicker===popup.binding?.spec.agCurrent&&popup.binding?.spec.agAccept?.(state)!==false&&popup.select(index)',
      'agPicker===popup.binding?.spec.agCurrent&&popup.binding?.spec.agAccept?.(state)!==false&&popup.highlight(index)',
      // A second risk card can reuse both the picker and the option. Check the snapshot in all three closures.
      'const acknowledgeRisk=(0,react.useCallback)(value=>{agPicker===popup.binding?.spec.agCurrent&&(!agPicker||state===popup.state.getSnapshot())&&popup.acknowledge(value)},[popup,agPicker,agPicker&&state])',
      'const cancelRisk=(0,react.useCallback)(()=>{agPicker===popup.binding?.spec.agCurrent&&(!agPicker||state===popup.state.getSnapshot())&&popup.cancelConfirmation()},[popup,agPicker,agPicker&&state])',
      'const confirmRisk=(0,react.useCallback)(()=>{agPicker===popup.binding?.spec.agCurrent&&(!agPicker||state===popup.state.getSnapshot())&&popup.confirm()},[popup,agPicker,agPicker&&state])',
      'agReady:(s,signal)=>this.directory.ensureReady(s.sessionId,signal)',
      'agOwns:(s,n)=>this.directory.status(s.sessionId)!=="ready"||!!this.directory.resolve(s.sessionId,n)||!!this.live.contributions.get(n)?.available(s)',
      // Only a leading bare pick carries a live owner. A later Enter must still resolve the same command.
      'if(desc.input!==void 0)return{claim:this.leadingClaim(desc,pick.session,claimToken(desc,this.t))};return{text:"/"+name+" ",agBare:pick.position==="leading"?(function bareSelection(',
      ')(this,pick.session,desc):void 0}}matchSpace(',
      'if(list!==entry.commands)return [];for(const row of rows){row.agEpoch=entry.epoch;row.agOrigin=entry.agOrigin??={}}',
      'this.directory.entry(sessionId).agOrigin={};this.directory.resetSession(sessionId)',
      'if(this.directory.entry(pick.session.sessionId).agOrigin!==pick.candidate.agOrigin)return;',
      'const ready = runtime.directory.ensureReady(id, signal)\n      const epoch = entry.epoch\n      await ready',
      'if (contribution?.available(session) || decoration?.available(session)) fail()',
      'sessions.binding(id) !== binding', 'sessions.scope(id) !== scope', 'sessions.sessionOf(scope) !== owner',
      'sessions.subagentAddress(id) !== undefined', "runtime.ctx.get('commandUi')?.live !== runtime.live",
      "runtime.ctx.get('connection')?.generation !== connection", 'connected !== connection?.getSnapshot()',
      'generation !== runtime.live.agGeneration', 'entry !== runtime.directory.entry(id)',
      'origin !== entry.agOrigin', 'epoch !== entry.epoch',
      'runtime.live.contributions.get(name) !== contribution', 'runtime.live.decorations.get(name) !== decoration',
      'row.input !== undefined', 'row.definitionId !== definitionId', '(!identified && (row !== desc || picked !== epoch))',
      'check()\n      return runtime.execute(session, token, [], check)',
      'if(agInput.composing(ev)){ev.stopPropagation?.();return}switch(ev.key)',
      'event.nativeEvent?.keyCode === 229', 'ime.current.until = Date.now() + 10',
      'if (ime.current.active || event.nativeEvent?.isComposing) setPreedit(value)',
      'readOnly:state.submitting,...agInput.search',
      'this.live.agGeneration={};this.directory.resetConnected();for(const p of this.live.popups.values)p.dismiss()',
      'if(this.directory.entry(pick.session.sessionId).epoch!==pick.candidate.agEpoch)return;',
      'check=this.agGuard(session);await ready;signal.throwIfAborted();check();const desc=this.directory.resolve(',
      'owner === runtime.scopeFor(id)', 'entry.epoch === epoch',
      'runtime.directory.resolve(id, shown) === desc &&',
      '!runtime.live.contributions.get(shown)?.available(session)',
      'submit:async(args,_actx,attachments)=>{check(line+args,function goalControl(',
      'const preset=builtinCommandName(desc)==="permission"&&args.trim();return this.execute(session,line+args,attachments,undefined,preset?{preset,check,name:desc.name}:undefined)',
      'async execute(session,line,attachments=[],agCheck,agPermission){line=(function goalControl(line, nativeGoal, sourceAvailable)',
      ...GOAL_GUARDS,
      ')(line,name=>{const goal=this.directory.resolve(session.sessionId,name);return goal&&builtinCommandName(goal)==="goal"?goal.name:undefined},()=>this.ctx.get("inputTriggers")?.agSlashSources?.().some(s=>s.name==="command"));const agHeld=(function commandAdmission(',
      ')(session.sessionId,line,attachments,globalThis.__agAdmissions??=(function persistAdmissions(',
      'if(agHeld)return agHeld;if(agPermission)return (async function permissionResult(',
      'if (!binding || attachments.length) return failure',
      'if (check() === false || !owns() || !current()) return failure\n    const reply = await runtime.ctx.remote.commands.execute(id, line, attachments)',
      'const value = reply?.ok === true && reply.value',
      "if (!owns() || typeof value?.commandId !== 'string' || !value.commandId.trim() || !result) return failure",
      'const timer = setTimeout(finish, 1500)', 'const off = face.subscribe(() => {',
      "const applied = result.kind === 'success' && current() === preset",
      'runtime.notifyExecuted(id, choice.name, applied ? result : outcome)',
      'if (!owns() || (applied && current() !== preset)) return failure',
      '})(this,session,line,attachments,agPermission);agCheck?.();const result=await this.ctx.remote.commands.execute(session.sessionId,line,attachments)',
      'agCheck?.();this.notifyExecuted(session.sessionId,submittedCommandName(line),result.value.result)',
      'if(result.value.result.kind===`error`)',
      'reviewMatches(id, input)', 'draft?.editor !== editor.token', 'draft.token !== now.claim?.token'
    ],
    gone: [
      '"description.feedback":`发送关于当前会话的反馈`',
      '"description.feedback":`Record feedback about this session`',
      'async execute(session,line,attachments=[]){const result=await this.ctx.remote.commands.execute(',
      'submit:(args,_actx,attachments)=>this.execute(session,line+args,attachments)',
      'fuzzy:[option.label],substring:[option.detail]',
      'this.directory.invalidateAll()',
      'value:state.search,readOnly:state.submitting,onChange:ev=>{popup.setSearch(ev.currentTarget.value)}',
      'this.consumeVia(pick.session.sessionId,{via:`menu`,span:pick.span});this.runDetached(desc,pick.session,`/${name}`);return`handled`',
      'if(attachments.length>0&&result.value.result.kind===`error`)'
    ],
    // Preserve the original menu span, deliberate risk choice and final token guard exactly once in both copies.
    retained: [
      'this.invoke(name,decoration.ui,pick.session,{via:`menu`,span:pick.span});return`handled`',
      'if(option.confirmation!==void 0){this.state.set({...s,confirming:option,acknowledged:false,error:null});return}await this.settle(binding,option)',
      'acknowledged:state.acknowledged,onAcknowledgedChange:acknowledgeRisk,onCancel:cancelRisk,onConfirm:confirmRisk',
      'if(this.binding!==binding)return;this.deps.consume(binding.segment);this.binding=null;this.state.set(CLOSED)',
      'consume:segment=>binding.ctx.bail(binding.ctx,`slash/input-consume-token`,{guard:segment.via===`menu`?{kind:`span`,span:segment.span}:{kind:`bare-token`,token:segment.token}})===true'
    ]
  },
  {
    // Only saved "Always allow" choices change wording. Reconstruct both locales from stock,
    // including the unchanged "Ask again" labels for previously denied apps.
    pkg: 'dsh-cua',
    stock: '5e5f7af2274b4ba79a57236df418aed2f553d818cf99f5cae400684da62c4b2e',
    ag: 'e5e69a3062dcad658d20acca5fbac585d53492abca3e9fa75f91a84fe65284ce',
    exactReplacements: true,
    has: [
      'revoke:`Remove saved permission`',
      'revoked:`“Always allow” removed. Conversations that already have access can still use this app.`',
      'revoke:`移除已保存的权限`',
      'revoked:`已移除「始终允许」。已获授权的会话仍可使用此应用。`'
    ],
    gone: [
      'revoke:`Ask again`',
      'revoked:`Saved permission removed; future requests will ask again`',
      'revoke:`再次询问`',
      'revoked:`已移除已保存的权限，后续请求将再次询问`'
    ]
  },
  {
    // Web search and fetch: AG copy for Automatic, no DeepSeek guide, withdrawn and unavailable saved choices.
    pkg: 'dsh-client-ui-settings-web-search',
    stock: '074eac601bcb09534bc7556ecb7f0029c2c46c5ebf47a25233b7d080d29d68c2',
    ag: '14bbe43a189abde862fe9637e02f515fafa6f9e6db11b1221b04597ff61af720',
    has: [
      '"agAuto":"Automatic: no web search"',
      '"agAuto":"自动选择：不使用网页搜索"',
      'return(function webLabel(t, option, name)',
      '...(function webChoice(t, section, capability, described)',
      't(field===`searchProvider`?"agAuto":`providerAuto`)'
    ],
    gone: [
      'description:searchAuto?t(`searchAutoHint`)',
      'href:t(`searchGuideUrl`)',
      'return option.missing?t(`providerMissing`,{id:name}):name}'
    ]
  },
  {
    pkg: 'dsh-client-ui-model-selection',
    stock: 'c1a3808afce300a8829210d0e5fd0c29d56bee7febd2c5022bbbd36e9982668b',
    ag: '96fbfdbc661e8cc1d3a67d282381e559571963016110a06b39c9267f05b419c0',
    has: [
      "agQuote&&(0,react_jsx_runtime.jsx)(ModelRate,{react,children:(0,react_jsx_runtime.jsx)(\"div\",{role:\"note\",className:\"ag-model-quote\",\"aria-keyshortcuts\":\"PageUp PageDown\",title:agQuote,children:agQuote})},JSON.stringify([agActive.provider,agActive.model,agQuote]))",
      'const agStar=(function useFavouriteControl(react, item)',
      "'aria-keyshortcuts': 'Alt+Shift+F'", "'aria-pressed': item.starred",
      'children:[agTitles.title,agStar.button,showSearch&&',
      "const onRootKeyDown=event=>{if(event.nativeEvent.isComposing)return;if(open&&agStar.key(event))return;if(open&&pane.kind===\"model\"){if(agQuote&&pageModelQuote(event,menuRef.current))return;",
      "function pageModelQuote(event, card) {",
      "(event.key !== 'PageUp' && event.key !== 'PageDown') ||",
      "event.isComposing ||\n    event.nativeEvent?.isComposing ||\n    event.keyCode === 229 ||\n    event.nativeEvent?.keyCode === 229",
      "if (!note || !note.clientHeight || note.scrollHeight <= note.clientHeight) return false",
      "const step = Number.parseFloat(line) || Math.max(1, Math.floor(note.clientHeight * 0.7))",
      "note.scrollTop = Math.max(0, Math.min(next, note.scrollHeight - note.clientHeight))\n  event.preventDefault()\n  event.stopPropagation()",
      "if(modelListKey(event,groupsRef.current,itemRefs.current.slice(0,visibleModels.length),activeModelIndex,setHighlightedIndex,showSearch?searchRef.current:null,busy))return;}",
      "role:`searchbox`,\"aria-label\":t(`search.placeholder`),\"aria-description\":agQuote||void 0",
      "\"aria-description\":[model.name!==model.id&&model.id,!showSearch&&index===activeModelIndex&&agQuote].filter(Boolean).join(\" · \")||void 0,",
      'const agSections=groups=>(',
      'const agHeading=(family,name)=>family?',
      'data-ag-family',
      'agSections(orderModelProviders(directory.groups))',
      'group.key??group.id',
      // The map callback closes before map and the surrounding list wrapper.
      'model.id)})},group.key??group.id)}))',
      'agSections(state.groups)',
      // Both the native picker and /model must recheck the selected route and quote.
      'const entry = profile?.groups?.length === 1 && profile.groups[0]',
      'groups.filter(group => scope !== null && group.id === scope)',
      'return scopedProviders(groups, scope).map(group => {',
      "if (group.paused || live?.paused) return modelWarning('paused')",
      'const expired = entry => entry.stale === true',
      'if (live.needsVerification || until <= Date.now()) return',
      '(live.routeRevision ?? live.revision) !== group.revision ||',
      '(group.revision == null && profile.catalogSequence !== group.sequence)',
      'if (!row || !group.prices.has(id)) return modelWarning()',
      'if (!live.needsVerification && group.validUntil > Date.now() && row.priceText !== group.prices.get(id))',
      'reply = await (sync && api.refreshModels ? api.refreshModels() : api.profile())',
      'select:(selection,profile,effort)=>available?selectRemembered(directory,selection,profile,effort)',
      'select(selection,agView.profile,state.current?.provider===selection.provider&&state.current.model===selection.model).then(settleSelection)',
      'const result=await selectRemembered(directory,selection,fresh?.result);',
      'if (!outcome?.ok || directory.disposed || generation !== directory.generation) return outcome',
      'state.current?.provider !== selection.provider || state.current.model !== selection.model ||',
      'state.current.reasoningEffort !== selection.reasoningEffort) return false',
      'if (!commit()) unsubscribe = directory.store.subscribe(commit)',
      'group, model: row.id, sequence: profile.catalogSequence,',
      'useModelDeadline(react,open?groups.map(g=>g.agGroup?.validUntil):[]);',
      'if(!row||directory.getSnapshot()!==state)return deny(modelWarning());',
      'agView.confirm(row.agGroup,selection.model,()=>directory.getSnapshot()===state?apply():deny(modelWarning()),deny)',
      'if (attempt.current !== token) return',
      'agGuard(state.current,()=>{',
      'return modelSnapshot(rows,groups,view,scope,directory,signal,api)',
      'if (reason) retired.set(option, reason)',
      'if (current !== directory || selection.provider !== provider || selection.model !== id)',
      'if (!fresh || modelScope(fresh, api.employee) !== scope)',
      'option.agVerify(directory,selection,fresh?.result);'
    ],
    gone: [
      'const showSearch=choices.length>4;', 'of orderModelProviders(directory.groups)',
      'return optionsOf(await models.directoryFor(session.sessionId).load(),t)',
      'title:model.name,disabled:busy'
    ],
    forbidden: ['model.id)})},group.key??group.id))})']
  },
  {
    pkg: 'dsh-client-ui-user-questions',
    stock: '6c60f4ae131cf6eb7e5dc2b0cd2a1f22dc4c8230862402941a2dda2dab90053b',
    ag: 'a3f82deea3bf12f83565035e0c208a5a3ba89338c1236f36cc6a1f1bd93e2d7f',
    has: ['function keepAnswers(ctx, binding, text)', ')(ctx,binding,text)'],
    gone: []
  },
  {
    // Composer hints, cancellation toast, F9 draft ownership and durable ledger before dispatch, the shared
    // Continue gate and 15 s receipt bound. Keep the #9 meter, panel, usage bar and Stop glyphs.
    pkg: 'dsh-client-ui-conversation',
    stock: '6bc8a50d7032c42eca5ba2b16b73777a5cf3624fb1586ee1b98f0df95b623d53',
    ag: '6010e47a2e07ded96ad46f5bf3e041972a2dd0d4ff798c289406663f1e61a0b3',
    // Keep the native claim path and first snapshot. Neither cancellation nor a plain
    // submit should touch a second copy of the recovered command in the writer.
    retained: [
      'beginCommand(claim,span){return this.applyClaim(claim,span,false)}',
      'const value=snapshotDraft(this.projection.clipboardText,this.projection.occurrences,this.projection.command?.token,this.projection.quotes);',
      'const unbindDraftPersistence=bindDraftPersistence(actions.setDraft);inputActions.persistDraft();',
      'persistCurrentDraft(){this.persistDraft?.(this.draftSnapshot)}',
      'cancelCommandRestore(){this.pendingCommand=void 0;this.commandRestore?.abort();this.commandRestore=void 0}',
      'sinkSerialized(attempt,draft,mode){this.notifySubmission(attempt.submission);'
    ],
    has: [
      'Message  ·  / commands  ·  $ skills  ·  @ files & sessions',
      'Start a task  ·  / commands  ·  $ skills  ·  @ files & sessions',
      'gateway/cancelled',
      'if (verify) route = await verify()',
      'route?.()\n    ownership?.agCheck?.()',
      'const reply = await (api.employee ? api.verifyModels() : api.verifyModels(group))',
      "state?.status !== 'ready' || state.pending || !state.routable",
      'state.current.reasoningEffort !== current.reasoningEffort) deny()',
      'if (!scope?.linked || scope.paused || scope.stale || scope.needsVerification || !row ||',
      ')(globalThis.__AG_PRODUCT__,this.ctx.get("modelDirectories")?.directoryFor(session.sessionId),signal))',
      'const owner = ledger?.promptFailures?.get(error)',
      'owner?.id === sessionId',
      '!ledger.pending(sessionId, owner.requestId)',
      '(ledger.promptFailures ??= new WeakMap()).set(result.error, {',
      'accepted: !!ownership?.accepted',
      // heldComposer wraps the rendered support entry. Plain snapshots carry refusal positions,
      // never a live selection. Retain the F9 writer inside the held persistence wrapper.
      'text:parsed.data.text,...Array.isArray(value.agHeldInline)&&{agHeldInline:value.agHeldInline},...parsed.data.agBare&&{agBare:parsed.data.agBare},...value.agRecovered!==void 0&&{agRecovered:Array.isArray(value.agRecovered)?value.agRecovered:[]},...Array.isArray(value.agBareInline)&&{agBareInline:value.agBareInline}',
      'agSaveHeld(draft){return this.agHeldInline?{...draft,agHeldInline:this.agHeldInline.positions.slice()}:draft}',
      'bindDraftPersistence(write){const persist=write;write=draft=>persist(this.agSaveHeld(draft));return(function keepDraftWriter(shell, write)',
      'const writer = draft => write(draft)\n  shell.persistDraft = writer',
      'if (shell.persistDraft === writer) shell.persistDraft = undefined',
      'if (shell.persistDraft !== writer || !owned(shell.state.getSnapshot().phase)) return release()',
      'queueMicrotask(release)\n    })\n  }\n})(this,write)',
      'const draft=from.agSaveHeld(from.draftSnapshot);',
      'const pendingWorkspaceId=inputState?.agWorkspaceWait;',
      'props.onWorkspaceSelected(workspaceId,moveDraft,workspaceId===sessionWorkspace?.workspaceId?sessionId:void 0,sessionId)',
      'if (shell.agWorkspaceWait !== wait) return',
      'shell.state.set(shell.snapshot === waiting ? before : shell.compose())',
      "signal.addEventListener('abort', clear, { once: true })",
      'uploadsPending||input?.agWorkspaceWait!==void 0',
      'const timestamp=Date.now();if(this.agWorkspaceWait)return;let state;',
      'current===void 0?workspaceNavigation.openWorkspace(workspaceId,adopt):workspaceNavigation.openSession(current)',
      'if(!draft.text&&!attachmentIds.length)return;const next=inputHub.shell(nextId);',
      'if(next.snapshot.phase!=="plain"||next.draftSnapshot.text!==""||next.snapshot.attachmentIds.length)throw Symbol.for("ag.workspace.occupied");',
      'moveDraft:(nextId,signal)=>{',
      "if (saved(target)) throw Symbol.for('ag.workspace.occupied')",
      'const ready = () => !signal?.aborted && !from.disposed && !next.disposed',
      "const raw = localStorage.getItem(key + '.' + id)",
      'check(next.addAttachments(ids) && ready() && from.snapshot === previous)',
      'for (const id of ids) next.removeAttachment(id)',
      'shell.snapshot.draftRev === before.draftRev + 1',
      'semantic(shell.agSaveHeld(shell.draftSnapshot)) === value',
      'const persist = (shell, id, value) => (shell.persistDraft ?? store.create(id).actions.setDraft)(value)',
      'const verified = expected => saved(target) === wanted && saved(source) === expected && ready()',
      'persist(next, target, draft)\n    check(verified(original) && untouched())',
      'next.setDraft(draft)\n    check(verified(original) && from.snapshot === origin && received())',
      "persist(from, source, empty)\n    check(verified('') && from.snapshot === origin && received())",
      "from.setDraft('')\n    check(verified('') && owns(from, origin, '') && received())\n    attach()",
      'const canDiscard = () => (!clearing && original === wanted) || saved(source) === wanted',
      'if (disk !== written && disk !== prior) return\n      if (id === target && (changed || disk === wanted) && !canDiscard()) return',
      'if (!ours() && (shell.disposed || shell.snapshot !== before)) return',
      'if (saved(id) !== semantic(value)) return',
      "restore(from, source, origin, '', original, draft, cleared)",
      "restore(next, target, destination, wanted, '', empty, applied)\n    throw Symbol.for('ag.workspace.saveFailed')",
      ')(from,sessionId,next,nextId,draft,conversationStore,parseStoredDraft,CONVERSATION_STORE_KEY,signal);',
      'throw Symbol.for("ag.workspace.saveFailed")}if(attachmentIds.length>0)for(const id of attachmentIds)from.removeAttachment(id);concreteConversation(ctx).rebindDraftFiles(nextId,attachmentIds,ordinary);',
      'return (shell?.draftSnapshot??readConversationDraft(id)).text!==""',
      'const held=this.projection.occurrences.find(o=>o.source==="ag-held-prefix");if(held)(function markHeldPrefix(',
      ')(draft,"ag-held-prefix",held);const seed=draft.command||text?.agRecovered||text?.agBare||text?.agBareInline||text?.agHeldInline||',
      'if(seed)this.draftEditor.agSeed={agBare:typeof text.agBare==="string"?text.agBare:void 0,command:draft.command,agRecovered:Array.isArray(text.agRecovered)?text.agRecovered:void 0,agBareInline:Array.isArray(text.agBareInline)?text.agBareInline:void 0,agHeldInline:text.agHeldInline}',
      'if(!seed&&draft.references.length===0&&(draft.quotes?.length??0)===0)this.draftEditor.setDraft(draft.text);else this.draftEditor.restoreDraft(draft.text,draft.references,draft.quotes,{remove:this.deps.quoteRemoveLabel?.()??``});}insertQuote(',
      'submit(mode=`queue`,source,allowEmpty=false){if(this.disposed)return;const inline=this.agHeldInline?.exposedEnd;',
      'if(inline||this.projection.occurrences.some(o=>o.source==="ag-held-prefix")){this.notify("error",(function heldNotice(',
      'dataset?.agLocale==="zh",inline));return}const timestamp=Date.now()',
      'applied=$replaceDetectSpanWithText(span,text);if(applied)this.agSplice=span',
      'applied=$replaceDetectSpanWithText(span,clean);if(applied)this.agSplice={start:span.start,end:span.end}',
      'if(undoable){this.keepUndoBaseline();this.agSeed={agRecovered:true}}',
      'this.agHistoric=tags.has("historic")&&!!(dirtyElements.size||dirtyLeaves.size);this.deps.onUpdate()',
      'const before=this.projection;const changed=projectionContentChanged(this.draftEditor.refreshProjection(),this.projection);if((function trackSlashEdits(',
      'marks = shell.agHistory?.get(editor.history.current?.editorState)',
      'const recall = seed.agRecovered === true\n    marks = prior && !recall ? move(prior, before, after, undefined, true) : new Map()',
      "const valid = at => Number.isSafeInteger(at) && text[at] === '/'",
      "for (let i = 0; i < text.length; i++) if (text[i] === '/') marks.set(i, denial)",
      'if (seed.command) restore([0], { recovered: true, saved: seed.command.token })',
      'if (!recall) restore(seed.agRecovered, { recovered: true })',
      'if (recall || seed.agHeldInline === true)',
      'marks.set(match.index + match[0].length - match[1].length, recall ? { recovered: true } : null)',
      'restore(seed.agBareInline, {})', 'else restore(seed.agHeldInline, null)',
      'if (pick && splice.start === first', 'marks.set(at, { token })',
      'if (marks && editor.history) (shell.agHistory ??= new WeakMap()).set(shell.editor.getEditorState(), marks)',
      'if (marks === prior && (!marks || before.detectText === text)) return false',
      'const shift = after.command ? after.command.token.trimEnd().length - 1 : 0',
      'exposedEnd: marks.get(first) === null ? shell.agSlashEnd : 0',
      '})(this,before,function moveSlashes(marks, before, after, splice, reset)',
      "if (!text.includes('/')) return new Map()",
      'const refuse = pick => (pick?.recovered ? { recovered: true } : pick ? { token: pick.token } : null)',
      'after.caret === span.end + delta && fits(span)', 'reset || (at < left && at >= right) ? refuse(pick) : pick',
      'if(this.agBare?.token)value.agBare=this.agBare.token;if(this.agBareInline)value.agBareInline=this.agBareInline.slice()',
      'shell.agSavedToken = undefined\n  for (const [at, selection] of marks ?? [])',
      'else if (at === 0 && selection.saved && text.match(/^\\S+/u)?.[0] === selection.saved.trimEnd())\n      shell.agSavedToken = selection.saved',
      'else if (selection.recovered) recovered.push(at + shift)',
      'shell.agRecovered = recovered.length ? recovered : undefined',
      'if(this.agSavedToken)value.command={token:this.agSavedToken};if(this.agRecovered)value.agRecovered=this.agRecovered.slice();this.draftSnapshotCache={revision:this.rev,value}',
      'track(this.projection.detectText,(function slashCaret(shell, caret)',
      'if (caret <= shell.agSlashEnd) return 0',
      'if (shell.agSlashes.get(at)?.recovered && !/\\s/u.test(text.slice(at, caret))) return 0',
      'space(){if(this.agSlashEnd&&this.projection.caret<=this.agSlashEnd)return false;',
      // A restored spelling has no dispatch authority. Only the exact, text-only status
      // query can receive a fresh live claim from the built-in goal handler.
      'if(this.agBare?.recovered||inputTriggers===void 0){try{const control=function goalControl(line, nativeGoal, sourceAvailable)',
      ...GOAL_GUARDS,
      'if(this.agBare?.recovered)return (function adjudicateRecovered(shell, attempt, control)',
      'const match = /^(\\/(?:goal|目标))\\s+status$/u.exec(line)',
      'if (match && !attempt.attachmentIds.length && !attempt.occurrences.length && !attempt.quotes.length)',
      "const runtime = shell.deps.actx?.get?.('commandUi')",
      'if (runtime && controller && !controller.disposed && controller.deps.actx === shell.deps.actx)',
      'const row = runtime.directory.resolve(session.sessionId, match[1].slice(1))',
      "if (row?.definitionId !== '@deepseek-ai/dsh-command-goal') return control(line)",
      "const claim = runtime.claimOf(session, match[1])\n      if (claim?.name === 'goal')",
      "shell.dispatchRun({ type: 'adjudicated', attempt, outcome: { claim } })\n        return",
      'control(line)\n  throw new Error(',
      '无法确认开头的是命令还是技能。', 'The first word may be a command or a skill.',
      '})(this,attempt,control);control(draft)}catch(error){this.dispatchRun({type:"adjudication-failed",attempt,message:error.message});return}',
      // A native occurrence must survive the same draft, controller, attachment and ledger checks.
      'if(pick.key===void 0){pick.key=this.getKey();Object.freeze(pick)}if(pick.key===this.getKey())this.__agPick=pick',
      'source:node.__source,[Symbol.for("ag.skill.pick")]:node.__agPick,',
      '...chip.__agPick&&{[Symbol.for("ag.skill.pick")]:chip.__agPick}',
      'function copyReference(reference){return{...reference[Symbol.for("ag.skill.pick")]&&{[Symbol.for("ag.skill.pick")]:reference[Symbol.for("ag.skill.pick")]}',
      'serializeReference(reference.source,reference.source==="skill"?reference:reference.ref)',
      'adjudicate(attempt,draft){if(this.agBare&&!this.agBare.recovered)return (async function adjudicateBare(',
      'shell.core.inflight?.attempt === attempt', 'shell.rev === rev', 'shell.agBare === selection',
      'controller.deps.actx === shell.deps.actx', 'shell.deps.inputTriggers?.() === controller',
      'controller.deps.roster.all().includes(source)', 'source.matchEnter === selection.match',
      'if (!selection.run || !current() || attempt.draftSnapshot.trim() !== token) return refuse()',
      'if (attempt.attachmentIds.length) return refuse(shell.deps.commandAttachments.unsupportedNotice(token))',
      "if (result.kind !== 'success') return refuse(result.text)",
      "if (current() && shell.consumeToken({ kind: 'bare-token', token })) shell.draftEditor.clearHistory()",
      '})(this,attempt,this.agBare);attempt.agRev=this.rev;if(!this.agBare&&draft.trim()==="/model"&&!attempt.occurrences.length&&!attempt.quotes.length){',
      'attempt.agModel=true;this.deps.popup?.()?.dismiss()}const inputTriggers=this.deps.inputTriggers?.();',
      'if(frozen(this.snapshot.phase)){if(!this.core.inflight?.attempt.agModel)this.deps.popup?.()?.dismiss();',
      'if(outcome===void 0&&attempt.agModel)return this.onAdjudicationFailed(attempt,',
      '"此会话无法选择模型。":"Model selection is unavailable in this session.");if(outcome===void 0)return this.send(attempt);',
      'function $releaseChip(chip){Al("ag-release:"+$composerLayout().byKey.get(chip.getKey()).detectStart);',
      'const match=/^ag-release:([0-9]+)$/.exec(tag);if(match)this.agReleased=Number(match[1])',
      'editor.agReleased = undefined',
      'if (seed && before.command && seed.agRecovered !== true)',
      'for (const [at, mark] of prior ?? []) expanded.set(at + word.length - 1, mark)',
      "if (text[released] === '/') marks.set(released, { recovered: true })",
      "if (text[i] === '/') marks.set(i, { recovered: true })",
      'const agCheck=(function skillGuard(shell, attempt, controller)',
      'if (shell.rev !== rev || shell.core.sendingAttempt !== attempt || controller?.disposed) fail()',
      'if (invalid || seen.has(receipt) || !controller?.agCurrentSkill?.(ref, receipt)) fail()',
      "draft.slice(offset, offset + length) !== '$' + ref.slice(1)",
      "/\\S/u.test(draft[offset - 1] ?? '')", "/\\S/u.test(draft[offset + length] ?? '')",
      'if (shell.deps.inputTriggers?.() !== controller) fail()',
      'try{agCheck?.()}catch(error){this.failSink(attempt,error);return}',
      'Object.assign(()=>{this.acceptSink(attempt)},{agCheck})',
      'ownership.agCheck=accept?.agCheck;ownership.agCheck?.()',
      'ownership?.agCheck?.()\n  } catch (error) {\n    ledger.revokeException(id)\n    submission.abandon()',
      "ownership?.agCheck?.()\n  } catch (error) {\n    if (!plan.requestId) submission.abandon()\n    settle('refused')",
      'async function admitOnce(',
      'ownership.prior=globalThis.__agAdmissions?.snapshot(session.sessionId).records;await nextPaint();',
      'retry && !ledger.snapshot(id).records.some(record => record.requestId === retry.requestId)',
      'const requestId = plan.requestId ?? submission.requestId',
      "!plan.untracked && !plan.unsaved && typeof ledger.durable === 'function'",
      '? await ledger.durable()',
      'const cancelled = signal?.aborted || !ledger.pending(id, requestId)',
      "if (cancelled || kept === 'failed')",
      'ledger.unsaved(id, requestId, mode, reviewDraft)',
      'reviewMatches(id, input)', 'draft.rev === now.draftRev',
      'AbortSignal.timeout(ms)',
      'await session.prompt(content, mode, limit, requestId)',
      ')(session,content,mode,signal,submission,ownership,()=>this.input.for(this.ctx.get("sessions").scope(session.sessionId)),globalThis.__agAdmissions??=(function persistAdmissions(',
      'function continueOnce(session, mode, signal, ledger, ms = 15000)',
      ')(session,mode,signal,globalThis.__agAdmissions??=(function persistAdmissions(',
      'ag/admission-unconfirmed',
      'function meterGlyph(jsx, percent)',
      ')(react_jsx_runtime.jsx,percent)',
      'className:ContextMeter_module_css_default.trigger,"data-ag-meter":"",',
      'className:ContextMeter_module_css_default.panel,"data-ag-composition":"",',
      'className:ContextMeter_module_css_default.bar,"data-ag-usage":"",',
      'className:InputBar_module_css_default.primary,"data-ag-composer-action":"",',
      'x:`3`,y:`3`,width:`10`,height:`10`,rx:`0`,ry:`0`,fill:`currentColor`'
    ],
    gone: [
      'Message or run a task, / commands, @ files or sessions',
      'Describe what you want to build, / commands, @ files or sessions',
      '发消息或创建任务, / 调用指令, @ 文件或对话',
      '描述你想要构建的内容, / 调用指令, @ 文件或对话',
      'return()=>{if(this.persistDraft===write)this.persistDraft=void 0}}',
      'this.pendingCommand={',
      'if(draft.command===void 0)return;',
      'if(undoable)this.keepUndoBaseline();',
      'if(inputTriggers===void 0){this.dispatchRun({type:`adjudicated`,attempt,outcome:void 0})',
      'serializeReference(reference.source,reference.ref)',
      'selectedId:pendingWorkspaceId??sessionWorkspace?.workspaceId', 'setPendingWorkspaceId(workspaceId);',
      'const draft=from.draftSnapshot;',
      'moveDraft:nextId=>{', 'next.setDraft(draft);from.setDraft(``)',
      'if(frozen(this.snapshot.phase)){this.deps.popup?.()?.dismiss();',
      'registerUpdateListener(()=>{this.deps.onUpdate()})',
      'adjudicate(attempt,draft){const inputTriggers=this.deps.inputTriggers?.();',
      'session.prompt(content,mode,signal,submission.requestId)',
      'session.prompt([],mode,signal)',
      '(0,react_jsx_runtime.jsx)(`circle`,{className:ContextMeter_module_css_default.track,',
      'x:`3`,y:`3`,width:`10`,height:`10`,rx:`3`,fill:`currentColor`'
    ]
  },
  {
    pkg: 'dsh-client-ui-input-trigger',
    stock: 'afb3114bd869aaae46f1f4e2e17b1d69218211ec683972968339b559f39ba42b',
    ag: '65d56e2687fe4a9b9744471a2e8ea8c517f80482fca239ebac572096611fa4cc',
    has: [
      'function dollarMenu(draft, i, caret)', 'if(ch!=="/"&&(ch!=="$"||!(',
      String.raw`\p{Script=Han}+`,
      'agSlashSources(){return this.live.sources.filter(s=>s.trigger==="/"&&s.agOwns)',
      'case`enter`:{if(state.highlight===null)return"consumed";',
      'ctx.on("connection/reset",()=>{for(const c of this.live.controllers.values)c.agDismiss()})',
      'function watchDirectory(binding, controller, live)', 'source.agInvalidate?.(binding.sessionId)',
      'controller.agDismiss()\n    invalidate()',
      'const agRetiring=new WeakSet;var InputTriggerController=class{agDismiss(){(function dismissWithdrawn(',
      'if (skill || held) controller.agWithdrawn = controller.dismissed',
      'source.subscribeLexicon(projection,()=>{const retire=(function retireSkillRows(',
      'if (fetch) retiring.add(fetch)\n  retiring.add(group.items)',
      'if (controller.fetch !== fetch || !current.groups.includes(parked)) return',
      'if(this.disposed||this.hit!==hit||!this.menu.getSnapshot().open){retire?.();return}',
      'if(controller.signal.aborted||source.name==="skill"&&agRetiring.has(controller))return;this.reduce({type:`source-settled`',
      'if(controller.signal.aborted||source.name==="skill"&&agRetiring.has(controller))return;console.error(',
      'group.status==="pending"&&(group.items.length===0||agRetiring.has(group.items))?',
      'g.source===state.highlight?.source&&agRetiring.has(g.items)',
      'if(group.source!=="skill"||menu.getSnapshot().groups.includes(group))onPick(group.source,index)',
      'if(group.source!=="skill"||menu.getSnapshot().groups.includes(group))onHover(group.source,index)',
      'if(!state.open&&this.agWithdrawn&&this.dismissed===this.agWithdrawn){if(key==="enter")return"consumed";if(key==="escape"){this.agWithdrawn=void 0;return"consumed"}}',
      'onSpace(){const hit=this.hit;if(hit?.trigger==="$"&&(!this.menu.getSnapshot().open||this.menu.getSnapshot().groups.some(g=>agRetiring.has(g.items))))return false;',
      'if(!this.execute(outcome,hit.span,src))',
      'text:outcome.text,span:outcome.agBare?{...span,agBare:{...outcome.agBare,controller:this,source:src,match:src.matchEnter}}:span,',
      'let receipt;if(outcome.agInserted){receipt={};outcome.insert[Symbol.for("ag.skill.pick")]=receipt}',
      'const inserted=actx.bail(actx,`slash/input-insert-reference`,{reference:outcome.insert,span})===true;if(inserted)outcome.agInserted?.(this,receipt);return inserted',
      'agCurrentSkill(ref,receipt){return this.deps.roster.all().find(s=>s.name==="skill")?.agCurrent?.(this,ref,receipt)}',
      'if(owner.agCatalog)return owner.codec.serialize(ref,signal,this);return owner.codec.serialize(ref,signal)',
      'if(outcome!==void 0)return outcome}(function goalControl(line, nativeGoal, sourceAvailable)',
      ...GOAL_GUARDS, '})(line)}async resolveClaim('
    ],
    gone: ['if(ch!==`/`)continue;', 'case`enter`:{if(state.highlight===null)return`pass`;',
      'group.status===`pending`&&group.items.length===0?', 'const highlight=state.open?state.highlight:null;',
      'if(!this.execute(outcome,hit.span))',
      'return actx.bail(actx,`slash/input-insert-reference`,{reference:outcome.insert,span})===true',
      'if(outcome!==void 0)return outcome}}async resolveClaim(']
  },
  {
    pkg: 'dsh-client-ui-skill',
    stock: '786c059c8dfbb46537a20f16baf7bb08325a32bf5a5712382acddf81bae3047f',
    ag: '57746761ef3d0d97f2fb7ca30d34f88371fbb77654bceabd5541b2131cf281bc',
    has: [
      'function linkSkillMenu(inputTriggers, source, invalidate)', 'const agOff=(',
      'const entry={promise,abort,binding:sessions.binding(sessionId)};',
      'source.agInvalidate=invalidate;source.agCatalog=({sessionId})=>{const entry=fetches.get(sessionId);if(entry?.binding&&entry.binding===sessions.binding(sessionId)&&sessions.subagentAddress(sessionId)===void 0)return entry};const unregister=inputTriggers.registerSource(source);',
      'for (const row of rows) rowsFrom.set(row, catalog)',
      "if (request.via === 'menu' && rowsFrom.get(candidate) !== catalog) return",
      'substring:query.length>=2&&!skill.path&&!skill.modelInvocable&&(skill.name==="brief"||skill.name==="check-work")?[skill.whenToUse]:[]',
      'if (s.agReady) await s.agReady(session, request.signal)',
      'rows.filter(row => !sources.some(s => s.agOwns(session, row.name)))',
      'if (!catalog || !source.lexicon(session)?.includes(candidate.name)) return',
      'const ref = onPick(request).text.trim()',
      "const token = '$' + candidate.name",
      'insert: { source: source.name, ref, label: token, clipboardText: token }',
      'agInserted(controller, receipt)', 'catalog.agPicked ??= new WeakMap()',
      'catalog.agPicked.set(receipt, { ref, controller })',
      'if (!controller || controller.disposed) return false', 'const pick = catalog?.agPicked?.get(receipt)',
      'pick?.controller === controller &&', 'pick.ref === ref &&',
      'catalog.binding.ctx === controller.deps.actx &&', '!catalog.binding.session.getSnapshot().removed',
      'async serialize(reference, signal, controller)',
      "if (!source.agCurrent(controller, ref, reference[Symbol.for('ag.skill.pick')]))",
      "throw new Error('Invalid skill reference')"
    ],
    gone: ['const entry={promise,abort};', 'new TextSearchIndex(skills,skill=>({fuzzy:[skill.name]}))']
  },
  {
    pkg: 'dsh-client-ui-connectors',
    stock: '8d17bdd51f430f715adfca817d46852b74da979dcc901f6556817484a4b75fe0',
    ag: 'e987be7974ea2e90688120cc9b613afa04a0dd793c3556b3f9bfc676176d380c',
    forbidden: RETIRED_PLUGIN_HOOKS,
    retained: [
      'function ConnectorsTab(props){const{t,install,openPackage,page,openPage,closePage,ensure,retry,setEnabled,version}=props;',
      'install({spec:`${packageName}@${version}`,title,version})},[install,packageName,title,version]);const open=',
      'install({spec:`${packageName}@${version}`,title,version})},[install,packageName,title,version]);return'
    ],
    has: [
      'this.change(()=>this.ctx.remote.connectors.setServerEnabled(id,enabled,this.state().revision),true)',
      'if(agSwitch&&!answer.ok&&answer.error.code==="connectors/refused"&&answer.error.message==="the switch is saved and takes effect after DSH restarts"){this.patch({failure:{kind:"agRestart"}});return false}',
      'role:state.failure.kind==="agRestart"?"status":"alert"',
      'agServerRestart:"Switch saved. Restart AG_> to apply the change."',
      'agServerRestart:"开关设置已保存。请重启 AG_> 使更改生效。"',
      'const agGeneration=this.agGeneration;',
      'const agDone=this.ctx.get("agConnectorStatus")?.switching(packageName,enabled);',
      'if(!this.disposed)agDone?.(answer);return answer});if(this.disposed||agGeneration!==this.agGeneration)return;',
      'if(agGeneration===this.agGeneration)this.patch({busy:',
      'controller.agGeneration={};controller.patch({connectors:{},busy:[],failed:null});controller.changed()',
      'this.patch({status:`error`,connectors:{}})',
      'react.useSyncExternalStore(ag?.subscribe??(()=>()=>{}),ag?.getSnapshot??(()=>0))',
      'children:ag.label(packageName,status===`enabled`)'
    ],
    gone: [
      'async change(call){const answer=await call();if(this.disposed)return false;',
      'ctx.on(`connection/reset`,()=>{controller.changed()})', 'if(this.disposed)return;if(!answer.ok||answer.value.application===`failed`)'
    ]
  },
  {
    // Connector navigation, then plugin-state.mjs pluginState() (F10): bundles the overlay always mounts read as
    // built in, and the two outbound/billing bundles ask before they are switched on. The forced rows are
    // plugin-state.mjs forcedRows(permissions()), so a changed presets.mjs insert changes this rendering (the
    // ag-plugin-consent insert is a file module, not an official bundle, so it adds none). The auto-resume notice
    // says that switching it on approves no continuation: each one is chosen in the recovery card (F1, d2b0a03c5).
    pkg: 'dsh-client-ui-plugin-manager',
    stock: '0fad6320d976c3d4ccf66793d7215a4ca34ec8ff4621a628c2c81fda96cf82a4',
    ag: '184138783a739875e3ff5ee23700e21625cb424e3427df5fdca4b8861d9ee88e',
    forbidden: RETIRED_PLUGIN_HOOKS,
    retained: [
      'installFrom:({spec,registry,title,version})=>{if(!this.openDialog())return;this.transientRegistry=registry!==void 0;this.patchInstall({spec,confirmed:{title,version},',
      'if((phase===`idle`||phase===`checking`)&&install.confirmed!==void 0){',
      'onRun:props.runInstall,onCancel:props.cancelInstall,onReconcile:props.reconcileInstall,',
      'const remembered=this.registryMemory.getSnapshot();',
      'const registry=selected.kind===`custom`?selected.url:selected.registry;',
      'if(catalogSubject!==void 0){this.inspectAbort=void 0;await this.startInstall({...catalogSubject,registry});return}',
      'const inspected=await this.ctx.remote.pluginManager.inspect(spec,{registry},controller.signal);if(this.gone(controller.signal))return;',
      'await this.startInstall({spec,...inspected.value})',
      'this.ctx.remote.pluginManager.installBundle(spec,{enabled:subject.selection??false,requestId,registry,...subject.saveExact===void 0?{}:{saveExact:subject.saveExact},...approvedBuilds===void 0?{}:{approvedBuilds:[...approvedBuilds]}})',
      'this.startInstall(install.subject,pending)',
      'this.ctx.remote.pluginManager.waitForInstall(request.requestId)',
      'this.ctx.remote.pluginManager.updateBundle(update.packageName,update.to,source.kind===`registry`?{registry:source.registry,requestId,...approval}:{spec:source.spec,requestId,...approval})'
    ],
    has: [
      ...PLUGIN_OUTPUT,
      'if(!this.transientRegistry&&!agPrivate(registry))this.registryMemory.set(selected);',
      'const draft={kind:"custom",url:event.currentTarget.value};agEditing.add(draft);onChooseRegistry(draft)',
      'agPrivate(install.registry.url)&&!agEditing.has(install.registry)?{kind:"custom",url:""}:install.registry;',
      'setCustomRegistryDraft(agPrivate(choice.url)?"":choice.url)',
      'if(agPrivate(url))return{name:t("registryCustom"),host:"…"};',
      'if(chunk.requestId!==install.requestId)return;chunk=agLogChunk(this.agJobs??=new Map(),chunk);',
      'UpdateDialog,{update:agDisplay(state.update)', 'VersionSection,{pkg,check:agDisplay(versions)',
      'SourceSection,{pkg:agDisplay(pkg),t}', 'function managementText(error,t){error=agDisplay(error);',
      '?agDiagnostic(notice.reason):managementText', 'function RuntimeError({error,t}){error=agDiagnostic(error);',
      'function MetadataError({error,t}){error=agDiagnostic(error);',
      'function inputProblemSentence(problem,t,resolved){problem=agDisplay(problem);',
      'names:agDisplay(install.approvedBuilds).join(', 'const failure=agDisplay(install.failure);',
      'children:failureText(failure,t,install)', 'spec:agDiagnostic(install.spec),...agDisplay(install.confirmed),showSpec:true',
      'const subject=agDisplay(install.subject);return', '{path:agDiagnostic(install.logPath)}',
      'subject?.selection===void 0?t("agOff"):restartText(subject.selection?"agPending":"agRestart",install.restartReason,t)',
      'detail:t(result.result.enabled===false?"agUpdatedOff":"updateDoneDetail")',
      'If the update fails, you may need to reinstall it.', '更新失败后可能需要重新安装插件。',
      'const agRead=this.ctx.get("agConnectorStatus")?.inventory();',
      'agRead?.(bundles.value,plugins.value);this.hasCachedInventory=true;',
      'this.ctx.get("agConnectorStatus")?.switching(packageName,enabled);const result=await this.ctx.remote.pluginManager.setBundleEnabled(packageName,enabled);if(!this.disposed)agDone?.(result);',
      'this.ctx.get("agConnectorStatus")?.switching(name,true);const result=await this.ctx.remote.pluginManager.setBundleEnabled(name,true);if(!this.disposed)agDone?.(result);',
      'openConnectors:page=>{openList();instance.actions.setTab(`',
      'function packageView(bundle,plugins){return managedPackage((function builtInView(view, plugins, forced)',
      ')(agNativePackageView(bundle,plugins),plugins,[{"id":"auto-review","name":"@deepseek-ai/dsh-experimental-auto-review"}]))}function agNativePackageView(bundle,plugins){',
      'function packageStatus(pkg){if(pkg.agBuiltIn)return pkg.rows.some(row=>row.phase==="failed")?"problem":"running";',
      'function EnableSwitch({pkg,title,t,busy,onSetEnabled}){if(pkg.agBuiltIn)return(function builtInLabel(',
      'const AG_DISCLOSURES={"@deepseek-ai/dsh-session-auto-resume":',
      '"body":"If AG_> quits while a conversation is still working, the next launch lists it in a card at the top right. Turning this on approves no continuation: nothing continues until you choose in that card, every time. Each conversation you continue starts a new turn with new model requests, which may be charged to your AG account."',
      '"body":"如果 AG_> 退出时仍有会话在工作，下次启动时会在右上角的卡片中列出。开启本插件并不代表同意续跑：每次都要你在卡片中选择后才会继续。每个继续的会话都会开始新的回合，产生新的模型请求，可能计入你的 AG 账户费用。"',
      '"@deepseek-ai/dsh-experimental-cot-translation-bundle":{"en":{"title":"Turn on {title}?"',
      'if(enabled&&Object.hasOwn(AG_DISCLOSURES,name)){setAgDisclosure(name);return}',
      'agDisclosure===null?null:(function disclosureDialog('
    ],
    gone: [
      'if(!this.transientRegistry)this.registryMemory.set(selected);',
      'setCustomRegistryDraft(choice.url)', 'const choice=install.registry;const resolved=',
      'UpdateDialog,{update:state.update', 'VersionSection,{pkg,check:versions', 'SourceSection,{pkg,t}',
      'spec:install.spec,...install.confirmed,showSpec:true', 'const failure=install.failure;',
      'children:failureText(install.failure,t,install)',
      'names:install.approvedBuilds.join(', '{path:install.logPath}',
      'const setBundleEnabled=(0,react.useCallback)((name,enabled)=>{setActivation(enabled?name:null);'
    ]
  },
  {
    // plugin-state.mjs recommendationState() (F10): a model-proposed card for a built-in bundle says so and offers
    // nothing; enabling either outbound/billing bundle from a card asks first, in the same dialog as the Plugins page,
    // with the same auto-resume notice.
    pkg: 'dsh-client-ui-plugin-recommendations',
    stock: 'e4dbe67febbe798a8d97ed502746a01dbd04676223b3db4c11562de4c1df2807',
    ag: 'de297cb76b9d68a5ef21f5617683ffa92c29e52ea6d0cf110db28f8fa1bc0823',
    has: [
      ';const AG_BUILT_IN=["@deepseek-ai/dsh-experimental-auto-review"];function connectorIssue(code, zh = globalThis.document?.documentElement?.dataset?.agLocale',
      'function PluginCardBody({agService,proposal,decision,sessionId,fallback,act,catalog,describe,openDetails,resolveText,t}){',
      'const AG_DISCLOSURES={"@deepseek-ai/dsh-session-auto-resume":',
      '"body":"If AG_> quits while a conversation is still working, the next launch lists it in a card at the top right. Turning this on approves no continuation: nothing continues until you choose in that card, every time. Each conversation you continue starts a new turn with new model requests, which may be charged to your AG account."',
      '"body":"如果 AG_> 退出时仍有会话在工作，下次启动时会在右上角的卡片中列出。开启本插件并不代表同意续跑：每次都要你在卡片中选择后才会继续。每个继续的会话都会开始新的回合，产生新的模型请求，可能计入你的 AG 账户费用。"',
      'const[agDisclosure,setAgDisclosure]=(0,react.useState)(false);const run=(0,react.useCallback)(async verb=>{',
      'const agBuiltIn=phase===void 0&&available!==void 0&&AG_BUILT_IN.includes(name);',
      'const offered=!agBuiltIn&&!settled&&available?.enabled!==true;',
      '"data-ag-builtin":"",children:(function builtInNote(',
      'run:primary===`enable`&&Object.hasOwn(AG_DISCLOSURES,name)?()=>{setAgDisclosure(true)}:run,t})',
      ')(AG_DISCLOSURES[name],title,()=>{setAgDisclosure(false);run(`enable`)},()=>{setAgDisclosure(false)},react_jsx_runtime,_deepseek_ai_dsh_client_ui_primitives_client):null]})}'
    ],
    gone: [
      'const status=phase===void 0?available?.enabled?`already-enabled`:void 0:statusKey(phase,data,installable);const offered=!settled&&',
      '{verb:primary,busy,loading,installable,pending,phase,run,t}',
      '(0,react_jsx_runtime.jsx)(ConnectAction,{name,openDetails,t})})]})]})]})}'
    ]
  },
  {
    // plugin-state.mjs recoveryState() (F1): the recovery card's two hints, in AG's two languages, say that nothing
    // continues until the person chooses and that each continued session may be charged. Other languages keep the
    // upstream text. recovery.mjs adds stable references, pending selections and cancellation feedback.
    pkg: 'dsh-session-auto-resume',
    stock: 'f02ceae812cbddff29fc1d4e1a276ed4d38b5650d98cbfb21a859bef71287857',
    ag: '219ca04b0bf5a7d680f2937d0d267f12d334399df41e481a3772443d5935a534',
    has: [
      'function agReferences()', 'function agUseDecision(', 'function agCancellation(',
      'disabled:pending,onChange:change', 'label:t(`ask.selectAll`),disabled:pending',
      'ag-recovery-open', 'Retry cancellation', '重试取消', 'AG_DISMISS_PENDING', 'AG_DISMISS_UNSAVED',
      '"ask.hint.settled":`Nothing continues until you choose. Each session you continue starts a new turn with model requests that may be charged, and its model is told about the restart.`',
      '"ask.hint.settled":`你选择之前不会继续。每个继续的会话都会开始新的回合并产生模型请求，可能计费；模型会得知发生过重启。`',
      '"ask.hint.unsettled":`The app quit soon after it last started. Nothing continues until you choose, and each session you continue makes model requests that may be charged.`',
      '"ask.hint.unsettled":`上次启动后很快就退出了。你选择之前不会继续，每个继续的会话都会产生模型请求，可能计费。`'
    ],
    gone: [
      'const label=(item,t)=>item.title??t(`session.untitled`);', 'const pending=sentFrom===view;',
      'const reasonId=`session-auto-resume-${prefix}-${item.sessionId}`;',
      '"ask.hint.settled":`The model in each continued session is told about the restart.`',
      '"ask.hint.settled":`继续时会告知模型发生过重启`',
      '"ask.hint.unsettled":`The app quit soon after it last started, so sessions were not continued automatically. Choose which to continue.`',
      '"ask.hint.unsettled":`上次启动后很快就退出了，因此没有自动继续会话。请选择要继续的会话`'
    ]
  },
  {
    pkg: 'dsh-client-ui-workspace',
    stock: '72586b2d0f3f15abe8565846eea854ba69efc78662b6bbc2f05e1b385b3340ce',
    ag: '27a6cee1b5c272877f63cb17061ad80395d54b97c41f430e8dd6c2ccefc665e9',
    has: [
      '"draft.saveFailed":"Could not move the draft. Check both sessions for a copy before retrying."',
      '"draft.saveFailed":"无法移动草稿。重试前，请检查两个会话中是否有副本。"',
      'reason===Symbol.for("ag.workspace.saveFailed")?"draft.saveFailed":"draft.initializationFailed"',
      'beforeOpen?.agWait?.(navigation);let sessionId;try{sessionId=await this.connectBlank(workspaceId,reuse)}',
      'const adopt=beforeOpen&&(id=>beforeOpen(id,navigation));try{this.replaceMain(sessionId,navigation,`reveal`,adopt)}',
      'if(reason===Symbol.for("ag.workspace.saveFailed")&&!navigation.aborted)this.draftPreparationFailed(reason);',
      'ag-live-dot ag-session-state', 'Completed, unread', '已完成，未读',
      'agBegin:()=>AbortSignal.any([ctx.layout.beginNavigation(),uiWorkspace.lifetime.signal])',
      'createWorkspace:directoryFlow===pickerFlowSource?', 'agOwner.current={signal:createWorkspace.agBegin?.()}',
      'const live = () => ref.current === owner && !owner.signal?.aborted',
      'if (live()) pick(workspace.workspaceId)', 'if (ref.current === owner) setFlowOpen(false)',
      'if(reason!==Symbol.for("ag.workspace.occupied"))throw reason;return (async function openFreshDraft(',
      'const id = await service.createNamed({', "if (!signal.aborted) service.replaceMain(id, signal, 'reveal', beforeOpen)",
      'agHasDraft:id=>ctx.get("conversation")?.input.agDraft?.(id)', 'function workspaceMembers(',
      'if(session.blank&&session.id!==current&&(!drafts?.has(session.id)||archived.has(session.id)))return false;',
      'agDraft:list.agDrafts?.has(s.id)', 'return node.agDraft?t("session.draft")',
      '"session.draft":"Unsent draft"', '"session.draft":"未发送的草稿"'
    ],
    gone: [
      '"status.unread":`Unread`', '"status.unread":`未读`',
      'const adoptDirectory=path=>createWorkspace({path}).then(workspace=>{setFlowOpen(false);onPick(workspace.workspaceId)})',
      'if(session.blank&&session.id!==current)return false;'
    ]
  },
  {
    // Image retry, and aria-current for the selected approval glyph in menus.
    pkg: 'dsh-client-ui-primitives',
    stock: '61ee51dd5af12681961a3c2f7ad7d98596b721c663afb6682c0c3cb281213d2b',
    ag: '045311720a3dac870b9877331586af7617b58bc88b0d6b89ea5cf7c77c9efa8e',
    has: [
      'ag-image-retry', 'selected&&icon?.props?.["data-ag-approval"]?true:void 0',
      'function bindImageViewport(node, surface, width, height, changed)',
      'function AgLightboxImage({ node, dismiss })', "className: 'ag-image-canvas'", 'AgLightboxImage,{node:'
    ],
    gone: ['"aria-current":current===true?`page`:void 0']
  },
  {
    // One listener set. Re-resolve the visible owner at drop time, preserving the native intake.
    pkg: 'dsh-client-ui-attachment',
    stock: 'f072696c683aada819d2864a0be2b3dd7c24cbeb2ae1566e0650271c522f81e4',
    ag: '1684b0f21428a44c3ac8a55daf03d268945019f7419f389b9063868eaf4cbcb1',
    retained: [
      'if(document.querySelector(`[role="dialog"][aria-modal="true"]`)===null)return false;',
      'dataTransfer.types.includes(`application/x-dsh-file`)&&event.target.closest?.(`[data-composer-card]`)==null',
      'const files=image===void 0?[...dataTransfer.files]:[image];if(files.length>0)onAddFiles(files,droppedDirectories(dataTransfer,files))',
      'document.addEventListener(`drop`,onDrop)', 'document.removeEventListener(`drop`,onDrop)'
    ],
    has: [
      'const agRegisterDrop=(function composerDropTargets(install)',
      'card.isConnected &&', 'card.ownerDocument === document &&', '!card.closest(\'[inert], [hidden], [aria-hidden="true"]\')',
      'card.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })',
      'if (!path[0]?.isConnected) return', 'if (hit.length && !visible(hit[0])) return',
      'const cards = hit.length ? hit : [...document.querySelectorAll(selector)].filter(visible)',
      'if (cards.length !== 1) return', 'view.marker.current?.closest(selector) === cards[0]',
      'if (owners.length === 1) return owners[0]', 'uninstall ??= install(destination, { current: 0 }, highlight)',
      'views.delete(view)\n      if (views.size) return\n      uninstall()',
      'dataTransfer.dropEffect=target?.canAcceptDrop?`copy`:`none`',
      'reset();const target=destination(event);if(target?.canAcceptDrop){const{onAddFiles,readFileDrag}=target;',
      'react.useLayoutEffect)(()=>{return agRegisterDrop(agMarker,canAcceptDrop,onAddFiles,setDragActive,readFileDrag)',
      'children:[(0,react_jsx_runtime.jsx)("span",{hidden:true,ref:agMarker}),dragActive&&'
    ],
    gone: [
      'function installDocumentDropEvents(canAcceptDrop,onAddFiles,dragDepth,setDragActive,readFileDrag)',
      'dataTransfer.dropEffect=canAcceptDrop?`copy`:`none`', 'reset();if(canAcceptDrop){const image=',
      'return installDocumentDropEvents(canAcceptDrop,onAddFiles,dragDepth,setDragActive,readFileDrag)'
    ]
  },
  {
    // Image-only branch of the document preview. Preserve the original file,
    // native drag and pan handlers, context menu and non-image zoom behavior.
    pkg: 'dsh-client-ui-sidebar-documentpreview',
    stock: '9ff4c98aa0aa44308374e8ea2e8b300122871f105dd07c19b050b1d853673868',
    ag: 'cc492e4fb123d19d53d96e3c0a45d9576003ce563f261159df24bd1be8ae2b61',
    retained: [
      'new File([data]', 'fileDrag,...contextMenuProps,resourceAddress', 'original:file',
      'URL.createObjectURL(file)', 'function bindImagePan(', 'fitWidthZoom(viewportWidth,props.intrinsicWidth,props.horizontalInset)'
    ],
    has: [
      'function imageFit(width, height, naturalWidth, naturalHeight)',
      'function pinImagePoint(node, surface, clientX, clientY)',
      'const restore=image&&pinImagePoint(node,image,clientX,clientY);',
      'if(restore)restore();else if(anchor===void 0){node.scrollLeft=',
      'if((!image&&!event.ctrlKey)||props.signal.aborted)return;event.preventDefault();if(image)event.stopPropagation();',
      '"data-ag-image-port":agImage?"":void 0,style:agImage?{height:"calc(100% - 56px)"',
      'intrinsicWidth:width,imageHeight,', 'onClick:fitWidth,children:agFitLabel'
    ],
    gone: ['if(!event.ctrlKey||props.signal.aborted)return;event.preventDefault();showControls();']
  },
  {
    // Votes and bare /feedback share this dialog. Preserve all code and other languages.
    pkg: 'dsh-client-ui-message-feedback',
    stock: 'ebc0f6179ca5f716c46dcdd34fc668930fc2c0e7fa53042c98203d01a3865efc',
    ag: 'e7c999de065dd717b8d19350262d983346ce162214c08b580309c421a248b015',
    exactReplacements: true,
    has: [
      '"dialog.hint":`反馈记入会话日志。提交时不会上传日志。手动导出的日志可能包含本次和之前的反馈。`',
      '"dialog.hint":`Feedback goes in the session log. Submitting won’t upload the log. A manual export may include this and earlier feedback.`'
    ],
    gone: [
      '"dialog.hint":`填写详情以帮助我们改进体验，提交内容会包括当前对话的日志`',
      '"dialog.hint":`Add details to help us improve. Your submission will include the current conversation log.`'
    ]
  },
  {
    // Discover keeps the selection ID. Mask private index labels, errors and inherited icon URLs.
    pkg: 'dsh-client-ui-plugin-market',
    stock: '280dbeafaeee0b3c7e75d8b697de80451e96fc61db7edeb0d9236b043855600b',
    ag: 'dd196f45d0cc16426a533b028105c226b7a5523e32fa131aa57586394daf5a07',
    has: [
      "if (url.password || (url.username && url.protocol !== 'git+ssh:')) return true",
      'if (labelled.test(path)) return true',
      'path = decodeURIComponent(path)',
      "return origin + '… (' + (position + 1) + ')'",
      'new URL(index.url).host:"…"',
      'indexes.map((index,position)=>{const address=agMarketAddress(index.url,position);',
      'if(address!==index.url)return{id:index.url,label:index.title===void 0?address:resolveText(index.title)+" · "+address};',
      'state.indexes.map((index,position)=>',
      'SourceRow,{index,position,t,face,saving:',
      'function SourceRow({index,position,t,face,saving}){const address=agMarketAddress(index.url,position);',
      'children:address}', 'removeSourceNamed`,{url:address}',
      'children:address===index.url?index.error:t("readFailed")}',
      'return src===void 0||src===failed||(!src.startsWith("data:")&&agPrivateMarketURL(src))?'
    ],
    gone: [
      'new URL(index.url).host:index.url', 'indexes.map(index=>{const github=githubIndexName(index,resolveText);',
      'state.indexes.map(index=>', 'SourceRow,{index,t,face,saving:', 'function SourceRow({index,t,face,saving}){',
      'children:index.url}', 'removeSourceNamed`,{url:index.url}', 'children:index.error}',
      'return src===void 0||src===failed?'
    ]
  },
  {
    pkg: 'dsh-client-ui-settings-general',
    stock: 'd94ce8a045e78f05cb7f0844c0e9d9b7dbd65d54d7c5276c674538d76753d6f4',
    ag: '50d40ff5073f5aabb9902e361384580b9d6afde854fc672d1e87e393cd6a7ab6',
    has: ['function releaseText(', 'agEdition', 'window.addEventListener("ag-release-label",listener)',
      '"data-ag-version":true', 'const carrier=void 0;', 'About AG Desktop', '关于 AG Desktop',
      'e.options.id==="deepseek-chat-import"', 'Importing creates sessions in the selected workspace.',
      '导入会在所选工作区创建会话', 'onClick:reloadPage,children:t(`hostRelease.reload`)})]}),children:null})}'],
    gone: ['const UNLOCK_CLICKS_REQUIRED=5;', 'const version=`0.3.0-rc.1`;', 'const carrier=globalThis.dshDesktop;',
      'from:serviceFrom,to:serviceTo', 'from:pageFrom,to:pageTo']
  }
]
const PRESET_PINS = Object.freeze({
  chat: 'e111a73d35aadc0d0368f1022a25dc62cfb3556a23e652c24fa075518447b836',
  cordis: '43cdb2f654f0cc19da79da62cd3940215114b3ca298321ca6b1ec33aedccd3ca',
  minimal: 'fe16a3f788cda556b6c03029e4310a01e666ba749a26eca657911a1e3a71afc2',
  ptc: '79beac32279a727eb87dff00d0711b0ab993bd2ce079a93c503144692b28f92a',
  standard: 'c218f397bd59dc25064388c06e0940d21d6bf303bb8e2575c23eda283fbb6a2a'
})
const VOICE_LOCALES = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const VOICE = {
  input: {
    bundle: 'dsh-experimental-voice-input-bundle',
    yamlPin: '92477c3645409eb6ae68639ad5320b2fbcacaf8b404b0528448490ba484f89c9',
    client: 'dsh-experimental-client-ui-voice-input',
    clientPin: '914ebf92b9a85012afe6ef778b7f4c31059ff85597a62358cff00548c8e3df79',
    clientAg: {
      'win32-x64': '472a7070a6e0385307f1d74ba3b4dec308bfedc5d25fffd99d9a7c85571db3d1',
      'darwin-arm64': '4f1510200110ac73690575e2c55f8864a7d36970b7f53d12163e89db8855a074'
    },
    description: [
      '内置 SenseVoice 本地听写，可选麦克风和识别语言。',
      'Dictate offline with SenseVoice. Choose a microphone and a language.',
      '内蔵の SenseVoice で音声入力。マイクと言語を選べます。',
      'Dictado local con SenseVoice. Elige el micrófono y el idioma.',
      'Dictée locale avec SenseVoice. Choisissez le micro et la langue.',
      'Offline mit SenseVoice diktieren. Mikrofon und Sprache auswählen.',
      'Локальная диктовка SenseVoice с выбором микрофона и языка.',
      'Ditado local com SenseVoice. Escolha o microfone e o idioma.'
    ],
    // zh + en of the strings the client dictionary receives (markers; agSha covers every locale)
    client_copy: [
      '识别模型已随应用安装，录音在本机处理。文字会先填入草稿。',
      'The model is included. Audio stays on this computer and the transcript goes into your draft.',
      '自动模式只使用本机识别。只有在列表中手动选择云端识别，录音才会离开这台电脑。',
      'Automatic always stays local. Audio leaves this computer only if you choose cloud recognition in the list.',
      '麦克风未获允许。重新打开语音输入设置再授权，或检查 Windows 麦克风权限。',
      'Microphone access was denied. Reopen Voice input to allow it, or check Windows microphone permissions.',
      '录音会发送给所选云端服务，服务商可能另行收费。DeepSeek 需要单独配置的 API Key，不会使用 AG 的模型密钥。改回本地识别后，新录音只在本机处理。',
      'The selected cloud service receives your recording and may charge you. DeepSeek needs a separately configured API key. Your AG model key is never used. Switch to local recognition to keep new recordings here.',
      '手动选择云端识别后，服务商可能另行收费。「自动」只在本机识别。',
      'Cloud providers may charge separately. Automatic stays local.',
      'DeepSeek 需要单独配置的 API Key。可改用本地识别，录音只在本机处理。',
      'DeepSeek needs a separate API key. Use local recognition to keep recordings on this computer.'
    ],
    help: {
      zh: '点击输入框的麦克风开始或停止听写，校对草稿后再发送。默认和「自动」都在本机识别。只有在「识别服务」中手动选择云端，录音才会发送给所选服务商，可能另行收费。DeepSeek 需要单独配置的 API Key，不使用 AG 模型密钥。0.4.0 的 DeepSeek 选项需重新选择。',
      en: 'Dictate in the composer and review your draft before sending. The default and Automatic stay local. If you choose a cloud provider under Recognition service, it receives recordings and may charge you. DeepSeek needs a separate API key and never uses your AG model key. To keep using DeepSeek after 0.4.0, choose it again.'
    }
  },
  output: {
    bundle: 'dsh-read-aloud-bundle',
    yamlPin: '6c6618571fc3a7ac13feb504a5718a87afaefdec3c6059f47f3bdafd55b7eb86',
    client: 'dsh-client-ui-read-aloud',
    clientPin: '24e5df971ed2080cb50e1c3daafeba1b062a296baeeadfb5ab3fb7e3fbc81279',
    clientAg: {
      'win32-x64': '61cf453af088e9a39221ef3b6d49adf1dbe160061e3089947c47efe6aab07418',
      'darwin-arm64': '8e929a172f8b35f9db919ec97bf9448abd23bbdff8fc467e7f24b0e484470b7f'
    },
    description: [
      '默认使用 Windows 已安装的声音在本机朗读回复。',
      'Read replies locally with installed Windows voices by default.',
      '既定では Windows にインストールされた音声で応答を読み上げます。',
      'Por defecto, las respuestas se leen en este equipo con las voces de Windows.',
      'Par défaut, lecture locale avec les voix installées dans Windows.',
      'Standardmäßig lokal mit installierten Windows-Stimmen vorlesen.',
      'По умолчанию ответы озвучиваются локально голосами Windows.',
      'Por predefinição, as respostas são lidas localmente com as vozes do Windows.'
    ],
    client_copy: [
      '请选用与文字语言匹配的声音。可在 Windows 语音设置中添加其他声音。',
      'Match the voice to the text language. Add voices in Windows speech settings.',
      'DeepSeek 云端朗读说明',
      'DeepSeek cloud TTS guide',
      '默认使用 Windows 已安装的声音在本机朗读，不消耗 AG 额度。另行配置的云端服务会收到试听文本或回复片段，可能另行收费。DeepSeek 需要独立的 API Key。',
      'Read replies locally with installed Windows voices by default, at no AG cost. A separately configured cloud reader receives sample text or reply segments and may charge you. DeepSeek needs its own API key.',
      '试听失败。请检查朗读服务的 API Key 或余额。',
      'Couldn’t play the sample. Check the reader’s API key or balance.'
    ],
    help: {
      zh: '在这里试听和选择声音，在回复下方点击「朗读」。默认使用 Windows 系统声音，本机朗读不消耗 AG 额度。另行配置的云端服务会收到试听文本或回复片段，可能另行收费。DeepSeek 需要独立的 API Key。',
      en: 'Preview and choose a voice here. Select Read aloud under a reply. Windows voices run locally by default at no AG cost. A separately configured cloud reader receives sample or reply text and may charge you. DeepSeek needs its own API key.'
    }
  }
}
// Only the titles guide replaces the preview with two paragraphs. Require the full locale-specific prefix.
const TITLE_INSTRUCTIONS = {
  'DETAIL.zh.md': '默认情况下，为新会话生成侧栏标题可能会额外调用一次模型。开启此选项后，你再发消息时，AG_> 可能会把你在同一会话中发过的文字再次发给标题模型，包括插件暂停期间发的文字。更新标题可能会增加费用。\n\n无论是否开启此选项，停止回复后仍可能单独发出标题请求。根据标题模型的设置，请求可能发往其他已授权分组。',
  'DETAIL.md': 'By default, a new conversation may use one extra model call for its sidebar title. With this option on, AG_> may resend your earlier text from the same conversation to the title model whenever you send a message. This can include text sent while plugins were paused. Title updates may cost more.\n\nWith either setting, AG_> may send a separate title request after you stop a reply. The title model can use another authorised group if configured to do so.'
}
// plugin-guides.mjs: reviewed rendering of DETAIL.zh.md and DETAIL.md for each guide (instructions + stock
// guide without its preview image). auto-review, cot-translation and session-auto-resume carry the F10 wording
// (built in and always on; reasoning sent to a third-party translator; continued sessions may be charged), and
// session-auto-resume the F1 wording of d2b0a03c5 (each continuation is chosen in the recovery card).
const GUIDE_AG = {
  'client-ui-connectors': ['c0b50bd70ee156422c38b443c32074c1a6ceccfd06d2d2663c7c43a0e088fd59', 'c9c4d33fc0fa9667421df36093afe131f1dac608001c66474779a5b952130bef'],
  'cua-bundle': ['a420a320d7e54fd358813ecf908fdf1fd624e38d0cd4a44b2c436c9487177a62', '3e1b0de6c888086ddfebf9ba88d69fae21781a89ede89854f83b739f1eccbd7b'],
  'experimental-auto-review': ['989d476778efe5289726dabd98540ab1317d679d19d4654b3e6626f8be12f201', '6f6dc5c4e365afcaa403165828a87984398136a887be2738ee9ef11f849fe13f'],
  'experimental-badge-skill-bundle': ['592b42cb3a468d27802faf315100774278813b4a50b86d8399885b2d1dff9c34', '4cbf50dafeb61c927ea09271c4522d0d46a22554e6c49fe24596d61582aa8e21'],
  'experimental-cot-translation-bundle': ['a5f8d995e9aac4c0e471307f5cb59c458340ca177579f548b4cf4702b7a2468a', '1b92a2c1ac06610fcc909907c5f50dbca8ab115dc4d3e013e3a31cba83f3251e'],
  'experimental-forge-bundle': ['8866ed2186ee779e5d93a0eb49789f0e5c440399a5cc95f5dd74e6a84ed193c5', '3f86d298fbc268d8d772d69caa0f3dabfb2aa61178f2abe4bad3623209641ce5'],
  'experimental-inspector-profile': ['45c305d80389fba8655da970c9e08231fb7a7fea4f1309f8160b2ccd9396446e', 'ea104bdf88b2c1bcbe7899ba54034b0941742a91f1e0dee5360cefd4730213cf'],
  'experimental-plugin-market-bundle': ['e474f900a398f33cc60657ad2d6298823fcdaef1da5c5550c60b366b46bfe5f0', '0d76c812957ca8461f14d333ff41f6857efebdcb2edcb5a24834a6a8bb239375'],
  'experimental-ralph-bundle': ['c7d9f21a302eb204bbf04a5186d04cb2977bd7838186f425d7fe2c753c943afb', '2cdfe995d7a2a3509c2ad40769e932bf025e3a37f7751dcc293f966d7049c245'],
  'experimental-session-search': ['320d572980b20f752182f5badd28e27cefd9c6f1a4e83fcaaf3ed1833d71e11e', '7c26d2d98e4e464d9a05dad84cc523d2f98b043e6eb8a91c41effe1d0bff1767'],
  'experimental-session-titles-bundle': ['2cf337e9b9bef3133a4411bc3050481bf5eb694358606c83fcc41f9130537626', 'b289412b278e67f4735f192a195d0fbbe8e374d46bd6cd53f60d4a2c45fcbb8d'],
  'experimental-terminal-bundle': ['20009e949acb66be440084c3c9d04df88750cc104cad20f221670ec26c09813d', '5caf1db5b8287d60998000f0fd449349d49c68631e54a339cbecb8f1f69bf002'],
  'experimental-tool-worktree': ['bc50b3a1030bae735b29afbcf435e0e28309c3e6e5f115eac36afb9e11a61a9c', '2919df742acfc8ee9862a2050bd394c045c409041583a23c5a705804018c4f0f'],
  'session-auto-resume': ['0307c756fa7c86ff1a3811c76c8bb065496b7638f529d91cb5086d1f3fc422e3', '4749cd6c2db21924f1bb4f4981579fdaeae6178ff4f9d018061be21a3de66b73'],
  timeline: ['ed0cac42bbf76a2e37ba5d2df7b18c7fec55540d13382b1aca9b4f4e8a50e6f1', '6211b778d64076646635a9f44f728a03b44f87ba0a1ebf59ca60eeec6ecba8aa']
}
// stageDescriptions rewrites just meta.description on each provider row and the recovery card.
// The build pins the literal value. Independently bind both complete byte sequences here.
const DESCRIPTIONS = {
  'speech-to-text-deepseek': {
    zh: {
      stock: '28a909642da193ca03115a5daa72c5d26c1a372478cdeff1a285fa52b8a2a8ac',
      ag: '19c81ab49a013a5c40e9c431dea515a0969f2a75bdb0144b55a13bdb3c126b85',
      has: '"description": "手动选择后，录音会发送至 DeepSeek。需单独配置 API Key，可能另行收费。"',
      gone: '"description": "登录 DeepSeek 账号或配置 DeepSeek API Key 后，使用 DeepSeek 云端服务转写录音。"'
    },
    en: {
      stock: 'ddc6d7cbf0ed498a78bf13232d18f263175451240f69192338ac7624e5f04435',
      ag: '74bc7e9609e521352dbb73a18ca427e99cdc0c54a31c71ba8ee24bbbabe8f4da',
      has: '"description": "If you select DeepSeek, it receives recordings and may charge you. A separate API key is required."',
      gone: '"description": "Transcribe recordings with the DeepSeek cloud service through a DeepSeek account sign-in or a DeepSeek API key."'
    }
  },
  'text-to-speech-deepseek': {
    zh: {
      stock: 'b434147411caba0b29f52b39330db95b1cf866885ceaefa35bbefb1f4cc4e663',
      ag: '9c0e2c26c904e37a31c4808e298e83870459e898ea841648e52041e0ff92d35d',
      has: '"description": "另行配置此服务和 API Key 后，DeepSeek 会收到试听文本或回复片段，可能另行收费。"',
      gone: '"description": "登录 DeepSeek 账号或配置 DeepSeek API Key 后，使用 DeepSeek 云端服务合成语音。"'
    },
    en: {
      stock: 'bbe925a2979424c1a2c3a42650350b49d5bf789974095dbe8216c9471f375f49',
      ag: '3e64c96fcb01504db9bf424fcb497ea5e8b4a54fb45012e25de5d0c00186de74',
      has: '"description": "If set as the reader, DeepSeek receives sample or reply text and may charge you. It needs its own API key."',
      gone: '"description": "Synthesize speech with the DeepSeek cloud service through a DeepSeek account sign-in or a DeepSeek API key."'
    }
  },
  'session-auto-resume': {
    zh: {
      stock: 'c5e38daf719d6c988208fc610901dd2bfb9ae05547059e0cd8978fb95f4abe53',
      ag: '039caecb9162f370fa4a59a8484743d606899935e7bb981a2b1baa5bb4c4a142',
      has: '"description": "重启后，右上角的卡片会列出退出前智能体仍在工作的会话，由你选择要继续哪些。每个继续的会话各开始一个新回合，会产生模型调用。"',
      gone: '"description": "重启后，继续退出前智能体仍在工作的会话。每个会话各开始一个新回合，会产生模型调用，因此退出并不会终止这些工作。如果上次启动后很快就退出，右上角会先弹出卡片，询问要继续哪些会话。"'
    },
    en: {
      stock: 'd080b65028dcbb0d2ef578b61130e1ce0f3285895d877b76ea16911b77f9f6cc',
      ag: '2647d003988ed1c1ce1e14040e199b2457ec74663f06fc207cb0eb0ef6e8ca96',
      has: '"description": "After a restart, a card at the top right lists the sessions whose agents were still working when the app quit, and you choose which ones to continue. Each one you continue starts a new turn, which uses model calls."',
      gone: '"description": "After a restart, continues the sessions whose agents were still working when the app quit. Each one starts a new turn, which uses model calls, so quitting does not stop the work. If the app quit soon after starting, a card at the top right first asks which ones to continue."'
    }
  }
}
const CUA_SERVICED = Object.freeze({
  'Microsoft.Bcl.AsyncInterfaces': '43137785829bcfd65fac031f1f7db4d7a6cdb872ae0202ed207913f6774a8bca',
  'System.Text.Encodings.Web': '60c7ccb7c0c39b391d1cfd15053cb0a83f7f5ac15d35df188cfadae5d46cc166',
  'System.Text.Json': '35161a3f03e5112304809de4603ac41182dcbd003a028518ce67d9ce6727c037',
  'System.IO.Pipelines': '6ee3866c537cf73d68967a9b648465816950522220703b1c8117a966453a374a'
})
export const CUA_WIN_HELPER = NS + 'dsh-cua-windows/native/bin/win-x64/'
const CUA_HELPER_STOCK_PIN = '10ad8a619688042e9a41bd650969b15bbda9433a11f9e6211852470a8f2df6bc'
const CUA_MAC_MANIFEST = { path: NS + 'dsh-cua-macos/cua-helper.json', sha: '10bdbcdfd2353da40f63090dcfae7a80e8691f143847e3cec610389ea2320c86' }
const MAC_NODE_SHA = '266dec4dce3a6cdcf5cdc38722a00cf5ae6a12cc51068d2a227655bbb75751ec'
const NODE_LICENSE_SHA = '8e603aa87c70d36e497004f0dec63111511cb61b7d65ace12e10ea791599286c'

/** Plugin rows the AG host disables in the desktop profile: host.mjs patch(), including ...managedRows (F7). */
const HOST_DISABLED = [
  'authentication-token',
  'deepseek-account',
  'desktop-product-telemetry',
  'plugin-package-inventory-deepseek',
  'session-log-deepseek',
  'ui-settings-session-log',
  'product-analytics',
  'ui-brand-official',
  'ui-settings-account',
  'ui-account-notifications',
  'agent-default-model',
  // runtime/ag-ui/managed.mjs (F7): no second model route, no unusable remote sign-in. Each row exists in the
  // stock desktop profile (dsh-base: llm-deepseek, llm-deepseek-account; dsh-web-app: ui-settings-models,
  // remote-connection).
  'llm-deepseek',
  'llm-deepseek-account',
  'ui-settings-models',
  'remote-connection',
  // runtime/ag-ui/managed.mjs (legacy search withdrawal, 175cb5cbc): the stock DeepSeek search and fetch providers
  // send any stored DeepSeek key or sign-in to api.deepseek.com. Both rows are in dsh-base. host.mjs launch() mounts
  // managedWeb (a never-ready "No web search" provider) before AG's routes, so Automatic keeps web_search withheld:
  // RG-005 holds that mount and its place.
  'web-search-deepseek',
  'web-deepseek-api'
]

/**
 * 64-hex values in a policy that must also appear in the build scripts (PN-005). Output pins (agSha of anything
 * but an 'ag-pin' modification) are rendered results, not build-script receipts, so they are not listed.
 */
export function policyPins(policy) {
  const pins = new Map()
  const add = (v, label) => {
    if (typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) pins.set(v, label)
  }
  for (const m of policy.mods ?? []) {
    // Description inputs are literal text in plugin-guides, independently hashed by FL-004.
    if (m.group !== 'description') add(m.stockSha, m.id)
    if (m.verify === 'ag-pin') add(m.agSha, m.id)
  }
  for (const u of policy.unmodified ?? []) add(u.sha, u.id)
  for (const [k, v] of Object.entries(policy.scriptPins?.known ?? {})) add(k, v)
  for (const [k, v] of Object.entries(policy.scriptPins?.otherTarget ?? {})) add(k, v)
  add(policy.macNodeSha, 'mac node binary')
  add(policy.nodeLicenseSha, 'Node LICENSE text')
  return pins
}

/** Build the built-in policy for a target. Plain data and strings only (it is serialised into reports). */
export function defaultPolicy(target, { sibling = true } = {}) {
  const mac = target === 'darwin-arm64'
  const sys = t => (mac ? t.replaceAll('Windows', 'macOS') : t)
  const mods = []
  const mod = m => mods.push({ expect: 'modified', ...m })
  for (const r of CLIENT_RECEIPTS)
    mod({
      id: 'client:' + r.pkg, group: 'client', presentation: true, verify: 'markers',
      path: NS + r.pkg + '/lib/client.js', stockSha: r.stock, agSha: r.ag,
      has: [...r.has], gone: [...r.gone], ...(r.retained ? { retained: [...r.retained] } : {}),
      ...(r.forbidden ? { forbidden: [...r.forbidden] } : {}),
      ...(r.exactReplacements ? { exactReplacements: true } : {})
    })
  // uiCopy stages four Host projections outside the presentation list.
  mod({
    id: 'host:dsh-mcp-client', group: 'host', verify: 'markers',
    path: NS + 'dsh-mcp-client/lib/index.js',
    stockSha: '2b75e7f32dd32674cc634eaadd62d51a2686c38eafc5cf9504089472cb39cd5b',
    agSha: 'fd893a801fa12fb2db69a672aa0d8fc4cfdc0dbe5e0ba767bc222910b1cfbaa9',
    has: ['<title>AG_></title>', '请关闭此页，返回 AG_> 确认连接状态。', 'Close this page and return to AG_> to check the connection status.',
      '请返回 AG_> 查看连接状态，按需重试。', 'Return to AG_> to check the connection status and try again if needed.'],
    gone: ['<title>DSH</title>', '回到 DSH 查看连接结果。', 'check the connection in DSH.', '请回到 DSH 重试。', 'Return to DSH to try again.']
  })
  mod({
    id: 'host:dsh-mcp-account', group: 'host', verify: 'markers',
    path: NS + 'dsh-mcp-account/lib/index.js',
    stockSha: 'd1bc7aeac8c84bf4c6eac4c19dcc1c3cf1e9f83c6d5e02d0ca91faecf1e1e18c',
    agSha: '68e1898f584f9d0a10f5ea555adbbf1fe4f9d648f4a810c58884093dd7d9ab33',
    has: [
      'detail: copy.detail.connected,\n\t\t\t\t...(function replacementFailure(attempt, result)',
      "attempt?.phase !== 'failed'", "result?.kind !== 'connect'", "result.outcome !== 'failed'",
      'result.id !== attempt.id', "attempt.lastError === 'MCP OAuth cleanup failed'",
      'Cleanup failed after reauthorization. Check which account is connected before continuing.',
      '重新授权后清理失败，请先核对当前连接的账户。',
      'Reauthorization failed. Your previous account is still connected.', '重新授权失败，原账户仍保持连接。',
      'return { failure: { text } }', '})(attempt, view.result),'
    ],
    gone: ['detail: copy.detail.connected,\n\t\t\t\tnotes: [],']
  })
  mod({
    id: 'host:dsh-session-auto-resume', group: 'host', verify: 'markers',
    path: NS + 'dsh-session-auto-resume/lib/index.js',
    stockSha: 'd2f3edf58d59578b6c2d99ed32663a264347bc9d8448804e7b108e6638059bf8',
    agSha: '767e93d8fd74a0ed80483187fcdfd526892bbb75a952e4d1ef27e93b9145a5a1',
    has: [
      'function agDismiss(', 'AG_DISMISS_PENDING', 'AG_DISMISS_UNSAVED',
      'host.items.get(sessionId) !== reserved', 'item.errorCode !== undefined) continue;',
      "throw Error('Cancellation was not saved')"
    ],
    gone: ['if (status === "awaiting-decision") this.forget(sessionId);'],
    // This attribution is deliberately unchanged. It cannot distinguish the patch from stock.
    retained: ['source: { kind: "session-auto-resume" }']
  })
  // Only output copies change. Keep DSH's registry, approval, retry and update calls verbatim.
  mod({
    id: 'host:dsh-plugin-manager', group: 'host', verify: 'markers',
    path: NS + 'dsh-plugin-manager/lib/index.js',
    stockSha: '38c364fab0d24b29609878cd1d0538cee4c73482ef28947c763a5dd0a1080aca',
    agSha: '98e7dba8ef66336c9fe9fc5af2f0da5fd8c9a65bc147bb5694d4e5cf36eebb32',
    forbidden: [...RETIRED_PLUGIN_HOOKS],
    has: [
      ...PLUGIN_OUTPUT,
      'const log = agLogFile(__addDisposableResource(env_1, await open(logPath, "wx", 384), true));',
      'await log.write(bytes, kind);',
      "const ready = lines(value.toString('utf8'), stream)\n      if (ready) return file.write(ready)",
      "const end = lines('', undefined, true)\n        if (end) await file.write(end)",
      'const probe = execa(command, args, {', 'const report = await agGitReport(probe, options, log, spec.host);',
      'if (report) return { ...report, argv: recordedArgv.map(agDiagnostic), logPath };',
      "const output = truncated ? '…' : agDiagnostic(raw)\n  await log.write(output)",
      'kind: classifyInstallFailure({ log: raw, timedOut: result.timedOut })',
      'event = agLogChunk(agJobs.get(owner), event)\n  }\n  owner.emit(key, agDisplay(event))',
      'agEmit(this.ownerContext, "plugin-manager/install-log", {',
      'agEmit(this.ownerContext, "plugin-manager/install-state", {',
      'agEmit(this.ownerContext, "plugin-manager/update-state", {',
      'logger.warn("Could not read pending build approvals after pnpm failed", agDiagnostic(messageOf(error)))',
      "for (const key of ['error', 'packageResult', 'target', 'registries', 'warnings'])\n    if (key in result) shown[key] = agDisplay(result[key])",
      "if (shown.packageResult?.truncated) {\n    shown.packageResult.output = '…'",
      "shown.error.diagnostic === result.packageResult.output) shown.error.diagnostic = '…'",
      'return agResult(settled);'
    ],
    gone: [
      'const log = __addDisposableResource(env_1, await open(logPath, "wx", 384), true);',
      'await log.write(bytes);', 'stderr: {\n\t\t\t\tfile: logPath,\n\t\t\t\tappend: true\n\t\t\t}',
      'this.ownerContext.emit("plugin-manager/install-log", {',
      'this.ownerContext.emit("plugin-manager/install-state", {',
      'this.ownerContext.emit("plugin-manager/update-state", {',
      'logger.warn("Could not read pending build approvals after pnpm failed", error)', 'return settled;'
    ],
    retained: [
      'function registryPlan(requested, configured) {',
      'const plan = registryPlan(options?.registry, await this.registries());\n\t\t\tconst registry = plan[0];',
      'this.askRegistries(spec.trim(), INSPECT_FIELDS, plan, parsed, signal)',
      'async askRegistries(spec, fields, plan, parsed, signal) {',
      'const plan = registryPlan(options?.registry, await this.registries());\n\t\t\t\t\tlet run;',
      'if (stopped()) throw new InstallCancelledError();\n\t\t\t\t\t\tresult.registries.push(registry);',
      'const jobId = randomUUID();\n\t\t\tconst argv = ["pnpm", ...args];',
      '...registryArguments(registry)\n\t\t\t\t\t\t], control.abort.signal, requestId, options?.expected);',
      'await approveBuilds(this.profile.dir, options.approvedBuilds);',
      'const listing = await this.askRegistries(name, VERSION_LIST_FIELDS, plan, target.parsed, signal);',
      'const result = await settled("install", spec, this.installBundle(spec, {',
      'restore: await settled("install", previous, this.installBundle(previous, {',
      'kind: classifyInstallFailure({\n\t\t\t\t\t\tlog: result.output,'
    ]
  })
  // stageProjectDirectory runs independently of the three uiCopy Hosts.
  mod({
    id: 'host:dsh-api-session-controller', group: 'host', verify: 'markers',
    path: NS + 'dsh-api-session-controller/lib/index.js',
    stockSha: 'b01d403a8519fe3f1b18fd7f4a1733b345c0465582776f594d8d13b3b0310c28',
    agSha: '2cf80b22d4afe4fbae778a63f642f7da4af6efa5453ba2337a45f0c0e5443330',
    has: [
      'import { mkdir, realpath, stat } from "node:fs/promises";',
      'async function agProjectDirectory(cwd, registered) {',
      "if (registered || error?.code !== 'ENOENT') throw error",
      "if (!info.isDirectory()) throw Object.assign(new Error('ENOTDIR: expected a project directory')",
      "if (registered && (await realpath(cwd)) !== cwd) throw new Error('Registered project directory changed')",
      'created = await this.agents.createSession({\n\t\t\t\tregistered: workspace !== void 0,',
      'async claim(sessionId, request) {\n\t\tif (request.registered) await agProjectDirectory(request.cwd, true);',
      'this.createMinted(request,', 'createMinted(request, composition) {',
      'this.createAgent(sessionId, request,', '), request, composition);',
      'async createAgent(sessionId, { cwd, registered }, composition)',
      'await agProjectDirectory(cwd, registered);'
    ],
    gone: [
      'import { mkdir } from "node:fs/promises";',
      'this.createMinted(request.cwd,', 'createMinted(cwd, composition) {',
      'this.createAgent(sessionId, request.cwd,', '), cwd, composition);',
      'async createAgent(sessionId, cwd, composition)',
      'await mkdir(cwd, { recursive: true });'
    ]
  })
  // media-choice.mjs runs after voice-copy. These eight files are outside the uiCopy receipt list.
  mod({
    id: 'host:dsh-experimental-speech-to-text', group: 'host', verify: 'markers',
    path: NS + 'dsh-experimental-speech-to-text/lib/index.js',
    stockSha: 'dd096dc7d1fd34e9a8fc6de311a696643f12178d660b48889157793fd18338b9',
    agSha: 'a5a26c6a8c40298a4bfae922a54e75a6316aab6e62abf6ec463fabb56dabc7f2',
    has: [
      'agChoice: this.agChoice().revision',
      'spec.agChoice !== live.revision || live.providerId !== spec.provider.info.id',
      '...(cloud ? [choice.signal] : [])'
    ],
    gone: ['selection: this.selection()', 'AbortSignal.any([signal, registration.lifetime.signal])']
  })
  mod({
    id: 'host:dsh-experimental-api-speech-to-text', group: 'host', verify: 'markers',
    path: NS + 'dsh-experimental-api-speech-to-text/lib/index.js',
    stockSha: '3c50a96b2719e9e06b32b696f3eb4847ba51b5b6654b9fcea04f498d9813858b',
    agSha: '5927df7b73c6dce2fe967378d64fedcf8f4bd8d57e209ecccef619a517fe25a0',
    has: ['speechToText.resolve({ agChoice: request.agChoice,'],
    gone: ['speechToText.resolve({\n']
  })
  mod({
    id: 'host:dsh-experimental-api-speech-to-text/lib/typert.host.js', group: 'host', verify: 'markers',
    path: NS + 'dsh-experimental-api-speech-to-text/lib/typert.host.js',
    stockSha: '4de7fcc652ffa7464dbeee18edb4594cfc4b7a73b2c31647ef4f0a56b8072ef7',
    agSha: 'badcb5d6808bab69c9f368279a8bde9767cfe9139850a602a629ac31eccf5afc',
    has: [
      '"agChoice":{"type":"string"},"audioBase64"',
      '\'agChoice\': z.string().readonly().optional(),\'providerId\'',
      '\'agChoice\': z.string().readonly().optional(),\'audioBase64\'',
      'readonly agChoice?: string;'
    ],
    gone: ['"properties":{"audioBase64":{"type":"string"}']
  })
  mod({
    id: 'client:dsh-experimental-api-speech-to-text/lib/typert.remote-client.js', group: 'client', verify: 'markers',
    path: NS + 'dsh-experimental-api-speech-to-text/lib/typert.remote-client.js',
    stockSha: '0721184dfe957dd8b9db2b0e4ed399ba87439637324712e6637a79fe06e057bb',
    agSha: '35b64e00f8fc58a436e37e52397f4520bc0125fbf3645c83ac438e9e798caa12',
    has: [
      '"agChoice":{"type":"string"},"audioBase64"',
      '\'agChoice\': z.string().readonly().optional(),\'providerId\'',
      '\'agChoice\': z.string().readonly().optional(),\'audioBase64\''
    ],
    gone: ['"properties":{"audioBase64":{"type":"string"}']
  })
  mod({
    id: 'host:dsh-speech-to-text-deepseek', group: 'host', verify: 'markers',
    path: NS + 'dsh-speech-to-text-deepseek/lib/index.js',
    stockSha: 'fdb34a77387080adc0e832a34b69a92d5634df35fd5a092a5f38c24efb8bf977',
    agSha: 'e87075272567b8a327ad8cf3c102f565a0785406ed110acfa4da85300031988f',
    has: [
      'choice.providerId !== options.providerId',
      'authorization.endpoint !== "https://api.deepseek.com/v1/tools/asr"',
      'authorization.revoked?.throwIfAborted()'
    ],
    gone: ['console.error(LOG_TAG,', 'outcome.diagnostic']
  })
  mod({
    id: 'host:dsh-experimental-client-ui-cot-translation', group: 'host', verify: 'markers',
    path: NS + 'dsh-experimental-client-ui-cot-translation/lib/index.js',
    stockSha: '28dc0b0769a6b4f7e7a324a59d728a24c569a2f0d0c5c01ef2a9b5ecb304142d',
    agSha: 'd14e76d62bec2fef6831f74e2d7c1071628de05d9fa9d732ab810c026cb70151',
    has: [
      'this.agChoice() !== choice',
      'this.ctx.translator.agDisclosed(spec.provider)',
      'filter(p => this.ctx.translator.agDisclosed(p))',
      'return await send(this.resolveSelected(spec))'
    ],
    gone: [
      'this.ctx.translator.translate(spec, signal)',
      'this.ctx.translator.translate(this.resolveSelected(spec), signal)'
    ]
  })
  mod({
    id: 'client:dsh-experimental-client-ui-cot-translation', group: 'client', verify: 'markers',
    path: NS + 'dsh-experimental-client-ui-cot-translation/lib/client.js',
    stockSha: '0e7a4737149d586c43a086343463a088d28079a6955dcf0d3eac36404cf51e57',
    agSha: '2b8ea984ad26560c18540e1e66c6856c769466ae9b1b0b4adf03bdfe738a2c2e',
    has: [
      'agAccepted.current!==agKey',
      'agAccepted.current=null;controller.failed=true',
      'agAccepted.current=agKey;translation.current?.retry()'
    ],
    gone: ['preferences.provider,targetLanguage,maxTextChars,translate]', '()=>{translation.current?.retry()},[]']
  })
  mod({
    id: 'host:dsh-experimental-translator', group: 'host', verify: 'markers',
    path: NS + 'dsh-experimental-translator/lib/index.js',
    stockSha: '0a0b82ef0d3d7c951872e9d46e215ff52e0756b2bbfb8298c2fe7bf5db286efd',
    agSha: 'df02a92395190d12e6b04aa7e42804536433bae6f5253aa4878e5a6f969eedc3',
    has: [
      'if (readOnly) return await operation({ request: live, result: live })',
      'spec.agCheck();',
      '!agDisclosed(spec.provider, config)',
      'config.bingEndpoint === \'https://edge.microsoft.com/translate/translatetext\'',
      'config.googleEndpoint === \'https://translate.googleapis.com/translate_a/single\''
    ],
    gone: ['run(id, identity, signal, operation) {']
  })
  for (const kind of ['input', 'output']) {
    const v = VOICE[kind]
    mod({
      id: 'client:' + v.client,
      group: 'client',
      verify: 'markers',
      path: NS + v.client + '/lib/client.js',
      stockSha: v.clientPin,
      agSha: v.clientAg[mac ? 'darwin-arm64' : 'win32-x64'],
      has: [
        ...v.client_copy.map(t => JSON.stringify(sys(t))),
        ...(kind === 'input' ? [
          'providerId:active.selection.providerId,agChoice:active.selection.agChoice',
          '"agChoice":zod.z.string().readonly().optional(),"audioBase64"',
          '"agChoice":zod.z.string().readonly().optional(),"providerId"'
        ] : [])
      ],
      gone: kind === 'input' ? [
        'providerId:active.selection.providerId,language:active.selection.language',
        '"unavailable.sign-in-required":`登录 DeepSeek 账号或配置 API Key 后即可使用，无需下载模型`',
        '"unavailable.sign-in-required":`Sign in to DeepSeek or configure an API key to use it. No model download is needed.`'
      ] : [
        '"settings.signInRequired":`登录 DeepSeek 账号或配置 API Key 后，回复下方会显示朗读按钮`',
        '"settings.signInRequired":`Sign in to DeepSeek or configure an API key to show the Read aloud button under replies`'
      ]
    })
    mod({ id: 'voice-yaml:' + kind, group: 'voice', verify: 'voice-yaml', kind, path: NS + v.bundle + '/cordis.patch.yml', stockSha: v.yamlPin })
    VOICE_LOCALES.forEach((loc, i) =>
      mod({ id: 'voice-locale:' + kind + ':' + loc, group: 'voice', verify: 'voice-locale', path: NS + v.bundle + '/locale/' + loc + '.json', expectedDescription: sys(v.description[i]) })
    )
    for (const lang of ['zh', 'en'])
      mod({
        id: 'voice-doc:' + kind + ':' + lang,
        group: 'voice',
        verify: 'voice-doc',
        path: NS + v.bundle + '/docs/' + (lang === 'zh' ? 'DETAIL.zh.md' : 'DETAIL.md'),
        expectedText: sys(v.help[lang]) + '\n'
      })
  }
  for (const [name, sha] of Object.entries(PRESET_PINS))
    mod({ id: 'preset:' + name, group: 'preset', verify: 'preset-compaction', path: NS + 'dsh-web-app/presets/' + name + '.patch.yml', stockSha: sha })
  for (const [key, [zh, en]] of Object.entries(GUIDE_AG))
    for (const [file, agSha] of [['DETAIL.zh.md', zh], ['DETAIL.md', en]])
      mod({
        id: 'guide:' + key + ':' + file, group: 'guide', verify: 'guide', path: NS + 'dsh-' + key + '/docs/' + file, agSha,
        ...(key === 'experimental-session-titles-bundle' ? { instructions: TITLE_INSTRUCTIONS[file] } : {})
      })
  for (const [key, languages] of Object.entries(DESCRIPTIONS))
    for (const [lang, d] of Object.entries(languages))
      mod({ id: 'description:' + key + ':' + lang, group: 'description', verify: 'markers', path: NS + 'dsh-' + key + '/locale/' + lang + '.json', stockSha: d.stock, agSha: d.ag, has: [d.has], gone: [d.gone] })
  if (!mac) {
    mod({ id: 'cua-win:cua-helper.json', group: 'cua', verify: 'cua-helper-json', path: CUA_WIN_HELPER + 'cua-helper.json', stockSha: CUA_HELPER_STOCK_PIN })
    mod({ id: 'cua-win:exe.config', group: 'cua', verify: 'cua-exe-config', path: CUA_WIN_HELPER + 'dsh-cua-windows.exe.config', serviced: Object.keys(CUA_SERVICED) })
    for (const [lib, sha] of Object.entries(CUA_SERVICED))
      mod({ id: 'cua-win:' + lib, group: 'cua', verify: 'ag-pin', path: CUA_WIN_HELPER + lib + '.dll', agSha: sha })
  }
  const additions = mac
    ? [
        {
          id: 'add:cua-animator-mac',
          re: '^' + (NS + 'dsh-cua-animations/native/bin/darwin-arm64/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          required: ['dsh-cua-animator', 'dsh-cua-animator.json', 'WindowBorder.metal'],
          count: 3,
          verify: 'animator-json',
          json: 'dsh-cua-animator.json',
          binary: 'dsh-cua-animator'
        }
      ]
    : [
        {
          id: 'add:cua-animator-win',
          re: '^' + (NS + 'dsh-cua-animations/native/bin/win32-x64/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          required: ['dsh-cua-animator.exe', 'dsh-cua-animator.exe.config', 'dsh-cua-animator.json'],
          count: 20,
          verify: 'animator-json',
          json: 'dsh-cua-animator.json',
          binary: 'dsh-cua-animator.exe'
        }
      ]
  const unmodified = [
    { id: 'same:sensevoice-assets', path: NS + 'dsh-experimental-speech-to-text-sensevoice/runtime/assets.json', sha: 'd46d8e9dd0493725535997100bd2c1389fd3d0ddc5d2e2aefa5495a996d3f5d5' },
    ...(mac ? [{ id: 'same:cua-macos-manifest', path: CUA_MAC_MANIFEST.path, sha: CUA_MAC_MANIFEST.sha }] : [])
  ]
  // F4 at 10122e0b8: startup-recovery dispatches to the ordinary profile loader or the private paused boot.
  // The latter uses dsh-app-boot, isolated profile paths and five computed loads (see README). The saved home
  // override may supply literal web provider ids. Off switches come from both profile and home. Saved profile
  // access is scoped to four consumers. The editor and settings subclasses still refuse writes.
  // plugin-consent.mjs (F10, inserted by presets.mjs permissions()): refuses agent opt-ins to the two billable or
  // data-sharing bundles in tools/pre-execute and as a tool guard; it imports only node: built-ins.
  const adapterTop = ['ask.mjs', 'desktop-host.mjs', 'draft.mjs', 'host.mjs', 'paths.mjs', 'paused-config.mjs', 'plugin-consent.mjs', 'presets.mjs', 'startup-recovery.mjs', 'worker.mjs']
  // ag-ui/ is copied whole by runtime.mjs. instructions.mjs (F8, user-global AGENTS.md links: host.mjs settles the
  // linked copies before runProfile; guardInstructions(), installed by tools.mjs, and instructionBarrier, mounted by
  // index.mjs with DSH, hold every agent/pre-step until they are checked and refuse it while an old copy cannot be
  // removed, which AD-003 keeps tied to an event the engine still names) and retry.mjs (F5, bounded rate-limit retry)
  // import only node: built-ins or nothing. managed.mjs (F7 rows, the legacy search withdrawal, managedWeb, and the
  // voice boundary's renamed DeepSeek speech services) and web-search.mjs (F6, web_search through a linked MCP tool,
  // bound to the session and connector reviewed in tools/pre-execute) import WebError from @deepseek-ai/dsh-web.
  // quit-inspection.mjs (F1/F12, quit inspection, and resumeRowsFor: session-auto-resume always asks while the
  // person's own limits are kept) imports nothing.
  const adapterUi = [
    'client.js',
    'fork-save.mjs',
    'held-input.mjs',
    'history-text.mjs',
    'history-worker.mjs',
    'images.mjs',
    'import-session.mjs',
    'index.mjs',
    'instructions.mjs',
    'links.mjs',
    'local-history.mjs',
    'managed.mjs',
    'mcp-channel.d.mts',
    'mcp-channel.mjs',
    'mcp-credentials.mjs',
    'orchestra.mjs',
    'package.json',
    'picture-intent.mjs',
    'quit-inspection.mjs',
    'retry.mjs',
    'speech.mjs',
    'tools.mjs',
    'web-search.mjs',
    'workflows.mjs'
  ]
  // RG-005: <receiver>.plugin(…) mounts per adapter module, in source order. host.mjs mounts managedWeb before AG's
  // routes (orchestra), so no step sees web_search while no search provider is chosen. ag-ui/index.mjs mounts the F8
  // instruction barrier with DSH, so a turn DSH starts by itself waits for AG's AGENTS.md check. paused-config.mjs
  // provides the write-refusing editor and settings service of a paused launch (F4).
  const mounts = {
    'host.mjs': [
      'sharedTexture from ./desktop-host.mjs',
      'managedWeb from ./ag-ui/managed.mjs',
      'orchestra() from ./ag-ui/orchestra.mjs',
      'desktopAuth = * from @deepseek-ai/dsh-host-authentication-desktop'
    ],
    'paused-config.mjs': ['PausedConfigEditor from local', 'PausedSettings from local', 'PluginPackages from @deepseek-ai/dsh-app-boot'],
    'ag-ui/index.mjs': ['if (!paused) linkedWebSearch = * from ./web-search.mjs', 'instructionBarrier from ./instructions.mjs']
  }
  // AD-003: source order, receiver, method, name and argument count. A set alone loses both the nested
  // before-review hook (one of three prepare listeners) and the distinction between listening and notifying.
  const eventCalls = {
    'ag-ui/orchestra.mjs': [
      ['ctx.emit', 'llm/models-updated', 2],
      ['ctx.emit', 'llm/models-updated', 2],
      ['ctx.on', 'agent/inbox/inserted', 3],
      ['ctx.on', 'agent/inbox/discarded', 3],
      ['ctx.on', 'agent/inbox/claimed', 3],
      ['ctx.on', 'agent/request', 3],
      ['ctx.on', 'user-questions/request', 3],
      ['ctx.on', 'approval/request', 3],
      ['ctx.on', 'session/event', 3],
      ['ctx.on', 'subagent/start', 3],
      ['ctx.on', 'subagent/end', 3],
      ['ctx.on', 'agent/inbox/inserted', 3],
      ['ctx.on', 'agent/turn-stopping', 3],
      ['ctx.on', 'agent/request-error', 3],
      ['ctx.on', 'llm/stream', 3],
      ['ctx.on', 'llm/stream', 3],
      ['ctx.on', 'llm-pi-ai/request-headers', 3],
      ['ctx.on', 'system-prompt/assemble', 3],
      ['ctx.on', 'session/event', 3],
      ['ctx.emit', 'system-prompt/change', 1]
    ],
    'ag-ui/images.mjs': [
      ['ctx.on', 'session/event', 3],
      ['ctx.on', 'session/disposed', 3],
      ['ctx.on', 'agent/disposed', 3],
      ['ctx.on', 'subagent/start', 3],
      ['ctx.on', 'subagent/end', 3],
      ['ctx.on', 'tools/pre-execute', 3],
      ['ctx.on', 'agent/pre-step', 3]
    ],
    'ag-ui/held-input.mjs': [
      ['agent.ctx.on', 'agent/inbox/inserted', 2],
      ['agent.ctx.on', 'agent/inbox/discarded', 2],
      ['agent.ctx.on', 'agent/status', 2],
      ['ctx.on', 'agent/created', 3],
      ['ctx.on', 'agent/inbox/claimed', 3],
      ['ctx.on', 'schedule/resolve-agent', 3]
    ],
    'ag-ui/instructions.mjs': [
      ['ctx.on', 'agent/pre-step', 3],
      ['ctx.on', 'agent/pre-step', 3]
    ],
    'ask.mjs': [
      ['ctx.on', 'internal/status', 2],
      ['ctx.on', 'session/event', 3],
      ['ctx.on', 'permission-presets/catalog-changed', 2],
      ['ctx.on', 'tools/pre-execute', 3],
      ['ctx.on', 'agent/pre-step', 3],
      ['ctx.on', 'subagent/start', 3],
      ['ctx.on', 'subagent/end', 3],
      ['ctx.on', 'session/disposed', 3],
      ['ctx.on', 'approval/request', 3],
      ['ctx.waterfall', 'approval/request', 4],
      ['ctx.on', 'tools/execute', 3],
      ['ctx.on', 'tools/pre-execute', 3],
      ['ctx.on', 'tools/pre-execute', 2]
    ],
    'ag-ui/web-search.mjs': [
      ['ctx.emit', 'web/providers-changed', 1],
      ['ctx.on', 'tools/pre-execute', 2],
      ['ctx.on', 'tools/execute', 2],
      ['ctx.on', 'tools/change', 2],
      ['ctx.on', 'settings/document-updated', 2]
    ]
  }
  // Required wiring beyond the event names. Both enabled rows must still be inserted together.
  // A bare tools.guard, an uncalled protectAuto or an unconditional web refresh changes the contract.
  const eventSites = {
    // Cordis removes ctx.on listeners at unload. The process listener and
    // outstanding requests belong to an effect on the plugin's own fiber.
    'ag-ui/orchestra.mjs': [
      'ctx.effect(() => { process.on("message", receive) return () => { ' +
      'if (connected) connections.set(ctx, { english, routes, links, turns, loops, queued }) connected = false process.off("message", receive) ' +
      'for (const wait of pending.values()) wait.abort() for (const active of stages.values()) active.controller.abort() tools.dispose() } })',
      'pending.set(message.id, { finish, abort }) signal.addEventListener("abort", abort, { once: true })',
      'const forks = forkSaves(ctx)',
      'ctx.on("session/event", (session, event) => { forks.observe(session, event) ' +
      'const loop = loops.get(session) const turn = event.data?.turn ' +
      'if (event.type === "turn/start" && Number.isSafeInteger(turn) && (!loop || turn > loop.turn)) ' +
      'loops.set(session, { turn, step: 0 }) else if (loop && !loop.ended && turn === loop.turn) { ' +
      'if (event.type === "step/start" && event.data.step === loop.step + 1) loop.step++ ' +
      'if (event.type === "turn/end") loop.ended = true } const record = children.get(session.id)',
      'const userInput = message => message?.role === "user" && message.id && message.source?.kind === "user" && message.source.rpcId',
      'ctx.on("agent/inbox/inserted", ({ agent, message }) => { if (!userInput(message) || children.has(agent.session.id)) return',
      'if (!queue.has(message.id)) queue.set(message.id, { provider, model, reasoningEffort, stamp: routes.get(provider)?.stamp })',
      'ctx.on("agent/inbox/discarded", ({ agent, message }) => { queued.get(agent.session)?.delete(message.id)',
      'ctx.on("agent/inbox/claimed", ({ agent, message, turn }) => { const loop = loops.get(agent.session) ' +
      'if (!loop || loop.turn !== turn || loop.ended || !userInput(message)) return ' +
      'const queue = queued.get(agent.session) const route = queue?.get(message.id) queue?.delete(message.id) ' +
      'if (loop.step) return const current = agent.model.current() ' +
      'if (!route || !current || route.provider !== current.provider || route.model !== current.model || ' +
      'route.reasoningEffort !== current.reasoningEffort || (loop.input && loop.input.stamp !== route.stamp)) ' +
      'loop.conflict = true loop.input = { ...route, id: message.id, rpcId: message.source.rpcId }',
      'ctx.on("agent/request", ({ agent, turn, step, signal }, next) => { const loop = loops.get(agent.session) ' +
      'if (loop && !loop.ended && loop.turn === turn && loop.step === step && !loop.signal) loop.signal = signal return next()',
      'const previous = turns.get(session) const input = loop?.input const fresh = input && !loop.admitted && loop.step === 1 ' +
      'const prior = fresh ? input : previous const { provider, model } = options ' +
      'if ((isAgentLoopRequest(options) && (!loop || !loop.signal)) || ' +
      '(loop && (loop.ended || loop.conflict || !loop.step || !loop.signal || loop.signal !== options.signal || loop.signal.aborted)) || ' +
      '(fresh && !options.messages?.some(m => userInput(m) && m.id === input.id && m.source.rpcId === input.rpcId)) || ' +
      '!valid(options) || changed(prior) || (prior && (prior.provider !== provider || prior.model !== model))) ' +
      'throw unavailable() if (loop) loop.admitted = true ' +
      'if (session && (!prior || fresh || previous.signal !== options.signal)) ' +
      'turns.set(session, { provider, model, stamp: routes.get(provider).stamp, signal: options.signal })',
      'if (type === "ag:fork-saved") { const controller = new AbortController() stages.set(id, { controller }) ' +
      'try { return await forks.confirm(message, controller.signal) } finally { stages.delete(id) } }',
      'if (message.type === "ag:execute" || message.type === "ag:generate") ' +
      'send({ type: "ag:interrupt", id: message.id, session: message.session }) finish()',
      'const signal = request.signal ? AbortSignal.any([stage.signal, request.signal]) : stage.signal ' +
      'signal.addEventListener("abort", release, { once: true }) try { return await next() } finally { ' +
      'signal.removeEventListener("abort", release) if (!signal.aborted) release() }',
      'type: "ag:progress", id: record.id, n: record.modelRequests, delegates: record.delegates',
      'import { AsyncLocalStorage } from "node:async_hooks"',
      'const dispatch = employee ? employeeDispatch(route, sign) : undefined',
      'const scope = new AsyncLocalStorage()',
      'if (call.used) return Promise.reject(Error("MANAGED_MODEL_UNAVAILABLE")) call.used = true ' +
      'if (!call.current() || (init?.method ?? input.method)?.toUpperCase() !== "POST") ' +
      'return Promise.reject(Error("MANAGED_MODEL_UNAVAILABLE")) ' +
      'const { group, version, stage, model } = call const ordinal = ++sequence ' +
      'const tag = sign("dispatch", [group, version, ordinal, stage, model]) ' +
      'const headers = new Headers(init?.headers ?? input.headers) ' +
      'headers.set("x-ag-dispatch", [ordinal, stage, tag].join(".")) ' +
      'return original.call(this, input, { ...init, headers, redirect: "error" })',
      'const admission = employee ? undefined : new AsyncLocalStorage()',
      'function admitted(options, next, graph) { const { sessionId, provider, model, purpose, signal } = options ' +
      'const session = !purpose && !graph && ctx.sessions.get(sessionId) ' +
      'const call = { sessionId, provider, model, purpose, signal, graph, ordinary: session && turns.get(session), session } ' +
      'const stream = admission.run(call, next) ' +
      'if (!stream?.[Symbol.asyncIterator]) return stream return { [Symbol.asyncIterator]() { ' +
      'const iterator = admission.run(call, () => stream[Symbol.asyncIterator]()) ' +
      'const forward = method => (...args) => admission.run(call, () => method.apply(iterator, args)) ' +
      'return { next: forward(iterator.next), ...(iterator.return && { return: forward(iterator.return) }), ' +
      '...(iterator.throw && { throw: forward(iterator.throw) }), [Symbol.asyncIterator]() { return this } } } } }',
      'inherited.owners.set(e.id, { parent: e.parentSessionId })',
      'const { sessionId } = options const record = children.get(sessionId) ' +
      'const root = record && ctx.sessions.get(record.session) const current = record && ctx.sessions.get(sessionId) ' +
      'const activation = record?.owners.get(sessionId) const sameStage = () => ' +
      'options.sessionId === sessionId && children.get(sessionId) === record && ' +
      '(!record || (record.owners.get(sessionId) === activation && ctx.sessions.get(record.session) === root && ' +
      'ctx.sessions.get(sessionId) === current)) if (employee && record && record !== reviewed)',
      'if (reply.valid !== true || signal.aborted || !sameStage()) { record.problem ??= "catalogChanged" ' +
      'throw Error("AG model catalogue changed") } yield* admit(options, next, record)',
      'record.steps++ record.modelRequests++ progress(record) ' +
      'if (!employee) return admitted(options, next, { record, root, current, activation })',
      'if (dispatch) { const { model, signal } = options const approved = routes.get(assignment) ' +
      'if (!approved?.revision || !approved.stamp) throw Error("MANAGED_MODEL_UNAVAILABLE") return dispatch.stream({ ' +
      'group: Number(assignment.slice(3)), version: approved.revision, stage: record ? record.id : "-", model, ' +
      'current: () => connected && !signal?.aborted && routes.get(assignment)?.stamp === approved.stamp && sameStage() && ' +
      '(!record || (record.active && !record.signal.aborted && !record.problem && ' +
      'ctx.permissionPresets.current(root) === record.parentPreset && ' +
      '(record.preset === "custom" || ctx.permissionPresets.current(current) === record.preset))) }, next) }',
      'admission.getStore() ? admitted(options, next) : next()',
      'if (!employee) { ctx.on("llm-pi-ai/request-headers", (request, _headers, next) => { ' +
      'const call = admission.getStore() const headers = next() ' +
      'if (!call?.graph && !children.has(request.sessionId)) { ' +
      'if (call?.ordinary && (call.signal?.aborted || ctx.sessions.get(call.sessionId) !== call.session || ' +
      'turns.get(call.session) !== call.ordinary || changed(call.ordinary) || ' +
      'request.sessionId !== call.sessionId || request.provider !== call.provider || request.model !== call.model)) ' +
      'throw unavailable() return headers } ' +
      'if (!call || call.sessionId !== request.sessionId || call.provider !== request.provider || ' +
      'call.model !== request.model || call.purpose !== request.purpose) throw Error("AG graph route is unavailable") ' +
      'if (!call.graph) return headers const { record, root, current, activation } = call.graph ' +
      'if (!record.active || record.problem || record.signal.aborted || call.signal?.aborted || ' +
      'children.get(request.sessionId) !== record || record.owners.get(request.sessionId) !== activation || ' +
      'ctx.sessions.get(record.session) !== root || ctx.sessions.get(request.sessionId) !== current || ' +
      'ctx.permissionPresets.current(root) !== record.parentPreset || ' +
      '(record.preset !== "custom" && ctx.permissionPresets.current(current) !== record.preset) || ' +
      'request.provider !== record.provider || request.baseURL !== route + "/" + record.provider + "/v1" || ' +
      '!valid(request) || (record.descendants.has(request.sessionId) ? !record.models.has(request.model) ' +
      ': request.model !== record.model) || record.approvedRoute !== routes.get(record.provider)?.stamp) ' +
      'throw Error("AG graph route is unavailable") headers.set("x-ag-graph-stage", record.id) return headers ' +
      '}, { global: true, prepend: true }) }',
      'steps: 0, modelRequests: 0, controller, signal'
    ],
    'ag-ui/images.mjs': [
      'ctx.on("session/disposed", session => permissions.delete(session), { global: true })',
      'ctx.on("agent/disposed", ({ agent }) => permissions.delete(agent.session), { global: true })',
      'for (const event of ["subagent/start", "subagent/end"]) ctx.on(event, ({ id }) => permissions.delete(ctx.sessions.get(id)), { global: true })',
      'if (!parent || session.header?.parentSession !== parent) return',
      'return live?.length === path.length && path.every((access, i) => access === live[i])',
      'if (call.name === name && call.agent && !prepared.has(call)) prepared.set(call, capture(call))',
      'checkPermission() const request = target(exec.agent)',
      'const current = await ctx.workingDirectory.ensure(exec.agent, signal) checkPermission()',
      'const under = workspace?.path ? relative(workspace.path, current) : undefined checkPermission()',
      'if (stage.steps + 2 > stage.limit)',
      'stage.steps++',
      '...(stage ? { graphSession: stage.session, graphCommand: stage.command, graphStage: stage.id } : {})',
      'submitted = !!result.submitted',
      'if (!submitted) stage.steps-- if (stage.active) progress(stage)'
    ],
    'ag-ui/held-input.mjs': [
      'const options = { global: true, prepend: true }',
      'observeClaim(agent, turn, watch(agent, append)), options)',
      'if (agent.id !== id) throw Error("AG_> Schedule target changed")',
      'return scheduleView(ctx, agent, watch(agent, append))'
    ],
    'ag-ui/instructions.mjs': [
      'const slots = ["dsh", "agents"]',
      'for (const slot of slots) files[slot] = await slotState(roots, slot)',
      'const owned = !conflict && owns(book, slot, state)',
      'installInput(ctx, appendPluginRecord)',
      'await checkInput(payload, check,',
      'ctx.on("agent/pre-step", stepGuard(host, english), { global: true, prepend: true })',
      'ctx.on("agent/pre-step", stepGuard(guardState(ctx), english, wait), { global: true, prepend: true })'
    ],
    'presets.mjs': [
      'insert: [{ id: "auto-review", name: "@deepseek-ai/dsh-experimental-auto-review" }, { id: "ag-operation-review", name: new URL("./ask.mjs", import.meta.url).href }'
    ],
    'ask.mjs': [
      'const fallback = key === "selection" && state.selection === preset.auto && value === preset.full',
      'if (type === "session/end-seed" && state.command) return { ...state, command: undefined }',
      'data.source?.kind === "user" && typeof id === "string" && id && Object.hasOwn(bundles, choice)',
      'command.selection === state.selection && command.sandbox === state.sandbox && command.approval === state.approval',
      'if (ctx.sessions.get(session.id) !== session) return interruption()',
      'if (decision && decision.session !== session) return interruption()',
      'if (decision && decision.revision !== state.revision) { if (state.held || state.confirmed !== undefined || state.selection === preset.auto || pending(session, state)) return interruption()',
      'info: { name: "AgPermissionChangedError", code: "AG_PERMISSION_CHANGED" }',
      'ctx.permissionPresets.current(session) !== state.selection',
      'if (type === "permission/preset" || type === "sandbox/mode" || type === "approval/policy") cancelDispatch(session)',
      'let error = denial(session, payload, true) if (!error) { const decision = await next() error = denial(payload.agent.session, payload) if (!error) return decision }',
      'const { denial, dispatch } = await protectAuto(ctx)',
      'if (previous === active && fiber.runtime?.name === reviewer) lost()',
      'if (!ctx.permissionPresets.names.includes("auto")) return lost()',
      'beforeReview = ctx.on("tools/pre-execute",',
      'const error = denial(call.agent?.session, call, true) return error ? { kind: "deny", ...error } : next()',
      'ctx.tools.guard(call => denial(call.agent?.session, call))',
      'const error = denial(session, call) if (error) throw Error(error.reason)',
      'const error = denial(session, call, true) if (error) return { kind: "deny", ...error }',
      'return dispatch(call, next)'
    ],
    'ag-ui/web-search.mjs': [
      'let refresh = choice !== previousChoice && (linkedId(previousChoice) || linkedId(choice))',
      'if (refresh) attempt(() => ctx.emit("web/providers-changed"))',
      'if (namespace === "web") schedule()'
    ],
    // Unmodified DSH 0.3.0-rc.1 / Cordis 4.2.0. A type descriptor, a client subscription or
    // another emitter cannot stand in for the publisher, lifecycle callback or readiness listener.
    [NS + 'cordis/lib/index.js']: [
      'this.context.emit("internal/status", this, oldState)',
      'this.mixin("fiber", ["runtime", "effect"])',
      'const effect = runner.execute.call(this); if (typeof effect === "function") return runner.collect(effect)',
      'removeWrapper = this._disposables.push(wrapper); try { task = this._execute(runner)',
      'await Promise.all(this._disposables.clear().map(async (dispose) => { try { ' +
      'await composeError(async (info) => { await Promise.resolve(); info.error = new Error(); ' +
      'await runDisposable(dispose); }, this._runner.getOuterStack)'
    ],
    [NS + 'dsh-permission-presets/lib/index.js']: [
      'this.ctx.events.dispatch("emit", ["permission-presets/catalog-changed"])',
      'this.autoAdmit = void 0; this.emitCatalogChanged()'
    ],
    [NS + 'dsh-experimental-auto-review/lib/index.js']: [
      'yield ctx.on("tools/pre-execute", async (exec, next) => {',
      '}, { prepend: true }); yield permissionPresets.registerAuto('
    ],
    [NS + 'dsh-agent-loop/lib/index.js']: [
      'this.dispatch.waterfall("agent/pre-step", {',
      'this.dispatch.emit("agent/inbox/claimed", {',
      'this.dispatch.emit("agent/inbox/discarded", { message })',
      'this.dispatch.emit("agent/inbox/inserted", { message })',
      'this.dispatch.emit("agent/status", { status })'
    ],
    [NS + 'dsh-agent/lib/index.js']: [
      'await this.ctx.serial(entry.carrier, "agent/created", {',
      'const args = [entry.carrier, "agent/disposed", { agent: entry.agent }]; for (const callback of this.ctx.events.dispatch("emit", args))'
    ],
    [NS + 'dsh-schedule/lib/index.js']: ['this.ctx.waterfall("schedule/resolve-agent", sessionId, () => this.resolveAgent(sessionId))'],
    [NS + 'dsh-subagent/lib/index.js']: ['this.host.emitLifecycle("subagent/start",', 'this.host.emitLifecycle("subagent/end",'],
    [NS + 'dsh-session-store/lib/index.js']: [
      'collectSessionCallbacks(this.ctx, [entry.carrier, "session/disposed", entry.session])',
      'invokeContainedSessionObservers(entry.emitCtx, "session/event", entry.id, args, callbacks)',
      'invokeContainedSessionObservers(entry.emitCtx, "session/event", entry.id, callbackArgs, callbacks)'
    ],
    [NS + 'dsh-user-approval/lib/index.js']: ['this.ctx.waterfall(scopeTarget(req.agent, req.agent), "approval/request", req,'],
    [NS + 'dsh-tools/lib/index.js']: ['this.ctx.emit("tools/change")'],
    [NS + 'dsh-tools/lib/shared-DQyaYz78.js']: [
      'this.ctx.waterfall(carrier, "tools/pre-execute", exec,',
      'this.tools.checkGuards(exec)',
      'this.ctx.waterfall(carrier, "tools/execute", mutableExec,'
    ],
    [NS + 'dsh-settings/lib/index.js']: ['this.ownerContext.emit("settings/document-updated", entry.options.id, revision)'],
    [NS + 'dsh-tool-web/lib/index.js']: ['ctx.on("web/providers-changed", checkAll)']
  }
  // Engine events each adapter module hooks or emits through ctx (sorted). Require literal evidence for
  // each one. Fiber cleanup is checked above, separately from events. instructions.mjs agent/pre-step is the F8 guard (guardInstructions and
  // instructionBarrier); tools.mjs no longer hooks anything itself. web-search.mjs reviews web_search in
  // tools/pre-execute and tools/execute; plugin-consent.mjs refuses consent-bundle opt-ins in tools/pre-execute.
  const events = {
    // A saved web setting refreshes the explanatory entries for withdrawn search and fetch choices.
    'ag-ui/managed.mjs': ['settings/document-updated'],
    'ag-ui/orchestra.mjs': [
      'agent/inbox/claimed',
      'agent/inbox/discarded',
      'agent/inbox/inserted',
      'agent/request',
      'agent/request-error',
      'agent/turn-stopping',
      'approval/request',
      'llm-pi-ai/request-headers',
      'llm/models-updated',
      'llm/stream',
      'session/event',
      'subagent/end',
      'subagent/start',
      'system-prompt/assemble',
      'system-prompt/change',
      'user-questions/request'
    ],
    'ag-ui/quit-inspection.mjs': ['workspace/session-activity'],
    ...Object.fromEntries(Object.entries(eventCalls).map(([file, calls]) => [file, [...new Set(calls.map(([, name]) => name))].sort()])),
    'plugin-consent.mjs': ['tools/pre-execute']
  }
  // AD-004 (UI overrides): scripts/identity.mjs bundles these AG style sheets verbatim into the generated
  // ag-ui/client.js, which runtime.mjs copies whole (AD-001 holds the shipped copy equal to the generated one). Each
  // must occur verbatim in the shipped client, so a client not regenerated after a style edit fails, such as the
  // settings polish in workspace.css (settings strip wrapping, the wider English rail, the dark settings teal). The two
  // frontend sheets are read for token values and the presence mark only, not bundled whole.
  const styles = {
    client: 'ag-ui/client.js',
    generator: 'identity.mjs',
    sources: [
      'src/strike.css',
      'src/native/identity.css',
      'src/native/workspace.css',
      'src/native/indicators.css',
      'src/native/turn-activity.css',
      'src/native/context.css',
      'src/native/models.css',
      'src/native/library.css',
      'src/native/controls.css',
      'src/native/visuals.css',
      'src/native/tools.css',
      'src/ui/checks.css',
      'src/native/mark.css'
    ],
    tokenSources: {
      '../frontend/src/styles/goblin.css': 'nine --ag-* token values only',
      '../frontend/src/styles/ag-system.css': 'token values, the night colours and the .ag-live-dot presence rules only'
    }
  }
  const policy = {
    schema: POLICY_SCHEMA,
    name: 'ag-desktop 0.8.0 vs dsh ' + ENGINE_RELEASE,
    target,
    engineRelease: ENGINE_RELEASE,
    staging: stagingRules(target),
    top: {
      required: ['engine-version', 'node_modules', 'primary-runtime', 'speech', 'Node-LICENSE.txt', mac ? 'node' : 'node.exe', ...(mac ? [] : ['ag-computer-use.json'])],
      optional: mac ? ['ag-computer-use.json'] : []
    },
    adapters: { top: adapterTop, ui: adapterUi, uiDir: 'ag-ui', sourceDir: 'runtime', mounts, events, eventCalls, eventSites, styles },
    // Declared by a package's own package.json but missing from the stock install too (an upstream gap, not an AG removal).
    declaredAbsentUpstream: [NS + 'dsh-app-cast files: native/bin/win32-*/dsh-app-cast-helper*'],
    mods,
    additions,
    unmodified,
    runtimeInputs: {
      // F8 relies on internal inbox, claim, session and schedule semantics. These are shipped
      // verbatim, independent of the staging scripts' own receipts (PN-005).
      stockInputs: Object.entries({
        'dsh-agent-loop': '07e844c0740a06bda2e6d5decab2fa65326d8b4e4bfd14ebe5f4dfa7300018e6',
        'dsh-schedule': '0f088872a0f7295565b90c6eb7e93f6c5afd810b2904b41df795cecc0403c52f',
        'dsh-tool-session-control': 'e242e2f6a22b101b5dbf6acca93ba88629e65fd96a0d8bcae23fa28dfb293f34',
        'dsh-agent': '337db845f34d05255be899166299be01c56b0d92c46dddcf2b7f07eafafd6587',
        'dsh-llm': '12f852f21227ccd1fdff34d7bbb88a689a3a6cb513507449cc64fbb1b49848ac',
        'dsh-session-store': '38f111e172b6cd403808462ee049be051b4a830f91070207002e509200f64451',
        'dsh-session-data': '9b8cf5a5573b11192bcbda982bb88677b44f72a306d4b573f4fbfc9da640bed7',
        cordis: '29cb37b11d6eda370d8feae82f45a13c2f0b2f886a084e8da67984cb81f55212',
        // Fork and import evidence depends on the native event log, read path and permission projection.
        'dsh-session': 'ccaca187d20608386bd1d1d0e6b6dbff0b34d78350d99f53abd126e551cc43f1',
        'dsh-session-data-persisted': 'b1693a196ded6de157e6e0d8ec11c90e9c1b1b1a2430d6745aeba1382f765fb5',
        'dsh-session-persistence': 'cc0b6d3a224133af611b428d5a49020e300f86c3b4ba28037aeb219029bde3eb',
        'dsh-session-projection': 'f1ed5371f3dc1cefbbc739be8d9f1588db814ca3e915dc3d4b743c903c18a853',
        'dsh-commands': 'a2dac35e18b2ff827655000101da45b5e363372765f94e89b9a4d31c91401f3e',
        'dsh-permission-presets': 'ef1ce297b4a21ddc33868fe39595c6b46162c3993f5eb6489b63af4286f84872'
      }).map(([name, sha]) => ({ id: 'same:' + name, path: NS + name + '/lib/index.js', sha })).concat([
        // A bare /goal queries the native handler. The file picker retains the stock reference codec.
        { id: 'same:dsh-command-goal', path: NS + 'dsh-command-goal/lib/index.js', sha: '54dc9af6940f64c59545b1208f9d0cb1f2b4e98d82b0642ea71c9e99c969c310' },
        { id: 'same:dsh-client-ui-reference', path: NS + 'dsh-client-ui-reference/lib/client.js', sha: 'f708a14cb6fb5b6d857fe6a8012e385b36d25f186ac221a92f7892565b3563b9' }
      ]),
      // The browser embeds inputHistory and the catalogue, independently of the copied Host files.
      clientMarkers: [
        '.workbenchMounted()', 'getPropertyValue("--ag-vi-ink").trim()',
        'data-ag-raw', 'ag-unit-price', 'ag-model-price',
        'Group access has changed. Check your group and model.', 'ag-sync-models', 'Sync failed. Retry',
        'data-ag-held-input', 'plugin:ag/held-input-v1', 'plugin:ag/schedule-v1',
        'data-ag-admission', 'reviewMatches', 'forkSaved',
        'The fork may keep the original permissions.', '分叉可能沿用原权限。',
        'Compaction may use the model and group from the last reply', '压缩仍可能沿用上次回复的模型和分组',
        'agConnectorStatus', 'agSlashSources', 'agOwns', 'restart-required',
        'useModalLayer', 'ag-visual-zoom', 'ag-show-visuals', 'renewalChoice', 'renewalCancellation',
        'chooseRenewal', 'cancelRenewal', 'cancel-renewal', 'cancel/', 'retryCancellation', 'image-access',
        'ag-held-prefix', 'agHeldInline', 'cancelCleanup', 'Retry cleanup', '重试清理',
        'Saving updated access…', '正在保存授权更新…',
        '启用设置已保存，重启后生效', 'Saved. Restart to turn on.',
        '停用设置已保存，重启后生效', 'Saved. Restart to turn off.',
        'PI_AI_ERROR', 'Continue generating starts a new request and may incur another charge.',
        'If needed, describe what’s missing in a new message. This may incur another charge.',
        '会话记录中已有之前的消息。', 'The earlier message is now in the session history.',
        '仅当本账户的备份与两处副本都相符时', 'only from a backup for this account that matches both locations',
        '无法核实上一条消息的回执。', 'The earlier message’s receipt could not be verified.',
        '会话已接收消息，未发给模型。', 'The session received the message. It was removed from the queue before reaching the model.',
        '仍有消息在队列中。再次发送前，请先核对队列和会话记录。', 'A message is still queued. Check the queue and session history before sending again.'
      ]
    },
    compaction: COMPACTION,
    macNodeSha: mac ? MAC_NODE_SHA : null,
    nodeLicenseSha: NODE_LICENSE_SHA,
    // Recorded official inventory of the pinned engine for this target only (recordedInventory, end of file): exact
    // names and versions, the packages of other platforms and the counts. A change means an engine upgrade, a silent
    // removal or substitution, or an install made for another platform.
    expectedInventory: recordedInventory(target),
    // dsh-official-bundles lists: members that may legitimately be absent from the install (with the reason)
    officialLists: {
      mustInstall: ['PROFILE_TEMPLATES', 'INSTALLATION_OWNED_PROFILE_TUPLES', 'DEFAULT_PROFILE_BUNDLES', 'OPTIONAL_BUNDLES', 'PROTECTED_PLUGINS', 'DESKTOP_ONLY_BUNDLES', 'EXTENSION_BUNDLES', 'EXPERIMENTAL_BUNDLES'],
      mayBeAbsent: {
        RETIRED_BUNDLES: 'retired bundles are removed from installs by design',
        ON_DEMAND_BUNDLES: 'fetched on demand, never shipped in the install',
        OFFICIAL_ON_DEMAND_CATALOG: 'catalog of on-demand bundles',
        CONNECTOR_BUNDLES: 'connector catalog entries are fetched on demand',
        OFFICIAL_CONNECTOR_CATALOG: 'connector catalog entries are fetched on demand',
        MORE_BUNDLES: 'lists on-demand bundles that are not shipped',
        HIDDEN_BUNDLES: 'dsh-desktop-host is provided by the host application, not by the install'
      }
    },
    // Registration: which bundle patch files define each profile's rows.
    profiles: {
      desktop: { template: 'web', rowFile: 'cordis.patch.yml' },
      sdk: { template: 'sdk', rowFile: 'cordis.patch.yml' },
      'sdk-minimal': { template: 'sdk-minimal', rowFile: 'cordis.patch.yml' }
    },
    recordedRows: { desktop: { rows: 225, packages: 221, disabledByProfile: 25, conditional: 10 } },
    overlay: {
      // Functions that build AG overlay rows. Rows spread into them from other adapter modules are followed only
      // through the reviewed spreads below; any other plugin-row literal in an adapter module fails RG-002.
      // host.launch writes the overlay file: patch() and, in a safe start only (F4), the startup-recovery rows.
      // host.patch reads the auto-resume row from quit-inspection.mjs resumeRowsFor(resume), a call spread: the rows of
      // that function's body are read in place (its id is the module constant RESUME_ROW).
      sources: [
        { id: 'host.patch', file: 'host.mjs', fn: 'patch', profiles: ['desktop'] },
        { id: 'host.launch', file: 'host.mjs', fn: 'launch', profiles: ['desktop'] },
        { id: 'worker.patch', file: 'worker.mjs', fn: 'patch', profiles: ['sdk', 'sdk-minimal'] },
        { id: 'presets.permissions', file: 'presets.mjs', fn: 'permissions', profiles: ['desktop', 'sdk'] },
        { id: 'presets.compaction', file: 'presets.mjs', fn: 'compaction', profiles: ['sdk', 'sdk-minimal'] }
      ],
      spreads: {
        'host.patch': { managedRows: 'ag-ui/managed.mjs', resumeRowsFor: { file: 'ag-ui/quit-inspection.mjs', call: true } },
        'host.launch': {
          mcpRows: { file: 'ag-ui/mcp-credentials.mjs', call: true },
          safeRows: { file: 'startup-recovery.mjs', conditional: true, guard: 'safe' },
          savedProfileRows: { file: 'startup-recovery.mjs', conditional: true, guard: 'safe', profileContext: 'ag-saved' }
        }
      },
      // Exact LF source bytes, copied verbatim by runtime.mjs. The latest join includes Auto decision
      // validation, held receipt identity and Host shutdown. Static row sets cannot prove branch placement,
      // dynamic profile filtering, readiness or forwarding of the paused flag. Require review of any drift.
      // 1bb2e54c9 and 9be4909f9: registration alone cannot show that apply awaits protectAuto,
      // that the guard and dispatch still block, or that sync refreshes a missing linked choice once.
      reviewedModules: {
        'ag-ui/mcp-channel.d.mts': 'f3aa02b61e4f800c1dcb796c7644204c960485bd97e0d0f14f7e5fb4d2226213',
        'ag-ui/mcp-channel.mjs': 'ccc106b0f38d66329e97a24847fb4abf89f12c84f81814c9abc2335a5a1b7773',
        'ag-ui/mcp-credentials.mjs': 'cd9df6ced9ce06d09cd118d69f7d4be6adbb76e8f4840184a6e0ccba14e281fe',
        'ask.mjs': '513037852387790967629cb999c936e2b24c328d0f2f5add6da63a41408d4d27',
        'ag-ui/web-search.mjs': 'd501d3bf65c5a4f9c0ecb67c9c95b8d755d9a8299e92c4e09e0e3b51e5a5ff36',
        'host.mjs': '69cd9d29932c204aa5d557ee99443e4f80852dd577badcd4a2eee99fecb50f73',
        'startup-recovery.mjs': '992f3fd4cc2a0b33d4bee733d553c340167f46141183c8219a8818e1ab0afd8f',
        'paused-config.mjs': '565279e8250711e722583198aaec19d838b60eaf3e0f0759fb1b1ae4f4650a60',
        'worker.mjs': '57a969ed9fb34d41ed648b28f363086c9b16b04f5679d95797ea0ff85bb652c1',
        // Creation-bound shutdown, two-slot guards, scheduled delivery, review usage and retry.
        'ag-ui/held-input.mjs': '0ea495cec1a08c2d4125d682939abcd9d38af4686332e2725dd257e27d81c2c3',
        'ag-ui/instructions.mjs': 'f8fb6ef8e43f1bf5db5784613ced506f3352c19903581426c5ea141e9e0c23c3',
        'ag-ui/history-worker.mjs': '28f5f87704ed2e187ca9533bad8b06b6377649b940ff0e42fd50d7ea681107cf',
        'ag-ui/speech.mjs': '6161dff3857455b165132bd8ae9e6c2b0665c2ef61f88e9382eb12ccd24be27c',
        // Fork confirmation and interrupted imports both re-read the stored session.
        'ag-ui/fork-save.mjs': 'b85e777bc2cc5ccb79081e317c275f9bef038c9e3df04f95ae0ea4510a6f65d3',
        'ag-ui/import-session.mjs': 'c73bd4989edfa6079c39f8b829604cc215ccf6b2f4e4b5ed801000c2abcc65aa',
        'ag-ui/orchestra.mjs': 'd69b9112d909ef900c2ef715180d32ec44d79c82c50933294e5d91d109f5309d',
        'ag-ui/retry.mjs': '92d7ee4f929593d84f1f744b9d52a5322d1f51e47b896337c3f6af4d1eb5ad8f',
        'ag-ui/images.mjs': 'e7cd9d16cac8ecd8b45ed32449e6456f49c816b2e03a1aeabc8e7a9be84568c3',
        'ag-ui/workflows.mjs': '84d153a07ff429d14cdc1be39595dda61317f78c777e1361f94c4a2f56bc7f63',
        'ag-ui/managed.mjs': '8a9702aedf5c48d8624a30cf4c7a5a3e23a9ff5b52f0450e68c30e775bebacdb',
        'ag-ui/index.mjs': 'a6d1db2675a7dee4dd0d99f234df6bcd16698cbb259f6b9760cf8ad786fd2acc'
      },
      // Calls a source may spread or embed: overlay functions recorded above, or helpers that return no rows.
      calls: { compaction: 'presets.compaction', permissions: 'presets.permissions', patch: 'host.patch (host.launch spreads it)', modelLimits: 'model limits inside a provider entry; returns no rows' },
      hostDisabled: HOST_DISABLED,
      // A different existing module would still pass the generic module-exists check.
      insertModules: {
        'host.patch': { 'ag-ui': './ag-ui/index.mjs' },
        'host.launch': { 'ag-mcp-credentials': './ag-ui/mcp-credentials.mjs', 'ag-paused-config': './paused-config.mjs', 'ag-saved-profile': './startup-recovery.mjs' },
        'worker.patch': { 'ag-managed-web': './ag-ui/managed.mjs' },
        'presets.permissions': { 'auto-review': NS + 'dsh-experimental-auto-review', 'ag-operation-review': './ask.mjs' }
      },
      // The minimal SDK cannot stand in for the tool-capable SDK when checking these targets.
      sdkWebDisabled: ['web-deepseek-api', 'web-search-deepseek'],
      // Only desktop and the tool-capable SDK have these services in their base.
      baseServices: ['deepseek-account', 'session-telemetry-otel'],
      // The complete reviewed overlay, per source. Any addition or removal fails RG-002 until re-pinned.
      recorded: {
        'host.patch': {
          disabled: ['agent-default-model', 'authentication-token', 'deepseek-account', 'desktop-product-telemetry', 'llm-deepseek', 'llm-deepseek-account', 'plugin-package-inventory-deepseek', 'product-analytics', 'remote-connection', 'session-log-deepseek', 'ui-account-notifications', 'ui-brand-official', 'ui-settings-account', 'ui-settings-models', 'ui-settings-session-log', 'web-deepseek-api', 'web-search-deepseek'],
          config: ['llm-pi-ai', 'session-auto-resume', 'session-telemetry-otel', 'speech-to-text-deepseek', 'text-to-speech-deepseek', 'web-runtime', 'webserver'],
          insert: ['ag-ui'],
          calls: ['permissions']
        },
        'host.launch': {
          disabled: ['config-editor', 'credentials', 'hmr', 'settings'], config: [], insert: ['ag-mcp-credentials', 'ag-paused-config', 'ag-saved-profile'],
          isolate: ['creation-recommendations', 'plugin-manager', 'shell-env', 'upstream-skills'], calls: ['patch']
        },
        'worker.patch': {
          disabled: [
            'deepseek-account',
            'deepseek-llm-api-extensions',
            'image-offload',
            'llm-deepseek',
            'llm-retry',
            'mcp-resources',
            'persistent-bash',
            'persistent-pwsh',
            'plugin-package-inventory-deepseek',
            'pty',
            'session-checkpoint-policy',
            'session-log-deepseek',
            'sessions',
            'terminal-bash',
            'terminal-pwsh',
            'tool-fs',
            // SDK tool turns disable both implicit providers and insert AG's never-ready search entry.
            'web-deepseek-api',
            'web-search-deepseek'
          ],
          config: ['agent-default-model', 'llm-pi-ai', 'sandbox-policy', 'session-telemetry-otel', 'system-prompt'],
          insert: ['ag-draft', 'ag-managed-web', 'agent-instructions', 'llm-pi-ai'],
          calls: ['compaction', 'modelLimits', 'permissions']
        },
        // ag-plugin-consent (plugin-consent.mjs, F10): agents cannot switch on the billable or data-sharing bundles
        'presets.permissions': { disabled: [], config: ['permission'], insert: ['ag-operation-review', 'ag-plugin-consent', 'auto-review'], calls: [] },
        'presets.compaction': { disabled: [], config: ['compaction-basic'], insert: [], calls: [] }
      },
      // Overrides whose target row legitimately does not exist upstream. `evidence` is re-checked against the shipped
      // engine so a stale justification is reported (a row that comes back upstream becomes a live override again),
      // and an entry for an override the source no longer writes fails as stale. Empty since 65140625d removed the
      // chat-only tool-working-directory disable (the row left upstream in v0.2.2-rc.3).
      knownAbsent: {},
      // Overrides of a row that only an optional official bundle inserts: the profile template lacks it until the
      // person enables the bundle. RG-002 checks the bundle is in `list`, outside the template, shipped, and inserts
      // the row; it fails if the row becomes a template row or the source stops writing the override.
      optionalTargets: {
        'host.patch': {
          'session-auto-resume': {
            bundle: NS + 'dsh-session-auto-resume',
            list: 'OPTIONAL_BUNDLES',
            reason: 'resumeRowsFor() sets policy and unsettledPolicy to ask and keeps only the person\'s own numeric limits, so interrupted turns are not continued and charged unasked; while the bundle is off the loader skips the row with a warning'
          },
          'speech-to-text-deepseek': {
            bundle: NS + 'dsh-experimental-voice-input-bundle',
            list: 'OPTIONAL_BUNDLES',
            reason: 'managed.mjs registers the DeepSeek recognizer under the new id ag-deepseek-asr and gives this row a config that replaces the person\'s saved one, so a choice saved by AG 0.4.0 resolves to nothing; applies once Voice input is enabled'
          },
          'text-to-speech-deepseek': {
            bundle: NS + 'dsh-read-aloud-bundle',
            list: 'OPTIONAL_BUNDLES',
            reason: 'managed.mjs registers the DeepSeek reader under the new id ag-deepseek-tts, so a reader saved by AG 0.4.0 no longer resolves to DeepSeek; applies once Read aloud is enabled'
          }
        }
      }
    },
    primaryRuntime: { platform: mac ? 'darwin' : 'win32', arch: mac ? 'arm64' : 'x64', minPythonPackages: 14 },
    lockOptionalExcluded: [/^node-win-x64$/.source],
    // 64-hex pins in the build scripts (PN-005). Every local module the stamp entry imports is scanned, except the
    // files listed in `ignore`; `known` are pins that are build inputs rather than tree files.
    scriptPins: {
      // Source-level guards for staging, the browser, the isolated bridge and the main process.
      // Recomputing the engine stamp alone cannot attest to these reviewed implementations.
      reviewed: {
        '../runtime/ag-ui/gateway.mjs': '071aa49ce89a1a04d8a1601fb063f0579765d59ae55e117536e6e9ff0302facd',
        '../src/main/updates/broker-entry.mjs': '28f545ab109f594a3f9210075711cd93a1f77f3f8436e309ac090ac9508b0ef0',
        '../src/main/updates/broker.mjs': 'b87f09a77ed5ee59f8491ea9f783eaa62bb159bd54766b820f0fa129effcb4f2',
        '../src/main/updates/inputs.mjs': 'ed798fea0bed8ddfc4f65b8cb19c91143e09df1599d9c63dd3dc3100d364aaa0',
        '../src/main/updates/journal.mjs': '2c3eb88d08bacaf1b40ee6e7c12f7a51dcc209333801ea3a0cc22d41716cf4ad',
        '../src/main/updates/mac-native-host.mjs': '90498a4b7cca0eac50d63111c13f8fe493b89a13606ef21fa3db57b74f4fe9cb',
        '../src/main/updates/mac-update.mjs': '1747ec73110ff6528af4b8d61458f92a1b2a4a13d0c34c63817f22c72deb7876',
        '../src/main/updates/native-host.mjs': 'ea929c1b7b9ada95bd675e5807638364f724c8969ef020e4abe3421d1b63bb8c',
        '../src/main/updates/protocol.mjs': 'a348879b095381edf41e16b19de6294c6f0926ca959b70c4a61427eee609ec10',
        '../src/main/updates/receipts.mjs': '8786788af66a948999116c2a9027c1874e7042535eb44c06b2a0c78af35a3a0a',
        '../src/main/updates/release-inputs.mjs': 'f16e054827b9ae6231af57f45f5db1a57b8b38bcc26f4f4f52f0a1783470a41b',
        '../src/main/updates/service.mjs': '2b9625844a103d452b77359d3c20128378e4234338dff184859fd2a1da2fc149',
        '../src/main/updates/status.mjs': '09ad799ec9aa3d5c76626bbb95c0b68c452109cfbbb846e758963e0ecc8c2c66',
        '../src/main/updates/transport.mjs': '3956d36683e04c2f419f36b0f592ef84db5097d29d14070a2cc8e86a49559b0c',
        '../src/main/updates/update.mjs': '36a303579e5987ebf82be77becf992b30125d9378852970b016c3898109b79f7',
        '../src/main/updates/windows-collector.mjs': '214a9f7dd9d68f415709fce12ec79b13ba19ffe1bbd7f01de03b5c8028513304',
        '../src/main/updates/windows-update.mjs': '765951792058976ef97f0dc97a6517fbe1b9d8fa8bf35ff75e382511b2013569',
        '../src/native-core.ts': 'b0122b1e11cd9fbb2a87e7e052165a6284e82ae6f0ef591201ec4247cce443dd',
        '../src/native/strike-motion.d.mts': '1e1338fd492bfc116e8efd97e21bcaa0608fd411b57b92701c0322e1879fbbe0',
        '../src/native/strike-motion.mjs': '2674294ebdaaf8b8bb080b3c621626cf227017ac7ff1350bc218c97f32678596',
        '../src/native/window-command.mjs': 'ebabb99d5b9ca94588001ef68e4c6d191b60a6d5adbace66bb01ed73558da796',
        '../src/native/window-layout.d.mts': '9420878bec0b4723c1e7409393f775e963c59f208142f017eac873d891e30ab2',
        '../src/native/window-layout.mjs': 'cd9d93285e8c61ee9986e7f4c915d6bfe2e0ecc2cf3db4be71756c8182eaaf65',
        '../src/native/window-row.css': '458e27c928994c96fe64b54d339ea32530dd3a8b1457b5144fc6a2e44787b193',
        '../src/native/window-row.mjs': '403da440018a90bee356fde728847288f4baebeecf0e0d21d07addb3afc775b7',
        'runtime-assets.mjs': '92d2c31e66c61b15b6f1a9629bd5183ebd83161a74b272f2b8601a350cf42f8d',
        'update-ui.mjs': 'd6595965281138f09d96451613760bd0db55b9a11599b472ff158520637ddee8',
        '../src/model-policy.ts': 'c21ab0b1d3f1c03c765e72152e08231e86d99d339f6cd0ca1605c921d83fc1ee',
        '../src/model-options.ts': '29fa7eda4f46d1b2e17bc10413ed43ee4148cd57524ddf894dcf04d8bccba9c5',
        '../src/graph-models.ts': '0608c274c72daec55b4abe12d522782c546aa1616a5438b4b64a493b3a9bbee0',
        '../src/main/mcp-records.ts': '376b928c912e3318d8629a226f4fff32496b398d99d6fb4cdec51876ea036e2d',
        '../src/main/close-preference.ts': 'fb431732729564bb536f69d8f37b34bc773251d260b2068c9a7c44170e9ec5bd',
        '../src/main/release-label.ts': 'c68726b2cb73b6b190ab3352cd5eabf0b0c721df23a8419ab669d7581efc577a',
        '../src/main/preload.ts': '66d5d1430cdfee9fc987720dcc8489619fcc26c1e4737665f627d3ba5f6bdb8d',
        '../src/main/managed/preload.ts': 'f34ed570e4bceb44816c0487e60d2fa036798f50c6525e8eab000bd5c302306d',
        '../src/ui/ClosePreference.vue': '8aff07382daa3b316ce44cf67465f826c56e60ce3cd73bb6ce0899f2bce6f0f9',
        '../src/ui/GraphModelChoices.vue': 'd2efbc2cfbe65fc5692f41fea08f545b4f01de4e524b0c990ce82244bed61b2b',
        '../src/ui/GraphPermissions.vue': '7de4c77937396118c8ff5953a88a0080156958c914df1dc16a91a54c86c36b9c',
        '../src/ui/managed/main.ts': '71c78c5bb3ec61c016b0b3b9c2851fc55a876bc93b0df465377516a11fc1a6b4',
        '../src/native/context.css': 'a29a41234d312f3dfb7515a091e3ca85333eee61704cc2eff22e02d04913abae',
        'runtime.mjs': '1b06493d4ed7fe9830dde62897512be8410cb7f680716d561b46b9fa303a93fa',
        'project-directory.mjs': '0c817e941f801bea0e7f6cb3af502ad7cd69fc276b46954897be6db1070f5ec2',
        'ui-copy.mjs': '8d77d62bbea2d0412b8e16d0046ca7dd0134a7d5f87485a88df3141537d873e1',
        'approval-ui.mjs': 'cfd16ea99eb8b11c1d41751620035fc78272b9785e985217438c939214703b9e',
        // The two glyph factories and identity generator share the Strike catalogue.
        'indicator-ui.mjs': '302850ba38758b9cb5d6e8ab58824c874ad5c1ed3b6deeb732fe39c130641405',
        '../src/turn-activity.ts': '836938c30e306bb90ea20ca4e7391c613144b86c0f0b7348a83661b83a22bef1',
        '../src/approval.ts': '603fa6219ae30246767a6a70327cec125b64fa868f88788dd5122aa1f4c5ed5b',
        '../assets/strike.ts': '5e29592fc628361db04bcd074294562d78f066d740769b80e2ae4c118fd2441c',
        '../assets/strike-icons.json': '4921683c8aac7258e74b3189736df7a2d638d1aaa6653508814a91774ddbc591',
        'identity.mjs': '675ab9e95d6b4fb3dd6f2a3a1e5aa0e51b98636a7d8b06972108319f0255ba59',
        'artwork.mjs': 'cbd4be39cc7bdcd06af8ccc78a48847b6cd021cd38c0d09e5475e2afc6440870',
        'bridges.mjs': '7e0b3073377ecd41d19e61b742e3196cc2e5d59ece6feb37fda671846fa5accc',
        'plugin-state.mjs': '5e7656f139e233b789a449cdd96b5d7c1c2f98a7552ff9f23f9b6118057602a5',
        'market-display.mjs': 'd2df1b432f49c839f401004eae9eb7d1aa3f58846e19e331eaf9cde3d1e2b5c6',
        'plugin-guides.mjs': 'd4734323512ff32ffc8fcacd24c752963065883169cf3a987ac571c1bd640678',
        'recovery.mjs': '6ebf07fdc18b614d87264168b8f7fc6ca61ea8f89e4215b12a209b3959a9227b',
        'workbench-ui.mjs': '9841f713ff46d28c2f2ee84f71e0ade1d20a5d4ab6ca0cbeb14b3d25bccd4b69',
        'build-pnpm.mjs': '0100acb27aca491dc10c74602d5eb3965460344da7719c489d899567cc432aaf',
        'cua-native.mjs': '8072138a8560df8a26065c4546f2c7b0f5899be57563dfda32a93fe463be84e1',
        'cua-offline.mjs': '51efbee7281a9f8e90efecad4ad780e380033406d7735bd31029a6e20ae7fee5',
        'primary.mjs': '1a17c6586269e070d0a94a908dd47f058043f1633454b5a7a3053bdd2f7cedf3',
        'upstream.mjs': '278113a2f6820b8608ec98ba15df81f0af993e5b4af9d7d1d7513727f6e2468e',
        'voice-assets.mjs': '83df85b3e74c9fb3bdcd53e4c2358f5cb23b875a46369c098b21733e05decc07',
        'voice-copy.mjs': 'fb0585e179b79cca2d970974832503fd940c9c03d9ae9b3270adfa4e71462f9c',
        'media-choice.mjs': 'cd8e5ada72f9fc733de3ca7be255f87d39cf20797c11140de79eef41d52a63e7',
        '../src/en.json': '193dba9239a45cf0633198b4898cf4dcb49660228f3e019d350cde09db5ebb1b',
        // The composer budget and Host output cap use the same limit.
        '../src/capabilities.ts': '5fd3d779bccb3cd206aed9c73ce81ff13342e83787e3a53528aa4e77f4f29c15',
        '../runtime/presets.mjs': '4b70f8f939c6b1466f707831ba9ceae23b8f8cae145097ae321c7fc581ca8dc7',
        '../src/graph-access.ts': 'd14108a5bd3e7dcf5ab2db40334b4ce11d543a9a66481c822819ccbc26e31f72',
        '../src/shared.ts': 'a5c69d5fbfe0164573c267e334713302c8e6a237e66f9e8a4be1e0df0533235f',
        '../src/startup-recovery.ts': '003760e9d9ecd73958fe77a8bc0a13862f531322213b34f0aa09a2fe7bab5f82',
        '../src/ui/App.vue': '4e6f64509b7c3a2e1b1eed09cb77a0757e2d6352f5c117fbb70c05b808166f09',
        '../src/ui/DeliveryChoice.vue': 'e9286efbf2de99b58f74ddbd3c5c8daac74530ce04fd445111c5fce5dc5f10b2',
        '../src/ui/style.css': '88381957cd9e8773de7efcf67a5ebb14b8032385c4f6bd1b8b331e4df3701f06',
        '../src/ui/RunNetwork.vue': 'bcb5b2205fb0ee9997747f3338c9dcb6714df877a9cd572569d60f06eeceb5b6',
        '../src/native/connector-status.mjs': '6288480dceab8d436e0917251392a30090556488d3cda8265a9b9cabf1325d32',
        '../src/native/identity.mjs': 'ac6bf493e91b82d4185e56538dad54d409009d4cba828076970bbc8c31504925',
        '../src/native/workbench-mounted.mjs': '422dac11051c2030fdb3fcff3c6f7cdb190a422694bff9417a8daea2238cdd6b',
        '../src/native/visuals.jsx': '992af309ff2b595b409a10aa4349dd67a3653f1c4ca28a3edceedf81c00a6e59',
        '../src/native/account.jsx': '42aa6d7b38925475ca3c0a1b37fe411609b30b9b111594282100975576e102bb',
        '../src/native/tools.jsx': 'a012b8dd284088d71b8064a73a73993e60b0526d2b06da4ff69e60aed138424f',
        '../src/native/tools.css': '78cf8f4b1e1196e6fb94d14fbd5c8d463096d0cc0952dccdba438b27e6510d25',
        '../src/native/identity.css': '0fe530fd8f77cff4e8784c2bf81fe63bf4c771d9d0888cf51e26ce13a4a01a7f',
        '../src/native/workspace.css': 'cd2a18a5cfdba7c5b3e798beb47fec811cf19dd23e39c7797469192d0a9e694a',
        '../src/native/composer.jsx': 'e4114390ad7b5b81124c988c5b45ccc2e9266addb0df148282581f617137b1dd',
        // Identity bundles these session, catalogue and image controls outside uiCopy.
        '../src/native/approval.jsx': 'aca52ca47d10eba632546b0c85fd8bc7528dcb1c56547bd3e40c51c8920c6a8b',
        '../src/native/model-summary.mjs': 'df7c8e8220944c18b5ecfbf109951ef2f9a56be678a809e7a33b81f39557270d',
        '../src/native/models.jsx': '6c7790420485126e04d2a139c6f0ede43efadacffb40c09f6396521cddbb265d',
        '../src/native/pictures.jsx': 'b40ac035a93cb66c6006cf319912e6f5f238653b3c1e075298f5ef294bdbc44b',
        '../src/native/studio.mjs': 'c5c6511e9fc07257e770bce525e3e000c28d05445e8243968b6769ced721e7ec',
        '../src/native/chart-data.mjs': '9b6e9225d0ce802a5b5e8f25d0feb135508ca359f9ab13977c243a9032c321b5',
        '../src/native/held-drafts.mjs': '3a3a51d253c6892cebf3d061b3182b01e60d2aaf06310a603d479007e8573d88',
        '../src/native/admission.mjs': '4930f853f40d9df0170e6034ec8f9aba595b13875cadca2c4396e6e56bb353b6',
        '../src/native/receipts.mjs': '08526e1a818cc3d4682758aa3a55d52d075de0e986f472e8a64e2092596da703',
        '../src/native/admission-store.mjs': '88b1b582636e5852e5a8c86c91504b0cf134d2bd24d047f558a85ed5d8b83f61',
        '../src/native/instructions.mjs': '8cd4f5e955b44a0baa2ad09a85765f18d2fac3c9a6ca24f13528ba5c70cc1c9a',
        '../src/native/recovery.mjs': '4c13a13b499b5ce0c4d83ad4cb01de53c689619c8ebccec1c71320e20edfdd74',
        '../src/native/recovery.jsx': '694588851e086dbcf6d7234dbf71a09a2bba27da6e98ca78cb08c24383474053',
        '../src/native/context.jsx': 'cb09402beac63e1b5f92ac8b4397bc6e2c04a606bf48119149db0cea716c4583',
        '../src/native/library.jsx': '9b60b0b7861082051ce38154b80b8f640a95c1a4153f1d91a7115209fdd98756',
        '../src/main/harness.ts': 'ab2d0005d8fedc0d7c2cfdb29a9fda5104b2cfeb9529ccb5eabc0c6cf06d8aad',
        '../src/main/native-services.mjs': '744b23ee1b4b1d1a820074095d137d53b2c227491c13a91347aa41035f088972',
        '../src/main/product.ts': 'a71a8171b9bf0473c1428d30486a063d861b6ecacc3e887ec172daeee0537633',
        '../src/main/host-profile.ts': '47233d28b7a2fbc96252205e010798f32436f7ae0e1edfad9d4beb61d5947689',
        '../src/main/commands.ts': '7cb18fd96ab0580919bd68085cabaf92928ad64dce56bec07da8efdc7bc8dbc0',
        '../src/main/images.ts': '7cb90c06c77583da80348b97138817be5bf5405c0248f4906a361975642dc05b',
        '../src/main/native.ts': 'b1fae2bbb1d50ac67a379dccb33ccec4139376c881adf156d52707d3d8bed910',
        '../src/main/native-view.ts': '341a0c678746c1ade02d7c10f4824be2651acc496df897fa0affec78b970ae34',
        '../src/main/workbench-load.ts': '60ce4bafec98a8dbe1002601bc53ebe6798ff76649c466a997705ad84484ca8b',
        '../src/main/workbench.ts': 'b2dfddc40016ebff9d8c430514fb15fe76dec2c22b35ed2f764e1bc598d0fa76',
        // Validate scoped catalogue data and bind device refusals to their delivery phase.
        '../src/main/catalog.ts': 'c6fe1edef044ceca980e360ee08f9a1e69e484a16f276d347e823af1465b05ff',
        '../src/main/delivery-transport.ts': 'c1c0d896248e446bc0ab5b19105ad1b9c95ad91e6f99c7a800b0ee960ba94624',
        '../src/main/delivery-protocol.ts': '51681b664255cbe58f4e8f5c0531221e97e9d4efcbcf76f119969cccadf262b2',
        '../src/main/delivery.ts': 'f562ffc84cfe034b09cfbc6745dbc312c6c0810fb945912624313a27781affc9',
        '../src/main/renewal.ts': '4e81dbd9107094dd30f810bff4befbd53de5217412fb992ff764949e49241937',
        '../src/main/client.ts': '84dcd1f9425674fbc1b4ae149c58c0f50e5f1e5537a8811719d0ae6b8874dacd',
        '../src/main/client-state.ts': 'b4195e034d0b278c4ea13676ad7697136bea52dae6120bbe048a0afd552b3274',
        '../src/main/storage.ts': '1a20e6dde7efb4ffde0e5cbb3fee52ae0e74051549a57925a945f63b5601489b',
        '../src/main/engine.ts': 'c4538f23028a80139e5d73772d48dd9af5849da383a7b39b18bdc78d6968300d',
        '../src/main/host-environment.ts': '97007e2964f289e8bffba2b6315444cb90f50c6745b9235805ad54a1fb3b27b9',
        '../src/main/child-lifetime.ts': 'a2a15721e62ac2e636397d6df7d5dfa1c811b2264e93bd159718a11dd1456a0c',
        '../src/main/index.ts': '3d2c771fb2b09c5277876ae953d98ecccbc65e3b054e358c68fd7797b8f0beb8',
        '../src/main/model-memory.ts': 'a711f2f8c2091b91e6844c5e36a00ebbbe1d02f6c29934b3cbfe891c0174cca0',
        '../src/native/session-route.ts': '705ba9ca2697c632623bd529c3b46b6265cd53e2e4adb9a2db785260e14db06f',
        '../src/ui/CommandCanvas.vue': '6cde58fbb8306d8a0df06bcd6610761bdb27fa7af326d5dc80ca0f1205db60e4',
        '../src/native/identity.css': '60c7a45346d6123431e03cbe830bf881274266dd50a62171b16176247f1c0054',
        '../src/main/managed/main.ts': '41dd60189b123af6b9484b4eb23c7c47cc423b37ce925fe6bd29dc4c81d78f84',
        '../src/main/managed/bench.ts': '1cf5232ea0b4ae6e7cdd70f4225d682da753c6fc854a0c5ce44960cb4b060080',
        '../src/main/managed/desktop.ts': '86b11f2c11aa7cabcd709bf40b882eea1d790aa92e55416992e1e43e3abf00d7',
        '../src/main/managed/route.ts': 'f0472bc78300f309f9643bb4b3ce61ffa9808b936c5170e691cf5c06d809af4b',
        '../src/main/managed/catalogue.ts': 'f24fbd2b7675ba4409a0b02051c89d004055967e44c33384735b0bf148f4758f',
        '../src/native/viewport.mjs': 'f5521f8cda1d30ede7800ca28b3c4e453c4bd3696aab42266f777b2de223b6c6',
        '../src/native/visuals.css': '58864c30418b288690c9f78fd14b4eab4a79c9b302c3aa4f97948ee5c47dfff9',
        '../src/native/models.css': '3c35d4c8493bb7e2731bdf56cbe3ee0ee9ae2daff3849213ee746855771be455',
        '../src/main/decision.ts': '6569edab3ce17db48f5a6d2c17eb149b4edc894abccdd9343e38a12dbeea80f5',
        '../src/main/decision-preload.ts': '66f648e33e0c0aff3f6d92a1e9a792e3bdb9c7e06ac6fc22829dfc33006ab8ec',
        '../src/main/decision-window.ts': 'd45a6f2d0709765429ba07487f6b120f7460ebe32e7762d13c13aa9e82872d3e',
        '../src/main/lifecycle.ts': '49be593264b9361ffe44ead918175206e1a71dd8019e4b9effa2167ecbf2aca4',
        '../src/main/managed/allowance.ts': '622176fe19bdd764d16f388b518761ed4885aba31d08a971e2eb83d73cd48f6e',
        '../src/main/managed/contract.ts': 'fe404c549bd379b9b11692a971906ecdd80a52361322cd65bd6c25141ae6b169',
        '../src/main/managed/controller.ts': 'b10cc3a4790d29ebea7d6e366ef659ab41ef5dde1979d6b2a7ef2eaa49434f77',
        '../src/main/managed/proof/client.ts': 'd6aeb008d89badf4ac7bef5a89c934b2f9a4a1f42cf4d1a14953bd5ab1c95338',
        '../src/main/managed/proof/wire.ts': '03f1ee82f9a8aa877fcfd62ecbb90aec52b93c26e4aeb70f280d905656f8971d',
        '../src/main/managed/quota/errors.ts': '63fd1354bda101792d6ddca383046874827a50c8ecda8a34113a57febc26a41e',
        '../src/main/managed/stream/errors.ts': '74b2851bdc279425c8cb82bf9513a4da825da79fa727c236562e14dd412f0d4e',
        '../src/main/managed/wire-port.ts': 'b5aa48561ef5ab7cc6b7f8337d2975c278ebb2eb794108274f8a8fd8edf2efa9',
        '../src/managed-desktop.ts': 'd31a7583d0aefe62799a632ce4d622dfc87aa356f4331080059c5dfa3ca3da2c',
        '../src/ui/managed/ManagedShell.vue': '0302e29726562900ae9b47981e861ab523cfba8cff3c01e3f5eebbc927ccf3c5',
        '../src/ui/managed/ManagedDevice.vue': '697937017969672b33ed8e831f5a4c66261ac2d6187e31aa2082d2387d56a547',
        '../src/ui/managed/copy.ts': 'aeaa55538466da28bbdacec60723eeb278b8eb4a9a323150c291ecc61aaa90b3',
        '../src/ui/managed/view.ts': '65c255e622882fc2032eca0574e53d7376d9313ff9d4338ea4a75d17096a327f',
        '../src/ui/StartupStatus.vue': 'dfde1def1521240c10a3b1465ce6f0b2dd2f5c3c58935a8f43977595f02186d1',
        '../src/ui/startup.css': 'f967e343adf46c5d0a143cf9767a3c9802d47541aace708cd72589ffd91bcbb0',
        'build.mjs': '03af43d5e2199a5d6844c39213d096b08c6893daf34c82663173ae9ba797232e',
        'package-core.mjs': 'df62756c0da7c53557f38204ff499c9dcde0a8a1e3a5551b11550a03e0ff1edc',
        '../src/main/library.ts': '357cacfedf37b8cd58e048217d8012ea4444f893b46569e76370fdef99a96aa9'
      },
      packageManager: 'pnpm@9.15.9',
      packageScripts: {
        dev: 'node scripts/build-pnpm.mjs && electron .',
        'build:managed': 'vite build --mode managed && node scripts/build.mjs --managed',
        'package:managed:win': 'node scripts/package.mjs --managed',
        'package:managed:mac': 'node scripts/package-mac.mjs --managed',
        'installer:managed:win': 'node scripts/installer.mjs --managed',
        'verify:managed:win': 'node scripts/verify.mjs --managed --components-only',
        'verify:managed:mac': 'node scripts/verify-mac.mjs --managed',
        'package:mac': 'node scripts/build-pnpm.mjs && node scripts/package-mac.mjs',
        'package:win': 'node scripts/build-pnpm.mjs && node scripts/package.mjs',
        'package:review': 'node scripts/build-pnpm.mjs && node scripts/package.mjs --review && node scripts/review.mjs'
      },
      files: ['ui-copy.mjs', 'workbench-ui.mjs', 'project-directory.mjs', 'preset-defaults.mjs', 'voice-assets.mjs', 'voice-copy.mjs', 'media-choice.mjs', 'cua-native.mjs', 'mac-resources.mjs', 'runtime.mjs', 'build-pnpm.mjs', 'cua-offline.mjs', 'recovery.mjs'],
      ignore: { 'dsh-sources.json': 'upstream source archive pins, checked by PN-006' },
      known: {
        '054f9acef884cc6e8a5592d9e2294e652941a71788d97710426ee078fcd180bb': '111 browser clients including the separate AG entry (pin covers 110 vendor paths)',
        c4a676c1b3dfeebe6a7de279dcf35dcc073fb6f89a175e316eaad0e951766b0b: '12 ESM client export paths',
        '218bcacdc048352bcb4bec16387d2e286c7ac31e2886b5cda7831b9b8b61b08b': 'CUA animator windows/Directory.Build.props',
        '7975d02d0a8bf23915b977ab8945fbc0e20874d32a1ce7dc68743ceebb1d953f': 'CUA animator windows/WindowBorder.targets',
        '149266c8ddb1e4c977f78a18d45af274b1c4aad64915ec4a2a751a8415ed78bf': 'CUA animator source build.mjs (build input, not shipped)',
        ba0681f2efca6d49fabe21712804beb2cc38436d5bc53abea12c20cdc86b5c0d: 'CUA animator CuaAnimator.csproj (build input)',
        fb12b4ccc1f94e28911fb01a572c19611ed9a2ef661f26f81b5754d00d959cd9: 'CUA animator packages.lock.json (build input)',
        d7a68596ab69b06f51ca278a6545148e4269a9381c26d597c13df5d88e08cf5b: 'NuGet licence text microsoft.bcl.hashcode LICENSE',
        '51fe2cc0347f36b3a22952fc7490e7ced90a557d5ce71344c1692f027285e66d': 'NuGet licence text system.text.json NOTICES',
        '388c07f579998286e5df706a2e68bf6e01100187ccb0ff0310e26c3383f7b2b2': 'NuGet licence text microsoft.bcl.hashcode NOTICES'
      },
      otherTarget: sibling ? Object.fromEntries([...policyPins(defaultPolicy(mac ? 'win32-x64' : 'darwin-arm64', { sibling: false }))]) : {}
    },
    // desktop/scripts/runtime.mjs writes engine-version = engineVersion(.fingerprint) = sha256(.fingerprint + these
    // files joined by "\n" + "\n" + process.platform-process.arch), the platform being the build machine's, which
    // for a packaged runtime is its target (4f670f8bd: voice defaults, the macOS copy and the prebuild selection
    // render per platform). PN-007 derives the ordered list and this form from runtime.mjs and compares them with
    // `files`, `fn` and `platformSuffix`; PN-004 recomputes the stamp for the audited target.
    engineStamp: {
      entry: 'runtime.mjs',
      fn: 'engineVersion',
      platformSuffix: true,
      files: [
        'runtime.mjs',
        'build-pnpm.mjs',
        'mac-resources.mjs',
        'cua-native.mjs',
        'cua-offline.mjs',
        'voice-assets.mjs',
        'preset-defaults.mjs',
        'ui-copy.mjs',
        'workbench-ui.mjs',
        'indicator-ui.mjs',
        '../src/turn-activity.ts',
        '../src/native/admission.mjs',
        '../src/native/admission-store.mjs',
        '../src/native/receipts.mjs',
        '../src/native/held-drafts.mjs',
        '../runtime/ag-ui/held-input.mjs',
        'plugin-state.mjs',
        'recovery.mjs',
        '../runtime/presets.mjs',
        'voice-copy.mjs',
        'media-choice.mjs',
        'plugin-guides.mjs',
        'approval-ui.mjs',
        '../src/approval.ts',
        '../assets/strike.ts',
        '../assets/strike-icons.json',
        '../src/i18n.ts',
        '../src/en.json',
        '../src/model-policy.ts',
        'market-display.mjs',
        'project-directory.mjs',
        '../src/native/viewport.mjs',
        '../src/model-options.ts'
      ],
      // No reviewed exceptions. Dropping the Discover renderer must fail PN-007.
      knownOmissions: {},
      // Reached from the entry but reviewed as not shaping staged node_modules.
      notInputs: {
        'primary.mjs': 'prepares primary-runtime/, which runtime.mjs copies on every build; it does not touch node_modules',
        'upstream.mjs': 'imported by primary.mjs only (upstream source archive)',
        'dsh-sources.json': 'imported by primary.mjs and upstream.mjs; pinned and checked by PN-006'
      }
    },
    sources: { pinnedFiles: 52 },
    // Intended changes that are NOT in the checkout this policy was reviewed from. When the audited build or the
    // desktop sources carry them, the related findings still FAIL and are labelled "pending re-pin" with the id
    // below. Review each change, re-pin the affected entries, then delete the pending entry. Empty: F10, #9 and the
    // stamp input fix (d8c907d35), and the F1 auto-resume copy, F4 paused configuration, F8 guard, F10 plugin consent
    // (d2b0a03c5), voice, settings, search and F9 are re-pinned above. A change that has not landed gets
    // no entry and no hash in advance (README.md, "Landed and pinned").
    pending: []
  }
  // Native DSH management and Graph retirement, reviewed against stage13.
  // Removed transforms become exact stock requirements, never exclusions.
  const nativeStock = new Set([
    'client:dsh-client-ui-connectors', 'client:dsh-client-ui-plugin-recommendations',
    'host:dsh-mcp-account', 'host:dsh-plugin-manager',
    'preset:chat', 'preset:cordis', 'preset:minimal', 'preset:ptc', 'preset:standard'
  ])
  for (const m of policy.mods.filter(m => nativeStock.has(m.id)))
    policy.unmodified.push({ id: 'native-stock:' + m.id, path: m.path, sha: m.stockSha })
  policy.mods = policy.mods.filter(m => !nativeStock.has(m.id))
  const changedClient = id => policy.mods.find(m => m.id === 'client:' + id)
  changedClient('dsh-client-ui-chat').agSha = '868705370ac2baa16e237545a46eab471e2681f78311b86dac837103bc52dc5c'
  Object.assign(changedClient('dsh-client-ui-plugin-manager'), {
    agSha: 'f5dcc1679c5ff9cf31fdc8591ca60ecc0207b126f88dcd37a14aeb643bd6ba2b',
    has: ['openWebSearch:()=>{if(!ctx.slots.entries("plugins.item").some(item=>item.options.id==="web-search"))return false;',
      'openList();instance.actions.setView({kind:"item",id:"web-search"});return true}',
      'openConnectors:page=>{openList();instance.actions.setTab(`connectors`);if(page)instance.actions.setView({kind:`tabPage`,tab:`connectors`,page})}'],
    gone: [],
    retained: ['this.ctx.remote.pluginManager.inspect(spec,{registry},controller.signal)',
      'this.ctx.remote.pluginManager.waitForInstall(request.requestId)']
  })
  Object.assign(changedClient('dsh-client-ui-settings-general'), {
    agSha: 'c088981b427fc4e0bcc7d74c4cbe9c41553f16846a640a11849acf6b41601b4b',
    has: ['function releaseText(', 'function AGUpdateRow(', 'globalThis.__AG_PRODUCT__?.updates',
      'api.watch(value =>', 'api.read().then(', 'Upgrade AG_>', 'const carrier=void 0;',
      'e.options.id===\"deepseek-chat-import\"', 'Importing creates sessions in the selected workspace.'],
    gone: ['const UNLOCK_CLICKS_REQUIRED=5;', 'const version=`0.3.0-rc.1`;',
      'const carrier=globalThis.dshDesktop;', 'from:serviceFrom,to:serviceTo', 'from:pageFrom,to:pageTo']
  })
  policy.adapters.ui = policy.adapters.ui.map(name => name === 'orchestra.mjs' ? 'gateway.mjs' : name)
  policy.adapters.ui.push('summary-profile.mjs')
  policy.adapters.retiredSources = { 'ag-ui/orchestra.mjs': '62767122eacb4c096f68a26e1b7434ce9f6fae2ca3486f37dd02b88dfa6b8cac' }
  policy.adapters.styles.sources.push('src/native/window-row.css', 'src/ui/strike-loader.css')
  policy.engineStamp.files.splice(1, 0, 'runtime-assets.mjs')
  policy.engineStamp.files.splice(policy.engineStamp.files.indexOf('ui-copy.mjs') + 1, 0, 'update-ui.mjs')
  policy.scriptPins.reviewed['../runtime/ag-ui/summary-profile.mjs'] = '8aeacdc10ddbfb81db248aeac5995a0a5a84ef5003d3b1d7af09117a470ce451'
  policy.adapters.mounts['host.mjs'] = [
    'sharedTexture from ./desktop-host.mjs', 'managedWeb from ./ag-ui/managed.mjs',
    'gateway() from ./ag-ui/gateway.mjs', 'desktopAuth = * from @deepseek-ai/dsh-host-authentication-desktop'
  ]
  delete policy.adapters.events['ag-ui/orchestra.mjs']
  delete policy.adapters.eventCalls['ag-ui/orchestra.mjs']
  delete policy.adapters.eventSites['ag-ui/orchestra.mjs']
  policy.adapters.events['ag-ui/gateway.mjs'] = ['agent/inbox/claimed', 'agent/inbox/discarded',
    'agent/inbox/inserted', 'agent/request', 'agent/request-error', 'llm-pi-ai/request-headers',
    'llm/models-updated', 'llm/stream', 'session/event']
  policy.adapters.eventCalls['ag-ui/gateway.mjs'] = [
    ['ctx.emit', 'llm/models-updated', 2], ['ctx.emit', 'llm/models-updated', 2],
    ['ctx.on', 'agent/inbox/inserted', 3], ['ctx.on', 'agent/inbox/discarded', 3],
    ['ctx.on', 'agent/inbox/claimed', 3], ['ctx.on', 'agent/request', 3], ['ctx.on', 'session/event', 3],
    ['ctx.on', 'agent/request-error', 3], ['ctx.on', 'llm/stream', 3], ['ctx.on', 'llm/stream', 3],
    ['ctx.on', 'llm-pi-ai/request-headers', 3]
  ]
  policy.adapters.eventSites['ag-ui/gateway.mjs'] = [
    'const config = await next()', 'await checkRoute(agent.session.id, config, signal)',
    'if (!connected || !stamp || !detail(provider, model)) throw unavailable()',
    'await requestContext(exchange,', 'verifyOnly:true',
    'if (!row) throw unavailable()', 'options.maxTokens > modelLimits(row).maxTokens',
    'await checkRoute(options.sessionId, options, options.signal)',
    'yield* admit(options, next, true)'
  ]
  policy.adapters.eventSites['ag-ui/images.mjs'] = [
    'ctx.on("session/disposed", session => permissions.delete(session), { global: true })',
    'ctx.on("agent/disposed", ({ agent }) => permissions.delete(agent.session), { global: true })',
    'for (const event of ["subagent/start", "subagent/end"]) ctx.on(event, ({ id }) => permissions.delete(ctx.sessions.get(id)), { global: true })',
    'if (call.name === name && call.agent && !prepared.has(call)) prepared.set(call, capture(call))',
    'checkPermission() const request = target(exec.agent)',
    'const current = await ctx.workingDirectory.ensure(exec.agent, signal) checkPermission()',
    'const under = workspace?.path ? relative(workspace.path, current) : undefined checkPermission()'
  ]
  policy.overlay.recorded['host.patch'].calls = []
  policy.overlay.calls.providerModels = 'native provider registry data; returns no plugin rows'
  policy.overlay.recorded['worker.patch'].calls = ['compaction', 'modelLimits', 'permissions', 'providerModels']
  delete policy.overlay.reviewedModules['ag-ui/orchestra.mjs']
  Object.assign(policy.overlay.reviewedModules, {
    'ag-ui/gateway.mjs': '071aa49ce89a1a04d8a1601fb063f0579765d59ae55e117536e6e9ff0302facd',
    'ag-ui/summary-profile.mjs': '8aeacdc10ddbfb81db248aeac5995a0a5a84ef5003d3b1d7af09117a470ce451',
    'host.mjs': '051fc19a77cae178ac25588ad7d7c1b5755f2adca410a77b0fd9247408bbb9a2',
    'worker.mjs': '3cf9b41702c74fe1f49c258465939d6909451f8cc140b82f217056e3226ad77d',
    'ag-ui/retry.mjs': 'd10f8d1bee2eec3b0ee6325b85d589349a4b3155ae565f6fdad6b6ad91fc3142',
    'ag-ui/images.mjs': '1959866ca7c6cab2b63fdca4b15072890737d376ac0cebb044d4cc2901153d28',
    'ag-ui/managed.mjs': 'bfea74383d77a530151bb3025c3059db2ac057a8de4ad2f0e9bfae5083ed722e'
  })
  return policy
}

/** Independent restatement of what runtime.mjs selected() leaves out of node_modules when it stages the runtime. */
export function stagingRules(target) {
  const rules = [
    { id: 'stage:node-win-x64', kind: 'path', re: '^node-win-x64(/|$)', why: 'Node ships as runtime/node.exe, not as a package' },
    { id: 'stage:pnpm-internal', kind: 'path', re: '^(\\.bin|\\.pnpm)(/|$)', why: 'pnpm shims and virtual store' },
    { id: 'stage:upstream-src', kind: 'path', dirOnly: true, re: '^@deepseek-ai/[^/]+/src$', why: 'upstream TypeScript sources' },
    { id: 'stage:test-dirs', kind: 'dirname', re: '^(__tests__|test|tests|coverage|\\.github|examples)$', why: 'test and example directories' },
    { id: 'stage:debug-files', kind: 'basename', fileOnly: true, flags: 'i', re: '(\\.map|\\.d\\.[cm]?ts|\\.tsbuildinfo|\\.log|\\.pdb)$', why: 'source maps, typings, logs, debug symbols' },
    { id: 'stage:pnpm-state', kind: 'basename', fileOnly: true, flags: 'i', re: '^(\\.modules\\.yaml|\\.pnpm-workspace-state-v1\\.json|\\.env.*|\\.npmrc)$', why: 'installer state and local config' }
  ]
  if (target === 'darwin-arm64')
    rules.push(
      { id: 'stage:mac-cua-x64', kind: 'path', re: '^@deepseek-ai/dsh-cua-macos/native/bin/darwin-x64(/|$)', why: 'Apple silicon build drops the x64 helper' },
      { id: 'stage:mac-prebuilds', kind: 'path', dirOnly: true, re: '^(node-pty|@deepseek-ai/libreoffice-kit/frame-forwarding)/prebuilds/(?!darwin-arm64$)[^/]+$', why: 'only the darwin-arm64 prebuild is kept' },
      { id: 'stage:mac-reflink', kind: 'path', dirOnly: true, re: '^pnpm/dist/node_modules/@reflink/reflink-(?!darwin-arm64$)[^/]+$', why: 'only reflink-darwin-arm64 is kept' }
    )
  return rules
}

// ════════════════════════════════════════════════════════════════════════════
// Official package inventory (PK-004): the exact @deepseek-ai/* packages of the pinned engine, per target.
// ════════════════════════════════════════════════════════════════════════════
// Provenance (re-derive after any change to desktop/package.json or pnpm-lock.yaml, then review):
//   * desktop/pnpm-lock.yaml sha256 5a279c4d1fa0d00dc371bb8fac591ef4e81854e3847ad64dee913b6cb84aea4b (the same blob
//     at 9a561d258). Its production closure (lockClosure, with the lockfile's own os/cpu fields) is 660
//     packages for win32-x64 (72 skipped for platform, node-win-x64 excluded by lockOptionalExcluded), 391 of them
//     official, and 662 for darwin-arm64 (71 skipped), 392 official. 380 engine packages and 9 third-party packages
//     are common to both; the os/cpu fields recorded in OFFICIAL_PLATFORM decide the rest. The installed package.json
//     files carry the same os/cpu fields.
//   * win32-x64 was observed: the official packages of the AG Desktop 0.8.0 Windows runtime and of the local stock
//     install (desktop/.tmp-runtime) are exactly these 391, name for name and version for version.
//   * darwin-arm64 was NOT observed name by name. The first Apple silicon audit (d8c907d35, the same lockfile) found 392
//     official packages with exactly this version and family breakdown, 28 bundles, 113 client modules, 30 tool
//     packages and no libreoffice-kit-win32-x64, and an installed closure equal to the lockfile's for darwin-arm64
//     (PK-002: 662 required, 71 skipped). A name capture from the next Mac audit should confirm the list.
// Engine packages (all at ENGINE_RELEASE) installed on every target.
const OFFICIAL_ENGINE_SHARED = Object.freeze([
  'dsh',
  'dsh-acp',
  'dsh-acp-app',
  'dsh-action-cards',
  'dsh-agent',
  'dsh-agent-default-model',
  'dsh-agent-instructions',
  'dsh-agent-loop',
  'dsh-agent-preset',
  'dsh-agent-preset-registry',
  'dsh-agent-team',
  'dsh-agent-tool-presentation',
  'dsh-anonymous-user-id',
  'dsh-api-gateway',
  'dsh-api-job-controller',
  'dsh-api-remote-access',
  'dsh-api-remotes',
  'dsh-api-session-controller',
  'dsh-api-settings-controller',
  'dsh-api-terminal-controller',
  'dsh-api-workspace-controller',
  'dsh-api-workspace-files',
  'dsh-app-boot',
  'dsh-app-cast',
  'dsh-atomic-write',
  'dsh-attachment',
  'dsh-attachment-local',
  'dsh-authorization',
  'dsh-base',
  'dsh-bash-local',
  'dsh-bash-sandbox',
  'dsh-brand',
  'dsh-chunked-list',
  'dsh-cli-account',
  'dsh-client-connection',
  'dsh-client-file-upload',
  'dsh-client-hmr',
  'dsh-client-locale',
  'dsh-client-modules',
  'dsh-client-product-analytics',
  'dsh-client-remote-connection',
  'dsh-client-resources',
  'dsh-client-script-realm',
  'dsh-client-script-realm-iframe',
  'dsh-client-shortcuts',
  'dsh-client-ui-account-notifications',
  'dsh-client-ui-action-cards',
  'dsh-client-ui-agent-preset',
  'dsh-client-ui-agent-team',
  'dsh-client-ui-approval',
  'dsh-client-ui-attachment',
  'dsh-client-ui-brand-official',
  'dsh-client-ui-chat',
  'dsh-client-ui-commands',
  'dsh-client-ui-connector-account',
  'dsh-client-ui-connectors',
  'dsh-client-ui-context-menu',
  'dsh-client-ui-conversation',
  'dsh-client-ui-cordis',
  'dsh-client-ui-creation-recommendations',
  'dsh-client-ui-deliverables',
  'dsh-client-ui-device-info',
  'dsh-client-ui-directory-picker-browse',
  'dsh-client-ui-directory-picker-native',
  'dsh-client-ui-dockkit',
  'dsh-client-ui-entry-customization',
  'dsh-client-ui-exec-host',
  'dsh-client-ui-file-actions',
  'dsh-client-ui-file-drag',
  'dsh-client-ui-goal',
  'dsh-client-ui-input-trigger',
  'dsh-client-ui-jobs',
  'dsh-client-ui-layout',
  'dsh-client-ui-message-feedback',
  'dsh-client-ui-model-selection',
  'dsh-client-ui-office-frame-forwarding',
  'dsh-client-ui-open-in-app',
  'dsh-client-ui-permission-presets',
  'dsh-client-ui-plan',
  'dsh-client-ui-plugin-manager',
  'dsh-client-ui-plugin-market',
  'dsh-client-ui-plugin-recommendations',
  'dsh-client-ui-primitives',
  'dsh-client-ui-react',
  'dsh-client-ui-read-aloud',
  'dsh-client-ui-reference',
  'dsh-client-ui-renderer',
  'dsh-client-ui-responsive',
  'dsh-client-ui-schedule',
  'dsh-client-ui-secret-mask',
  'dsh-client-ui-session',
  'dsh-client-ui-session-panel',
  'dsh-client-ui-session-status',
  'dsh-client-ui-settings',
  'dsh-client-ui-settings-account',
  'dsh-client-ui-settings-agent-loop',
  'dsh-client-ui-settings-general',
  'dsh-client-ui-settings-models',
  'dsh-client-ui-settings-session-log',
  'dsh-client-ui-settings-shell',
  'dsh-client-ui-settings-subagent',
  'dsh-client-ui-settings-web-search',
  'dsh-client-ui-shortcuts',
  'dsh-client-ui-sidebar',
  'dsh-client-ui-sidebar-browser',
  'dsh-client-ui-sidebar-documentpreview',
  'dsh-client-ui-sidebar-files',
  'dsh-client-ui-sidebar-right',
  'dsh-client-ui-sidebar-terminal',
  'dsh-client-ui-skill',
  'dsh-client-ui-slot-inspector',
  'dsh-client-ui-slots',
  'dsh-client-ui-subagent',
  'dsh-client-ui-theme',
  'dsh-client-ui-tool',
  'dsh-client-ui-trajectory',
  'dsh-client-ui-user-questions',
  'dsh-client-ui-workflow-run',
  'dsh-client-ui-workspace',
  'dsh-cmdline',
  'dsh-command-compact',
  'dsh-command-feedback',
  'dsh-command-goal',
  'dsh-commands',
  'dsh-compaction',
  'dsh-compaction-basic',
  'dsh-compaction-image-offload',
  'dsh-compaction-tool-result-pruner',
  'dsh-computer-use',
  'dsh-config-editor',
  'dsh-cordis-client-runner',
  'dsh-cordis-host-runner',
  'dsh-creation-recommendations',
  'dsh-credentials',
  'dsh-credentials-local',
  'dsh-cua',
  'dsh-cua-animations',
  'dsh-cua-bundle',
  'dsh-cua-mcp',
  'dsh-deepseek-account',
  'dsh-deepseek-auth',
  'dsh-deepseek-chat-import',
  'dsh-deepseek-llm-api-extensions',
  'dsh-deliverable-file-references',
  'dsh-deque',
  'dsh-device-hub',
  'dsh-error',
  'dsh-exec-host',
  'dsh-exec-host-ssh',
  'dsh-exec-host-ssh-config',
  'dsh-experimental-api-speech-to-text',
  'dsh-experimental-auto-review',
  'dsh-experimental-badge-skill-bundle',
  'dsh-experimental-client-ui-cot-translation',
  'dsh-experimental-client-ui-forge',
  'dsh-experimental-client-ui-stats',
  'dsh-experimental-client-ui-voice-input',
  'dsh-experimental-cot-translation-bundle',
  'dsh-experimental-forge',
  'dsh-experimental-forge-bundle',
  'dsh-experimental-forge-github',
  'dsh-experimental-forge-session',
  'dsh-experimental-inspector',
  'dsh-experimental-inspector-profile',
  'dsh-experimental-liveshare',
  'dsh-experimental-liveshare-protocol',
  'dsh-experimental-plugin-market-bundle',
  'dsh-experimental-ralph-bundle',
  'dsh-experimental-session-inspector',
  'dsh-experimental-session-search',
  'dsh-experimental-session-titles-bundle',
  'dsh-experimental-speech-to-text',
  'dsh-experimental-speech-to-text-sensevoice',
  'dsh-experimental-terminal-bundle',
  'dsh-experimental-tool-worktree',
  'dsh-experimental-translator',
  'dsh-experimental-voice-input-bundle',
  'dsh-experimental-worktree',
  'dsh-file-reference',
  'dsh-file-reference-local',
  'dsh-forge-gitlab',
  'dsh-frame-forwarding',
  'dsh-fs',
  'dsh-fs-exec-host',
  'dsh-fs-local',
  'dsh-fs-observation-policy',
  'dsh-fs-patch',
  'dsh-fs-sandbox',
  'dsh-goal',
  'dsh-goal-round-driver',
  'dsh-harness-dev-context',
  'dsh-headless',
  'dsh-hmr',
  'dsh-home-paths',
  'dsh-host-authentication-desktop',
  'dsh-host-authentication-token',
  'dsh-host-directory-picker',
  'dsh-host-directory-picker-auto',
  'dsh-host-directory-picker-browse',
  'dsh-host-directory-picker-native',
  'dsh-host-environment',
  'dsh-host-frontend-static',
  'dsh-host-open-in-app',
  'dsh-host-plugin-inventory',
  'dsh-host-product-telemetry-otel',
  'dsh-host-webserver',
  'dsh-http-proxy',
  'dsh-jobs',
  'dsh-jobs-local',
  'dsh-latest-reminder',
  'dsh-launch-environment',
  'dsh-lazy-require',
  'dsh-llm',
  'dsh-llm-deepseek',
  'dsh-llm-deepseek-account',
  'dsh-llm-deepseek-api-key',
  'dsh-llm-pi-ai',
  'dsh-llm-retry',
  'dsh-mcp-account',
  'dsh-mcp-client',
  'dsh-mcp-manager',
  'dsh-mcp-resources',
  'dsh-message-feedback',
  'dsh-message-quotes',
  'dsh-native-command',
  'dsh-office-frame-forwarding-bundle',
  'dsh-office-kit',
  'dsh-official-bundles',
  'dsh-otel',
  'dsh-output-retention',
  'dsh-package-manifest',
  'dsh-permission-presets',
  'dsh-persona',
  'dsh-plan-mode',
  'dsh-plugin-detail',
  'dsh-plugin-manager',
  'dsh-plugin-market',
  'dsh-plugin-market-index',
  'dsh-plugin-package-inventory-deepseek',
  'dsh-plugin-recommendations',
  'dsh-ptc-runtime',
  'dsh-ptc-runtime-node',
  'dsh-pwsh-local',
  'dsh-pwsh-sandbox',
  'dsh-read-aloud',
  'dsh-read-aloud-bundle',
  'dsh-repeat-tool-reminder',
  'dsh-sandbox',
  'dsh-sandbox-local',
  'dsh-sandbox-policy',
  'dsh-sandbox-policy-git',
  'dsh-sandbox-windows-acl',
  'dsh-schedule',
  'dsh-scope',
  'dsh-sdk-app',
  'dsh-sdk-client',
  'dsh-sdk-jsonrpc-server',
  'dsh-sdk-minimal',
  'dsh-sdk-preset',
  'dsh-sdk-protocol',
  'dsh-session',
  'dsh-session-auto-resume',
  'dsh-session-checkpoint-policy',
  'dsh-session-data',
  'dsh-session-data-persisted',
  'dsh-session-format',
  'dsh-session-format-catalog',
  'dsh-session-format-v0-to-v1',
  'dsh-session-format-v1-to-v2',
  'dsh-session-format-v2-to-v3',
  'dsh-session-format-v3-to-v4',
  'dsh-session-log-deepseek',
  'dsh-session-log-export',
  'dsh-session-persistence',
  'dsh-session-persistence-jsonl',
  'dsh-session-persistence-sqlite',
  'dsh-session-projection',
  'dsh-session-projection-cache',
  'dsh-session-query',
  'dsh-session-query-sqlite',
  'dsh-session-reference',
  'dsh-session-stats',
  'dsh-session-store',
  'dsh-session-telemetry',
  'dsh-session-telemetry-otel',
  'dsh-session-title',
  'dsh-session-title-all-prompts-llm',
  'dsh-session-title-first-prompt-llm',
  'dsh-session-title-llm',
  'dsh-session-turn-outline',
  'dsh-settings',
  'dsh-shared-texture',
  'dsh-shell',
  'dsh-shell-env',
  'dsh-skill',
  'dsh-skill-badge',
  'dsh-skill-filesystem',
  'dsh-skill-office',
  'dsh-speech-to-text-deepseek',
  'dsh-spill',
  'dsh-spill-local',
  'dsh-spill-policy',
  'dsh-storage',
  'dsh-storage-domain',
  'dsh-storage-json',
  'dsh-subagent',
  'dsh-subagent-fork-in-process',
  'dsh-subagent-spawn-in-process',
  'dsh-subprocess',
  'dsh-subprocess-local',
  'dsh-system-prompt',
  'dsh-terminal',
  'dsh-terminal-bash',
  'dsh-terminal-panel',
  'dsh-text-to-speech',
  'dsh-text-to-speech-deepseek',
  'dsh-time-context',
  'dsh-timeline',
  'dsh-timeout',
  'dsh-tmux-context',
  'dsh-token-meter',
  'dsh-tool-agent-team',
  'dsh-tool-ask-user',
  'dsh-tool-bash',
  'dsh-tool-bash-persistent',
  'dsh-tool-call-timeout-policy',
  'dsh-tool-cordis',
  'dsh-tool-document',
  'dsh-tool-exec-host',
  'dsh-tool-fs',
  'dsh-tool-fs-search',
  'dsh-tool-goal',
  'dsh-tool-jobs',
  'dsh-tool-present',
  'dsh-tool-pwsh',
  'dsh-tool-pwsh-persistent',
  'dsh-tool-ralph',
  'dsh-tool-registry-native',
  'dsh-tool-registry-ptc',
  'dsh-tool-schedule',
  'dsh-tool-session-control',
  'dsh-tool-session-query',
  'dsh-tool-skill',
  'dsh-tool-str-replace-editor',
  'dsh-tool-subagent',
  'dsh-tool-subagent-control',
  'dsh-tool-terminal',
  'dsh-tool-todo',
  'dsh-tool-web',
  'dsh-tool-workflow',
  'dsh-tool-workspace-dependencies',
  'dsh-tools',
  'dsh-typert-loader',
  'dsh-typert-protocol',
  'dsh-typert-registry',
  'dsh-upstream-skills',
  'dsh-user-approval',
  'dsh-user-questions',
  'dsh-util-bwrap',
  'dsh-util-code-language',
  'dsh-util-crypto',
  'dsh-util-file-operations',
  'dsh-util-ripgrep',
  'dsh-util-text-search',
  'dsh-util-time',
  'dsh-util-values',
  'dsh-util-workspace-path',
  'dsh-web',
  'dsh-web-app',
  'dsh-web-deepseek-api',
  'dsh-web-fetch-http',
  'dsh-web-frontend',
  'dsh-web-search-deepseek',
  'dsh-win32-process',
  'dsh-workflow',
  'dsh-workflow-ptc',
  'dsh-working-directory',
  'dsh-working-directory-context',
  'dsh-workspace',
  'dsh-workspace-changes'
])
// Third-party packages in the engine namespace, installed on every target at these pinned versions.
const OFFICIAL_THIRD_PARTY = Object.freeze({
  cordis: '4.2.0',
  'cordis-plugin-group': '1.2.0',
  'cordis-plugin-include': '1.2.0',
  'cordis-plugin-loader': '1.2.0',
  'cordis-plugin-timer': '1.3.0',
  cosmokit: '1.10.0',
  'libreoffice-kit': '0.2.5',
  'node-addon-system': '0.1.2',
  schemastery: '3.20.0'
})
// Official packages the lockfile restricts with os/cpu: a target installs exactly those its os and cpu satisfy; any
// other one in a runtime was built for another platform.
const OFFICIAL_PLATFORM = Object.freeze({
  'dsh-cua-macos': { version: ENGINE_RELEASE, os: ['darwin'], cpu: [] },
  'dsh-cua-windows': { version: ENGINE_RELEASE, os: ['win32', 'linux'], cpu: [] },
  'libreoffice-kit-darwin-arm64': { version: '0.2.4', os: ['darwin'], cpu: ['arm64'] },
  'libreoffice-kit-darwin-x64': { version: '0.2.4', os: ['darwin'], cpu: ['x64'] },
  'libreoffice-kit-linux-arm64-glibc': { version: '0.2.4', os: ['linux'], cpu: ['arm64'] },
  'libreoffice-kit-linux-x64-glibc': { version: '0.2.4', os: ['linux'], cpu: ['x64'] },
  'libreoffice-kit-win32-arm64': { version: '0.2.4', os: ['win32'], cpu: ['arm64'] },
  'libreoffice-kit-win32-x64': { version: '0.2.4', os: ['win32'], cpu: ['x64'] },
  'node-addon-system-darwin-arm64': { version: '0.1.2', os: ['darwin'], cpu: ['arm64'] },
  'node-addon-system-darwin-x64': { version: '0.1.2', os: ['darwin'], cpu: ['x64'] },
  'node-addon-system-linux-arm64': { version: '0.1.2', os: ['linux'], cpu: ['arm64'] },
  'node-addon-system-linux-x64': { version: '0.1.2', os: ['linux'], cpu: ['x64'] }
})
// Recorded counts per target (checked against the lists above as well as against the runtime), and the role counts.
const OFFICIAL_COUNTS = Object.freeze({
  'win32-x64': Object.freeze({ officialPackages: 391, engineTrainPackages: 381 }),
  'darwin-arm64': Object.freeze({ officialPackages: 392, engineTrainPackages: 381 })
})
const OFFICIAL_ROLES = Object.freeze({ bundles: 28, clientModules: 113, toolPackages: 30 })

/**
 * The recorded official inventory of one target: train (names at ENGINE_RELEASE), nonTrain (name -> pinned version),
 * otherPlatform (name -> the platform it is built for; never part of this target's runtime) and the counts. A target
 * without a record gets {recorded: false}, which PK-004 fails: there is no fallback to another target's inventory.
 */
export function recordedInventory(target) {
  if (typeof target !== 'string' || !Object.hasOwn(OFFICIAL_COUNTS, target)) return { target: String(target), recorded: false }
  const [os, cpu] = target.split('-')
  const allows = (list, value) => !list.length || list.includes(value)
  const train = [...OFFICIAL_ENGINE_SHARED]
  const nonTrain = { ...OFFICIAL_THIRD_PARTY }
  const otherPlatform = {}
  for (const [name, p] of Object.entries(OFFICIAL_PLATFORM)) {
    if (!allows(p.os, os) || !allows(p.cpu, cpu)) otherPlatform[name] = p.os.join('|') + (p.cpu.length ? '-' + p.cpu.join('|') : '')
    else if (p.version === ENGINE_RELEASE) train.push(name)
    else nonTrain[name] = p.version
  }
  const byName = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return {
    target,
    recorded: true,
    ...OFFICIAL_COUNTS[target],
    engineTrainVersion: ENGINE_RELEASE,
    ...OFFICIAL_ROLES,
    train: train.sort(),
    nonTrain: byName(nonTrain),
    otherPlatform: byName(otherPlatform)
  }
}
