// Data only. No native admission is installed or requested by this suite.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Script } from 'node:vm'
import { digest, sha } from '../../scripts/origin-inputs.mjs'
import { coverage } from '../../scripts/origin-probe.mjs'
import { screenChecks, screenFrames } from '../../scripts/qa-screens.mjs'
import { needsChat, screenWitness, launchCount } from '../../scripts/qa-customer.mjs'
import policy from './playwright-policy.cjs'
import { composerMatrix } from './composer-matrix.mjs'
import { driveComposer, readComposer, zero, meters } from './composer-dsh.mjs'
import {
  checkComposerEntry,
  checkComposerExit,
  checkComposerRoutes,
  customerComposer
} from './customer-composer.mjs'

const plans = ['win32', 'darwin'].flatMap(platform =>
  ['en', 'zh'].map(locale => composerMatrix(platform, platform === 'win32' ? 'x64' : 'arm64', locale))
)
const [en, zh] = plans
const find = (plan, id, test = () => true) => plan.trials.find(t => t.id === id && test(t))
const names = plan => [...new Set(plan.trials.map(t => t.id))].sort()

// Scripted observations exercise traversal, input routing and accounting only.
// No actual editor, key event or implementation of the picker runs here.
// The independently authored wire/DOM discriminators below overwrite the
// script at specific boundaries. Never give the returned traces native credit.
function scripted(plan, alter = () => {}, late = () => {}) {
  let trial,
    position,
    view,
    scope,
    sequence = 0,
    totals = zero()
  const calls = []
  const deliver = (name, ...args) => {
    calls.push([name, ...args])
  }
  const route = (step, ops) => {
    const { op, value } = step
    if (op === 'inspect') return assert.deepEqual(ops, [])
    if (op === 'pick') {
      const last = ops.at(-1)
      if (['chevron', 'pointer'].includes(value.via)) {
        assert.equal(last[0], 'click')
        assert.ok(String(last[1]).includes('data-trigger-menu'))
      } else assert.deepEqual(last, ['press', value.via])
    } else if (op === 'type') assert.deepEqual(ops, [['input', value]])
    else if (op === 'submit' || op === 'key')
      assert.deepEqual(ops, [
        value.startsWith('Shift+') ? ['press', value.slice(6), ['shift']] : ['press', value]
      ])
    else if (op === 'breadcrumb') assert.equal(ops[0][0], 'click')
    else if (op === 'fixture') assert.deepEqual(ops, [['change', value]])
    else assert.deepEqual(ops, [['gesture', op, value]])
  }
  const context = {
    calls,
    prepare(index, catalog, setup) {
      trial = plan.trials[index]
      assert.deepEqual(catalog, plan.catalog)
      assert.deepEqual(setup, trial.setup)
      position = -1
      scope = { account: 'A', workspace: 'A', session: 'A', connection: 1, binding: 1 }
      if (setup.state === 'no-workspace')
        Object.assign(scope, { workspace: null, session: null, binding: null })
      view = null
    },
    input: text => deliver('input', text),
    click: target => deliver('click', target),
    press(...args) {
      if (args[0] === 'ArrowDown' && trial.steps[position]?.op === 'pick') {
        const rows = view.rows
        const next = (rows.findIndex(r => r.selected === 'true') + 1) % rows.length
        rows.forEach((r, i) => {
          r.selected = String(next === i)
        })
        view.activeId = rows[next].id
      }
      deliver('press', ...args)
    },
    change(name) {
      if (name === 'workspace') scope.workspace = 'B'
      if (name === 'session') scope.session = 'B'
      if (name === 'account') Object.assign(scope, { account: 'B', workspace: 'B', session: 'B' })
      if (['restart', 'reconnect', 'account', 'logout'].includes(name)) scope.connection++
      if (['session', 'restart', 'account', 'remount', 'remount-pending', 'replace-binding'].includes(name))
        scope.binding++
      if (name === 'logout')
        Object.assign(scope, { account: null, workspace: null, session: null, binding: null })
      deliver('change', name)
    },
    gesture: (...args) => deliver('gesture', ...args),
    product(callback) {
      assert.equal(callback, readComposer)
      return structuredClone(view)
    },
    settle() {
      const { setup } = trial
      const step = position < 0 ? { op: 'setup', expect: {}, events: [] } : trial.steps[position]
      if (position >= 0) route(step, calls.splice(0))
      const e = step.expect
      const state = {
        sessionId: 'session-' + scope.session,
        claim: null,
        references: [],
        attachments: [],
        draft: '',
        panel: null,
        pending: false,
        ...structuredClone(e)
      }
      if (e.suffix) state.draft = e.suffix
      if (e.sessionReference)
        state.references = [{ appearance: 'session', label: e.sessionReference, source: 'reference' }]
      const menu = e.menu ?? (e.active ? 'trigger' : 'closed')
      const popup = ['model', 'permission'].includes(menu)
      const trigger = menu === 'trigger'
      const lang = plan.locale
      let options =
        e.rows ??
        e.roster ??
        (e.fileOrder
          ? ['参考 资料/', 'abc.md', plan.catalog.A.files.at(-1), plan.catalog.A.title]
          : e.includes)
      if (!options) options = trigger || popup ? ['diagram', 'image', 'brief'] : []
      if (e.unchangedSelection) options = view.rows.map(r => r.name)
      const active = { last: options.length - 1, second: 1 }[e.active] ?? 0
      const rows = options.map((name, i) => {
        const source = popup
          ? 'popup'
          : (e.owner ??
            (trial.setup.collision === name
              ? 'skill'
              : plan.catalog.A.local.includes(name)
                ? 'ag-settings'
                : plan.catalog.A.skills.includes(name) || name === 'other'
                  ? 'skill'
                  : plan.catalog.A.commands.includes(name)
                    ? 'command'
                    : 'reference'))
        return {
          name,
          source,
          label: e.commandLabels?.[i] ?? name,
          description: e.descriptions?.[plan.catalog.A.local.indexOf(name)],
          id: 'dsh-slash-option-' + source + '-' + i,
          selected: String(active === i),
          inView: true
        }
      })
      view = {
        isolated: true,
        brand: true,
        scoped: true,
        platform: plan.platform,
        locale: lang,
        width: setup.width,
        theme: setup.theme,
        session: state.sessionId,
        cards: 1,
        inputs: 1,
        editable: true,
        text: state.draft,
        menu,
        lists: trigger || (popup && !state.pending) ? 1 : 0,
        searches: +popup,
        focus: e.focus ?? (popup ? 'search' : 'editor'),
        caret: e.caret ?? state.draft.length,
        hint: e.hint?.replace(/\s+/g, ' ') ?? '',
        readable: true,
        crumb: !!e.crumb,
        scrollable: !!e.scrollable,
        sections: e.sections ?? [],
        activeId: trigger ? (rows[active]?.id ?? null) : null,
        rows,
        suggestions: popup
          ? '/' + menu + (lang === 'zh' ? ' 匹配项' : ' matches')
          : lang === 'en'
            ? 'Trigger suggestions'
            : '触发候选建议',
        searchLabel: lang === 'en' ? 'Filter options' : '筛选选项',
        claims: state.claim ? [state.claim] : [],
        chips: state.references.map(r => [r.source, r.label])
      }
      const events = structuredClone(step.events)
      if (step.op === 'type' && step.value === '@') events.push(['files', 'list'], ['sessions', 'list'])
      if (step.op === 'type' && step.value === '$') events.push(['skills', 'list'])
      if (step.op === 'type' && step.value === '/') events.push(['commandsList', 'list'])
      if (step.op === 'pick' && step.value.name === menu && popup)
        events.push([menu === 'model' ? 'models' : 'permissions', 'list'])
      for (const event of events) event.push({ ...scope })
      for (const [key] of events) totals[key]++
      const edit =
        step.op === 'pick' && step.value.source === 'skill'
          ? {
              event: 'slash/input-insert-reference',
              accepted: true,
              reference: structuredClone(state.references.at(-1))
            }
          : null
      const sample = {
        scope: { ...scope },
        state,
        events,
        edit,
        totals: { ...totals },
        sequence: ++sequence,
        settled: true,
        fixtureSHA: digest([plan.catalog, setup])
      }
      if (step.op === 'ime')
        sample.composition = {
          trusted: true,
          language: 'zh',
          preedit: true,
          target: e.focus,
          ...(step.value === 'compositionend+Enter'
            ? { ended: true, elapsedMs: 3, key: 'Enter' }
            : { composing: true, key: step.value })
        }
      alter({ trial, position, step, view, sample })
      position++
      return sample
    },
    frame(file) {
      return { file, sha256: sha(file) }
    },
    drain() {
      const end = { sequence: ++sequence, totals, settled: true, events: [] }
      late(end)
      return end
    }
  }
  return context
}

test('standard screen, launch and activity boundaries are unchanged, ordinary and absent grants refuse', async () => {
  assert.equal(coverage(true).customerScreens.length, 11)
  assert.equal(new Set(screenChecks.flatMap(screenFrames)).size, 111)
  assert.equal(
    screenChecks.reduce((n, row) => n + launchCount(row.name), 0),
    26
  )
  assert.throws(() => needsChat('composer'))
  await assert.rejects(customerComposer(), /Unverified/)
  const witness = Object.freeze({ pins: Object.freeze({ customer: true, full: true, name: 'mark' }) })
  await assert.rejects(screenWitness.run(witness, customerComposer), /Unverified/)
  for (const args of [
    ['linux', 'x64', 'en'],
    ['darwin', 'x64', 'zh'],
    ['win32', 'arm64', 'en'],
    ['win32', 'x64', 'fr']
  ])
    assert.throws(() => composerMatrix(...args))
  assert.throws(() => {
    en.trials[0].steps[0].value = 'other'
  })
})

for (const plan of plans)
  test('scripted DSH controls, no native credit · ' + plan.platform + '/' + plan.locale, async t => {
    const result = await driveComposer(plan, scripted(plan))
    assert.equal(result.nativeCredit, false)
    assert.deepEqual(
      names(plan),
      Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0'))
    )
    assert.equal(result.trials, plan.trials.length)
    assert.equal(
      result.records.length,
      plan.trials.reduce((n, t) => n + 1 + t.steps.length, 0)
    )
    for (const key of [
      'files',
      'sessions',
      'skills',
      'commandsList',
      'prompts',
      'commands',
      'queries',
      'denials',
      'mutations',
      'intakes',
      'attachmentOffers',
      'downloads',
      'choices'
    ])
      assert.ok(result.totals[key] > 0, key)
    for (const key of [
      'attachments',
      'extraGeneration',
      'autoRounds',
      'modelCalls',
      'schedules',
      'firstRuns',
      'approvals',
      'activations',
      'charges',
      'external'
    ])
      assert.equal(result.totals[key], 0, key)
    assert.ok(!JSON.stringify(result).includes('Demo Folder'))
    const frames = result.records.filter(r => r.frame)
    assert.equal(new Set(frames.map(r => r.frame.file)).size, 20)
    t.diagnostic(
      JSON.stringify({
        simulated: true,
        route: [plan.platform, plan.arch, plan.locale],
        trials: result.trials,
        steps: result.records.length,
        planSHA: result.planSHA,
        totals: result.totals
      })
    )
  })

let stepRefusals = 0
async function refuse(plan, trial, at, change) {
  await assert.rejects(
    driveComposer(
      plan,
      scripted(plan, p => {
        if (p.position === at) change(p)
      }),
      trial.index
    ),
    new RegExp('case ' + trial.id + ' trial ' + trial.index + ' step ' + (at + 1) + ' failed')
  )
  stepRefusals++
}

test('every non-discovery meter trips at selection, including refused or compensated work', async () => {
  const trial = find(en, '05')
  for (const key of meters.slice(6))
    await refuse(en, trial, 1, ({ sample }) => {
      sample.events.push([key, 'unexpected', sample.scope])
      sample.totals[key]++
    })
  for (const change of [
    s => {
      delete s.totals.prompts
    },
    s => {
      s.totals.modelCalls--
    },
    s => {
      s.totals.charges++
    },
    s => {
      s.events.push(['files', 'list', s.scope])
      s.totals.files++
    },
    s => {
      s.scope.session = 'B'
    },
    s => {
      s.sequence--
    },
    s => {
      s.settled = false
    },
    s => {
      s.fixtureSHA = sha('wrong')
    }
  ])
    await refuse(en, trial, 1, ({ sample }) => change(sample))
  await assert.rejects(
    driveComposer(
      en,
      scripted(
        en,
        () => {},
        end => end.totals.extraGeneration++
      ),
      trial.index
    ),
    /late activity/
  )
})

test('one intended skill reference, exact wire text and no command on selection, collision or restart', async () => {
  const trial = find(en, '06')
  assert.deepEqual(trial.steps[1].expect.references, [
    { source: 'skill', label: '$reframe', ref: '/reframe', clipboardText: '$reframe' }
  ])
  assert.deepEqual(trial.steps.at(-1).events, [['prompts', '/reframe review 报告']])
  for (const bad of ['/brief review 报告', '$reframe review 报告', '/reframe /reframe review 报告'])
    await refuse(en, trial, 3, ({ sample }) => {
      sample.events[0][1] = bad
    })
  await refuse(en, trial, 1, ({ view, sample }) => {
    sample.state.references = []
    sample.state.draft = view.text = '/reframe '
    view.chips = []
  })
  await refuse(en, trial, 1, ({ sample }) => {
    sample.state.references[0].ref = '/brief'
  })
  await refuse(en, trial, 1, ({ sample }) => {
    sample.edit = { event: 'slash/input-insert-text', text: '/reframe ' }
  })
  await refuse(en, trial, 1, ({ sample }) => {
    sample.edit.accepted = false
  })
  await refuse(en, trial, 3, ({ sample }) => {
    sample.events[0][2].connection++
  })
  await refuse(en, trial, 0, ({ sample }) => {
    sample.state.winner = 'project'
  })
  for (const t of [
    find(en, '08'),
    find(en, '07', t => t.setup.rich && t.steps.some(a => a.value === 'restart'))
  ])
    await refuse(
      en,
      t,
      t.steps.findIndex(s => s.op === 'submit'),
      ({ sample }) => {
        sample.events = [['commands', '/goal review 报告', sample.scope]]
      }
    )
})

test('goal controls cannot silently become prompts, objectives, aliases or lost drafts', async () => {
  for (const plan of [en, zh])
    for (const token of ['/goal', '/目标'])
      for (const id of ['14', '15']) {
        const word = id === '14' ? 'status' : 'stop'
        const findGoal = (handler, via) =>
          find(
            plan,
            id,
            t =>
              t.setup.handler === handler &&
              (!via || t.setup.via === via) &&
              t.steps[0].value === token + ' ' + word
          )
        const normal = findGoal('native', 'typed')
        assert.deepEqual(
          normal.steps.at(-1).events,
          id === '14'
            ? [
                ['commands', '/goal'],
                ['queries', 'empty']
              ]
            : [['denials', 'stop']]
        )
        const missing = findGoal('no-controller')
        assert.deepEqual(missing.steps.at(-1).events, [['denials', id === '14' ? 'unavailable' : 'stop']])
        for (const t of [normal, missing, findGoal('native', 'attachment')])
          await refuse(plan, t, 1, ({ sample }) => {
            sample.events = [['prompts', token + ' ' + word, sample.scope]]
          })
        await refuse(plan, missing, 1, ({ sample, view }) => {
          sample.state.draft = view.text = ''
        })
        await refuse(plan, normal, 1, ({ sample }) => {
          sample.events.push(['mutations', 'create ' + word, sample.scope])
          sample.totals.mutations++
        })
        if (id === '15')
          await refuse(plan, normal, 1, ({ sample }) => {
            sample.state.notice = 'Paused'
          })
      }
})

test('stale binding, picker, IME, label, focus, caret and claim corruptions refuse', async () => {
  const t = find(zh, '01')
  for (const change of [
    v => {
      v.inputs = 2
    },
    v => {
      v.focus = 'outside'
    },
    v => {
      v.cards = 2
    },
    v => {
      v.theme = 'dark'
    },
    v => {
      v.locale = 'en'
    },
    v => {
      v.readable = false
    },
    v => {
      v.lists = 2
    },
    v => {
      v.activeId = null
    },
    v => {
      v.isolated = false
    },
    v => {
      v.scoped = false
    },
    v => {
      v.session = 'other'
    },
    v => {
      v.rows[1].selected = 'true'
    },
    v => {
      v.rows.reverse()
    }
  ])
    await refuse(zh, t, 1, ({ view }) => change(view))
  await refuse(zh, t, 0, ({ view }) => {
    view.hint = '@ 文件与会话'
  })
  await refuse(zh, find(zh, '10'), 0, ({ view }) => {
    view.rows[0].label = 'File'
  })
  await refuse(zh, find(zh, '03'), 0, ({ view }) => {
    view.caret--
  })
  await refuse(
    zh,
    find(zh, '02', t => t.steps.some(s => s.op === 'copy')),
    2,
    ({ sample }) => {
      sample.state.clipboard = '报告 乙.md'
    }
  )
  await refuse(
    zh,
    find(zh, '19', t => t.steps[0].value === '/permission'),
    2,
    ({ sample }) => {
      sample.events.push(['choices', 'workspace-write', sample.scope])
    }
  )
  await refuse(zh, find(zh, '19'), 1, ({ sample }) => {
    sample.composition.trusted = false
  })
  await refuse(
    zh,
    find(zh, '19', t => t.steps.at(-1).value === 'compositionend+Enter'),
    1,
    ({ sample }) => {
      sample.composition.elapsedMs = 100
    }
  )
  await refuse(
    zh,
    find(zh, '11', t => t.setup.lookup === 'pending'),
    4,
    ({ sample }) => {
      sample.state.savedClaim = null
    }
  )
  for (const name of ['workspace', 'reconnect', 'session', 'account', 'logout', 'replace-binding']) {
    const moved = find(en, '20', t => t.steps[1]?.value === name)
    await refuse(en, moved, 2, ({ sample }) => {
      sample.scope = { account: 'A', workspace: 'A', session: 'A', connection: 1, binding: 1 }
    })
  }
})

// Independent positive trace. Execute the production-shaped DOM reader against
// a tiny memory tree, with no access to matrix expectations from these controls.
test('native selector contract from a blind reference pick through a single prompt admission', async () => {
  const trial = find(en, '06')
  const scope = { account: 'A', workspace: 'A', session: 'A', connection: 1, binding: 1 }
  const totals = zero()
  let sequence = 0,
    fixtureSHA,
    edit = null,
    draft = '',
    references = [],
    events = [],
    picked = false
  const rowId = 'dsh-slash-option-skill-0'
  const node = (props = {}) => ({
    checkVisibility: () => true,
    getClientRects: () => [{}],
    closest: () => null,
    querySelectorAll: () => [],
    querySelector: () => null,
    hasAttribute: () => false,
    scrollWidth: 80,
    clientWidth: 80,
    getBoundingClientRect: () => ({ x: 5, y: 5, right: 100, bottom: 30, height: 25, width: 95 }),
    ...props
  })
  const row = node({
    id: rowId,
    children: [node({ innerText: 'reframe' }), node({ innerText: 'Installed' })],
    getAttribute: k => (k === 'aria-selected' ? 'true' : null)
  })
  const list = node({
    ariaLabel: 'Trigger suggestions',
    closest: q => (q === '[data-trigger-menu]' ? node() : null),
    getAttribute: k => (k === 'aria-activedescendant' ? rowId : null),
    querySelectorAll: q => (q === '[role=option]' ? [row] : [])
  })
  const chip = node({
    dataset: { composerChip: 'skill' },
    querySelector: q => (q === '[title]' ? { title: '$reframe' } : null)
  })
  const editor = node({
    isContentEditable: true,
    querySelectorAll: q => (q === '[data-composer-chip]' && picked ? [chip] : [])
  })
  const card = node({
    closest: q =>
      q === '[data-conversation-session]' ? { dataset: { conversationSession: 'fixture-A' } } : null,
    querySelector: q => (q === '[data-composer-overlay]' ? { contains: e => e === list } : null),
    querySelectorAll: q => (q === '[data-composer-input][role=textbox]' ? [editor] : [])
  })
  const document = {
    activeElement: editor,
    body: node({ innerText: 'AG_>' }),
    documentElement: { dataset: { agLocale: 'en' } },
    cookie: '',
    getSelection: () => null,
    querySelectorAll: q =>
      q === '[data-composer-card]'
        ? [card]
        : q === '[data-composer-overlay] [role=listbox]' && draft === '$refra'
          ? [list]
          : []
  }
  const invoke = new Script('(' + readComposer.toString() + ')()')
  const sent = []
  const controls = {
    prepare(index, catalog, setup) {
      fixtureSHA = digest([catalog, setup])
    },
    product(callback) {
      assert.equal(callback, readComposer)
      editor.innerText = draft
      return structuredClone(
        invoke.runInNewContext({
          document,
          innerWidth: 1250,
          innerHeight: 740,
          navigator: { platform: 'Win32' },
          window: { __AG_PRODUCT__: { platform: 'win32' }, dshDesktop: { protocolVersion: 1 } }
        })
      )
    },
    input(text) {
      draft += text
      if (!picked) {
        assert.equal(text, '$refra')
        events.push(['skills', 'list', scope])
        totals.skills++
      }
    },
    press(key) {
      assert.equal(key, 'Enter')
      if (!picked) {
        assert.equal(draft, '$refra')
        const reference = { source: 'skill', ref: '/reframe', label: '$reframe', clipboardText: '$reframe' }
        edit = { event: 'slash/input-insert-reference', accepted: true, reference }
        draft = reference.label + ' '
        references = [reference]
        picked = true
      } else {
        const text = draft.replace('$reframe', references[0].ref)
        sent.push(text)
        events.push(['prompts', text, scope])
        totals.prompts++
        draft = ''
        references = []
        picked = false
      }
    },
    frame: file => ({ file, sha256: sha(file) }),
    settle() {
      const sample = {
        scope,
        fixtureSHA,
        settled: true,
        sequence: ++sequence,
        events,
        totals: { ...totals },
        edit,
        state: {
          sessionId: 'fixture-A',
          draft,
          references,
          claim: null,
          attachments: [],
          panel: null,
          winner: 'installed'
        }
      }
      events = []
      edit = null
      return sample
    },
    drain: () => ({ sequence: ++sequence, totals, events: [], settled: true })
  }
  const result = await driveComposer(en, controls, trial.index)
  assert.deepEqual(sent, ['/reframe review 报告'])
  assert.deepEqual(result.totals, { ...zero(), skills: 1, prompts: 1 })
  assert.deepEqual(
    result.records.map(r => r.delta.prompts),
    [0, 0, 0, 0, 1]
  )
})

function evidence(plan) {
  const { platform, arch, locale } = plan
  const mac = platform === 'darwin'
  const origin = {
    platform,
    arch,
    locale,
    version: '0.8.0',
    built: 10,
    commit: '1'.repeat(40),
    tree: '2'.repeat(40),
    manifestSHA: sha('manifest'),
    buildSHA: sha(platform),
    asar: sha('asar'),
    main: sha('main'),
    review: sha('review'),
    node: sha('node'),
    runtime: sha('runtime'),
    shellSHA: mac ? sha('shell') : policy.winShell,
    plistSHA: mac ? sha('plist') : null,
    clientSHA: Object.fromEntries(
      ['input-trigger', 'reference', 'skill', 'commands', 'conversation'].map(k => [k, sha(k)])
    )
  }
  const issued = { challenge: sha('challenge'), at: 11 }
  const entry = {
    mode: 'customer-composer/1',
    customer: 'customer-asar/1',
    entry: 'app.asar/main/index.mjs',
    resource: (mac ? 'Contents/Resources/' : 'resources/') + 'app.asar/main/index.mjs',
    origin: structuredClone(origin),
    challenge: issued.challenge,
    issuedAt: 11,
    at: 17,
    profileSHA: sha('profile'),
    bootstrap: sha('bootstrap'),
    viewSHA: sha('view'),
    packaged: true,
    exactPage: true,
    identity: 'AG Desktop',
    inspector: false,
    isolated: true,
    contained: true,
    freshProfile: true,
    views: 1,
    protocol: 1,
    locale,
    platform,
    arch,
    entrySHA: origin.asar,
    mainSHA: origin.main,
    nodeSHA: origin.node,
    synthetic: true,
    guarded: true,
    review: false
  }
  const proof = {
    entrySHA: digest(entry),
    challenge: issued.challenge,
    observationSHA: sha('trace'),
    closed: 24,
    exit: 0,
    refused: 0,
    chat: 0,
    external: 0,
    fixtureClosed: true,
    cleaned: true,
    launches: [0, 1, 2].map(i => ({
      attempt: i + 1,
      at: 13 + i * 3,
      end: 15 + i * 3,
      journalSHA: sha('journal' + i),
      networkSHA: sha('net' + i),
      profileSHA: entry.profileSHA,
      entrySHA: origin.asar,
      mainSHA: origin.main,
      nodeSHA: origin.node,
      bootstrap: entry.bootstrap,
      authenticated: true,
      acknowledged: true,
      quit: true,
      shutdown: { code: 0, signal: null, drained: true, hosts: i ? 1 : 0 }
    }))
  }
  return { origin, entry, proof, issued }
}
test('data-only customer origin and exit discriminators on four routes', t => {
  let originRefusals = 0
  const check = ({ origin, entry, proof, issued }) => {
    checkComposerEntry(origin, entry, issued, 18)
    checkComposerExit(entry, sha('trace'), 20, proof, 25)
  }
  for (const plan of plans) {
    const candidate = evidence(plan)
    check(candidate)
    for (const field of Object.keys(candidate.entry)) {
      const copy = structuredClone(candidate)
      delete copy.entry[field]
      copy.proof.entrySHA = digest(copy.entry)
      assert.throws(() => check(copy), field)
      originRefusals++
    }
    for (const key of Object.keys(candidate.origin.clientSHA)) {
      const copy = structuredClone(candidate)
      copy.entry.origin.clientSHA[key] = sha('drift')
      copy.proof.entrySHA = digest(copy.entry)
      assert.throws(() => check(copy), key)
      originRefusals++
    }
    for (const change of [
      x => {
        x.entry.mainSHA = x.origin.review
      },
      x => {
        x.origin.review = x.origin.main
      },
      x => {
        x.issued.at = 14
      },
      x => {
        x.entry.freshProfile = false
      },
      x => {
        x.entry.inspector = true
      },
      x => {
        x.entry.entry = 'dist/main/review.mjs'
      },
      x => {
        x.proof.closed = 27
      },
      x => {
        x.proof.challenge = sha('old')
      },
      x => {
        x.proof.observationSHA = sha('other')
      },
      x => {
        x.proof.exit = 1
      },
      x => {
        x.proof.chat = 1
      },
      x => {
        x.proof.refused = 1
      },
      x => {
        x.proof.cleaned = false
      },
      x => {
        x.proof.launches.pop()
      },
      x => {
        x.proof.launches.reverse()
      },
      x => {
        x.proof.launches[1].journalSHA = x.proof.launches[0].journalSHA
      }
    ]) {
      const copy = structuredClone(candidate)
      change(copy)
      copy.proof.entrySHA = digest(copy.entry)
      assert.throws(() => check(copy))
      originRefusals++
    }
    for (const index of [0, 1, 2])
      for (const change of [
        l => {
          l.shutdown.code = 1
        },
        l => {
          l.shutdown.hosts++
        },
        l => {
          l.shutdown.drained = false
        },
        l => {
          l.shutdown.signal = 'other'
        },
        l => {
          l.entrySHA = sha('other')
        },
        l => {
          l.profileSHA = sha('other')
        },
        l => {
          l.authenticated = false
        },
        l => {
          l.acknowledged = false
        },
        l => {
          l.quit = false
        },
        l => {
          delete l.networkSHA
        },
        l => {
          delete l.journalSHA
        }
      ]) {
        const copy = structuredClone(candidate)
        change(copy.proof.launches[index])
        assert.throws(() => check(copy))
        originRefusals++
      }
  }
  const origins = plans.map(p => evidence(p).origin)
  assert.equal(checkComposerRoutes(origins).nativeCredit, false)
  assert.throws(() => checkComposerRoutes(origins.slice(1)))
  assert.throws(() => checkComposerRoutes([origins[0], ...origins.slice(0, 3)]))
  origins[2].commit = '3'.repeat(40)
  assert.throws(() => checkComposerRoutes(origins))
  t.diagnostic(JSON.stringify({ simulated: true, originRefusals, stepRefusals }))
})
