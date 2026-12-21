// Single-trial headless implementation of the customer control and observation
// ports. Never install a screenWitness. A live owner, product(callback), OS
// gestures and PNG witnesses remain unconditionally unavailable on this path.
import assert from 'node:assert/strict'
import { isDeepStrictEqual as same } from 'node:util'
import { setImmediate as turn } from 'node:timers/promises'
import { profileHash } from '../../scripts/qa-customer.mjs'
import { composerMatrix, freeze } from './composer-matrix.mjs'
import { zero } from './composer-dsh.mjs'
import { editorClients, offlineOnly } from './composer-clients.mjs'
import { memoryPorts, permissionBuiltin } from './composer-ports.mjs'

const hold = () => {
  throw Error('Composer HOLD: native or unsupported intervention')
}
const keys = {
  Enter: 'ENTER',
  Tab: 'TAB',
  Space: 'SPACE',
  Escape: 'ESCAPE',
  ArrowUp: 'ARROW_UP',
  ArrowDown: 'ARROW_DOWN'
}
const semantic = ({ occurrenceId, offset, length, ...ref }) => ref
// zero() preserves the customer's counter shape. Only these boundaries
// exist in this peer. No inference about unmounted channels or native work.
const observedMeters = freeze([
  'files',
  'sessions',
  'skills',
  'commandsList',
  'permissions',
  'prompts',
  'commands',
  'denials',
  'choices'
])

// Three independent editor representations: the committed Lexical tree, DSH's
// occurrence projection (including NodeKey identity) and persistence snapshot.
// Offset and length are clipboard UTF-16 coordinates, not detect-text positions.
function observe(shell, sessionId) {
  const { draft, draftRev, phase, claim, occurrences, attachmentIds } = shell.snapshot
  const saved = shell.draftSnapshot
  const tree = shell.editor
    .getEditorState()
    .toJSON()
    .root.children.flatMap(p => p.children)
  const chips = tree.filter(n => n.type === 'reference-chip')
  const commands = tree.filter(n => n.type === 'command-chip')
  const current = structuredClone(occurrences)
  const references = current.map(semantic)
  assert.equal(shell.editor.getRootElement(), null)
  assert.equal(saved.text, draft)
  assert.deepEqual(
    structuredClone(saved.references),
    current.map(({ occurrenceId, ...rest }) => rest)
  )
  assert.equal(chips.length, current.length)
  assert.equal(commands.length, claim ? 1 : 0)
  assert.equal(commands[0]?.text, claim?.token.trimEnd())
  assert.equal(saved.command?.token, claim?.token)
  const ids = new Set()
  let end = 0
  for (const [i, r] of current.entries()) {
    const { offset, length, occurrenceId } = r
    assert.ok(Number.isSafeInteger(occurrenceId) && occurrenceId > 0 && !ids.has(occurrenceId))
    ids.add(occurrenceId)
    assert.ok(Number.isSafeInteger(offset) && offset >= end && length === r.clipboardText.length)
    end = offset + length
    assert.equal(draft.slice(offset, end), r.clipboardText)
    for (const k of ['source', 'ref', 'label', 'appearance', 'clipboardText']) assert.equal(chips[i][k], r[k])
    assert.equal(chips[i].invalid, false)
  }
  return {
    sessionId,
    draft,
    draftRev,
    phase,
    references,
    occurrences: current,
    attachments: [...attachmentIds],
    claim: claim?.name ?? null,
    savedClaim: saved.command?.token.trim().slice(1) ?? null,
    notice: shell.notices.getSnapshot()?.text ?? null,
    detectText: shell.projection.detectText,
    detectCaret: shell.projection.caret
  }
}

function picker(slot, popup, directory, id) {
  const definition = directory.resolve(id, 'permission')?.definitionId ?? null
  const menu = slot.menu.getSnapshot(),
    second = popup.state.getSnapshot()
  assert.ok(!(menu.open && second.open), 'Simultaneous pickers')
  const rows = []
  if (menu.open)
    for (const group of menu.groups) {
      for (const [index, item] of group.items.entries()) {
        rows.push({
          source: group.source,
          name: item.name,
          index,
          status: group.status,
          description: item.description,
          selected: group.source === menu.highlight?.source && index === menu.highlight.index
        })
      }
    }
  if (second.open)
    for (const [index, item] of second.options.entries()) {
      rows.push({
        source: second.command,
        name: item.label,
        id: item.id,
        current: item.active === true,
        index,
        status: second.status,
        selected: second.active === index
      })
    }
  return {
    menu: second.open ? second.command : menu.open ? 'trigger' : 'closed',
    panel: second.confirming ? 'confirmation' : null,
    pending: second.open
      ? second.status === 'pending' || second.submitting
      : menu.open && menu.groups.some(g => g.status === 'pending'),
    generation: menu.generation,
    rows,
    popupError: second.error,
    directory: directory.status(id),
    // Keep the historical fixture label only for the exact built-in ID.
    permissionDefinitionId: definition,
    permissionOwner: definition === permissionBuiltin ? 'fixture/permission' : definition
  }
}

// A rootless Lexical editor has no composition target. Supply only the two
// listener hooks used by the DSH view keymap, never a fake document, native
// trust bit, global keyboard event or replacement editor dispatch.
function wireKeyboard(hub, shell, id, clients, ports, observeEvent) {
  const { editor } = shell
  const target = new EventTarget()
  target.toggleAttribute = target.removeAttribute = () => {}
  for (const type of ['compositionstart', 'compositionend'])
    target.addEventListener(type, event => observeEvent('editor', event))
  const keymapTarget = {
    registerCommand: (command, handler, priority) =>
      editor.registerCommand(
        command,
        event => {
          if (command.type.startsWith('KEY_')) observeEvent('editor', event)
          return handler(event)
        },
        priority
      ),
    registerUpdateListener: editor.registerUpdateListener.bind(editor),
    registerRootListener(fn) {
      fn(target, null)
      return () => fn(null, target)
    },
    getRootElement: () => null,
    update: editor.update.bind(editor),
    isComposing: editor.isComposing.bind(editor)
  }
  const gate = {
    current: {
      locked: false,
      running: false,
      busyEnter: 'queue',
      intakeFiles: ports.unsupported,
      get machineBusy() {
        return !['plain', 'claimed'].includes(shell.snapshot.phase)
      }
    }
  }
  const off = clients.conversation.installDraftKeymap(keymapTarget, hub.keyboard(id), gate)
  const root = clients.conversation.root
  // Supply the initial collapsed selection that a mounted editor obtains on
  // focus. All text subsequently enters via the registered Lexical commands.
  editor.update(() => root().selectEnd(), { discrete: true })
  function dispatch(type, value) {
    const candidates = [...editor._commands.keys()].filter(c => c.type === type)
    assert.equal(candidates.length, 1, 'Missing or ambiguous Lexical command')
    return editor.dispatchCommand(candidates[0], value)
  }
  function removeLast() {
    editor.update(
      () => {
        const p = root().getLastChild(),
          children = p.getChildren()
        if (children.at(-2)?.getType() !== 'reference-chip' || children.at(-1)?.getTextContent() !== ' ')
          hold()
        p.select(children.length - 2, children.length)
        assert.ok(dispatch('REMOVE_TEXT_COMMAND'))
      },
      { discrete: true }
    )
  }
  function start() {
    editor.update(() => root().selectStart(), { discrete: true })
  }
  return { dispatch, off, removeLast, start, composition: name => target.dispatchEvent(new Event(name)) }
}

// Expand only the JSX props of the native slot. No DOM or pointer geometry.
function slotProps(entry, props, ctx) {
  const nodes = []
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node?.props) return
    nodes.push(node.props)
    visit(node.props.children)
  }
  visit(entry.component({ ...props, t: ctx.locale.bind(entry.locale) }))
  return nodes
}

function popupHandlers(entry, popup, ctx) {
  const nodes = slotProps(entry, { popup }, ctx)
  const cards = nodes.filter(p => p.onKeyDown)
  assert.equal(cards.length, 1)
  return { key: cards[0].onKeyDown, input: nodes.find(p => p.type === 'text') }
}

function mount(locale, catalog, setup) {
  const world = editorClients(locale)
  const { clients } = world
  const ports = memoryPorts(catalog, setup, locale)
  const { ctx, actx, session, slots } = ports
  const id = session.sessionId
  const plugins = ['commands', 'skill']
  if (setup.order === 'skill-first') plugins.reverse()
  for (const name of ['input-trigger', ...plugins, 'reference', 'permission-presets'])
    clients[name].apply(ctx)
  const hub = new clients.conversation.InputHub(ctx, ctx.locale.bind('conversation'))
  ctx.conversation.input = hub
  const shell = hub.for(actx)
  const slot = slots.get('slash-menu').inject(id)
  const entry = slots.get('command-popup'),
    popup = entry.inject(id).popup
  assert.equal(slot.menu, hub.inputTriggers(id).menu)
  let trace
  function observeEvent(target, event) {
    if (!trace) return
    trace.push({
      target,
      type: event.type,
      at: world.now(),
      key: event.key,
      composing: event.isComposing === true,
      keyCode: event.keyCode ?? 0
    })
  }
  const keyboard = wireKeyboard(hub, shell, id, clients, ports, observeEvent)
  const unsubscribe = shell.notices.subscribe(() => ports.notice(shell.notices.getSnapshot().text))
  let previousError = null
  const unwatch = popup.state.subscribe(() => {
    const { error } = popup.state.getSnapshot()
    if (error && error !== previousError) ports.notice(error)
    previousError = error
  })
  const read = () => ({
    ...observe(shell, id),
    ...picker(slot, popup, ctx.commandUi.directory, id),
    permission: session.projections.faceOf('permissions').getSnapshot()?.currentValue ?? null
  })
  let composition = null,
    stale,
    retainedPick,
    disposed = false

  function press(key, flags = {}, handlers) {
    if (typeof key !== 'string' || !Object.hasOwn(keys, key)) hold()
    const event = {
      type: 'keydown',
      key: key === 'Space' ? ' ' : key,
      getModifierState: () => false,
      preventDefault() {
        this.defaultPrevented = true
      },
      stopPropagation() {},
      ...flags
    }
    if (popup.state.getSnapshot().open) {
      if (popup.state.getSnapshot().confirming) hold()
      const handler = handlers ?? popupHandlers(entry, popup, ctx)
      observeEvent('search', event)
      handler.key(event)
    } else {
      const consumed = keyboard.dispatch('KEY_' + keys[key] + '_COMMAND', event)
      // A normal unhandled key needs browser default behavior. Only IME
      // tests intentionally pass the gesture back to a missing platform.
      if (!consumed && !trace) hold()
    }
  }

  function ime(stroke) {
    const ending = stroke === 'compositionend+Enter'
    const legacy = stroke === '229+Enter'
    const key = ending || legacy ? 'Enter' : stroke
    if (typeof key !== 'string' || !Object.hasOwn(keys, key) || composition) hold()
    const handlers = popup.state.getSnapshot().open ? popupHandlers(entry, popup, ctx) : null
    function emit(type) {
      if (!handlers) return keyboard.composition(type)
      const event = { type, currentTarget: { value: '' } }
      observeEvent('search', event)
      if (type === 'compositionstart') handlers.input.onCompositionStart(event)
      else handlers.input.onCompositionEnd(event)
    }
    trace = []
    try {
      if (!legacy) emit('compositionstart')
      if (ending) {
        emit('compositionend')
        world.advance(5)
      }
      press(key, ending ? {} : legacy ? { keyCode: 229 } : { isComposing: true }, handlers)
      if (!legacy && !ending) emit('compositionend')
      const downs = trace.filter(e => e.type === 'keydown')
      assert.equal(downs.length, 1, 'Missing or duplicate keymap delivery')
      const down = downs[0]
      const end = trace.slice(0, trace.indexOf(down)).find(e => e.type === 'compositionend')
      composition = {
        trusted: false,
        synthetic: true,
        target: down.target,
        key: down.key === ' ' ? 'Space' : down.key,
        composing: down.composing,
        keyCode: down.keyCode,
        ended: !!end,
        elapsedMs: end ? down.at - end.at : null,
        trace
      }
    } finally {
      trace = undefined
    }
  }

  function input(text, paste = false) {
    if (
      typeof text !== 'string' ||
      !text.length ||
      text.length > 160 ||
      /[\u0000-\u0008\u000b-\u001f]/u.test(text) ||
      popup.state.getSnapshot().open
    )
      hold()
    if (paste)
      assert.ok(
        keyboard.dispatch('PASTE_COMMAND', {
          preventDefault() {},
          clipboardData: {
            items: [],
            files: [],
            getData: type => (type === 'text/plain' ? text : '')
          }
        })
      )
    else assert.ok(keyboard.dispatch('CONTROLLED_TEXT_INSERTION_COMMAND', text))
  }

  function change(name) {
    const view = read()
    if (view.menu === 'trigger' && !view.pending) {
      const selected = view.rows.find(r => r.selected)
      if (selected) {
        const { source, index } = selected
        const row = slot.menu.getSnapshot().groups.find(g => g.source === source).items[index]
        stale = { source, index, row }
      }
    }
    ports.change(name)
  }

  function gesture(op, value) {
    // Unlike the raw slot index below, a previous MenuView closure can be
    // exercised after another provider has already reused its exact index.
    if (op === 'skill-row') {
      if (value === 'previous' && retainedPick) {
        const pick = retainedPick
        retainedPick = undefined
        let prevented = false
        pick({ preventDefault: () => (prevented = true) })
        assert.ok(prevented)
        return
      }
      const options = slotProps(slots.get('slash-menu'), slot, ctx).filter(
        p => p.role === 'option' && p.id.startsWith('dsh-slash-option-skill-')
      )
      if (value === 'inspect') {
        const group = slot.menu.getSnapshot().groups.find(g => g.source === 'skill')
        return { status: group?.status ?? null, options: options.map(p => p.id) }
      }
      if (value !== 'retain' || retainedPick) hold()
      const active = options.filter(p => p['aria-selected'])
      assert.equal(active.length, 1)
      assert.equal(typeof active[0].onMouseDown, 'function')
      retainedPick = active[0].onMouseDown
      return
    }
    if (op === 'ime') return ime(value)
    if (op === 'hold' && value === 'Enter') return press(value, { repeat: true })
    if (op === 'paste') return input(value, true)
    if (op === 'caret' && value === 'start' && read().menu === 'closed') return keyboard.start()
    if (op === 'remove-last-reference' && value === 'selection') return keyboard.removeLast()
    if ((op === 'undo' || op === 'redo') && value === 'once')
      return assert.ok(keyboard.dispatch(op.toUpperCase() + '_COMMAND'))
    // A retained slot callback, never a pointer event. Do not retarget a
    // replacement row at the same index, even when the spelling matches.
    if (op === 'stale-slot' && value === 'previous' && stale) {
      const next = slot.menu.getSnapshot().groups.find(g => g.source === stale.source)
      if (next?.items[stale.index] && next.items[stale.index] !== stale.row) hold()
      slot.onPick(stale.source, stale.index)
      stale = undefined
      return
    }
    hold()
  }

  // Only promise jobs, the fixed Lexical timer queue and our peer can produce
  // work. Cross two empty turns, fail on unknown diagnostics, and never certify
  // a pending request, pending selection, or a machine in flight as settled.
  async function barrier() {
    let quiet = 0
    for (let n = 0; n < 8 && quiet < 2; n++) {
      await turn()
      quiet = world.flushTimers() ? 0 : quiet + 1
    }
    assert.equal(quiet, 2, 'No quiescent editor barrier')
    const snapshot = ports.snapshot()
    assert.ok(snapshot.attempts.every(a => a.method !== 'session.command'))
    assert.deepEqual(world.diagnostics, [])
    return snapshot
  }
  function close() {
    if (disposed) return
    disposed = true
    unsubscribe()
    unwatch()
    keyboard.off()
    ports.close()
  }
  return {
    input,
    press,
    change,
    gesture,
    read,
    barrier,
    close,
    takeComposition() {
      const value = composition
      composition = null
      world.advance(20)
      return value
    }
  }
}

export function createComposerFixture(platform, arch, locale) {
  offlineOnly()
  const plan = composerMatrix(platform, arch, locale)
  let instance,
    fixtureSHA,
    prior,
    lastState,
    sequence = 0,
    unsampled = false,
    busy = false,
    done = false
  const ready = () => {
    offlineOnly()
    if (!instance || busy || done) hold()
    return instance
  }
  function prepare(index, catalog, setup) {
    offlineOnly()
    if (instance || done || !Number.isSafeInteger(index)) hold()
    const trial = plan.trials[index]
    if (!trial || !same(catalog, plan.catalog) || !same(setup, trial.setup)) hold()
    // Only the supported subset may be armed. Never consult steps, expected
    // edits, command lines or totals to construct any observation.
    const allowed = [
      'account',
      'workspace',
      'session',
      'binding',
      'connection',
      'width',
      'theme',
      'ime',
      'collision',
      'order'
    ]
    if (
      Object.keys(setup).some(k => !allowed.includes(k)) ||
      (setup.collision && !['ag', 'goal', 'compact'].includes(setup.collision))
    )
      hold()
    fixtureSHA = profileHash(JSON.stringify([plan.catalog, trial.setup]))
    instance = mount(locale, plan.catalog, trial.setup)
  }
  async function settle() {
    const active = ready()
    busy = true
    try {
      const next = await active.barrier()
      const state = active.read()
      const events = next.events.slice(prior?.events.length ?? 0)
      const edits = structuredClone(next.operations.slice(prior?.operations.length ?? 0))
      const totals = prior ? { ...prior.totals } : zero()
      for (const [key, , scope] of events) {
        assert.deepEqual(scope, next.scope, 'Request crossed a binding')
        totals[key]++
      }
      assert.deepEqual(totals, next.totals)
      assert.deepEqual(
        next.attempts.map(a => [a.key, a.payload, a.scope]),
        next.events.filter(([k]) => k !== 'denials')
      )
      assert.ok(edits.length <= 1, 'Unaccounted compound edit')
      const op = edits[0]
      const edit = op?.reference
        ? { event: op.event, accepted: op.accepted, reference: op.reference }
        : (op ?? null)
      if (op?.reference) {
        const old = new Set(lastState.occurrences.map(r => r.occurrenceId))
        const added = state.occurrences.filter(r => !old.has(r.occurrenceId))
        assert.deepEqual(
          added.map(semantic),
          op.accepted ? [op.reference] : [],
          'Dispatch and actual chip disagree'
        )
        if (op.accepted) op.occurrenceId = added[0].occurrenceId
      }
      const settled = !next.outstanding && !state.pending && ['plain', 'claimed'].includes(state.phase)
      const sample = {
        nativeCredit: false,
        synthetic: true,
        observedMeters,
        sequence: ++sequence,
        fixtureSHA,
        settled,
        scope: next.scope,
        state,
        events,
        totals,
        edit,
        edits,
        attempts: next.attempts,
        composition: active.takeComposition()
      }
      lastState = state
      prior = next
      unsampled = false
      return freeze(sample)
    } catch (error) {
      done = true
      active.close()
      throw error
    } finally {
      busy = false
    }
  }
  async function drain() {
    const active = ready()
    done = true
    try {
      if (!prior || prior.held || prior.outstanding) hold()
      const state = active.read()
      assert.ok(!state.pending && ['plain', 'claimed'].includes(state.phase))
      assert.deepEqual(await active.barrier(), prior, 'Late peer activity')
      assert.deepEqual(active.read(), lastState, 'Late editor activity')
      assert.ok(!unsampled, 'Late fixture gesture')
      active.close()
      assert.deepEqual(await active.barrier(), prior, 'Activity during disposal')
      return freeze({ sequence: sequence + 1, totals: prior.totals, events: [], settled: true })
    } finally {
      active.close()
    }
  }
  function controls() {
    if (!prior) hold()
    const active = ready()
    unsampled = true
    return active
  }
  return Object.freeze({
    prepare,
    settle,
    drain,
    input: text => controls().input(text),
    press: (key, ...extra) => (extra.length ? hold() : controls().press(key)),
    change: name => controls().change(name),
    gesture: (op, value) => controls().gesture(op, value),
    click: hold,
    product: hold,
    frame: hold,
    dispose() {
      done = true
      instance?.close()
    }
  })
}
