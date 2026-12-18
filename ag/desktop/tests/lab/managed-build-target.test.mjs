// Direct invocation only. Inspect source and synthetic inventories without
// importing the packagers, invoking NSIS, or opening an application.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { desktopIdentity } from '../../src/branding.ts'
import { diagnostic, installerPlan, required } from '../../scripts/installer-plan.mjs'
import { installerEdition } from './installer-editions.mjs'

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
const script = file => read('scripts/' + file + '.mjs')

test('managed entry selection is build-only, isolated from the personal review build', () => {
  const { scripts, name, productName } = JSON.parse(read('package.json'))
  assert.equal(name, 'ag-desktop')
  assert.equal(productName, 'AG Desktop')
  assert.equal(scripts.build, 'vite build && node scripts/build.mjs')
  assert.equal(scripts['build:managed'], 'vite build --mode managed && node scripts/build.mjs --managed')
  assert.equal(scripts['package:managed:win'], 'node scripts/package.mjs --managed')
  assert.equal(scripts['package:managed:mac'], 'node scripts/package-mac.mjs --managed')
  assert.equal(scripts['installer:managed:win'], 'node scripts/installer.mjs --managed')
  assert.ok(!Object.keys(scripts).some(key => key.includes('managed') && key.includes('review')))
  assert.throws(() => desktopIdentity(true, true))
  assert.doesNotMatch(read('src/branding.ts'), /process\.|--managed/)
  const vite = read('vite.config.ts')
  assert.match(vite, /mode === 'managed'[\s\S]*employee && command !== 'build'/)
  assert.ok(vite.includes('src="/src/ui/managed/main.ts"'))
  assert.ok(vite.includes("outDir: employee ? 'dist/managed/ui' : 'dist/ui'"))
  const build = script('build')
  assert.ok(build.includes("employee ? 'dist/managed/main' : 'dist/main'"))
  assert.ok(build.includes("employee ? 'src/main/managed/preload.ts' : 'src/main/preload.ts'"))
  assert.ok(build.includes("employee ? 'src/main/managed/main.ts' : 'src/main/index.ts'"))
  assert.ok(build.includes('employee ? [false] : [false, true]'))
  assert.match(build, /__AG_EMPLOYEE__: String\(employee\)[\s\S]*define: edition[\s\S]*src\/main\/harness.ts/)
  assert.ok(build.includes('define: { ...edition, __AG_REVIEW__: String(lab) }'))
})

test('both packagers bind the customer ASAR, assets, runtime and output to the same edition', () => {
  const runtime = script('runtime')
  assert.ok(runtime.includes("resolve(root, '../output/AG-Desktop-Managed-' + packageInfo.version)"))
  assert.match(runtime, /employee && args\.length !== 1\) throw/)
  assert.match(runtime, /join\(managedOutput, 'Windows', 'AG Desktop Managed', 'resources', 'runtime'\)/)
  assert.ok(runtime.includes("join(managedOutput, 'macOS', 'AG Desktop Managed.app'"))
  for (const file of ['package', 'package-mac']) {
    const source = script(file)
    assert.ok(source.includes('packageTarget(process.argv.slice(2))'))
    assert.ok(source.includes("if (employee) runPnpm(root, ['run', 'build:managed'])"))
    assert.match(source, /packEntry\(resources, [^\n]+, employee\)/)
    assert.ok(source.includes("stageRuntime(join(resources, 'runtime'), employee)"))
    assert.ok(source.includes('dist/managed/main'))
  }
  const core = script('package-core')
  assert.ok(core.includes("employee ? 'ag-desktop-managed' : review ? 'ag-desktop-review' : 'ag-desktop'"))
  assert.ok(core.includes("employee ? 'dist/managed' : 'dist'"))
  assert.match(core, /\[script, preload\]\.some\([\s\S]*'employee:input'\) !== employee[\s\S]*'ag:action'/)
  assert.ok(core.includes('html.includes(\'<meta name="ag-edition" content="managed">\') !== employee'))
  assert.match(core, /AG_REVIEW_ORIGIN[\s\S]*api\.getag\.org[\s\S]*process\.send\([\s\S]*AG_SHIPPED/)
  assert.match(script('windows-brand'), /desktopIdentity\(review, employee\)[\s\S]*OriginalFilename: name/)
  const installer = script('installer')
  assert.ok(installer.includes("verifyEntry(join(compiled, 'resources', 'app.asar'), false, employee)"))
  assert.ok(installer.includes("fileHash(join(stage, icon)) !== files.get('resources\\\\ag.ico')"))
})

test('Mac verifies the staged and reopened bundle with the same identity and shared checks', () => {
  const mac = script('package-mac')
  assert.ok(mac.includes('verifyApp(product, employee)'))
  assert.ok(mac.includes('verifyApp(join(temp, basename(product)), employee)'))
  assert.ok(mac.includes("employee ? 'mac-managed-package.json' : 'mac-package.json'"))
  const verify = script('verify-mac')
  assert.ok(verify.includes("employee ? 'org.getag.desktop.managed' : 'org.getag.desktop'"))
  assert.ok(verify.includes("employee ? 'ag-desktop-managed' : 'ag-desktop'"))
  assert.ok(verify.includes('verifyEntry(asar, false, employee)'))
  assert.ok(verify.includes('verifyManagedBuild(entry, path => extractFile(asar, path), root, header)'))
  assert.ok(
    verify.includes("verifyReviewBridge(release, harness, employee, extractFile(asar, 'main/preload.cjs'))")
  )
  assert.ok(verify.includes('else verifyReviewBridge(release, harness)'))
  assert.match(verify, /verifyRuntimeInputs\(runtime, root\)[\s\S]*verifyFuses\(product\)[\s\S]*'--strict'/)
  assert.ok(verify.includes("employee ? 'dist/managed/main' : 'dist/main'"))
  assert.ok(verify.includes("scope: 'managed-package-components-only'"))
  assert.ok(verify.includes("if (args.length) assert.deepEqual(args, ['--managed'])"))
  assert.equal(
    JSON.parse(read('package.json')).scripts['verify:managed:mac'],
    'node scripts/verify-mac.mjs --managed'
  )
})

test('Windows components require a managed target and cannot write personal acceptance evidence', () => {
  const { scripts } = JSON.parse(read('package.json'))
  assert.equal(scripts['verify:native'], 'node scripts/verify-native.mjs')
  assert.equal(scripts['verify:managed:win'], 'node scripts/verify.mjs --managed --components-only')
  for (const name of ['verify', 'verify-native']) {
    const text = script(name)
    assert.ok(text.includes("assert.deepEqual(args, ['--managed', '--components-only'])"))
    assert.match(text, /if \(args.includes\('--managed'\)\) \{[^}]*await [^}]+\} else \{/)
  }
  const native = script('verify-native')
  const check = native.slice(
    native.indexOf('async function verifyManagedWindows()'),
    native.indexOf('const args =')
  )
  for (const marker of [
    'managedWindows()',
    'verifyEntry(archive, false, true)',
    'verifyManagedBuild(',
    "verifyReviewBridge(read('main/index.mjs'), read('main/harness.cjs'), true, read('main/preload.cjs'))",
    'verifyFuses(exe)',
    'ELECTRONASAR',
    'value: sha(header)',
    'record.OriginalFilename',
    'dist/managed/main',
    'featurePaths(policy)',
    'profileInventory(engine)',
    'verifyBundles(true)',
    'metadata.sha256'
  ])
    assert.ok(check.includes(marker), marker)
  assert.doesNotMatch(check, /writeFileSync|writeReport|fingerprint\(|review\.mjs|readJson\(join\(evidence/)
  assert.ok(script('profile-inventory').includes('verifyRuntimeInputs(runtime, root)'))
  const bundles = script('verify-bundles')
  assert.ok(bundles.includes("packageTarget(['--managed'])"))
  assert.ok(bundles.includes("join(output, 'Windows', 'AG Desktop Managed')"))
  assert.ok(bundles.includes('assert.equal(realpathSync(path), path'))
  assert.ok(bundles.includes('verifyBundles(employee = false)'))
  assert.ok(bundles.includes('employee ? managedWindows() : personalWindows'))
  for (const marker of [
    'assets(runtime)',
    'voiceDefaults(',
    'localVoiceStrings(',
    'mediaChoice(',
    'compactGuide(',
    'describedLocale(',
    'manifest.upstream',
    'serviced',
    'dependencyNotices'
  ])
    assert.ok(bundles.includes(marker), marker)
})

test('inventory binds one executable to both verification walks and rejects mixed or review payloads', () => {
  const file = name => ({ name, sha256: 'a'.repeat(64) })
  const parts = diagnostic.split('\\').slice(0, -1)
  const folders = parts.map((_, i) => ({ name: parts.slice(0, i + 1).join('\\'), sha256: null }))
  for (const employee of [false, true]) {
    const { name, peer } = installerEdition(employee)
    const expected = [name + '.exe', ...required.slice(1)]
    const entries = [...folders, ...expected.map(file)]
    const plan = installerPlan(entries, employee)
    assert.deepEqual(plan.required, expected)
    assert.deepEqual([...plan.files.keys()], expected)
    assert.ok(plan.include.includes('!if "${AGEDITION}.exe" != "' + name + '.exe"'))
    assert.ok(plan.include.includes('!define AGLOG "' + diagnostic + '"'))
    assert.equal(plan.maxFolder, 66)
    assert.equal(plan.include.split('"$INSTDIR\\' + name + '.exe"').length - 1, 2)
    for (const other of [peer, peer.toLowerCase(), 'AG Desktop Review'])
      assert.throws(() => installerPlan([...entries, file(other + '.exe')], employee))
    assert.throws(() => installerPlan([...entries, { name: 'bad', sha256: 'a' }], employee))
    assert.throws(() => installerPlan([...entries, file('x'.repeat(255))], employee))
  }
})

test('Strike retains both languages and real verification, completion and rollback boundaries', () => {
  for (const employee of [false, true]) {
    const { name, setup, guard, peerArp } = installerEdition(employee)
    assert.ok(setup.includes('!define MUI_FINISHPAGE_RUN "$INSTDIR\\' + name + '.exe"'))
    assert.ok(setup.includes('!define MUI_FINISHPAGE_RUN_NOTCHECKED'))
    for (const locale of ['ENGLISH', 'SIMPCHINESE']) {
      const lang = ' ${LANG_' + locale + '}'
      const prefix = employee ? 'AGManaged' : 'AG'
      for (const key of [prefix + 'Welcome', prefix + 'Intro', prefix + 'NotEmpty', 'AGStartMenu'])
        assert.ok(setup.includes('LangString ' + key + lang))
    }
    assert.match(
      setup,
      /AGExtract[\s\S]*AG_PHASE Verify[\s\S]*AGVerify "" writeFailed[\s\S]*AG_PHASE Finalize/
    )
    assert.match(
      setup,
      /un\.AGReference[\s\S]*un\.AGFile[\s\S]*AGVerify "un\." failed[\s\S]*un\.AGDisposition/
    )
    assert.equal(setup.match(/Call un\.AGRevalidate/g).length, 2)
    assert.equal(setup.match(/Call un\.AGReadback/g).length, 2)
    assert.equal(guard.split('"' + peerArp + '"').length - 1, 1)
    assert.match(guard, /AGReadForeign[\s\S]*RegOpenKeyExW.*0x20119[\s\S]*AGReadString/)
    assert.doesNotMatch(setup + guard, /^\s*(?:Delete|RMDir|DeleteRegKey|Exec\w*)\b/im)
  }
})
