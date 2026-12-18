// inventory.mjs: PK-004 of dsh-parity.mjs. The official (@deepseek-ai/*) packages of an AG runtime must be exactly the
// inventory policy.mjs records for the audited target (recordedInventory): every recorded name at its recorded
// version, nothing else, nothing built for another platform, and the recorded counts. There is no tolerance for a
// count that is off by one, no fallback to another target's record, no skip and no built-in waiver: a policy without
// a usable record for the target fails the check. Pure (no I/O, no imports): dsh-parity.mjs passes in the indexed
// package roots and its version-direction helper. Self-test: inventory.selftest.mjs.

const NS = '@deepseek-ai/'
const NAME = /^[a-z0-9][a-z0-9._-]*$/
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
// The platform a package name ends with (libreoffice-kit-linux-arm64-glibc, node-addon-system-darwin-x64, ...).
const SUFFIX = /-(darwin|win32|linux)-(x64|arm64)(?:-(?:glibc|musl))?$/
// An official package root below another package (node_modules/<pkg>/node_modules/@deepseek-ai/<name>).
const NESTED = /(?:^|\/)node_modules\/@deepseek-ai\/([^/]+)$/
const COUNTS = ['officialPackages', 'engineTrainPackages', 'bundles', 'clientModules', 'toolPackages']
const finding = (severity, code, subject, message, extra) => ({ severity, code, subject, message, ...(extra ?? {}) })
const fail = (code, subject, message, extra) => finding('FAIL', code, subject, message, extra)
const info = (code, subject, message, extra) => finding('INFO', code, subject, message, extra)
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const values = v => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).map(String)

/** The platform a package name declares by its suffix ('linux-arm64' for ...-linux-arm64-glibc), or null. */
export function namePlatform(name) {
  const m = SUFFIX.exec(String(name))
  return m ? m[1] + '-' + m[2] : null
}

/** Whether a package.json's own os/cpu fields allow `target` ('win32-x64'), with npm's '!' negations. */
export function manifestAllows(pj, target) {
  const [os, cpu] = String(target).split('-')
  const ok = (field, value) => {
    const all = values(field)
    if (!all.length) return true
    const pos = all.filter(x => !x.startsWith('!'))
    const neg = all.filter(x => x.startsWith('!')).map(x => x.slice(1))
    return (!pos.length || pos.includes(value)) && !neg.includes(value)
  }
  return ok(pj?.os, os) && ok(pj?.cpu, cpu)
}

/**
 * Why a recorded inventory (policy.expectedInventory) cannot judge an audit of `target`: [{code, message}], empty
 * when it can. INV-POLICY-TARGET: no record for the target, a record for another target or a count-only record.
 * INV-POLICY-SHAPE: a record that contradicts itself or lists a package built for another platform.
 */
export function inventoryProblems(exp, { target, targets, policyTarget, engineRelease }) {
  const out = []
  const add = (code, message) => out.push({ code, message })
  if (!targets.includes(target)) {
    add('INV-POLICY-TARGET', 'no inventory can be recorded for target ' + JSON.stringify(target) + ' (targets: ' + targets.join(', ') + ')')
    return out
  }
  if (policyTarget !== target) add('INV-POLICY-TARGET', 'the policy is written for ' + JSON.stringify(policyTarget) + ' but this audit is for ' + target)
  if (!plain(exp) || exp.recorded === false) {
    add('INV-POLICY-TARGET', 'the policy records no official inventory for ' + target)
    return out
  }
  if (exp.target === undefined || exp.train === undefined) {
    add('INV-POLICY-TARGET', 'the recorded inventory names no target or no packages; counts alone cannot show which packages are installed, so a count-only record is refused')
    return out
  }
  if (exp.target !== target) {
    add('INV-POLICY-TARGET', 'the recorded inventory is for ' + JSON.stringify(exp.target) + ' but this audit is for ' + target)
    return out
  }
  const shape = message => add('INV-POLICY-SHAPE', message)
  let train = exp.train
  if (!Array.isArray(train)) {
    shape('train must be a list of package names')
    train = []
  }
  let nonTrain = exp.nonTrain
  if (!plain(nonTrain)) {
    shape('nonTrain must map package names to versions')
    nonTrain = {}
  }
  let other = exp.otherPlatform ?? {}
  if (!plain(other)) {
    shape('otherPlatform must map package names to the platform they are built for')
    other = {}
  }
  const engine = exp.engineTrainVersion
  if (typeof engine !== 'string' || !VERSION.test(engine)) shape('engineTrainVersion must be an exact version, not ' + JSON.stringify(engine))
  else if (engineRelease !== undefined && engine !== engineRelease) shape('engineTrainVersion ' + engine + ' is not the policy engine ' + engineRelease)
  const names = new Set()
  for (const n of train) {
    if (typeof n !== 'string' || !NAME.test(n)) shape('train has an invalid package name ' + JSON.stringify(n))
    else if (names.has(n)) shape('train lists ' + n + ' twice')
    names.add(n)
  }
  for (const [n, v] of Object.entries(nonTrain)) {
    if (!NAME.test(n)) shape('nonTrain has an invalid package name ' + JSON.stringify(n))
    if (names.has(n)) shape(n + ' is listed in both train and nonTrain')
    if (typeof v !== 'string' || !VERSION.test(v)) shape('nonTrain ' + n + ' needs an exact version, not ' + JSON.stringify(v))
    else if (v === engine) shape('nonTrain ' + n + ' is at the engine version; it belongs in train')
    names.add(n)
  }
  for (const [n, platform] of Object.entries(other)) {
    if (!NAME.test(n)) shape('otherPlatform has an invalid package name ' + JSON.stringify(n))
    if (names.has(n)) shape(n + ' is recorded both in the ' + target + ' inventory and as a package for ' + platform)
  }
  for (const n of names) {
    const p = namePlatform(n)
    if (p && p !== target) shape(n + ' is built for ' + p + ' and cannot be part of the ' + target + ' inventory')
  }
  for (const k of COUNTS) if (!Number.isInteger(exp[k]) || exp[k] < 0) shape(k + ' must be a count, not ' + JSON.stringify(exp[k]))
  if (Number.isInteger(exp.officialPackages) && exp.officialPackages !== train.length + Object.keys(nonTrain).length)
    shape('officialPackages is ' + exp.officialPackages + ' but train and nonTrain name ' + (train.length + Object.keys(nonTrain).length) + ' packages')
  if (Number.isInteger(exp.engineTrainPackages) && exp.engineTrainPackages !== train.length) shape('engineTrainPackages is ' + exp.engineTrainPackages + ' but train names ' + train.length + ' packages')
  const tools = [...names].filter(n => n.startsWith('dsh-tool-')).length
  if (Number.isInteger(exp.toolPackages) && exp.toolPackages !== tools) shape('toolPackages is ' + exp.toolPackages + ' but the recorded names include ' + tools + ' dsh-tool- packages')
  return out
}

/**
 * PK-004. `official`: the package roots directly under node_modules/@deepseek-ai ({dir, version, pj, parseError});
 * `packages`: every package root, dir -> the same shape (to find official packages below other packages); `inv`: the
 * tree's official histogram ({total, versions, bundles, clients, tools}); `targets`: the targets the tool audits;
 * `direction(from, to)`: 'upgrade' or 'downgrade'. Returns {findings, inv, applicable, summary, counts}.
 */
export function checkOfficialInventory({ official, packages, inv, policy, target, targets, direction }) {
  const exp = policy.expectedInventory
  const head = inv.total + ' @deepseek-ai packages, ' + inv.bundles + ' bundles, ' + inv.clients + ' client modules, ' + inv.tools + ' tool packages'
  const problems = inventoryProblems(exp, { target, targets, policyTarget: policy.target, engineRelease: policy.engineRelease })
  if (problems.length)
    return { findings: problems.map(p => fail(p.code, 'expectedInventory', p.message)), inv, applicable: false, summary: head + ' (the policy has no usable ' + target + ' inventory, so nothing was proven)' }
  const dsh = packages.get(NS + 'dsh')
  if (!dsh) return { findings: [fail('INV-ENGINE-MISSING', NS + 'dsh', 'the engine package is not installed')], inv, applicable: false, summary: head }
  if (dsh.version !== policy.engineRelease)
    return {
      findings: [fail('INV-POLICY-ENGINE', NS + 'dsh', 'tree carries engine ' + dsh.version + ' but this policy was written for ' + policy.engineRelease + '; recorded counts and receipts may not apply', { expected: policy.engineRelease, actual: dsh.version })],
      inv,
      applicable: false,
      summary: head + ' (recorded counts do not apply to this engine)'
    }

  const expected = new Map()
  for (const n of exp.train) expected.set(n, { version: exp.engineTrainVersion, pinned: false })
  for (const [n, v] of Object.entries(exp.nonTrain)) expected.set(n, { version: v, pinned: true })
  const other = exp.otherPlatform ?? {}
  // A package belongs to another platform when the record says so, when its own package.json excludes the target,
  // or when its name ends with another platform; any one of the three is enough.
  const foreign = (name, pj) => {
    if (Object.hasOwn(other, name)) return other[name]
    if (pj && !manifestAllows(pj, target)) return 'os ' + (values(pj.os).join('|') || 'any') + ', cpu ' + (values(pj.cpu).join('|') || 'any')
    const p = namePlatform(name)
    return p && p !== target ? p : null
  }
  const findings = []
  const tally = { missing: 0, extra: 0, wrongPlatform: 0, version: 0, identity: 0, nestedCopies: 0 }
  const judge = (p, name, where) => {
    const e = expected.get(name)
    const platform = foreign(name, p.pj)
    if (platform) {
      tally.wrongPlatform++
      findings.push(fail('INV-WRONG-PLATFORM', p.dir, where + 'built for ' + platform + ', found in a ' + target + ' runtime (' + p.version + ')' + (e ? ' under a name the ' + target + ' inventory records' : ''), { platform, actual: p.version }))
      return false
    }
    if (!e) {
      tally.extra++
      findings.push(fail('INV-EXTRA', p.dir, where + 'not in the recorded ' + target + ' inventory (' + p.version + ')', { actual: p.version }))
      return false
    }
    if (p.version === e.version) return true
    tally.version++
    const change = p.version === null ? 'no readable version (' + (p.parseError ?? 'package.json has none') + ')' : direction(e.version, p.version)
    if (e.pinned) findings.push(fail('INV-NONTRAIN-VERSION', p.dir, where + change + ': recorded ' + e.version + ', found ' + p.version, { expected: e.version, actual: p.version }))
    else findings.push(fail('INV-VERSION', p.dir, where + change + ': the engine train is ' + e.version + ', found ' + p.version, { expected: e.version, actual: p.version }))
    return false
  }
  const installed = new Set()
  for (const p of official) {
    const name = p.dir.slice(NS.length)
    installed.add(name)
    if (p.pj && p.pj.name !== p.dir) {
      tally.identity++
      findings.push(fail('INV-NAME', p.dir, 'the directory holds ' + JSON.stringify(p.pj.name) + ', not ' + p.dir, { actual: p.pj.name ?? null }))
    }
    judge(p, name, '')
  }
  for (const [name, e] of expected) {
    if (installed.has(name)) continue
    tally.missing++
    if (e.pinned) findings.push(fail('INV-NONTRAIN-MISSING', NS + name, 'pinned third-party engine dependency is missing', { expected: e.version }))
    else findings.push(fail('INV-MISSING', NS + name, 'recorded ' + target + ' engine package is not installed', { expected: e.version }))
  }
  for (const p of packages.values()) {
    const m = NESTED.exec(p.dir)
    if (!m || !judge(p, m[1], 'below another package: ')) continue
    tally.nestedCopies++
    findings.push(info('INV-NESTED-COPY', p.dir, 'another copy of ' + NS + m[1] + ' ' + p.version + ' below another package'))
  }
  const pairs = [
    ['officialPackages', inv.total],
    ['bundles', inv.bundles],
    ['clientModules', inv.clients],
    ['toolPackages', inv.tools],
    ['engineTrainPackages', inv.versions[exp.engineTrainVersion] ?? 0]
  ]
  for (const [k, v] of pairs) if (v !== exp[k]) findings.push(fail('INV-COUNT', k, k + ': expected ' + exp[k] + ', found ' + v, { expected: exp[k], actual: v }))
  const known = new Set([exp.engineTrainVersion, ...Object.values(exp.nonTrain)])
  for (const v of Object.keys(inv.versions)) if (!known.has(v)) findings.push(fail('INV-UNKNOWN-VERSION', v, inv.versions[v] + ' official package(s) at a version the policy does not know'))
  const exact = !findings.some(f => f.severity === 'FAIL')
  return {
    findings,
    inv,
    applicable: true,
    summary: head + '; names and versions ' + (exact ? 'match' : 'do not match') + ' the ' + expected.size + ' recorded for ' + target,
    counts: { target, recorded: expected.size, installed: official.length, ...tally }
  }
}
