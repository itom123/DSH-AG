// Single-process offline fixture. AG_STOCK can name an existing node_modules.
// No browser, profile, subprocess, network, package or persistent store.
import assert from 'node:assert/strict'
import test from 'node:test'
import { disclosures } from '../../scripts/plugin-state.mjs'
import { wire, ui, clientFactory } from './plugin-wire.mjs'
const codex = '@deepseek-ai/dsh-subagent-codex'
const feishu = '@deepseek-ai/dsh-feishu'
const version = '0.3.0-rc.1'
const primary = 'http://127.0.0.1:1/default/'
const chosen = 'http://127.0.0.1:1/chosen/'
const ok = value => ({ ok: true, value })
const noop = () => {}
const co = clientFactory('connectors', 'ConnectorsTab,CustomServersController,CustomServersSection,zh,en')
const t =
  (module, lang) =>
  (key, values = {}) =>
    (module[lang][key] ?? key).replace(/{([^}]+)}/g, (_, k) => values[k] ?? '')
const render = el => el.type(el.props)
const text = el =>
  Array.isArray(el)
    ? el.map(text).join(' ')
    : typeof el === 'string'
      ? el
      : el?.props
        ? text(el.props.children)
        : ''
function find(tree, name, check = () => true) {
  if (Array.isArray(tree)) return tree.map(child => find(child, name, check)).find(Boolean)
  if (!tree?.props) return
  if ((tree.type.name ?? tree.type) === name && check(tree.props)) return tree
  return find(tree.props.children, name, check)
}
const action = (modal, variant) => find(modal.props.footer, 'Button', p => p.variant === variant).props
const flush = async () => {
  for (let i = 0; i < 112; i++) await Promise.resolve()
}

// Dialog ports below model RemoteResult. Exercise the actual gateway in
// both directions for the native lookups, installation and update calls.
function viaGateway(ports) {
  const manager = {
    registries: async () => ({ ...(await ports.registries?.())?.value })
  }
  for (const key of ['inspect', 'installBundle', 'listVersions', 'updateBundle']) {
    if (ports[key]) manager[key] = async (...args) => (await ports[key](...args)).value
  }
  return { ...ports, ...wire(manager) }
}

function session(options = {}) {
  const calls = [],
    bindings = [],
    writes = []
  const remote = {
    pluginRegistryProbe: { fastest: options.probe ?? (() => assert.fail('unexpected probe')) },
    pluginManager: viaGateway({
      registries: async () =>
        ok({ registry: primary, resolved: primary, fallbackRegistries: [], ...options.sources }),
      inspect: async (spec, args) => {
        const { registry } = args
        bindings.push(args)
        calls.push(['inspect', spec, registry])
        if (options.wait) await options.wait
        if (options.refusal)
          return ok({ status: 'refused', problem: 'invalid-spec', reason: options.refusal })
        return ok({
          kind: 'registry',
          status: 'accepted',
          bundle: true,
          name: feishu,
          version,
          registry,
          ...options.inspect
        })
      },
      installBundle: async (spec, args) => {
        const { registry, enabled, saveExact } = args
        bindings.push(args)
        calls.push(['add', spec, registry, enabled, saveExact])
        return ok(
          options.result ?? {
            application: 'restart-required',
            restartReason: 'no-hmr',
            bundle: spec.slice(0, spec.lastIndexOf('@')),
            version
          }
        )
      },
      removeBundle: async name => {
        calls.push(['remove', name])
        return ok({ application: 'applied' })
      },
      listVersions: async () => ok({ status: 'listed', registry: primary, installed: '1.0.0', versions: [] }),
      updateBundle: async (name, version, args) => {
        bindings.push(args)
        calls.push(['update', name, version, args.spec ?? args.registry])
        return ok(options.update ?? { step: 'install', result: { application: 'applied', enabled: false } })
      },
      setBundleEnabled: async (name, enabled) => {
        calls.push(['enable', name, enabled])
        return ok({ application: 'restart-required', restartReason: 'no-hmr' })
      }
    })
  }
  const view = options.native ? native : ui
  const ctrl = new view.PluginManagerController({ remote, configForms: { describe: () => ({}) }, get: noop })
  ctrl.load = noop
  ctrl.registryMemory = {
    getSnapshot: () => writes.at(-1) ?? options.memory ?? null,
    set: v => writes.push(v)
  }
  ctrl.patch({
    packages: [
      {
        name: codex,
        availability: 'missing',
        installed: false,
        rows: [],
        installTarget: { spec: codex + '@' + version, version }
      }
    ]
  })
  const face = ctrl.inject({}, {}, noop)
  const dialog = (lang = 'en', component = 'InstallDialog') => {
    const page = view.PluginManagerPage({
      ...face,
      t: t(ui, lang),
      actions: {},
      useStore: f => f({ tab: 'installed', view: { kind: 'list' } }),
      usePluginManager: f => f(ctrl.getSnapshot()),
      useDocumentPortal: () => 'Portal',
      useConfigLedger: () => ({ items: [], sections: [], rows: new Map(), bundles: new Map() }),
      usePluginTabs: () => [],
      useBundleDetails: noop,
      useLocale: () => lang,
      useConfigurations: noop,
      useClientSync: noop,
      renderSlot: noop,
      createHeaderRef: noop
    })
    return render(find(page, component))
  }
  function connector() {
    const tab = co.ConnectorsTab({
      t: t(co, 'en'),
      version,
      renderSlot: noop,
      install: face.installFrom,
      useLocale: () => 'en',
      agStatus: noop,
      useConnectors: () => ({ status: 'ready', connectors: { [feishu]: 'missing' }, busy: [] })
    })
    const row = render(find(tab, 'ConnectorRow', p => p.connector.packageName === feishu))
    find(row, 'Button').props.onClick()
  }
  return {
    calls,
    bindings,
    writes,
    ctrl,
    face,
    dialog,
    connector,
    more: () => face.setEnabled(codex, true)
  }
}
test('only the exact saved-switch refusal becomes a bilingual status', async () => {
  const message = 'the switch is saved and takes effect after DSH restarts'
  let result = { ok: false, error: { code: 'connectors/refused', message } }
  const controller = new co.CustomServersController({
    remote: { connectors: { setServerEnabled: async () => result, removeServer: async () => result } }
  })
  const face = controller.face()
  const section = lang =>
    co.CustomServersSection({
      ...face,
      t: t(co, lang),
      view: { kind: 'list' },
      useCustomServers: () => controller.store.getSnapshot()
    })
  face.setEnabled('fixture', false)
  await flush()
  for (const lang of ['en', 'zh']) {
    const status = find(section(lang), 'p', p => p.role === 'status')
    assert.ok(text(status).includes(lang === 'en' ? 'Restart AG_>' : '重启 AG_>'))
    assert.equal(
      find(section(lang), 'p', p => p.role === 'alert'),
      undefined
    )
  }
  face.remove('fixture')
  await flush()
  assert.ok(find(section('en'), 'p', p => p.role === 'alert'))
  result = { ok: false, error: { code: 'connectors/refused', message: message + ' (failed)' } }
  face.setEnabled('fixture', true)
  await flush()
  assert.ok(text(find(section('en'), 'p', p => p.role === 'alert')).includes('(failed)'))
})

const native = clientFactory('plugin-manager', 'PluginManagerController,PluginManagerPage', true)
const marked = chosen + '%2574oken%252fMARKER/'
const spec = feishu + '@' + version
const click = (modal, variant) => action(modal, variant).onClick()
async function openUpdate(s, git) {
  if (git) {
    s.ctrl.patch({ packages: [{ name: feishu, version: '1.0.0', enabled: false, update: 'git', rows: [] }] })
    s.face.openGitUpdate({ packageName: feishu, version: '2.0.0', spec: 'github:org/repo#' + 'b'.repeat(40) })
  } else {
    await s.ctrl.checkVersions(feishu)
    s.face.openUpdate(feishu, '2.0.0')
  }
  return s.dialog('en', 'UpdateDialog')
}

test('no new review between native manual Install, Discover confirm, connector or catalog action and add', async () => {
  for (const start of ['manual', 'discover', 'connector', 'more']) {
    async function run(native) {
      const s = session({ native, memory: { kind: 'custom', url: chosen } })
      if (start === 'manual') {
        s.face.openInstall()
        s.face.editInstallSpec(spec)
        await flush()
        assert.deepEqual(s.calls, [])
        click(s.dialog(), 'primary')
      } else if (start === 'discover') {
        s.face.installFrom({ spec, registry: primary, title: 'Fixture', version })
      } else s[start]()
      await flush()
      assert.equal(s.ctrl.getSnapshot().install.phase, 'done')
      assert.equal(s.calls.filter(([verb]) => verb === 'add').length, 1)
      assert.equal(s.calls.at(-1)[3], start === 'more')
      if (start === 'discover') assert.equal(s.writes.length, 0)
      for (const lang of ['en', 'zh']) {
        if (!native)
          assert.ok(
            text(s.dialog(lang)).includes(ui[lang][start === 'more' ? 'agPending' : 'agOff'].split('{')[0])
          )
      }
      if (start !== 'more') {
        await s.ctrl.enableInstalled()
        assert.equal(s.calls.at(-1)[0], 'enable')
        assert.equal(s.ctrl.getSnapshot().notice.kind, 'restart')
      }
      return JSON.parse(JSON.stringify([s.calls, s.bindings, s.writes]))
    }
    assert.deepEqual(await run(false), await run(true), start)
  }
})

test('a native catalog update still reaches add after removal, even for a labelled saved source', async () => {
  for (const url of [chosen, marked]) {
    for (const native of [false, true]) {
      const s = session({ native, memory: { kind: 'custom', url } })
      s.ctrl.patch({ packages: [{ ...s.ctrl.getSnapshot().packages[0], installed: true, enabled: true }] })
      s.face.update(codex)
      await flush()
      assert.deepEqual(s.calls, [
        ['remove', codex],
        ['add', codex + '@' + version, url, true, true]
      ])
      if (!native && url === marked) assert.deepEqual(s.writes, [])
    }
  }
})

test('registry and pinned Git confirmations wait for a decision, cancellation writes nothing', async () => {
  for (const git of [false, true]) {
    for (const native of [true, false]) {
      const s = session({ native })
      const dialog = await openUpdate(s, git)
      assert.equal(action(dialog, 'outline').children, ui.en.cancel)
      assert.equal(action(dialog, 'primary').children, ui.en.update)
      click(dialog, 'outline')
      assert.equal(s.ctrl.getSnapshot().update, null)
      assert.deepEqual(s.calls, [])
      click(await openUpdate(s, git), 'primary')
      await flush()
      assert.deepEqual(s.calls, [
        ['update', feishu, '2.0.0', git ? 'github:org/repo#' + 'b'.repeat(40) : primary]
      ])
      assert.deepEqual(
        Object.keys(s.bindings[0]).sort(),
        git ? ['requestId', 'spec'] : ['registry', 'requestId']
      )
      for (const lang of ['zh', 'en']) {
        if (!native) assert.ok(text(s.dialog(lang, 'UpdateDialog')).includes(ui[lang].agUpdatedOff))
      }
    }
  }
})

test('only explicit native build approval grants scripts on the install and update retries', async () => {
  const result = {
    application: 'failed',
    stage: 'install',
    pendingBuilds: ['sample-build'],
    error: { code: 'operation-error', diagnostic: 'blocked' },
    packageResult: { kind: 'build-blocked', exitCode: 1 }
  }
  for (const native of [true, false]) {
    for (const update of [true, false]) {
      const s = session({
        native,
        result,
        update: { step: 'install', result, restore: { application: 'applied' } }
      })
      if (update) click(await openUpdate(s, false), 'primary')
      else s.connector()
      await flush()
      assert.equal(s.bindings.at(-1).approvedBuilds, undefined)
      const before = s.calls.length
      const modal = s.dialog('en', update ? 'UpdateDialog' : 'InstallDialog')
      const approval = render(find(modal, 'BuildApproval'))
      assert.ok(text(approval).includes('sample-build'))
      assert.equal(s.calls.length, before)
      find(approval, 'Button').props.onClick()
      await flush()
      assert.equal(s.calls.length, before + 1)
      assert.deepEqual(s.bindings.at(-1).approvedBuilds, ['sample-build'])
    }
  }
})

test('private preferences, manual and transient values stay out of the saved editor and writes', async () => {
  for (const url of [marked, chosen + 'api_key/MARKER/', chosen + '?MARKER', 'https://MARKER@127.0.0.1:1/']) {
    const s = session({ memory: { kind: 'custom', url } })
    s.face.openInstall()
    await flush()
    s.face.toggleRegistryOptions()
    const editor = find(
      s.dialog(),
      'input',
      p => p.type === 'text' && p['aria-label'] === ui.en.registryCustom
    )
    assert.equal(editor.props.value, '')
    editor.props.onChange({ currentTarget: { value: url } })
    const live = find(s.dialog(), 'input', p => p.type === 'text' && p['aria-label'] === ui.en.registryCustom)
    assert.equal(live.props.value, url)
    s.face.editInstallSpec(spec)
    s.face.runInstall()
    await flush()
    assert.deepEqual(s.writes, [])
    assert.equal(s.calls.at(-1)[2], url)
    assert.doesNotMatch(text(s.dialog()), /MARKER/)
  }
})

test('diagnostics on inspect, install, lost reply and update do not expose a quoted address', async () => {
  const error = { code: 'operation-error', diagnostic: 'failed ' + marked }
  for (const options of [{ refusal: marked }, { result: { application: 'failed', error } }]) {
    const s = session(options)
    s.connector()
    await flush()
    for (const lang of ['en', 'zh']) assert.doesNotMatch(text(s.dialog(lang)), /MARKER/)
    s.ctrl.patchInstall({ phase: 'unconfirmed', failure: { reason: marked, uncertainty: 'result' } })
    assert.doesNotMatch(text(s.dialog()), /MARKER/)
  }
  const s = session({
    update: { step: 'install', result: { application: 'failed', error, packageResult: { output: marked } } }
  })
  click(await openUpdate(s, false), 'primary')
  await flush()
  s.ctrl.patch({ update: { ...s.ctrl.getSnapshot().update, outputOpen: true } })
  for (const lang of ['en', 'zh']) assert.doesNotMatch(text(s.dialog(lang, 'UpdateDialog')), /MARKER/)
})

test('both languages report a deferred recovery and avoid claiming a failed no-HMR add kept running', () => {
  for (const lang of ['en', 'zh']) {
    const update = {
      from: '1.0.0',
      to: '2.0.0',
      result: { step: 'install', result: { application: 'failed' } }
    }
    const kept = ui.outcomeOf(update, feishu, t(ui, lang))
    assert.match(kept.detail, /Check the installed version|请检查已安装的版本/)
    update.result.restore = { application: 'restart-required', restartReason: 'no-hmr' }
    const recovered = ui.outcomeOf(update, feishu, t(ui, lang))
    assert.match(recovered.detail, /Restart AG_>|重启 AG_>/)
    assert.ok(recovered.detail.includes(ui[lang].restartReasonNoHmr))
  }
})

test('stock manual probe waits, cancellation ignores the late inspection, ordinary saved choices still persist', async () => {
  for (const variant of [true, false]) {
    let finish
    const wait = new Promise(resolve => {
      finish = resolve
    })
    const s = session({ native: variant, wait, memory: { kind: 'custom', url: chosen } })
    s.face.openInstall()
    s.face.editInstallSpec(spec)
    s.face.runInstall()
    await flush()
    assert.deepEqual(s.calls, [['inspect', spec, chosen]])
    s.face.closeInstall()
    finish()
    await flush()
    assert.equal(s.calls.length, 1)
    assert.equal(s.writes[0].url, chosen)
  }
})

test('AG keeps built-in rows, optional disclosures and ordinary switches distinct', () => {
  const slots = []
  let index
  const view = clientFactory('plugin-manager', 'PluginManagerPage,packageView,EnableSwitch', false, {
    useState(initial) {
      const i = index++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [
        slots[i],
        v => {
          slots[i] = typeof v === 'function' ? v(slots[i]) : v
        }
      ]
    }
  })
  const auto = '@deepseek-ai/dsh-experimental-auto-review'
  const optional = Object.keys(disclosures)
  const packages = [auto, ...optional, feishu].map(name =>
    view.packageView(
      {
        name,
        official: true,
        availability: 'installation',
        installed: false,
        optional: true,
        enabled: false,
        rows: [{ rowId: name === auto ? 'auto-review' : name, moduleName: name, entryId: name }]
      },
      [{ entryId: auto, moduleName: auto, enabled: true, fiberPhase: 'active' }]
    )
  )
  assert.equal(view.EnableSwitch({ pkg: packages[0], title: 'Auto' }).props['data-ag-builtin'], '')
  const calls = []
  const props = new Proxy(
    {
      t: t(ui, 'en'),
      resolveText: v => v,
      ensure: noop,
      renderSlot: noop,
      createHeaderRef: () => noop,
      usePluginManager: pick =>
        pick({
          packages,
          status: 'ready',
          busy: [],
          notice: null,
          highlight: null,
          refreshStatus: 'idle',
          versions: {},
          refreshProgress: null,
          confirm: null,
          update: null,
          install: { open: false }
        }),
      useStore: pick => pick({ view: { kind: 'more' }, tab: 'installed' }),
      useConfigLedger: pick => pick({ items: [], rows: new Map(), bundles: new Map(), sections: [] }),
      usePluginTabs: pick => pick([]),
      useLocale: pick => pick({ active: 'en' }),
      actions: { setView: noop, setTab: noop },
      setEnabled: (...args) => calls.push(args)
    },
    { get: (o, k) => o[k] ?? (pick => (typeof pick === 'function' ? pick({}) : undefined)) }
  )
  const page = () => {
    index = 0
    return view.PluginManagerPage(props)
  }
  function toggle(name, enabled) {
    const card = find(page(), 'PackageCard', p => p.pkg.name === name)
    card.props.onSetEnabled(card.props.pkg, enabled)
  }
  for (const name of optional) {
    toggle(name, true)
    const dialog = find(page(), 'Modal')
    assert.equal(dialog.props.description, disclosures[name].en.body)
    click(dialog, 'outline')
    assert.equal(find(page(), 'Modal'), undefined)
  }
  assert.deepEqual(calls, [])
  toggle(optional[0], true)
  click(find(page(), 'Modal'), 'primary')
  toggle(feishu, true)
  toggle(optional[1], false)
  assert.deepEqual(calls, [
    [optional[0], true],
    [feishu, true],
    [optional[1], false]
  ])
})
