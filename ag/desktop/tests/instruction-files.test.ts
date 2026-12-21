import assert from 'node:assert/strict'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { scratch } from './fixture.ts'

const { loadBaselineInstructions } = await import('@deepseek-ai/dsh-agent-instructions')
const { compose, inspect, instructionSources } = await import('../runtime/ag-ui/' + 'instructions.mjs')

async function project(root: string, name: string, files: Record<string, string>) {
  const projectRoot = join(root, name)
  const cwd = join(projectRoot, 'nested', 'deeper')
  await mkdir(join(projectRoot, '.git'), { recursive: true })
  for (const [relative, text] of Object.entries(files)) {
    const path = join(projectRoot, ...relative.split('/'))
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, text)
  }
  await mkdir(cwd, { recursive: true })
  return { projectRoot, cwd }
}

async function load(cwd: string, root: string) {
  return (
    (
      await loadBaselineInstructions({
        cwd,
        projectRootMarkers: ['.git'],
        dshHome: join(root, 'global', '.dsh'),
        agentsHome: join(root, 'global', '.agents'),
        maxBytes: 65536
      })
    )?.text ?? ''
  )
}

function assertInOrder(text: string, markers: string[]) {
  let previous = -1
  for (const marker of markers) {
    const current = text.indexOf(marker)
    assert.ok(current > previous, `${marker} was not after the preceding instruction`)
    previous = current
  }
}

test('the rc.1 loader discovers project AGENTS and CLAUDE files in precedence order', async t => {
  const root = await scratch(t)

  {
    const { cwd } = await project(root, 'agents-only', { 'AGENTS.md': 'AGENTS_ONLY' })
    const text = await load(cwd, root)
    assert.match(text, /AGENTS_ONLY/)
    assert.doesNotMatch(text, /CLAUDE_ONLY/)
  }

  {
    const { cwd } = await project(root, 'claude-only', { 'CLAUDE.md': 'CLAUDE_ONLY' })
    const text = await load(cwd, root)
    assert.match(text, /CLAUDE_ONLY/)
    assert.doesNotMatch(text, /AGENTS_ONLY/)
  }

  {
    const { cwd } = await project(root, 'both', {
      'AGENTS.md': 'BOTH_AGENTS',
      'CLAUDE.md': 'BOTH_CLAUDE'
    })
    const text = await load(cwd, root)
    assertInOrder(text, ['BOTH_AGENTS', 'BOTH_CLAUDE'])
  }
})

test('the rc.1 loader walks from the project root to the nested cwd and loads local overlays', async t => {
  const root = await scratch(t)
  const { cwd } = await project(root, 'nested-order', {
    'AGENTS.md': 'ROOT_AGENTS',
    'CLAUDE.md': 'ROOT_CLAUDE',
    'AGENTS.local.md': 'ROOT_AGENTS_LOCAL',
    'nested/AGENTS.md': 'NESTED_AGENTS',
    'nested/CLAUDE.md': 'NESTED_CLAUDE',
    'nested/deeper/CLAUDE.local.md': 'DEEPER_CLAUDE_LOCAL'
  })
  const text = await load(cwd, root)
  assertInOrder(text, [
    'ROOT_AGENTS',
    'ROOT_CLAUDE',
    'ROOT_AGENTS_LOCAL',
    'NESTED_AGENTS',
    'NESTED_CLAUDE',
    'DEEPER_CLAUDE_LOCAL'
  ])
  assert.match(text, /Instructions from: nested\\AGENTS\.md/)
})

test('the rc.1 loader follows a file symlink and injects identical content once', async t => {
  const root = await scratch(t)
  const { projectRoot, cwd } = await project(root, 'symlink', { 'AGENTS.md': 'SYMLINKED_RULE' })
  try {
    await symlink(join(projectRoot, 'AGENTS.md'), join(projectRoot, 'CLAUDE.md'), 'file')
  } catch {
    return t.skip('Windows file symlink creation requires developer mode or symlink privilege')
  }
  const text = await load(cwd, root)
  assert.equal(text.match(/SYMLINKED_RULE/g)?.length, 1)
  assert.match(text, /Instructions from: AGENTS\.md/)
  assert.doesNotMatch(text, /Instructions from: CLAUDE\.md/)
})

test('the rc.1 loader deduplicates matching AGENTS and CLAUDE content within a directory', async t => {
  const root = await scratch(t)
  const { cwd } = await project(root, 'duplicate', {
    'AGENTS.md': 'DUPLICATE_RULE\n',
    'CLAUDE.md': '\nDUPLICATE_RULE\n'
  })
  const text = await load(cwd, root)
  assert.equal(text.match(/DUPLICATE_RULE/g)?.length, 1)
  assert.match(text, /Instructions from: AGENTS\.md/)
  assert.doesNotMatch(text, /Instructions from: CLAUDE\.md/)
})

test('AG global instruction composition excludes private Claude files by policy', async t => {
  const root = await scratch(t)
  const home = join(root, 'home')
  await mkdir(join(home, '.dsh'), { recursive: true })
  await mkdir(join(home, '.agents'), { recursive: true })
  await mkdir(join(home, '.claude'), { recursive: true })
  await writeFile(join(home, '.dsh', 'AGENTS.md'), 'APPROVED_DSH_GLOBAL')
  await writeFile(join(home, '.agents', 'AGENTS.md'), 'APPROVED_AGENTS_GLOBAL')
  await writeFile(join(home, '.claude', 'CLAUDE.md'), 'PRIVATE_CLAUDE_GLOBAL')

  const candidates = instructionSources(home)
  assert.deepEqual(
    candidates.map((candidate: { name: string }) => candidate.name),
    [
      '~/.dsh/AGENTS.md',
      '~/.agents/AGENTS.md',
      '~/.codex/AGENTS.md',
      '~/.config/opencode/AGENTS.md',
      '~/.gemini/GEMINI.md'
    ]
  )
  assert.ok(!candidates.some((candidate: { name: string }) => candidate.name.includes('.claude')))

  const rows = []
  for (const candidate of candidates) {
    const row = await inspect(candidate, join(root, 'account', 'harness'))
    if (!row.problem) rows.push(row)
  }
  const composed = compose(rows)
  assert.match(composed.dsh, /APPROVED_DSH_GLOBAL/)
  assert.match(composed.agents, /APPROVED_AGENTS_GLOBAL/)
  assert.doesNotMatch(JSON.stringify(composed), /PRIVATE_CLAUDE_GLOBAL/)
})
