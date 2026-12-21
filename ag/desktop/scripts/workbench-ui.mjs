import { imageFit, pinImagePoint, bindImageViewport } from '../src/native/viewport.mjs'
import { modelFavourite, modelPolicy } from '../src/model-policy.ts'
import { modelOptions } from '../src/model-options.ts'
import { admissionLedger, commandAdmission } from '../src/native/admission.mjs'
import { admissionRows, admissionText, persistAdmissions } from '../src/native/admission-store.mjs'
import { indicatorMarkup } from './indicator-ui.mjs'
import { recoveryState } from './plugin-state.mjs'

// Small compatibility hooks in the staged DSH browser modules, each guarded
// by the upstream SHA in ui-copy.mjs. Keep the original parser, file API,
// trigger controller, skills/list and invocation logic as the source of truth.
// These functions ship verbatim and must not close over build-time values.
export function mediaPath(path, windows) {
  if (typeof path !== 'string' || /[\u0000-\u001f\u007f]/u.test(path)) return path
  // Only an empty file: authority can denote a local file. Never accept
  // network shares, file://server, device paths or a second decoding pass.
  if (/^file:\/\/\/[^/\\]/i.test(path)) {
    const local = path.slice(7)
    if (!windows || /^\/[A-Za-z]:[/\\]/.test(local)) path = local
  }
  if (windows && /^\/[A-Za-z]:[/\\](?![/\\])/.test(path)) return path.slice(1)
  return path
}

export function dollarMenu(draft, i, caret) {
  // Preserve prices, shell interpolation and a literal dollar inside words.
  return (
    (i === 0 || /\s/u.test(draft[i - 1])) &&
    (i + 1 === caret || /^(?:[a-z][a-z0-9-]*|\p{Script=Han}+)$/u.test(draft.slice(i + 1, caret)))
  )
}

// Both spellings share DSH's one per-session catalog, search and invalidation.
// Directory ownership filters slash rows only. A skill picked from either
// menu can later become the first token, even while commands are changing.
// Keep the native reference until prompt serialization, after adjudication.
export function linkSkillMenu(inputTriggers, source, invalidate) {
  const { candidates: list, onPick } = source
  // A refresh can leave the previous rows visible while their replacements
  // load. Keep the fetch that actually supplied each native menu row.
  const rowsFrom = new WeakMap()
  const candidates = async (session, request) => {
    const pending = list(session, request)
    const catalog = source.agCatalog(session)
    const rows = await pending
    for (const row of rows) rowsFrom.set(row, catalog)
    return rows
  }
  source.candidates = async (session, request) => {
    const rows = await candidates(session, request)
    if (!rows.length || request.position !== 'leading') return rows
    // The command source already requested this directory for the same hit.
    // Wait for that snapshot, never query another session or warm on $.
    const sources = inputTriggers.agSlashSources()
    for (const s of sources) if (s.agReady) await s.agReady(session, request.signal)
    return request.signal.aborted ? [] : rows.filter(row => !sources.some(s => s.agOwns(session, row.name)))
  }
  const pick = request => {
    const { session, candidate } = request
    const catalog = source.agCatalog(session)
    if (!catalog || !source.lexicon(session)?.includes(candidate.name)) return
    if (request.via === 'menu' && rowsFrom.get(candidate) !== catalog) return
    const ref = onPick(request).text.trim()
    const token = '$' + candidate.name
    // Each successful insertion owns one opaque receipt. A second pick of
    // the same name must never renew an older node, even after undo.
    return {
      insert: { source: source.name, ref, label: token, clipboardText: token },
      agInserted(controller, receipt) {
        catalog.agPicked ??= new WeakMap()
        catalog.agPicked.set(receipt, { ref, controller })
      }
    }
  }
  source.onPick = pick
  source.agCurrent = (controller, ref, receipt) => {
    if (!controller || controller.disposed) return false
    const catalog = source.agCatalog(controller.project())
    const pick = catalog?.agPicked?.get(receipt)
    return (
      pick?.controller === controller &&
      pick.ref === ref &&
      catalog.binding.ctx === controller.deps.actx &&
      !catalog.binding.session.getSnapshot().removed
    )
  }
  source.codec = {
    clipboardText: ref => '$' + ref.slice(1),
    async serialize(reference, signal, controller) {
      signal.throwIfAborted()
      const ref = typeof reference === 'string' ? reference : reference.ref
      if (!/^\/[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(ref)) throw new Error('Invalid skill reference')
      if (!source.agCurrent(controller, ref, reference[Symbol.for('ag.skill.pick')]))
        throw new Error(
          globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
            ? '技能列表已更改。请重新选择技能，核对草稿后再发送。'
            : 'The skill list changed. Select the skill again and review your draft before sending.'
        )
      return ref
    }
  }
  const off = inputTriggers.registerSource({
    name: 'skill',
    trigger: '$',
    candidates,
    onPick: pick,
    lexicon: source.lexicon,
    subscribeLexicon: source.subscribeLexicon,
    matchSpace(session, token) {
      return pick({ session, candidate: { name: token.slice(1) }, position: 'leading' })
    }
  })
  window.addEventListener('ag-tools-changed', invalidate)
  return () => {
    window.removeEventListener('ag-tools-changed', invalidate)
    off()
  }
}

// Directory and connection resets can dismiss the controller before the
// catalog notifies its listeners. Preserve DSH's own dismissal identity.
function dismissWithdrawn(controller) {
  const { highlight, groups } = controller.menu.getSnapshot()
  const skill = highlight ? highlight.source === 'skill' : groups.some(g => g.source === 'skill')
  const held = controller.agWithdrawn && controller.agWithdrawn === controller.dismissed
  controller.dismiss()
  if (skill || held) controller.agWithdrawn = controller.dismissed
}

// A lexicon notification can mean either withdrawal or a successful load.
// Park only the withdrawn group, before publishing the new lexicon to the
// editor. Other slash sources can still finish on the shared fetch.
function retireSkillRows(controller, source, projection, retiring) {
  if (source.name !== 'skill') return
  const state = controller.menu.getSnapshot()
  const group = state.groups.find(g => g.source === source.name)
  if (!group || (group.status === 'ready' && !group.items.length) || source.lexicon(projection) !== undefined)
    return
  // Both spellings subscribe to one catalog. Either callback can run first.
  const fetch = controller.fetch
  if (fetch) retiring.add(fetch)
  retiring.add(group.items)
  const parked = group.status === 'pending' ? group : { ...group, status: 'pending' }
  if (parked !== group) {
    controller.menu.set({ ...state, groups: state.groups.map(g => (g === group ? parked : g)) })
  }

  // Lexical's rescan may re-track the same text with a new hit object.
  // DSH then skips its queued refresh. Settle just this still-parked group
  // without warming a catalog or touching a newer query.
  return () => {
    const current = controller.menu.getSnapshot()
    if (controller.fetch !== fetch || !current.groups.includes(parked)) return
    if (!current.highlight || current.highlight.source === source.name) {
      // Never redirect a skill gesture to the first remaining command.
      controller.agDismiss()
    } else {
      controller.reduce({
        type: 'source-settled',
        generation: state.generation,
        source: source.name,
        items: []
      })
    }
  }
}

function skillPicker(source, replace) {
  const head = 'var InputTriggerController=class{'
  source = replace(
    source,
    head,
    'const agRetiring=new WeakSet;' + head + 'agDismiss(){(' + dismissWithdrawn + ')(this)}'
  )
  const watch = 'source.subscribeLexicon(projection,()=>{'
  source = replace(
    source,
    watch,
    watch + 'const retire=(' + retireSkillRows + ')(this,source,projection,agRetiring);'
  )
  const skip = 'if(this.disposed||this.hit!==hit||!this.menu.getSnapshot().open)'
  source = replace(source, skip + 'return;', skip + '{retire?.();return}')
  source = replace(
    source,
    'if(controller.signal.aborted)return;',
    'if(controller.signal.aborted||source.name==="skill"&&agRetiring.has(controller))return;',
    2
  )
  // DSH parks prior items on pending groups. Use its loading placeholder
  // instead of presenting parked skills as options. A queued mouse handler
  // belongs to its rendered group, even if a new row reuses its index.
  source = replace(
    source,
    'group.status===`pending`&&group.items.length===0?',
    'group.status==="pending"&&(group.items.length===0||agRetiring.has(group.items))?'
  )
  source = replace(
    source,
    'const highlight=state.open?state.highlight:null;',
    'const highlight=state.open&&!state.groups.some(g=>g.source===state.highlight?.source&&agRetiring.has(g.items))?state.highlight:null;'
  )
  for (const call of ['onPick(group.source,index)', 'onHover(group.source,index)'])
    source = replace(
      source,
      call,
      'if(group.source!=="skill"||menu.getSnapshot().groups.includes(group))' + call
    )
  // A withdrawn highlight cannot turn its queued Enter into a plain send.
  // Editing the hit clears DSH's dismissal. Escape releases it explicitly.
  const closed = 'if(!state.open)return`pass`;'
  return replace(
    source,
    closed,
    'if(!state.open&&this.agWithdrawn&&this.dismissed===this.agWithdrawn){' +
      'if(key==="enter")return"consumed";' +
      'if(key==="escape"){this.agWithdrawn=void 0;return"consumed"}}' +
      closed
  )
}

// The submit machine freezes these occurrences at Enter. Keep their
// controller and revision through codec resolution, paint, encoding and
// admission. Reading a fresh controller by session ID alone loses identity.
function skillGuard(shell, attempt, controller) {
  const skills = attempt.occurrences.filter(o => o.source === 'skill')
  if (!skills.length) return
  const rev = attempt.agRev ?? shell.rev
  const draft = attempt.draftSnapshot
  const pick = Symbol.for('ag.skill.pick')
  const fail = () => {
    throw new Error(
      globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
        ? '请重新选择技能，确保技能前后有空格，核对草稿后再发送。'
        : 'Select the skill again and check the spacing around it before sending.'
    )
  }
  return () => {
    if (shell.rev !== rev || shell.core.sendingAttempt !== attempt || controller?.disposed) fail()
    const seen = new Set()
    for (const { ref, [pick]: receipt, invalid, offset, length } of skills) {
      if (invalid || seen.has(receipt) || !controller?.agCurrentSkill?.(ref, receipt)) fail()
      seen.add(receipt)
      // DSH scans whitespace-delimited /name tokens. An edit adjoining
      // the chip could otherwise invoke a different skill (e.g. /ag-auto).
      if (
        draft.slice(offset, offset + length) !== '$' + ref.slice(1) ||
        /\S/u.test(draft[offset - 1] ?? '') ||
        /\S/u.test(draft[offset + length] ?? '')
      )
        fail()
    }
    if (shell.deps.inputTriggers?.() !== controller) fail()
  }
}

// DSH resolves a relative @ row against the *current* workingDirectory on
// pick. Drop the menu and abort any pending list if that directory changes.
// Also retire this binding's skill snapshot without warming a new one.
function watchDirectory(binding, controller, live) {
  const face = binding.session.projections.faceOf('workingDirectory')
  let cwd = face.getSnapshot()
  const invalidate = () => {
    for (const source of live.sources) source.agInvalidate?.(binding.sessionId)
  }
  const off = face.subscribe(() => {
    const next = face.getSnapshot()
    if (next === cwd) return
    cwd = next
    controller.agDismiss()
    invalidate()
  })
  return () => {
    off()
    controller.dispose()
    live.controllers.delete(binding)
    invalidate()
  }
}

export function chatMedia(source, replace) {
  const normalizer = '(' + mediaPath + ')(path,globalThis.__AG_PRODUCT__?.platform==="win32")'
  for (const head of ['function resolveWorkspacePath(cwd,path){', 'function fileMediaUrl(base,path){'])
    source = replace(source, head, head + 'path=' + normalizer + ';')
  return source
}

// DSH already formats withdrawn answers and moves them exactly once. A
// foreground /ag(-auto) owns its input until the command also settles.
// Retry only the blocked local append, against the original binding.
export function keepAnswers(ctx, binding, text) {
  const hub = binding.ctx.get('conversation')?.input
  if (!hub) return
  const append = () => hub.requestDraftInitialization(binding, { prompt: text, whenDraftExists: 'append' })
  if (append() !== 'blocked') return
  const input = hub.for(binding.ctx)
  const settled = () => {
    if (ctx.sessions.binding(binding.sessionId) !== binding || binding.session.getSnapshot().removed) {
      release()
      return
    }
    if (!['plain', 'claimed'].includes(input.state.getSnapshot().phase)) return
    release()
    append()
  }
  const release = input.state.subscribe(settled)
  settled()
}

// A blank in the Host's turn history can already own a draft. Read the
// actual shell after retain (InputHub imports even a cold semantic draft).
// A collision throws before any mutation. replaceMain releases that reference
// and the original navigation may try one unnamed creation under its signal.
function transferDrafts(source, replace) {
  // The picker requests a move. Until navigation commits, the editor and
  // selected row still belong to the source. Follow its shell across mounts.
  source = replace(
    source,
    'const[pendingWorkspaceId,setPendingWorkspaceId]=(0,react.useState)();',
    'const pendingWorkspaceId=inputState?.agWorkspaceWait;'
  )
  source = replace(
    source,
    '(0,react.useEffect)(()=>{if(pendingWorkspaceId===void 0)return;' +
      'if(sessionWorkspace?.workspaceId===pendingWorkspaceId||workspaces.phase===`ready`&&pendingWorkspace===void 0)' +
      'setPendingWorkspaceId(void 0)},[pendingWorkspaceId,sessionWorkspace?.workspaceId,workspaces.phase,pendingWorkspace]);',
    ''
  )
  source = replace(source, 'const storedChipTitle=pendingWorkspace?.title??', 'const storedChipTitle=')
  source = replace(
    source,
    'selectedId:pendingWorkspaceId??sessionWorkspace?.workspaceId',
    'selectedId:sessionWorkspace?.workspaceId'
  )
  for (const [choose, switching, named] of [
    ['Choose workspace', 'Switching workspace…', 'Switching to {workspace}…'],
    ['选择工作区', '正在切换工作区…', '正在切换到「{workspace}」…']
  ]) {
    const key = '"hero.chooseWorkspace":`' + choose + '`'
    source = replace(
      source,
      key,
      key + ',"hero.switching":' + JSON.stringify(switching) + ',"hero.switchingTo":' + JSON.stringify(named)
    )
  }
  // A separate line leaves the chip, preset and optional Host room to fit.
  // Keep the workspace trigger and the same editable InputBar mounted.
  const row = 'hero&&heroWorkspaceRow,'
  source = replace(
    source,
    row,
    row +
      'pendingWorkspaceId!==void 0&&(0,react_jsx_runtime.jsx)("div",{role:"status",' +
      'style:{paddingInline:20,fontSize:13,lineHeight:"20px",color:"var(--dsw-alias-label-primary)",overflowWrap:"anywhere"},' +
      'children:pendingWorkspace?.title?t("hero.switchingTo",{workspace:workspaceDisplayTitle(pendingWorkspace.title,t("workspace.defaultName"))}):t("hero.switching")}),'
  )
  // Picking the current workspace keeps its actual blank, even if another
  // blank now precedes it in the list. DSH already reports creation errors.
  source = replace(
    source,
    'setPendingWorkspaceId(workspaceId);props.onWorkspaceSelected(workspaceId,moveDraft).catch(()=>{' +
      'setPendingWorkspaceId(current=>current===workspaceId?void 0:current)})',
    'props.onWorkspaceSelected(workspaceId,moveDraft,workspaceId===sessionWorkspace?.workspaceId?sessionId:void 0,sessionId).catch(()=>{})'
  )
  source = replace(
    source,
    'openWorkspace:(workspaceId,adopt)=>workspaceNavigation.openWorkspace(workspaceId,adopt)',
    'openWorkspace:async(workspaceId,move,current,from)=>{' +
      'const open=adopt=>current===void 0?workspaceNavigation.openWorkspace(workspaceId,adopt):workspaceNavigation.openSession(current);' +
      'if(current!==void 0||from===void 0)return open(move);return (' +
      waitForWorkspace +
      ')(inputHub.shell(from),workspaceId,move,open)}'
  )
  // Disable only Send. The synchronous shell check covers stale click
  // handlers and Enter, without queuing a send or freezing file intake.
  const snapshot = 'draftRev:this.rev,phase:core.phase,'
  source = replace(
    source,
    snapshot,
    snapshot + '...this.agWorkspaceWait&&{agWorkspaceWait:this.agWorkspaceWait.workspaceId},'
  )
  const send = '!primaryRetries&&empty||disabled||machineBusy||uploadsPending'
  source = replace(source, send, send + '||input?.agWorkspaceWait!==void 0')
  source = replace(
    source,
    'const timestamp=Date.now();let state;',
    'const timestamp=Date.now();if(this.agWorkspaceWait)return;let state;'
  )
  source = replace(source, 'moveDraft:nextId=>{', 'moveDraft:(nextId,signal)=>{')
  const next = 'const next=inputHub.shell(nextId);'
  source = replace(
    source,
    next,
    'if(!draft.text&&!attachmentIds.length)return;' +
      next +
      'if(next.snapshot.phase!=="plain"||next.draftSnapshot.text!==""||next.snapshot.attachmentIds.length)' +
      'throw Symbol.for("ag.workspace.occupied");'
  )
  // Keep the original binding check. Finish the semantic move and release
  // the source IDs before DSH cancels and rebinds the uploads.
  const attach = 'if(attachmentIds.length===0||next.addAttachments(attachmentIds)){'
  const move = 'if(draft.text!==``){next.setDraft(draft);from.setDraft(``)}'
  const rebind = 'concreteConversation(ctx).rebindDraftFiles(nextId,attachmentIds,ordinary);'
  const detach = 'if(attachmentIds.length>0)for(const id of attachmentIds)from.removeAttachment(id)'
  source = replace(source, attach, '')
  source = replace(
    source,
    rebind + move + detach + '}',
    'try{(' +
      saveTransfer +
      ')(from,sessionId,next,nextId,draft,conversationStore,parseStoredDraft,CONVERSATION_STORE_KEY,signal);' +
      '}catch(error){if(error===Symbol.for("ag.workspace.occupied"))throw error;throw Symbol.for("ag.workspace.saveFailed")}' +
      detach +
      ';' +
      rebind
  )
  const hub = 'var InputHub=class{'
  return replace(
    source,
    hub,
    hub +
      'agDraft(id){const shell=this.shells.get(this.sessions().binding(id));' +
      'return (shell?.draftSnapshot??readConversationDraft(id)).text!==""}'
  )
}

// DSH aborts the navigation as soon as another selection wins, even when a
// named create remains outstanding. Its late settlement must never unlock
// a newer pick, including a repeat pick of the same destination.
async function waitForWorkspace(shell, workspaceId, move, open) {
  const wait = { workspaceId }
  let signal
  let before
  let waiting
  const clear = () => {
    if (shell.agWorkspaceWait !== wait) return
    shell.agWorkspaceWait = undefined
    // A navigation is not an edit. Don't invoke draft persistence or
    // replace the original snapshot on failure unless input changed.
    if (!shell.disposed) shell.state.set(shell.snapshot === waiting ? before : shell.compose())
  }
  const adopt = Object.assign((id, navigation) => move(id, navigation), {
    agWait(navigation) {
      signal = navigation
      if (signal.aborted) return
      before = shell.snapshot
      shell.agWorkspaceWait = wait
      waiting = { ...before, agWorkspaceWait: workspaceId }
      signal.addEventListener('abort', clear, { once: true })
      shell.state.set(waiting)
    }
  })
  try {
    return await open(adopt)
  } finally {
    signal?.removeEventListener('abort', clear)
    clear()
  }
}

// DSH's subscriber catches setItem errors. The instance that wrote the
// draft can be ahead of storage. Use the same key and semantic parser as
// cold InputHub, without its empty-on-error fallback for a failed read.
function saveTransfer(from, source, next, target, draft, store, parse, key, signal) {
  const origin = from.snapshot
  const destination = next.snapshot
  const check = ok => {
    if (!ok) throw Symbol.for('ag.workspace.saveFailed')
  }
  const semantic = value => {
    const parsed = parse(value)
    check(parsed)
    return parsed.text && JSON.stringify(parsed)
  }
  const saved = id => {
    const raw = localStorage.getItem(key + '.' + id)
    return semantic(raw === null ? '' : JSON.parse(raw).draft)
  }
  if (saved(target)) throw Symbol.for('ag.workspace.occupied')
  const ready = () => !signal?.aborted && !from.disposed && !next.disposed
  const untouched = () => from.snapshot === origin && next.snapshot === destination
  const attach = () => {
    const ids = origin.attachmentIds
    if (!ids.length) return
    // The very first blank publication can throw even on an image-only
    // move. Remove only these IDs, leaving the original upload untouched.
    const previous = from.snapshot
    try {
      check(next.addAttachments(ids) && ready() && from.snapshot === previous)
    } catch (error) {
      for (const id of ids) next.removeAttachment(id)
      throw error
    }
  }
  check(ready() && untouched())
  if (!draft.text) return attach()
  const original = saved(source)
  const wanted = semantic(draft)
  const empty = { text: '', references: [] }
  const owns = (shell, before, value) =>
    !shell.disposed &&
    shell.snapshot.draftRev === before.draftRev + 1 &&
    shell.snapshot.phase === 'plain' &&
    shell.snapshot.attachmentIds === before.attachmentIds &&
    semantic(shell.agSaveHeld(shell.draftSnapshot)) === value
  // A bound writer can synchronously edit either shell. Run it before
  // changing the editor and recheck after normal Lexical publication.
  // Between mounts the same scoped DSH action takes the held snapshot.
  const persist = (shell, id, value) => (shell.persistDraft ?? store.create(id).actions.setDraft)(value)
  const verified = expected => saved(target) === wanted && saved(source) === expected && ready()
  const received = () => owns(next, destination, wanted)
  let applied = false
  let clearing = false
  let cleared = false
  check(ready() && untouched())
  try {
    persist(next, target, draft)
    check(verified(original) && untouched())
    applied = true
    next.setDraft(draft)
    check(verified(original) && from.snapshot === origin && received())
    clearing = true
    persist(from, source, empty)
    check(verified('') && from.snapshot === origin && received())
    cleared = true
    from.setDraft('')
    check(verified('') && owns(from, origin, '') && received())
    attach()
  } catch {
    // A missed autosave can leave the only durable revision on the target,
    // even if its writer threw. Once clearing starts, recheck the source too.
    const canDiscard = () => (!clearing && original === wanted) || saved(source) === wanted
    // Never restore over a reentrant edit, even an identical new revision.
    const restore = (shell, id, before, written, prior, value, changed) => {
      const disk = saved(id)
      if (disk !== written && disk !== prior) return
      if (id === target && (changed || disk === wanted) && !canDiscard()) return
      const ours = () => changed && owns(shell, before, written)
      if (!ours() && (shell.disposed || shell.snapshot !== before)) return
      // Rehydrate current view preferences for compensation. If storage
      // stopped accepting writes, don't hide its surviving copy behind
      // a blank live editor. The transfer notice covers this case too.
      if (disk === written) store.create(id).actions.setDraft(value)
      if (saved(id) !== semantic(value)) return
      if (ours()) shell.setDraft(value)
      else if (shell.snapshot === before) shell.persistDraft?.(value)
    }
    if (clearing) {
      try {
        restore(from, source, origin, '', original, draft, cleared)
      } catch {
        // A writer may have saved and then thrown. Check before removing
        // the last readable copy.
      }
    }
    restore(next, target, destination, wanted, '', empty, applied)
    throw Symbol.for('ag.workspace.saveFailed')
  }
}

// Reuse the browser's existing membership pass. Only a sibling of the
// selected ordinary blank can become an extra row. The draft hold proves
// live images; text uses InputHub's own per-session reader, never a key scan.
function workspaceMembers(list, workspaces, ready, current, archived, hasDraft) {
  const owner = new Map()
  for (const workspace of workspaces) {
    for (const id of workspace.sessionIds) owner.set(id, owner.has(id) ? null : workspace)
  }
  const selected = list.byId[current]
  const group = owner.get(current)
  const eligible =
    ready &&
    list.phase === 'ready' &&
    group &&
    selected?.blank &&
    selected.retainedBy.mainView &&
    !selected.origin &&
    !selected.removed &&
    group.path === selected.cwd &&
    !archived.includes(current)
  const drafts = new Set()
  let listed = false
  const ungrouped = list.ids.filter(id => {
    const row = list.byId[id]
    if (!row) return false
    if (!owner.has(id)) return true
    if (id === current) listed = true
    if (
      eligible &&
      id !== current &&
      row.id === id &&
      row.blank &&
      !row.origin &&
      !row.removed &&
      owner.get(id) === group &&
      row.cwd === group.path &&
      !archived.includes(id) &&
      (row.retainedBy.draft > 0 || hasDraft(id))
    )
      drafts.add(id)
    return false
  })
  return { ungrouped, list: listed && drafts.size ? { ...list, agDrafts: drafts } : list }
}

function workspaceDraftRows(source, replace) {
  const browser = 'function WorkspaceBrowser({'
  source = replace(source, browser, browser + 'agHasDraft,')
  const injected = 'const browserInjected=()=>({'
  source = replace(
    source,
    injected,
    injected + 'agHasDraft:id=>ctx.get("conversation")?.input.agDraft?.(id),'
  )
  source = replace(source, 'const list=useSessions(state=>state);', 'const agList=useSessions(state=>state);')
  const current =
    'const currentRowId=currentRowSessionId(list);const currentBlank=currentRowId!==void 0&&list.byId[currentRowId]?.blank===true?currentRowId:void 0;'
  source = replace(
    source,
    current +
      'const ungroupedMemberIds=(0,react.useMemo)(()=>{const accounted=new Set(workspaces.flatMap(workspace=>workspace.sessionIds));return list.ids.filter(id=>list.byId[id]!==void 0&&!accounted.has(id))},[list,workspaces]);',
    current.replaceAll('list', 'agList') +
      'const {ungrouped:ungroupedMemberIds,list}=react.useMemo(()=>(' +
      workspaceMembers +
      ')(agList,workspaces,workspaceReady,currentBlank,archivedSessionIds,agHasDraft),' +
      '[agList,workspaces,workspaceReady,currentBlank,archivedSessionIds,agHasDraft]);'
  )
  source = replace(
    source,
    'function sessionVisible(session,current,archived,archivedFilter){',
    'function sessionVisible(session,current,archived,archivedFilter,drafts){'
  )
  source = replace(
    source,
    'if(session.blank&&session.id!==current)return false;',
    'if(session.blank&&session.id!==current&&(!drafts?.has(session.id)||archived.has(session.id)))return false;'
  )
  // Keep search and ungrouped queries unchanged.
  for (const call of [
    'if(!sessionVisible(summary,current,archived,archivedFilter))continue;',
    'return s!==void 0&&sessionVisible(s,current,archived,archivedFilter)}',
    'sessionVisible(session,current,archived,rowState.archivedFilter)?[session]'
  ])
    source = replace(source, call, call.replace('archivedFilter)', 'archivedFilter,list.agDrafts)'))
  source = replace(
    source,
    'title:sessionTitle(s),blank:s.blank,',
    'title:sessionTitle(s),blank:s.blank,agDraft:list.agDrafts?.has(s.id),'
  )
  source = replace(
    source,
    'return node.blank?t(`session.new`)',
    'return node.agDraft?t("session.draft"):node.blank?t(`session.new`)'
  )
  source = replace(
    source,
    '"session.new":`New Session`',
    '"draft.saveFailed":"Could not move the draft. Check both sessions for a copy before retrying.",' +
      '"session.draft":"Unsent draft","session.new":`New Session`'
  )
  return replace(
    source,
    '"session.new":`新会话`',
    '"draft.saveFailed":"无法移动草稿。重试前，请检查两个会话中是否有副本。","session.draft":"未发送的草稿","session.new":`新会话`'
  )
}

function workspaceTransfers(source, replace) {
  // Claim DSH's own navigation signal when opening the directory flow,
  // before either await. Session, panel and even A -> B -> A navigation
  // invalidate it. The generic picker factory owns no main navigation.
  const create = 'createWorkspace:input=>workspaces.create(input)'
  const scoped =
    'Object.assign(input=>workspaces.create(input),{agBegin:()=>AbortSignal.any([ctx.layout.beginNavigation(),uiWorkspace.lifetime.signal])})'
  source = replace(source, create + ',requestSearch:', 'createWorkspace:' + scoped + ',requestSearch:')
  source = replace(
    source,
    create + ',hooks:{directoryFlow}',
    'createWorkspace:directoryFlow===pickerFlowSource?' +
      scoped +
      ':input=>workspaces.create(input),hooks:{directoryFlow}'
  )
  const open = 'const openDirectoryFlow=(0,react.useCallback)(()=>{'
  source = replace(source, open, open + 'agOwner.current={signal:createWorkspace.agBegin?.()};')
  source = replace(source, 'setFlowOpen(true)},[onClose]);', 'setFlowOpen(true)},[onClose,createWorkspace]);')
  const adopt =
    'const adoptDirectory=path=>createWorkspace({path}).then(workspace=>{setFlowOpen(false);onPick(workspace.workspaceId)}).catch(reason=>{setModalError(reason instanceof Error?reason.message:String(reason));setFlowOpen(false);setErrorOpen(true)});'
  source = replace(
    source,
    adopt,
    'const agOwner=react.useRef();react.useLayoutEffect(()=>()=>{agOwner.current=void 0},[]);' +
      'const adoptDirectory=path=>(' +
      adoptDirectory +
      ')(agOwner,path,createWorkspace,onPick,setFlowOpen,setModalError,setErrorOpen);'
  )
  const failed =
    'draftPreparationFailed(){const message=this.ctx.locale.bind(`workspace`)(`draft.initializationFailed`);'
  source = replace(
    source,
    failed,
    'draftPreparationFailed(reason){const message=this.ctx.locale.bind("workspace")(' +
      'reason===Symbol.for("ag.workspace.saveFailed")?"draft.saveFailed":"draft.initializationFailed");'
  )
  const connect = 'let sessionId;try{sessionId=await this.connectBlank(workspaceId,reuse)}'
  source = replace(source, connect, 'beforeOpen?.agWait?.(navigation);' + connect)
  const select = 'this.replaceMain(sessionId,navigation,`reveal`,beforeOpen)'
  source = replace(
    source,
    select,
    'const adopt=beforeOpen&&(id=>beforeOpen(id,navigation));try{' +
      select.replace('beforeOpen', 'adopt') +
      '}catch(reason){' +
      'if(reason===Symbol.for("ag.workspace.saveFailed")&&!navigation.aborted)this.draftPreparationFailed(reason);' +
      'if(reason!==Symbol.for("ag.workspace.occupied"))throw reason;' +
      'return (' +
      openFreshDraft +
      ')(this,navigation,workspaceId,reuse,adopt)}'
  )
  return workspaceDraftRows(source, replace)
}

async function adoptDirectory(ref, path, create, pick, setFlowOpen, setError, setErrorOpen) {
  const owner = ref.current
  if (!owner || owner.busy) return
  owner.busy = true
  const live = () => ref.current === owner && !owner.signal?.aborted
  try {
    if (!live()) return
    const workspace = await create({ path })
    if (live()) pick(workspace.workspaceId)
  } catch (error) {
    if (!live()) return
    setError(error instanceof Error ? error.message : String(error))
    setErrorOpen(true)
  } finally {
    if (ref.current === owner) setFlowOpen(false)
  }
}

// Do not join an in-flight named reuse or restart the navigation. Even the
// unnamed result goes through the same ownership check before any mutation.
async function openFreshDraft(service, signal, workspaceId, { agentPreset }, beforeOpen) {
  if (signal.aborted) return
  try {
    const id = await service.createNamed({
      workspaceId,
      ...(agentPreset === undefined ? {} : { agentPreset })
    })
    if (!signal.aborted) service.replaceMain(id, signal, 'reveal', beforeOpen)
  } catch (error) {
    if (!signal.aborted) service.draftPreparationFailed(error)
    throw error
  }
}

// DSH binds a Session's Conversation store writer only while that Session's
// view is mounted, and an attempt (adjudicating, submitting or sending) keeps
// the composer read-only until the Host answers. A Session left between Enter
// and that answer therefore never stored the answer's draft: the accepted
// message was emptied in memory, its text stayed in storage, and AG's client
// state mirror brought it back after a close or crash (review state-renew14).
// Keep the writer of an unmounted view until the attempt settles, so storage
// gets exactly what DSH publishes then: the emptied draft after acceptance,
// nothing new after a refusal, failure or cancellation. Each binding has its
// own identity: releasing one never undoes a later binding of the same store.
export function keepDraftWriter(shell, write) {
  const owned = phase => phase === 'adjudicating' || phase === 'submitting' || phase === 'sending'
  const writer = draft => write(draft)
  shell.persistDraft = writer
  const release = () => {
    if (shell.persistDraft === writer) shell.persistDraft = undefined
  }
  return () => {
    if (shell.persistDraft !== writer || !owned(shell.state.getSnapshot().phase)) return release()
    const stop = shell.state.subscribe(() => {
      if (owned(shell.state.getSnapshot().phase)) return
      stop()
      // DSH writes the settled draft right after it notifies subscribers.
      queueMicrotask(release)
    })
  }
}

// Wait one frame for the AG recovery slot. Keep the native announcement
// if the active session has no visible recovery actions.
export function cancellationToast(sessionId, error, showToast, view = window) {
  const frame = view.requestAnimationFrame(() => {
    const ledger = view.__agAdmissions
    const owner = ledger?.promptFailures?.get(error)
    if (
      owner?.id === sessionId &&
      (owner.accepted ||
        (!ledger.pending(sessionId, owner.requestId) &&
          !ledger.snapshot(sessionId).records.some(record => record.requestId === owner.requestId)))
    )
      return
    const status = view.document.querySelector(
      '[data-ag-admission="' + view.CSS.escape(sessionId) + '"] [role="status"]'
    )
    if (!status?.getClientRects().length) showToast(error.message + ' (' + error.code + ')')
  })
  return () => view.cancelAnimationFrame(frame)
}

// The Host keeps admitting a prompt after its caller stops waiting, and an
// ordinary session deduplicates on the request ID (a subagent continuation
// does not). An unconfirmed receipt leaves the prompt tracked in the realm's
// admission ledger (src/native/admission.mjs) until its ID shows up in the
// session or the user explicitly releases it. Meanwhile an identical prompt
// and delivery mode reuses that ID, so a late acceptance and a resend stay
// one message, and any other prompt for the session is refused here, before
// the Host, until the user confirms it as a new message. The refused draft
// stays in the composer. Unrelated acknowledgements never forget a tracked
// ID. A gateway or transport failure is unconfirmed, a Host refusal is not.
// The attempt is written ahead, synchronously before the prompt leaves, with
// the last durable seq this client holds, so a page that closes or restarts
// before the receipt still tracks it (src/native/admission-store.mjs). The
// composer is referenced weakly. The receipt bound stays 15 seconds.
export async function verifySubmission(api, directory, signal) {
  if (!api?.verifyModels) return
  const read = () => directory?.store?.getSnapshot()
  const current = read()?.current
  if (current && !/^ag-[1-9]\d*$/.test(current.provider) && !api.employee) return
  const zh = globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
  const deny = () => {
    throw Error(
      zh
        ? '请核对当前模型和费率。草稿已保留。'
        : 'Check the selected model and rates. Your draft has been kept.'
    )
  }
  const check = () => {
    signal?.throwIfAborted()
    const state = read()
    if (
      !current ||
      state?.status !== 'ready' ||
      state.pending ||
      !state.routable ||
      state.current?.provider !== current.provider ||
      state.current.model !== current.model ||
      state.current.reasoningEffort !== current.reasoningEffort
    )
      deny()
  }
  check()
  const group = Number(current.provider.slice(3))
  const reply = await (api.employee ? api.verifyModels() : api.verifyModels(group))
  check()
  const profile = reply?.result
  const scope = profile?.groups?.find(g => g.groupId === group)
  const row = profile?.catalogs?.[group]?.find(m => m.id === current.model)
  if (
    !scope?.linked ||
    scope.paused ||
    scope.stale ||
    scope.needsVerification ||
    !row ||
    (current.reasoningEffort !== undefined && !row.efforts?.includes(current.reasoningEffort))
  )
    deny()
  return check
}

export async function admitOnce(
  session,
  content,
  mode,
  signal,
  submission,
  ownership,
  composer,
  ledger,
  ms = 15000,
  verify
) {
  const digest = async text => {
    try {
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
      return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
    } catch {
      // A missing digest must never turn prompt text into a ledger key.
      return undefined
    }
  }
  const id = session.sessionId
  const prior = ownership?.prior ?? ledger.snapshot(id).records
  // Capture this submission's revision before the first await. The input may
  // be remounted or edited by the time a delayed transport failure arrives.
  // serializeDraftPrompt trims outer whitespace. Hash the saved plain
  // editor text for recovery, keeping the wire digest for deduplication.
  const plain =
    content.length === 1 && content[0]?.type === 'text' && typeof content[0].text === 'string'
      ? content[0].text
      : undefined
  let editor, now
  try {
    editor = composer?.()?.state
    now = editor?.getSnapshot()
  } catch {}
  const raw =
    plain !== undefined &&
    !now?.attachmentIds?.length &&
    !now?.occurrences?.length &&
    now?.draft?.trim() === plain
      ? now.draft
      : plain
  const submitted = now && {
    input: typeof WeakRef === 'function' ? new WeakRef(editor) : undefined,
    rev: now.draftRev,
    attachments: [...(now.attachmentIds ?? [])]
  }
  const draftHash = now && digest(now.draft)
  const [key, words, text] = await Promise.all([
    digest(JSON.stringify([mode, content])),
    raw === now?.draft ? draftHash : raw === undefined ? undefined : digest(raw),
    draftHash
  ])
  const reviewDraft = submitted && { ...submitted, text }
  let deduped = false
  try {
    deduped = !!key && session.getSnapshot().subagent == null
  } catch {}
  // A later admission of this prompt has a higher seq than any durable event
  // this client already holds. -1: unknown, read from the start.
  let floor = -1
  try {
    const entries = session.eventSource.getSnapshot().entries
    for (let i = entries.length - 1; i >= 0 && floor < 0; i--)
      if (entries[i]?.type === 'event' && Number.isSafeInteger(entries[i].event?.seq))
        floor = entries[i].event.seq
  } catch {}
  const retry = deduped && prior.find(record => record.deduped && record.digest === key)
  let route
  try {
    ownership?.agCheck?.()
    if (verify) route = await verify()
    ownership?.agCheck?.()
  } catch (error) {
    ledger.revokeException(id)
    submission.abandon()
    throw error
  }
  if (
    signal?.aborted ||
    (!key && prior.length) ||
    (retry && !ledger.snapshot(id).records.some(record => record.requestId === retry.requestId))
  ) {
    ledger.revokeException(id)
    submission.abandon()
    return {
      ok: false,
      error: { code: 'ag/admission-cancelled', message: 'Cancelled before the prompt left.' }
    }
  }
  const plan = ledger.plan(id, key, deduped, mode, 'prompt', reviewDraft)
  if (plan.refuse) {
    submission.abandon()
    return {
      ok: false,
      error: { code: 'ag/admission-unconfirmed', message: 'An earlier prompt may still be admitted.' }
    }
  }
  // The fresh echo would never match the earlier ID. Retire it now. The
  // durable message renders whichever attempt the Host admits.
  if (plan.requestId) submission.abandon()
  const requestId = plan.requestId ?? submission.requestId
  const settle = outcome => {
    const finish = () => {
      // Release can abort the composer after the Host accepted the prompt
      // but before DSH committed the draft. Keep that copy guarded.
      if (outcome === 'admitted' && now?.phase === 'sending') {
        const current = editor.getSnapshot()
        if (current.draftRev === submitted.rev && (current.draft || current.attachmentIds?.length))
          outcome = 'unknown'
      }
      const draft = outcome === 'unknown' ? reviewDraft : undefined
      ledger.settle(id, { requestId, digest: key, mode, deduped, floor, draft }, outcome)
    }
    // A successful same-ID retry has no echo of its own. sendSession clears
    // the draft only after we return. Keep the attempt across that gap.
    if (outcome === 'admitted' && editor?.subscribe && editor.getSnapshot().phase === 'sending') {
      const stop = editor.subscribe(() => {
        if (editor.getSnapshot().phase === 'sending') return
        stop()
        // SessionInput publishes before its synchronous draft writer.
        queueMicrotask(finish)
      })
    } else finish()
  }
  // No await between plan and here: the record is stored before the prompt leaves.
  ledger.begin(
    id,
    {
      requestId,
      digest: key,
      mode,
      deduped,
      floor,
      draft: words === undefined ? undefined : { text: words, attachments: [] }
    },
    plan.untracked
  )
  // Write-ahead handshake (src/native/admission-store.mjs durable): the prompt
  // leaves once the account's encrypted store holds the attempt, not with the
  // mirror's next poll and save, after DSH's draft of it. Every tracked prompt
  // waits (plain text, attachments, queue or steer, a subagent's). Refused
  // here, before the Host, when the store did not confirm it; the user may
  // send it once without the confirmation. Nothing is resent automatically.
  const kept =
    !plan.untracked && !plan.unsaved && typeof ledger.durable === 'function'
      ? await ledger.durable()
      : undefined
  // A catalogue change during the write is a local refusal. Preserve any
  // earlier unconfirmed submission sharing this request ID.
  try {
    route?.()
    ownership?.agCheck?.()
  } catch (error) {
    if (!plan.requestId) submission.abandon()
    settle('refused')
    throw error
  }
  // An exception waives storage, never cancellation.
  const cancelled = signal?.aborted || !ledger.pending(id, requestId)
  if (cancelled || kept === 'failed') {
    if (!plan.requestId) submission.abandon()
    if (cancelled) {
      settle('refused')
      return {
        ok: false,
        error: { code: 'ag/admission-cancelled', message: 'Cancelled before the prompt left.' }
      }
    }
    ledger.unsaved(id, requestId, mode, reviewDraft)
    return {
      ok: false,
      error: { code: 'ag/admission-unsaved', message: 'This send could not be recorded on this device.' }
    }
  }
  let result
  try {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(ms)].filter(Boolean))
    result = await session.prompt(content, mode, limit, requestId)
  } catch (error) {
    settle(ownership?.accepted ? 'admitted' : 'unknown')
    throw error
  }
  const code = result.ok ? undefined : result.error?.code
  // DSH publishes the same error object in promptError, without a request
  // ID. A failed RPC may follow an accepted echo or a durable receipt.
  // Link just this failure to the ledger that already owns its uncertainty.
  if (!plan.untracked && typeof code === 'string' && code.startsWith('gateway/'))
    (ledger.promptFailures ??= new WeakMap()).set(result.error, {
      id,
      requestId,
      accepted: !!ownership?.accepted
    })
  settle(
    result.ok || ownership?.accepted
      ? 'admitted'
      : typeof code !== 'string' || code.startsWith('gateway/')
        ? 'unknown'
        : 'refused'
  )
  return result
}

// The realm's one ledger, created by whichever of the staged DSH clients and
// AG's own panels (src/native/admission.mjs realmAdmissions) runs first,
// restored from the page key before its first use. Every change of the key
// asks the client-state mirror to read it at once (src/main/harness.ts
// draftSettled), so a written-ahead attempt does not wait for its next poll.
export const realmLedger = () =>
  'globalThis.__agAdmissions??=(' +
  persistAdmissions +
  ')((' +
  admissionLedger +
  ')(),(' +
  admissionRows +
  '),(' +
  admissionText +
  '))'

// DSH treats any unknown goal argument as a new, armed objective. Keep exact
// queries read-only and never silently translate a stop request into a pause.
function goalControl(line, nativeGoal, sourceAvailable) {
  const match = /^\/(\S+)\s+(status|stop)$/u.exec(line.trim())
  if (!match) return line
  const [, name, action] = match
  // DSH's builtinCommandTokens apply in either language. A claim, unlike
  // an unclaimed draft, carries the definition's registered Host name.
  const current = nativeGoal?.(name)
  if (name !== 'goal' && name !== '目标' && !current) return line
  const zh = globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
  if (action === 'stop')
    throw new Error(
      zh ? '目标未更改。要暂停目标，请使用 /goal pause。' : 'Goal unchanged. Use /goal pause to pause it.'
    )
  if (current !== name || !sourceAvailable?.())
    throw new Error(
      zh
        ? '此会话无法查询目标。请检查当前预设。'
        : 'Goal status is unavailable in this session. Check the current preset.'
    )
  return '/' + name
}

// Keep the session and DSH directory epoch that actually supplied the
// command. A replacement can reuse the same spelling and definition ID.
function commandGuard(runtime, session, desc, shown) {
  const id = session.sessionId
  const owner = runtime.scopeFor(id)
  const entry = runtime.directory.entry(id)
  const epoch = entry.epoch
  return (line, control) => {
    if (
      owner &&
      owner === runtime.scopeFor(id) &&
      entry.epoch === epoch &&
      (!desc ||
        (runtime.directory.resolve(id, desc.name) === desc &&
          runtime.directory.resolve(id, shown) === desc &&
          !runtime.live.contributions.get(shown)?.available(session)))
    )
      return
    // Retain the existing advice for exact controls on an unavailable claim.
    control?.(line)
    throw new Error(
      globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
        ? '会话或命令已更改。请重新选择并核对草稿。'
        : 'The session or command changed. Select the command again and review your draft.'
    )
  }
}

// The menu inserts editable text. A separate Enter may accept a refreshed
// descriptor of the same definition, never a new source, session or preset.
// Without a stable DSH definitionId only that exact catalog row is evidence.
function bareSelection(runtime, session, desc) {
  const id = session.sessionId
  const binding = runtime.sessions().binding(id)
  const owner = binding?.session
  const scope = binding?.ctx
  const entry = runtime.directory.entry(id)
  const { name, definitionId } = desc
  const token = '/' + name
  const identified = typeof definitionId === 'string' && definitionId.trim() !== ''
  const origin = entry.agOrigin
  const generation = runtime.live.agGeneration
  const connection = runtime.ctx.get('connection')?.generation
  const connected = connection?.getSnapshot()
  const picked = entry.epoch
  return {
    token,
    async run(signal, current, fail) {
      const ready = runtime.directory.ensureReady(id, signal)
      const epoch = entry.epoch
      await ready
      // Availability callbacks can themselves change the directory. Check
      // identity after them, including at the last step before the RPC.
      const check = () => {
        const contribution = runtime.live.contributions.get(name)
        const decoration = runtime.live.decorations.get(name)
        if (contribution?.available(session) || decoration?.available(session)) fail()
        const row = runtime.directory.resolve(id, name)
        const sessions = runtime.sessions()
        const state = owner?.getSnapshot()
        if (
          !current() ||
          !scope ||
          !owner ||
          owner.sessionId !== id ||
          binding.session !== owner ||
          binding.ctx !== scope ||
          state.openState !== 'open' ||
          state.removed ||
          sessions.binding(id) !== binding ||
          sessions.scope(id) !== scope ||
          sessions.sessionOf(scope) !== owner ||
          sessions.subagentAddress(id) !== undefined ||
          runtime.ctx.get('commandUi')?.live !== runtime.live ||
          runtime.ctx.get('connection')?.generation !== connection ||
          (connection && connected === undefined) ||
          connected !== connection?.getSnapshot() ||
          generation !== runtime.live.agGeneration ||
          entry !== runtime.directory.entry(id) ||
          origin !== entry.agOrigin ||
          epoch !== entry.epoch ||
          runtime.live.contributions.get(name) !== contribution ||
          runtime.live.decorations.get(name) !== decoration ||
          !row ||
          row.name !== name ||
          row.input !== undefined ||
          row.definitionId !== definitionId ||
          (!identified && (row !== desc || picked !== epoch))
        )
          fail()
      }
      check()
      return runtime.execute(session, token, [], check)
    }
  }
}

function permissionFailure(rejected = false) {
  const zh = globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
  const text = zh
    ? (rejected ? '权限更改失败。' : '未能确认权限更改。') + '请核对当前权限，再用 /权限 重新选择。'
    : (rejected ? 'Permission change failed. ' : 'Couldn’t confirm the permission change. ') +
      'Check current permissions and choose again with /permission.'
  return { kind: 'error', text }
}

// Session.command reports only a match. Use the same commands.execute RPC
// once and keep its full result. Only the native permissions projection can
// confirm the effective bundle (a failed write can leave a different one).
async function permissionResult(runtime, context, line, attachments, choice) {
  const { preset, check, signal } = choice
  const id = context.sessionId
  const failure = permissionFailure()
  try {
    const binding = runtime.sessions().binding(id)
    if (!binding || attachments.length) return failure
    const { session, ctx } = binding
    const face = session.projections.faceOf('permissions')
    const current = () => face.getSnapshot()?.currentValue
    const owns = () => {
      const state = session.getSnapshot()
      return (
        !signal?.aborted &&
        context.sessionId === id &&
        runtime.sessions().binding(id) === binding &&
        binding.session === session &&
        session.sessionId === id &&
        binding.ctx === ctx &&
        runtime.scopeFor(id) === ctx &&
        runtime.sessions().sessionOf(ctx) === session &&
        runtime.sessions().subagentAddress(id) === undefined &&
        state.openState === 'open' &&
        !state.removed &&
        session.projections.faceOf('permissions') === face
      )
    }
    if (check() === false || !owns() || !current()) return failure
    const reply = await runtime.ctx.remote.commands.execute(id, line, attachments)
    const value = reply?.ok === true && reply.value
    const result = value?.result
    if (!owns() || typeof value?.commandId !== 'string' || !value.commandId.trim() || !result) return failure
    // The projection frame and RPC response can arrive in either order.
    // Wait only for a pushed update, never reissue the command.
    if (result.kind === 'success' && current() && current() !== preset) {
      await new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer)
          off()
          signal?.removeEventListener('abort', finish)
          resolve()
        }
        const timer = setTimeout(finish, 1500)
        const off = face.subscribe(() => {
          if (current() === preset || !current()) finish()
        })
        signal?.addEventListener('abort', finish, { once: true })
      })
    }
    if (!owns()) return failure
    const applied = result.kind === 'success' && current() === preset
    const outcome = applied ? { kind: 'success' } : permissionFailure(result.kind === 'error')
    // The typed claim has a local execution event. A popup never had one.
    if (!signal) {
      check()
      runtime.notifyExecuted(id, choice.name, applied ? result : outcome)
      check()
      if (!owns() || (applied && current() !== preset)) return failure
    }
    return outcome
  } catch {
    return failure
  }
}

// The built-in permission row was picked. The menu hit ends at the caret,
// which can be inside the first word. Keep the original DSH coordinates.
function permissionArgument(ctx, segment) {
  if (segment.via !== 'menu') return
  const { span } = segment
  const { draftRev } = span
  const input = ctx.get('conversation')?.input?.for(ctx)
  const state = input?.state?.getSnapshot()
  const draft = input?.draftSnapshot
  if (
    state?.phase !== 'plain' ||
    state.attachmentIds.length ||
    state.occurrences.length ||
    draft?.text !== state.draft ||
    draft.command ||
    draft.quotes?.length ||
    input.agSlashEnd
  )
    return
  const match = /^([\t\p{Zs}]*)(\/\S*)[\t\p{Zs}]+(\S+)[\t\p{Zs}]*$/u.exec(state.draft)
  if (!match || span.start !== match[1].length || draftRev !== state.draftRev) return
  const trigger = match[2].toLowerCase()
  const literal = '/permission'.startsWith(trigger) || '/权限'.startsWith(trigger)
  const end = span.start + match[2].length
  if (span.end <= span.start || span.end > end || (span.end < end && !literal)) return
  if (!literal || span.end < end) {
    // DSH calls onPick before closing the menu. A fuzzy match belongs only
    // to that live hit, and cannot claim unknown text beyond the caret.
    const controller = ctx.get('inputTriggers')?.sessionOf?.(ctx)
    const menu = controller?.menu?.getSnapshot()
    const commands = menu?.groups.find(group => group.source === 'command')
    const hit = controller?.hit
    if (
      !menu?.open ||
      commands?.status !== 'ready' ||
      !commands.items.some(row => row.name === 'permission') ||
      hit?.span !== span ||
      hit.query !== state.draft.slice(span.start + 1, span.end)
    )
      return
  }
  return {
    preset: match[3],
    span: { ...span, start: 0, end: state.draft.length },
    current() {
      // Adding and removing an attachment changes the rail, not draftRev.
      const now = input.state.getSnapshot()
      return (
        ctx.get('conversation')?.input?.for(ctx) === input &&
        now.phase === 'plain' &&
        now.draftRev === draftRev &&
        now.draft === state.draft &&
        now.attachmentIds === state.attachmentIds
      )
    }
  }
}

// Extend only the guarded first-party opening supplied by permissionCommand.
// Settle in the controller's own continuation, directly before the native
// token CAS. A late result cannot consume a newer opening or a changed draft.
function permissionResponse(source, replace) {
  const factory = 'factory:require=>{'
  source = replace(source, factory, factory + ModelRate + '\n' + pageModelQuote + '\n' + permissionFailure)
  source = replace(
    source,
    'function valid() {',
    `let wholeLine
  const connection = runtime.ctx.get('connection')?.generation
  const generation = connection?.getSnapshot()?.id
  function valid(settling = false) {
    if (connection !== runtime.ctx.get('connection')?.generation || generation !== connection?.getSnapshot()?.id) return false
    if (binding.ctx !== ctx || runtime.sessions().sessionOf(ctx) !== session) return false`
  )
  const opening = 'if (!valid()) return'
  source = replace(source, opening, opening + `\n  const argument = (${permissionArgument})(ctx, segment)`)
  // Keep option.active (the actual projection checkmark) and the native
  // risk gate intact. Only seed the keyboard highlight from a live row.
  const index = 'currentIndex(options,current.search)'
  source = replace(
    source,
    index,
    '(binding.command==="permission"?binding.spec.agInitial?.(options,current.search):undefined)??' + index
  )
  // Settlement still requires the same owner. The projection itself may
  // have changed, including a partial write or a withdrawn current value.
  source = replace(
    source,
    'decoration.available(context) &&',
    '(settling || decoration.available(context)) &&'
  )
  const unchanged = 'face.getSnapshot()?.currentValue === value'
  source = replace(
    source,
    unchanged,
    '(settling || ' + unchanged + ') && (!wholeLine || wholeLine.current())'
  )
  // A switch can change the projected value before the RPC reply. A lost
  // projection must still revoke the line even if it reappears in that turn.
  source = replace(
    source,
    'if (!popup.state.getSnapshot().submitting) spec.agCurrent()',
    `if (!popup.state.getSnapshot().submitting ||
        (wholeLine && (!face.getSnapshot()?.currentValue || !valid(true)))) spec.agCurrent()`
  )
  // A partial projection can also arrive after the refusal. Transfer the
  // error strip to the same composer when that update retires its rows.
  const retire = 'if (valid()) return true'
  source = replace(
    source,
    retire,
    retire +
      `
      const state = popup.state.getSnapshot()
      if (state.status === 'ready' && state.error && valid(true) && face.getSnapshot()?.currentValue !== value)
        runtime.noticeFor(id, 'error', state.error)`
  )
  source = replace(
    source,
    'if (spec.agCurrent()) return ui.onSelect(option, context)',
    `if (spec.agCurrent()) return runtime.execute(context, '/permission ' + option.id, [], undefined,
        { preset: option.id, check: spec.agCurrent, signal: popup.binding.abort.signal })
    },
    agInitial(options, search) {
      if (!argument || !options.some(row => row.id === argument.preset)) return
      wholeLine = argument
      const index = filterOptions(options, search).findIndex(row => row.id === argument.preset)
      return index < 0 ? undefined : index
    },
    agAccept(state, event) {
      if (!wholeLine) return true
      const now = popup.state.getSnapshot()
      // Hover can move the highlight between render and click, but an old
      // row index must never pick a different option after filtering.
      if (!event) return now.options === state.options && now.search === state.search
      return !event.repeat && !event.nativeEvent?.repeat && now === state
    },
    agFinish(option, outcome) {
      const current = face.getSnapshot()?.currentValue
      if (!valid(true)) {
        popup.dismiss({ focusComposer: true })
        return false
      }
      if (outcome?.kind === 'success' && current === option.id && decoration.available(context)) {
        // This opening's segment is private. Never mutate the trigger's hit.
        if (wholeLine) segment.span = wholeLine.span
        return true
      }
      const text = outcome?.text ?? permissionFailure().text
      popup.state.set({ ...popup.state.getSnapshot(), submitting: false, error: text })
      return false`
  )
  // Holding the menu's Enter/Tab, or a queued key from the loading view,
  // is not a fresh confirmation of the now-highlighted preset.
  source = replace(source, '[popup,agPicker,rows.length,', '[popup,agPicker,agPicker&&state,rows.length,')
  source = replace(
    source,
    'popup.select(state.active)',
    'popup.binding?.spec.agAccept?.(state,ev)!==false&&popup.select(state.active)',
    2
  )
  // permissionCommand already checks the opening on click. Apply the
  // same check to hover before it can change the next Enter's destination.
  const hover = 'popup.highlight(index)'
  source = replace(source, hover, 'agPicker===popup.binding?.spec.agCurrent&&' + hover)
  for (const row of ['popup.select(index)', hover])
    source = replace(source, row, 'popup.binding?.spec.agAccept?.(state)!==false&&' + row)
  // A single picker can show several risk cards, even for the same option.
  // Bind each callback to the snapshot that rendered its acknowledgement.
  source = replace(source, '},[popup,agPicker])', '},[popup,agPicker,agPicker&&state])', 3)
  for (const action of ['popup.acknowledge(value)', 'popup.cancelConfirmation()', 'popup.confirm()'])
    source = replace(source, action, '(!agPicker||state===popup.state.getSnapshot())&&' + action)
  const select = 'await binding.spec.onSelect(option,binding.context)'
  return replace(
    source,
    select,
    'const agOutcome=' +
      select +
      ';if(this.binding===binding&&binding.command==="permission"&&binding.spec.agFinish?.(option,agOutcome)===false)return'
  )
}

// The secondary picker owns a search input outside the composer keymap.
// Keep preedit text local until composition commits. Match the composer's
// 10 ms grace for engines that deliver the closing Enter after compositionend.
function usePopupInput(react, popup, state) {
  const ime = react.useRef({ active: false, until: 0 })
  const [preedit, setPreedit] = react.useState(null)
  const reset = () => {
    ime.current.active = false
    setPreedit(null)
  }
  react.useEffect(() => {
    if (!state.open) reset()
  }, [state.open])
  return {
    composing(event) {
      return (
        event.isComposing ||
        event.nativeEvent?.isComposing ||
        event.keyCode === 229 ||
        event.nativeEvent?.keyCode === 229 ||
        ime.current.active ||
        Date.now() < ime.current.until
      )
    },
    search: {
      value: preedit ?? state.search,
      onCompositionStart() {
        ime.current.active = true
      },
      onCompositionEnd(event) {
        reset()
        ime.current.until = Date.now() + 10
        popup.setSearch(event.currentTarget.value)
      },
      onBlur: reset,
      onChange(event) {
        const value = event.currentTarget.value
        if (ime.current.active || event.nativeEvent?.isComposing) setPreedit(value)
        else {
          if (preedit !== null) setPreedit(null)
          popup.setSearch(value)
        }
      }
    }
  }
}

// A claimed or bare slash command reaches the Host through the command
// client's execute, never through session.prompt. Consult the same realm
// ledger there (src/native/admission.mjs commandAdmission), restored from the
// page key like the conversation client's: /ag, /ag-auto and any other line
// that can start a model request wait for explicit review while a prompt of
// the session is unconfirmed, also one left by an earlier page or launch. A
// refused claim stays in the composer. Commands that cannot start a request
// run as before.
export function commandClient(source, replace) {
  // A typed /feedback <text> skips the dialog. Name the destination in the menu too.
  source = replace(
    source,
    '"description.feedback":`发送关于当前会话的反馈`',
    '"description.feedback":`在会话日志中记录反馈`'
  )
  source = replace(
    source,
    '"description.feedback":`Record feedback about this session`',
    '"description.feedback":`Add feedback to the session log`'
  )
  source = permissionResponse(source, replace)
  source = modelCommandView(source, replace)
  const keys = 'const onKeyDown=(0,react.useCallback)(ev=>{switch(ev.key){case`ArrowDown`:'
  source = replace(
    source,
    keys,
    'const agInput=(' +
      usePopupInput +
      ')(react,popup,state);' +
      keys.replace('switch(ev.key)', 'if(agInput.composing(ev)){ev.stopPropagation?.();return}switch(ev.key)')
  )
  source = replace(
    source,
    'value:state.search,readOnly:state.submitting,onChange:ev=>{popup.setSearch(ev.currentTarget.value)}',
    'readOnly:state.submitting,...agInput.search'
  )
  // A soft refresh still reports ready and serves the old directory.
  // Drop it before the replacement request. DSH already rejects late lists.
  source = replace(source, 'this.directory.invalidateAll()', 'this.directory.resetConnected()')
  const reset = 'ctx.on(`connection/reset`,()=>{this.directory.resetConnected()'
  source = replace(
    source,
    reset,
    reset.replace('this.directory', 'this.live.agGeneration={};this.directory') +
      ';for(const p of this.live.popups.values)p.dismiss()'
  )
  const preset = 'this.directory.resetSession(sessionId)'
  source = replace(source, preset, 'this.directory.entry(sessionId).agOrigin={};' + preset)
  // The native list can still be showing an earlier row at pointer-down.
  // Do not resolve that name against a replacement directory.
  const rows = 'const visible=rows.filter(c=>req.position===`leading`'
  source = replace(
    source,
    rows,
    'const entry=this.directory.entry(session.sessionId);if(list!==entry.commands)return [];' +
      'for(const row of rows){row.agEpoch=entry.epoch;row.agOrigin=entry.agOrigin??={}}' +
      rows
  )
  const dispatch = 'dispatch(pick){const name=pick.candidate.name;'
  source = replace(
    source,
    dispatch,
    dispatch +
      'if(this.directory.entry(pick.session.sessionId).epoch!==pick.candidate.agEpoch)return;' +
      'if(this.directory.entry(pick.session.sessionId).agOrigin!==pick.candidate.agOrigin)return;'
  )
  // Capture the epoch after ensureReady starts its first pull. A reset
  // during that await must not transfer Enter to the next account.
  const resolve = 'const desc=this.directory.resolve(session.sessionId,typedName);'
  source = replace(
    source,
    'await this.directory.ensureReady(session.sessionId,signal);' + resolve,
    'const ready=this.directory.ensureReady(session.sessionId,signal),check=this.agGuard(session);' +
      'await ready;signal.throwIfAborted();check();' +
      resolve
  )
  const claim = 'leadingClaim(desc,session,shown){'
  source = replace(
    source,
    claim,
    'agGuard(...args){return (' +
      commandGuard +
      ')(this,...args)}' +
      claim +
      'const check=this.agGuard(session,desc,shown);'
  )
  source = replace(
    source,
    'submit:(args,_actx,attachments)=>this.execute(session,line+args,attachments)',
    'submit:async(args,_actx,attachments)=>{check(line+args,' +
      goalControl +
      ');' +
      'const preset=builtinCommandName(desc)==="permission"&&args.trim();' +
      'return this.execute(session,line+args,attachments,undefined,preset?{preset,check,name:desc.name}:undefined)}'
  )
  const head = 'async execute(session,line,attachments=[]){'
  // Consult the same directory, including native aliases and conditional
  // contributions. A cold directory cannot safely rule out a command yet.
  const command = 'trigger:`/`,name:`command`,'
  source = replace(
    source,
    command,
    command +
      'agReady:(s,signal)=>this.directory.ensureReady(s.sessionId,signal),' +
      'agOwns:(s,n)=>this.directory.status(s.sessionId)!=="ready"||' +
      '!!this.directory.resolve(s.sessionId,n)||!!this.live.contributions.get(n)?.available(s),'
  )
  // Preserve popups, local actions and leading claims. A bare Host command
  // (e.g. /compact) must also wait for a separate submit. The trailing space
  // ends completion. Only a leading choice owns command adjudication.
  source = replace(
    source,
    'this.consumeVia(pick.session.sessionId,{via:`menu`,span:pick.span});' +
      'this.runDetached(desc,pick.session,`/${name}`);return`handled`',
    'return{text:"/"+name+" ",agBare:pick.position==="leading"?(' +
      bareSelection +
      ')(this,pick.session,desc):void 0}'
  )
  // A reached endpoint can still refuse the command. Preserve its error
  // and the claimed draft even when the command carried no attachments.
  source = replace(
    source,
    'if(attachments.length>0&&result.value.result.kind===`error`)',
    'if(result.value.result.kind===`error`)'
  )
  const rpc = 'const result=await this.ctx.remote.commands.execute('
  source = replace(source, rpc, 'agCheck?.();' + rpc)
  // A late /export acknowledgement must not download another session's log.
  const notify = 'this.notifyExecuted(session.sessionId,submittedCommandName(line),result.value.result)'
  source = replace(source, notify, 'agCheck?.();' + notify)
  return replace(
    source,
    head,
    'async execute(session,line,attachments=[],agCheck,agPermission){' +
      // Menu, space, restored and pasted claims all reach this canonical line.
      // Never turn a status query into an objective or invoke a shadow command.
      'line=(' +
      goalControl +
      ')(line,name=>{const goal=this.directory.resolve(session.sessionId,name);' +
      'return goal&&builtinCommandName(goal)==="goal"?goal.name:undefined},' +
      '()=>this.ctx.get("inputTriggers")?.agSlashSources?.().some(s=>s.name==="command"));' +
      'const agHeld=(' +
      commandAdmission +
      ')(session.sessionId,line,attachments,' +
      realmLedger() +
      ');if(agHeld)return agHeld;' +
      'if(agPermission)return (' +
      permissionResult +
      ')(this,session,line,attachments,agPermission);'
  )
}

// Native "Continue generating" starts another charged turn. While an earlier
// prompt of the session may still be admitted it needs the same explicit
// review. Its receipt bound stays 15 seconds.
export function continueOnce(session, mode, signal, ledger, ms = 15000) {
  if (signal?.aborted)
    return Promise.resolve({
      ok: false,
      error: { code: 'ag/admission-cancelled', message: 'Cancelled before the prompt left.' }
    })
  if (ledger.plan(session.sessionId, undefined, false, mode, 'continue').refuse)
    return Promise.resolve({
      ok: false,
      error: { code: 'ag/admission-unconfirmed', message: 'An earlier prompt may still be admitted.' }
    })
  return session.prompt([], mode, AbortSignal.any([signal, AbortSignal.timeout(ms)].filter(Boolean)))
}

// Undefined preserves public DSH presets. Null admits nothing while a
// single employee assignment is missing, ambiguous or detached.
export function modelScope(profile, employee) {
  if (employee !== true && profile?.employee !== true) return undefined
  const entry = profile?.groups?.length === 1 && profile.groups[0]
  return entry?.linked === true && Number.isSafeInteger(entry.groupId) && entry.groupId > 0
    ? 'ag-' + entry.groupId
    : null
}

export function scopedProviders(groups, scope) {
  return scope === undefined ? groups : groups.filter(group => scope !== null && group.id === scope)
}

// Join display metadata only to routes DSH already knows. Keep price and
// validity off the model objects passed to DSH label and selection slots.
export function modelDisplay(groups, profile, scope = modelScope(profile), current) {
  return scopedProviders(groups, scope).map(group => {
    if (!/^ag-[1-9]\d*$/.test(group.id)) return group
    const entry = profile?.groups?.find(g => 'ag-' + g.groupId === group.id)
    const rows = profile?.catalogs?.[entry?.groupId]
    // Only narrow the display. DSH retains its exact current choice for
    // projection and effort, even when that row is no longer offered.
    const locale = globalThis.document?.documentElement?.dataset?.agLocale === 'zh' ? 'zh' : 'en'
    const saved = current?.provider === group.id ? current.model : undefined
    const { options, retained } = modelOptions(rows, 'tools', saved, locale)
    const byId = new Map(options.map(row => [row.id, row]))
    const stars = new Set(profile?.modelMemory?.[entry?.groupId]?.favourites)
    const title = entry?.group || group.name?.replace(/^AG_> · /, '') || group.id
    const name =
      entry && profile.groups.some(g => g !== entry && g.group === title)
        ? title + ' · #' + entry.groupId
        : title
    const agGroup = {
      id: group.id,
      name,
      scope,
      sequence: profile?.catalogSequence,
      revision: entry?.routeRevision ?? entry?.revision,
      validUntil: entry?.validUntil,
      paused: entry?.paused === true,
      prices: new Map(),
      retained,
      stale: (!!profile && (!entry?.linked || !Array.isArray(rows))) || entry?.stale === true
    }
    return {
      ...group,
      agGroup,
      models: group.models.map(model => {
        const row = byId.get(model.id)
        if (row && !agGroup.paused && !agGroup.stale) agGroup.prices.set(model.id, row.priceText)
        return {
          ...model,
          name: row
            ? row.detail
              ? row.name + ' · ' + row.detail
              : row.name
            : retained?.id === model.id
              ? retained.name
              : model.name,
          starred: !!row && stars.has(model.id),
          vendor: row?.vendor ?? model.vendor,
          vendorId: row?.vendorId ?? model.vendorId,
          withdrawn: !!profile && (!entry?.linked || !row)
        }
      })
    }
  })
}

// The presentation layer is the only place DSH routes are partitioned.
// Each section keeps its original provider, model, and search order. The
// current-choice/effort lookup deliberately uses the unfiltered directory.
export function modelSections(groups, policy) {
  const sections = []
  for (const group of groups) {
    if (!/^ag-[1-9]\d*$/.test(group.id)) {
      sections.push(group)
      continue
    }
    const byFamily = new Map()
    const seen = new Set()
    for (const model of group.models) {
      const rule = policy(model.id)
      if (rule.hidden || model.withdrawn || seen.has(model.id)) continue
      seen.add(model.id)
      const family = model.vendor || rule.family
      const key = JSON.stringify([group.id, model.vendorId ?? null, model.vendorId == null ? family : null])
      let section = byFamily.get(key)
      if (!section) {
        section = { ...group, family, key, models: [] }
        byFamily.set(key, section)
        sections.push(section)
      }
      section.models.push(model)
    }
  }
  const rank = g => {
    const family = g.family || ''
    return (
      { Anthropic: 0, OpenAI: 1, DeepSeek: 2, Moonshot: 3, JEV: 4, Google: 5, Qwen: 6, MiniMax: 7 }[family] ??
      8
    )
  }
  return sections.sort((a, b) => rank(a) - rank(b))
}

// Compute breaks *after* native search. Keep the single title above the
// scrolling viewport even when the checked row opens near the end. If the
// Host already supplied distinct providers, retain each one's own heading.
// Direct MenuGroup children are required by observeStickyMenuGroups.
export function modelHeadings(sections, jsx) {
  const first = sections[0]?.agGroup
  // Ungrouped native load failures follow the available model sections.
  const single = first && sections.every(section => !section || section.agGroup?.id === first.id)
  const title = group =>
    jsx(
      'h2',
      { 'data-ag-model-group': group.id, title: group.name, dir: 'auto', children: group.name },
      group.id
    )
  return {
    title: single ? title(first) : null,
    list(items) {
      if (single) return items
      return items.flatMap((item, i) => {
        const group = sections[i]?.agGroup
        return group && group.id !== sections[i - 1]?.agGroup?.id ? [title(group), item] : [item]
      })
    }
  }
}

export function modelWarning(issue) {
  const zh = globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
  if (issue === 'paused') return zh ? '分组已暂停' : 'Group paused'
  return zh
    ? '暂时无法确认所选模型。请核对分组与模型。'
    : 'Cannot confirm this model in the current catalogue. Check the group and model.'
}

// Recheck both the displayed snapshot and the latest exact route. A paid
// publication for another group can advance the global counter. Only legacy
// catalogues without their own revision need it as a replacement marker.
export function modelIssue(group, id, profile, scope = modelScope(profile)) {
  if (!group) return scope === undefined ? undefined : modelWarning()
  if (scope !== group.scope || (scope !== undefined && scope !== group.id)) return modelWarning()
  const expired = entry => entry.stale === true
  const live = profile?.groups?.find(g => 'ag-' + g.groupId === group.id)
  if (group.paused || live?.paused) return modelWarning('paused')
  if (expired(group)) return modelWarning()
  if (group.retained?.id === id) return group.retained.reason
  if (!profile) return
  if (
    !live?.linked ||
    expired(live) ||
    (live.routeRevision ?? live.revision) !== group.revision ||
    (group.revision == null && profile.catalogSequence !== group.sequence)
  )
    return modelWarning()
  const row = profile.catalogs?.[live.groupId]?.find(row => row.id === id)
  if (!row || !group.prices.has(id)) return modelWarning()
  if (!live.needsVerification && group.validUntil > Date.now() && row.priceText !== group.prices.get(id))
    return modelWarning()
}

export function modelQuote(group, id, profile, scope = modelScope(profile)) {
  if (!group || !profile || modelIssue(group, id, profile, scope)) return
  const live = profile.groups.find(g => 'ag-' + g.groupId === group.id)
  const until = Math.min(group.validUntil ?? Infinity, live.validUntil ?? Infinity)
  if (live.needsVerification || until <= Date.now()) return
  return group.prices.get(id) ?? ''
}

// Page keys move the highlight only. Measure actual row positions, including
// wrapped labels and intervening provider headings. Never simulate a click.
export function modelListKey(event, list, items, active, highlight, search, busy) {
  if (
    !list ||
    active < 0 ||
    !items[active] ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.defaultPrevented ||
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  )
    return false
  const key = event.key
  const edge = key === 'Home' || key === 'End'
  if (!edge && key !== 'PageUp' && key !== 'PageDown') return false
  if (edge && search && event.target === search && search.value) return false
  event.preventDefault()
  event.stopPropagation()
  if (busy) return true
  const step = key === 'End' || key === 'PageDown' ? 1 : -1
  let next = active
  if (edge) next = step > 0 ? items.length - 1 : 0
  else {
    const anchor = items[active].getBoundingClientRect()
    while (items[next + step]) {
      const target = items[next + step].getBoundingClientRect()
      const span = step > 0 ? target.bottom - anchor.top : anchor.bottom - target.top
      if (next !== active && span > list.clientHeight) break
      next += step
    }
  }
  highlight(next)
  const target = search ?? items[next]
  target.focus({ preventScroll: true })
  // A first option and its brand travel together. Reveal the option again
  // if a very short viewport cannot fit both.
  if (next === 0) list.scrollTop = 0
  items[next].scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' })
  return true
}

// A quote and the menu share no scroll container. Short quotes use their
// natural height. Long ones expose explicit paging from the existing focus.
export function ModelRate({ react, children }) {
  const ref = react.useRef(null)
  const zh = globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
  react.useLayoutEffect(() => {
    const box = ref.current
    const note = box.querySelector('.ag-model-quote')
    const measure = () => {
      // Measure against the entire line before reserving space for controls.
      note.removeAttribute('data-paged')
      if (note.scrollHeight > note.clientHeight + 1) note.setAttribute('data-paged', '')
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(measure)
    resize.observe(box)
    return () => resize.disconnect()
  }, [])
  const h = react.createElement
  const control = (key, text, label) =>
    h(
      'button',
      {
        type: 'button',
        tabIndex: -1,
        'data-rate-page': key,
        'aria-label': label,
        title: label + ' (' + key + ')',
        onMouseDown: e => e.preventDefault(),
        onClick: e => {
          e.stopPropagation()
          pageModelQuote({ key, preventDefault() {}, stopPropagation() {} }, ref.current)
        }
      },
      text
    )
  return h(
    'div',
    { ref, className: 'ag-rate-row' },
    children,
    control('PageUp', 'PgUp', zh ? '上一页费率' : 'Previous rates'),
    control('PageDown', 'PgDn', zh ? '下一页费率' : 'Next rates')
  )
}

// Tab applies the current row in both DSH pickers. Read long quotes from
// that same focus, without inserting another stop in the search/list path.
export function pageModelQuote(event, card) {
  if (
    (event.key !== 'PageUp' && event.key !== 'PageDown') ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.defaultPrevented ||
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  )
    return false
  const note = card?.querySelector('.ag-model-quote')
  if (!note || !note.clientHeight || note.scrollHeight <= note.clientHeight) return false
  // Leave some overlap so a wrapped line at a page boundary is readable.
  const line = note.ownerDocument?.defaultView?.getComputedStyle(note)?.lineHeight
  const step = Number.parseFloat(line) || Math.max(1, Math.floor(note.clientHeight * 0.7))
  const next = note.scrollTop + (event.key === 'PageDown' ? step : -step)
  note.scrollTop = Math.max(0, Math.min(next, note.scrollHeight - note.clientHeight))
  event.preventDefault()
  event.stopPropagation()
  return true
}

// Key the existing note by the exact option and text. A newly highlighted
// quote starts at the top, even when adjacent providers have equal prices.
function quoteNote(identity) {
  return (
    '(0,react_jsx_runtime.jsx)(ModelRate,{react,children:' +
    '(0,react_jsx_runtime.jsx)("div",{role:"note",className:"ag-model-quote",' +
    '"aria-keyshortcuts":"PageUp PageDown",title:agQuote,children:agQuote})},' +
    'JSON.stringify([' +
    identity +
    ',agQuote]))'
  )
}

// Invalidate the displayed quote at the actual deadline, even if the Host
// publication is still in transit. No polling or catalogue fetch.
export function useModelDeadline(react, deadlines) {
  const [, invalidate] = react.useState(0)
  const now = Date.now()
  const until = Math.min(...(deadlines ?? []).filter(value => value > now))
  react.useEffect(() => {
    if (!Number.isFinite(until)) return
    let timer
    const check = () => {
      const left = until - Date.now()
      if (left > 0) timer = setTimeout(check, Math.min(left, 2147483647))
      else invalidate(value => value + 1)
    }
    check()
    return () => clearTimeout(timer)
  }, [until])
}

// A failed refresh can leave a last-good directory for inspection. Surface
// the error alongside it, and never connect or pick a group on its behalf.
async function refreshPicker(api, unavailable, sync = false) {
  if (!api?.refreshModels && !api?.profile) return api?.employee === true ? { error: unavailable() } : {}
  let reply
  try {
    reply = await (sync && api.refreshModels ? api.refreshModels() : api.profile())
    if (reply?.result) return { profile: reply.result }
  } catch {}
  let profile
  try {
    if (api.refreshModels) profile = (await api.profile())?.result
  } catch {}
  return { profile, error: reply?.error || unavailable() }
}

// The closed trigger also renders a provider. Read its local scope without
// refreshing a catalogue. Opening either picker only reads the local view.
export function useModelDisplay(react, directory, open, api, refresh) {
  const [view, publish] = react.useState()
  const latest = react.useRef()
  const attempt = react.useRef()
  const managed = !!(api?.profile || api?.refreshModels || api?.employee === true)
  const shown = view?.directory === directory ? view : undefined
  const update = result => {
    const employee = api?.employee === true || result.profile?.employee === true || latest.current?.employee
    const scope = managed && !result.profile ? null : modelScope(result.profile, employee)
    latest.current = { directory, employee, scope, ...result }
    publish(latest.current)
  }
  const reload = (sync = true) => {
    if (!managed) return
    update({ profile: latest.current?.profile, pending: true })
    const turn = latest.current
    void refresh(sync).then(result => {
      if (turn === latest.current) update(result)
    })
  }
  react.useLayoutEffect(() => {
    let active = true
    // A close can render with the same pending view. Retire that opening's
    // reply even if the closed trigger keeps its last verified profile.
    const mounted = shown && { ...shown }
    latest.current = mounted
    if (open) reload(false)
    else if (api?.profile && !shown?.profile) {
      void api
        .profile()
        .then(reply => {
          if (active && latest.current === mounted && reply?.result) update({ profile: reply.result })
        })
        .catch(() => {})
    }
    const off = api?.onProfile?.(profile => {
      if (active) update({ profile })
    })
    return () => {
      active = false
      attempt.current = undefined
      latest.current = undefined
      off?.()
    }
  }, [open, directory, api])
  const issue = (group, id) => {
    const live = latest.current
    if (!managed) return modelIssue(group, id)
    if (!open || live?.directory !== directory || !live.profile) return modelWarning()
    if (modelScope(live.profile, api.employee) !== live.scope) return modelWarning()
    if (!group && live.scope === undefined) return
    if (live.pending) return modelWarning()
    return modelIssue(group, id, live.profile, live.scope) || (group && live.error)
  }
  return {
    ...shown,
    scope: shown ? shown.scope : managed ? null : undefined,
    reload,
    issue,
    // Keep native focus and selection synchronous for public presets. A
    // managed choice waits for a local read, never another model refresh.
    async confirm(group, id, apply, deny) {
      const blocked = issue(group, id)
      if (blocked) return deny(blocked)
      if (!managed || !group) return apply()
      const turn = latest.current
      const token = (attempt.current = {})
      let profile
      try {
        profile = (await api.profile())?.result
      } catch {}
      if (attempt.current !== token) return
      attempt.current = undefined
      const reason =
        issue(group, id) ||
        (!profile ? modelWarning() : modelIssue(group, id, profile, modelScope(profile, api.employee)))
      if (reason) {
        if (turn === latest.current) {
          const same = modelScope(profile, api.employee) === turn.scope
          update({ profile: same ? profile : undefined, error: reason })
        }
        return deny(reason)
      }
      apply()
    }
  }
}

// DSH owns the immutable /model option order, search index and active row.
// Keep live status alongside that snapshot, including when a withdrawal
// leaves zero rows. Never replace an option in place with a different route.
export function modelSnapshot(options, groups, view, scope, directory, signal, api) {
  let profile = view.profile
  let detached = scope === null
  const retired = new Map()
  const issue = option => {
    if (detached) return view.error || modelWarning()
    const group = option?.group?.agGroup
    if (group) return retired.get(option) || modelIssue(group, option.agModelId, profile, scope) || view.error
    if (!option || !options.some(row => row.agProvider)) {
      if (groups.some(g => g.agGroup?.paused)) return modelWarning('paused')
      if (groups.some(g => g.agGroup?.stale)) return modelWarning()
      return view.error
    }
  }
  const snapshot = {
    subscribe(change) {
      let active = true
      const update = next => {
        if (!active) return
        if (!next || modelScope(next, api?.employee) !== scope) detached = true
        profile = next
        // A regrant must not resurrect a withdrawn choice in this popup.
        for (const option of options) {
          const reason = issue(option)
          if (reason) retired.set(option, reason)
        }
        change()
      }
      const initial = profile
      const off = api?.onProfile?.(update)
      // Close the gap between the opening refresh and the async DSH load.
      if (api?.profile) {
        void api
          .profile()
          .then(reply => {
            if (profile === initial) update(reply?.result)
          })
          .catch(() => {
            if (profile === initial) update(undefined)
          })
      }
      return () => {
        active = false
        off?.()
      }
    },
    get detached() {
      return detached
    },
    get deadlines() {
      return [...groups.map(g => g.agGroup?.validUntil), ...(profile?.groups ?? []).map(g => g.validUntil)]
    },
    headings: groups.map(g => ({ agGroup: g.agGroup })),
    issue,
    favourite(option) {
      const group = option?.group?.agGroup
      if (group && !issue(option))
        return modelFavourite(api, profile, Number(group.id.slice(3)), option.agModelId)
    },
    quote(option) {
      if (!issue(option)) return modelQuote(option?.group?.agGroup, option?.agModelId, profile, scope)
    }
  }
  Object.defineProperty(options, 'agView', { value: snapshot })
  for (const option of options) {
    const provider = option.agProvider
    const id = option.agModelId
    option.agVerify = (current, selection, fresh) => {
      signal?.throwIfAborted()
      // Preserve DSH's own unavailable-provider error for failed entries.
      if (!selection) return
      if (current !== directory || selection.provider !== provider || selection.model !== id)
        throw new Error(modelWarning())
      const reason = issue(option)
      if (reason) throw new Error(reason)
      if (api?.profile || api?.refreshModels || api?.employee === true) {
        if (!fresh || modelScope(fresh, api.employee) !== scope) {
          detached = true
          throw new Error(modelWarning())
        }
        const changed = modelIssue(option.group?.agGroup, id, fresh, scope)
        if (changed) {
          retired.set(option, changed)
          throw new Error(changed)
        }
      }
    }
  }
  return options
}

// Outside the listbox and its row indices. Tab belongs to the native
// picker, so expose an independent shortcut from its existing focus.
export function useFavouriteControl(react, item) {
  const [failure, setFailure] = react.useState(null)
  const [saving, setSaving] = react.useState(false)
  const busy = react.useRef(false)
  const zh = globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
  const label =
    item && (item.starred ? (zh ? '取消收藏' : 'Remove favourite') : zh ? '收藏模型' : 'Add favourite')
  const toggle = async event => {
    event.preventDefault()
    event.stopPropagation()
    if (!item || busy.current || event.repeat) return
    busy.current = true
    setSaving(true)
    setFailure(null)
    try {
      if (!(await item.toggle())) setFailure(item.model)
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const h = react.createElement
  return {
    key(event) {
      if (
        !item ||
        event.isComposing ||
        event.nativeEvent?.isComposing ||
        event.keyCode === 229 ||
        !event.altKey ||
        !event.shiftKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.code !== 'KeyF'
      )
        return false
      void toggle(event)
      return true
    },
    button:
      item &&
      h(
        'div',
        { className: 'ag-model-favourite' },
        h(
          'button',
          {
            type: 'button',
            tabIndex: -1,
            'aria-pressed': item.starred,
            'aria-disabled': saving,
            'aria-keyshortcuts': 'Alt+Shift+F',
            'aria-label': label + ' · ' + item.model,
            title: label + ' · ' + item.model + '  (Alt+Shift+F)',
            onMouseDown: ev => ev.preventDefault(),
            onClick: toggle
          },
          h('span', { 'aria-hidden': true }, item.starred ? '★' : '☆'),
          h('bdi', null, label),
          h('kbd', null, 'Alt+Shift+F')
        ),
        h(
          'span',
          { role: 'status' },
          failure === item.model ? (zh ? '未保存，请重试' : 'Not saved. Try again.') : ''
        )
      )
  }
}

// The shared command popup filters and regroups its snapshot independently
// of ModelSelect. Only /model has this extra level. No synthetic option,
// nested viewport or change to the controller's filtered indexes.
function modelCommandView(source, replace) {
  const groups = 'const groups=(0,react.useMemo)(()=>groupOptions(rows),[rows]);'
  source = replace(
    source,
    groups,
    groups +
      'const agView=state.command==="model"?state.options.agView:null;' +
      'const [,agChange]=react.useState(0);' +
      'react.useEffect(()=>agView?.subscribe(()=>agChange(n=>n+1)),[agView]);' +
      '(' +
      useModelDeadline +
      ')(react,agView?.deadlines);' +
      'const agTitles=state.command==="model"?(' +
      modelHeadings +
      ')(agView?.detached?[]:!state.options.length&&agView?agView.headings:' +
      '(groups.length?groups:state.options).map(block=>block.group),react_jsx_runtime.jsx):null;' +
      'const agNotice=agView?.issue(rows[state.active]),agQuote=agView?.quote(rows[state.active]);' +
      'const agStar=(' +
      useFavouriteControl +
      ')(react,agView?.favourite?.(rows[state.active]));'
  )
  const card = 'ref:cardRef,className:PopupSelectView_module_css_default.card'
  source = replace(source, card, '"data-ag-model-popup":agTitles?"":void 0,' + card)
  const search = 'onKeyDown,children:[(0,react_jsx_runtime.jsx)(`input`,{ref:searchRef'
  source = replace(
    source,
    search,
    'onKeyDown:agView&&!state.error?ev=>{if(agStar.key(ev))return;' +
      'if(agQuote&&!agInput.composing(ev)&&pageModelQuote(ev,ev.currentTarget))return;onKeyDown(ev)' +
      '}:onKeyDown,children:[agTitles?.title,!state.error&&agStar.button,(0,react_jsx_runtime.jsx)(`input`,{ref:searchRef,' +
      '"aria-description":!state.error&&agQuote||void 0'
  )
  const list = 'children:groups.map(({group,rows:groupRows})=>'
  source = replace(
    source,
    list,
    list.replace('children:', 'children:agView?.detached?null:(agTitles?.list??(items=>items))(')
  )
  source = replace(source, '`group:${group.name}`))})', '`group:${group.name}`)))})')
  const error =
    'state.error!==null&&(0,react_jsx_runtime.jsxs)(`div`,{className:PopupSelectView_module_css_default.error'
  source = replace(
    source,
    error,
    'agNotice&&!state.error&&(0,react_jsx_runtime.jsx)("div",{role:"status",className:"ag-model-notice",' +
      'children:agNotice}),' +
      'agQuote&&!state.error&&' +
      quoteNote('rows[state.active].id') +
      ',' +
      error
  )
  const option = 'role:`option`,"aria-selected":index===state.active'
  source = replace(
    source,
    option,
    option +
      ',...agTitles&&option.group?.agGroup&&{"data-provider-id":option.group.agGroup.id,' +
      '"data-model-id":option.agModelId,"aria-disabled":agView?.issue(option)?true:void 0,' +
      'title:option.label===option.agModelId?option.label:option.label+" · "+option.agModelId,' +
      '"aria-description":option.label!==option.agModelId?option.agModelId:void 0}'
  )
  // The native shell searches only visible labels. Keep exact model IDs
  // searchable too when AG supplies a separately localized model name.
  return replace(
    source,
    'fuzzy:[option.label],substring:[option.detail]',
    'fuzzy:option.agModelId&&option.agModelId!==option.label?' +
      '[option.label,option.agModelId]:[option.label],substring:[option.detail]'
  )
}

function modelSubmission(source, replace) {
  // DSH opens the contribution synchronously, before submit locks the
  // composer. Dismiss the old popup first for this attempt only. Keep
  // the native menu freeze and never reopen after Escape or a reset.
  const trigger = 'const inputTriggers=this.deps.inputTriggers?.();if(inputTriggers===void 0){'
  source = replace(
    source,
    trigger,
    'if(!this.agBare&&draft.trim()==="/model"&&!attempt.occurrences.length&&!attempt.quotes.length){' +
      'attempt.agModel=true;this.deps.popup?.()?.dismiss()}' +
      trigger
  )
  const lock = 'if(frozen(this.snapshot.phase)){'
  source = replace(
    source,
    lock + 'this.deps.popup?.()?.dismiss();',
    lock + 'if(!this.core.inflight?.attempt.agModel)this.deps.popup?.()?.dismiss();'
  )
  // A missing trigger service or contribution must not send /model as chat.
  const miss = 'if(outcome===void 0)return this.send(attempt);'
  return replace(
    source,
    miss,
    'if(outcome===void 0&&attempt.agModel)return this.onAdjudicationFailed(attempt,' +
      'globalThis.document?.documentElement?.dataset?.agLocale==="zh"?' +
      '"此会话无法选择模型。":"Model selection is unavailable in this session.");' +
      miss
  )
}

export async function selectRemembered(directory, choice, profile, effort = false) {
  const api = globalThis.__AG_PRODUCT__
  if (!api?.rememberModel || !/^ag-[1-9]\d*$/.test(choice.provider)) return directory.select(choice)
  const group = Number(choice.provider.slice(3))
  const row = profile?.catalogs?.[group]?.find(m => m.id === choice.model)
  if (!row) throw Error(modelWarning())
  const prior = profile.modelMemory?.[group]?.preferences?.find(m => m.id === choice.model)
  const selection =
    !effort && prior?.effort && row.efforts?.includes(prior.effort)
      ? { ...choice, reasoningEffort: prior.effort }
      : choice
  const result = directory.select(selection)
  const generation = directory.generation
  const outcome = await result
  if (!outcome?.ok || directory.disposed || generation !== directory.generation) return outcome
  let unsubscribe
  const commit = () => {
    const state = directory.store.getSnapshot()
    if (directory.disposed || generation !== directory.generation || state.status === 'error') {
      unsubscribe?.()
      return true
    }
    if (
      state.status !== 'ready' ||
      state.pending ||
      !state.routable ||
      state.current?.provider !== selection.provider ||
      state.current.model !== selection.model ||
      state.current.reasoningEffort !== selection.reasoningEffort
    )
      return false
    unsubscribe?.()
    void api
      .rememberModel({
        group,
        model: row.id,
        sequence: profile.catalogSequence,
        ...(effort && { effort: selection.reasoningEffort ?? null }),
        ...(row.vendorId && { category: row.vendorId })
      })
      .catch(() => {})
    return true
  }
  if (!commit()) unsubscribe = directory.store.subscribe(commit)
  return outcome
}

function modelPicker(source, replace) {
  const factory = 'factory:require=>{'
  // These helpers are embedded in the same isolated client factory. Keep
  // shared guard functions in scope for both native selection paths.
  const helpers = [
    modelScope,
    modelOptions,
    modelListKey,
    ModelRate,
    pageModelQuote,
    scopedProviders,
    modelWarning,
    modelIssue,
    modelQuote,
    modelFavourite,
    selectRemembered,
    useModelDeadline,
    modelSnapshot
  ]
  source = replace(
    source,
    factory,
    factory +
      helpers.join('\n') +
      '\n' +
      'const agDisplay=' +
      modelDisplay +
      ';' +
      'const agZh=()=>globalThis.document?.documentElement?.dataset?.agLocale==="zh";' +
      'const agRefresh=sync=>(' +
      refreshPicker +
      ')(globalThis.__AG_PRODUCT__,modelWarning,sync);' +
      // Rank families inside each provider, never across group boundaries.
      'const agSections=groups=>(groups.flatMap(group=>(' +
      modelSections +
      ')([group],(' +
      modelPolicy +
      '))));' +
      'const agHeading=(family,name)=>family?(0,react_jsx_runtime.jsx)("span",{' +
      '"data-ag-family":family,role:"heading","aria-level":3,title:family,dir:"auto",children:family}):' +
      'family===""?(agZh()?"其他模型":"Other models"):name;'
  )
  const providers = 'const groups=(0,react.useMemo)(()=>orderModelProviders(state.groups)'
  source = replace(
    source,
    'select:selection=>available?directory.select(selection)',
    'select:(selection,profile,effort)=>available?selectRemembered(directory,selection,profile,effort)'
  )
  source = replace(
    source,
    'select(selection).then(settleSelection)',
    'select(selection,agView.profile,state.current?.provider===selection.provider&&state.current.model===selection.model).then(settleSelection)'
  )
  source = replace(
    source,
    'const result=await directory.select(selection);',
    'const result=await selectRemembered(directory,selection,fresh?.result);'
  )
  source = replace(
    source,
    providers,
    'const agView=(' +
      useModelDisplay +
      ')(react,directory,open,globalThis.__AG_PRODUCT__,agRefresh);' +
      providers.replace('state.groups', 'agDisplay(state.groups,agView.profile,agView.scope,state.current)')
  )
  source = replace(
    source,
    '[state.groups,accountProviderName]',
    '[state.groups,accountProviderName,agView.profile,agView.scope,state.current]'
  )
  source = replace(
    source,
    'lastActionRef.current=`load`;load()',
    'lastActionRef.current=`load`;load();if(open)agView.reload()'
  )
  source = replace(
    source,
    'const showSearch=choices.length>4;',
    'const sections=(0,react.useMemo)(()=>agSections(groups),[groups]);' +
      'useModelDeadline(react,open?groups.map(g=>g.agGroup?.validUntil):[]);' +
      'const showSearch=sections.reduce((n,g)=>n+g.models.length,0)>4;'
  )
  source = replace(source, '()=>groups.map(group=>({group,index:', '()=>sections.map(group=>({group,index:')
  source = replace(source, '[groups]);const filteredGroups=', '[sections]);const filteredGroups=')
  source = replace(
    source,
    'const visibleModels=',
    'const agTitles=(' +
      modelHeadings +
      ')(filteredGroups.length?filteredGroups:sections.length?sections:groups,react_jsx_runtime.jsx);' +
      'const visibleModels='
  )
  source = replace(
    source,
    'const reasoning=currentChoice?.model.reasoning;',
    'const agActive=pane.kind==="model"?visibleModels[activeModelIndex]:state.current;' +
      'const agGroup=groups.find(g=>g.id===agActive?.provider)?.agGroup;' +
      'const agNotice=!agView.pending&&(agActive?agView.issue(agGroup,agActive.model):' +
      'groups.some(g=>g.agGroup?.paused)?modelWarning("paused"):' +
      'agView.error||(groups.some(g=>g.agGroup?.stale)||agView.scope===null?modelWarning():void 0));' +
      'const agQuote=!agView.pending&&!agNotice&&modelQuote(agGroup,agActive?.model,agView.profile,agView.scope);' +
      'const agStar=(' +
      useFavouriteControl +
      ')(react,pane.kind==="model"&&agGroup&&!agNotice&&!agView.pending?' +
      'modelFavourite(globalThis.__AG_PRODUCT__,agView.profile,Number(agGroup.id.slice(3)),agActive?.model):null);' +
      'const reasoning=currentChoice?.model.reasoning;'
  )
  source = replace(
    source,
    'children:[pane.kind===`root`&&',
    'children:[(pane.kind==="root"||pane.kind==="effort")&&agNotice&&' +
      '(0,react_jsx_runtime.jsx)("div",{role:"status",className:"ag-model-notice",children:agNotice}),' +
      'pane.kind===`root`&&'
  )
  source = replace(source, 'children:[showSearch&&', 'children:[agTitles.title,agStar.button,showSearch&&')
  // Recheck the active row when a quote wraps, a disclosure changes height,
  // the window resizes or DPI changes. Do not scroll the chat behind it.
  source = replace(
    source,
    'if(open&&pane.kind===`model`&&activeModelIndex>=0)itemRefs.current[activeModelIndex]?.scrollIntoView({block:`nearest`})',
    'if(!open||pane.kind!=="model"||activeModelIndex<0)return;' +
      'const list=groupsRef.current,row=itemRefs.current[activeModelIndex];if(!list||!row)return;' +
      'const reveal=()=>{if(activeModelIndex===0)list.scrollTop=0;' +
      'row.scrollIntoView({block:"nearest",inline:"nearest",container:"nearest"})};' +
      'reveal();if(typeof ResizeObserver==="undefined")return;' +
      'const observer=new ResizeObserver(reveal);observer.observe(list);observer.observe(row);return()=>observer.disconnect()'
  )
  const keys = 'const onRootKeyDown=event=>{if(event.nativeEvent.isComposing)return;'
  source = replace(
    source,
    keys,
    keys +
      'if(open&&agStar.key(event))return;if(open&&pane.kind==="model"){' +
      'if(agQuote&&pageModelQuote(event,menuRef.current))return;' +
      'if(modelListKey(event,groupsRef.current,itemRefs.current.slice(0,visibleModels.length),' +
      'activeModelIndex,setHighlightedIndex,showSearch?searchRef.current:null,busy))return;}'
  )
  source = replace(
    source,
    'role:`searchbox`,"aria-label":t(`search.placeholder`)',
    'role:`searchbox`,"aria-label":t(`search.placeholder`),"aria-description":agQuote||void 0'
  )
  source = replace(source, 'children:filteredGroups.map(', 'children:agTitles.list(filteredGroups.map(')
  source = replace(
    source,
    'children:t(choices.length===0?`empty.models`:`search.empty`)',
    'children:t(sections.length===0?`empty.models`:`search.empty`)'
  )
  source = replace(
    source,
    'state.failures.map(failure=>',
    'agView.pending&&state.status!=="loading"&&(0,react_jsx_runtime.jsx)("div",{' +
      'className:ModelSelect_module_css_default.status,role:"status",children:t("status.loading")}),' +
      'agNotice&&(0,react_jsx_runtime.jsxs)("div",{' +
      'className:ModelSelect_module_css_default.warning,role:"status",children:[' +
      '(0,react_jsx_runtime.jsx)("span",{children:agNotice}),' +
      '(0,react_jsx_runtime.jsx)("button",{type:"button",className:ModelSelect_module_css_default.retry,' +
      'onClick:reload,children:t("retry")})]}),' +
      'agQuote&&' +
      quoteNote('agActive.provider,agActive.model') +
      ',scopedProviders(state.failures,agView.scope).map(failure=>'
  )
  source = replace(
    source,
    'label:group.provider.name,children:group.models.map',
    'label:agHeading(group.family,group.provider.name),children:group.models.map'
  )
  // Close MenuGroup, then the map callback and map itself, before wrapping
  // the resulting list. Closing both calls inside the callback breaks import.
  source = replace(source, 'model.id)})},group.id)})', 'model.id)})},group.key??group.id)}))')
  source = replace(
    source,
    'title:model.name,disabled:busy',
    'title:model.name===model.id?model.name:model.name+" · "+model.id,' +
      '"aria-description":[model.name!==model.id&&model.id,!showSearch&&index===activeModelIndex&&agQuote]' +
      '.filter(Boolean).join(" · ")||void 0,' +
      '"aria-disabled":agView.issue(group.agGroup,model.id)?true:void 0,disabled:busy'
  )
  source = replace(
    source,
    'const choose=selection=>{',
    'const agGuard=(selection,apply)=>{' +
      'const row=sections.find(g=>g.id===selection.provider&&g.models.some(m=>m.id===selection.model));' +
      'const deny=reason=>controls.reportFailure(agView.pending?t("status.loading"):reason);' +
      'if(!row||directory.getSnapshot()!==state)return deny(modelWarning());' +
      'agView.confirm(row.agGroup,selection.model,()=>directory.getSnapshot()===state?apply():deny(modelWarning()),deny)};' +
      'const choose=selection=>agGuard(selection,()=>{'
  )
  source = replace(
    source,
    'submit(selection)};const chooseEffort=effort=>{if(state.current===null)return;',
    'submit(selection)});const chooseEffort=effort=>{if(state.current===null)return;agGuard(state.current,()=>{'
  )
  source = replace(source, '})};const waiting=currentChoice', '})})};const waiting=currentChoice')
  source = replace(
    source,
    'disabled:busy,onClick:()=>{chooseEffort(',
    '"aria-disabled":agNotice||agView.pending?true:void 0,disabled:busy,onClick:()=>{chooseEffort('
  )
  // The native /model popup builds a separate list and re-resolves stale
  // choices. Its rowId remains the exact opaque provider/model pair.
  source = replace(source, 'options:async session=>{', 'options:async(session,signal)=>{')
  source = replace(
    source,
    'return optionsOf(await models.directoryFor(session.sessionId).load(),t)',
    'const directory=models.directoryFor(session.sessionId),view=await agRefresh();' +
      'signal?.throwIfAborted();const snapshot=await directory.load();signal?.throwIfAborted();' +
      'const api=globalThis.__AG_PRODUCT__,scope=view.error&&!view.profile?null:modelScope(view.profile,api?.employee);' +
      'const groups=agDisplay(snapshot.groups,view.profile,scope,snapshot.current);' +
      'const rows=optionsOf({...snapshot,groups,failures:scopedProviders(snapshot.failures,scope)},t);' +
      'return modelSnapshot(rows,groups,view,scope,directory,signal,api)'
  )
  source = replace(
    source,
    'of orderModelProviders(directory.groups)',
    'of agSections(orderModelProviders(directory.groups))'
  )
  source = replace(
    source,
    'group:{name:group.id,label:name}',
    'group:{name:group.key??group.id,label:agHeading(group.family,name),agGroup:group.agGroup},' +
      'agModelId:model.id,agProvider:group.id'
  )
  source = replace(
    source,
    'children:renderModelLabel(group.provider,model,`option`,selected)',
    'children:[model.starred?"★ ":null,renderModelLabel(group.provider,model,`option`,selected)]'
  )
  source = replace(
    source,
    'label:model.name,group:{name:group.key',
    'label:(model.starred?"★ ":"")+model.name,group:{name:group.key'
  )
  const resolve = 'const selection=selectionOf(directory.store.getSnapshot(),option.id);'
  source = replace(
    source,
    resolve,
    'const api=globalThis.__AG_PRODUCT__,fresh=api?.profile?await api.profile():undefined;' +
      'if(!option.agVerify||directory!==models.directoryFor(session.sessionId))throw new Error(modelWarning());' +
      resolve +
      'option.agVerify(directory,selection,fresh?.result);'
  )
  return replace(
    source,
    'of state.groups)for(const model of group.models){if(rowId(',
    'of agSections(state.groups))for(const model of group.models){if(rowId('
  )
}

// Detect offsets are UTF-16 and every chip occupies one position. Map the
// slash itself, independently of spelling, whitespace and menu ownership.
// A DSH range edit knows exactly which characters it replaced. For ordinary
// typing the settled caret disambiguates repeated text on either side.
function moveSlashes(marks, before, after, splice, reset) {
  const old = before.detectText
  const text = after.detectText
  if (!text.includes('/')) return new Map()
  const delta = text.length - old.length
  const fits = ({ start, end }) =>
    start >= 0 &&
    start <= end &&
    end <= old.length &&
    end + delta >= start &&
    text.startsWith(old.slice(0, start)) &&
    text.endsWith(old.slice(end))
  let range
  if (!reset && after.caret !== null) {
    for (const span of [splice, before.selection]) {
      if (span && after.caret === span.end + delta && fits(span)) {
        range = span
        break
      }
    }
  }
  let left = 0
  let right = old.length
  if (range) {
    left = range.start
    right = range.end
  } else {
    // Full writes have no trusted selection. Preserve both possible alignments
    // in repeated text. A slash in an ambiguous replacement can only refuse.
    const caret = reset ? null : after.caret
    while (left < (caret ?? text.length) && old[left] === text[left]) left++
    while (right > 0 && right + delta > (caret ?? 0) && old[right - 1] === text[right + delta - 1]) right--
  }
  const next = new Map()
  const refuse = pick => (pick?.recovered ? { recovered: true } : pick ? { token: pick.token } : null)
  let uncertain
  for (const [at, pick] of marks) {
    const retained = reset || (at < left && at >= right) ? refuse(pick) : pick
    if (at < left) next.set(at, retained)
    if (at >= right) next.set(at + delta, retained)
    // A whole write can duplicate the opening word and edit its arguments
    // together. The matching prefix alone cannot identify the original slash.
    if (!range && at < right && (at >= left || (reset && left < right && pick?.recovered)))
      uncertain = refuse(pick)
  }
  if (uncertain !== undefined) {
    // A whole write can change both sides of a slash, e.g. a leading
    // path followed by a held word becomes just that word with new args.
    // The path's common "/" is not evidence of a new leading choice.
    if (/\S/u.test(text[left] ?? '') || /\S/u.test(old[left] ?? '')) {
      while (left && /\S/u.test(text[left - 1])) left--
    }
    for (let i = left; i < right + delta; i++) if (text[i] === '/') next.set(i, uncertain)
  }
  return next
}

// DSH installs history before its projection listener. A historic update
// restores that exact entry (including an unmarked one), while selection
// changes can themselves become the next undo target. Never put a live
// controller, command check or skill receipt into a document or JSON.
function trackSlashEdits(shell, before, move) {
  const editor = shell.draftEditor
  const { agSplice: splice, agSeed: seed, agReleased: released } = editor
  editor.agSplice = undefined
  editor.agSeed = undefined
  editor.agReleased = undefined
  let prior = shell.agSlashes
  const pick = splice?.agBare
  if (!prior && !seed && !pick && released === undefined && !editor.agHistoric) return false
  // Whole-draft writes rebuild the tree without calling $releaseChip.
  // Map the old document as literal text for this comparison only, including
  // the shifted argument marks. A reset can preserve refusals, never claims.
  if (seed && before.command && seed.agRecovered !== true) {
    const word = before.command.token.trimEnd()
    const expanded = new Map([[0, { recovered: true }]])
    for (const [at, mark] of prior ?? []) expanded.set(at + word.length - 1, mark)
    prior = expanded
    before = { detectText: word + before.detectText.slice(1) }
  }
  const after = shell.projection
  const text = after.detectText
  const first = text.search(/\S/u)
  let marks
  if (editor.agHistoric) {
    marks = shell.agHistory?.get(editor.history.current?.editorState)
  } else if (seed?.agBare || seed?.agBareInline || seed?.agHeldInline || seed?.agRecovered || seed?.command) {
    // Each history step replaces the document. Don't carry marks between
    // adjacent prompts that happen to share a prefix or suffix.
    const recall = seed.agRecovered === true
    marks = prior && !recall ? move(prior, before, after, undefined, true) : new Map()
    const restore = (offsets, denial) => {
      if (!offsets) return
      const valid = at => Number.isSafeInteger(at) && text[at] === '/'
      if (Array.isArray(offsets) && offsets.length && offsets.every(valid)) {
        for (const at of offsets) marks.set(at, denial)
      } else {
        // An older or damaged marked draft cannot prove which slash survived.
        for (let i = 0; i < text.length; i++) if (text[i] === '/') marks.set(i, denial)
      }
    }
    if (seed.agBare) restore([first], { token: seed.agBare })
    restore(seed.agBareInline, {})
    if (seed.command) restore([0], { recovered: true, saved: seed.command.token })
    if (!recall) restore(seed.agRecovered, { recovered: true })
    if (recall || seed.agHeldInline === true) {
      for (const match of text.matchAll(/(?:^|\s)(\/[\p{L}\p{N}_-]+)(?=\s|$)/gu))
        marks.set(match.index + match[0].length - match[1].length, recall ? { recovered: true } : null)
    } else restore(seed.agHeldInline, null)
  } else {
    marks = prior
    if (marks && (before.detectText !== text || seed || pick))
      marks = move(marks, before, after, splice, seed)
    if (pick && splice.start === first && text[first] === '/' && text.startsWith(pick.token, first))
      (marks ??= new Map()).set(first, pick)
    // Only the uninterrupted leading pick keeps its live checks. Moving
    // into prose or changing the name cannot later revive them by spelling.
    for (const [at, selection] of marks ?? []) {
      if (!selection?.run) continue
      const { token } = selection
      if (at !== first || !text.startsWith(token, at) || /\S/u.test(text[at + token.length] ?? ''))
        marks.set(at, { token })
    }
  }
  // The replacement slash never existed in the old detect text. Record a
  // refusal at its new position before history or the first writer sees it.
  if (released !== undefined) {
    marks = new Map(marks)
    if (text[released] === '/') marks.set(released, { recovered: true })
    else {
      // Another transform in this update made the position ambiguous.
      for (let i = 0; i < text.length; i++) if (text[i] === '/') marks.set(i, { recovered: true })
    }
  }
  if (!marks?.size) marks = undefined
  if (marks && editor.history) (shell.agHistory ??= new WeakMap()).set(shell.editor.getEditorState(), marks)
  if (marks === prior && (!marks || before.detectText === text)) return false
  shell.agSlashes = marks
  shell.agBare = marks?.get(first) ?? undefined
  // A current command chip reopens as literal spelling, so its full width
  // counts when persisting any refusals in the arguments.
  const shift = after.command ? after.command.token.trimEnd().length - 1 : 0
  const held = []
  const bare = []
  const recovered = []
  shell.agSavedToken = undefined
  for (const [at, selection] of marks ?? []) {
    if (!selection) held.push(at + shift)
    // Keep DSH's rich storage shape for an unchanged command. An old plain
    // F9 receipt must never erase it, even on the very first writer bind.
    else if (at === 0 && selection.saved && text.match(/^\S+/u)?.[0] === selection.saved.trimEnd())
      shell.agSavedToken = selection.saved
    else if (selection.recovered) recovered.push(at + shift)
    else if (at !== first || !selection.token) bare.push(at + shift)
  }
  shell.agRecovered = recovered.length ? recovered : undefined
  shell.agBareInline = bare.length ? bare : undefined
  shell.agSlashEnd = marks?.has(first) ? first + text.slice(first).match(/^\S+/u)[0].length : 0
  shell.agHeldInline = held.length
    ? { positions: held, exposedEnd: marks.get(first) === null ? shell.agSlashEnd : 0 }
    : undefined
  return true
}

// Hide the automatic menu on a recovered word even in prose. Enter there
// should submit the prose, not pick a row. Keep other completions intact.
function slashCaret(shell, caret) {
  if (caret <= shell.agSlashEnd) return 0
  if (shell.agRecovered) {
    const text = shell.projection.detectText
    const at = text.lastIndexOf('/', caret - 1)
    if (shell.agSlashes.get(at)?.recovered && !/\s/u.test(text.slice(at, caret))) return 0
  }
  return caret
}

// A prompt has lost its skill spans. A stored chip has a spelling but no
// live command owner. Neither may fall through to a prompt or a menu action.
// For an exact goal query only, ask DSH for a current, non-acting claim.
// Its submit still checks the directory epoch and the built-in definition.
function adjudicateRecovered(shell, attempt, control) {
  const line = attempt.draftSnapshot.trim()
  const match = /^(\/(?:goal|目标))\s+status$/u.exec(line)
  if (match && !attempt.attachmentIds.length && !attempt.occurrences.length && !attempt.quotes.length) {
    const controller = shell.deps.inputTriggers?.()
    const runtime = shell.deps.actx?.get?.('commandUi')
    if (runtime && controller && !controller.disposed && controller.deps.actx === shell.deps.actx) {
      const session = controller.project()
      // Only the shipped host goal handler accepts this read. A same-name
      // replacement must not even receive a submit callback.
      const row = runtime.directory.resolve(session.sessionId, match[1].slice(1))
      if (row?.definitionId !== '@deepseek-ai/dsh-command-goal') return control(line)
      const claim = runtime.claimOf(session, match[1])
      if (claim?.name === 'goal') {
        shell.dispatchRun({ type: 'adjudicated', attempt, outcome: { claim } })
        return
      }
    }
  }
  // Reuse the exact stop and unavailable-status guidance.
  control(line)
  throw new Error(
    globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
      ? '无法确认开头的是命令还是技能。请删除斜杠和紧随其后的词，再用 / 重新选择命令、用 $ 重新选择技能或改写文字。'
      : 'The first word may be a command or a skill. Delete it, including the slash. Select the command again with / or the skill with $, or rewrite the text.'
  )
}

// Keep plain typing on DSH's original adjudicator. Like matchEnter for a
// bare command, settle as handled, not a claim (F9 distinguishes them).
// Consume only after success, while this exact edit still owns the draft.
async function adjudicateBare(shell, attempt, selection) {
  const message =
    globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
      ? '命令已更改或不可用。请先核对会话，再用 / 重新选择命令。'
      : 'Command changed or unavailable. Check the session before using / to select it again.'
  const fail = () => {
    throw new Error(message)
  }
  const { controller, source, token } = selection
  const rev = shell.rev
  const current = () =>
    !shell.dead(attempt) &&
    shell.core.inflight?.attempt === attempt &&
    shell.rev === rev &&
    shell.agBare === selection &&
    controller &&
    !controller.disposed &&
    controller.deps.actx === shell.deps.actx &&
    shell.deps.inputTriggers?.() === controller &&
    controller.deps.roster.all().includes(source) &&
    source.matchEnter === selection.match
  const refuse = text => {
    if (!shell.dead(attempt))
      shell.dispatchRun({ type: 'adjudication-failed', attempt, message: text ?? message })
  }
  try {
    if (!selection.run || !current() || attempt.draftSnapshot.trim() !== token) return refuse()
    if (attempt.attachmentIds.length) return refuse(shell.deps.commandAttachments.unsupportedNotice(token))
    const result = await selection.run(attempt.signal, current, fail)
    if (shell.dead(attempt)) return
    if (result.kind !== 'success') return refuse(result.text)
    if (current() && shell.consumeToken({ kind: 'bare-token', token })) shell.draftEditor.clearHistory()
    shell.dispatchRun({ type: 'adjudicated', attempt, outcome: 'handled' })
  } catch {
    refuse()
  }
}

function bareDraft(source, replace) {
  // A displaced command becomes ordinary text inside a DSH node transform.
  // Capture its exact detect offset while the chip still has a node key.
  // Lexical's $addUpdateTag (Al) scopes it to this commit, even if adjoining
  // text nodes merge. Deletion and fresh typing never pass through this hook.
  const release = 'function $releaseChip(chip){'
  source = replace(
    source,
    release,
    release + 'Al("ag-release:"+$composerLayout().byKey.get(chip.getKey()).detectStart);'
  )
  // Only prompt-history navigation uses the undoable full write. Seed
  // after keepUndoBaseline, which can commit an empty paragraph itself.
  source = replace(
    source,
    'if(undoable)this.keepUndoBaseline();',
    'if(undoable){this.keepUndoBaseline();this.agSeed={agRecovered:true}}'
  )
  // Capture only successful edits inside the transaction. Keyboard picks
  // nest inside an update, pointer picks commit immediately.
  for (const value of ['text', 'clean']) {
    const apply = 'applied=$replaceDetectSpanWithText(span,' + value + ')'
    const edit = value === 'text' ? 'span' : '{start:span.start,end:span.end}'
    source = replace(source, apply, apply + ';if(applied)this.agSplice=' + edit)
  }
  // Undo/redo can first commit a selection-only update tagged historic.
  // The history pointer already names the destination, but the document
  // still shows the source. Restore marks only with the actual node update.
  source = replace(
    source,
    'registerUpdateListener(()=>{this.deps.onUpdate()})',
    'registerUpdateListener(({tags,dirtyElements,dirtyLeaves})=>{' +
      'for(const tag of tags){const match=/^ag-release:([0-9]+)$/.exec(tag);' +
      'if(match)this.agReleased=Number(match[1])}' +
      'this.agHistoric=tags.has("historic")&&!!(dirtyElements.size||dirtyLeaves.size);this.deps.onUpdate()})'
  )
  const changed = 'projectionContentChanged(this.draftEditor.refreshProjection(),this.projection)'
  source = replace(
    source,
    'if(' + changed + ')',
    `const before=this.projection;const changed=${changed};` +
      `if((${trackSlashEdits})(this,before,${moveSlashes})||changed)`
  )

  // A dormant selection in prose is a refusal position only on disk.
  // Preserve the old leading-token format. Even re-importing identical
  // bytes into the original shell cannot restore a live selection.
  const schema = 'command:commandSchema.optional(),'
  source = replace(source, schema, schema + 'agBare:zod.z.string().optional(),')
  const read = 'text:parsed.data.text,'
  source = replace(
    source,
    read,
    read +
      '...parsed.data.agBare&&{agBare:parsed.data.agBare},' +
      '...value.agRecovered!==void 0&&{agRecovered:Array.isArray(value.agRecovered)?value.agRecovered:[]},' +
      '...Array.isArray(value.agBareInline)&&{agBareInline:value.agBareInline},'
  )
  const restore = 'if(draft.references.length===0&&(draft.quotes?.length??0)===0)'
  source = replace(
    source,
    restore,
    'const seed=draft.command||text?.agRecovered||text?.agBare||text?.agBareInline||text?.agHeldInline||' +
      '((this.agSlashes||this.projection.command)&&text!==this.projection.clipboardText);' +
      'if(seed)this.draftEditor.agSeed={agBare:typeof text.agBare==="string"?text.agBare:void 0,' +
      'command:draft.command,agRecovered:Array.isArray(text.agRecovered)?text.agRecovered:void 0,' +
      'agBareInline:Array.isArray(text.agBareInline)?text.agBareInline:void 0,agHeldInline:text.agHeldInline};' +
      'if(!seed&&draft.references.length===0&&(draft.quotes?.length??0)===0)'
  )
  const cache = 'this.draftSnapshotCache={revision:this.rev,value};'
  source = replace(
    source,
    cache,
    'if(this.agBare?.token)value.agBare=this.agBare.token;' +
      'if(this.agBareInline)value.agBareInline=this.agBareInline.slice();' +
      'if(this.agSavedToken)value.command={token:this.agSavedToken};' +
      'if(this.agRecovered)value.agRecovered=this.agRecovered.slice();' +
      cache
  )
  // A JSON round-trip must never start resolveClaim by spelling. A resident
  // shell keeps the real Lexical claim across writer rebindings as before.
  source = replace(
    source,
    'if(draft.command===void 0)return;this.pendingCommand={token:draft.command.token,rev:this.rev};this.restoreCommand()',
    ''
  )
  // Close a hot leading hit before Enter or Space can claim the text.
  // Keep completion elsewhere in the document, including $ and @.
  source = replace(
    source,
    'track(this.projection.detectText,caret,',
    'track(this.projection.detectText,(' + slashCaret + ')(this,caret),'
  )
  const space = 'space(){const inputTriggers=this.deps.inputTriggers?.();'
  source = replace(
    source,
    space,
    'space(){if(this.agSlashEnd&&this.projection.caret<=this.agSlashEnd)return false;' +
      'const inputTriggers=this.deps.inputTriggers?.();'
  )
  const adjudicate = 'adjudicate(attempt,draft){'
  return replace(
    source,
    adjudicate,
    adjudicate +
      'if(this.agBare&&!this.agBare.recovered)return (' +
      adjudicateBare +
      ')(this,attempt,this.agBare);'
  )
}

function skillReferences(source, replace) {
  // Only an actual pick gives the new Lexical node a receipt. Cloning
  // keeps its key and receipt. JSON import, draft restoration and plain
  // paste do not restore the receipt. Symbol keys stay out of storage.
  // A live insert reused to create a second node cannot transfer its pick.
  const key = '[Symbol.for("ag.skill.pick")]'
  const init = 'this.__source=insert.source;'
  source = replace(
    source,
    init,
    init +
      `const pick=insert${key};if(pick){if(pick.key===void 0){pick.key=this.getKey();Object.freeze(pick)}` +
      'if(pick.key===this.getKey())this.__agPick=pick}'
  )
  source = replace(source, 'source:node.__source,', `source:node.__source,${key}:node.__agPick,`)
  source = replace(
    source,
    'source:chip.getSource(),',
    `source:chip.getSource(),...chip.__agPick&&{${key}:chip.__agPick},`
  )
  const copy = 'function copyReference(reference){return{'
  source = replace(source, copy, copy + `...reference${key}&&{${key}:reference${key}},`)
  // Only the AG skill codec takes the full occurrence. File and session
  // codecs keep their native string arguments.
  source = replace(
    source,
    'serializeReference(reference.source,reference.ref)',
    'serializeReference(reference.source,reference.source==="skill"?reference:reference.ref)'
  )
  // A leading slash can spend an await in command adjudication before a
  // miss reaches the prompt path. Keep the original document revision.
  const adjudicate = 'adjudicate(attempt,draft){'
  source = replace(source, adjudicate, adjudicate + 'attempt.agRev=this.rev;')
  const serialize = 'const prompt=serializeDraftPrompt('
  source = replace(
    source,
    serialize,
    'const agCheck=(' + skillGuard + ')(this,attempt,inputTriggers);' + serialize
  )
  const send = 'const send=text=>{if(this.dead(attempt))return;'
  source = replace(source, send, send + 'try{agCheck?.()}catch(error){this.failSink(attempt,error);return}')
  // InputHub forwards this attempt's acceptance callback unchanged to
  // sendSession. Keep both checks on that same per-attempt object.
  const accept = '()=>{this.acceptSink(attempt)}'
  source = replace(source, accept, 'Object.assign(' + accept + ',{agCheck})')
  const content = 'content=[...await serializeAttachments(),...text===``?[]:[{type:`text`,text}]]'
  return replace(source, content, content + ';ownership.agCheck=accept?.agCheck;ownership.agCheck?.()')
}

// One native listener set for the document. A visited sidebar can still be
// mounted while inert. Resolve the card again on drop, even after a copy cursor.
function composerDropTargets(install) {
  const views = new Set()
  let uninstall, active
  const selector = '[data-composer-card]'
  const visible = card =>
    card.isConnected &&
    card.ownerDocument === document &&
    !card.closest('[inert], [hidden], [aria-hidden="true"]') &&
    card.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })
  const destination = event => {
    const path = event.composedPath()
    if (!path[0]?.isConnected) return
    const hit = path.filter(node => node.matches?.(selector))
    // A disabled or unregistered card still counts. Only a genuinely off-card
    // gesture with a single visible composer can use the whole-document target.
    if (hit.length && !visible(hit[0])) return
    const cards = hit.length ? hit : [...document.querySelectorAll(selector)].filter(visible)
    if (cards.length !== 1) return
    const owners = [...views].filter(view => view.marker.current?.closest(selector) === cards[0])
    if (owners.length === 1) return owners[0]
  }
  const highlight = view => {
    if (active === view) return
    active?.setDragActive(false)
    active = view || undefined
    active?.setDragActive(true)
  }
  return (marker, canAcceptDrop, onAddFiles, setDragActive, readFileDrag) => {
    const view = { marker, canAcceptDrop, onAddFiles, setDragActive, readFileDrag }
    views.add(view)
    uninstall ??= install(destination, { current: 0 }, highlight)
    return () => {
      if (active === view) highlight()
      views.delete(view)
      if (views.size) return
      uninstall()
      uninstall = undefined
    }
  }
}

function attachmentDrops(source, replace) {
  // Keep DSH's modal guard, drag depth, file-token rules, directory detection
  // and intake callbacks. The marker also locates a card with an empty rail.
  source = replace(
    source,
    'function installDocumentDropEvents(canAcceptDrop,onAddFiles,dragDepth,setDragActive,readFileDrag){',
    'const agRegisterDrop=(' +
      composerDropTargets +
      ')(installDocumentDropEvents);' +
      'function installDocumentDropEvents(destination,dragDepth,setDragActive){'
  )
  source = replace(
    source,
    'setDragActive(true)};const onDragOver=',
    'setDragActive(destination(event))};const onDragOver='
  )
  source = replace(
    source,
    'dataTransfer.dropEffect=canAcceptDrop?`copy`:`none`',
    'const target=destination(event);if(!dataTransfer.types.includes(FILE_DRAG_TOKEN_TYPE))setDragActive(target);' +
      'dataTransfer.dropEffect=target?.canAcceptDrop?`copy`:`none`'
  )
  source = replace(
    source,
    'reset();if(canAcceptDrop){const image=',
    'reset();const target=destination(event);if(target?.canAcceptDrop){const{onAddFiles,readFileDrag}=target;const image='
  )
  source = replace(source, 'const dragDepth=(0,react.useRef)(0)', 'const agMarker=(0,react.useRef)(null)')
  source = replace(
    source,
    '(0,react.useEffect)(()=>{return installDocumentDropEvents(canAcceptDrop,onAddFiles,dragDepth,setDragActive,readFileDrag)',
    '(0,react.useLayoutEffect)(()=>{return agRegisterDrop(agMarker,canAcceptDrop,onAddFiles,setDragActive,readFileDrag)'
  )
  return replace(
    source,
    'children:[dragActive&&',
    'children:[(0,react_jsx_runtime.jsx)("span",{hidden:true,ref:agMarker}),dragActive&&'
  )
}

// The stock lightbox supplies the image, context actions, close button,
// portal, Escape and opener focus. Only the image canvas gains a toolbar.
function AgLightboxImage({ node, dismiss }) {
  const h = react.createElement
  const port = react.useRef(null)
  const live = react.useRef(null)
  const [scale, update] = react.useState(1)
  const zh = document.documentElement.dataset.agLocale === 'zh'
  react.useLayoutEffect(() => {
    const box = port.current
    const image = box.querySelector('img')
    const ready = () => {
      if (!image.naturalWidth || !image.naturalHeight) return
      live.current?.dispose()
      live.current = bindImageViewport(box, image, image.naturalWidth, image.naturalHeight, update)
    }
    image.addEventListener('load', ready)
    if (image.complete) ready()
    return () => {
      image.removeEventListener('load', ready)
      live.current?.dispose()
      live.current = null
    }
  }, [])
  const button = (command, title, text) =>
    h(
      'button',
      {
        type: 'button',
        'aria-label': title,
        title,
        onClick: () => live.current?.step(command)
      },
      text
    )
  return h(
    'div',
    { className: 'ag-image-viewer' },
    h(
      'div',
      {
        className: 'ag-image-canvas',
        tabIndex: 0,
        ref: port,
        onMouseDown: event => {
          if (event.target === event.currentTarget) dismiss()
        }
      },
      node
    ),
    h(
      'div',
      { className: 'ag-visual-bar' },
      button('-', zh ? '缩小' : 'Zoom out', '−'),
      button(1, zh ? '原始尺寸' : 'Actual size', Math.round(scale * 100) + '%'),
      button('+', zh ? '放大' : 'Zoom in', '+'),
      button('fit', zh ? '适应窗口' : 'Fit window', zh ? '适应窗口' : 'Fit window')
    )
  )
}

function lightboxZoom(source, replace) {
  const start = 'function ImageLightbox({src,alt,labels,onClose,contextMenuProps})'
  source = replace(
    source,
    start,
    [imageFit, pinImagePoint, bindImageViewport, AgLightboxImage, start].join('\n')
  )
  const image =
    '(0,react_jsx_runtime.jsx)(`img`,{className:ImageLightbox_module_css_default.image,src,alt,...contextMenuProps})'
  source = replace(
    source,
    image,
    '(0,react_jsx_runtime.jsx)(AgLightboxImage,{node:' + image + ',dismiss:onClose},src)'
  )
  const tab = 'if(event.key===`Tab`){event.preventDefault();closeRef.current?.focus()}'
  return replace(
    source,
    tab,
    'if(event.key===`Tab`){event.preventDefault();const shell=closeRef.current?.closest(\'[role="dialog"]\');' +
      "const steps=[...shell?.querySelectorAll('.ag-image-canvas,button:not(:disabled)')??[]];" +
      'const index=steps.indexOf(document.activeElement);' +
      '(steps[(index+(event.shiftKey?-1:1)+steps.length)%steps.length]??closeRef.current)?.focus()}'
  )
}

// Image previews alone use ordinary wheel zoom. Keep ZoomViewport's native
// controls, keyboard menu and per-tab preferences, and keep the original
// LoadedImage file, drag, context menu, and pan binding intact.
function imagePreviewClient(source, replace) {
  const change = (before, after) => {
    source = replace(source, before, after)
  }
  const factory = 'factory:require=>{'
  change(factory, factory + imageFit + '\n' + pinImagePoint + '\n')
  change(
    'setWidth(event.currentTarget.naturalWidth);setState(`ready`)',
    'setImageHeight(event.currentTarget.naturalHeight);setWidth(event.currentTarget.naturalWidth);setState(`ready`)'
  )
  change(
    'const releasePan=(0,react.useRef)(void 0);',
    'const[imageHeight,setImageHeight]=(0,react.useState)();const releasePan=(0,react.useRef)(void 0);'
  )
  change(
    'intrinsicWidth:width,horizontalInset:24,labels,signal,scrollportRef',
    'intrinsicWidth:width,imageHeight,horizontalInset:24,labels,signal,scrollportRef'
  )
  // The width-only CSS rule still applies to PDF, sheets and other documents.
  change(
    'style:{"--document-zoom-width":`${width??0}px`}',
    'style:{width:"calc(var(--document-zoom-width) * var(--document-zoom))","--document-zoom-width":`${width??0}px`}'
  )
  change(
    'const fitZoom=fitWidthZoom(viewportWidth,props.intrinsicWidth,props.horizontalInset);',
    'const[viewportHeight,setViewportHeight]=(0,react.useState)(0);' +
      'const agImage=!!props.imageHeight;' +
      'const agFitLabel=document.documentElement.dataset.agLocale==="zh"?"适应窗口":"Fit window";' +
      'const fitZoom=agImage?imageFit(viewportWidth-24,viewportHeight-24,props.intrinsicWidth,props.imageHeight):' +
      'fitWidthZoom(viewportWidth,props.intrinsicWidth,props.horizontalInset);'
  )
  change(
    'setViewportWidth(node.clientWidth)',
    'setViewportWidth(node.clientWidth);if(props.imageHeight)setViewportHeight(node.clientHeight)'
  )
  change(
    'return()=>{observer.disconnect()}},[]);(0,react.useEffect)(()=>{if(pinchTimer.current',
    'return()=>{observer.disconnect()}},[props.imageHeight]);(0,react.useEffect)(()=>{if(pinchTimer.current'
  )
  change(
    'const previous=zoomRef.current;next=Math.min(',
    'const previous=zoomRef.current;const image=node.hasAttribute("data-ag-image-port")&&node.querySelector("[data-image-preview] [data-document-zoom-surface] img");' +
      'const restore=image&&pinImagePoint(node,image,clientX,clientY);next=Math.min('
  )
  const minimum = '_deepseek_ai_dsh_client_ui_primitives_client.DOCUMENT_ZOOM.minimum'
  change(
    'Math.max(' + minimum + ',next)',
    'Math.max(image?Math.min(' +
      minimum +
      ',imageFit(node.clientWidth-24,node.clientHeight-24,image.naturalWidth,image.naturalHeight)):' +
      minimum +
      ',next)'
  )
  change(
    'const anchor=pointerAnchor(bounds.left+x,bounds.top+y);',
    'const anchor=image?void 0:pointerAnchor(bounds.left+x,bounds.top+y);'
  )
  change(
    'if(anchor===void 0){node.scrollLeft=',
    'if(restore)restore();else if(anchor===void 0){node.scrollLeft='
  )
  change(
    'if(!event.ctrlKey||props.signal.aborted)return;event.preventDefault();showControls();',
    'const image=node.hasAttribute("data-ag-image-port");if((!image&&!event.ctrlKey)||props.signal.aborted)return;' +
      'event.preventDefault();if(image)event.stopPropagation();showControls();'
  )
  change(
    '"data-document-zoom-scrollport":true,children:props.children',
    '"data-document-zoom-scrollport":true,"data-ag-image-port":agImage?"":void 0,' +
      'style:agImage?{height:"calc(100% - 56px)",overscrollBehavior:"contain",overflowAnchor:"none",scrollbarWidth:"none"}:void 0,' +
      'children:props.children'
  )
  change(
    'fit:{label:props.labels.fitWidth,selected:modeRef.current',
    'fit:{label:agImage?agFitLabel:props.labels.fitWidth,selected:modeRef.current'
  )
  change(
    'visible:controlsVisible,onZoom:setZoom,onActiveChange:handleControlsActive})]})}',
    'visible:agImage||controlsVisible,onZoom:setZoom,onActiveChange:handleControlsActive}),' +
      'agImage&&(0,react_jsx_runtime.jsx)("button",{type:"button",className:"ag-image-fit",title:agFitLabel,' +
      '"aria-label":agFitLabel,onClick:fitWidth,children:agFitLabel})]})}'
  )
  return source
}

export function supportEntries(replace) {
  return [
    [
      'dsh-client-ui-model-selection',
      'c1a3808afce300a8829210d0e5fd0c29d56bee7febd2c5022bbbd36e9982668b',
      source => modelPicker(source, replace)
    ],
    [
      'dsh-client-ui-user-questions',
      '0b38448c748c57c56b6b63a4002352ce019c2b39f0a36a1334cd7c9da8b82754',
      source =>
        replace(
          source,
          'binding.ctx.get(`conversation`)?.input.requestDraftInitialization(binding,{prompt:text,whenDraftExists:`append`})',
          '(' + keepAnswers + ')(ctx,binding,text)'
        )
    ],
    [
      'dsh-client-ui-conversation',
      '6bc8a50d7032c42eca5ba2b16b73777a5cf3624fb1586ee1b98f0df95b623d53',
      source => {
        for (const [original, hint] of [
          [
            'Message or run a task, / commands, @ files or sessions',
            'Message  ·  / commands  ·  $ skills  ·  @ files & sessions'
          ],
          [
            'Describe what you want to build, / commands, @ files or sessions',
            'Start a task  ·  / commands  ·  $ skills  ·  @ files & sessions'
          ],
          ['发消息或创建任务, / 调用指令, @ 文件或对话', '发消息  ·  / 命令  ·  $ 技能  ·  @ 文件与会话'],
          [
            '描述你想要构建的内容, / 调用指令, @ 文件或对话',
            '开始任务  ·  / 命令  ·  $ 技能  ·  @ 文件与会话'
          ]
        ])
          source = replace(source, original, hint)
        source = skillReferences(source, replace)
        source = bareDraft(source, replace)
        source = transferDrafts(source, replace)
        source = modelSubmission(source, replace)
        // With no trigger service DSH skips the controller entirely. Give
        // exact controls the same refusal and draft retention as a miss.
        const absent = 'if(inputTriggers===void 0){'
        source = replace(
          source,
          absent,
          'if(this.agBare?.recovered||inputTriggers===void 0){' +
            'try{const control=' +
            goalControl +
            ';if(this.agBare?.recovered)return (' +
            adjudicateRecovered +
            ')(this,attempt,control);control(draft)}catch(error){' +
            'this.dispatchRun({type:"adjudication-failed",attempt,message:error.message});return}'
        )
        // A send that settles after its Session was left still stores the
        // settled draft (keepDraftWriter). Unmounting outside a send unbinds
        // at once, as upstream does.
        source = replace(
          source,
          'bindDraftPersistence(write){this.persistDraft=write;return()=>{if(this.persistDraft===write)this.persistDraft=void 0}}',
          'bindDraftPersistence(write){return(' + keepDraftWriter + ')(this,write)}'
        )
        // All other prompt and attachment errors follow upstream handling.
        const feedback = 'if(promptError===null)return;const{error}=promptError;'
        source = replace(
          source,
          feedback,
          feedback +
            'if(promptError.op===`send`&&error.code===`gateway/cancelled`)return (' +
            cancellationToast +
            ')(sessionId,error,showToast);'
        )
        // Bound only the unary prompt receipt, after uploads, to 15 seconds.
        // The native admission keeps its Inbox echo race and caller abort. A
        // resend after an unconfirmed receipt keeps its request ID, and the
        // realm's admission ledger is shared with the AG recovery dock and
        // restored from the page key. The composer is read through the public
        // session-scoped input face. No timer touches generation, tool calls
        // or pending interaction time.
        // Capture existing retry candidates before the first paint or file
        // encoding. A different view may reconcile the same session meanwhile.
        source = replace(
          source,
          'try{await nextPaint();content=',
          'try{ownership.prior=globalThis.__agAdmissions?.snapshot(session.sessionId).records;await nextPaint();content='
        )
        source = replace(
          source,
          'session.prompt(content,mode,signal,submission.requestId)',
          '(' +
            admitOnce +
            ')(session,content,mode,signal,submission,ownership,()=>this.input.for(this.ctx.get("sessions").scope(session.sessionId)),' +
            realmLedger() +
            ',15000,()=>(' +
            verifySubmission +
            ')(globalThis.__AG_PRODUCT__,this.ctx.get("modelDirectories")?.directoryFor(session.sessionId),signal))'
        )
        source = replace(
          source,
          'session.prompt([],mode,signal)',
          '(' + continueOnce + ')(session,mode,signal,' + realmLedger() + ')'
        )
        return indicatorMarkup(source, replace)
      }
    ],
    [
      'dsh-client-ui-input-trigger',
      'afb3114bd869aaae46f1f4e2e17b1d69218211ec683972968339b559f39ba42b',
      source => {
        source = skillPicker(source, replace)
        source = replace(
          source,
          'if(ch!==`/`)continue;',
          'if(ch!=="/"&&(ch!=="$"||!(' + dollarMenu + ')(draft,i,caret)))continue;'
        )
        const register = 'registerSource(src){'
        source = replace(
          source,
          register,
          'agSlashSources(){return this.live.sources.filter(s=>s.trigger==="/"&&s.agOwns)' +
            '.map(({name,agReady,agOwns})=>({name,agReady,agOwns}))}' +
            register
        )
        // A pending first result has no highlight. Enter must not fall
        // through to a send while the native picker is still searching.
        source = replace(
          source,
          'case`enter`:{if(state.highlight===null)return`pass`;',
          'case`enter`:{if(state.highlight===null)return"consumed";'
        )
        // A dismissed dollar menu leaves Space literal. Slash command
        // matching and the editor's own composition guard stay native.
        const space = 'onSpace(){const hit=this.hit;'
        source = replace(
          source,
          space,
          space +
            'if(hit?.trigger==="$"&&(!this.menu.getSnapshot().open||this.menu.getSnapshot().groups.some(g=>agRetiring.has(g.items))))return false;'
        )
        // Carry the exact source and controller across the scoped text edit.
        source = replace(
          source,
          'if(!this.execute(outcome,hit.span))',
          'if(!this.execute(outcome,hit.span,src))'
        )
        source = replace(source, 'execute(outcome,span){', 'execute(outcome,span,src){')
        const text = 'text:outcome.text,span,'
        source = replace(
          source,
          text,
          'text:outcome.text,span:outcome.agBare?' +
            '{...span,agBare:{...outcome.agBare,controller:this,source:src,match:src.matchEnter}}:span,'
        )
        // A stale draft revision may refuse the edit. Only a positive
        // insertion receipt confirms a choice for the new catalog.
        const insert = 'actx.bail(actx,`slash/input-insert-reference`,{reference:outcome.insert,span})===true'
        source = replace(
          source,
          'return ' + insert,
          'let receipt;if(outcome.agInserted){receipt={};outcome.insert[Symbol.for("ag.skill.pick")]=receipt}' +
            `const inserted=${insert};if(inserted)outcome.agInserted?.(this,receipt);return inserted`
        )
        // Only the skill codec needs this binding's current catalog.
        source = replace(
          source,
          'serializeReference(source,ref,signal){',
          'agCurrentSkill(ref,receipt){return this.deps.roster.all().find(s=>s.name==="skill")?.agCurrent?.(this,ref,receipt)}' +
            'serializeReference(source,ref,signal){'
        )
        const serialize = 'return owner.codec.serialize(ref,signal)'
        source = replace(
          source,
          serialize,
          'if(owner.agCatalog)return owner.codec.serialize(ref,signal,this);' + serialize
        )
        // Neither a prior account's rows nor its in-flight lookups may
        // survive reconnection. Do not launch a new search on a reset.
        const init = 'super(ctx,`inputTriggers`);'
        source = replace(
          source,
          init,
          init + 'ctx.on("connection/reset",()=>{for(const c of this.live.controllers.values)c.agDismiss()});'
        )
        source = replace(
          source,
          'binding.ctx.effect(()=>()=>{controller.dispose();live.controllers.delete(binding)},',
          'binding.ctx.effect(()=>(' + watchDirectory + ')(binding,controller,live),'
        )
        // Never downgrade an unavailable status query to a new model turn.
        const miss = 'if(outcome!==void 0)return outcome}}async resolveClaim('
        return replace(
          source,
          miss,
          'if(outcome!==void 0)return outcome}(' + goalControl + ')(line)}async resolveClaim('
        )
      }
    ],
    [
      'dsh-client-ui-skill',
      '786c059c8dfbb46537a20f16baf7bb08325a32bf5a5712382acddf81bae3047f',
      source => {
        // The session catalog carries whenToUse from the winning provider.
        // Let DSH rank name hits first. Never append a second row or transfer
        // built-in keywords to a same-named skill from the project.
        source = replace(
          source,
          'new TextSearchIndex(skills,skill=>({fuzzy:[skill.name]}))',
          'new TextSearchIndex(skills,skill=>({fuzzy:[skill.name],' +
            'substring:query.length>=2&&!skill.path&&!skill.modelInvocable&&' +
            '(skill.name==="brief"||skill.name==="check-work")?[skill.whenToUse]:[]}))'
        )
        source = replace(
          source,
          'const entry={promise,abort};',
          'const entry={promise,abort,binding:sessions.binding(sessionId)};'
        )
        const mark = 'const unregister=inputTriggers.registerSource(source);'
        return replace(
          source,
          mark + 'return()=>{unregister();',
          'source.agInvalidate=invalidate;source.agCatalog=({sessionId})=>{const entry=fetches.get(sessionId);' +
            'if(entry?.binding&&entry.binding===sessions.binding(sessionId)&&sessions.subagentAddress(sessionId)===void 0)return entry};' +
            mark +
            'const agOff=(' +
            linkSkillMenu +
            ')(inputTriggers,source,clearAll);return()=>{agOff();unregister();'
        )
      }
    ],
    [
      'dsh-client-ui-connectors',
      '40e361b8dce3977bdb053259f6be1e8965f5e1f7816660853c64bab38050be6b',
      source => source
    ],
    [
      'dsh-client-ui-plugin-manager',
      '9d75c17b7d3f36420020fa755d2a3d8d0d114db11eefaba7ac974dca90bfe56d',
      source =>
        replace(
          source,
          'ctx.reflect.provide(`pluginNavigation`,{openList,',
          'ctx.reflect.provide(`pluginNavigation`,{openList,' +
            'openWebSearch:()=>{if(!ctx.slots.entries("plugins.item").some(item=>item.options.id==="web-search"))return false;' +
            'openList();instance.actions.setView({kind:"item",id:"web-search"});return true},' +
            'openConnectors:page=>{openList();instance.actions.setTab(`connectors`);if(page)instance.actions.setView({kind:`tabPage`,tab:`connectors`,page})},'
        )
    ],
    [
      'dsh-client-ui-plugin-recommendations',
      'e4dbe67febbe798a8d97ed502746a01dbd04676223b3db4c11562de4c1df2807',
      source => source
    ],
    [
      'dsh-session-auto-resume',
      'f02ceae812cbddff29fc1d4e1a276ed4d38b5650d98cbfb21a859bef71287857',
      source => recoveryState(source, replace)
    ],
    [
      'dsh-client-ui-workspace',
      '72586b2d0f3f15abe8565846eea854ba69efc78662b6bbc2f05e1b385b3340ce',
      source => {
        source = workspaceTransfers(source, replace)
        // Keep DSH's own priority, pinned/archived slots, hover card and full
        // list of spoken states. Only replace the primary row glyph. In
        // particular a waiting request is still the native warning marker.
        const native =
          '(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.StateDot,{state:statuses[0].state})'
        source = replace(
          source,
          native,
          '["ongoing","done","error"].includes(statuses[0].state)?(0,react_jsx_runtime.jsx)("span",{className:"ag-live-dot ag-session-state","data-state":statuses[0].state,"aria-hidden":"true",title:statuses[0].label}):' +
            native
        )
        source = replace(source, '"status.unread":`Unread`', '"status.unread":`Completed, unread`')
        return replace(source, '"status.unread":`未读`', '"status.unread":`已完成，未读`')
      }
    ],
    [
      'dsh-client-ui-primitives',
      '61ee51dd5af12681961a3c2f7ad7d98596b721c663afb6682c0c3cb281213d2b',
      source => {
        source = lightboxZoom(source, replace)
        // Keep DSH's menuitem role: Tab and focus restoration depend on it.
        // Announce the same current choice as its trailing check.
        source = replace(
          source,
          '"aria-current":current===true?`page`:void 0',
          '"aria-current":current===true?`page`:selected&&icon?.props?.["data-ag-approval"]?true:void 0'
        )
        // Keep the native label for unavailable media. Retries are manual
        // and strictly local. No alternate path, remote fetch or privilege.
        const mark =
          'if(failed)return(0,react_jsx_runtime.jsxs)(`span`,{className:MarkdownText_module_css_default.imageAlt,children:['
        return replace(
          source,
          mark,
          mark +
            'preview&&src.startsWith(location.origin+"/api/file?")?(0,react_jsx_runtime.jsx)("button",{type:"button",className:"ag-image-retry",onClick:()=>setFailed(false),children:document.documentElement.dataset.agLocale==="zh"?"重试":"Retry"}):null,'
        )
      }
    ],
    [
      'dsh-client-ui-attachment',
      'f072696c683aada819d2864a0be2b3dd7c24cbeb2ae1566e0650271c522f81e4',
      source => attachmentDrops(source, replace)
    ],
    [
      'dsh-client-ui-sidebar-documentpreview',
      '9ff4c98aa0aa44308374e8ea2e8b300122871f105dd07c19b050b1d853673868',
      source => imagePreviewClient(source, replace)
    ]
  ]
}
