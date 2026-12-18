// DSH 0.3.0-rc.1 unconditionally calls recursive mkdir even at an existing
// Windows drive root. Retire this transform when the upstream controller
// validates existing project directories before creating missing paths.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const sessionController = '@deepseek-ai/dsh-api-session-controller/lib/index.js'
const stock = 'b01d403a8519fe3f1b18fd7f4a1733b345c0465582776f594d8d13b3b0310c28'
const hash = data => createHash('sha256').update(data).digest('hex')

// Rendered inside the pinned controller. Keep node:fs/promises calls local
// to that module. An existing Workspace is a reference to its registered
// canonical directory, never a request to recreate or redirect it.
async function agProjectDirectory(cwd, registered) {
  let info
  try {
    info = await stat(cwd)
  } catch (error) {
    if (registered || error?.code !== 'ENOENT') throw error
    await mkdir(cwd, { recursive: true })
    info = await stat(cwd)
  }
  if (!info.isDirectory())
    throw Object.assign(new Error('ENOTDIR: expected a project directory'), { code: 'ENOTDIR' })
  if (registered && (await realpath(cwd)) !== cwd) throw new Error('Registered project directory changed')
}

export function projectDirectoryHost(source) {
  assert.equal(hash(source), stock, 'Review upstream session directory creation')
  function edit(match, replacement, count = 1) {
    assert.equal(source.split(match).length, count + 1, match)
    source = source.replaceAll(match, () => replacement)
  }
  edit(
    'import { mkdir } from "node:fs/promises";',
    'import { mkdir, realpath, stat } from "node:fs/promises";'
  )
  const controller = 'var ApiSessionAgentController = class {'
  edit(controller, agProjectDirectory.toString() + '\n' + controller)
  // Carry the Host's registration decision through asynchronous preset
  // selection. Never consult a later registry snapshot or trust a wire flag.
  const create = 'created = await this.agents.createSession({'
  edit(create, create + '\n\t\t\t\tregistered: workspace !== void 0,')
  edit('this.createMinted(request.cwd,', 'this.createMinted(request,', 5)
  edit('this.createAgent(sessionId, request.cwd,', 'this.createAgent(sessionId, request,')
  edit('createMinted(cwd, composition)', 'createMinted(request, composition)')
  edit('), cwd, composition);', '), request, composition);')
  edit(
    'async createAgent(sessionId, cwd, composition)',
    'async createAgent(sessionId, { cwd, registered }, composition)'
  )
  edit('await mkdir(cwd, { recursive: true });', 'await agProjectDirectory(cwd, registered);')
  // Named blank Sessions can be reused without entering createAgent. Run
  // inside the per-session claim queue, including when a claim is retried.
  const claim = 'async claim(sessionId, request) {'
  edit(claim, claim + '\n\t\tif (request.registered) await agProjectDirectory(request.cwd, true);')
  return source
}

export function stageProjectDirectory(source, target) {
  const original = join(source, 'node_modules', sessionController)
  const file = join(target, 'node_modules', sessionController)
  const rendered = projectDirectoryHost(readFileSync(original, 'utf8'))
  assert.equal(realpathSync(file), file)
  assert.notEqual(realpathSync(original), file)
  assert.equal(lstatSync(file).nlink, 1)
  if (hash(readFileSync(file)) === stock) writeFileSync(file, rendered)
  assert.equal(hash(readFileSync(file)), hash(rendered), 'Unexpected staged session controller')
}
