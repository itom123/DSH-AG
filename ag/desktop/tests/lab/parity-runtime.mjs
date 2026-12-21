// Identity and freshness of the AG runtime that the parity probes launch.
//
// The default is unchanged: the packaged release output. Setting
// AG_PARITY_RUNTIME opts in to an isolated staged runtime (tests/lab/
// parity-stage.mjs). The opt-in is test-only and read-only: nothing here writes
// to a runtime, a dependency folder or a profile. A runtime that was not built
// from the current checkout is refused as the "after" side.
//
//   AG_PARITY_RUNTIME  absolute path of a staged runtime folder
//   AG_PARITY_ROLE     after (default, must be fresh) | before-control (any age, labelled)
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  packageText,
  policy,
  reviewedStamp,
  verifyRuntimeInputs
} from '../../scripts/parity/runtime-inputs.mjs'

export const sha = data => createHash('sha256').update(data).digest('hex')
export const fileSha = path => sha(readFileSync(path))
const desktopRoot = resolve(import.meta.dirname, '../..')
const posix = path => path.replaceAll('\\', '/')
const sameFile = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

export function listFiles(dir, keep = () => true) {
  const found = []
  const visit = (folder, rel) => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const next = rel ? rel + '/' + item.name : item.name
      if (item.isSymbolicLink()) throw Error('Unexpected link in a runtime: ' + next)
      if (item.isDirectory()) visit(join(folder, item.name), next)
      else if (keep(next)) found.push(next)
    }
  }
  visit(dir, '')
  return found.sort()
}

// The files that decide how the browser composition behaves: the Host entry
// points, every AG plugin module, the patched client modules and presets, and
// voice resources, descriptions and guides. Listed from known folders, not by walking
// the whole runtime, so a release output with a multi-gigabyte Office payload
// costs the same as a stage.
export function browserFiles(runtime) {
  const found = new Set()
  const names = folder => {
    try {
      return readdirSync(join(runtime, folder), { withFileTypes: true })
    } catch {
      return []
    }
  }
  for (const item of names('')) if (item.isFile()) found.add(item.name)
  if (existsSync(join(runtime, 'ag-ui')))
    for (const rel of listFiles(join(runtime, 'ag-ui'))) found.add('ag-ui/' + rel)
  const scope = 'node_modules/@deepseek-ai'
  const patched = packageText(policy)
  for (const file of [...policy.runtimeInputs.stockInputs, ...patched]) {
    const rel = 'node_modules/' + file.path
    if (existsSync(join(runtime, rel))) found.add(rel)
  }
  for (const pkg of names(scope)) {
    if (!pkg.isDirectory()) continue
    const at = scope + '/' + pkg.name
    if (existsSync(join(runtime, at, 'lib/client.js'))) found.add(at + '/lib/client.js')
    for (const preset of names(at + '/presets'))
      if (preset.isFile() && preset.name.endsWith('.patch.yml')) found.add(at + '/presets/' + preset.name)
    if (
      /^dsh-(?:experimental-voice-input|read-aloud)-bundle$/.test(pkg.name) &&
      existsSync(join(runtime, at, 'cordis.patch.yml'))
    )
      found.add(at + '/cordis.patch.yml')
  }
  return [...found].sort()
}

export function digestSet(runtime, files) {
  const entries = {}
  for (const rel of files) entries[rel] = fileSha(join(runtime, rel))
  const aggregate = sha(
    Object.keys(entries)
      .sort()
      .map(rel => rel + '\0' + entries[rel] + '\n')
      .join('')
  )
  return { count: files.length, aggregate, files: entries }
}

// The same stamp scripts/runtime.mjs writes to <runtime>/engine-version: the
// pristine install's fingerprint plus the build scripts that shape the runtime.
export function stampFor(official, desktop = desktopRoot) {
  return reviewedStamp(readFileSync(join(official, '.fingerprint'), 'utf8'), file =>
    readFileSync(join(desktop, 'scripts', file))
  )
}

export function gitState(desktop = desktopRoot, builtFrom = null) {
  const run = (...args) =>
    spawnSync('git', ['-C', desktop, ...args], { encoding: 'utf8', windowsHide: true, timeout: 20000 })
  const lines = result =>
    result.status === 0
      ? result.stdout
          .split('\n')
          .map(line => line.replace(/^.{2}\s/, '').trim())
          .filter(Boolean)
      : null
  const head = run('rev-parse', 'HEAD')
  const status = lines(run('status', '--porcelain', '--untracked-files=no'))
  // Edits to the lab's own files cannot change a runtime. Anything else can.
  const outside = path => !path.startsWith('desktop/tests/')
  const diff = builtFrom ? run('diff', '--name-only', builtFrom, 'HEAD') : null
  return {
    head: head.status === 0 ? head.stdout.trim() : null,
    productChanges: status && status.filter(outside),
    testChanges: status && status.filter(path => !outside(path)).length,
    productChangesSinceBuild:
      diff && diff.status === 0
        ? diff.stdout
            .split('\n')
            .map(line => line.trim())
            .filter(line => line && outside(line))
        : null
  }
}

function nodeName() {
  return process.platform === 'darwin' ? 'node' : 'node.exe'
}
const structure = [
  'worker.mjs',
  'host.mjs',
  'engine-version',
  'ag-ui/orchestra.mjs',
  'node_modules/@deepseek-ai/dsh/package.json'
]

// Structure only. Freshness is a separate question, see checkFresh.
export function resolveOptIn(value, role = 'after') {
  if (!['after', 'before-control'].includes(role))
    throw Error('AG_PARITY_ROLE must be after or before-control')
  if (!isAbsolute(value)) throw Error('AG_PARITY_RUNTIME must be an absolute path')
  const real = realpathSync(value)
  if (!sameFile(real, resolve(value))) throw Error('AG_PARITY_RUNTIME must not pass through a link')
  if (!statSync(real).isDirectory()) throw Error('AG_PARITY_RUNTIME is not a folder')
  for (const rel of [nodeName(), ...structure])
    if (!existsSync(join(real, rel))) throw Error('AG_PARITY_RUNTIME is not a staged runtime: missing ' + rel)
  if (!/^[a-f0-9]{64}$/.test(readFileSync(join(real, 'engine-version'), 'utf8')))
    throw Error('AG_PARITY_RUNTIME has no engine-version stamp')
  return real
}

// Compare a runtime with the checkout it should have been built from. Every
// problem is a reason to refuse it as the "after" side; none is guessed.
export async function checkFresh(runtime, { official, desktop = desktopRoot }) {
  const problems = [],
    checks = {}
  const note = (name, ok, detail) => {
    checks[name] = detail === undefined ? ok : { ok, detail }
    if (!ok) problems.push(name + (detail ? ': ' + detail : ''))
  }
  const expected = stampFor(official, desktop)
  const stamp = readFileSync(join(runtime, 'engine-version'), 'utf8')
  note('engine stamp matches the current build scripts', stamp === expected)
  try {
    verifyRuntimeInputs(runtime, desktop, official)
    note('reviewed runtime inputs', true)
  } catch (error) {
    note('reviewed runtime inputs', false, error.code ?? 'missing or altered input')
  }

  const source = join(desktop, 'runtime')
  const same = (rel, from = rel) => {
    const a = join(runtime, rel),
      b = join(source, from)
    return existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b))
  }
  const stale = policy.adapters.top.filter(rel => !same(rel))
  note('Host entry files equal runtime/', stale.length === 0, stale.join(', ') || undefined)
  const wanted = listFiles(join(source, 'ag-ui'), rel => rel !== 'client.js').map(rel => 'ag-ui/' + rel)
  const present = listFiles(join(runtime, 'ag-ui'), rel => rel !== 'client.js').map(rel => 'ag-ui/' + rel)
  const absent = wanted.filter(rel => !present.includes(rel)),
    extra = present.filter(rel => !wanted.includes(rel)),
    differs = wanted.filter(rel => present.includes(rel) && !same(rel))
  note(
    'AG plugin modules equal runtime/ag-ui',
    !absent.length && !extra.length && !differs.length,
    [
      absent.length && 'missing ' + absent.join(' '),
      extra.length && 'extra ' + extra.join(' '),
      differs.length && 'differs ' + differs.join(' ')
    ]
      .filter(Boolean)
      .join('; ') || undefined
  )
  note('AG client bundle equals the build output', same('ag-ui/client.js'))
  const built = join(source, 'ag-ui/client.js')
  if (existsSync(built)) {
    const inputs = [
      'src/native',
      'src/ui',
      'src/shared.ts',
      'src/i18n.ts',
      'src/en.json',
      'runtime/ag-ui/held-input.mjs'
    ]
    let newest = 0,
      newestFile = ''
    const visit = path => {
      if (!existsSync(path)) throw Error('Missing client input ' + posix(relative(desktop, path)))
      const info = statSync(path)
      if (info.isDirectory()) return readdirSync(path).forEach(name => visit(join(path, name)))
      if (info.mtimeMs > newest) ((newest = info.mtimeMs), (newestFile = relative(desktop, path)))
    }
    inputs.forEach(name => visit(join(desktop, name)))
    note(
      'AG client bundle is newer than its inputs',
      statSync(built).mtimeMs >= newest,
      statSync(built).mtimeMs >= newest ? undefined : 'older than ' + posix(newestFile)
    )
  }
  // The product's own staging functions with stage=false compare the staged
  // files with the current patches applied to the pristine install.
  for (const [name, load, run] of [
    ['client patches', 'ui-copy.mjs', m => m.uiCopy(official, runtime, false)],
    ['preset defaults', 'preset-defaults.mjs', m => m.presetDefaults(official, runtime, false)]
  ]) {
    try {
      const module = await import(pathToFileURL(join(desktop, 'scripts', load)).href)
      checks[name] = { ok: true, modules: run(module).map(m => ({ name: m.name, sha256: m.sha256 })) }
    } catch (error) {
      checks[name] = {
        ok: false,
        detail: String(error?.message ?? error)
          .split('\n')[0]
          .slice(0, 200)
      }
      problems.push(name + ' differ from the current patches: ' + checks[name].detail)
    }
  }
  return { ok: problems.length === 0, problems, checks }
}

export function describeRuntime(runtime, { role, official, desktop = desktopRoot, fresh, stage } = {}) {
  const set = digestSet(runtime, browserFiles(runtime))
  const node = join(runtime, nodeName())
  const version = spawnSync(node, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  const markers = file => (existsSync(join(runtime, file)) ? readFileSync(join(runtime, file), 'utf8') : '')
  const orchestra = markers('ag-ui/orchestra.mjs')
  const conversation = markers('node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')
  return {
    role: role ?? 'release-output',
    engineVersion: readFileSync(join(runtime, 'engine-version'), 'utf8'),
    expectedEngineVersion: official ? stampFor(official, desktop) : null,
    node: { sha256: fileSha(node), version: version.status === 0 ? version.stdout.trim() : null },
    source: gitState(desktop, stage?.builtFrom ?? null),
    browserSet: { count: set.count, aggregate: set.aggregate },
    files: set.files,
    // Behaviour markers read from the staged text, for the receipt only. The
    // probes judge behaviour, never these.
    markers: {
      retryModule: existsSync(join(runtime, 'ag-ui/retry.mjs')),
      retryGuardRegistered: /retryGuard\(/.test(orchestra),
      retryPolicyFromModule: /retryPolicy:\s*retryPolicy\(\)/.test(orchestra),
      admissionLedger:
        conversation.includes('__agUnconfirmedPrompts') || conversation.includes('__agAdmissions'),
      protectedRetry: conversation.includes('const requestId = plan.requestId ?? submission.requestId'),
      heldReceipt: conversation.includes('ledger?.promptFailures?.get(error)'),
      reviewUsage: orchestra.includes('ag:review-usage'),
      admissionCapLiterals: conversation.split('AbortSignal.timeout(15000)').length - 1,
      admissionDefaultMs:
        Number(conversation.match(/function admitOnce\([\s\S]{0,500}?\bms\s*=\s*(\d+)\s*\)/)?.[1]) || null
    },
    fresh: fresh ?? null,
    stage: stage ?? null
  }
}
