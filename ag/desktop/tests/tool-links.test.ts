import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rename, readFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { scratch } from './fixture.ts'

const links = '../runtime/ag-ui/links.mjs',
  control = '../runtime/ag-ui/tools.mjs'
const { mcpEntry, discover, approved, readLinkedSkill, standardRoots, localPath } = await import(links)
const { revise } = await import(control)
const start = { links: [], roots: [], muted: [] }
const reader = {
  async get({ locator }: { locator: { path: string; directory: string } }) {
    const contents = await readFile(locator.path, 'utf8')
    return {
      name: 'layout',
      description: 'Text',
      content: contents,
      invocation: { userInvocable: true, modelInvocable: contents.includes('allow-model') }
    }
  }
}

test('skill links resolve the live target without mirroring instructions or bypassing a changed invocation policy', async t => {
  const home = await scratch(t)
  const source = join(home, '.agents/skills/layout')
  const alias = join(home, '.codex/skills')
  await mkdir(source, { recursive: true })
  await mkdir(alias, { recursive: true })
  await writeFile(join(source, 'SKILL.md'), 'First private instruction')
  await symlink(source, join(alias, 'layout'), process.platform === 'win32' ? 'junction' : 'dir')
  const { found } = await discover(start, reader, { home })
  assert.equal(found.size, 1)
  const [item] = [...found.values()]
  const { next, review } = revise(start, { op: 'enable', id: item.id }, found, false)
  assert.deepEqual(next.links, [approved(item)])
  assert.ok(!JSON.stringify({ next, review, item }).includes('private instruction'))
  await writeFile(join(source, 'SKILL.md'), 'Second private instruction')
  const fresh = await readLinkedSkill(item.path, item.source, reader)
  assert.equal(fresh.stamp, item.stamp)
  assert.equal(fresh.definition.content, 'Second private instruction')
  await writeFile(join(source, 'SKILL.md'), 'allow-model')
  const changed = await readLinkedSkill(item.path, item.source, reader)
  assert.notEqual(changed.stamp, item.stamp)
  const off = revise(next, { op: 'disable', id: item.id }, found, true).next
  assert.equal(off.links[0].active, false)
  assert.equal((await discover(off, reader, { full: false, home })).found.size, 0)
  assert.deepEqual(revise(off, { op: 'unlink', id: item.id }, found, true).next, start)
  assert.equal(await readFile(item.path, 'utf8'), 'allow-model')
  const other = join(home, 'destination')
  await mkdir(other)
  await writeFile(join(other, 'SKILL.md'), 'Second private instruction')
  await rename(join(alias, 'layout'), join(alias, 'old'))
  await symlink(other, join(alias, 'layout'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.notEqual((await readLinkedSkill(item.path, item.source, reader)).stamp, item.stamp)
  await writeFile(join(other, 'SKILL.md'), Buffer.alloc(1024 * 1024 + 1))
  await assert.rejects(readLinkedSkill(item.path, item.source, reader))
})
test('server credentials never enter stored links or consent summaries and changing a definition invalidates the approval', async t => {
  const home = await scratch(t)
  const path = join(home, 'private.json')
  const source = (v: string) =>
    JSON.stringify({
      mcpServers: {
        atlas: { url: 'https://example.invalid/private?access=sensitive', headers: { Authorization: v } },
        paper: { command: 'node', args: ['/private/sensitive.mjs'], env: { SECRET_LABEL: 'sensitive' } },
        blocked: { command: 'node', disabled: true },
        scoped: { command: 'node', allowedTools: ['sum'] },
        constructor: { command: 'node' },
        'hello world': { command: 'node' }
      }
    })
  await writeFile(path, source('sensitive'))
  const root = revise(start, { op: 'addRoot', kind: 'mcp', path }, new Map(), true).next
  const { found, summaries } = await discover(root, reader, { home })
  assert.equal(found.size, 4)
  const [atlas, paper, blocked, scoped] = [...found.values()]
  assert.equal(atlas.endpoint, 'https://example.invalid')
  assert.equal(paper.endpoint, 'node')
  assert.equal(blocked.problem, 'disabled')
  assert.equal(scoped.problem, 'unsupported')
  for (const entry of [blocked, scoped]) assert.throws(() => approved(entry))
  const enable = (id: string) => revise(root, { op: 'enable', id }, found, true)
  for (const entry of [atlas, paper]) {
    const { review, next } = enable(entry.id)
    assert.doesNotMatch(
      JSON.stringify({ review, next }),
      /sensitive|Authorization|SECRET_LABEL|private\?access|https:\/\/example\.invalid\//i
    )
    assert.deepEqual(
      Object.keys(next.links[0]).filter(
        k => !['id', 'name', 'kind', 'path', 'source', 'stamp', 'active'].includes(k)
      ),
      []
    )
  }
  const { next } = enable(atlas.id)
  assert.equal(await readFile(path, 'utf8'), source('sensitive'))
  await writeFile(path, source('second'))
  const restored = await discover(next, reader, { home, full: false })
  assert.equal(restored.found.size, 1)
  assert.notEqual(restored.found.get(atlas.id).stamp, next.links[0].stamp)
  assert.throws(() => revise(root, { op: 'enable', ids: [atlas.id, paper.id] }, found, true))
  assert.throws(() => revise(root, { op: 'enable', id: 'absent' }, found, true))
  assert.throws(() => revise(root, { op: 'addRoot', kind: 'mcp', path: 'relative/path' }, found, true))
  const cleared = revise(next, { op: 'removeRoot', id: summaries[0].id }, found, true).next
  assert.equal(cleared.roots.length, 0)
  assert.equal(cleared.links.length, 1)
  assert.equal((await discover(cleared, reader, { home, full: false })).found.size, 1)
  await writeFile(path, '{')
  assert.equal((await discover(cleared, reader, { home, full: false })).found.size, 0)
})
test('only compatible transport shape is accepted, without silently dropping policy, auth, or flags', () => {
  assert.equal(
    mcpEntry({ type: 'local', command: ['server', 'hello'], environment: { HELLO: 'true' } }).entry.args[0],
    'hello'
  )
  assert.equal(mcpEntry({ url: 'http://[::1]:4015/mcp' }).entry.transport, 'streamable-http')
  assert.deepEqual(mcpEntry({ command: 'node', startup_timeout_sec: 2, tool_timeout_sec: 60 }).entry, {
    toolLoading: 'eager',
    transport: 'stdio',
    command: 'node',
    args: [],
    env: {},
    startupTimeoutMs: 2000,
    toolCallTimeoutMs: 60000
  })
  for (const value of [
    null,
    {},
    { type: 'sse', url: 'https://example.invalid' },
    { url: 'http://example.invalid' },
    { url: 'https://username:password@example.invalid' },
    { url: 'file:///etc/hosts' },
    { url: 'https://example.invalid', bearer_token_env_var: 'LOCAL' },
    { url: 'https://example.invalid', http_headers: { Authorization: '${ENV}' } },
    { url: 'https://example.invalid', headers: { foo: 'header\r\nsecond' } },
    { command: 'x', args: ['%HOME%'] },
    { command: 'node', cwd: 'relative' },
    { command: 'node', env: { DSH_HOME: 'blocked' } },
    { command: 'node', disabled_tools: ['delete'] },
    { command: 'node', enabled_tools: ['read'] },
    { command: 'node', approval_mode: 'prompt' },
    { command: 'node', enabled: false },
    { command: 'server', url: 'https://example.invalid' },
    { command: 'node', args: '-e' },
    { command: [] },
    { type: 'local', command: ['x'], args: [] },
    { command: 'node', startup_timeout_sec: -1 }
  ])
    assert.throws(() => mcpEntry(value))
  assert.equal(localPath('//network/share'), false)
  assert.equal(localPath('\\\\computer\\file'), false)
  assert.ok(!standardRoots('/isolated').some((x: { path: string }) => x.path.includes('.claude')))
})
test('workflow toggles and collisions preserve the local catalog', async () => {
  const path = '../runtime/ag-ui/workflows.mjs'
  const { workflowSkills } = await import(path)
  const rows = workflowSkills(true)
  assert.equal(rows.length, 8)
  assert.deepEqual(
    rows.map((x: { name: string }) => x.name),
    workflowSkills(false).map((x: { name: string }) => x.name)
  )
  for (const { name, description, invocation } of rows) {
    assert.equal(invocation.userInvocable, true)
    assert.equal(invocation.modelInvocable, false)
    assert.doesNotMatch(description, /\p{Script=Han}/u)
    const { next } = revise(start, { op: 'mute', id: name }, new Map(), true)
    assert.deepEqual(revise(next, { op: 'unmute', id: name }, new Map(), true).next, start)
  }
  assert.throws(() => revise(start, { op: 'mute', id: 'arbitrary' }, new Map(), true))
  const fake = { kind: 'skill', id: 'id', name: 'report', stamp: 'signature', source: 'test', path: '/a' }
  const map = new Map([
    ['id', fake],
    ['second', { ...fake, id: 'second', path: '/b' }]
  ])
  assert.throws(() => revise(start, { op: 'enable', ids: ['id', 'second'] }, map, true))
  assert.throws(() => revise(start, { op: 'enable', ids: ['id', 'id'] }, map, true))
})
