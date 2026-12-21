// AG-only overlays on the two pinned dsh-session-auto-resume modules.
// Functions interpolated into the modules must not capture build-time state.
// The RPC, watch schema, marker format and continuation path stay upstream.
const cancelling = 'AG_DISMISS_PENDING'
const unsaved = 'AG_DISMISS_UNSAVED'

// Reserve the decision synchronously, before another caller can approve it.
// Keep cancellations out of the run report, which only records actual resume
// outcomes. A new human turn removes the reservation and owns its own marker.
function agDismiss(host, ids, pending, failed) {
  const writes = []
  for (const sessionId of ids) {
    const item = host.items.get(sessionId)
    if (item?.status !== 'awaiting-decision' || item.errorCode === pending) continue
    const reserved = { ...item, errorCode: pending }
    host.items.set(sessionId, reserved)
    const stored = host.store(async domain => {
      if (host.items.get(sessionId) !== reserved) return
      const table = domain.table('running')
      if (table.get(sessionId) !== undefined) await table.delete(sessionId)
      if (table.get(sessionId) !== undefined) throw Error('Cancellation was not saved')
    })
    writes.push(
      stored.then(saved => {
        if (host.items.get(sessionId) !== reserved || host.stopping) return
        if (saved) host.items.delete(sessionId)
        else host.items.set(sessionId, { ...item, errorCode: failed })
      })
    )
  }
  // One final view, even for bulk dismissal. The original decide() publishes
  // the pending view synchronously and still handles settled reports itself.
  if (writes.length)
    Promise.all(writes).then(() => {
      if (!host.stopping) host.publish()
    })
}

export function recoveryHost(source, replace) {
  source = replace(
    source,
    'if (item?.status !== "awaiting-decision") continue;',
    'if (item?.status !== "awaiting-decision" || item.errorCode !== undefined) continue;'
  )
  // Reserve before the approval loop so even a contradictory request
  // naming the same session in both lists cannot start a turn.
  const loop = 'for (const sessionId of decision.resume) {'
  source = replace(
    source,
    loop,
    '(' + agDismiss + ')(this, decision.dismiss, "' + cancelling + '", "' + unsaved + '");\n\t\t\t' + loop
  )
  return replace(source, 'if (status === "awaiting-decision") this.forget(sessionId);\n\t\t\t\telse if', 'if')
}

// Short display references only. Bind them to the ID, never title, discovery
// position, prompt or path. Cache within this watch across reconnects and
// reports. Break prefix collisions in a deterministic order, without ever
// falling back to the raw ID if Web Crypto is unavailable.
function agReferences() {
  const names = new Map()
  const used = new Set()
  return async view => {
    const items = [...view.items, ...view.earlierRuns.flatMap(run => run.items)]
    const missing = new Set(items.map(item => item.sessionId).filter(id => !names.has(id)))
    for (const id of [...missing].sort()) {
      let base
      try {
        const value = new TextEncoder().encode('AG recovery ' + JSON.stringify(id))
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', value))
        base = Array.from(digest.slice(0, 3), byte => byte.toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase()
      } catch {
        base = 'S' + String(names.size + 1).padStart(3, '0')
      }
      let name = base
      for (let n = 2; used.has(name); n++) name = base + '-' + n
      names.set(id, name)
      used.add(name)
    }
    const named = item => ({ ...item, agRef: names.get(item.sessionId) })
    return {
      ...view,
      items: view.items.map(named),
      earlierRuns: view.earlierRuns.map(run => ({ ...run, items: run.items.map(named) }))
    }
  }
}

const copy = {
  en: {
    open: 'Open',
    saving: 'Saving cancellation…',
    failed:
      'Cancellation wasn’t saved for these sessions. They won’t continue, but AG may ask again at startup.',
    retry: 'Retry cancellation',
    unconfirmed: 'Decision not confirmed. Check session history before trying again.',
    cancelUnconfirmed: 'Cancellation not confirmed. Try cancelling again.'
  },
  zh: {
    open: '打开',
    saving: '正在保存取消操作…',
    failed: '以下会话的取消操作未保存。它们不会继续，下次启动时可能会再次询问。',
    retry: '重试取消',
    unconfirmed: '未能确认操作结果。请先核对会话记录，再决定是否重试。',
    cancelUnconfirmed: '未能确认取消结果。请重试取消。'
  }
}

// Reuse the native session navigation. The button is outside the checkbox
// label and cannot submit a decision or change the selection.
function agOpen(jsx, item, name, openSession, t, text) {
  return jsx('button', {
    type: 'button',
    className: 'ag-recovery-open',
    title: name,
    'aria-label': t('session.open', { title: name }),
    onClick: () => openSession(item.sessionId),
    children: text
  })
}

function agCancellation({ items, saving, text, pending, send, openSession, t }, { jsx, jsxs }, css, Button) {
  if (!items.length && !saving) return null
  return jsxs('div', {
    className: css.section,
    children: [
      saving && jsx('p', { role: 'status', className: css.hint, children: text.saving }),
      items.length > 0 && jsx('p', { role: 'alert', className: css.hint, children: text.failed }),
      items.length > 0 &&
        jsx('ul', {
          className: css.list,
          children: items.map(item => {
            const name = label(item, t)
            return jsx(
              'li',
              {
                className: css.row,
                children: agOpen(jsx, item, name, openSession, t, name)
              },
              item.sessionId
            )
          })
        }),
      items.length > 0 &&
        jsx('div', {
          className: css.actions,
          children: jsx(Button, {
            size: 'sm',
            disabled: pending || saving,
            onClick: () => send({ resume: [], dismiss: items.map(item => item.sessionId) }),
            children: text.retry
          })
        })
    ]
  })
}

// A repeated click can arrive before React commits disabled. A watch frame
// can also arrive before the RPC returns. Hold both sides of the decision.
function agUseDecision(react, view, decide, focusAfter) {
  const busy = react.useRef(false)
  const [flight, setFlight] = react.useState(false)
  const [submitted, setSubmitted] = react.useState(null)
  const [error, setError] = react.useState(null)
  // A progress update or reorder alone doesn't acknowledge the choice.
  const pending =
    flight ||
    (submitted !== null &&
      (submitted.view === view ||
        view?.items.some(
          item => item.status === 'awaiting-decision' && !item.errorCode && submitted.ids.has(item.sessionId)
        )))
  react.useEffect(() => {
    if (submitted && view && !pending) setSubmitted(null)
  }, [submitted, view, pending])
  const send = react.useCallback(
    async decision => {
      if (pending || busy.current) return
      busy.current = true
      setFlight(true)
      setError(null)
      setSubmitted({ view, ids: new Set([...decision.resume, ...decision.dismiss]) })
      focusAfter.current = view
      try {
        if (await decide(decision)) return
      } catch {
        // Transport failure is not proof of rejection. Never resend on its own.
      } finally {
        busy.current = false
        setFlight(false)
      }
      focusAfter.current = null
      setSubmitted(null)
      const cancelling =
        !decision.resume.length &&
        view.items.some(
          item => item.status === 'awaiting-decision' && decision.dismiss.includes(item.sessionId)
        )
      setError(cancelling ? 'cancelUnconfirmed' : 'unconfirmed')
    },
    [pending, view, decide, focusAfter]
  )
  return { pending, send, error }
}

// The panel can contain both a storage warning and the original progress
// report. Keep every action reachable at short heights and large text sizes.
const css = [
  '.siGWGW_panel{overflow-y:auto;overscroll-behavior:contain}',
  '.siGWGW_panel>.siGWGW_section{flex:none}',
  '.siGWGW_row>.siGWGW_check{flex:1}',
  '.siGWGW_row>.ag-recovery-open{font:inherit;text-align:left;color:var(--dsw-alias-brand-primary);background:none;border:0;padding:0 2px;cursor:pointer;min-height:24px;min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}',
  '.ag-recovery-open:is(:hover,:focus-visible){text-decoration:underline}',
  '.ag-recovery-open:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}'
].join('')

export function recoveryClient(source, replace) {
  const change = (from, to) => {
    source = replace(source, from, to)
  }
  const jsx = 'react_jsx_runtime.jsx'
  const style = 'RecoveryCard_module_css_default'
  const ui = '_deepseek_ai_dsh_client_ui_primitives_client'
  change('function follow(ctx){', agReferences + '\nfunction follow(ctx){const identify=agReferences();')
  change('view.set(frame.value);', 'view.set(await identify(frame.value));')
  change(
    'const label=(item,t)=>item.title??t(`session.untitled`);',
    'const label=(item,t)=>"#"+item.agRef+" "+(item.title?.trim()||t(`session.untitled`));' +
      [agOpen, agCancellation, agUseDecision].join('\n')
  )
  // Don't put session or run IDs into DOM attributes, even for errors.
  change(
    'function Rows({items,prefix,t,openSession}){',
    'function Rows({items,t,openSession}){const scope=react.useId();'
  )
  change(
    'const reasonId=`session-auto-resume-${prefix}-${item.sessionId}`;',
    'const reasonId=scope+"-"+item.agRef;'
  )
  change(
    'function AwaitingRow({item,checked,onToggle,t}){',
    'function AwaitingRow({item,checked,onToggle,t,pending,openSession,text}){'
  )
  change(
    'return(0,react_jsx_runtime.jsx)(`li`,{className:' +
      style +
      '.row,children:(0,react_jsx_runtime.jsx)(' +
      ui +
      '.Checkbox,{className:' +
      style +
      '.check,label:label(item,t),title:label(item,t),checked,onChange:change})',
    'return(0,react_jsx_runtime.jsxs)(`li`,{className:' +
      style +
      '.row,children:[' +
      jsx +
      '(' +
      ui +
      '.Checkbox,{className:' +
      style +
      '.check,label:label(item,t),title:label(item,t),checked,disabled:pending,onChange:change}),' +
      'agOpen(' +
      jsx +
      ',item,label(item,t),openSession,t,text.open)]'
  )
  // Keep the native selection even if the stream momentarily goes null.
  change(
    'pending,send,t}){const[excluded,setExcluded]=(0,react.useState)(()=>new Set);',
    'pending,send,t,openSession,text,selection}){const[excluded,setExcluded]=selection;'
  )
  change('label:t(`ask.selectAll`),', 'label:t(`ask.selectAll`),disabled:pending,')
  change('onToggle:toggle,t},item.sessionId)', 'onToggle:toggle,t,pending,openSession,text},item.sessionId)')
  change(
    'const[sentFrom,setSentFrom]=(0,react.useState)(null);',
    'const selection=react.useState(()=>new Set);'
  )
  change(
    'const send=(0,react.useCallback)(decision=>{setSentFrom(view);focusAfter.current=view;decide(decision).then(accepted=>{if(accepted)return;focusAfter.current=null;setSentFrom(null)})},[view,decide]);',
    'const{send,pending,error}=agUseDecision(react,view,decide,focusAfter);'
  )
  change(
    'const pending=sentFrom===view;const awaiting=view.items.filter(item=>item.status===`awaiting-decision`);',
    'const text=' +
      JSON.stringify(copy) +
      '[language==="zh"?"zh":"en"];' +
      'const undecided=view.items.filter(item=>item.status===`awaiting-decision`);' +
      'const awaiting=undecided.filter(item=>!item.errorCode);' +
      'const saving=undecided.some(item=>item.errorCode==="' +
      cancelling +
      '");' +
      'const unsaved=undecided.filter(item=>item.errorCode==="' +
      unsaved +
      '");'
  )
  change(
    'children:announced}),awaiting.length>0&&',
    'children:announced}),error&&' +
      jsx +
      '("p",{role:"alert",className:' +
      style +
      '.hint,children:text[error]}),' +
      'agCancellation({items:unsaved,saving,text,pending,send,openSession,t},react_jsx_runtime,' +
      style +
      ',' +
      ui +
      '.Button),awaiting.length>0&&'
  )
  change(
    'selectionLimit:view.selectionLimit,pending,send,t})',
    'selectionLimit:view.selectionLimit,pending,send,t,openSession,text,selection})'
  )
  const end = '.siGWGW_panel{width:auto;left:12px;right:12px}}'
  change(end, end + css)
  return source
}
