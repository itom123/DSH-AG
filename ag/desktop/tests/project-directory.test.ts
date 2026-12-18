// Run with Node 26 and AG_STOCK pointing at stock node_modules. On Windows
// opt into the actual drive-root reproduction by supplying a scratch parent
// on a non-system drive in AG_PROJECT_TEST_HOME. No files or directory
// listings at the drive root. AG_PROJECT_TEST_OTHER enables a second drive.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempDisposableSync, readFileSync, realpathSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

const transform = '../scripts/project-directory.mjs'
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
const base = process.env.AG_PROJECT_TEST_HOME
const other = process.env.AG_PROJECT_TEST_OTHER
const windowsRoot = process.platform === 'win32' && base && parse(realpathSync(base)).root
const index = (name: string) => join(stock, '@deepseek-ai', name, 'lib/index.js')
const url = (name: string) => pathToFileURL(realpathSync(index(name))).href

function scratch(t: TestContext, parent = base ?? tmpdir()) {
  const root = realpathSync(parent)
  assert.notEqual(root, parse(root).root)
  const result = mkdtempDisposableSync(join(root, 'ag-project-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(result.path)), root)
    result.remove()
  })
  return result.path
}

// Redirect only the fault-injection controller's fs import. All other
// imports, including the workspace registry and working directory, stay real.
let fault: 'stat' | 'mkdir' | 'redirect' = 'stat'
let writes = 0
export async function stat(path: string) {
  if (fault === 'stat') throw Object.assign(new Error('EACCES: stat denied'), { code: 'EACCES' })
  return fs.stat(path)
}
export async function mkdir() {
  writes++
  throw Object.assign(new Error('EPERM: mkdir denied'), { code: 'EPERM' })
}
export async function realpath(path: string) {
  return fault === 'redirect' ? dirname(path) : fs.realpath(path)
}

type Variant = 'stock' | 'fixed' | 'denied'
async function controllers(variant: Variant) {
  const { projectDirectoryHost } = await import(transform)
  const name = 'dsh-api-session-controller'
  const session = url(name) + '?' + variant
  const workspace = url('dsh-api-workspace-controller')
  const original = readFileSync(index(name), 'utf8')
  const source = variant === 'stock' ? original : projectDirectoryHost(original)
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (variant === 'denied' && context.parentURL === session && specifier === 'node:fs/promises')
        return { shortCircuit: true, url: import.meta.url }
      return next(specifier, context)
    },
    load(target, context, next) {
      if (target === session || target === workspace) {
        const code =
          target === session
            ? source + '\nexport { ApiSessionAgentController, SessionCommandController }\n'
            : readFileSync(index('dsh-api-workspace-controller'), 'utf8') + '\nexport { WorkspaceCommands }\n'
        return { format: 'module', shortCircuit: true, source: code }
      }
      return next(target, context)
    }
  })
  try {
    return { ...(await import(session)), ...(await import(workspace)) }
  } finally {
    hook.deregister()
  }
}

type Header = { id: string; cwd: string }
type Session = { id: string; header: Header }
// Real storage and workspace index, command controllers, LocalFS and cwd
// projection. Synthetic blank Agents and header persistence, no model or UI.
async function host(home: string, variant: Variant, headers = new Map<string, Header>()) {
  const { Context } = await import(url('cordis'))
  const { WorkspaceCommands, ApiSessionAgentController, SessionCommandController } =
    await controllers(variant)
  const ctx = new Context()
  const sessions = new Map<string, Session>()
  const agents = new Map<string, { id: string; session: Session }>()
  ctx.provide('sessionPersistence', { list: async () => [...headers.values()].map(header => ({ header })) })
  ctx.provide('sessions', { get: (id: string) => sessions.get(id), list: () => [...sessions.values()] })
  ctx.provide('sessionProjections', {
    register: async (spec: { init(header: Header): unknown }) => ({
      stateOf: (session: Session) => spec.init(session.header)
    })
  })
  ctx.provide('agents', {
    get: (id: string) => agents.get(id),
    turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }),
    async create({ sessionId: id, meta }: { sessionId: string; meta: { cwd: string } }) {
      assert.ok(!headers.has(id))
      const header = { id, ...meta }
      const session = { id, header }
      const agent = { id, session, ctx }
      sessions.set(id, session)
      headers.set(id, header)
      agents.set(id, agent)
      return { agent }
    }
  })
  for (const [name, config] of [
    ['storage', {}],
    ['storage-json', { root: join(home, 'state') }],
    ['storage-domain', { backend: 'json' }],
    ['fs-local', { cwd: home }],
    ['workspace', {}],
    ['working-directory', { defaultDirectory: home }]
  ]) {
    const plugin = await import(url('dsh-' + name))
    await ctx.plugin(plugin.default ?? plugin, config).await()
  }
  const workspaces = new WorkspaceCommands(ctx)
  const api = new SessionCommandController(ctx, new ApiSessionAgentController(ctx), home)
  const ids = (workspaceId: string): string[] => ctx.workspaceRegistry.get(workspaceId).sessionIds
  async function check(id: string, expected: string) {
    const session = sessions.get(id)!
    const cwd = await ctx.workingDirectory.ensure({ session, ctx }, new AbortController().signal)
    assert.equal(session.header.cwd, await fs.realpath(expected))
    assert.equal(cwd, session.header.cwd)
    const actual = execFileSync(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], {
      cwd,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 6000,
      env: { SystemRoot: process.env.SystemRoot }
    })
    assert.equal(actual, cwd)
  }
  async function select(path: string, expectedNew: boolean) {
    const {
      workspace: { workspaceId },
      created
    } = await workspaces.create({ path })
    assert.equal(created, expectedNew)
    const { sessionId } = await api.create({ workspaceId })
    assert.ok(ids(workspaceId).includes(sessionId))
    await check(sessionId, path)
    return { workspaceId, sessionId }
  }
  return { headers, ids, workspaces, api, select, check, close: () => ctx.fiber.dispose() }
}

for (const variant of ['stock', 'fixed'] as const) {
  test(variant + ': v2 history, ordinary, spaced Unicode child and restart isolate sessions', async t => {
    const home = scratch(t)
    const a = join(home, 'ordinary')
    const b = join(a, '项目 B')
    await fs.mkdir(b, { recursive: true })
    // Synthetic workspace.json v2 as registered in 0.7.0.
    const id = randomUUID()
    const now = new Date().toISOString()
    await fs.mkdir(join(home, 'state'))
    await fs.writeFile(
      join(home, 'state', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 2 },
        global: { initialized: true, workspaceIds: [id], archivedSessionIds: [], pinnedSessionIds: [] },
        tables: {
          workspaces: {
            [id]: {
              path: await fs.realpath(a),
              title: 'A',
              sessionIds: [],
              createdAt: now,
              updatedAt: now
            }
          }
        }
      })
    )
    const h = await host(home, variant)
    const first = await h.select(a, false)
    assert.equal(first.workspaceId, id)
    const second = await h.select(b, true)
    assert.notEqual(second.workspaceId, id)
    await assert.rejects(h.api.create({ workspaceId: id, sessionId: second.sessionId }), {
      code: 'session/conflict'
    })
    assert.deepEqual(await h.api.create(first), { sessionId: first.sessionId })
    assert.equal(h.headers.size, 2)
    await h.close()
    const restart = await host(home, variant, structuredClone(h.headers))
    try {
      assert.deepEqual(restart.ids(id), [first.sessionId])
      assert.deepEqual(restart.ids(second.workspaceId), [second.sessionId])
      const back = await restart.select(a, false)
      assert.equal(back.workspaceId, id)
      assert.notEqual(back.sessionId, first.sessionId)
      assert.deepEqual(restart.ids(second.workspaceId), [second.sessionId])
    } finally {
      await restart.close()
    }
  })

  test(variant + ': A → Windows non-system root → A, including re-open', { skip: !windowsRoot }, async t => {
    assert.ok(windowsRoot && /^[a-z]:\\$/i.test(windowsRoot))
    assert.notEqual(windowsRoot.slice(0, 2).toUpperCase(), process.env.SystemDrive?.toUpperCase())
    const home = scratch(t)
    const a = join(home, 'A')
    await fs.mkdir(a)
    const first = await host(home, variant)
    await first.select(a, true)
    const {
      workspace: { workspaceId }
    } = await first.workspaces.create({ path: windowsRoot })
    async function root(h: typeof first) {
      if (variant === 'stock') {
        const count = h.headers.size
        await assert.rejects(h.api.create({ workspaceId }), {
          code: 'gateway/internal',
          message: /failed to ensure project directory.*EPERM.*mkdir/
        })
        assert.equal(h.headers.size, count)
        assert.deepEqual(h.ids(workspaceId), [])
      } else {
        assert.equal((await h.select(windowsRoot as string, false)).workspaceId, workspaceId)
      }
      await h.select(a, false)
    }
    await root(first)
    await first.close()
    const restart = await host(home, variant, structuredClone(first.headers))
    try {
      await root(restart)
    } finally {
      await restart.close()
    }
  })

  test(variant + ': cross-drive A → B → A', { skip: !other }, async t => {
    const home = scratch(t)
    const b = scratch(t, other)
    assert.notEqual(parse(home).root, parse(b).root)
    const h = await host(home, variant)
    try {
      const a = join(home, '本地 A')
      await fs.mkdir(a)
      const one = await h.select(a, true)
      const two = await h.select(b, true)
      const back = await h.select(a, false)
      assert.equal(one.workspaceId, back.workspaceId)
      assert.deepEqual(h.ids(two.workspaceId), [two.sessionId])
      assert.ok(!h.ids(one.workspaceId).includes(two.sessionId))
    } finally {
      await h.close()
    }
  })
}

test('fixed: create only explicit missing paths, reject lost registrations and wrong scope', async t => {
  const home = scratch(t)
  const a = join(home, 'A')
  const b = join(home, 'B')
  const file = join(home, 'file')
  const nested = join(home, '合法 新目录', 'child')
  await fs.mkdir(a)
  await fs.mkdir(b)
  await fs.writeFile(file, '')
  const h = await host(home, 'fixed')
  try {
    const first = await h.select(a, true)
    const lost = await h.select(b, true)
    await fs.rmdir(b)
    for (const request of [lost, { workspaceId: lost.workspaceId, registered: false }]) {
      await assert.rejects(h.api.create(request), { code: 'gateway/internal', message: /ENOENT/ })
    }
    await assert.rejects(fs.stat(b), { code: 'ENOENT' })
    await assert.rejects(h.api.create({ workspaceId: randomUUID() }), { code: 'workspace/not-found' })
    await assert.rejects(h.api.create({ workspaceId: first.workspaceId, cwd: nested }), {
      code: 'gateway/bad-request'
    })
    for (const path of [file, nested]) {
      await assert.rejects(h.workspaces.create({ path }), { code: 'workspace/invalid-path' })
    }
    await assert.rejects(h.api.create({ cwd: file }), { code: 'gateway/internal', message: /ENOTDIR/ })
    assert.equal(h.headers.size, 2)
    assert.deepEqual(h.ids(first.workspaceId), [first.sessionId])
    assert.deepEqual(await h.api.create(first), { sessionId: first.sessionId })
    await h.check(first.sessionId, a)
    await assert.rejects(fs.stat(nested), { code: 'ENOENT' })
    const created = await h.api.create({ cwd: nested })
    await h.check(created.sessionId, nested)
    assert.deepEqual(h.ids(first.workspaceId), [first.sessionId])
  } finally {
    await h.close()
  }
})

test('fixed: preserve injected stat and mkdir denials, reject changed canonical directory', async t => {
  const home = scratch(t)
  const path = join(home, 'denied')
  await fs.mkdir(path)
  const h = await host(home, 'denied')
  try {
    const {
      workspace: { workspaceId }
    } = await h.workspaces.create({ path })
    fault = 'stat'
    await assert.rejects(h.api.create({ workspaceId }), {
      code: 'gateway/internal',
      message: /EACCES: stat denied/
    })
    fault = 'redirect'
    await assert.rejects(h.api.create({ workspaceId }), {
      code: 'gateway/internal',
      message: /directory changed/
    })
    assert.equal(writes, 0)
    fault = 'mkdir'
    await assert.rejects(h.api.create({ cwd: join(home, 'missing') }), {
      code: 'gateway/internal',
      message: /EPERM: mkdir denied/
    })
    assert.equal(writes, 1)
    assert.equal(h.headers.size, 0)
    assert.deepEqual(h.ids(workspaceId), [])
    await h.select(path, false)
    assert.equal(writes, 1)
  } finally {
    await h.close()
  }
})

test('stage only the pinned source into the copied runtime, never overwrite an unexpected controller', async t => {
  const { stageProjectDirectory, sessionController } = await import(transform)
  const home = scratch(t)
  const source = join(home, 'stock')
  const target = join(home, 'stage')
  const input = join(source, 'node_modules', sessionController)
  const output = join(target, 'node_modules', sessionController)
  const original = readFileSync(join(stock, sessionController))
  for (const file of [input, output]) {
    await fs.mkdir(dirname(file), { recursive: true })
    await fs.writeFile(file, original)
  }
  assert.throws(() => stageProjectDirectory(source, source))
  stageProjectDirectory(source, target)
  const staged = readFileSync(output)
  assert.notDeepEqual(staged, original)
  stageProjectDirectory(source, target)
  assert.deepEqual(readFileSync(output), staged)
  assert.deepEqual(readFileSync(input), original)
  await fs.writeFile(output, 'changed')
  assert.throws(() => stageProjectDirectory(source, target), /Unexpected staged/)
  assert.equal(readFileSync(output, 'utf8'), 'changed')
  await fs.writeFile(input, 'changed')
  assert.throws(() => stageProjectDirectory(source, target), /Review upstream/)
})
