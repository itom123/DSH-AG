import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { verifyReviewBridge, verifyManagedBuild } = await import(
  new URL('../scripts/parity/runtime-inputs.mjs', import.meta.url).href
)

// Compile the actual local entries in memory, with the production syntax
// settings. No vendor checkout, application import or bundle execution.
async function entry(file: string, employee = true) {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
    entryPoints: ['src/main/' + file + '.ts'],
    write: false,
    bundle: true,
    platform: 'node',
    target: 'node24',
    packages: 'external',
    treeShaking: true,
    minifySyntax: true,
    format: file === 'managed/main' ? 'esm' : 'cjs',
    define: { __AG_EMPLOYEE__: String(employee), __AG_REVIEW__: 'false' },
    plugins: [
      {
        name: 'stock-preload-fixture',
        setup(builder) {
          builder.onResolve({ filter: /^@dsh-shell\/preload-app\.ts$/ }, () => ({
            path: 'preload-app',
            namespace: 'fixture'
          }))
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export function createProductApi() { return {} }'
          }))
        }
      }
    ]
  })
  return result.outputFiles[0].text
}

test('managed verification follows real ESM and CJS bindings and refuses mixed editions or missing gates', async () => {
  const main = await entry('managed/main')
  const host = await entry('harness')
  const shell = await entry('managed/preload')
  const check = (a = main, b = host, c = shell) =>
    verifyReviewBridge(Buffer.from(a), Buffer.from(b), true, Buffer.from(c))
  check()
  assert.ok(main.includes('ag:review-usage'))
  assert.doesNotMatch(host, /onReviewUsage|ag:review-usage/)
  assert.throws(() => verifyReviewBridge(main, host))
  assert.throws(() => verifyReviewBridge(main, host, 'managed', shell))
  assert.throws(() => verifyReviewBridge(main, host, true))
  const personal = await entry('harness', false)
  const personalShell = await entry('preload', false)
  assert.throws(() => check(main, personal, shell))
  assert.throws(() => check(main, host, personalShell))
  const binding = main.match(/let (fields2?) = employeeFields\[operation\];/)?.[1]
  assert.ok(binding)
  for (const bad of [
    main.replace('employeeFields[operation]', 'employeeFields[other]'),
    main.replace(
      'Object.keys(arg).some((key) => !' + binding + '.includes(key))',
      'Object.keys(arg).some((key) => !other.includes(key))'
    ),
    main.replace('!' + binding + ' || args.length > 1', 'false || args.length > 1')
  ]) {
    assert.notEqual(main, bad)
    assert.throws(() => check(bad))
  }
  const renamed = host.replaceAll('import_electron', 'import_electron9')
  assert.notEqual(renamed, host)
  check(main, renamed, shell)
  const local = main.match(/\b(ipcMain\d*)\.handle\(name,/)?.[1]
  assert.ok(local)
  const alias = main
    .replace(/import\s*\{[^}]*\}\s*from "electron"/g, block =>
      block.replace(
        local === 'ipcMain' ? /\bipcMain\b(?! as )/ : 'ipcMain as ' + local,
        'ipcMain as employeeIpc'
      )
    )
    .replaceAll(local + '.', 'employeeIpc.')
  assert.ok(alias.includes('ipcMain as employeeIpc'))
  check(alias)
  const change = (source: string, from: string, to: string) => {
    assert.ok(source.includes(from), from)
    return source.replaceAll(from, to) + '\n// ' + from
  }
  // The stub and production preload graphs allocate different local names.
  const start = main.indexOf('let { session: session4, tokens } = data;')
  const end = main.indexOf('this.#send("ag:review-usage", { session: session4, tokens });', start)
  assert.ok(start >= 0 && end > start)
  const current = main.slice(start, main.indexOf(';', end) + 1)
  const block = current.replaceAll('session4', 'session3')
  const withUsage = (text: string) => main.replace(current, () => text)
  check(withUsage(block))
  check(withUsage(block.replaceAll('session3', 'session5')))
  check(withUsage(block.replaceAll('session3', 'session6')))
  check(
    withUsage(
      block.replaceAll('session: session3', 'session').replace('sessionRef(session3)', 'sessionRef(session)')
    )
  )
  for (const wrong of [
    block.replaceAll('session3', 'session2'),
    current.replace('sessionRef(session4)', 'sessionRef(session3)'),
    current.replace('session: session4, tokens });', 'session: session6, tokens });'),
    block.replaceAll('session3', 'session7'),
    block.replaceAll('session3', 'session6').replace('sessionRef(session6)', 'sessionRef(session5)'),
    block.replace('session: session3, tokens } = data', 'session: session5, tokens } = data'),
    block.replace('sessionRef(session3)', 'sessionRef(session5)'),
    block.replace('session: session3, tokens });', 'session: session5, tokens });'),
    block.replace('sessionRef(session3)', 'true') + '\n{ sessionRef(session3); }'
  ]) {
    assert.notEqual(wrong, block)
    assert.throws(() => check(withUsage(wrong) + '\n// sessionRef(session3)'))
  }
  for (const marker of [
    'employee:input',
    'wc.mainFrame',
    'employeeOperations.has',
    'lifetime.send',
    'ag:review-usage',
    'desktop.secret',
    'watchHost(proc)'
  ]) {
    const changed = change(main, marker, 'absent')
    assert.throws(() => check(changed), marker)
  }
  for (const marker of ['acceptsInput', 'employee:action', 'employeeLanguage', 'process.isMainFrame']) {
    const changed = change(shell, marker, 'absent')
    assert.throws(() => check(main, host, changed), marker)
  }
  for (const marker of [
    'createProductApi()',
    'request("refreshModels")',
    'draftStatus',
    'location.hostname'
  ]) {
    const changed = change(host, marker, 'absent')
    assert.throws(() => check(main, changed), marker)
  }
  const employee = host.match(/employee: (?:true|!0)/)?.[0]
  assert.ok(employee)
  for (const key of ['onReviewUsage', 'chooseRenewal', 'tools', 'connect', 'invoke', 'unexpected']) {
    const changed = change(host, employee, key + ': () => {}, ' + employee)
    assert.throws(() => check(main, changed), key)
  }
  for (const op of ['refreshModels', 'verifyModels']) {
    const scoped = change(host, 'request("' + op + '")', 'request("' + op + '", {})')
    assert.throws(() => check(main, scoped))
    const guard = 'operation === "' + op + '" && args.length !== 0'
    assert.throws(() => check(change(main, guard, 'false')))
  }
  for (const target of ['{}', 'value, {}', 'value.group']) {
    const replaced = change(
      host,
      'request("rememberModel", value)',
      'request("rememberModel", ' + target + ')'
    )
    assert.throws(() => check(main, replaced))
  }
  const fields = '["group", "model", "sequence", "effort", "category", "favourite"]'
  assert.throws(() => check(change(main, fields, fields.replace(', "favourite"', ''))))
  assert.throws(() => check(change(main, fields, fields.replace('"favourite"', '"modelOverride"'))))
  assert.throws(() => check(change(main, fields, fields.replace('"category"', '"key"'))))
  const mixed = change(host, 'request("profile")', '(request("connect"), request("profile"))')
  assert.throws(() => check(main, mixed))
})

test('managed build matches the exact customer manifest, packed files and renderer from its own dist', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ag-managed-check-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entry = {
    name: 'ag-desktop-managed',
    productName: 'AG Desktop Managed',
    displayName: 'AG_>',
    main: 'main/index.mjs',
    type: 'module',
    version: '1.2.3'
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: entry.version }))
  const files = {
    'package.json': {},
    main: {
      files: {
        'index.mjs': {},
        'harness.cjs': {},
        'decision.cjs': {},
        'preload.cjs': {},
        'ag.png': {},
        'ag-dark.png': {}
      }
    },
    ui: { files: { 'index.html': {}, assets: { files: { 'app.js': {} } } } }
  }
  const html = '<meta name="ag-edition" content="managed"><script src="./assets/app.js"></script>'
  const build = join(root, 'dist/managed')
  const extract = (name: string) => readFileSync(join(build, name))
  for (const name of [
    ...Object.keys(files.main.files).map(key => 'main/' + key),
    'ui/index.html',
    'ui/assets/app.js'
  ]) {
    const path = join(build, name)
    mkdirSync(dirname(path), { recursive: true })
    const client = 'window.employeeLanguage.watch(apply); const api = window.employee'
    writeFileSync(path, name.endsWith('html') ? html : name.endsWith('.js') ? client : name)
  }
  const header = () => JSON.stringify({ files })
  verifyManagedBuild(entry, extract, root, header())
  for (const mismatch of [{ name: 'ag-desktop' }, { type: 'commonjs' }, { productName: 'AG Desktop Review' }])
    assert.throws(() => verifyManagedBuild({ ...entry, ...mismatch }, extract, root, header()))
  for (const name of [
    'main/preload.cjs',
    'main/index.mjs',
    'main/harness.cjs',
    'main/decision.cjs',
    'ui/assets/app.js'
  ])
    assert.throws(() =>
      verifyManagedBuild(
        entry,
        (file: string) => (file === name ? Buffer.from('personal') : extract(file)),
        root,
        header()
      )
    )
  writeFileSync(join(build, 'ui/index.html'), html.replace('managed', 'personal'))
  assert.throws(() => verifyManagedBuild(entry, extract, root, header()))
  writeFileSync(join(build, 'ui/index.html'), html)
  const asset = join(build, 'ui/assets/app.js')
  const client = readFileSync(asset)
  writeFileSync(asset, client + ';window.ag.send(action)')
  assert.throws(() => verifyManagedBuild(entry, extract, root, header()))
  writeFileSync(asset, client)
  Object.assign(files.main.files, { 'review.mjs': {} })
  assert.throws(() => verifyManagedBuild(entry, extract, root, header()))
})
