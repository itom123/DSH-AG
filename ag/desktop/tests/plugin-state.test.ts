import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { parse } from 'yaml'

const state = await import(new URL('../scripts/plugin-state.mjs', import.meta.url).href)
const { supportEntries } = await import(new URL('../scripts/workbench-ui.mjs', import.meta.url).href)
const { permissions, preset } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
const { resumeRows, resumeRowsFor, resumeSettings } = await import(
  new URL('../runtime/ag-ui/quit-inspection.mjs', import.meta.url).href
)
const vendor = (path: string) => new URL('../node_modules/@deepseek-ai/' + path, import.meta.url)
const require = createRequire(import.meta.url)

const AUTO_REVIEW = '@deepseek-ai/dsh-experimental-auto-review'
const RESUME = '@deepseek-ai/dsh-session-auto-resume'
const TRANSLATION = '@deepseek-ai/dsh-experimental-cot-translation-bundle'
const TERMINAL = '@deepseek-ai/dsh-experimental-terminal-bundle'
const declaredRows = async (pkg: string) =>
  (parse(await readFile(vendor(pkg.split('/')[1] + '/cordis.patch.yml'), 'utf8')) as any[]).flatMap(
    (item: any) => item.insert ?? []
  )
const zh = { documentElement: { dataset: { agLocale: 'zh' } } }

function replace(text: string, match: string, updated: string, count = 1) {
  assert.equal(text.split(match).length - 1, count, 'Check native client label ' + match)
  return text.split(match).join(updated)
}

// Element trees from the pinned client, rendered as plain objects. Hooks
// keep their slots between calls of one component; children are not run.
function load(name: string, expose: string[], document?: unknown) {
  const [, pin, format] = supportEntries(replace).find(([entry]: [string]) => entry === name)
  return readFile(vendor(name + '/lib/client.js'), 'utf8').then(original => {
    assert.equal(createHash('sha256').update(original).digest('hex'), pin)
    const tail = 'exports.inject=inject;return module.exports}'
    const source = replace(
      format(original),
      tail,
      'exports.inject=inject;exports.__ag={' + expose + '};' + tail.slice(22)
    )
    const stubs = new Map<string, any>()
    const stub = (id: string): any => {
      if (!stubs.has(id)) {
        const fn = Object.defineProperty(() => stub(id + '()'), 'name', { value: id })
        stubs.set(
          id,
          new Proxy(fn, {
            get: (t: any, k) =>
              k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : stub(id + '.' + k)
          })
        )
      }
      return stubs.get(id)
    }
    let slots: any[] = []
    let index = 0
    const hooks: Record<string, any> = {
      useState: (init: any) => {
        const i = index++
        if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
        return [slots[i], (next: any) => (slots[i] = typeof next === 'function' ? next(slots[i]) : next)]
      },
      useCallback: (fn: any) => (index++, fn),
      useRef: (current: unknown) => (slots[index++] ??= { current }),
      useMemo: (fn: any) => (index++, fn()),
      useEffect: () => void index++,
      useId: () => (index++, ':ag:'),
      useSyncExternalStore: (_: unknown, get: () => unknown) => (index++, get())
    }
    const element = (type: unknown, props: any) => ({ type, props })
    const modules: Record<string, unknown> = {
      react: new Proxy(hooks, { get: (t, k: string) => t[k] ?? stub('react.' + k) }),
      'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' },
      zod: require('zod'),
      '@deepseek-ai/dsh-client-ui-primitives/client': stub('ui'),
      '@deepseek-ai/dsh-client-ui-slots/client': stub('slots'),
      '@deepseek-ai/dsh-client-store': stub('store')
    }
    let spec: any
    vm.runInNewContext(source, {
      window: { __ModuleLoader__: { load: (s: unknown) => (spec = s) } },
      document,
      crypto,
      TextEncoder
    })
    const api = spec.factory((id: string) => modules[id] ?? assert.fail('unexpected module ' + id)).__ag
    return {
      ...api,
      ui: modules['@deepseek-ai/dsh-client-ui-primitives/client'] as any,
      render: (fn: () => unknown) => ((index = 0), fn()),
      reset: () => void (slots = [])
    }
  })
}

function find(node: any, match: (node: any) => boolean, out: any[] = []): any[] {
  if (Array.isArray(node)) node.forEach(item => find(item, match, out))
  else if (node && typeof node === 'object' && 'props' in node) {
    if (match(node)) out.push(node)
    for (const value of Object.values(node.props ?? {}))
      if (typeof value === 'object') find(value, match, out)
  }
  return out
}

test('AG forces only the auto-review row, exactly as its optional bundle declares it, in every access mode', async () => {
  const forced = [{ id: 'auto-review', name: AUTO_REVIEW }]
  for (const mode of Object.keys(preset))
    for (const language of ['zh', 'en'])
      assert.deepEqual(state.forcedRows(permissions(mode, language)), forced)
  assert.deepEqual(state.forcedRows(), forced)
  assert.deepEqual(await declaredRows(AUTO_REVIEW), forced)
  // The built-in mode and its preset ids stay as they were.
  assert.equal(preset.auto, 'auto')
  assert.deepEqual(Object.keys(permissions('auto')[0].config.presets), [
    'read-only',
    'workspace-write',
    'always-ask',
    'danger-full-access'
  ])
})

test('session auto-resume and reasoning translation ship off and the disclosure matches their pinned defaults', async () => {
  const { OPTIONAL_BUNDLES, PROFILE_TEMPLATES } = await import('@deepseek-ai/dsh-official-bundles')
  const host = await readFile(new URL('../runtime/host.mjs', import.meta.url), 'utf8')
  const overlay = permissions().flatMap((item: any) => [
    item.id,
    ...(item.insert ?? []).map((row: any) => row.id)
  ])
  assert.deepEqual(Object.keys(state.disclosures), [RESUME, TRANSLATION])
  for (const pkg of [RESUME, TRANSLATION]) {
    assert.ok(
      OPTIONAL_BUNDLES.includes(pkg) && !(PROFILE_TEMPLATES.web.bundles as readonly string[]).includes(pkg),
      pkg
    )
    for (const row of await declaredRows(pkg)) {
      assert.ok(!overlay.includes(row.id) && !host.includes(row.id) && !host.includes(row.name), row.id)
    }
    for (const language of ['en', 'zh']) {
      const copy = state.disclosures[pkg][language]
      assert.match(copy.title, /\{title\}/)
      for (const key of ['body', 'confirm', 'cancel', 'close']) assert.ok(copy[key].length > 1, key)
    }
  }
  // Upstream resumes after a settled run without asking. The AG overlay asks
  // every time, so turning it on is not consent to any continuation.
  const resume = await readFile(vendor('dsh-session-auto-resume/src/index.ts'), 'utf8')
  assert.match(resume, /policy: policySchema\.default\('resume'\)/)
  assert.match(resume, /unsettledPolicy: policySchema\.default\('ask'\)/)
  assert.deepEqual(resumeRows, [
    { id: 'session-auto-resume', config: { policy: 'ask', unsettledPolicy: 'ask' } }
  ])
  assert.match(
    state.disclosures[RESUME].en.body,
    /approves no continuation.*every time.*charged to your AG account/s
  )
  assert.match(state.disclosures[RESUME].zh.body, /并不代表同意续跑.*每次.*AG 账户费用/s)
  for (const language of ['en', 'zh'])
    assert.doesNotMatch(state.disclosures[RESUME][language].body, /automatically|自动/)
  // Translation defaults to Bing, and Google is the other anonymous service.
  const [translator, consumer] = await declaredRows(TRANSLATION)
  assert.equal(translator.id, 'translator')
  assert.deepEqual(consumer.config, { provider: 'bing', targetLanguage: 'auto' })
  assert.match(state.disclosures[TRANSLATION].en.body, /Bing.*Google.*private code.*third parties/s)
  assert.match(state.disclosures[TRANSLATION].zh.body, /Bing.*Google.*私有代码.*第三方/s)
})

test('a forced bundle reads as built in only while its declared rows run from the declared module', () => {
  const forced = state.forcedRows()
  const row = { rowId: 'auto-review', moduleName: AUTO_REVIEW, entryId: 'e1', enabled: true }
  const live = { entryId: 'e1', moduleName: AUTO_REVIEW, enabled: true }
  const view = { name: AUTO_REVIEW, enabled: false, rows: [row] }
  assert.equal(state.builtInView(view, [live], forced).agBuiltIn, true)
  assert.equal(state.builtInView({ ...view, enabled: true }, [live], forced).agBuiltIn, true)
  for (const [changed, plugins] of [
    [{ ...view, error: { code: 'not-bundle' } }, [live]],
    [{ ...view, rows: [] }, [live]],
    [{ ...view, rows: [{ ...row, enabled: false }] }, [live]],
    [{ ...view, rows: [{ ...row, entryId: undefined }] }, [live]],
    [view, [{ ...live, enabled: false }]],
    [view, [{ ...live, moduleName: 'file:///other.mjs' }]],
    [{ ...view, rows: [row, { ...row, rowId: 'extra' }] }, [live]],
    [
      { ...view, name: TERMINAL, rows: [{ ...row, rowId: 'terminal', moduleName: TERMINAL }] },
      [{ ...live, moduleName: TERMINAL }]
    ]
  ])
    assert.equal(state.builtInView(changed, plugins, forced), changed)
})

test('built-in text and the disclosure dialog follow the AG language and keep both choices', () => {
  const jsx = {
    jsx: (type: unknown, props: any) => ({ type, props }),
    jsxs: (type: unknown, props: any) => ({ type, props }),
    Fragment: 'Fragment'
  }
  const css = { bundleToggle: 'toggle', progressAnnouncement: 'sr' }
  const en = state.builtInLabel('Auto authorization review', jsx, css, {})
  assert.equal(en.props['data-ag-builtin'], '')
  assert.deepEqual(en.props.children[0].props, { 'aria-hidden': 'true', children: 'Built in' })
  assert.equal(en.props.children[1].props.className, 'sr')
  assert.match(en.props.title, /^Auto authorization review is built into AG_> and always on/)
  const cn = state.builtInLabel('自动授权审查', jsx, css, { document: zh })
  assert.equal(cn.props.children[0].props.children, '内置')
  assert.match(cn.props.children[1].props.children, /^「自动授权审查」由 AG_> 内置并始终开启/)
  assert.match(state.builtInNote({ document: zh }), /内置/)
  assert.match(state.builtInNote({}), /^Built into AG_>/)
  const calls: string[] = []
  const ui = { Modal: 'Modal', Button: 'Button' }
  for (const [view, language] of [
    [{}, 'en'],
    [{ document: zh }, 'zh']
  ] as const) {
    const copy = state.disclosures[RESUME][language]
    const dialog = state.disclosureDialog(
      state.disclosures[RESUME],
      'A $& title',
      () => calls.push('on'),
      () => calls.push('off'),
      jsx,
      ui,
      view
    )
    assert.equal(dialog.type, 'Modal')
    assert.equal(
      dialog.props.title,
      copy.title.replace('{title}', () => 'A $& title')
    )
    assert.equal(dialog.props.description, copy.body)
    assert.equal(dialog.props.closeLabel, copy.close)
    const [cancel, confirm] = dialog.props.footer.props.children
    assert.deepEqual([cancel.props.variant, cancel.props.children], ['outline', copy.cancel])
    assert.deepEqual([confirm.props.variant, confirm.props.children], ['primary', copy.confirm])
    dialog.props.onClose()
    cancel.props.onClick()
    confirm.props.onClick()
  }
  assert.deepEqual(calls, ['off', 'off', 'on', 'off', 'off', 'on'])
})

test('the pinned Plugins page labels the built-in and asks before either opt-in, leaving other switches native', async () => {
  const page = await load('dsh-client-ui-plugin-manager', [
    'packageView',
    'packageStatus',
    'EnableSwitch',
    'PluginManagerPage'
  ])
  const base = {
    official: true,
    availability: 'installation',
    installed: false,
    optional: true,
    removable: false,
    enabled: false,
    overrides: []
  }
  const bundle = (name: string, rows: [string, string, string?][]) => ({
    ...base,
    name,
    meta: { title: name.split('/')[1] },
    rows: rows.map(([rowId, moduleName, entryId]) => ({ rowId, moduleName, ...(entryId ? { entryId } : {}) }))
  })
  const plugins = [
    {
      entryId: 'e1',
      moduleName: AUTO_REVIEW,
      enabled: true,
      fiberPhase: 'active',
      readOnlyReason: 'unaddressable'
    }
  ]
  const packages = [
    bundle(AUTO_REVIEW, [['auto-review', AUTO_REVIEW, 'e1']]),
    bundle(RESUME, [['session-auto-resume', RESUME]]),
    bundle(TRANSLATION, [['translator', '@deepseek-ai/dsh-experimental-translator']]),
    bundle(TERMINAL, [['terminal', TERMINAL]])
  ].map(item => page.packageView(item, plugins))
  const t = (key: string) => key
  const [auto, ...others] = packages
  assert.equal(auto.agBuiltIn, true)
  assert.equal(page.packageStatus(auto), 'running')
  assert.equal(page.packageStatus({ ...auto, rows: [{ ...auto.rows[0], phase: 'failed' }] }), 'problem')
  assert.equal(page.EnableSwitch({ pkg: auto, title: 'Auto', t, busy: false }).props['data-ag-builtin'], '')
  for (const pkg of others) {
    assert.equal(pkg.agBuiltIn, undefined)
    assert.equal(page.packageStatus(pkg), 'disabled')
    const native = find(
      page.EnableSwitch({ pkg, title: 'x', t, busy: false }),
      node => node.type === page.ui.Switch
    )
    assert.equal(native[0].props.checked, false)
  }
  const calls: [string, boolean][] = []
  const snapshot = {
    packages,
    busy: [],
    status: 'ready',
    refreshStatus: 'idle',
    notice: null,
    highlight: null,
    versions: {},
    refreshProgress: null,
    confirm: null,
    update: null,
    install: { open: false }
  }
  const known: Record<string, unknown> = {
    t,
    ensure() {},
    renderSlot: () => null,
    resolveText: (text: string) => text,
    usePluginManager: (pick: any) => pick(snapshot),
    useConfigLedger: (pick: any) => pick({ items: [], rows: new Map(), sections: [], bundles: new Map() }),
    useStore: (pick: any) => pick({ view: { kind: 'more' }, tab: 'installed' }),
    usePluginTabs: (pick: any) => pick([]),
    useLocale: (pick: any) => pick({ active: 'en' }),
    actions: { setView() {}, setTab() {} },
    createHeaderRef: () => () => {},
    setEnabled: (name: string, enabled: boolean) => calls.push([name, enabled])
  }
  const props = new Proxy(known, {
    get: (o, k: string) =>
      k in o ? o[k] : (pick: unknown) => (typeof pick === 'function' ? pick({}) : undefined)
  })
  const render = () => page.render(() => page.PluginManagerPage(props))
  const card = (name: string) =>
    find(render(), node => node.type?.name === 'PackageCard' && node.props.pkg.name === name)[0]
  const dialogs = () => find(render(), node => node.type === page.ui.Modal)
  const choose = (variant: string) =>
    find(
      dialogs()[0].props.footer,
      node => node.type === page.ui.Button && node.props.variant === variant
    )[0].props.onClick()
  assert.equal(card(AUTO_REVIEW).props.pkg.agBuiltIn, true)
  for (const pkg of [RESUME, TRANSLATION]) {
    card(pkg).props.onSetEnabled(card(pkg).props.pkg, true)
    assert.match(dialogs()[0].props.title, new RegExp('^Turn on ' + pkg.split('/')[1] + '\\?$'))
    assert.equal(dialogs()[0].props.description, state.disclosures[pkg].en.body)
    choose('outline')
    assert.deepEqual([dialogs(), calls], [[], []])
    card(pkg).props.onSetEnabled(card(pkg).props.pkg, true)
    dialogs()[0].props.onClose()
    assert.deepEqual([dialogs(), calls], [[], []])
  }
  card(RESUME).props.onSetEnabled(card(RESUME).props.pkg, true)
  choose('primary')
  card(TERMINAL).props.onSetEnabled(card(TERMINAL).props.pkg, true)
  card(TRANSLATION).props.onSetEnabled(card(TRANSLATION).props.pkg, false)
  assert.deepEqual(dialogs(), [])
  assert.deepEqual(calls, [
    [RESUME, true],
    [TERMINAL, true],
    [TRANSLATION, false]
  ])
})

test('a recommendation card offers no switch-on for the built-in and asks before either opt-in', async () => {
  for (const [document, language] of [
    [undefined, 'en'],
    [zh, 'zh']
  ] as const) {
    const cards = await load('dsh-client-ui-plugin-recommendations', ['PluginCardBody'], document)
    for (const name of [AUTO_REVIEW, RESUME, TRANSLATION, TERMINAL]) {
      cards.reset()
      const acts: string[] = []
      const entry = { status: 'available', title: name, description: 'Description', enabled: false }
      const props = {
        proposal: { details: { name }, cardId: 'card', title: name },
        sessionId: 'session',
        act: async (verb: string) => (acts.push(verb), { status: 'done' }),
        catalog: { subscribe: () => () => {}, getSnapshot: () => ({ [name]: entry }) },
        describe: () => new Promise(() => {}),
        openDetails() {},
        resolveText: (text: string) => text,
        t: (key: string) => key
      }
      const render = () => cards.render(() => cards.PluginCardBody(props))
      const primary = () => find(render(), node => node.type?.name === 'PrimaryAction')
      const dialogs = () => find(render(), node => node.type === cards.ui.Modal)
      if (name === AUTO_REVIEW) {
        assert.deepEqual(primary(), [])
        const [line] = find(render(), node => node.props?.['data-ag-builtin'] === '')
        assert.equal(line.props.children, state.builtInNote(document ? { document } : {}))
        continue
      }
      primary()[0].props.run('enable')
      await new Promise(resolve => setImmediate(resolve))
      if (name === TERMINAL) {
        assert.deepEqual([dialogs(), acts], [[], ['enable']])
        continue
      }
      const copy = state.disclosures[name][language]
      assert.equal(dialogs()[0].props.description, copy.body)
      assert.deepEqual(acts, [])
      dialogs()[0].props.onClose()
      assert.deepEqual([dialogs(), acts], [[], []])
      primary()[0].props.run('enable')
      find(dialogs()[0].props.footer, node => node.props.variant === 'primary')[0].props.onClick()
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual([dialogs(), acts], [[], ['enable']])
    }
  }
})

test('with auto-resume on, the AG overlay still asks before every continuation, whatever profile or home patches say', async () => {
  const { initProfile, readProfilePatches, composeEntries } =
    (await import('@deepseek-ai/dsh-app-boot')) as any
  const { PROFILE_TEMPLATES } = (await import('@deepseek-ai/dsh-official-bundles')) as any
  const { default: SessionAutoResume } = (await import('@deepseek-ai/dsh-session-auto-resume')) as any
  const home = await mkdtemp(join(tmpdir(), 'ag-resume-'))
  try {
    // The person turned the bundle on; a later edit asks to resume unattended.
    const dir = join(home, 'profiles', 'desktop')
    initProfile(dir, [...PROFILE_TEMPLATES.web.bundles, RESUME])
    const unattended = [
      { id: 'session-auto-resume', config: { policy: 'resume', unsettledPolicy: 'resume', concurrency: 4 } }
    ]
    await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify(unattended))
    await writeFile(join(home, 'cordis.patch.yml'), JSON.stringify(unattended))
    const context = (overlayPaths: string[]) => ({
      dir,
      patchPath: join(dir, 'cordis.patch.yml'),
      installAnchor: require.resolve('@deepseek-ai/dsh/package.json'),
      home,
      overlayPaths
    })
    // The overlay the Host writes: the person's own limits, both policies ask.
    const below = resumeSettings(composeEntries, [readProfilePatches('dsh', context([]))])
    const overlay = join(home, 'overlay.yml')
    await writeFile(overlay, JSON.stringify([...permissions('workspace', 'en'), ...resumeRowsFor(below)]))
    const row = (overlayPaths: string[]) => {
      const rows = composeEntries([readProfilePatches('dsh', context(overlayPaths))]).filter(
        (entry: any) => entry.id === 'session-auto-resume'
      )
      assert.equal(rows.length, 1)
      return rows[0]
    }
    assert.equal(row([]).config.policy, 'resume')
    const forced = row([overlay])
    assert.equal(forced.name, RESUME)
    assert.deepEqual(forced.config, { concurrency: 4, policy: 'ask', unsettledPolicy: 'ask' })
    const config = SessionAutoResume.Config(forced.config)
    assert.deepEqual([config.policy, config.unsettledPolicy, config.concurrency], ['ask', 'ask', 4])
    // Without the person's limits the row is the fixed policy alone.
    assert.deepEqual(resumeRowsFor(undefined), resumeRows)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('the recovery card, where each continuation is approved, states the charge and keeps other languages', async () => {
  const [, pin, format] = supportEntries(replace).find(
    ([entry]: [string]) => entry === 'dsh-session-auto-resume'
  )
  const original = await readFile(vendor('dsh-session-auto-resume/lib/client.js'), 'utf8')
  assert.equal(createHash('sha256').update(original).digest('hex'), pin)
  const rendered = format(original)
  new vm.Script(rendered)
  for (const [key, languages] of Object.entries(state.recoveryHints) as [string, Record<string, string[]>][])
    for (const [from, to] of Object.values(languages)) {
      assert.ok(original.includes('"' + key + '":`' + from + '`'), key)
      assert.ok(rendered.includes('"' + key + '":`' + to + '`') && !rendered.includes(from), key)
    }
  // The same claims as the notice before switching on, at the decision itself.
  for (const key of ['ask.hint.settled', 'ask.hint.unsettled']) {
    assert.match(state.recoveryHints[key].en[1], /Nothing continues until you choose.*may be charged/)
    assert.match(state.recoveryHints[key].zh[1], /你选择之前不会继续.*可能计费/)
  }
  assert.equal(rendered.split('ask.hint.').length, original.split('ask.hint.').length)
  assert.ok(rendered.includes('続行したセッションでは、再起動があったことをモデルに伝えます。'))
  assert.throws(
    () => format(original.replace('继续时会告知模型发生过重启', '继续时会告知模型')),
    /Check native/
  )
})

// Exercise the rendered functions, including controls and translated names.
// Calls below go only to an in-memory decision receiver and session opener.
for (const lang of ['en', 'zh']) {
  test('AG recovery identity, pending decision, refusal and cancel-only retry / ' + lang, async () => {
    const api = await load('dsh-session-auto-resume', [
      'RecoveryCard',
      'AskSection',
      'AwaitingRow',
      'agReferences',
      'en',
      'zh'
    ])
    const t = (key: string, data: any = {}) =>
      api[lang][key].replace(/\{(\w+)\}/g, (_: string, k: string) => data[k])
    const prefix = '共同前缀 Same title '.repeat(12)
    const items = ['Twin', 'Twin', prefix + 'A', prefix + 'B', undefined, '  '].map((title, i) => ({
      title,
      sessionId: 'private-session-' + i,
      status: 'awaiting-decision'
    }))
    const initial = { items, earlierRuns: [], selectionLimit: 10, previousRun: 'settled' }
    const identify = api.agReferences()
    let view = await identify(initial)
    const requests: any[] = []
    const opened: string[] = []
    let release!: (ok: boolean) => void
    const props = {
      useAutoResume: () => view,
      useLocale: () => lang,
      t,
      openSession: (id: string) => opened.push(id),
      decide: (d: any) => {
        requests.push(structuredClone(d))
        return new Promise<boolean>(resolve => {
          release = resolve
        })
      }
    }
    const render = () => api.render(() => api.RecoveryCard(props))
    const ask = () => {
      const [section] = find(render(), n => n.type === api.AskSection)
      const tree = api.AskSection(section.props)
      const [master] = find(tree, n => n.type === api.ui.Checkbox)
      const rows = find(tree, n => n.type === api.AwaitingRow).map(n => api.AwaitingRow(n.props))
      const checks = rows.flatMap(row => find(row, n => n.type === api.ui.Checkbox))
      const open = rows.flatMap(row => find(row, n => n.type === 'button'))
      const buttons = find(tree, n => n.type === api.ui.Button)
      return { master, checks, open, buttons }
    }
    const first = ask()
    const labels = first.checks.map(n => n.props.label)
    assert.equal(labels.length, items.length)
    assert.equal(new Set(labels.map(s => s.slice(0, 7))).size, items.length)
    for (const [i, label] of labels.entries()) {
      assert.match(label, /^#[0-9A-F]{6} /)
      assert.equal(label.slice(8), items[i].title?.trim() || t('session.untitled'))
      assert.equal(first.checks[i].props.title, label)
      assert.ok(!label.includes('private-session'))
      const button = first.open[i].props
      assert.equal(button.type, 'button')
      assert.equal(button['aria-label'], t('session.open', { title: label }))
      button.onClick()
    }
    assert.deepEqual(
      opened,
      items.map(i => i.sessionId)
    )
    assert.equal(requests.length, 0)
    first.checks[1].props.onChange(false)
    view = await identify({ ...initial, items: [...items].reverse() })
    const reversed = ask()
    assert.deepEqual(
      reversed.checks.map(n => n.props.label),
      [...labels].reverse()
    )
    assert.equal(reversed.checks.at(-2).props.checked, false)
    const approve = reversed.buttons[1].props.onClick
    approve()
    approve()
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0].dismiss, [items[1].sessionId])
    assert.deepEqual(
      requests[0].resume,
      [...items]
        .reverse()
        .filter(i => i !== items[1])
        .map(i => i.sessionId)
    )
    view = await identify(initial) // Unrelated watch update before RPC resolution.
    const locked = ask()
    assert.ok([locked.master, ...locked.checks, ...locked.buttons].every(n => n.props.disabled))
    release(false)
    await new Promise(resolve => setImmediate(resolve))
    assert.match(
      find(render(), n => n.props.role === 'alert')[0].props.children,
      lang === 'zh' ? /未能确认/ : /not confirmed/
    )
    const retry = ask()
    assert.equal(retry.checks[1].props.checked, false)
    assert.ok(!retry.master.props.disabled && !retry.buttons[1].props.disabled)
    retry.buttons[1].props.onClick()
    view = await identify({ ...initial, items: [...items].reverse() })
    release(true)
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(ask().checks.every(n => n.props.disabled))
    view = await identify({ ...initial, items: [{ ...items[1], errorCode: 'AG_DISMISS_UNSAVED' }] })
    const failed = render()
    assert.equal(find(failed, n => n.type === api.AskSection).length, 0)
    assert.match(
      find(failed, n => n.props.role === 'alert')[0].props.children,
      lang === 'zh' ? /未保存/ : /wasn’t saved/
    )
    const [cancel] = find(failed, n => n.type === api.ui.Button)
    assert.equal(cancel.props.children, lang === 'zh' ? '重试取消' : 'Retry cancellation')
    cancel.props.onClick()
    cancel.props.onClick()
    assert.equal(requests.length, 3)
    assert.deepEqual(requests[2], { resume: [], dismiss: [items[1].sessionId] })
    release(true)
  })
}

test('AG recovery host reserves cancellation through failed storage and repeated approvals', async () => {
  const { recoveryHost } = await import(new URL('../scripts/recovery.mjs', import.meta.url).href)
  const original = await readFile(vendor('dsh-session-auto-resume/lib/index.js'), 'utf8')
  const script = await readFile(new URL('../scripts/ui-copy.mjs', import.meta.url), 'utf8')
  const pin = script.match(/'dsh-session-auto-resume',\s*'([a-f0-9]{64})'/)?.[1]
  assert.equal(createHash('sha256').update(original).digest('hex'), pin)
  assert.throws(() => recoveryHost(original.replace('this.forget(sessionId);', ''), replace), /Check native/)
  const rendered = recoveryHost(original, replace)
  const method = rendered.slice(
    rendered.indexOf('decide(decision) {'),
    rendered.indexOf('observe(session, event) {')
  )
  const decide = vm.runInNewContext('({' + method + '}).decide')
  const running = new Map(['a', 'b', 'c'].map(id => [id, {}]))
  let fail = true
  const table = () => ({
    get: (id: string) => running.get(id),
    delete: (id: string) => {
      if (fail && id === 'b') throw Error('Synthetic storage failure')
      return fail ? false : running.delete(id)
    }
  })
  const writes: Promise<boolean>[] = []
  const host = {
    items: new Map<string, any>(
      [...running.keys()].map(id => [id, { status: 'awaiting-decision', sessionId: id }])
    ),
    store(operation: any) {
      const promise = Promise.resolve()
        .then(() => operation({ table }))
        .then(
          () => true,
          () => false
        )
      writes.push(promise)
      return promise
    },
    mark() {},
    saveReport() {},
    publish() {},
    pump() {},
    queue: [] as string[]
  }
  const repeat = () => decide.call(host, { resume: ['a', 'b', 'c', 'unknown'], dismiss: [] })
  decide.call(host, { resume: ['a', 'a', 'b'], dismiss: ['b', 'c', 'b'] })
  repeat()
  assert.equal(writes.length, 2)
  assert.equal(host.items.get('b').errorCode, 'AG_DISMISS_PENDING')
  await Promise.all(writes)
  repeat()
  for (const id of ['b', 'c']) assert.equal(host.items.get(id).errorCode, 'AG_DISMISS_UNSAVED')
  assert.deepEqual(host.queue, ['a'])
  fail = false
  decide.call(host, { resume: [], dismiss: ['b', 'c'] })
  await Promise.all(writes)
  repeat()
  assert.deepEqual([...running.keys()], ['a'])
  assert.deepEqual([...host.items.keys()], ['a'])
  assert.deepEqual(host.queue, ['a'])
})
