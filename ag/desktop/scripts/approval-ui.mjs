import { preset } from '../runtime/presets.mjs'
import { approvalIcon, approvalMiter, approvalModes, approvalOrder, approvalWeight } from '../src/approval.ts'

// DSH loads each pinned client in its own factory. Render the same actual
// SVG in the composer, settings and /permission, including custom Ask.
// No label matching, global React identity, commands or permission writes.
function icons(source, replace) {
  const art = Object.fromEntries(
    approvalOrder.map(key => {
      const { vi, path, solid } = approvalModes[key]
      return [preset[key], { key, vi, path, solid }]
    })
  )
  const attributes = {
    ...approvalIcon,
    strokeWidth: approvalWeight,
    strokeMiterlimit: approvalMiter,
    strokeLinecap: 'square',
    strokeLinejoin: 'miter'
  }
  const head = 'factory:require=>{'
  return replace(
    source,
    head,
    head +
      `
    const agModes = new Map(Object.entries(${JSON.stringify(art)}));
    function agModeGlyph(id) {
      const entry = agModes.get(id);
      if (!entry) return;
      const outline=react_jsx_runtime.jsx("path",{d:entry.path});
      const svg=entry.solid?react_jsx_runtime.jsxs:react_jsx_runtime.jsx;
      return svg("svg", {
        ...${JSON.stringify(attributes)}, "data-ag-approval":entry.key, "data-ag-vi":entry.vi,
        children:entry.solid?[outline,react_jsx_runtime.jsx("path",{d:entry.solid,fill:"currentColor",stroke:"none"})]:outline
      });
    }
  `
  )
}
export function approvalUI(source, replace) {
  source = icons(source, replace)
  for (const [match, next] of [
    // Only the native /permission decoration uses the session command port.
    // Reuse its invalidation clock (a normal options load is not a reset).
    [
      'ui:{kind:`popupSelect`,options:async session=>',
      'ui:{kind:`popupSelect`,agPermissionEpoch:()=>catalog.invalidations.getSnapshot().count,options:async session=>'
    ],
    [
      'return permissionGlyphs.get(value)?.[surface]',
      'return agModeGlyph(value)??permissionGlyphs.get(value)?.[surface]'
    ],
    [
      'open,items,selectedId:currentValue,onSelect:choose',
      'open,items,listClassName:"ag-approval-menu",selectedId:currentValue,onSelect:choose'
    ],
    [
      'className:PermissionSelect_module_css_default.trigger,',
      'className:PermissionSelect_module_css_default.trigger,"data-ag-permission-trigger":"composer","aria-haspopup":"menu","aria-expanded":open,'
    ],
    [
      'items:state.options.map(option=>({id:option.id,label:optionLabel(option)}))',
      'listClassName:"ag-approval-menu",items:state.options.map(option=>({id:option.id,label:optionLabel(option),icon:agModeGlyph(option.id)}))'
    ],
    [
      'children:[label,(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconChevronDownOutlineRegular,{className:PermissionRow_module_css_default.chevron',
      '"data-ag-permission-trigger":"settings",children:[agModeGlyph(state.currentValue),label,(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconChevronDownOutlineRegular,{className:PermissionRow_module_css_default.chevron'
    ],
    [
      'option.description!==void 0?{detail:option.description}:{}',
      'option.description!==void 0?{detail:optionDescription(option,t)}:{}'
    ]
  ])
    source = replace(source, match, next)
  return source
}

// Ships inside the DSH command client. Its permission decoration dispatches
// through the live Session, bypassing the command client's execute guard.
// Keep the opening's owner across async options, confirmation and retries.
function openPermission(runtime, popup, ui, context, segment, builtinCommandName) {
  const id = context.sessionId
  const binding = runtime.sessions().binding(id)
  const desc = runtime.directory.resolve(id, 'permission')
  if (!binding || !desc || builtinCommandName(desc) !== 'permission') return
  const { session, ctx } = binding
  const face = session.projections.faceOf('permissions')
  const value = face.getSnapshot()?.currentValue
  const decoration = runtime.live.decorations.get('permission')
  const epoch = runtime.directory.entry(id).epoch
  const catalog = ui.agPermissionEpoch()
  function valid() {
    if (context.sessionId !== id || runtime.sessions().binding(id) !== binding) return false
    const state = session.getSnapshot()
    return (
      binding.session === session &&
      session.sessionId === id &&
      runtime.scopeFor(id) === ctx &&
      runtime.sessions().subagentAddress(id) === undefined &&
      state.openState === 'open' &&
      !state.removed &&
      runtime.directory.entry(id).epoch === epoch &&
      runtime.directory.resolve(id, 'permission') === desc &&
      builtinCommandName(desc) === 'permission' &&
      !runtime.live.contributions.get('permission')?.available(context) &&
      runtime.live.decorations.get('permission') === decoration &&
      decoration?.ui === ui &&
      decoration.available(context) &&
      ui.agPermissionEpoch() === catalog &&
      session.projections.faceOf('permissions') === face &&
      !!value &&
      face.getSnapshot()?.currentValue === value
    )
  }
  if (!valid()) return
  const spec = {
    ...ui,
    agCurrent() {
      if (popup.binding?.spec !== spec) return false
      if (valid()) return true
      popup.dismiss({ focusComposer: true })
      return false
    },
    onSelect(option) {
      // Publishing "submitting" can synchronously retire this opening.
      if (spec.agCurrent()) return ui.onSelect(option, context)
    }
  }
  popup.open('permission', spec, context, segment)
  if (!spec.agCurrent()) return
  // The switch itself can update the projection before its reply. Leave
  // settlement and token consumption to DSH once the request has gone out.
  const check = () => {
    if (!popup.state.getSnapshot().submitting) spec.agCurrent()
  }
  const off = face.subscribe(check)
  const stop = session.subscribe?.(check)
  const unsubscribe = popup.state.subscribe(() => {
    if (popup.binding?.spec === spec) return check()
    off()
    stop?.()
    unsubscribe()
  })
}

export function permissionCommand(source, replace) {
  const open = 'this.popupFor(actx).open(name,ui,session,segment)'
  source = replace(
    source,
    open,
    'if(name==="permission"&&ui.agPermissionEpoch)return (' +
      openPermission +
      ')(this,this.popupFor(actx),ui,session,segment,builtinCommandName);' +
      open
  )
  // Recheck after the directory has advanced. A preset switch affects
  // only its own session. Other popups (notably /model) have no such guard.
  for (const change of [
    'this.directory.invalidateAll()',
    'this.directory.resetSession(sessionId)',
    'decorations.delete(decoration.name)',
    'contributions.set(contribution.name,contribution)'
  ])
    source = replace(
      source,
      change,
      change + ';for(const p of this.live.popups.values)p.binding?.spec.agCurrent?.()'
    )
  // Keep DSH's single-flight checks first. A second click during a valid
  // switch must not discard the token when the new projection arrives.
  for (const action of [
    'const option=filterOptions(s.options,s.search)[index];',
    'this.state.set({...s,acknowledged})',
    'await this.settle(binding,s.confirming)'
  ])
    source = replace(source, action, 'if(this.binding?.spec.agCurrent?.()===false)return;' + action)
  // A queued callback from a retired card must not select, acknowledge or
  // confirm against a newly opened card on the same resident controller.
  const view = 'function PopupSelectView({popup,t}){'
  source = replace(source, view, view + 'const agPicker=popup.binding?.spec.agCurrent;')
  for (const [call, count] of [
    ['popup.select(state.active)', 2],
    ['popup.select(index)', 1],
    ['popup.acknowledge(value)', 1],
    ['popup.cancelConfirmation()', 1],
    ['popup.confirm()', 1]
  ])
    source = replace(source, call, 'agPicker===popup.binding?.spec.agCurrent&&' + call, count)
  source = replace(source, '[popup,rows.length,', '[popup,agPicker,rows.length,')
  source = replace(source, '},[popup])', '},[popup,agPicker])', 3)
  const label = 'className:PopupSelectView_module_css_default.label,children:['
  return replace(
    icons(source, replace),
    label,
    label + 'state.command==="permission"?agModeGlyph(option.id):null,'
  )
}
