// The regular production entry point never accepts a fixture URL. Launch the
// isolated review entry with the exact worker, tools and plugin under test.
import { spawnSync } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { root, output, sha, packageInfo, copy } from './runtime.mjs'
import { assertPackagedEnvironment } from './evidence-tier.mjs'
import { fingerprint, frameScales, native as winEvidence, runtime as winRuntime } from './native-evidence.mjs'
import { verifyApp, fileHash } from './verify-mac.mjs'
import { runScreens, screenRuns, verifyScreenFrames } from './qa-screens.mjs'
import { preflightScreens } from './screen-preflight.mjs'
import { runToolChecks, toolRuns } from './qa-tools.mjs'
import { diagramShots, verifyShared } from './qa-native.mjs'

assertPackagedEnvironment()
const mac = process.platform === 'darwin'
const apple = join(output, 'macOS', 'AG Desktop.app')
const runtime = mac ? join(apple, 'Contents/Resources/runtime') : winRuntime
const native = mac ? join(output, 'evidence/mac') : winEvidence
async function productFingerprint() {
  if (!mac) return fingerprint()
  assert.equal(process.arch, 'arm64')
  assert.equal(process.env.AG_SHIPPED, runtime)
  assert.ok(process.env.AG_QA_ELECTRON && process.env.AG_HEADLESS_SHELL)
  const release = JSON.parse(readFileSync(join(output, 'macOS/mac-package.json'), 'utf8'))
  const { archive, reopened, ...saved } = release
  assert.equal(archive, 'AG-Desktop-' + packageInfo.version + '-mac-arm64.zip')
  assert.equal(reopened, true)
  assert.deepEqual(await verifyApp(apple), saved)
  return {
    ...release,
    archiveSHA256: await fileHash(join(output, 'macOS', archive)),
    testEntry: sha(readFileSync(join(root, 'dist/main/review.mjs')))
  }
}

const record = process.argv.includes('--record-brand')
if (mac) assert.ok(!record, 'Never record a desktop on the Mac QA host')
const scratch = join(root, '.tmp-native')
const screenEnv = () => ({
  ...process.env,
  ...(!mac && { AG_SHIPPED: runtime, TEMP: scratch, TMP: scratch })
})
const screens = preflightScreens(process, packageInfo.version)
screens.verifyShell(screenEnv())
const build = await productFingerprint()
const began = Date.now()
const runs = []
const files = {}
const matrix = ['ask', 'deny', 'workspace', 'read', 'full', 'auto', 'escalation']
const hubs = [
  'home',
  'settings',
  'general',
  'side',
  'workspace',
  'terminal',
  'browser',
  'plugins',
  'add',
  'tabs',
  'more',
  'subagent'
].map(n => 'hub-' + n)
const views =
  'home profile subscription group canvas armed progress approve approve-narrow complete execution replay parallel separate dense weave subgraph router auto unavailable question answers deny cancel'
    .split(' ')
    .map(n => 'studio-' + n)

function check(name, entry, args, reports, shots, runtimeUnderTest = runtime) {
  const start = Date.now()
  console.log('Running', name)
  const screen = args.some(arg => arg.startsWith('--screen='))
  const env = screen ? screenEnv() : { ...process.env, AG_SHIPPED: runtimeUnderTest }
  if (screen) screens.verifyShell(env)
  const run = spawnSync(process.execPath, [join(root, 'tests/lab', entry + '.mjs'), ...args], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
    env
  })
  if (run.error) throw run.error
  assert.equal(run.status, 0, 'Native suite failed in ' + name)
  if (screen) screens.verifyShell(env)
  const clip = args.includes('--record-brand') ? ['ag-motion.json', 'ag-motion.mp4'] : []
  for (const file of [...reports.map(n => n + '.json'), ...shots.map(n => n + '.png'), ...clip]) {
    const path = join(scratch, file)
    assert.ok(statSync(path).mtimeMs >= start - 1, 'Stale output for ' + file)
    const data = readFileSync(path)
    if (file.endsWith('.json')) {
      const raw = data.toString('utf8')
      assert.doesNotMatch(
        raw,
        /Bearer\s+|[A-Za-z]:\\\\Users\\\\|[?&](?:code|state)=|"(?:access_token|refresh_token|password|api_key)"\s*:/i
      )
      if (mac) assert.doesNotMatch(raw, /\/private\/tmp\/|\/Users\//)
      const value = JSON.parse(raw)
      if (mac && ['customer-packaged.json', 'electron.json'].includes(file))
        assert.ok(value.headless && !value.systemKeychain && value.mac === 'arm64')
      if (file === 'electron.json') assert.ok(value.shipped && value.revoked)
    } else if (file === 'ag-motion.mp4') {
      assert.ok(
        data.length > 1024 && data.length < 8 * 1024 * 1024 && data.toString('ascii', 4, 8) === 'ftyp'
      )
    } else assert.ok(data.length > 1024 && data.readUInt32BE() === 0x89504e47)
    // Keep only allowlisted evidence from this run. Never include a live grant,
    // browser profile, an unrelated screenshot or a previous failure report.
    files[file] = data
  }
  runs.push({ name, args, durationMs: Date.now() - start })
}
check(
  'DSH permissions',
  'permission-matrix',
  [],
  matrix.map(n => 'contract-' + n),
  ['approval-ask', 'approval-deny', 'approval-escalation']
)
check(
  'Production entry from the shipped ASAR',
  'electron-native',
  ['--customer', '--asar'],
  ['customer-packaged', 'group-recovery'],
  ['customer-welcome', 'customer-workspace', 'customer-native', 'group-blank']
)
if (!mac)
  check(
    'Production startup, delayed pairing message and cold restart',
    'electron-native',
    ['--customer', '--record-window'],
    ['customer'],
    ['frame-native', 'frame-native-narrow', 'frame-native-dark', 'frame-native-rail']
  )
for (const percent of mac ? [] : frameScales) {
  check(
    'Windows controls ' + percent + '%',
    'electron-native',
    ['--customer', '--frame-scale=' + percent / 100],
    ['scale-' + percent],
    []
  )
}
// Exercise the real DSH session manager through both locales with private,
// deterministic protocol peers. Never scan a customer's home in QA.
const threadShots =
  'ready tuning breakdown usage first fork forked transfer reply delivered draft preserved node permissions team model-grants stage stage-chat stage-follow branches child-chat continued adjusted child-fork independent local files preview imported resumed saved text local-fork local-fork-resumed restored reopened after-restart nested-restore'
    .split(' ')
    .map(x => 'threads-' + x)
const localeShots =
  'home profile devices devices-mid devices-small routes general options chinese modes-zh draft context-dark context-small memory permission ask plugins restored'
    .split(' ')
    .map(x => 'en-locale-' + x)
check(
  'Conversation library, effort and graph follow-ups (Chinese)',
  'electron-native',
  ['--threads'],
  ['threads', 'electron'],
  threadShots
)
check(
  'Conversation library, effort and graph follow-ups (English)',
  'electron-native',
  ['--threads', '--english'],
  ['en-threads', 'en-electron'],
  [
    ...threadShots.map(x => 'en-' + x),
    'en-signin',
    'en-customer-workspace',
    'en-history',
    'en-electron-native',
    'en-electron-narrow'
  ]
)
runToolChecks(check)
runScreens(check)
// Fail before the remaining flows when a captured frame is not the pinned size.
verifyScreenFrames(files)
check(
  'Language, settings, menu and draft recovery',
  'electron-native',
  ['--languages', '--english'],
  ['en-language-electron', 'en-surfaces', 'en-task-toolbar', 'en-ask-task-toolbar'],
  localeShots
)
check(
  'Manual and automatic native compaction',
  'electron-native',
  ['--compact', '--english'],
  ['compact', 'en-compact-electron'],
  ['confirm', 'manual', 'threshold', 'automatic'].map(n => 'en-compact-' + n)
)
check(
  'SDK command approval',
  'electron-native',
  ['--commands'],
  ['command-native', 'electron'],
  ['command-native', 'command-question', 'command-approval', 'permission-picker']
)
check(
  'Native workspace',
  'electron-native',
  record ? ['--hub', '--record-brand'] : ['--hub'],
  ['electron', 'ag-brand', 'hub-theme', 'hub-pty', 'hub-account', 'studio-icons', 'device-layout', ...hubs],
  [
    ...hubs,
    'hub-dark',
    'hub-wordmark',
    'hub-account',
    'hub-account-narrow',
    'hub-device',
    'hub-device-narrow',
    'hub-extensions-narrow',
    'hub-connectors'
  ]
)
check('Reduced motion', 'electron-native', ['--hub', '--reduced'], ['electron', 'ag-reduced'], ['hub-rest'])
check(
  'Skill and artifact',
  'electron-native',
  ['--native-task'],
  ['electron', 'native-task', 'task-toolbar', 'group-thread'],
  [
    'task-opening',
    'task-delivered',
    'task-hint',
    'group-required',
    'group-proposal',
    'group-confirmed',
    'group-retired',
    'group-restored',
    'group-resumed'
  ]
)
check(
  'Contextual tool approval and denial',
  'electron-native',
  ['--native-task', '--direct'],
  ['electron', 'direct-approval', 'ask-task-toolbar'],
  ['direct-read', 'direct-write', 'direct-raw', 'direct-write-small']
)
// The Windows helper creates a diagnostic log next to its executable.
// Exercise a fresh copy to keep even transient diagnostics out of installers.
const temp = realpathSync(tmpdir())
const isolated = mkdtempSync(join(temp, 'ag-bundles-'))
try {
  const duplicate = join(isolated, 'runtime')
  copy(runtime, duplicate)
  check(
    mac
      ? 'Offline dictation, macOS speech and unactivated desktop controls'
      : 'Offline dictation, Windows speech and optional desktop controls',
    'electron-native',
    ['--voice'],
    ['electron', 'voice', 'voice-toolbar', 'ask-voice-toolbar'],
    'denied settings narrow composer record draft read computer'.split(' ').map(n => 'voice-' + n),
    duplicate
  )
} finally {
  assert.ok(
    dirname(isolated) === temp &&
      basename(isolated).startsWith('ag-bundles-') &&
      realpathSync(isolated) === isolated
  )
  rmSync(isolated, { recursive: true, maxRetries: 5, retryDelay: 250 })
}
check(
  'Diagram permissions and native subagents',
  'electron-native',
  ['--diagram'],
  ['diagram', 'electron'],
  diagramShots
)
check(
  'AG plugin and topology',
  'electron-native',
  ['--plugin', '--studio-ask', '--studio-pressure', '--studio-router', '--studio-boundaries'],
  [
    'electron',
    'studio',
    'studio-route',
    'studio-subgraph',
    'parallel',
    'guard',
    'editor-pressure',
    'decision-layout'
  ],
  views
)
assert.deepEqual(await productFingerprint(), build, 'Staged application changed during verification')
const suite = {
  version: packageInfo.version,
  start: new Date(began).toISOString(),
  end: new Date().toISOString(),
  source:
    (mac
      ? 'macOS arm64, non-activating isolated shell, synthetic key store and audio. No physical desktop automation.'
      : 'Windows x64, isolated profile and audio.') +
    ' Shipped DSH runtime. Production ASAR startup is checked separately from the review entry. Temporary workspaces and deterministic AG protocol fixtures. No live account or model.',
  build,
  runs,
  files: Object.fromEntries(Object.entries(files).map(([key, value]) => [key, sha(value)]))
}
assert.equal(runs.length, screenRuns + toolRuns + (mac ? 14 : 15 + frameScales.length))
verifyShared({
  suite,
  check: name => JSON.parse(files[name + '.json'].toString('utf8')),
  speechBytes: mac ? build.speechBytes : 241357257,
  mac
})
mkdirSync(native, { recursive: true })
for (const [name, data] of Object.entries(files)) writeFileSync(join(native, name), data)
writeFileSync(join(native, 'suite.json'), JSON.stringify(suite, null, 2) + '\n')
console.log('Verified', runs.length, 'flows and', Object.keys(files).length, 'native receipts')
