import { strikePath } from '../src/turn-activity.ts'

// A partial belongs to one visible, streaming assistant step. A later step
// after a tool and an explicitly resumed answer can both continue the reply.
// Never infer either from elapsed time, the queue or a previous turn's text.
export function answeringAgain(snapshot) {
  const partial = snapshot.legacy.partial
  if (!partial || snapshot.legacy.runningCalls.length || snapshot.timeline.turnOrder.at(-1) !== partial.turn)
    return false
  const turn = snapshot.timeline.turns.get(partial.turn)
  const step = turn?.steps.at(-1)
  if (turn?.status !== 'open' || step?.status !== 'open' || step.step !== partial.step) return false
  const block = partial.blocks.at(-1)
  if (block?.kind !== 'text' || !block.text.trim()) return false
  if (turn.steps.length > 1) return turn.steps.at(-2).status === 'closed'
  return snapshot.nodes
    .turnDataSource(partial.turn, 'turn-trigger')
    .getSnapshot()
    .some(row => row.source?.kind === 'retry' && row.content?.length === 0)
}

// Keep the stock clock, process disclosure, status region and separate
// max-token notice. A closed turn is not necessarily a successful one.
export function turnFeedback(source, replace) {
  const label =
    'const label=stopped?t(`message.stopped`):reason===`error`?t(`message.turnProcess.failed`):' +
    'duration===void 0?t(`message.turnProcess.worked`):t(`message.turnProcess.took`);'
  const announcement =
    'const announcement=stopped?t(`message.stopped`):reason===`error`?' +
    't(`message.turnProcess.failed`):t(`message.turnProcess.worked`);'
  source = replace(
    source,
    label + announcement,
    'const announcement=stopped?t("message.stopped"):reason==="error"?t("message.turnProcess.failed"):' +
      'reason==="max-tokens"?t("agOutputCut"):reason==="completed"?t("message.turnProcess.worked"):t("agTurnEnded");' +
      'const label=duration===void 0?announcement:reason==="completed"?t("message.turnProcess.took"):' +
      'announcement+t("message.turnProcess.separator");'
  )
  const flow = 'const ChatFlow=(0,react.memo)(function ChatFlow('
  source = replace(source, flow, 'const agAnsweringAgain=(' + answeringAgain + ');' + flow)
  const holding = 'const holding=!running&&latestTurnOpen;'
  source = replace(source, holding, holding + 'const answering=useChat(agAnsweringAgain);')
  source = replace(
    source,
    'RunningStatus,{startTime:runningStartTime,paused:disconnected,holding,t}',
    'RunningStatus,{startTime:runningStartTime,paused:disconnected,holding,t,answering:running&&!disconnected&&answering}'
  )
  source = replace(
    source,
    'function RunningStatus({startTime,paused,holding=false,t})',
    'function RunningStatus({startTime,paused,holding=false,t,answering})'
  )
  source = replace(
    source,
    'const label=startTime===void 0?t(`chat.deepDiving`):t(`chat.deepDivingFor`,',
    'const activity=answering?"agAnsweringAgain":"chat.deepDiving";' +
      'const label=startTime===void 0?t(activity):t(activity+"For",'
  )
  return replace(source, 'children:t(`chat.deepDiving`)', 'children:t(activity)')
}

// Serialized into DSH chat. The slot already clips and scales with the
// transcript. Page visibility isn't exposed by RunningStatus, so subscribe
// only while the icon is mounted. CSS owns all timing.
function createTurnActivity(React, jsx, className, path) {
  function subscribe(notify) {
    document.addEventListener('visibilitychange', notify)
    return () => document.removeEventListener('visibilitychange', notify)
  }
  const isHidden = () => document.hidden
  const strip = jsx('path', { d: path, fill: 'currentColor' })
  return function AgTurnActivity({ paused }) {
    const hidden = React.useSyncExternalStore(subscribe, isHidden)
    return jsx('span', {
      className,
      'aria-hidden': 'true',
      children: jsx('svg', {
        viewBox: '0 0 14 14',
        width: '100%',
        height: '100%',
        focusable: 'false',
        'data-ag-activity': hidden ? 'hidden' : paused ? 'paused' : 'running',
        children: strip
      })
    })
  }
}

// ui-copy pins the entire chat bundle and checks each replacement once.
// Replace only the two whale drawings and their call site. The native
// TextShimmer retains its base label but never paints a second animation.
export function runningActivity(source, replace) {
  const whale = source.match(
    /const REST_PATH=`[^`]+`;function RunningWhaleTail\(\)\{return[^;]+?\}(?=const RunningStatus=)/
  )
  if (!whale) throw Error('Review DSH RunningWhaleTail in the chat client')
  source = replace(
    source,
    whale[0],
    'const AgTurnActivity=(' +
      createTurnActivity +
      ')(react,react_jsx_runtime.jsx,ChatView_module_css_default.runningIcon,' +
      JSON.stringify(strikePath) +
      ');'
  )
  const shimmer = '_deepseek_ai_dsh_client_ui_primitives_client.TextShimmer,{active:'
  const label = ',className:ChatView_module_css_default.runningText,children:label}'
  return replace(
    source,
    '(RunningWhaleTail,{}),(0,react_jsx_runtime.jsx)(' + shimmer + '!holding' + label,
    '(AgTurnActivity,{paused}),(0,react_jsx_runtime.jsx)(' + shimmer + 'false' + label
  )
}

// The upstream reading is already an integer in [0, 100]. A 10x10 grid can
// show even 1% without inflating it to a full column. This function ships
// inside the pinned client, so it must be independent of build-time state.
export function meterGlyph(jsx, percent) {
  const rows = Math.floor(percent / 10)
  const remainder = percent % 10
  return [
    jsx('rect', { x: 2, y: 2, width: 10, height: 10, fill: 'var(--dsw-alias-border-l3)' }),
    jsx('rect', { x: 2, y: 12 - rows, width: 10, height: rows }),
    jsx('rect', { x: 2, y: 11 - rows, width: remainder, height: 1 })
  ]
}

// Keep DSH's projection, breakdown, bar widths, chart colours, portal,
// tooltip, accessible text and handlers. Only change decorative geometry.
// ui-copy verifies the complete upstream file and each site's multiplicity.
export function indicatorMarkup(source, replace) {
  const track =
    '(0,react_jsx_runtime.jsx)(`circle`,{className:ContextMeter_module_css_default.track,cx:`7`,cy:`7`,r:RADIUS})'
  const fill =
    '(0,react_jsx_runtime.jsx)(`circle`,{className:ContextMeter_module_css_default.fill,cx:`7`,cy:`7`,r:RADIUS,strokeDasharray:`${CIRCUMFERENCE*percent/100} ${CIRCUMFERENCE}`,transform:`rotate(-90 7 7)`})'
  source = replace(
    source,
    '[' + track + ',' + fill + ']',
    '(' + meterGlyph + ')(react_jsx_runtime.jsx,percent)'
  )
  for (const [selector, attr, count] of [
    ['ContextMeter_module_css_default.trigger', 'meter', 1],
    ['ContextMeter_module_css_default.panel', 'composition', 1],
    ['ContextMeter_module_css_default.bar', 'usage', 1],
    ['InputBar_module_css_default.primary', 'composer-action', 2]
  ]) {
    const prop = 'className:' + selector + ','
    source = replace(source, prop, prop + '"data-ag-' + attr + '":"",', count)
  }
  // The independent interrupt and the primary Stop share the same glyph.
  // The adjacent arrow, continuation icon and progress arc keep their paths.
  const stop = 'x:`3`,y:`3`,width:`10`,height:`10`,rx:`3`,fill:`currentColor`'
  return replace(source, stop, stop.replace('rx:`3`', 'rx:`0`,ry:`0`'), 2)
}
