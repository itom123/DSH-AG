import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, realpath, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../runtime/native-safeguards/index.mjs'
import { admitWorkspace } from '../runtime/native-safeguards/ingress.mjs'
import { admitSelection } from '../runtime/native-safeguards/selection.mjs'
import { requireNativeRuntimeAdmission } from '../runtime/native-safeguards/admission.mjs'

// Authored only. Future assignment must provide isolated scratch. These are
// filesystem-policy/service tests and static caller assertions, not OS/native
// acceptance or a controller implementation.
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-workspace-r2-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = join(root, 'store'), work = join(root, 'work'), other = join(root, 'other')
  for (const p of [store, work, other]) await mkdir(p)
  const services = new Map(), handlers = new Map()
  let cwd = work, host
  const ctx = {
    get: key => services.get(key),
    provide: (key, value) => services.set(key, value),
    on: (event, fn) => { handlers.set(event, fn) },
    workingDirectory: { get: () => cwd, host: () => host }
  }
  apply(ctx, { protectedRoots: [store] })
  return { root, store, work, other, ctx, handlers, services,
    signal: new AbortController().signal, session: {},
    cwd: value => { cwd = value }, host: value => { host = value } }
}
const held = { code: 'AG_WORKSPACE_HELD' }
const source = path => readFile(new URL('../' + path, import.meta.url), 'utf8')

test('workspace-r2: main selection permits an existing sibling and refuses store overlap', async t => {
  const f = await fixture(t)
  assert.equal(await admitSelection([f.store], f.work, f.signal), f.work)
  for (const p of [f.store, f.root]) await assert.rejects(admitSelection([f.store], p, f.signal), held)
})
test('workspace-r2: missing main policy and missing directories remain closed', async t => {
  const f = await fixture(t)
  await assert.rejects(admitSelection(undefined, f.work, f.signal), held)
  await assert.rejects(admitSelection([], f.work, f.signal), held)
  await assert.rejects(admitSelection([f.store], join(f.root, 'absent'), f.signal))
})
test('workspace-r2: absent runtime service refuses before a caller continuation', async () => {
  let continued = 0
  await assert.rejects((async () => {
    await admitWorkspace({ get: () => undefined }, '/work', new AbortController().signal)
    continued++
  })(), held)
  assert.equal(continued, 0)
})
test('workspace-r2: runtime policy replacement during inspection invalidates admission', async t => {
  const f = await fixture(t), original = f.services.get('agWorkspaceAdmission')
  f.services.set('agWorkspaceAdmission', { identity: Symbol('replacement'), check: async (p, s) => {
    const result = await original.check(p, s)
    f.services.set('agWorkspaceAdmission', original)
    return result
  } })
  await assert.rejects(admitWorkspace(f.ctx, f.work, f.signal), held)
})
test('workspace-r2: stable Host identity permits contextual service wrappers', async t => {
  const f = await fixture(t), policy = f.services.get('agWorkspaceAdmission')
  const ctx = { ...f.ctx, get: key => key === 'agWorkspaceAdmission' ? { ...policy } : f.ctx.get(key) }
  assert.notEqual(ctx.get('agWorkspaceAdmission'), ctx.get('agWorkspaceAdmission'))
  assert.equal(await admitWorkspace(ctx, f.work, f.signal, f.session), f.work)
})
test('workspace-r2: moved or remotely rebound sessions cannot complete an in-flight check', async t => {
  for (const remote of [false, true]) {
    const f = await fixture(t), original = f.services.get('agWorkspaceAdmission')
    f.services.set('agWorkspaceAdmission', { identity: Symbol('moving'), check: async (p, s) => {
      const result = await original.check(p, s)
      if (remote) f.host({ id: 'remote' }); else f.cwd(f.other)
      return result
    } })
    await assert.rejects(admitWorkspace(f.ctx, f.work, f.signal, f.session), held)
  }
})
test('workspace-r2: pre-existing remote execution is refused before policy inspection', async t => {
  const f = await fixture(t)
  f.host({ id: 'remote' })
  let checks = 0
  f.services.set('agWorkspaceAdmission', { identity: Symbol('remote'), check: () => { checks++; return f.work } })
  await assert.rejects(admitWorkspace(f.ctx, f.work, f.signal, f.session), held)
  assert.equal(checks, 0)
})
test('workspace-r2: disposed Host policy refuses even a retained service object', async t => {
  const f = await fixture(t), policy = f.services.get('agWorkspaceAdmission')
  f.handlers.get('dispose')()
  await assert.rejects(policy.check(f.work, f.signal), held)
  await assert.rejects(admitWorkspace(f.ctx, f.work, f.signal), held)
})
test('workspace-r2: background pre-step checks real cwd before continuing exactly once', async t => {
  const f = await fixture(t)
  let calls = 0
  const value = await f.handlers.get('agent/pre-step')({ agent: { session: f.session }, signal: f.signal }, () => ++calls)
  assert.equal(value, 1)
  assert.equal(calls, 1)
})
test('workspace-r2: protected or remote background cwd never reaches a step', async t => {
  const f = await fixture(t)
  let calls = 0
  const invoke = () => f.handlers.get('agent/pre-step')({ agent: { session: f.session }, signal: f.signal }, () => ++calls)
  f.cwd(f.store)
  await assert.rejects(invoke(), held)
  f.cwd(f.work); f.host({ id: 'remote' })
  await assert.rejects(invoke(), held)
  assert.equal(calls, 0)
})
test('workspace-r2: local switch checks both current and target before continuation', async t => {
  const f = await fixture(t)
  let calls = 0
  const invoke = path => f.handlers.get('working-directory/access')({ agent: { session: f.session }, path, signal: f.signal }, () => ++calls)
  assert.equal(await invoke('../other').catch(error => error.code), 'AG_WORKSPACE_HELD')
  assert.equal(await invoke(f.other), 1)
  await assert.rejects(invoke(f.store), held)
  f.cwd(f.store)
  await assert.rejects(invoke(f.other), held)
  assert.equal(calls, 1)
})
test('workspace-r2: missing current restore cannot fall back or switch unchecked', async t => {
  const f = await fixture(t)
  f.cwd(join(f.root, 'absent'))
  let calls = 0
  for (const path of [null, f.other]) await assert.rejects(f.handlers.get('working-directory/access')({
    agent: { session: f.session }, path, signal: f.signal
  }, () => ++calls))
  assert.equal(calls, 0)
})
test('workspace-r2: pre-aborted admission does not query the Host service', async () => {
  const control = new AbortController(); control.abort(Error('test abort'))
  let queries = 0
  await assert.rejects(admitWorkspace({ get: () => { queries++ } }, '/work', control.signal), /test abort/)
  assert.equal(queries, 0)
})
test('workspace-r2: a malformed policy result cannot admit a different path', async t => {
  const f = await fixture(t)
  f.services.set('agWorkspaceAdmission', { identity: Symbol('malformed'), check: async () => f.other })
  await assert.rejects(admitWorkspace(f.ctx, f.work, f.signal), held)
})
test('workspace-r2: direct import and AG child callers contain mandatory pre-side-effect checks', async () => {
  const imported = await source('runtime/ag-ui/import-session.mjs')
  const body = imported.slice(imported.indexOf('export async function importSession('))
  assert.ok(body.indexOf('await admitWorkspace(ctx, path, signal)') < body.indexOf("ctx.get('sessionPersistence')"))
  for (const operation of ['ctx.sessionData.create(', 'ctx.agents.createFromData(', 'repair(ctx, persistence,', 'workspace.attachSession(']) {
    const at = body.indexOf(operation)
    assert.ok(at > 0)
    assert.ok(body.lastIndexOf('await admitWorkspace(', at) >= 0)
  }
  const repair = imported.slice(imported.indexOf('async function repair('), imported.indexOf('const importing'))
  assert.ok(repair.indexOf('await admitWorkspace(') < repair.indexOf('persistence.open('))
  assert.match(repair, /await admitWorkspace\(ctx, header.cwd, signal\)\s+if \(!available\(\)\) return false\s+await handle.append/)
  for (const file of ['orchestra.mjs', 'images.mjs']) {
    const text = await source('runtime/ag-ui/' + file)
    const at = text.indexOf('ctx.workingDirectory.ensure(')
    assert.ok(at > 0 && text.lastIndexOf('await admitWorkspace(', at) >= 0)
    assert.ok(text.indexOf('await admitWorkspace(', at) > at)
  }
})
test('workspace-r2: main-owned roots cover selection restore and saving without picker mkdir', async () => {
  const main = await source('src/main/index.ts'), bench = await source('src/main/workbench.ts')
  assert.match(main, /workspaceRoots: \[dirname\(app.getPath\('userData'\)\), dirname\(app.getAppPath\(\)\), runtime\]/)
  assert.match(main, /properties: \['openDirectory'\]/)
  assert.ok(!main.includes("'createDirectory'"))
  const restore = bench.slice(bench.indexOf('  async #restore('), bench.indexOf('  async #save('))
  assert.ok(restore.indexOf('await admitSelection(') < restore.indexOf('this.#host.store.history('))
  assert.match(restore, /await admitSelection\(this.#workspaceRoots, absolute\)/)
  assert.match(bench, /await admitSelection\(this.#workspaceRoots, location\)/)
  assert.match(bench, /await admitSelection\(this.#workspaceRoots, s.workspace\)/)
})
test('workspace-r2: every native and OS activation hold survives policy success', async t => {
  const f = await fixture(t)
  assert.equal(await admitSelection([f.store], f.work, f.signal), f.work)
  for (const operation of ['sdk-turn', 'native-workbench', 'host-launch', 'worker-turn'])
    assert.throws(() => requireNativeRuntimeAdmission(operation, { approved: true }), { code: 'AG_NATIVE_BOUNDARY_HELD', operation })
})
test('workspace-r2: managed restore and choose require main-owned roots before adoption or persistence', async () => {
  const main = await source('src/main/managed/main.ts'), desktop = await source('src/main/managed/desktop.ts')
  assert.match(main, /workspaceRoots: \[dirname\(app.getPath\('userData'\)\), dirname\(app.getAppPath\(\)\), runtimeRoot\]/)
  assert.ok(!main.includes("'createDirectory'"))
  assert.match(desktop, /admitSelection\(this.#workspaceRoots, folder, s.abort.signal\)/)
  const choose = desktop.slice(desktop.indexOf("if (op === 'choose')"))
  assert.ok(choose.indexOf('await admitSelection(') < choose.indexOf('this.#ports.store?.folder('))
})
test('workspace-r2: managed workspace guards preserve model policy and precede route construction', async () => {
  const text = await source('src/main/managed/desktop.ts')
  const body = text.slice(text.indexOf('  async #workspace('), text.indexOf('  async #run('))
  assert.match(body, /modelOptions\(c.models, 'tools'\)\.options.some\(m => m.id === model\)/)
  assert.ok(body.indexOf('await admitSelection(') < body.indexOf('new EmployeeRoute('))
  assert.ok(body.indexOf('await admitSelection(') < body.indexOf('this.#ports.show('))
  assert.match(body, /s.folder !== folder \|\| c !== this.#currentCatalogue\(s\)/)
})
