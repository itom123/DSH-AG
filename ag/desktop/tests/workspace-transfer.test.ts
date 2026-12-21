// Run the pinned client factories in a detached realm. No renderer, native
// picker, real storage, session provider or transport participates.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { createContext, Script } from 'node:vm'

const workbench = '../scripts/workbench-ui.mjs'
const overlay = '../scripts/ui-copy.mjs'
const { supportEntries } = await import(workbench)
const { heldComposer } = await import(overlay)
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
const zod = createRequire(import.meta.url)(join(stock, 'zod'))
function replace(text: string, match: string, value: string, count = 1) {
  assert.equal(text.split(match).length - 1, count, match)
  return text.split(match).join(value)
}
function part(text: string, a: string, b: string) {
  const start = text.indexOf(a)
  const end = text.indexOf(b, start + a.length)
  assert.ok(start >= 0 && end > start, a)
  return text.slice(start, end)
}
function stage(name: string) {
  const key = 'dsh-client-ui-' + name
  const code = readFileSync(join(stock, '@deepseek-ai', key, 'lib/client.js'), 'utf8')
  const [, pin, render] = supportEntries(replace).find(([id]: string[]) => id === key)
  assert.equal(createHash('sha256').update(code).digest('hex'), pin)
  return name === 'conversation' ? heldComposer(render(code)) : render(code)
}
const chat = stage('conversation')
const workspace = stage('workspace')
// Use the actual Zustand/Immer bridge. Its persistence subscriber catches
// setItem errors and leaves the writing instance ahead of a fresh hydration.
const frontend = readFileSync(
  join(stock, '@deepseek-ai/dsh-web-frontend/dist/assets/index-DhwETCdw.js'),
  'utf8'
)
assert.equal(
  createHash('sha256').update(frontend).digest('hex'),
  'fa5e7c3de1ce21db37cc95ab88214e12127ddd3f1a25dec898c1fa81a58df504'
)
const engine =
  'globalThis.engine=(()=>{const ' +
  part(frontend, 'zk={},Ok=e=>', ',Gk=Object.freeze') +
  ';return Wk.factory()})();'
const host = readFileSync(join(stock, '@deepseek-ai/dsh-client-ui-exec-host/lib/client.js'), 'utf8')
assert.equal(
  createHash('sha256').update(host).digest('hex'),
  '34ddf1049573b595245b0368b6c30ce0c1ad19bcec41f71df343ad7e375d31a9'
)
const layout = readFileSync(join(stock, '@deepseek-ai/dsh-client-ui-layout/lib/client.js'), 'utf8')
assert.equal(
  createHash('sha256').update(layout).digest('hex'),
  'd6648aaaf9cca96387c3b835c7fbd1d9eddcfe4751336b50b59597756023b9ec'
)
const program = [
  replace(host, 'return module.exports}', 'return {registerUi}}'),
  stage('input-trigger'),
  stage('skill'),
  part(layout, 'var LayoutController=class', ';const zh='),
  replace(
    chat,
    'return module.exports}',
    `return {
    InputHub, ConversationController, createConversationStore, readConversationDraft,
    serialize(attachmentIds){
      ${part(chat, 'const attachments=this.resolveDraftAttachments(attachmentIds);', 'const ownership={accepted:false,retiredUnobserved:false};')}
      return serializeAttachments()
    },
    remove(shell,conversation,id){
      return ({${part(chat, 'removeAttachment:id=>{if(shell.removeAttachment(id))', ',resolveDraftAttachments:ids=>')}}).removeAttachment(id)
    },
    prune(shell,conversation){
      const input=shell.snapshot,inputActions=shell.actions,attachments=conversation.resolveDraftAttachments(input.attachmentIds)
      ${part(chat, 'if(attachments.length!==input.attachmentIds.length)', '},[attachments,input?.attachmentIds,inputActions])')}
    },
    hero(props,sessionId,sessionWorkspace,moveDraft){
      const setPickerOpen=noop,setPendingWorkspaceId=noop
      return ({${part(chat, 'onPick:workspaceId=>{setPickerOpen(false);', ',onClose:()=>{setPickerOpen(false)}})')}}).onPick
    },
    writer(bindDraftPersistence,actions,inputActions){
      ${part(chat, 'const unbindDraftPersistence=bindDraftPersistence(actions.setDraft);', '},[inputActions]);')}
    },
    ports(ctx,inputHub,conversationStore){
      const sessions=ctx.sessions,workspaceNavigation=ctx.uiWorkspace
      const slots={registerFactory:x=>x},composerBlocks={storeFor:noop}
      ${part(chat, 'const shellInjected=', 'const registerConversationSession=')}
      return {...shellInjected,inject:registerConversationContent().inject}
    }
  }}`
  ),
  replace(
    workspace,
    'return module.exports}',
    `return {
    UiWorkspaceService,WorkspacePickFlow,deriveGroups,deriveFlat,sessionMemberIds,displayTitle,zh,en,
    rows(useSessions,workspaces,workspaceReady,archivedSessionIds,agHasDraft){
      ${part(workspace, 'const ' + (workspace.includes('const agList=useSessions') ? 'agList' : 'list') + '=useSessions(state=>state);', 'const storedWorkspaces=')}
      ${part(workspace, 'const currentRowId=currentRowSessionId(', 'const orderState=(0,react.useMemo)')}
      return list
    },
    ports(ctx,uiWorkspace,workspaces){
      const pickerFlowSource={},factoryFlowSource={}
      const sessions=ctx.sessions,openSession=id=>uiWorkspace.openSession(id),searchSessions=noop,requestSessionRename=noop,
        shortcutControls={},workspaceActionRequest={},browserFlowSource={},hostInfo={}
      ${part(workspace, 'const browserInjected=', 'ctx.slots.inject(\x60sidebar.workspaces\x60')}
      return {hero:pickerInjected(pickerFlowSource)(),other:pickerInjected(factoryFlowSource)(),sidebar:browserInjected()}
    }
  }}`
  )
].join(';\n')

type Port = Record<string, any>

// Stringified after TS stripping. Product callbacks and promise continuations
// share the VM deadline. A caught port failure remains latched outside it.
function exercise(g: Port, scenario: (f: Port) => Promise<void>) {
  const noop = () => {}
  const { charge, assert, zod, forbidden } = g
  const defer = () => {
    let resolve!: (value: any) => void, reject!: (reason: any) => void
    const promise = new Promise((ok, no) => {
      resolve = ok
      reject = no
    })
    return { promise, resolve, reject }
  }
  const saved = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, text: string) => {
      charge()
      saved.set(key, text)
    },
    removeItem: (key: string) => saved.delete(key)
  }
  const store = (value?: any) => {
    const listeners = new Set<() => void>()
    const set = (next: any) => {
      charge()
      value = next
      for (const f of listeners) f()
    }
    return {
      set,
      getSnapshot: () => value,
      subscribe(fn: () => void) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      update(fn: Function) {
        const next = { ...value }
        fn(next)
        set(next)
      }
    }
  }
  const defineStore = g.engine.defineStore
  const diagnostics: string[] = []
  let index = 0
  const effects: Function[] = []
  const jsx = (type: unknown, props: Port) => ({ type, props })
  const react: Port = {
    useRef: (current: unknown) => ({ current }),
    memo: (x: unknown) => x,
    useState: (initial: unknown) => [initial, noop],
    useEffect: noop,
    useLayoutEffect: (fn: Function) => {
      const off = fn()
      if (off) effects.push(off)
    },
    useMemo: (fn: Function) => fn(),
    useCallback: (fn: Function) => fn
  }
  const imports: Port = {
    '@deepseek-ai/cordis': {
      Service: class {
        ctx: Port
        constructor(ctx: Port, name: string) {
          this.ctx = ctx
          ctx[name] = this
        }
      }
    },
    '@deepseek-ai/dsh-client-store': { createSnapshotStore: g.engine.createSnapshotStore, defineStore },
    'react/jsx-runtime': { jsxs: jsx, jsx },
    react,
    zod
  }
  const modules: Port = {}
  const load = ({ id, factory }: Port) => {
    modules[id.split('-').at(-1)!] = factory((k: string) => imports[k] ?? {})
  }
  const window = { addEventListener: noop, removeEventListener: noop, __ModuleLoader__: { load } }
  Object.assign(g, {
    noop,
    localStorage,
    window,
    crypto: { getRandomValues: (v: Uint8Array) => v.fill(++index) },
    queueMicrotask: (fn: () => void) => {
      charge()
      void Promise.resolve().then(fn)
    },
    performance: { now: () => ++index },
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL: noop },
    setTimeout: () => {
      charge()
      return ++index
    },
    clearTimeout: noop,
    console: {
      error: (message: string) => {
        charge()
        if (!/^snapshot store 'dsh\.conversation\.[ACD]' (persistence|rehydration) failed:$/.test(message))
          forbidden()
        diagnostics.push(message)
      },
      warn: forbidden
    }
  })
  g.loadClients()
  const { conversation: c, workspace: w, LayoutController } = modules
  const bindings: Port = {},
    requests: Port[] = [],
    uploads: Port[] = [],
    notices: Port[] = [],
    creates: Port[] = []
  const items = [
    { workspaceId: 'WA', path: '/A', sessionIds: ['A'] },
    { workspaceId: 'WC', path: '/C', sessionIds: ['C'] }
  ]
  const workspaces = {
    list: store({ phase: 'ready', items, archivedSessionIds: [] }),
    create: () => {
      const d = defer()
      creates.push(d)
      return d.promise
    }
  }
  const list: Port = { ids: [], byId: {}, projectionsBySession: {}, phase: 'ready' }
  const sessions: Port = {
    sessionOf: (scope: Port) => scope.session,
    binding: (id: string) => bindings[id],
    list: store(list),
    subagentAddress: noop,
    retain: (id: string, { source }: Port) => {
      charge()
      const retained = list.byId[id].retainedBy
      retained[source] = (retained[source] ?? 0) + 1
      let live = true
      return {
        sessionId: id,
        binding: bindings[id],
        release() {
          assert.ok(live)
          live = false
          retained[source]--
        }
      }
    },
    create: async (req: Port) => {
      requests.push(req)
      if (!req.sessionId) items[1].sessionIds.push('D')
      return req.sessionId ?? 'D'
    },
    refreshProjections: async () => {}
  }
  const ctx: Port = {
    get: (key: string) => ctx[key],
    sessions,
    effect: (fn: Function) => fn(),
    contextMenus: {},
    shortcuts: {},
    locale: { bind: () => (key: string) => key },
    layout: new LayoutController({ selectPanel: noop }, () => true, store()),
    fileUpload: {
      uploadImage: (id: string, _file: unknown, _mime: string, _name: string, signal: AbortSignal) => {
        charge()
        const d = defer()
        uploads.push({ id, signal, ...d })
        return d.promise
      },
      upload: forbidden
    }
  }
  const hub = new c.InputHub(ctx, noop)
  const conversation = new c.ConversationController(ctx, {
    input: hub,
    blocks: { storeFor: () => store() },
    maxConcurrentFileUploads: store(4)
  })
  conversation.sendSession = forbidden
  function bind(id: string) {
    const summary = {
      id,
      sessionId: id,
      blank: id !== 'B',
      cwd: id === 'A' ? '/A' : '/C',
      subagent: null,
      removed: false,
      openState: 'open',
      retainedBy: {},
      updatedAt: 1
    }
    if (!list.ids.includes(id)) list.ids.push(id)
    list.byId[id] = summary
    const session = Object.assign(store(summary), { sessionId: id, projections: { faceOf: () => store() } })
    const edits = new Map()
    bindings[id] = {
      sessionId: id,
      session,
      eventSource: store({ entries: [] }),
      ctx: {
        session,
        effect: ctx.effect,
        get: ctx.get,
        inject: noop,
        on: (event: string, fn: Function) => {
          edits.set(event, fn)
          return noop
        },
        bail: (_: unknown, event: string, edit: Port) => edits.get(event)(edit)
      }
    }
  }
  for (const id of ['A', 'B', 'C', 'D']) bind(id)
  const skills = () => {
    Object.assign(ctx, {
      on: () => noop,
      inject: noop,
      plugin: (Service: new (ctx: Port) => Port) => new Service(ctx),
      slots: { inject: noop },
      uiConversation: { userText: { register: noop } },
      remote: {
        $on: () => noop,
        skills: {
          list: async () => ({ ok: true, value: { skills: [{ name: 'chart', modelInvocable: true }] } })
        }
      }
    })
    ctx.locale.register = () => noop
    sessions.scope = (id: string) => bindings[id].ctx
    sessions.using = (id: string, _opts: unknown, fn: Function) => fn({ binding: bindings[id] })
    modules.trigger.apply(ctx)
    modules.skill.apply(ctx)
  }
  const nav = (ctx.uiWorkspace = Object.assign(Object.create(w.UiWorkspaceService.prototype), {
    ctx,
    sessions,
    workspaces,
    selection: store({}),
    recentViews: { show: noop },
    lifetime: new AbortController(),
    connecting: new Map(),
    notify: (n: Port) => notices.push(n)
  }))
  nav.openSession('A')
  const storeHandle = c.createConversationStore()
  const ports = c.ports(ctx, hub, storeHandle)
  const picker = w.ports(ctx, nav, workspaces)
  const shell = (id: string) => hub.shell(id)
  const mount = (id: string) => {
    const s = shell(id)
    return c.writer(s.bindDraftPersistence.bind(s), storeHandle.create(id).actions, s.actions)
  }
  const current = () => nav.selection.getSnapshot().sessionId
  const pick = (id: string, ws = 'WC') => ports.openWorkspace(ws, ports.inject(id).moveDraft)
  const hero = (id: string) =>
    c.hero(
      { onWorkspaceSelected: ports.openWorkspace },
      id,
      items.find(w => w.sessionIds.includes(id)),
      ports.inject(id).moveDraft
    )
  const rows = (filter = 'default', ready = true) => {
    const archivedSessionIds = workspaces.list.getSnapshot().archivedSessionIds
    const projected = w.rows(
      (fn: Function) => fn(list),
      items,
      ready,
      archivedSessionIds,
      picker.sidebar.agHasDraft
    )
    const state = { archivedFilter: filter, pinnedSessionIds: [], archivedSessionIds }
    const group = w
      .deriveGroups(projected, items, state, new Map(), { expandedGroups: ['WC'] })
      .find((x: Port) => x.key === 'WC')
    const flat = w.deriveFlat(projected, w.sessionMemberIds(projected), state, new Map())
    const title = (row: Port, lang: string) => w.displayTitle(row, (key: string) => w[lang][key])
    return { group: group?.sessions ?? [], flat, title }
  }
  const flow = (surface = 'hero', existing = false) => {
    let owner!: Port
    const source = current()
    const calls: string[] = []
    const h = effects.length
    const menu = w.WorkspacePickFlow({
      ...picker[surface],
      t: (s: string) => s,
      open: true,
      useWorkspaces: (fn: Function) => fn(workspaces.list.getSnapshot()),
      useDirectoryFlow: () => true,
      renderDirectoryFlow: (value: Port) => {
        owner = value
      },
      onClose: noop,
      onPick: (id: string) => {
        calls.push(id)
        hero(source)(id)
      }
    }).props.children[0].props
    if (existing) menu.onSelect(menu.items[1].id)
    else {
      menu.onSelect(menu.footer[0].id)
      owner.onPicked('/C')
    }
    return { calls, menu, owner, leave: () => effects.splice(h).forEach(fn => fn()) }
  }
  const file = (id: string, kind = 'file', image = true) => {
    const ref = '@"/' + id + ' 1' + (kind === 'folder' ? '/' : '') + '"'
    const ids = image
      ? conversation
          .createDrafts(id, [{ name: id + '.png', type: 'image/png', size: 7 }], true)
          .map((a: Port) => a.id)
      : []
    assert.ok(
      shell(id).addFiles(
        kind ? [{ source: 'reference', ref, label: id, clipboardText: ref, appearance: kind }] : [],
        ids
      )
    )
    return ids[0]
  }
  const drain = async () => {
    for (let i = 0; i < 18; i++) await Promise.resolve()
  }
  const finish = (n: number, receiptId: string) => uploads[n].resolve({ ok: true, value: { receiptId } })
  const read = (id: string) => c.readConversationDraft(id)
  const draft = (id: string) => shell(id).draftSnapshot
  const ids = (id: string) => shell(id).snapshot.attachmentIds.join(',')
  const hydrated = (id: string) => storeHandle.create(id).getSnapshot().draft
  const expectFailure = (target = 'C') => {
    assert.equal(current(), 'A')
    assert.equal(list.byId[target].retainedBy.mainView, 0)
    assert.equal(draft(target).text, '')
    assert.equal(read(target).text, '')
    assert.equal(ids(target), '')
    assert.equal(notices.length, 1)
    assert.equal(notices[0].kind, 'createFailed')
    assert.equal(notices[0].message, 'draft.saveFailed')
    assert.match(w.en[notices[0].message], /draft/)
    assert.match(w.zh[notices[0].message], /草稿/)
  }
  const hosts = () => {
    const slots: Port = {}
    const choices: string[] = []
    modules.host.registerUi({
      effect: ctx.effect,
      locale: { register: noop },
      slots: {
        inject: (_: string, fn: Function) => fn(),
        register: (slot: Port) => (slots[slot.name] = slot)
      },
      remote: {
        execHostOption: {
          state: async () => ({ ok: true, value: { selection: null } }),
          setSelection: async (id: string, host: string, cwd: string) => {
            choices.push(id)
            return { ok: true, value: { host, cwd } }
          },
          listDirectories: forbidden,
          clearSelection: forbidden
        }
      }
    })
    return {
      choices,
      async ensure(id: string) {
        const face = slots['conversation.hero.options'].inject(id)
        face.ensure()
        await drain()
        return face
      },
      async choose(id: string, name: string) {
        const face = await this.ensure(id)
        await face.select(name, '/' + id)
      },
      current: (id: string) =>
        slots['conversation.session.panel.environment.row'].inject(id).hooks.execHost.getSnapshot().state
          .selection
    }
  }
  return scenario({
    forbidden,
    hydrated,
    expectFailure,
    hosts,
    diagnostics,
    localStorage,
    storeHandle,
    remove: (id: string, key: string) => c.remove(shell(id), conversation, key),
    prune: (id: string) => c.prune(shell(id), conversation),
    skills,
    c,
    w,
    ctx,
    nav,
    picker,
    shell,
    bind,
    read,
    draft,
    mount,
    pick,
    flow,
    file,
    finish,
    ids,
    current,
    drain,
    rows,
    hero,
    defer,
    items,
    list,
    sessions,
    workspaces,
    requests,
    creates,
    notices,
    uploads,
    conversation,
    saved,
    assert,
    store
  })
}
// Compile the pinned clients once. Each case still gets fresh globals,
// stores, editor state and a separate microtask queue.
const clients = new Script(
  engine +
    'globalThis.loadClients=()=>{const modulesHolder=window.__ModuleLoader__;' +
    program +
    '\n;modulesHolder.load({id:"LayoutController",factory:()=>LayoutController})};'
)
function check(name: string, scenario: (f: Port) => Promise<void>) {
  test(name, () => {
    let steps = 0,
      breached = false
    const sandbox: Port = {
      AbortController,
      AbortSignal,
      zod,
      assert,
      charge() {
        if (++steps > 1800) {
          breached = true
          throw Error('step budget')
        }
      },
      forbidden() {
        breached = true
        throw Error('unexpected port or send')
      }
    }
    const script =
      '(' + exercise + ')(globalThis,' + scenario + ').then(()=>globalThis.done=true,e=>globalThis.failure=e)'
    const context = createContext(sandbox, {
      microtaskMode: 'afterEvaluate',
      codeGeneration: { strings: false, wasm: false }
    })
    clients.runInContext(context, { timeout: 180 })
    new Script(script).runInContext(context, { timeout: 1200 })
    assert.equal(breached, false)
    if (sandbox.failure) throw sandbox.failure
    assert.equal(sandbox.done, true)
  })
}

// Regression cases
check('A store action can succeed while fresh DSH hydration still sees the previous draft', async f => {
  const writer = f.storeHandle.create('C')
  writer.actions.setDraft('before')
  const write = f.localStorage.setItem
  f.localStorage.setItem = () => {
    throw Error('quota')
  }
  writer.actions.setDraft('after')
  f.assert.equal(writer.getSnapshot().draft, 'after')
  f.assert.equal(f.hydrated('C'), 'before')
  f.assert.equal(f.read('C').text, 'before')
  f.assert.equal(f.diagnostics.length, 1)
  f.localStorage.setItem = write
  // Identical primitive assignments are not retried by Immer.
  writer.actions.setDraft('after')
  f.assert.equal(f.hydrated('C'), 'before')
  writer.actions.setDraft({ text: 'after', references: [] })
  f.assert.equal(f.hydrated('C').text, 'after')
})

check('Silent quota through mount leaves the file and text on A, including cold restart', async f => {
  const leave = f.mount('A')
  f.file('A', 'file', false)
  f.shell('A').paste('tail')
  const saved = f.read('A')
  const write = f.localStorage.setItem
  const units = (map: Map<string, string>) =>
    [...map].reduce((total, [k, v]) => total + k.length + v.length, 0)
  const limit = units(f.saved) + 1
  const refused: string[] = []
  f.localStorage.setItem = (key: string, value: string) => {
    if (units(new Map<string, string>(f.saved).set(key, value)) > limit) {
      refused.push(key)
      throw Error('quota')
    }
    write(key, value)
  }
  f.flow('hero', true)
  await f.drain()
  f.expectFailure()
  f.assert.deepEqual(f.read('A'), saved)
  f.assert.equal(f.draft('A').text, saved.text)
  f.assert.equal(f.uploads.length, 0)
  leave()
  f.nav.openSession('C')
  f.mount('C')()
  f.assert.deepEqual(refused, ['dsh.conversation.C', 'dsh.conversation.C'])
  f.assert.equal(f.diagnostics.length, 2)
  f.localStorage.setItem = write
  for (const id of ['A', 'C']) f.bind(id)
  f.assert.equal(f.draft('C').text, '')
  f.assert.equal(f.draft('A').text, saved.text)
  f.assert.equal(f.draft('A').references[0].appearance, 'file')
  f.nav.openSession('A')
  f.mount('A')
  await f.pick('A')
  f.assert.equal(f.current(), 'C')
  f.assert.deepEqual(f.read('C'), saved)
  f.assert.equal(f.hydrated('A').text, '')
})

check('A mounted store cannot resurrect a rejected draft on its next unrelated view change', async f => {
  const mounted = f.storeHandle.create('C')
  const off = f.c.writer(
    f.shell('C').bindDraftPersistence.bind(f.shell('C')),
    mounted.actions,
    f.shell('C').actions
  )
  f.mount('A')
  f.shell('A').setDraft('keep')
  const write = f.localStorage.setItem
  let failed = false
  f.localStorage.setItem = (key: string, value: string) => {
    if (!failed && key === 'dsh.conversation.C') {
      failed = true
      throw Error('quota')
    }
    write(key, value)
  }
  f.hero('A')('WC')
  await f.drain()
  f.assert.equal(f.diagnostics.length, 1)
  f.expectFailure()
  f.assert.equal(mounted.getSnapshot().draft.text, '')
  mounted.actions.setView('log')
  f.assert.equal(f.read('C').text, '')
  f.assert.equal(f.read('A').text, 'keep')
  await f.pick('A')
  off()
  const restored = f.storeHandle.create('C').getSnapshot()
  f.assert.equal(restored.view, 'log')
  f.assert.equal(restored.draft.text, 'keep')
})

check('A throwing bound writer never moves the upload, even after saving and then throwing', async f => {
  const leave = f.mount('A')
  const image = f.file('A')
  const saved = f.read('A')
  for (const after of [false, true]) {
    const writer = f.storeHandle.create('C').actions.setDraft
    const off = f.shell('C').bindDraftPersistence((value: Port) => {
      if (after) writer(value)
      if (value.text) throw Error('private details')
    })
    f.hero('A')('WC')
    await f.drain()
    off()
    f.expectFailure()
    f.notices.length = 0
    f.assert.deepEqual(f.read('A'), saved)
    f.assert.equal(f.ids('A'), image)
    f.assert.equal(f.uploads.length, 1)
    f.assert.equal(f.uploads[0].signal.aborted, false)
  }
  f.finish(0, 'A-only')
  await f.drain()
  f.assert.equal(f.conversation.fileUploads.getSnapshot()[image].receiptId, 'A-only')
  const payload = await f.c.serialize.call(f.conversation, f.shell('A').snapshot.attachmentIds)
  f.assert.deepEqual(payload, [{ type: 'file', receiptId: 'A-only' }])
  f.nav.openSession('C')
  const close = f.mount('C')
  const other = f.file('C', 'folder')
  f.finish(1, 'C-only')
  await f.drain()
  f.remove('A', image)
  f.shell('A').paste('a')
  f.shell('C').paste('c')
  close()
  leave()
  for (const id of ['A', 'C']) {
    f.mount(id)
    f.prune(id)
    f.assert.equal(f.read(id).text, f.draft(id).text)
  }
  f.assert.equal(f.ids('A'), '')
  f.assert.equal(f.ids('C'), other)
  f.assert.equal(f.conversation.fileUploads.getSnapshot()[other].receiptId, 'C-only')
  f.assert.equal(f.draft('C').references[0].appearance, 'folder')
  f.assert.equal(f.draft('A').references[0].appearance, 'file')
})

check(
  'Temporary writer exceptions, transient quota and an occupied identical draft keep distinct owners',
  async f => {
    const leave = f.mount('A')
    const image = f.file('A')
    const saved = f.read('A')
    leave()
    f.shell('C').setDraft(saved)
    f.mount('C')()
    const create = f.storeHandle.create
    const write = f.localStorage.setItem
    for (const fault of ['throw', 'quota']) {
      let hit = 0
      f.storeHandle.create = (id: string) => {
        const store = create(id)
        if (id === 'D' && fault === 'throw')
          store.actions.setDraft = () => {
            hit++
            throw Error('writer')
          }
        return store
      }
      f.localStorage.setItem = (key: string, value: string) => {
        if (fault === 'quota' && key === 'dsh.conversation.D' && ++hit === 1) throw Error('quota')
        write(key, value)
      }
      f.hero('A')('WC')
      await f.drain()
      f.assert.ok(hit)
      f.expectFailure('D')
      f.notices.length = 0
      f.assert.deepEqual(f.read('C'), saved)
      f.assert.deepEqual(f.read('A'), saved)
      f.assert.equal(f.ids('A'), image)
      f.assert.equal(f.uploads.length, 1)
    }
    f.finish(0, 'A-only')
    await f.drain()
    const payload = await f.c.serialize.call(f.conversation, f.shell('A').snapshot.attachmentIds)
    f.assert.deepEqual(payload, [{ type: 'file', receiptId: 'A-only' }])
    f.storeHandle.create = create
    f.localStorage.setItem = write
    await f.pick('A')
    f.assert.equal(f.current(), 'D')
    f.assert.equal(f.ids('D'), image)
    f.assert.deepEqual(f.read('D'), saved)
    f.assert.deepEqual(f.read('C'), saved)
    f.assert.equal(f.read('A').text, '')
  }
)

check('Source clear failures leave a single independent draft with A and no upload restart', async f => {
  const leave = f.mount('A')
  const image = f.file('A')
  const saved = f.read('A')
  leave()
  const write = f.localStorage.setItem
  for (const fault of ['quota', 'throw', 'after']) {
    const writer = f.storeHandle.create('A').actions.setDraft
    f.localStorage.setItem = (key: string, value: string) => {
      if (key === 'dsh.conversation.A' && fault === 'quota') throw Error('quota')
      write(key, value)
    }
    const off = f.shell('A').bindDraftPersistence((value: Port) => {
      if (fault !== 'throw') writer(value)
      if (fault !== 'quota') throw Error('private failure')
    })
    f.hero('A')('WC')
    await f.drain()
    off()
    f.expectFailure()
    f.notices.length = 0
    f.assert.deepEqual(f.read('A'), saved)
    f.assert.equal(f.ids('A'), image)
    f.assert.equal(f.draft('A').text, saved.text)
    f.assert.equal(f.uploads.length, 1)
    f.assert.equal(f.uploads[0].signal.aborted, false)
  }
})

check(
  'After a complete storage outage, any surviving copy stays visible and only A owns the upload',
  async f => {
    f.mount('A')
    const image = f.file('A')
    const before = f.read('A')
    const write = f.localStorage.setItem
    let blocked = false
    f.localStorage.setItem = (key: string, value: string) => {
      if (blocked) throw Error('unavailable')
      write(key, value)
      if (key === 'dsh.conversation.C') blocked = true
    }
    f.hero('A')('WC')
    await f.drain()
    f.assert.equal(f.current(), 'A')
    f.assert.equal(f.notices.length, 1)
    f.assert.match(f.w.en[f.notices[0].message], /copy/)
    f.assert.match(f.w.zh[f.notices[0].message], /副本/)
    for (const id of ['A', 'C']) {
      f.assert.deepEqual(f.read(id), before)
      f.assert.equal(f.draft(id).text, before.text)
    }
    f.assert.equal(f.ids('A'), image)
    f.assert.equal(f.ids('C'), '')
    f.assert.equal(f.uploads.length, 1)
    f.assert.equal(f.uploads[0].signal.aborted, false)
  }
)

check('Reentrant edits and late navigation win over a transfer and its cleanup', async f => {
  f.mount('A')
  const image = f.file('A')
  for (const event of ['select', 'A', 'C', 'same']) {
    const before = f.read('A')
    const writer = f.storeHandle.create('C').actions.setDraft
    let entered = false
    const off = f.shell('C').bindDraftPersistence((value: Port) => {
      writer(value)
      if (entered || !value.text) return
      entered = true
      if (event === 'select') f.nav.openSession('B')
      else if (event === 'same') {
        f.shell('C').setDraft('distinct')
        f.shell('C').setDraft(before)
      } else f.shell(event).setDraft('independent')
    })
    f.hero('A')('WC')
    await f.drain()
    f.assert.ok(entered)
    f.assert.equal(f.current(), event === 'select' ? 'B' : 'A', event)
    f.assert.equal(f.ids('A'), image)
    f.assert.equal(f.ids('C'), '')
    f.assert.equal(f.uploads.length, 1)
    f.assert.equal(f.read('A').text, event === 'A' ? 'independent' : before.text)
    const expected = event === 'same' ? before.text : event === 'C' ? 'independent' : ''
    f.assert.equal(f.draft('C').text, expected)
    f.assert.equal(f.read('C').text, expected)
    f.shell('C').setDraft('')
    off()
    f.nav.openSession('A')
  }
})

check('A failed cold read and a different saved reference cannot confirm a transfer by text', async f => {
  f.mount('A')
  const image = f.file('A')
  const original = f.read('A')
  const get = f.localStorage.getItem
  f.shell('C')
  f.localStorage.getItem = (key: string) => {
    if (key === 'dsh.conversation.C') throw Error('unavailable')
    return get(key)
  }
  f.hero('A')('WC')
  await f.drain()
  f.localStorage.getItem = get
  f.expectFailure()
  const off = f.shell('C').bindDraftPersistence((value: Port) => {
    f.storeHandle.create('C').actions.setDraft({ text: value.text, references: [] })
  })
  f.hero('A')('WC')
  await f.drain()
  off()
  f.assert.equal(f.current(), 'A')
  f.assert.equal(f.notices.length, 2)
  f.assert.equal(f.ids('A'), image)
  f.assert.equal(f.uploads.length, 1)
  f.assert.deepEqual(f.read('A'), original)
  f.assert.equal(f.draft('C').text, '')
  f.assert.equal(f.read('C').text, original.text)
  f.assert.equal(f.read('C').references.length, 0)
  // Even with a retained clean shell, a nonempty independent record owns C.
  await f.pick('A')
  f.assert.equal(f.current(), 'D')
  f.assert.deepEqual(f.read('D'), original)
  f.assert.equal(f.read('C').references.length, 0)
})

check('Even a first blank publication throwing cannot duplicate an image-only attachment', async f => {
  f.mount('A')
  const image = f.file('A', '')
  const off = f.shell('C').bindDraftPersistence(() => {
    throw Error('failed')
  })
  f.hero('A')('WC')
  await f.drain()
  off()
  f.expectFailure()
  f.assert.equal(f.ids('A'), image)
  f.assert.equal(f.uploads.length, 1)
  f.assert.equal(f.uploads[0].signal.aborted, false)
  await f.pick('A')
  f.assert.equal(f.ids('C'), image)
  f.assert.equal(f.ids('A'), '')
})

check('A host choice is scoped to its own session across failure, retry and later edits', async f => {
  const hosts = f.hosts()
  await hosts.choose('A', 'first')
  await hosts.choose('C', 'second')
  f.mount('A')
  const a = f.shell('A')
  a.paste('/rev')
  const claim = { name: 'review', token: '/review ', submit: f.forbidden }
  f.assert.ok(a.beginCommand(claim, { start: 0, end: 4, draftRev: a.snapshot.draftRev }))
  a.paste('x')
  f.assert.equal(a.snapshot.phase, 'claimed')
  const selected = a.snapshot
  const before = f.read('A')
  f.assert.equal(before.command.token, '/review ')
  const off = f.shell('C').bindDraftPersistence(() => {})
  f.hero('A')('WC')
  await f.drain()
  off()
  f.expectFailure()
  f.assert.deepEqual(f.read('A'), before)
  f.assert.equal(a.snapshot, selected)
  await f.pick('A')
  f.assert.equal(f.current(), 'C')
  f.assert.deepEqual(f.read('C'), before)
  f.assert.equal(f.shell('C').snapshot.phase, 'plain')
  f.assert.equal(f.shell('C').snapshot.claim, undefined)
  f.assert.equal(hosts.current('A').host, 'first')
  f.assert.equal(hosts.current('C').host, 'second')
  f.nav.openSession('A')
  a.setDraft('separate')
  await f.pick('A')
  f.assert.equal(f.current(), 'D')
  f.assert.equal(f.read('D').text, 'separate')
  await hosts.ensure('D')
  f.assert.equal(hosts.current('D'), null)
  f.assert.equal(hosts.choices.join(','), 'A,C')
})

check('Late creation after A to B cannot move the draft or start a second upload', async f => {
  const leave = f.mount('A')
  const incoming = f.file('A')
  const ui = f.flow()
  f.nav.openSession('B')
  ui.leave()
  leave()
  f.creates[0].resolve({ workspaceId: 'WC' })
  await f.drain()
  f.assert.equal(f.current(), 'B')
  f.assert.equal(f.ids('A'), incoming)
  f.assert.equal(f.read('A').references[0].appearance, 'file')
  f.assert.equal(f.uploads.length, 1)
  f.assert.equal(f.requests.length, 0)
})
check('Occupied blank gets a fresh destination, one image per owner and separate saved files', async f => {
  f.nav.openSession('C')
  const leave = f.mount('C')
  const old = f.file('C', 'folder')
  f.finish(0, 'old')
  await f.drain()
  leave()
  f.nav.openSession('A')
  f.mount('A')
  const incoming = f.file('A')
  f.finish(1, 'in')
  await f.drain()
  f.flow('hero', true)
  await f.drain()
  f.assert.equal(f.creates.length, 0)
  f.assert.equal(f.current(), 'D')
  f.assert.equal(f.read('C').references[0].appearance, 'folder')
  f.assert.equal(f.read('D').references[0].appearance, 'file')
  f.assert.equal(f.ids('C'), old)
  f.assert.equal(f.ids('D'), incoming)
  f.assert.equal(f.ids('A'), '')
  f.assert.equal(f.read('A').text, '')
  f.assert.equal(f.uploads.map((u: Port) => u.id).join(','), 'C,A,D')
  f.finish(2, 'new')
  await f.drain()
  const receipts = f.conversation.fileUploads.getSnapshot()
  f.assert.equal(receipts[old].receiptId, 'old')
  f.assert.equal(receipts[incoming].receiptId, 'new')
  f.assert.equal(f.requests[0].sessionId, 'C')
  f.assert.equal(f.requests[1].sessionId, undefined)
})

check(
  'An A-B-A return, pending replacement, panel change or picker teardown invalidates adoption',
  async f => {
    f.mount('A')
    f.shell('A').setDraft('mine')
    for (const reason of ['return', 'pending', 'panel', 'leave', 'life']) {
      const ui = f.flow(reason === 'panel' ? 'sidebar' : 'hero')
      if (reason === 'return') {
        f.nav.openSession('B')
        f.nav.openSession('A')
      }
      if (reason === 'pending') f.ctx.layout.beginNavigation()
      if (reason === 'panel') f.ctx.layout.selectPanel('settings')
      if (reason === 'leave') ui.leave()
      if (reason === 'life') f.nav.lifetime.abort()
      f.creates.at(-1).resolve({ workspaceId: 'WC' })
      await f.drain()
      f.assert.equal(ui.calls.length, 0, reason)
      f.assert.equal(f.requests.length, 0)
      f.assert.equal(f.read('A').text, 'mine')
    }
    f.assert.equal(f.picker.other.createWorkspace.agBegin, undefined)
  }
)
check(
  'Creation can fail and retry, then move once to an empty blank without duplicating a late image',
  async f => {
    const leave = f.mount('A')
    const image = f.file('A')
    const ui = f.flow()
    f.creates[0].reject(Error('no directory'))
    await f.drain()
    f.assert.equal(f.current(), 'A')
    f.assert.equal(f.ids('A'), image)
    ui.menu.onSelect(ui.menu.footer[0].id)
    ui.owner.onPicked('/C')
    ui.owner.onPicked('/C')
    f.assert.equal(f.creates.length, 2)
    leave()
    f.creates[1].resolve({ workspaceId: 'WC' })
    await f.drain()
    f.assert.equal(ui.calls.join(','), 'WC')
    f.assert.equal(f.current(), 'C')
    f.assert.equal(f.requests.length, 1)
    f.assert.equal(f.requests[0].sessionId, 'C')
    f.assert.equal(f.read('A').text, '')
    f.assert.equal(f.read('C').references.length, 1)
    f.assert.equal(f.ids('A'), '')
    f.assert.equal(f.ids('C'), image)
    f.assert.equal(f.uploads[0].signal.aborted, true)
    f.finish(1, 'C')
    f.finish(0, 'late')
    await f.drain()
    f.assert.equal(f.conversation.fileUploads.getSnapshot()[image].receiptId, 'C')
    f.assert.equal(f.uploads.length, 2)
  }
)
check('During either blank connection the original navigation loses to a new row', async f => {
  f.mount('A')
  f.file('A')
  for (const fresh of [false, true]) {
    const pending = f.defer()
    f.sessions.create = (req: Port) => (fresh && req.sessionId ? Promise.resolve('C') : pending.promise)
    if (fresh) f.shell('C').setDraft('occupied')
    const opening = f.pick('A')
    await f.drain()
    f.nav.openSession('B')
    pending.resolve(fresh ? 'D' : 'C')
    await opening
    f.assert.equal(f.current(), 'B')
    f.assert.equal(f.draft('A').references.length, 1)
    f.assert.equal(f.draft('C').text, fresh ? 'occupied' : '')
    f.assert.equal(f.uploads.length, 1)
    f.nav.openSession('A')
  }
})
check(
  'Empty source, named creation refusal, repeated collision and failed fresh creation leave owners intact',
  async f => {
    f.mount('C')
    f.shell('C').setDraft('pending')
    await f.pick('A')
    f.assert.equal(f.current(), 'C')
    f.assert.equal(f.requests.length, 1)
    f.nav.openSession('A')
    f.mount('A')
    const image = f.file('A')
    for (const result of ['fail', 'refuse', 'occupied']) {
      let calls = 0
      f.sessions.create = async (req: Port) => {
        calls++
        if (result === 'fail' || (!req.sessionId && result === 'refuse')) throw Error('no')
        return 'C'
      }
      let rejected = false
      try {
        await f.pick('A')
      } catch {
        rejected = true
      }
      f.assert.ok(rejected)
      f.assert.equal(calls, result === 'fail' ? 1 : 2)
      f.assert.equal(f.current(), 'A')
      f.assert.equal(f.ids('A'), image)
      f.assert.equal(f.draft('C').text, 'pending')
      f.assert.equal(f.uploads.length, 1)
      f.assert.equal(f.list.byId.C.retainedBy.mainView, 0)
    }
    f.assert.equal(f.notices.length, 3)
  }
)
check('Cold semantic drafts survive split, revisit, repeated choice and both writer lifetimes', async f => {
  f.saved.set(
    'dsh.conversation.C',
    JSON.stringify({
      draft: { text: '/goal x', references: [], command: { token: '/goal ' } },
      view: 'log',
      viewRequest: null
    })
  )
  f.mount('A')
  f.shell('A').setDraft({ text: 'review /goal', references: [], agHeldInline: [7] })
  f.hero('A')('WC')
  await f.drain()
  f.assert.equal(f.current(), 'D')
  f.assert.equal(f.draft('C').command.token, '/goal ')
  f.assert.equal(f.read('D').agHeldInline.join(','), '7')
  f.assert.equal(f.read('A').text, '')
  f.hero('D')('WC')
  await f.drain()
  f.assert.equal(f.current(), 'D')
  f.assert.equal(f.requests.length, 2)
  for (const id of ['C', 'D', 'C', 'D']) {
    const { group, flat, title } = f.rows()
    for (const rows of [group, flat.filter((r: Port) => r.blank)]) {
      f.assert.equal(rows.length, 2)
      f.assert.equal(rows.filter((r: Port) => title(r, 'en') === 'New Session').length, 1)
      const next = rows.find((r: Port) => r.id === id)
      f.assert.equal(title(next, 'en'), 'Unsent draft')
      f.assert.equal(title(next, 'zh'), '未发送的草稿')
    }
    f.picker.sidebar.open(id)
    f.assert.equal(f.current(), id)
    const leave = f.mount(id)
    leave()
  }
  for (const id of ['A', 'C', 'D']) f.bind(id)
  f.assert.equal(f.draft('A').text, '')
  f.assert.equal(f.draft('C').command.token, '/goal ')
  f.assert.equal(f.draft('D').text, 'review /goal')
  f.assert.equal(f.shell('D').agHeldInline.positions.join(','), '7')
  f.assert.equal(JSON.parse(f.saved.get('dsh.conversation.C')).view, 'log')
})
check(
  'An image-only sibling stays reachable. Clean, archived, foreign, removed and filtered blanks stay out',
  async f => {
    const old = f.file('C', '')
    f.mount('A')
    const incoming = f.file('A', '')
    await f.pick('A')
    f.assert.equal(f.current(), 'D')
    f.assert.equal(f.ids('C'), old)
    f.assert.equal(f.ids('D'), incoming)
    const shown = (filter = 'default', ready = true) => {
      const { group, flat } = f.rows(filter, ready)
      const ids = (a: Port[]) =>
        a
          .filter(s => s.blank)
          .map(s => s.id)
          .sort()
          .join(',')
      f.assert.equal(ids(group), ids(flat))
      return ids(group)
    }
    f.assert.equal(shown(), 'C,D')
    f.assert.equal(shown('only'), '')
    f.assert.equal(shown('default', false), 'D')
    f.workspaces.list.getSnapshot().archivedSessionIds = ['C']
    f.assert.equal(shown('show'), 'D')
    f.workspaces.list.getSnapshot().archivedSessionIds = []
    const c = f.list.byId.C
    for (const change of [
      { origin: 'subagent' },
      { origin: 'side' },
      { origin: 'rewind' },
      { removed: true },
      { cwd: '/foreign' }
    ]) {
      f.list.byId.C = { ...c, ...change }
      f.assert.equal(shown(), 'D')
    }
    f.list.byId.C = c
    f.items[0].sessionIds.push('C')
    f.assert.equal(shown(), 'D')
    f.items[0].sessionIds.pop()
    f.items[1].sessionIds = ['D']
    f.assert.equal(shown(), 'D')
    f.items[1].sessionIds = ['C', 'D']
    f.list.ids = f.list.ids.filter((id: string) => id !== 'C')
    f.assert.equal(shown(), 'D')
    f.list.ids.push('C')
    f.nav.openSession('C')
    f.assert.equal(shown(), 'C,D')
    f.nav.openSession('D')
    f.shell('C').removeAttachment(old)
    f.assert.equal(shown(), 'D')
    f.nav.openSession('B')
    f.assert.equal(shown(), '')
  }
)

check(
  'A live skill pick keeps its original controller and receipt across a collision and revisits',
  async f => {
    f.skills()
    f.nav.openSession('C')
    const leave = f.mount('C')
    f.file('C', '')
    f.finish(0, 'C')
    await f.drain()
    const shell = f.shell('C')
    const controller = f.ctx.inputTriggers.sessionOf(f.sessions.scope('C'))
    shell.paste('$chart')
    await f.drain()
    f.assert.equal(controller.menu.getSnapshot().open, true)
    controller.pick('skill', 0)
    const receipt = Symbol.for('ag.skill.pick')
    const before = shell.snapshot.occurrences[0]
    f.assert.ok(before[receipt] && controller.agCurrentSkill(before.ref, before[receipt]))
    leave()
    f.nav.openSession('A')
    f.mount('A')
    f.shell('A').setDraft('other')
    await f.pick('A')
    f.assert.equal(f.current(), 'D')
    f.nav.openSession('C')
    f.mount('C')
    const after = f.shell('C').snapshot.occurrences[0]
    f.assert.equal(after[receipt], before[receipt])
    f.assert.ok(controller.agCurrentSkill(after.ref, after[receipt]))
    f.assert.equal(f.read('C').references[0][receipt], undefined)
    f.assert.equal(f.draft('D').text, 'other')
  }
)

check(
  'Cold file reference alone prevents reuse, with no view or image hold. Empty cold drafts stay hidden',
  async f => {
    const ref = '@"/C 1/"'
    const saved = {
      text: ref,
      references: [
        {
          source: 'reference',
          appearance: 'folder',
          ref,
          clipboardText: ref,
          label: 'C/',
          offset: 0,
          length: ref.length
        }
      ]
    }
    f.saved.set('dsh.conversation.C', JSON.stringify({ draft: saved }))
    f.mount('A')
    f.shell('A').setDraft('from A')
    await f.pick('A')
    f.assert.equal(f.current(), 'D')
    f.assert.equal(f.read('C').references[0].appearance, 'folder')
    f.assert.equal(f.read('D').text, 'from A')
    f.bind('C')
    f.assert.equal(f.rows().group.length, 2)
    f.saved.set('dsh.conversation.C', JSON.stringify({ draft: { text: '', references: [] } }))
    f.assert.equal(f.rows().group.length, 1)
    f.saved.set('dsh.conversation.C', JSON.stringify({ draft: { text: 5, references: [] } }))
    f.assert.equal(f.rows().group.length, 1)
  }
)
check(
  'Repeat and reverse transfer leave one live draft and one saved draft, even with a mounted target',
  async f => {
    f.mount('A')
    f.mount('C')
    const image = f.file('A')
    for (const [from, to, ws] of [
      ['A', 'C', 'WC'],
      ['C', 'A', 'WA'],
      ['A', 'C', 'WC']
    ]) {
      await f.pick(from, ws)
      f.assert.equal(f.current(), to)
      f.assert.equal(f.ids(to), image)
      f.assert.equal(f.ids(from), '')
      f.assert.equal(f.read(to).references.length, 1)
      f.assert.equal(f.read(from).text, '')
      f.assert.equal(f.draft(to).references.length, 1)
      f.assert.equal(f.draft(from).text, '')
      f.hero(to)(ws)
      await f.drain()
      f.assert.equal(f.current(), to)
    }
    f.assert.equal(f.requests.length, 3)
    f.assert.equal(f.uploads.map((x: Port) => x.id).join(','), 'A,C,A,C')
    for (const i of [3, 2, 1, 0]) {
      f.finish(i, 'receipt' + i)
      await f.drain()
    }
    f.assert.equal(f.conversation.fileUploads.getSnapshot()[image].receiptId, 'receipt3')
  }
)
check(
  'Late target edits and provider-declined reuse are resolved against the retained final owner',
  async f => {
    f.mount('A')
    f.file('A', 'file', false)
    const pending = f.defer()
    const create = f.sessions.create
    f.sessions.create = (req: Port) => (req.sessionId ? pending.promise : create(req))
    const opening = f.pick('A')
    f.mount('C')
    f.shell('C').setDraft('newer')
    pending.resolve('C')
    await opening
    f.assert.equal(f.read('C').text, 'newer')
    f.assert.equal(f.read('D').references.length, 1)
    f.assert.equal(f.uploads.length, 0)
    f.nav.openSession('A')
    f.shell('A').setDraft('again')
    f.bind('E')
    let refreshed = ''
    f.sessions.create = async () => 'E'
    f.sessions.refreshProjections = async (id: string) => {
      refreshed = id
    }
    await f.pick('A')
    f.assert.equal(refreshed, 'C')
    f.assert.equal(f.current(), 'E')
    f.assert.equal(f.read('E').text, 'again')
    f.assert.equal(f.read('C').text, 'newer')
    f.assert.equal(f.read('D').references.length, 1)
  }
)

check('A frozen source stays with its submission and a frozen destination is never changed', async f => {
  f.mount('A')
  f.file('A')
  const a = f.shell('A'),
    c = f.shell('C')
  // Inject only the published phase. No admission or prompt is invoked.
  const idle = a.snapshot
  a.state.set({ ...idle, phase: 'sending' })
  await f.pick('A')
  f.assert.equal(f.draft('A').references.length, 1)
  f.assert.equal(f.draft('C').text, '')
  f.assert.equal(f.uploads.length, 1)
  a.state.set(idle)
  f.nav.openSession('A')
  c.state.set({ ...c.snapshot, phase: 'adjudicating' })
  await f.pick('A')
  f.assert.equal(f.current(), 'D')
  f.assert.equal(c.snapshot.phase, 'adjudicating')
  f.assert.equal(f.ids('C'), '')
  f.assert.equal(f.draft('D').references.length, 1)
})
check('A newer directory attempt supersedes a pending one even when the newer attempt fails', async f => {
  f.mount('A')
  f.file('A')
  const first = f.flow(),
    second = f.flow('sidebar')
  f.creates[1].reject(Error('declined'))
  await f.drain()
  f.creates[0].resolve({ workspaceId: 'WC' })
  await f.drain()
  f.assert.equal(first.calls.length + second.calls.length, 0)
  f.assert.equal(f.current(), 'A')
  f.assert.equal(f.read('A').references.length, 1)
  f.assert.equal(f.requests.length, 0)
  f.assert.equal(f.uploads.length, 1)
})

check('A missed autosave and failed clear leave the latest revision in C after restart', async f => {
  const leave = f.mount('A')
  f.shell('A').paste('alpha')
  const write = f.localStorage.setItem
  const refused: string[] = []
  f.localStorage.setItem = (key: string, value: string) => {
    if (key === 'dsh.conversation.A' && refused.length < 2) {
      refused.push(JSON.parse(value).draft.text)
      throw Error('unavailable')
    }
    write(key, value)
  }
  f.shell('A').paste(' revised')
  f.assert.equal(f.read('A').text, 'alpha')
  f.flow('hero', true)
  await f.drain()
  f.assert.deepEqual(refused, ['alpha revised', ''])
  f.assert.equal(f.current(), 'A')
  f.assert.equal(f.notices.length, 1)
  f.assert.equal(f.notices[0].message, 'draft.saveFailed')
  f.assert.equal(f.draft('A').text, 'alpha revised')
  f.assert.equal(f.draft('C').text, 'alpha revised')
  leave()
  for (const id of ['A', 'C']) f.bind(id)
  f.assert.equal(f.draft('A').text, 'alpha')
  f.assert.equal(f.draft('C').text, 'alpha revised')
})

check('Without a prior A record, a failed restoration cannot discard C', async f => {
  f.shell('A').setDraft('unsaved')
  f.shell('A').bindDraftPersistence(() => {
    throw Error('clear')
  })
  const write = f.localStorage.setItem
  f.localStorage.setItem = (key: string, value: string) => {
    if (key === 'dsh.conversation.A') throw Error('restore')
    write(key, value)
  }
  f.hero('A')('WC')
  await f.drain()
  f.assert.equal(f.current(), 'A')
  f.assert.equal(f.saved.has('dsh.conversation.A'), false)
  f.assert.equal(f.hydrated('C').text, 'unsaved')
  f.assert.equal(f.notices[0].message, 'draft.saveFailed')
})

check('An independent save of the same text without its file cannot replace C', async f => {
  const leave = f.mount('A')
  const image = f.file('A')
  const wanted = f.read('A')
  leave()
  const peer = f.storeHandle.create('A')
  f.shell('A').bindDraftPersistence(() => peer.actions.setDraft(wanted.text))
  f.hero('A')('WC')
  await f.drain()
  f.assert.equal(f.current(), 'A')
  f.assert.deepEqual(f.read('A'), { text: wanted.text, references: [] })
  f.assert.deepEqual(f.read('C'), wanted)
  f.assert.equal(f.ids('C'), '')
  f.assert.equal(f.ids('A'), image)
  f.assert.equal(f.uploads.length, 1)
  f.assert.equal(f.uploads[0].signal.aborted, false)
})

check('A target writer throwing after saving can hold the only durable refusal marks', async f => {
  const held = { text: 'review /goal', references: [], agHeldInline: [7] }
  f.storeHandle.create('A').actions.setDraft(held.text)
  f.shell('A').setDraft(held)
  const writer = f.storeHandle.create('C').actions.setDraft
  f.shell('C').bindDraftPersistence((draft: Port) => {
    writer(draft)
    if (draft.text) throw Error('after write')
  })
  f.hero('A')('WC')
  await f.drain()
  f.assert.equal(f.current(), 'A')
  f.assert.equal(f.read('A').agHeldInline, undefined)
  f.assert.equal(f.read('C').text, held.text)
  f.assert.equal(f.read('C').agHeldInline.join(','), '7')
  f.bind('C')
  f.assert.equal(f.shell('C').agHeldInline.positions.join(','), '7')
})
