// Controls are borrowed from the owner of a hidden WebContentsView. No direct
// tab, renderer bridge, draft setter, process handle, endpoint or launcher.
import { isDeepStrictEqual as same } from 'node:util'
import { profileHash } from '../../scripts/qa-customer.mjs'
import { composerMatrix, freeze } from './composer-matrix.mjs'

// Self-contained for electron-native's product(callback). Inspect the actual
// conversation, not the shell page, a second hidden binding or a preview.
export function readComposer() {
  const visible = e =>
    e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    e.getClientRects().length &&
    !e.closest('[inert],[aria-hidden=true]:not([data-composer-placeholder])')
  const all = (root, q) => Array.from(root?.querySelectorAll(q) ?? []).filter(visible)
  const cards = all(document, '[data-composer-card]')
  const card = cards[0]
  const input = all(card, '[data-composer-input][role=textbox]')
  const editor = input[0]
  const overlay = card?.querySelector('[data-composer-overlay]')
  const menus = all(document, '[data-composer-overlay] [role=listbox]')
  const searches = all(document, '[data-composer-overlay] input[type=text]')
  const list = menus[0]
  const search = searches[0]
  const trigger = list?.closest('[data-trigger-menu]')
  const placeholder = all(card, '[data-composer-placeholder]')[0]
  const rect = e => e.getBoundingClientRect()
  const fits = e =>
    rect(e).x >= 0 && rect(e).right <= innerWidth + 1 && rect(e).width > 0 && rect(e).height > 0
  const legible = e =>
    fits(e) && (e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).textOverflow === 'ellipsis')
  const rows = all(list, '[role=option]').map(row => {
    const id = row.id
    const source = /^dsh-slash-option-(.+)-\d+$/.exec(id)?.[1]
    const parts = [...row.children].filter(e => !e.hasAttribute('aria-hidden') && !e.querySelector('kbd'))
    // Popup labels may carry an experimental badge in a sibling <sup>.
    const face = search ? (parts[0]?.querySelector(':scope > span') ?? parts[0]) : parts[0]
    const label = face?.innerText.trim() || ''
    const alias = parts[1]?.innerText.trim()
    const name = source === 'command' ? (/^[a-z0-9-]+$/i.test(label) ? label.toLowerCase() : alias) : label
    const r = rect(row),
      v = rect(list)
    return {
      id,
      source,
      name,
      label,
      description: parts.at(-1)?.innerText.trim(),
      selected: row.getAttribute('aria-selected'),
      fit: !!label && legible(face) && fits(row),
      inView: r.y >= v.y - 1 && r.bottom <= v.bottom + 1 && r.y >= 0 && r.bottom <= innerHeight + 1
    }
  })
  const menu = trigger
    ? 'trigger'
    : search
      ? (/^\/(model|permission) /.exec(search.parentElement.ariaLabel)?.[1] ?? 'unknown')
      : 'closed'
  const selection = document.getSelection()
  let caret = null
  if (selection?.isCollapsed && editor?.contains(selection.anchorNode)) {
    const range = document.createRange()
    range.selectNodeContents(editor)
    range.setEnd(selection.anchorNode, selection.anchorOffset)
    caret = range.toString().length
  }
  const active = document.activeElement
  const claims = all(editor, '[data-composer-command]')
  return {
    isolated:
      typeof window.ag === 'undefined' &&
      typeof window.require === 'undefined' &&
      window.dshDesktop?.protocolVersion === 1 &&
      !document.cookie.includes('dsh-desktop-session') &&
      window.__AG_PRODUCT__?.platform === (navigator.platform.startsWith('Win') ? 'win32' : 'darwin'),
    brand: document.body.innerText.includes('AG_>'),
    platform: window.__AG_PRODUCT__?.platform,
    session: card?.closest('[data-conversation-session]')?.dataset.conversationSession ?? null,
    width: innerWidth,
    theme: document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light',
    locale: document.documentElement.dataset.agLocale,
    cards: cards.length,
    inputs: input.length,
    editable: editor?.isContentEditable === true,
    text: editor?.innerText.replaceAll('\u00a0', ' ') ?? '',
    focus: editor === active ? 'editor' : search === active ? 'search' : 'outside',
    caret,
    hint: placeholder?.innerText.replace(/\s+/g, ' ').trim() ?? '',
    readable: (!placeholder || legible(placeholder)) && rows.every(r => r.fit) && (!list || fits(list)),
    menu,
    lists: menus.length,
    searches: searches.length,
    scoped: menus.concat(searches).every(e => overlay?.contains(e)),
    suggestions: list?.ariaLabel ?? null,
    searchLabel: search?.ariaLabel ?? null,
    activeId: list?.getAttribute('aria-activedescendant') ?? null,
    rows,
    sections: all(list, '[role=presentation]').map(e => e.innerText.trim()),
    scrollable:
      !!list &&
      list.scrollHeight > list.clientHeight &&
      ['auto', 'scroll'].includes(getComputedStyle(list).overflowY),
    crumb: !!trigger?.querySelector('nav button:not(:disabled)'),
    chips: all(editor, '[data-composer-chip]').map(e => [
      e.dataset.composerChip,
      e.querySelector('[title]')?.title
    ]),
    claims: claims.map(e => e.dataset.composerCommand)
  }
}

class Refusal extends Error {}
function requireState(ok, reason) {
  if (!ok) throw new Refusal('Composer refused: ' + reason)
}
const eq = (actual, expected, reason) => requireState(same(actual, expected), reason)
const triggerLabel = { zh: '触发候选建议', en: 'Trigger suggestions' }
const searchLabel = { zh: '筛选选项', en: 'Filter options' }

function checkView(plan, setup, scope, view, state) {
  const { menu, rows, locale } = view
  eq(
    [view.platform, locale, view.width, view.theme],
    [plan.platform, plan.locale, setup.width, setup.theme],
    'route, viewport or theme'
  )
  requireState(view.isolated && view.scoped, 'foreign page or popup')
  const absent = scope.account === null || setup.state === 'no-workspace'
  eq([view.cards, view.inputs], absent && view.cards === 0 ? [0, 0] : [1, 1], 'visible DSH composer')
  requireState(
    ['editor', 'outside', 'search'].includes(view.focus) &&
      (view.caret === null || (Number.isSafeInteger(view.caret) && view.caret >= 0)),
    'focus or caret'
  )
  if (!absent) {
    requireState(view.brand && view.session && view.session === state.sessionId, 'wrong native session')
    if (!setup.state) requireState(view.editable, 'editor not live')
  }
  eq(view.claims, state.claim ? [state.claim] : [], 'command chip')
  eq(
    view.chips,
    state.references.map(r => [r.source, r.label]),
    'reference chip'
  )
  if (!state.claim && !state.references.length)
    requireState(view.text === state.draft || view.text === state.draft + '\n', 'rendered draft')
  const selected = rows.filter(r => r.selected === 'true')
  requireState(rows.every(r => ['true', 'false'].includes(r.selected)) && selected.length <= 1, 'selection')
  if (menu === 'trigger') {
    eq(
      [view.lists, view.searches, view.suggestions, view.focus],
      [1, 0, triggerLabel[locale], 'editor'],
      'native trigger list'
    )
    requireState(
      new Set(rows.map(r => r.id)).size === rows.length &&
        rows.every(
          r =>
            ['reference', 'command', 'ag-settings', 'skill'].includes(r.source) &&
            new RegExp('^dsh-slash-option-' + r.source + '-[0-9]+$').test(r.id)
        ),
      'trigger source'
    )
    eq(view.activeId, selected[0]?.id ?? null, 'active descendant')
    const catalog = plan.catalog
    const current =
      catalog[scope.workspace === 'B' || scope.session === 'B' || scope.account === 'B' ? 'B' : 'A']
    const permitted = {
      reference: [
        current.title,
        ...current.files.flatMap(path =>
          path.split('/').map((part, i, a) => (i < a.length - 1 ? part + '/' : part))
        )
      ],
      skill: [...current.skills, ...(setup.collision ? [setup.collision] : [])],
      command: [...catalog.A.commands, ...[setup.collision, setup.late, 'connectors'].filter(Boolean)],
      'ag-settings': catalog.A.local
    }
    requireState(
      rows.every(r => permitted[r.source].includes(r.name)),
      'undeclared row'
    )
  } else if (menu === 'model' || menu === 'permission') {
    eq([view.searches, view.searchLabel, view.focus], [1, searchLabel[locale], 'search'], 'popup focus')
    eq(view.lists, state.pending ? 0 : 1, 'popup list')
    if (!state.pending)
      eq(view.suggestions, '/' + menu + (locale === 'zh' ? ' 匹配项' : ' matches'), 'popup command')
  } else eq([menu, view.lists, view.searches], ['closed', 0, 0], 'extra picker')
  if (rows.length && !state.pending) eq(selected.length, 1, 'missing selection')
  if (menu === 'closed') eq(rows, [], 'hidden choices')
  return selected[0]
}

function checkExpectation(expect, view, state, previous, selected, plan) {
  const rows = view.rows,
    names = rows.map(r => r.name)
  for (const [key, want] of Object.entries(expect)) {
    switch (key) {
      case 'includes':
        requireState(
          want.every(n => names.includes(n)),
          key
        )
        break
      case 'excludes':
        requireState(
          want.every(n => !names.includes(n)),
          key
        )
        break
      case 'unique':
        eq(names.filter(n => n === want).length, 1, key)
        break
      case 'owner':
        eq(rows.find(r => r.name === expect.includes[0])?.source, want, key)
        break
      case 'rows':
        eq(names, want, key)
        break
      case 'roster':
        eq([...names].sort(), [...want].sort(), key)
        break
      case 'groups':
        eq(
          rows.map(r => r.source).filter((v, i, a) => v !== a[i - 1]),
          want,
          key
        )
        break
      case 'commandLabels':
        eq(
          rows.slice(0, want.length).map(r => r.label),
          want,
          key
        )
        break
      case 'descriptions':
        eq(
          rows.filter(r => r.source === 'ag-settings').map(r => r.description),
          want,
          key
        )
        break
      case 'fileOrder': {
        const { title, files } = plan.catalog.A
        requireState(
          names.at(-1) === title &&
            names.includes('参考 资料/') &&
            files.filter(f => !f.includes('/')).every(f => names.includes(f)) &&
            rows.every(r => r.source === 'reference'),
          key
        )
        break
      }
      case 'hint':
        requireState(view.hint.includes(want.replace(/\s+/g, ' ')), key)
        break
      case 'active':
        requireState(selected && rows.at({ first: 0, last: -1, second: 1 }[want]) === selected, key)
        break
      case 'inView':
        eq(selected?.inView, true, key)
        break
      case 'suffix':
        requireState(state.draft.endsWith(want), key)
        break
      case 'sessionReference':
        eq(
          state.references.map(r => [r.appearance, r.label]),
          [['session', want]],
          key
        )
        break
      case 'notice':
        requireState(state.notice?.includes(want), key)
        break
      case 'unchangedSelection':
        eq(
          rows.filter(r => r.selected === 'true').map(r => r.name),
          previous.rows.filter(r => r.selected === 'true').map(r => r.name),
          key
        )
        break
      case 'focus':
      case 'menu':
      case 'sections':
      case 'caret':
      case 'readable':
      case 'scrollable':
      case 'crumb':
        eq(view[key], want, key)
        break
      default:
        eq(state[key], want, key)
    }
  }
}

// A positive event is an observed boundary call, even if a later stage
// refuses it. No silent optional counters or refunds hiding an earlier send.
export const meters = freeze([
  'files',
  'sessions',
  'skills',
  'commandsList',
  'models',
  'permissions',
  'prompts',
  'commands',
  'queries',
  'denials',
  'mutations',
  'activations',
  'autoRounds',
  'modelCalls',
  'extraGeneration',
  'intakes',
  'attachmentOffers',
  'attachments',
  'downloads',
  'schedules',
  'firstRuns',
  'approvals',
  'choices',
  'charges',
  'external'
])
const reads = {
  '@': ['files', 'sessions'],
  $: ['skills'],
  '/': ['commandsList', 'skills']
}
export const zero = () => Object.fromEntries(meters.map(k => [k, 0]))
function measure(previous, sample, step, scope) {
  const delta = zero(),
    effects = []
  const { events, totals } = sample
  requireState(Array.isArray(events), 'missing event stream')
  for (const event of events) {
    const [key, value, binding] = event
    requireState(Object.hasOwn(delta, key) && Array.isArray(event) && event.length === 3, 'undeclared event')
    eq(binding, scope, 'request crossed a binding')
    delta[key]++
    if (meters.indexOf(key) < 6) {
      eq(value, 'list', 'unexpected discovery request')
      requireState(step.reads.includes(key), 'unrelated discovery')
    } else effects.push([key, value])
  }
  eq(effects, step.events, 'unapproved request or effect')
  const next = Object.fromEntries(meters.map(k => [k, previous[k] + delta[k]]))
  requireState(Object.values(next).every(Number.isSafeInteger), 'counter range')
  eq(totals, next, 'counter drift')
  return { delta, next }
}

function move(scope, action) {
  if (action.op !== 'fixture') return scope
  switch (action.value) {
    case 'workspace':
      return { ...scope, workspace: 'B' }
    case 'session':
      return { ...scope, session: 'B', binding: scope.binding + 1 }
    case 'account':
      return {
        account: 'B',
        workspace: 'B',
        session: 'B',
        connection: scope.connection + 1,
        binding: scope.binding + 1
      }
    case 'logout':
      return {
        account: null,
        workspace: null,
        session: null,
        connection: scope.connection + 1,
        binding: null
      }
    case 'reconnect':
      return { ...scope, connection: scope.connection + 1 }
    case 'restart':
      return { ...scope, binding: scope.binding + 1, connection: scope.connection + 1 }
    case 'remount':
    case 'remount-pending':
    case 'replace-binding':
      return { ...scope, binding: scope.binding + 1 }
    default:
      return scope
  }
}

// Text and selection go through the same input callbacks as screens.mjs. A
// pointer lookup rechecks the current option, including the label, just before
// the driver's hit test. Never hold a DOM handle across a catalog replacement.
async function perform(ctx, action, view) {
  const { op, value } = action
  const press = key => (key.startsWith('Shift+') ? ctx.press(key.slice(6), ['shift']) : ctx.press(key))
  switch (op) {
    case 'inspect':
      return
    case 'type':
      return ctx.input(value)
    case 'key':
    case 'submit':
      return press(value)
    case 'breadcrumb':
      return ctx.click(() =>
        document.querySelector(
          '[data-composer-card]:not([inert] *) [data-trigger-menu] nav button:not(:disabled)'
        )
      )
    case 'pick': {
      const { name, source, via } = value
      const candidates = view.rows.filter(r => r.source === source && r.name === name)
      requireState(view.menu === 'trigger' && candidates.length === 1, 'ambiguous pick')
      const row = candidates[0]
      if (via === 'pointer' || via === 'chevron') {
        // The owner scrolls by physical wheel events only if necessary.
        if (!row.inView) await ctx.gesture('scroll-to', row.id)
        return ctx.click(
          '()=>{const row=document.getElementById(' +
            JSON.stringify(row.id) +
            ');' +
            'if(!row?.closest("[data-composer-overlay] [data-trigger-menu] [role=listbox]")||' +
            '!row.innerText.split("\\n").some(s=>s.includes(' +
            JSON.stringify(row.label) +
            '))) return null;' +
            'return ' +
            (via === 'chevron' ? 'row.querySelector("[role=button]")' : 'row') +
            '}'
        )
      }
      if (via !== 'Space') {
        const from = view.rows.findIndex(r => r.selected === 'true')
        requireState(from >= 0, 'no selection')
        const advances = (view.rows.indexOf(row) - from + view.rows.length) % view.rows.length
        for (let i = 0; i < advances; i++) await press('ArrowDown')
        if (advances) {
          const current = await ctx.product(readComposer)
          const active = current.rows.filter(r => r.selected === 'true')
          eq(
            [current.session, current.activeId, current.focus, active.map(r => r.name)],
            [view.session, row.id, 'editor', [name]],
            'changed keyboard pick'
          )
        }
      }
      return press(via)
    }
    case 'fixture':
      return ctx.change(value)
    default:
      return ctx.gesture(op, value)
  }
}

const digest = data => profileHash(JSON.stringify(data))
function checkInsertion(action, sample) {
  const { op, value, expect } = action
  if (op === 'pick' && value.source === 'skill') {
    eq(
      sample.edit,
      { event: 'slash/input-insert-reference', accepted: true, reference: expect.references.at(-1) },
      'unconfirmed skill insertion'
    )
  }
  if (op === 'stale' || op === 'ime') eq(sample.edit, null, 'unexpected stale or composing pick')
  if (op === 'ime') {
    const { composition: c } = sample
    const ending = value === 'compositionend+Enter'
    // A key label alone cannot stand in for a trusted native preedit event.
    requireState(
      c?.trusted === true &&
        c.language === 'zh' &&
        c.preedit === true &&
        c.target === expect.focus &&
        c.key === (ending ? 'Enter' : value) &&
        (ending
          ? c.ended === true && c.elapsedMs >= 0 && c.elapsedMs <= 10
          : c.composing === true || c.keyCode === 229),
      'missing native IME sequence'
    )
  }
}

// A case witness uses the separate owner's exclusive write observer, never
// a standard frame name or screenshot folder. The owner replays these hashes.
async function witnessFrame(ctx, plan, trial, position) {
  const file = ['composer', plan.side, plan.locale, trial.id, trial.index, position].join('-') + '.png'
  const shot = await ctx.frame(file)
  requireState(typeof shot.sha256 === 'string' && /^[a-f0-9]{64}$/.test(shot.sha256), 'frame digest')
  eq(shot, { file, sha256: shot.sha256 }, 'unwitnessed frame')
  return shot
}
const initial = { op: 'setup', value: null, events: [], expect: {} }
function permittedReads(action, trigger) {
  if (action.op === 'setup' || action.op === 'fixture') return meters.slice(0, 6)
  if (action.op === 'submit') return ['commandsList', 'skills']
  if (
    action.op === 'pick' &&
    action.value.source === 'command' &&
    ['model', 'permission'].includes(action.value.name)
  )
    return ['commandsList', action.value.name === 'model' ? 'models' : 'permissions']
  return reads[trigger] ?? []
}

// Only the owner can provide settle(), a barrier over the pending editor,
// admission, Host, sink and late-effect observers. It returns independently
// measured state, complete monotonic counters and the calls since the last
// barrier. An unresolved or unavailable observer is a failure, never zero.
export async function driveComposer(route, ctx, only) {
  const plan = composerMatrix(route.platform, route.arch, route.locale)
  const trials = only === undefined ? plan.trials : [plan.trials[only]]
  const records = [],
    captured = new Set()
  let totals = zero(),
    sequence = 0
  for (const trial of trials) {
    const { id, index, setup } = trial
    const { account, workspace, session, connection, binding } = setup
    let scope = { account, workspace, session, connection, binding }
    if (setup.state === 'no-workspace') scope = { ...scope, workspace: null, session: null, binding: null }
    let previous, trigger
    const sessionIds = new Map()
    const fixtureSHA = digest([plan.catalog, setup])
    const actions = [initial, ...trial.steps]
    for (const [position, action] of actions.entries()) {
      try {
        const { op, value } = action
        if (op === 'setup') await ctx.prepare(index, plan.catalog, setup)
        else await perform(ctx, action, previous)
        scope = move(scope, action)
        if (op === 'reset-editor') trigger = undefined
        if (['type', 'paste', 'paste-file', 'restricted-input'].includes(op))
          trigger = value.match(/(?:^|\s)([@$/])/u)?.[1] ?? trigger
        if (op === 'caret') trigger = '@'
        const sample = await ctx.settle()
        requireState(
          sample.state != null &&
            typeof sample.state.draft === 'string' &&
            Array.isArray(sample.state.attachments) &&
            Array.isArray(sample.state.references),
          'missing editor observation'
        )
        eq(
          [sample.sequence, sample.fixtureSHA, sample.scope, sample.settled],
          [++sequence, fixtureSHA, scope, true],
          'unsettled, stale or wrong fixture'
        )
        const { delta, next } = measure(
          totals,
          sample,
          { ...action, reads: permittedReads(action, trigger) },
          scope
        )
        totals = next
        const view = await ctx.product(readComposer)
        const { state } = sample
        checkInsertion(action, sample)
        const selected = checkView(plan, setup, scope, view, state)
        if (scope.session) {
          const name = scope.account + '/' + scope.session
          if (!sessionIds.has(name)) {
            if (scope.account === 'A')
              requireState(![...sessionIds.values()].includes(view.session), 'old visible session')
            sessionIds.set(name, view.session)
          }
          eq(view.session, sessionIds.get(name), 'changed retained session')
        }
        if (op === 'setup') {
          eq(
            [state.draft, state.claim, state.references, state.attachments, state.panel],
            ['', null, [], [], null],
            'dirty trial'
          )
          eq(view.menu, 'closed', 'open at baseline')
        }
        checkExpectation(action.expect, view, state, previous, selected, plan)
        const capture =
          op !== 'setup' &&
          !captured.has(id) &&
          (['14', '15', '16'].includes(id)
            ? op === 'submit'
            : id === '19'
              ? op === 'ime'
              : id === '20'
                ? op === 'fixture'
                : true)
        const frame = capture ? await witnessFrame(ctx, plan, trial, position) : null
        if (capture) captured.add(id)
        // Do not put draft text, paths, session IDs or arbitrary UI strings in receipts.
        records.push({
          id,
          index,
          position,
          op,
          fixtureSHA,
          delta,
          first: sample.events[0]?.[0] ?? null,
          draftSHA: profileHash(state.draft),
          selection: view.rows.indexOf(selected),
          focus: view.focus,
          caret: view.caret,
          frame,
          evidenceSHA: digest([scope, action, view, state, sample.events, sample.edit, sample.composition])
        })
        previous = view
      } catch (error) {
        // Never include a raw assertion, native path or input in evidence.
        const reason = error instanceof Refusal ? error.message : 'unavailable control'
        throw Error('Composer case ' + id + ' trial ' + index + ' step ' + position + ' failed, ' + reason)
      }
    }
  }
  eq(captured.size, only === undefined ? 20 : 1, 'missing case frames')
  if (only === undefined)
    for (const k of ['files', 'sessions', 'skills', 'commandsList', 'models', 'permissions'])
      requireState(totals[k] > 0, 'missing discovery observer')
  const end = await ctx.drain()
  eq(end, { sequence: sequence + 1, totals, events: [], settled: true }, 'late activity')
  return freeze({
    kind: 'composer-observations/1',
    nativeCredit: false,
    platform: plan.platform,
    arch: plan.arch,
    locale: plan.locale,
    planSHA: digest(plan),
    trials: trials.length,
    totals,
    records
  })
}
