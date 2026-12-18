// F8 differential probe (audit P7) against the pinned official loader. It
// renders the user-global and project chain the way a stock home does, the
// way an AG account does before linking, after linking and after revoking.
// Everything lives in a disposable folder; the real home is never read.
// Use AG_OFFICIAL_RUNTIME for a runtime outside this checkout's .tmp-runtime.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { instructionManager } from '../../runtime/ag-ui/instructions.mjs'

const root = join(import.meta.dirname, '..', '..')
const runtime = process.env.AG_OFFICIAL_RUNTIME || join(root, '.tmp-runtime')
const entry = join(runtime, 'node_modules', '@deepseek-ai', 'dsh-agent-instructions', 'lib', 'index.js')
const official = await import(pathToFileURL(entry).href)
const pkg = JSON.parse(await readFile(join(entry, '..', '..', 'package.json'), 'utf8'))
const folder = await mkdtemp(join(await realpath(tmpdir()), 'ag-instructions-'))
const marks = ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX', 'MARK_PROJECT']
const order = text => marks.filter(m => text.includes(m))
let manager
try {
  const home = join(folder, 'home'),
    workspace = join(folder, 'workspace'),
    dshHome = join(folder, 'user-data', 'harness', '0'.repeat(64)),
    agentsHome = join(dshHome, 'agents')
  const dirs = ['.dsh', '.agents', '.codex'].map(d => join(home, d))
  for (const dir of [...dirs, join(workspace, '.git'), dshHome]) await mkdir(dir, { recursive: true })
  const files = {
    '.dsh/AGENTS.md': 'MARK_DSH',
    '.agents/AGENTS.md': 'MARK_AGENTS\r\n',
    '.codex/AGENTS.md': 'MARK_CODEX'
  }
  for (const [file, text] of Object.entries(files)) await writeFile(join(home, file), text)
  await writeFile(join(workspace, 'AGENTS.md'), 'MARK_PROJECT')
  async function render(dsh, agents) {
    const chain = { dshHome: dsh, agentsHome: agents, maxBytes: 65536 }
    const options = { cwd: workspace, projectRoot: workspace, ...chain }
    return (await official.loadBaselineInstructions(options))?.text ?? ''
  }
  const stock = await render(join(home, '.dsh'), join(home, '.agents'))
  const unlinked = await render(dshHome, agentsHome)
  const env = { DSH_HOME: dshHome, DSH_AGENTS_HOME: agentsHome }
  manager = instructionManager({ home, env, watch: false })
  let prefs = {}
  const act = async (op, name) => {
    const { rows } = await manager.list()
    const { next } = await manager.plan(prefs, { op, id: rows.find(r => r.name === name).id })
    prefs = next
    await manager.commit(prefs.instructions)
  }
  for (const name of ['~/.codex/AGENTS.md', '~/.agents/AGENTS.md', '~/.dsh/AGENTS.md'])
    await act('enableInstruction', name)
  const linked = await render(dshHome, agentsHome)
  await act('disableInstruction', '~/.agents/AGENTS.md')
  const paused = await render(dshHome, agentsHome)
  for (const name of ['~/.agents/AGENTS.md', '~/.codex/AGENTS.md', '~/.dsh/AGENTS.md'])
    await act('unlinkInstruction', name)
  const revoked = await render(dshHome, agentsHome)

  assert.deepEqual(order(stock), ['MARK_DSH', 'MARK_AGENTS', 'MARK_PROJECT'])
  assert.deepEqual(order(unlinked), ['MARK_PROJECT'])
  assert.deepEqual(order(linked), marks)
  for (const mark of marks) assert.equal(linked.split(mark).length - 1, 1, mark)
  assert.ok(stock.indexOf('MARK_DSH') < stock.indexOf('MARK_AGENTS'))
  assert.ok(linked.indexOf('MARK_DSH') < linked.indexOf('MARK_AGENTS'))
  assert.ok(linked.indexOf('MARK_AGENTS') < linked.indexOf('MARK_CODEX'))
  assert.ok(linked.indexOf('MARK_CODEX') < linked.indexOf('MARK_PROJECT'))
  assert.match(linked, /Instructions from: \$DSH_HOME\/AGENTS\.md/)
  assert.match(linked, /Instructions from: \$DSH_AGENTS_HOME\/AGENTS\.md/)
  assert.match(linked, /Instructions linked from: ~\/\.codex\/AGENTS\.md/)
  assert.ok(!linked.includes(folder) && !linked.includes(folder.replaceAll('\\', '/')))
  assert.deepEqual(order(paused), ['MARK_DSH', 'MARK_CODEX', 'MARK_PROJECT'])
  assert.equal(revoked, unlinked)
  for (const [file, text] of Object.entries(files))
    assert.equal(await readFile(join(home, file), 'utf8'), text)

  const bytes = await readFile(entry)
  const report = {
    probe: 'P7 / F8',
    official: { name: pkg.name, version: pkg.version },
    sha256: createHash('sha256').update(bytes).digest('hex'),
    order: { stock: order(stock), unlinked: order(unlinked), linked: order(linked), paused: order(paused) },
    revokedEqualsUnlinked: revoked === unlinked,
    sourcesUnchanged: true,
    linked
  }
  const out = join(root, '.tmp-native')
  await mkdir(out, { recursive: true })
  await writeFile(join(out, 'instructions-official.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally {
  manager?.dispose()
  await rm(folder, { recursive: true, force: true, maxRetries: 5 })
}
