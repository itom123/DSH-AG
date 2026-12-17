import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { scratch } from './fixture.ts'

const tools = '../runtime/ag-ui/tools.mjs',
  notes = '../runtime/ag-ui/instructions.mjs'
const { toolManager } = await import(tools)
const { instructionManager } = await import(notes)

// The host side of Settings → Global instructions, through the same request
// queue the main process uses for skills and MCP. The fake context never
// registers a skill reader, so nothing here can scan a real home folder.
test('global AGENTS.md links use the tools request, plan and commit path without touching tool links', async t => {
  const root = await scratch(t)
  const home = join(root, 'home'),
    dshHome = join(root, 'data', 'harness', 'f'.repeat(64))
  await mkdir(join(home, '.agents'), { recursive: true })
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(home, '.agents', 'AGENTS.md'), 'Linked rule')
  const registered: string[] = []
  type Step = (payload: { signal: AbortSignal }, next: () => Promise<unknown>) => Promise<unknown>
  const hooks: { name: string; fn: Step; options: unknown; on: boolean }[] = []
  const ctx = {
    skills: {
      registerProvider: () => () => {},
      register: (entry: { name: string }) => {
        registered.push(entry.name)
        return () => {}
      }
    },
    mcpManager: { list: () => [] },
    on(name: string, fn: Step, options: unknown) {
      const hook = { name, fn, options, on: true }
      hooks.push(hook)
      return () => {
        hook.on = false
      }
    }
  }
  const skill = {
    kind: 'skill',
    id: 'a'.repeat(64),
    name: 'layout',
    path: '/x',
    stamp: 'b'.repeat(64),
    active: false
  }
  const prefs = { links: [skill], roots: [], muted: ['image'] }
  const env = { DSH_HOME: dshHome, DSH_AGENTS_HOME: join(dshHome, 'agents') }
  const links = instructionManager({ home, env, initial: undefined, watch: false })
  const manager = toolManager(ctx, prefs, () => true, links)
  t.after(() => manager.dispose())
  assert.ok(registered.length > 0)
  const { instructions } = await manager.request({ op: 'instructions', known: [] })
  assert.equal(instructions.ready, true)
  const row = instructions.rows.find((r: { name: string }) => r.name === '~/.agents/AGENTS.md')
  assert.equal(row.status, 'available')
  const planned = await manager.request({
    op: 'plan',
    change: { op: 'enableInstruction', id: row.id },
    known: ['Unrelated account notes']
  })
  assert.equal(planned.review[0].kind, 'instructions')
  assert.deepEqual(planned.next.links, prefs.links)
  assert.deepEqual(planned.next.muted, ['image'])
  const committed = await manager.request({
    op: 'commit',
    prefs: planned.next,
    scope: 'instructions',
    known: []
  })
  assert.equal(committed.instructions.rows.find((r: { id: string }) => r.id === row.id).status, 'ready')
  assert.equal(await readFile(join(dshHome, 'agents', 'AGENTS.md'), 'utf8'), 'Linked rule\n')
  // A refused plan answers with an error the main process maps to a message.
  const again = { op: 'enableInstruction', id: row.id }
  const unknown = { op: 'unlinkInstruction', id: 'c'.repeat(64) }
  const repeated = await manager.request({ op: 'plan', change: again, known: ['Linked rule'] })
  assert.deepEqual(repeated, { error: 'invalid' })
  assert.deepEqual(await manager.request({ op: 'plan', change: unknown }), { error: 'invalid' })
  // DSH's loader reads the copy after the rest of the pre-step chain. AG's
  // check runs first, so an edit made a moment ago never reaches the step.
  const [step] = hooks
  assert.equal(hooks.length, 1)
  assert.equal(step.name, 'agent/pre-step')
  assert.deepEqual(step.options, { global: true, prepend: true })
  await writeFile(join(home, '.agents', 'AGENTS.md'), 'Edited a moment ago')
  const decision = { kind: 'enter', messages: [] }
  const seen = await step.fn({ signal: new AbortController().signal }, async () => {
    await assert.rejects(readFile(join(dshHome, 'agents', 'AGENTS.md')))
    return decision
  })
  assert.equal(seen, decision)
  const listed = await manager.request({ op: 'instructions', known: [] })
  assert.equal(listed.instructions.rows.find((r: { id: string }) => r.id === row.id).problem, 'changed')
  const removed = await manager.request({
    op: 'plan',
    change: { op: 'unlinkInstruction', id: row.id }
  })
  assert.equal(removed.review, undefined)
  await manager.request({ op: 'commit', prefs: removed.next, scope: 'instructions' })
  await assert.rejects(readFile(join(dshHome, 'agents', 'AGENTS.md')))
  assert.equal(await readFile(join(home, '.agents', 'AGENTS.md'), 'utf8'), 'Edited a moment ago')
  manager.dispose()
  assert.equal(step.on, false)
})
